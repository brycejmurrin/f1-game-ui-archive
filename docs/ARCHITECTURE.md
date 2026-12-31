# Architecture

How the archive works end to end: detect a UI change in f1-game's live deploy, shoot it, publish a snapshot, serve it on Pages.
Capture details: [CAPTURE.md](CAPTURE.md). Agent API: [AGENTS.md](AGENTS.md). Running it: [OPERATIONS.md](OPERATIONS.md).

<!-- Moved verbatim from README.md in the #77 restructure; edit here. -->

## Structure

```
config/ui-paths.json          UI-affecting path rules for f1-game (include minus exclude globs), capture inputs
config/dom-owners.json        Generated: f1-game DOM-owner files that count as UI (scripts/capture/sync-dom-owners.mjs)
config/capture.json           Capture cells (profile x form -> viewport), profiles (default, bryce, light) and determinism knobs
config/extra-screens.json     Archive recipe screens f1-game's catalog never shoots (UI clicks from a catalog screen)
config/snapshot-diff.json     Extra (snapshot, older base) diffs to build besides "vs previous"
config/publish-gate.json      Publish sanity gate thresholds; config/retention.json: keep_snapshots, candidate TTL
state/last-capture.json       SHA + stats of the most recent archived snapshot, its plan mode + PT day, last full-capture day
state/shot-times.json         Per-screen shoot seconds (batches.mjs balances the next run on them)
state/screen-ledger.json      Per screen x cell change events, kept across the keep_snapshots: 1 prune
fixtures/                     Recorded f1-game data-API responses replayed during capture (record-api-fixtures.mjs)

scripts/capture/              The shoot path: detect -> plan -> batches -> shoot
  detect-ui-changes.mjs       Finds the live deployed f1-game SHA and diffs it against last-capture
  sync-dom-owners.mjs         Regenerates config/dom-owners.json from f1-game's DOM-ownership baseline
  plan.mjs, catalog-diff.mjs  Full or selective plan (which screens and cells to shoot, which to reuse)
  batches.mjs, shot-times.mjs LPT-balanced shoot batches per form, from state/shot-times.json
  capture.mjs                 Shoots one checkout (f1-game layout-audit --gallery) with hook.mjs preloaded
  hook.mjs, readiness.mjs, pre-shot.mjs, watchdog.mjs   Determinism, "screen is ready" waits, per-cell budgets
  job-clock.mjs               The shoot job's capture deadline (its own budget from Capture's start, within the job timeout)
  hud.mjs, extra-screens.mjs  Race HUD mock and in-race HUD; archive recipe screens
  lint.mjs, dom.mjs           UI lint facts and the per-cell DOM outline
  profiles.mjs, heavy.mjs     Profile lanes (light) and the heavy lane
  carry.mjs                   Cut and timed-out cells carried forward from the previous snapshot as stale (capped)
  flow-edges.mjs, flow-back.mjs, rebuild-flow-map.mjs   UI flow-map edges from f1-game's screen catalog
  f1-catalog.mjs, child-env.mjs   Read f1-game's catalog in a sandboxed child; token-free env for f1-game tools
  api-fixtures.mjs, record-api-fixtures.mjs   Data-API fixtures
  capture-candidate.mjs, candidate-safety.mjs, capture-request.mjs   Candidate captures (unshipped UI)
  stability.py                Same SHA twice: pixel noise report (capture self-test)
scripts/publish/              Turn shoot parts into a committed snapshot
  merge.mjs                   Merges the form x batch parts into one capture dir
  publish.py                  Builds snapshots/<id>/ (compare, flow map, lint, changes, digest, ledger) and the index
  publish_gate.py             Publish sanity gate (blank frames, shared images, dropped screens)
  publish-candidate.mjs       The write half of capture-candidate.yml: checks the data, rebuilds the pages
scripts/site/                 Page builders and their shared modules
  build-archive-index.py      Rebuilds site/index.html, site/history.json, site/latest/, site/screens/
  agent_manifest.py, agent_detail.py   site/latest/index.json agent manifest (called by build-archive-index.py)
  gallery.py, review_pages.py Writes site/latest/gallery/ and each snapshot's review/ shell
  screen_history.py           Per-screen history pages and the screen ledger
  build-compare-site.py       Default vs Bryce compare site; --pack-site packs images by content hash
  build-flow-map.py           UI flow map (pure Python + Pillow): outline, cards with thumbnails + tap paths, SVG/PNG
  build-snapshot-diff.py, f1_commits.py   What changed since the previous snapshot (+ the f1-game commits/PRs)
  review-digest.py            Each snapshot's digest/ (what changed vs the previous snapshot)
  build-lint-page.py          A snapshot's UI lint page + summary (diff vs previous, thumbnails)
  review_lib.py, screen_meta.py, snapshot_order.py   Shared: image diffs, profiles/forms/cells, snapshot ordering
scripts/ops/                  Running the archive
  prune_snapshots.py          Retention: keep_snapshots and the candidate TTL
  storage_report.py           Pages size guard
  health_check.mjs            Daily health check (health.yml)
  pipeline_status.mjs         latest/status.json (live pipeline status for agents)
  selftest-gate.mjs           Does this test.yml run need the real-browser capture self-test?
  install-chromium.sh         Playwright Chromium + deps for CI jobs: parks third-party apt lists, retries once
scripts/agent/                Agent CLIs over a checkout
  review-compare.py           Change list + side-by-side sheets for any two snapshots
  review-crop.py              Full-resolution crop of one screen (for a close look or an issue)
  flag-screen.py              Writes a review-flag issue for one screen (pipe to gh api)
  ui-lint.py                  UI lint pass/fail for one capture, or new/fixed vs a baseline

site/                         What GitHub Pages serves (layout unchanged by the #77 restructure)
  index.html                  Landing page: latest snapshot (one is kept, so no history list)
  history.json                Machine-readable snapshot list (newest first)
  latest/                     Redirects to the screenshot gallery (latest/gallery/)
  latest/gallery/index.html   Phone-first screenshot gallery of the newest snapshot (scripts/site/gallery.py; deep links
                              #<screen>/<portrait|landscape|desktop|ipadportrait|ipadlandscape>/<default|bryce|both>)
  latest/AGENTS.md            Agent usage (served as is; also latest/agents.txt) and latest/apex-shot.mjs, the fetch helper
  latest/index.json etc.      Agent manifest (scripts/site/agent_manifest.py, generated): index.json + screens/<id>.json,
                              ui-rules.json, status.json
  latest/<page>/              Stable aliases (generated, not in git): changes, lint, compare, flow-map, review, digest
                              redirect to the newest snapshot's page, keeping ?query and #hash
  gallery/                    Shared gallery app (gallery.mjs, gallery-core.mjs, gallery.css)
  review/                     Shared phone review app (review.mjs, review-core.mjs, review.css)
  screens/                    Screen history (generated at build time, not in git): index.html, <screen>/index.html,
                              screens.json
  assets/                     Content-addressed images (<sha256>.webp), shared across snapshots.
                              Automated snapshots (publish.py) write their images here and the
                              capture job commits them; deploy-pages.yml also packs manual
                              snapshots' compare/web/ into it on the Pages runner
  candidates/<id>/            Candidate captures (same page layout as a snapshot), pruned after the candidate TTL
  snapshots/<YYYY-MM-DD>-<sha>/
    meta.json                 Snapshot metadata
    digest/                   Review digest: digest.md, digest.json, sheets/*.webp, index.html (phone page)
    review/index.html         Phone review page (shell for site/review/)
    compare/                  Interactive compare site: index.html, plus web/*.webp in git for
                              manual snapshots (automated ones point at site/assets/ instead)
    changes/                  What changed vs the previous snapshot: index.html + changes.json
                              (changes/vs-<older-sid>/ for pairs listed in config/snapshot-diff.json)
    dom/                      Per-cell DOM outlines (index.json)
    flow-map/                 ui-flow-map.{html,png,svg,json,mmd} (+ reach.md); automated snapshots get the same set
                              from scripts/site/build-flow-map.py (pure Python + Pillow, no browser); the
                              landing page shows each flow-map button when its file exists
    lint/                     UI lint: index.html, lint.json (findings + new/still + gone),
                              summary.json (counts; see "UI lint" in CAPTURE.md)
tests/                        node --test tests/*.test.mjs (unit tests; Python is exercised through them)
docs/                         README.md overview lives at the root; ARCHITECTURE, CAPTURE, AGENTS, OPERATIONS here,
                              plus per-feature notes with screenshots (docs/<topic>/README.md)
.github/workflows/deploy-pages.yml      Publishes site/ to GitHub Pages on push to main
.github/workflows/detect-ui-changes.yml Detects UI changes, keeps the rolling ui-change-detected issue,
                                        calls capture-snapshot.yml when the UI changed
.github/workflows/capture-snapshot.yml  Gate -> shoot jobs (form x batch) -> publish (commit snapshot,
                                        dispatch Pages + CI, close the issue) / report a failure
.github/workflows/capture-candidate.yml Candidate capture: read-only capture job -> archive-only publish job
.github/workflows/capture-request.yml   `capture-request` issue -> capture-candidate.yml
.github/workflows/pipeline-status.yml   Refreshes latest/status.json when the pipeline state changes
.github/workflows/health.yml            Daily read-only health check, rolling `archive-health` issue
.github/workflows/check.yml             PR checks (actionlint, node --check, py_compile, JSON validation)
.github/workflows/test.yml              Unit tests (node --test tests/*.test.mjs) + the gated capture self-test
.github/workflows/land.yml              Merges `land`-labelled PRs once green (land-request.yml: label requests)
.github/workflows/land-deploy.yml       After a Land run: dispatches Check + Test on main's tip if it has no Check run, and deploy-pages.yml when site/ changed
```

