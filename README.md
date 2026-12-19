# f1-game-ui-archive

Automated archive of the **live deployed UI** of [brycejmurrin/f1-game](https://github.com/brycejmurrin/f1-game). When the live GitHub Pages build of f1-game changes UI-affecting files, a new snapshot (Default vs Bryce's settings compare site + UI flow map) is stored here, versioned by date and commit SHA.

**Live site:** https://brycejmurrin.github.io/f1-game-ui-archive/

- Seed snapshot: [`2026-12-18-03d0825dd1`](https://brycejmurrin.github.io/f1-game-ui-archive/snapshots/2026-12-18-03d0825dd1/compare/) — 255 Default vs Bryce pairs (519 screenshots), [UI flow map](https://brycejmurrin.github.io/f1-game-ui-archive/snapshots/2026-12-18-03d0825dd1/flow-map/ui-flow-map.html) with 94 nodes / 141 edges, captured Fri Dec 18, 2026, 3:28 AM PT on three WebGL2.

This repository only **reads** f1-game (public API + live Pages). It never pushes to or modifies f1-game.

## Structure

```
config/ui-paths.json          UI-affecting path rules for f1-game (include minus exclude globs)
state/last-capture.json       SHA + stats of the most recent archived snapshot
scripts/detect-ui-changes.mjs Finds the live deployed f1-game SHA and diffs it against last-capture
scripts/build-archive-index.py Rebuilds site/index.html, site/history.json, site/latest/
scripts/build-compare-site.py Builds a Default vs Bryce compare site from a capture manifest
scripts/build-flow-map.py     Renders the UI flow map (pure Python + Pillow)
scripts/review-digest.py      Writes each snapshot's digest/ (what changed vs the previous snapshot; see below)
scripts/review-compare.py     Change list + side-by-side sheets for any two snapshots
scripts/review-crop.py        Full-resolution crop of one screen (for a close look or an issue)
scripts/capture/              capture.mjs (shoot), hook.mjs, plan.mjs, publish.py (build snapshot), stability.py
config/capture.json           Capture cells (profile x form -> viewport) and determinism knobs
site/                         What GitHub Pages serves
  index.html                  Landing page: latest snapshot + snapshot history
  history.json                Machine-readable snapshot list (newest first)
  latest/                     Redirects to the newest snapshot's compare site
  assets/                     Content-addressed images (<sha256>.webp), shared across snapshots.
                              Automated snapshots (publish.py) write their images here and the
                              capture job commits them; deploy-pages.yml also packs manual
                              snapshots' compare/web/ into it on the Pages runner
  snapshots/<YYYY-MM-DD>-<sha>/
    meta.json                 Snapshot metadata
    digest/                   Review digest: digest.md, digest.json, sheets/*.jpg, index.html (phone page)
    compare/                  Interactive compare site: index.html, plus web/*.webp in git for
                              manual snapshots (automated ones point at site/assets/ instead)
    flow-map/                 ui-flow-map.{html,png,svg,json,mmd}; automated snapshots get the same set
                              from scripts/build-flow-map.py (pure Python + Pillow, no browser); the
                              landing page shows each flow-map button when its file exists
.github/workflows/deploy-pages.yml      Publishes site/ to GitHub Pages on push to main
.github/workflows/detect-ui-changes.yml Detects UI changes, keeps the rolling ui-change-detected issue,
                                        captures and commits a snapshot to main, dispatches Pages,
                                        closes the issue
.github/workflows/check.yml             PR checks (actionlint, node --check, py_compile, JSON validation)
.github/workflows/test.yml              Unit tests (node --test tests/*.test.mjs)
.github/workflows/land.yml              Merges `land`-labelled PRs once green
.github/workflows/land-deploy.yml       Dispatches deploy-pages.yml after a Land run when site/ changed
```

## How UI-change detection works

1. `detect-ui-changes.yml` runs on `repository_dispatch` (type `f1-game-pages-deployed`, payload `{ "sha": "<40-hex>" }`) and on manual `workflow_dispatch`. f1-game's `pages.yml` sends `f1-game-pages-deployed` after verify-live (proved by run 50411148951), so a UI-affecting f1-game deploy starts a run on its own; manual dispatch remains for reruns.
2. `scripts/detect-ui-changes.mjs` takes the SHA from the dispatch (`client_payload.sha` or the `sha` input) when one is given; it must be a full 40-hex commit SHA or the run fails. Otherwise it resolves the **live deployed SHA** of https://brycejmurrin.github.io/f1-game/ from the `apex-sha` meta tag in the live shell, falling back to the latest successful `github-pages` deployment, the latest successful `pages.yml` run on `claude/f1-game-project-26h3ng`, then the branch tip.
3. If that SHA equals `last_captured_sha` in `state/last-capture.json`, nothing changed.
4. Otherwise it computes the net file diff between the two commits (recursive git trees, exact even past the Compare API's 300-file cap) and keeps files matching `config/ui-paths.json` `include` but not `exclude`: CSS, HTML shells, `js/ui`, `js/garage`, `js/overlay`, `js/learn-drills`, the Data Hub modules, js/ files whose name has a UI word (`hud-layout.js`, `career-ui.js`, `race-settings.js`; whole hyphen-separated words, not substrings), locales, fonts, icons and `learn/`; minus docs, tests, tools, workflows, native app shells, `js/agent`, etc. `tests/detect.test.mjs` pins real paths both ways.
5. If any UI files matched, it keeps ONE open issue labeled `ui-change-detected`: it edits the open one (whatever SHA it tracked) to the new SHA, the compare URL and the matched files, and opens a new issue only when none is open.
6. The `capture` job then checks out f1-game at that SHA, records a re-capture plan (`scripts/capture/plan.mjs`, informational only), shoots it with `scripts/capture/capture.mjs`, builds the snapshot with `scripts/capture/publish.py` (images into `site/assets/`, `state/last-capture.json` updated, landing pages rebuilt), commits `site/` and `state/` to `main`, dispatches `deploy-pages.yml`, comments the snapshot link plus thumbnails of a few screens that changed since the previous snapshot (from `site/assets/` via the Pages URL) on the issue, and closes it. A partial capture (layout-audit exits non-zero or any cell is skipped) fails the job: nothing is published, the state does not move, the reason (skipped cells, or the failed step) is commented on the issue and the issue stays open, so the next run retries the SHA.
7. Bursts collapse to the newest SHA: the detect job runs in concurrency group `detect-ui-changes` and the capture job in `capture-ui` (both `cancel-in-progress: false`, so a running capture is never cancelled and GitHub keeps only the newest pending one). When a capture starts, its gate step (`detect-ui-changes.mjs --should-capture`, pure decision `decideCaptureSkip`) skips it if a newer dispatched run of the workflow is already queued or running; that run re-resolves the live SHA and diffs it against `last_captured_sha`, so it captures everything the skipped one would have.

### Measured runtime

First end-to-end automated run: [run 50411148951](https://github.com/brycejmurrin/f1-game-ui-archive/actions/runs/50411148951) (repository_dispatch, 2026-12-18), f1-game `b6020dde34` -> snapshot [`2026-12-18-b6020dde34`](https://brycejmurrin.github.io/f1-game-ui-archive/snapshots/2026-12-18-b6020dde34/compare/): 63 screens x 4 cells = 252 screenshots (126 pairs), 0 skipped.

| Phase | Steps | Measured | #5 §7 estimate |
|---|---|---|---|
| Detect job | detector, rolling issue | 8 s | ~20 s |
| Setup | checkout f1-game, cached `node_modules`, Chromium, Pillow, plan | 1 min 5 s | 2-3 min |
| Capture | `capture.mjs` (layout-audit `--gallery`, `--jobs=2`) | 11 min 40 s (~2.8 s/shot) | 5-8 min |
| Build + publish | `publish.py`, commit, push, dispatch Pages, close issue | 22 s | ~1 min |
| Capture job total | | 13 min 8 s | 10-13 min |
| Whole run (queued to done) | | 13 min 43 s | hard timeout 25 min |
| Pages deploy (separate run) | `deploy-pages.yml` | 23 s | |

Capture is the slow part (about 1.5x the estimate per shot); the run still has ~11 min of headroom under the 25 min timeout. A larger catalog or more cells (the portrait form added since) scales the capture line roughly linearly.

## Review a snapshot with Claude

Every snapshot has `site/snapshots/<id>/digest/`, written by `scripts/review-digest.py` (publish.py runs it;
backfill or rebuild with `python3 scripts/review-digest.py --all`). It compares each image with the previous
snapshot's image of the same screen and cell (cell = profile/viewport, e.g. `bryce/landscape`). Bryce: open
**What Changed (Review Digest)** on the landing page. An agent with no other context runs this recipe:

1. **Read `digest/digest.md`** (Pages: `https://brycejmurrin.github.io/f1-game-ui-archive/snapshots/<id>/digest/digest.md`,
   or the file in a checkout). Its first line says how many screens changed, the biggest change, new and
   missing cells. The newest snapshot id is `site/history.json[0].id` (or `state/last-capture.json` `snapshot_id`).
2. **Look at the contact sheets** it lists (`digest/sheets/<profile>-<viewport>-<n>.jpg`). Each is 1179 px wide
   (iPhone width at 3x) with up to 12 labelled, numbered screens: changed screens first, biggest % first, then
   new ones; the changed region is outlined red. Read the cells in the order the digest lists them; start with
   `bryce/landscape` when present (Bryce plays on an iPhone 15, landscape). A sheet is one image read; at most
   3 per cell, the rest are named in `not_on_sheets`.
3. **Drill into `digest/digest.json`** for a screen: `screens.<id>.cells.<cell>` has `status`
   (`new` / `changed` / `same`), `pct` (% of pixels changed vs the previous snapshot), `bbox` (changed region,
   fractions `[x0, y0, x1, y1]`), `url` and `prev_url` (full images on Pages), `hash`/`prev_hash` (content
   sha256), and `default_vs_bryce_pct`. `screens.<id>.lint` and `.diff` appear when the ui-lint / snapshot-diff
   tools wrote `lint.json` / `diff.json` into the snapshot (`sources` says which file). `removed.screens` and
   `cells_not_captured` say what is missing. Screens whose ids were renamed show as one gone + one new.
4. **Fetch a crop** to check a detail at full resolution (images are stored at 1280 px longest side):
   `python3 scripts/review-crop.py <id> <screen> <cell> --box 0.6,0.4,1,1 --scale 2 --out crop.png`
   (`--box` takes the digest's `bbox` directly). Without a checkout, download `url` and crop it with Pillow:
   `im.crop((x0*W, y0*H, x1*W, y1*H))`.
5. **Compare any two snapshots** (not just neighbours):
   `python3 scripts/review-compare.py <older-id> <newer-id> [--screen settings] [--cell bryce/landscape] [--json]`
   prints the change list and writes `review-compare/<a>..<b>/compare-<n>.jpg` (A | B rows).
6. **File a finding** as one issue per problem in this repo, label `review-flag`:
   ```bash
   gh api repos/brycejmurrin/f1-game-ui-archive/issues -f title="review-flag: <screen> <cell>: <what is wrong>" \
     -f body="Snapshot <id> (f1-game <short sha>) · screen <screen> · cell <cell> · bbox <x0,y0,x1,y1>
   Image: <url> (previous: <prev_url>) · digest: https://brycejmurrin.github.io/f1-game-ui-archive/snapshots/<id>/digest/
   What is wrong / expected: ...
   Since: first seen in <id> (changed <pct>% vs <previous id>)" -f 'labels[]=review-flag'
   ```
   Search first (`gh api -X GET search/issues -f q='repo:brycejmurrin/f1-game-ui-archive label:review-flag <screen>'`)
   and comment on an open issue for the same screen instead of filing a duplicate. Flag real UI defects
   (clipped/overlapping text, unreadable contrast, wrong screen, broken layout, regressions vs the previous
   snapshot), not rendering noise in the 3D background (it changes every capture; the red box often spans it).

## Adding a snapshot by hand

The capture job above is the normal path. By hand (for example with screenshots taken elsewhere):

1. Capture the Default vs Bryce screenshot set and UI flow map for the new deployed SHA (three WebGL2).
2. Build the compare site with `scripts/build-compare-site.py --mode linked` and copy `linked/index.html` + `linked/web/` to `site/snapshots/<YYYY-MM-DD>-<shortsha>/compare/`, and the flow map files to `.../flow-map/`. Commit the snapshot with its `web/` images as-is; do not pack them by hand (see step 5).
3. Write `site/snapshots/<YYYY-MM-DD>-<shortsha>/meta.json` (same shape as the seed snapshot).
4. Update `state/last-capture.json` to the new SHA, snapshot id, capture time and stats.
5. Run `python3 scripts/build-archive-index.py`, commit and push to `main`. `deploy-pages.yml` then runs `python3 scripts/build-compare-site.py --pack-site site --keep 40 --budget-mb 900` on the runner's checkout only: it moves each snapshot's `compare/web/**` into `site/assets/<sha256>.webp` (identical images stored once), repoints `compare/index.html`, keeps the newest 40 snapshots (fewer if needed to fit 900 MiB), rebuilds the index and publishes `site/`. Git keeps every snapshot in full.
   - Optional: building with `--asset-store site/assets --asset-url ../../../assets/` writes images straight into the content-addressed store instead of `web/`; the pack step is idempotent, so either layout deploys.
6. Close the open `ui-change-detected` issue.

## Capturing screenshots in this repo

Design: issue #5. `scripts/capture/capture.mjs` shoots the UI from an **f1-game checkout at a given SHA** using f1-game's own `tools/ui/layout-audit.mjs --gallery` (its screen catalog and routes are right for that SHA), with `scripts/capture/hook.mjs` preloaded for determinism (reduced motion, clock fixed to the commit time, seeded `Math.random`, zero-length CSS animations) and for archive-only viewports. The hook wraps every way f1-game's harness can get a browser (`launch`, and the `launchServer` + `connect` pair that `tools/lib/harness.mjs` `launchChromium` uses).

```bash
git clone --depth 1 https://github.com/brycejmurrin/f1-game ../f1-game   # or fetch one SHA
(cd ../f1-game && npm ci --ignore-scripts && npx playwright install --with-deps chromium)
node scripts/capture/capture.mjs --f1-game ../f1-game --out capture/ [--screens title,settings]
python3 scripts/capture/stability.py capture-a/ capture-b/   # same SHA twice: pixel noise report
```

Output: `capture/images/<default|bryce>/<landscape|desktop|portrait>/<screen>.png`, `capture/ui-flow-map.json` and `capture/capture.json`, which `scripts/build-compare-site.py --gallery capture/ --flowmap capture/ui-flow-map.json` reads. Cells (profile x form -> f1-game viewport), the tool contract and the determinism knobs live in `config/capture.json`. `capture.mjs` exits 6 on a partial gallery (after writing `capture.json`). Unit tests: `node --test tests/*.test.mjs` (no browser; the site tests need `python3`, and one needs Pillow + numpy).

## Landing a PR

No session merges a PR. To ask for a merge, a session (or Bryce) adds the `land` label. `.github/workflows/land.yml` then merges it with a merge commit, using the workflow's own `GITHUB_TOKEN`, once all of these hold: not a draft, branch in this repo (no forks), no conflicts, and every check on the head commit (at least the `check` job from `check.yml`) passed. It merges exactly the commit it checked; a later push waits for its own checks. It re-checks on new labels, pushes, each finished `Check` run, every 30 minutes, and on manual dispatch. The `hold` label vetoes landing for as long as it is on the PR. A merge by `GITHUB_TOKEN` does not trigger push workflows, so after each Land run `land-deploy.yml` dispatches `deploy-pages.yml` if `main` changed the Pages site since the last successful deploy. Land never checks out or runs PR code.

## Local check

```bash
node scripts/detect-ui-changes.mjs          # prints JSON; uses GITHUB_TOKEN/GH_TOKEN if set
python3 scripts/build-archive-index.py
```

PRs also run `check.yml` (`actionlint`, `node --check scripts/*.mjs`, `py_compile scripts/*.py`, JSON validation of `config/` and `state/`); Land requires it to pass.
