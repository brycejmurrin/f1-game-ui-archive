# Operations

Landing PRs, health monitoring, retention and storage, manual snapshots, the security model and local checks.

<!-- Moved verbatim from README.md in the #77 restructure; edit here. -->

## Landing a PR

No session merges a PR. To ask for a merge, a session (or Bryce) adds the `land` label. `.github/workflows/land.yml` then merges it with a merge commit once all of these hold: not a draft, branch in this repo (no forks), no conflicts, and every check on the head commit (at least the `check` job from `check.yml`) passed. It merges exactly the commit it checked; a later push waits for its own checks. It re-checks when each `Check` or `Test capture scripts` run finishes (so after every push), when `land-request.yml` finishes (it runs on a `land` label, removal of `hold`, or ready-for-review), every 30 minutes, and on manual dispatch. Land does not use `pull_request_target`: GitHub blocks that event in public repositories by default since 2026-12-02, so `land-request.yml` runs instead, on `pull_request` with a read-only token, and does nothing; Land follows it on `workflow_run`, which reads `land.yml` from `main`. The `hold` label vetoes landing for as long as it is on the PR. Land's gate and every read use `GITHUB_TOKEN`; the merge itself uses the `LAND_TOKEN` secret (a fine-grained token with Contents, Pull requests and Workflows write on this repo only), because a `GITHUB_TOKEN` may not write workflow files and its merge is refused when the merge commit would change `.github/workflows/`. If `LAND_TOKEN` is not set, or is rejected (401), Land merges with `GITHUB_TOKEN`; then a PR that carries workflow changes needs `main` merged into it last. The run log says which token merged (`merge token: ...`), never its value. A `LAND_TOKEN` merge is a push by a user, so Check, Test and deploy-pages start on their own; a `GITHUB_TOKEN` merge triggers no push workflows. Either way, after each Land run `land-deploy.yml` dispatches `check.yml` and `test.yml` on `main` when its tip has no Check run yet (so Land merges and snapshot commits are tested on `main` too), and `deploy-pages.yml` if `main` changed the Pages site since the last successful deploy and no deploy-pages run is already queued or running there. One PR's merge error is logged as a warning and does not stop the sweep. Land never checks out or runs PR code.

## Archive health

`.github/workflows/health.yml` runs daily (and on dispatch), read-only, through `scripts/ops/health_check.mjs`. It checks:

- the live site, and freshness against f1-game's live `apex-sha` (a UI change may be live 4 h plus `pace.min_hours`, so normal capture pacing stays green);
- cells the latest snapshot carried from an older one or is missing (all listed), and by name any cell lost in 3 snapshots in a row (`carry_forward.report_after`);
- failed detect and capture runs, crashed Land runs and stuck `land` PRs;
- Pages size, retention, and `site/candidates/` count and age against `candidate_ttl_days`;
- capture self-test flakes;
- a dead f1-game dispatch token (no `repository_dispatch` detect run in 7 days while f1-game deploys);
- lint switched off in the latest capture (`capture.json` `lint.off`);
- `node scripts/capture/sync-dom-owners.mjs --check`.

It writes the job summary and keeps ONE rolling issue labelled `archive-health`: edited each run, commented only when the failing set changes, closed when every check passes. It never pushes or deploys; its retention and packing run on the runner's copy only, to measure the Pages artifact the way `deploy-pages.yml` builds it (#85).

## Retention, publish gate and storage