## How UI-change detection works

1. `detect-ui-changes.yml` runs on `repository_dispatch` (type `f1-game-pages-deployed`, payload `{ "sha": "<40-hex>" }`) on manual `workflow_dispatch`, and on a 2-hourly `schedule` (`23 */2 * * *`). f1-game's `pages.yml` sends `f1-game-pages-deployed` after verify-live (proved by run 50411148951), so a UI-affecting f1-game deploy starts a run on its own; manual dispatch remains for reruns. The schedule is a safety net for a missed dispatch or a failed capture nobody retried: it resolves the live SHA, and when that is already archived the run ends in `detect` (no capture, no issue edit; `tests/trigger.test.mjs`).
2. `scripts/capture/detect-ui-changes.mjs` takes the SHA from the dispatch (`client_payload.sha` or the `sha` input) when one is given; it must be a full 40-hex commit SHA or the run fails. Otherwise it resolves the **live deployed SHA** of https://brycejmurrin.github.io/f1-game/ from the `apex-sha` meta tag in the live shell, falling back to the latest successful `github-pages` deployment, then the latest successful `pages.yml` run on `claude/f1-game-project-26h3ng`. If all three fail it reads the branch tip but treats it as **unverified** (the tip is usually ahead of what is live): `ui_changed=false`, the three errors in `deployed_sha_errors`, and only a `force_capture` dispatch shoots it.
3. If that SHA equals `last_captured_sha` in `state/last-capture.json`, nothing changed.
4. Otherwise it computes the net file diff between the two commits (the Compare API's file list when the deploy is strictly ahead and under its 300-file cap, else recursive git trees, exact past that cap; `file_list_method` says which) and keeps files matching `config/ui-paths.json` `include` but not `exclude`: CSS, HTML shells, `js/ui`, `js/garage`, `js/overlay`, `js/learn-drills`, the Data Hub modules, js/ files whose name has a UI word (`hud-layout.js`, `career-ui.js`, `race-settings.js`; whole hyphen-separated words, not substrings), locales, fonts, icons and `learn/`; `assets/stills` (track hero images); minus docs, tests, tools, workflows, native app shells, `js/agent`, the unshipped `assets/atlases`, etc. A file also counts when `config/dom-owners.json` lists it: every f1-game file that names an id inside a player-visible shell container, generated from f1-game's `tests/data/dom-ownership-baseline.json` by `node scripts/capture/sync-dom-owners.mjs` (minus the canvas host and harness owners in `ui-paths.json` `domOwners`; the baseline is shrink-only, so the list is a union over syncs). `tests/detect.test.mjs` pins real paths both ways and checks the list against a fixture copy of the baseline.
   - **Capture inputs** (`ui-paths.json` `captureInputs`): Bryce's settings export (`tests/data/settings-live-export-*.json`), the screen catalog and shooter (`tools/ui/menu-screens.mjs`, `layout-audit.mjs`, ...), `tools/shot/hud-mock.mjs`. They ship nothing to the live site but change what the archive shoots, so a change sets `ui_changed=true` with `full_capture=true`, listed as `capture_input_files` (not `matched_files`); `plan.mjs` then plans a full capture. **Catalog-aware** (#77, `ui-paths.json` `catalog`): when the only capture input that changed is the screen catalog `tools/ui/menu-screens.mjs`, the detector reads it at both SHAs and `scripts/capture/catalog-diff.mjs` diffs the screen recipes; the result is `catalog_diff` (no `full_capture`) and `plan.mjs` re-shoots only the added or edited recipes and the recipes that use an edited private helper. Shared catalog code (an export the shooters `layout-audit.mjs`/`menu-capture.mjs`/`ui-reset.mjs` name, such as `VIEWPORTS` or `settle`; an unnamed statement; a generated entry), another capture input in the same diff, or a file it cannot read or parse still means a full capture.
   - **Never wedges:** a failing compare call only loses `compare_status` (the tree diff does the work). A `last_captured_sha` that is no longer reachable (404 on its tree), or no diff at all (trees and compare both fail), reports `ui_changed=true`, `full_capture=true` with the reason, so the capture re-bases `state/last-capture.json` instead of every later run failing.
5. If any UI files matched, it keeps ONE open issue labeled `ui-change-detected`: it edits the open one (whatever SHA it tracked) to the new SHA, the compare URL and the matched files, and opens a new issue only when none is open.
6. The `capture` job then calls `capture-snapshot.yml`:
   - **gate** re-reads `state/last-capture.json` on `main` and re-runs the detector against it, because a capture that finished while this run queued may have archived the change already (#33). It skips when a newer deploy is queued or `main` shows no UI change any more. When `main` already archived this exact SHA (a re-run, or a retried dispatch) and `force_capture` is off, it goes straight to publish, which only redeploys Pages and closes the issue. Otherwise it plans the re-capture once with `scripts/capture/plan.mjs` (see below), for every shoot job, and splits it with `scripts/capture/batches.mjs` into **form x screen batches** (#57): capture.mjs's own selection over `main`'s previous snapshot, **balanced by time per form** (#77). A form with no records yet (the iPad forms before their first capture) is costed from `config/capture.json` `batch.seed_forms` (its nearest phone form's seconds) until a capture measures it; `batch.max_jobs` is 36 since the iPad forms (10 cells). Each form gets its own LPT bin-packing on that form's per-screen seconds in `state/shot-times.json` (capture.mjs times the gallery's per-cell lines; merge.mjs records, per screen and form, the median of the last 3 measurements with the page boot taken out; publish commits it). A screen with no record on a form costs its slowest-form value, else the form's median; with no records at all every form gets ceil(n / `batch.screens`) equal-count batches. The batch count per form comes from a job budget (`config/capture.json` `batch`: `max_jobs` shoot jobs including HUD jobs, `target_seconds`, `overhead_seconds`): one more batch at a time goes to the form whose slowest estimated job is the longest, until it reaches the target, no form can get faster (its slowest screen fills a job), or the budget is spent. The forms differ about 2x on 3D screens, so desktop gets about twice landscape's batches (run 50506895747 with one shared split: desktop b5 10 min, landscape batches 2-3 min). The race HUD (`hudmock`) is split into one job per form x HUD profile (`hud-default`, `hud-bryce`: each profile is its own hud-mock boot, so the desktop HUD no longer runs both boots back to back; portrait has no HUD cells and gets no HUD job, #77). A full plan of 86 screens is 5 landscape + 10 desktop + 8 portrait gallery batches plus 4 HUD jobs, so 27 shoot jobs.
   - **shoot** runs once per form x batch (`capture.mjs --plan plan.json --forms <form> --screens <batch>`, 25-min timeout: `SHOOT_TIMEOUT` 15 min for Capture from its own start plus `SETUP_TIMEOUT` 10 min for setup, `scripts/capture/job-clock.mjs`; `fail-fast: false`). Each job checks out f1-game at that SHA and shoots its batch for the form's two cells (or the form's HUD cells). With `--screens`, `--plan` judges reuse over the whole catalog as usual and then shoots only the batch's share, so every part carries the same selection. `capture.mjs --retry-skipped N` (default 1) re-shoots only the skipped screen x cell pairs, and failed HUD runs, in a fresh layout-audit process (fresh browser), then replaces their skip entries (`capture.json` `retried`). This also covers the Capture self-test. Anything still skipped fails the job, except watchdog cuts and timeouts: with `--carry-forward` (the shoot jobs), when every cell still skipped is a watchdog cut or a timeout, the part lists them as `stale` and the job stays green. publish.py then carries them from the previous snapshot, marked stale, within a run-wide cap (`config/capture.json` `carry_forward`; CAPTURE.md "Carry-forward"). A red batch is fixed with **Re-run failed jobs** on that run: the green batches' parts (`capture-part-<form>-<batch>`) stay, and publish then runs. These jobs run f1-game's code, so they hold only `contents: read`, and the checkout does not keep its token (#37).
   - **publish** is the only job with a write token, and it runs archive code only. It merges the parts (`scripts/publish/merge.mjs`): every part the gate planned must be present (`--expect`), the parts must agree on which screens were reused, and each form's batches together must have shot the whole selection, builds the snapshot with `scripts/publish/publish.py` (new images into `site/assets/`, reused screens' compare entries pointing at the previous snapshot's content-addressed images, so every snapshot shows the full set; `state/last-capture.json` updated, including `plan: { mode, pt_day }`; landing pages rebuilt), commits `site/` and `state/`, and pushes to `main` with the token passed to that one `git push`. `publish.py` is idempotent per SHA: if `main` already has a snapshot for the SHA, it prints that id and writes nothing. A `force_capture` run passes `--recapture`, so a deliberate re-capture of an archived SHA publishes as `<id>-r2`, `-r3`, ... instead (#49). If `main` moved during the capture, the step resets to the new `main` and publishes again rather than rebasing. Then it dispatches `deploy-pages.yml`, `check.yml` and `test.yml`, comments the snapshot link on the issue with thumbnails of a few screens that changed since the previous snapshot (from `site/assets/` via the Pages URL), and closes the issue. It warns when a batch used more than 70% of its 15-min job.
   - **report**: if a capture is partial (layout-audit exits non-zero, or any cell is still skipped after the in-job re-shoot and is not a carried watchdog cut or timeout), a shoot job fails, or the stale cells exceed the carry-forward cap, nothing is published and the state does not move. The reason (skipped cells, or the failed step) is commented on the issue and the issue stays open, so the next run retries the SHA.

   **Selective re-capture.** The plan is **full** (every screen) when a shared file changed (`index.html`, shared CSS, a `js/` file no container owns in f1-game's `tests/data/dom-ownership-baseline.json`, locales, ...), on the first run after 00:00 PT (daily safety net: `state/last-capture.json` `last_full_pt_day` is an earlier Pacific day), on `force_capture`, or when the detector result asks for one (`full_capture`: capture inputs changed, last captured SHA unreachable, no diff); otherwise it is **selective**: only the screens whose owning container's files changed are shot. Every other screen is reused from the previous snapshot, provided its pair exists there in every configured form with all images in `site/assets/`; a screen without them (new screen, new form, missing asset) is re-shot in every form. Only a full run moves `last_full_pt_day`, so a selective run that finishes after midnight does not count as the day's full capture.
7. Bursts collapse to the newest SHA: the detect job runs in concurrency group `detect-ui-changes` and the capture job (the whole `capture-snapshot.yml` call) in `capture-ui` (both `cancel-in-progress: false`, so a running capture is never cancelled and GitHub keeps only the newest pending one). When a capture starts, its gate job (`detect-ui-changes.mjs --should-capture`, pure decision `decideCaptureSkip`) skips it if a newer dispatched or scheduled run of the workflow is already queued or running; that run re-resolves the live SHA and diffs it against `last_captured_sha`, so it captures everything the skipped one would have.
8. Automatic captures are **paced** (#88, `scripts/capture/pace.mjs`): a run from a deploy or the schedule starts shooting only when `config/capture.json` `pace.min_hours` (2) have passed since the last capture started shooting, published or refused (read from the Actions API: the first shoot job that got a runner). The check runs in `detect`, after the rolling issue is updated, so a paced run ends green there without queueing in `capture-ui`, and again in the gate. The next deploy or scheduled run after the interval captures the newest SHA. The schedule is 2-hourly, so with no further deploy that can be up to about 4 h after the last capture started. Manual runs (`workflow_dispatch`) and re-runs are never held back and never step aside for a newer run. An automatic run does not queue while a manual one waits in `capture-ui`, because GitHub would drop the waiting one. If the API read fails, the capture runs. The shoot matrix has `max-parallel: 20`, half of the account's ~40 concurrent jobs, which leaves the rest to f1-game's CI.

### Measured runtime

Capture runs as a **form x batch matrix** (#57): LPT-balanced gallery batches per form (#84, per-cell plans #108), one HUD job per form x profile, and heavy screens shot alone at the end of their job (heavy lane, `config/capture.json` `heavy`, #111). A heavy screen no capture has measured yet costs a seed from `heavy.unseen` (the race-HUD moments, `garagelivery-*`, `lightingtuner-*`), not the form's median screen; past `batch.max_jobs` the planner adds up to `batch.max_extra_jobs` more jobs until every job is planned at or under half of SHOOT_TIMEOUT. No job gets two heavy cells of a `batch.solo_heavy` profile (`bryce/desktop`), so one that hangs takes no other slow screen with it (#88). A full capture plans about 130 shoot jobs with the shot times of 2026-12-31, 6 to 7 waves at `max-parallel: 20`: shoot phase ~45 min. Each shoot job has a 15-min timeout and publish a 20-min one; there is no whole-run timeout. A **full run took about 15 min** from dispatch to a published snapshot when it had 29 shoot jobs; at ~130 jobs it takes about an hour. Example: [run 50526332090](https://github.com/brycejmurrin/f1-game-ui-archive/actions/runs/50526332090) (2026-12-19, full plan, 29 shoot jobs), 15 min 12 s:

| Phase | Measured |
|---|---|
| Detect job | 9 s |
| Gate (re-check, plan, batches) | 24 s |
| Shoot jobs (concurrent) | 86 s to 11 min 38 s each; the slowest batch (landscape b5) sets the pace |
| Publish (merge, `publish.py`, gate, prune, commit, push, dispatch Pages, close issue) | 2 min 25 s |
| Whole run (queued to done) | 15 min 12 s |

Another full run, [50521899346](https://github.com/brycejmurrin/f1-game-ui-archive/actions/runs/50521899346), took 14 min 21 s (slowest batch 10 min 21 s, publish 2 min 54 s). Wall time is the gate, plus the slowest shoot job (queueing for runners included), plus publish. A selective run shoots only the planned screens and reuses the rest, so it is usually shorter; publish time is about the same. The first run of each Pacific day, and any run whose previous snapshot lacks a form now in `config/capture.json`, is full.

History: the first end-to-end run ([50411148951](https://github.com/brycejmurrin/f1-game-ui-archive/actions/runs/50411148951), 2026-12-18, 4 cells) was a single job of 13 min 8 s. With 6 cells and HUD a single job no longer fit its old 25-min timeout, which is why capture was split.

Per-job budget: the publish step warns when a batch's capture used more than 70% of its 15-min `SHOOT_TIMEOUT` (setup is not counted: it has its own `SETUP_TIMEOUT`); `capture.json` records `parts.<form>-<batch>.seconds` and `hud_seconds`, and `state/shot-times.json` feeds the next plan, so a creeping batch shows up before it times out.

## The UI flow map (how screens connect)

`scripts/capture/flow-edges.mjs` derives the edges from f1-game's `tools/ui/menu-screens.mjs` `SCREENS` `open()` recipes at capture time (issue #75):

- Each recipe is read as steps. **UI steps** are taps (`#id`, a selector, `#select=value`, `text:…`); **hook steps** are test entry points a player never takes (`enterMonza`, `apex.*`, `SurveyHud.*`, `LoadingScreen.*`, `SettingsNav.showDirect`, `prepareCareerOffers`/`clickCareerOffersGo`, `show:#id` for `hidden = false`). Route helpers declared in the catalog (`openVisualTuner`, `openGarageTab`, `openPhotoStudio`, `openFieldFold`) are expanded from their own bodies.
- A screen's parent is the screen whose route is its longest prefix; a hook-only prefix never picks a parent unless a UI step follows. Every edge has `path` (the steps past the parent), `trigger` (the last UI step: what the player taps), `entry` (`ui`, `hook` or `synthetic`) and `triggerText`/`pathText` (button text from f1-game's `index.html`).
- `config/flow-overrides.json` gives hook-reached screens their real parent (pause ← HUD `#pausebtn`, spotify ← Music & sound `#as-sp-open`, …), adds `shortcut` and `back` edges, folds the HUD steering modes and the `hudmock-*` set into `variant`s of `hud`, and fixes labels. It is checked against the SHA's catalog on every capture: a screen id the catalog no longer has fails the contract (exit 3). The capture warns when screens remain reachable only through hooks (`tool_contract.flow_edges.max_hook_only`) or share an identical route.
- Title doors (`#mb-*`) that open no catalog screen are listed as `ghosts` ("not captured").
- Areas come from `config/flow-areas.json` (aligned with f1-game's title `DESTINATION_GROUPS`).

`ui-flow-map.json` keeps its `nodes`/`edges` shape and adds per-node `reach` (`depth`, `taps`, `hookOnly`, `breadcrumb`), `thumb` and `compare` (from the snapshot's compare thumbnails), and the top-level `ghosts`. `ui-flow-map.reach.md` lists how to reach every screen. Re-derive a published snapshot's map offline (f1-game checked out at that SHA): `node scripts/capture/rebuild-flow-map.mjs --f1-game ../f1-game --snapshot site/snapshots/<id> --out /tmp/fm`.

## What changed since the last snapshot

Every snapshot after the first has a **changes page**, `snapshots/<id>/changes/`, linked from its landing-page row ("What changed (N changed cells)") and from the top of its compare site. It lists only the screen x cell images (screen id x form x profile) that changed against the previous snapshot, biggest change first. Each one opens in **Wipe** (drag sideways or use the slider; a vertical swipe still scrolls the page), **Overlay** (fade slider), **Before**, **After** and **Heatmap**, with the changed regions boxed. Unchanged, new, gone and 3D-canvas cells are collapsed into counts underneath. Form and profile chips filter the list. Built for touch at 852x393 / 393x852 (iPhone 15).

`scripts/site/build-snapshot-diff.py` builds it (Pillow + numpy, about 20 s for the three seed snapshots). `publish.py` runs it for every new automated snapshot, before the landing pages are rebuilt; without arguments it backfills every snapshot that lacks a current `changes/changes.json` (`--force` recomputes). Results live next to the page in `changes.json` (schema under "For agents"), with `contact.webp`; `history.json` carries the counts under `changes`. To diff a snapshot against an older one too, add `{ "snapshot": "<id>", "base": "<older id>" }` to `config/snapshot-diff.json`; that builds `changes/vs-<older id>/`, linked from the main changes page.

**Noise threshold.** The same rule the compare site and `scripts/capture/stability.py` use, plus a fringe filter:

1. A pixel differs when its max RGB channel difference is over **30**.
2. It only counts as changed when at least **4 of the 9 pixels** in its 3x3 block differ. A 1-px anti-aliasing fringe or WebP edge ringing has at most 3, so it drops out; a moved or restyled element is solid and stays. On the seed snapshots this takes e.g. `career-new` desktop from 1.2 % raw to 0.09 %.
3. A cell is **changed** when more than **0.1 %** of its pixels count, `stability.py`'s same-SHA noise bound (`config/capture.json` `selftest.max_pct`). A size change always counts.
4. Screens under `unstable` in `config/capture.json` (3D canvas, noisy run to run on software GL) are never reported as changed: when they differ they are listed as "3D-canvas (not compared)".

Byte-identical images (same content hash) short-circuit to 0 %. When one side only has a thumbnail (single-profile screens of manual snapshots ship thumbnails only), both are compared at thumbnail size and the page says so. Changed regions are the counted pixels grouped on a 16 px grid (blocks up to two apart merge, so a changed label is one box), at most 12 boxes, largest first.

**Images.** Heatmaps (the after image greyed, counted changes red, filtered-out noise faint blue) are stored once in `site/assets/<sha256>.webp`; before/after point into the same store, and a manual snapshot's `compare/web/` image is copied there when a changed cell needs it. `--pack-site` keeps every asset a kept snapshot's `changes/**/index.html` references. Tests: `tests/snapshot-diff.test.mjs` (fixture images: identical, AA fringe, real change with exact box, region merging, size change, an end-to-end two-snapshot site through the landing page and the pack step, and agent mode on a candidate dir).

## Screen history (find when a screen changed)

[`site/screens/`](https://brycejmurrin.github.io/f1-game-ui-archive/screens/) follows ONE screen through every retained snapshot. The landing page links it ("Screen history").

- **Index** (`screens/`): search box (name, id, area), a thumbnail of each screen's latest image (default/landscape first), and its version count; sort A–Z, by most recently changed, or by most versions.
- **Screen page** (`screens/<screen-id>/`): one tab per cell (profile/viewport, e.g. `default/portrait`) and a filmstrip, oldest first, of each *distinct* image of that cell. Consecutive snapshots with the same image content hash fold into one entry with a date range (Pacific). Each entry shows the f1-game commit link and a link to that snapshot's compare site (deep-linked to the pair). A snapshot that lacks the screen does not start a new entry; an image that returns after a change is tagged `revert`.
- **Compare**: tap a thumbnail (or its A / B buttons) to pick two entries, then view them side by side (stacked on a portrait phone for landscape shots) or as a wipe (drag on the image or use the slider; touch works). For each selected entry the page says which snapshot it **first appeared in** (capture and commit time, commit), how long it lasted, and where the previous image was last seen. State is in the URL hash (`#cell=default/landscape&a=1&b=2&mode=wipe`), so a link reopens the same comparison.
- **Machine-readable** (see [AGENTS.md](AGENTS.md)): `screens/<screen>/history.json` (schema `apex-screen-history/1`), `screens/index.json`, and the CLI `python3 scripts/site/screen_history.py`, which reads `site/` in a checkout directly (no build needed).

**Screen ledger** (#77 finding 6, #129 W7). With `keep_snapshots: 1` the filmstrip only ever has one version, so `publish.py` also folds every snapshot into `state/screen-ledger.json` (committed with the snapshot, after the snapshot diff, before the publish gate decides whether anything is committed). Per screen × cell it keeps the first-seen event plus the newest changes (`config/retention.json` `ledger_events_per_cell`, 6 events in all): snapshot id, f1-game SHA, capture time, image and DOM hash prefixes, lint counts and % pixels changed. Unchanged runs collapse, and so do byte changes the snapshot diff measured as visually unchanged. It is idempotent per snapshot id. Each screen page shows "Last changed <date> at <sha>" and the newest rows (hashes and dates, since pruned images are gone; a snapshot link only while it is on the site), as does the gallery viewer. `latest/screens/<id>.json` has `history`, `latest/index.json` has `ledger_url` (`screens/ledger.json`). Rebuild it from git history with `python3 scripts/site/screen_history.py --ledger-seed-git`. Tests: `tests/screen-ledger.test.mjs`.

How it is built: `scripts/site/build-archive-index.py` calls `screen_history.build()`, so it runs wherever the index is rebuilt: in `publish.py` (automated snapshots) and in `deploy-pages.yml` after `--pack-site` (manual and automated snapshots alike). It reads each snapshot's `meta.json` and the manifest embedded in `compare/index.html` (`<script id="apex-data">`). An image's identity is its sha256: the file name of a content-addressed `site/assets/<sha256>.webp`, else the hash of the `compare/web/` file, which is the name `--pack-site` gives it, so the history is the same before and after packing. Single-profile screens that only have a thumbnail compare by thumbnail hash. Pages are regenerated from scratch each build (screens dropped by retention disappear) and are not committed (`.gitignore`). Tests: `tests/screen-history.test.mjs`.

## Reviewing a snapshot on a phone

Every snapshot has a phone review page at `snapshots/<id>/review/` (the landing page's **Review latest** button opens the newest). One screen at a time, full-bleed, built for an iPhone in either orientation:

- **Swipe** left/right (or arrow keys, or the `‹` `›` buttons) to move; the bar on top shows `n / N`.
- **Tap** the image to toggle Default / Bryce. The mode button switches tap to Before / After (before = the same screen in the previous snapshot in `history.json`, or the baseline named by `?base=<snapshot id | candidates/<id>>`; candidates under `site/candidates/<id>/` get the same page and default to their `meta.json` `baseline`, else the latest snapshot). Space / up / down also toggle; `m` switches mode.
- **Pinch** to zoom, drag to pan while zoomed; `1×` (or double-click, or `0`) resets.
- **Chips:** Changed / All, and Any form / Landscape / Portrait / Desktop.
- **Flag** opens a prefilled GitHub new-issue form in this repo (title `review: <screen> <profile/form> @ <snapshot>`, label `review-flag`, image links, the f1-game commit, a prompt to describe the problem). No token and no server: GitHub asks you to sign in. Agents use `scripts/agent/flag-screen.py` (see [AGENTS.md](AGENTS.md)), which writes the same issue. Seen / flagged marks are kept per browser in `localStorage` (`apexReview:<snapshot>`); a private window simply starts fresh.
- **Deep links:** `snapshots/<id>/review/#screen=<screen>&cell=<profile>/<form>` (for example `#screen=settings&cell=bryce/landscape`) opens that screen; the hash follows you as you swipe, so the address bar is always a shareable link.

"Changed" comes from a snapshot-diff changes file when the snapshot has one (`changes.json`, `diff/changes.json` or `compare/changes.json`; any of a few shapes, see `parseChanges` in `site/review/review-core.mjs`). Without it a screen counts as changed when its content-addressed image differs from the previous snapshot's, or it is new; with no previous snapshot every screen is shown.

How it is built: the app is static and shared, `site/review/` (`review.mjs` UI, `review-core.mjs` pure logic, `review.css`), and reads the snapshot's own `compare/index.html` data at runtime, so it works before and after the Pages pack step. `scripts/site/review_pages.py` writes the small per-snapshot shell; `build-archive-index.py` calls it for every snapshot on each run, so `publish.py` and `deploy-pages.yml` cover new snapshots and old ones are backfilled. Tests: `tests/review.test.mjs`. Screenshots from a local iPhone 15 check: `docs/review-mode/`.