**Retention (#21).** Only the newest `config/retention.json` `keep_snapshots` snapshots (currently 1) are kept. Capture's publish job runs `python3 scripts/ops/prune_snapshots.py --site site --protect <new id> --apply` right after publishing, so `main`'s tree holds only the kept snapshots too (#70). Before packing, `deploy-pages.yml` runs `python3 scripts/ops/prune_snapshots.py --site site --apply` again on the runner's checkout. It drops older snapshots and the images only they used, and repoints links to them at their git history. Run it without `--apply` for a dry run. On `main`, run it only after a new snapshot has published, because capture reuses the newest snapshot's images and diffs against it. Git history keeps everything it removes.

**Publish sanity gate (#77).** With one retained snapshot, a broken capture would replace the only good set. So the capture's publish step runs `scripts/publish/publish_gate.py` after `publish.py` and before that prune and the commit. It flags blank or mostly-black frames, one image shared by more than two screens of a form, and frames that perceptually match a known gate (the "Rotate to landscape" overlay). Only cells not already flagged the same way in the previous snapshot count. It also fails on a mass change (over 80% of cells on a selective plan) or a drop of more than 7 screens (or 10%). Limits and references live in `config/publish-gate.json`. On failure nothing is pushed or pruned, the reasons are commented on the rolling issue (which stays open), and the job fails. To publish anyway, run **Detect UI changes** with `force_capture` and `accept_gate` both on.

`scripts/ops/storage_report.py` measures the site (size, new vs reused images per snapshot), and the deploy fails before upload above 950 MiB.

## Adding a snapshot by hand

The capture job ([ARCHITECTURE.md](ARCHITECTURE.md#how-ui-change-detection-works)) is the normal path. By hand (for example with screenshots taken elsewhere):

1. Capture the Default vs Bryce screenshot set and UI flow map for the new deployed SHA (three WebGL2).
2. Build the compare site with `scripts/site/build-compare-site.py --mode linked` and copy `linked/index.html` + `linked/web/` to `site/snapshots/<YYYY-MM-DD>-<shortsha>/compare/`, and the flow map files to `.../flow-map/`. Commit the snapshot with its `web/` images as-is; do not pack them by hand (see step 5).
3. Write `site/snapshots/<YYYY-MM-DD>-<shortsha>/meta.json` (same shape as the seed snapshot).
4. Update `state/last-capture.json` to the new SHA, snapshot id, capture time and stats.
5. Run `python3 scripts/site/build-snapshot-diff.py --snapshot <id>` (needs Pillow + numpy) and `python3 scripts/site/build-archive-index.py`, commit and push to `main`. `deploy-pages.yml` then runs the retention prune ([below](#retention-publish-gate-and-storage); `keep_snapshots` is 1) and `python3 scripts/site/build-compare-site.py --pack-site site --keep 40 --budget-mb 900` on the runner's checkout only (after the prune only `keep_snapshots` snapshots are left, so `--keep 40` and the 900 MiB budget are backstops that no longer bind): it moves each snapshot's `compare/web/**` into `site/assets/<sha256>.webp` (identical images stored once), repoints `compare/index.html`, re-renders each kept snapshot's compare and flow-map pages with the current templates (their data and images unchanged, so page fixes reach old snapshots), rebuilds the index and publishes `site/`. Full compare frames are stored at native capture resolution (`--max-dim 2560`; the @3x phone shots are 2556 px), thumbnails at 360 px. Git keeps every snapshot in full.
   - Optional: building with `--asset-store site/assets --asset-url ../../../assets/` writes images straight into the content-addressed store instead of `web/`; the pack step is idempotent, so either layout deploys.
6. Close the open `ui-change-detected` issue.

## Installing Chromium on runners

Every CI job that needs a browser (`capture-snapshot.yml` shoot, `capture-candidate.yml` capture, `test.yml` capture self-test) runs `scripts/ops/install-chromium.sh` from the f1-game checkout instead of calling `npx playwright install --with-deps chromium` directly. Run [50692087451](https://github.com/brycejmurrin/f1-game-ui-archive/actions/runs/50692087451) lost a whole snapshot because one shoot job's `apt-get update` got `403 Forbidden` from the runner's preinstalled `packages.microsoft.com` source, which Playwright's deps never use. So on a runner the script first moves every list in `/etc/apt/sources.list.d` except the Ubuntu archive (`ubuntu.sources`, `ubuntu*.list`; `/etc/apt/sources.list` is untouched) aside to `/etc/apt/sources.list.d.disabled/`, then runs f1-game's pinned Playwright install, and retries it once after 30 s (`INSTALL_CHROMIUM_RETRY_SLEEP`) with a `::warning::`. Off CI (no `GITHUB_ACTIONS`, or no passwordless sudo) it leaves apt alone. It changes nothing about caches, permissions or which jobs run f1-game code; `tests/workflow.test.mjs` fails on any direct `playwright install` in a workflow. A change to the script triggers the capture self-test.

## Security model

f1-game code is untrusted here: a candidate capture can run any f1-game branch or unreviewed PR head. The rules (#37, #57, #114, #145):

- **f1-game code never runs with a write token.** Every job that runs f1-game code has `contents: read`, `persist-credentials: false` and no `GH_TOKEN`/`GITHUB_TOKEN` in any env. Shoot jobs and the candidate `capture` job upload capture **data** only. `tests/workflow.test.mjs` enforces this for every workflow: any job with an f1-game step must have no write scopes (a missing `permissions:` counts as write) and no token.
- **Only archive code writes.** The publish jobs (`capture-snapshot.yml` publish, `capture-candidate.yml` publish) hold the write token, and they never check out or run f1-game code. The token goes to `git push` alone, never into `.git/config`.
- **No f1-game code in an archive process (#145).**
  - `scripts/capture/f1-catalog.mjs` reads f1-game's screen catalog in a sandboxed child `node` process and validates what it prints.
  - f1-game's tools (layout-audit, the HUD mock) run with the allow-listed env from `scripts/capture/child-env.mjs`, with nothing token-like in it (#114).
  - `hook.mjs` is the one checked exception: it imports f1-game modules, but only inside those children.
  - `tests/f1-isolation.test.mjs` fails on any non-literal dynamic `import()`, `require` or bare-specifier import under `scripts/`.
- **Caches (#145).** A job that runs f1-game code can save a cache entry under any key in main's scope. So only `~/.npm` is cached. `npm ci --ignore-scripts` checks every tarball against the trusted lockfile, and no write-token job restores a cache.
- **Candidate pages are rebuilt from data (#145).**
  - The candidate capture job hands over PNG screenshots and allow-listed JSON (`candidate-safety.mjs` `exportRaw`/`checkRaw`). No HTML or JS leaves that job.
  - `scripts/publish/publish-candidate.mjs` checks that data: exact layout, plain files, PNG signatures, parsed JSON. It then rebuilds every page with archive templates.
  - `hardenTree` puts a CSP on every page. Its `script-src` allows only inline scripts that are archive template text found verbatim in `scripts/`.
- **Pinned actions.** Every `uses:` is pinned to a full commit SHA (Dependabot updates them; see Local check below).
- **Who can trigger what.** `capture-request.yml` acts only on labels set by the owner or collaborators. `land.yml` merges only same-repo, non-draft PRs whose head commit passed every check.

## Local check

```bash
node scripts/capture/detect-ui-changes.mjs          # prints JSON; uses GITHUB_TOKEN/GH_TOKEN if set
node scripts/capture/sync-dom-owners.mjs --check    # is config/dom-owners.json current with f1-game's baseline?
python3 scripts/site/build-archive-index.py
```

PRs also run `check.yml` (`actionlint`, `node --check scripts/*/*.mjs`, `py_compile scripts/*/*.py`, JSON validation of `config/` and `state/`); Land requires it to pass. Every `uses:` in `.github/workflows/` is pinned to a full commit SHA (Dependabot keeps them current); `tests/workflow.test.mjs` enforces that, a `timeout-minutes` on every job, and no persisted token in any job that can write `contents`.
