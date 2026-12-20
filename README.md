# f1-game-ui-archive

Automated archive of the **live deployed UI** of [brycejmurrin/f1-game](https://github.com/brycejmurrin/f1-game). When the live GitHub Pages build of f1-game changes UI-affecting files, a new snapshot (Default vs Bryce's settings compare site + UI flow map) is captured and replaces the previous one. Pages serves only the newest snapshot (id `<YYYY-MM-DD>-<short sha>`, see Retention); older snapshots live in git history.

**Live site:** https://brycejmurrin.github.io/f1-game-ui-archive/

- Latest snapshot: [`latest/`](https://brycejmurrin.github.io/f1-game-ui-archive/latest/). Pages keeps only the newest snapshot (see Retention); older ones live in git history.
- Seed snapshot: [`2026-12-18-03d0825dd1`](https://github.com/brycejmurrin/f1-game-ui-archive/tree/5d7c3439a17fcc8db0af802dae5085b5b17585c5/site/snapshots/2026-12-18-03d0825dd1) (git history; pruned from Pages) — 255 Default vs Bryce pairs (519 screenshots), UI flow map with 94 nodes / 141 edges, captured Fri Dec 18, 2026, 3:28 AM PT on three WebGL2.

**Agents:** start at [For agents](#for-agents) (find issues in the latest snapshot, or test a UI idea against it).

This repository only **reads** f1-game (public API + live Pages). It never pushes to or modifies f1-game.

## Structure

```
config/ui-paths.json          UI-affecting path rules for f1-game (include minus exclude globs), capture inputs
config/dom-owners.json        Generated: f1-game DOM-owner files that count as UI (scripts/capture/sync-dom-owners.mjs)
state/last-capture.json       SHA + stats of the most recent archived snapshot, its plan mode + PT day, last full-capture day
scripts/capture/detect-ui-changes.mjs Finds the live deployed f1-game SHA and diffs it against last-capture
scripts/site/build-archive-index.py Rebuilds site/index.html, site/history.json, site/latest/, site/screens/
scripts/site/screen_history.py     Per-screen history pages (called by build-archive-index.py)
scripts/site/agent_manifest.py     site/latest/index.json agent manifest (called by build-archive-index.py)
scripts/site/build-compare-site.py Builds a Default vs Bryce compare site from a capture manifest
scripts/site/build-flow-map.py     Renders the UI flow map (pure Python + Pillow): outline, cards with thumbnails + tap paths, SVG/PNG, reach list
scripts/site/review-digest.py      Writes each snapshot's digest/ (what changed vs the previous snapshot; see below)
scripts/agent/review-compare.py     Change list + side-by-side sheets for any two snapshots
scripts/agent/review-crop.py        Full-resolution crop of one screen (for a close look or an issue)
scripts/site/review_pages.py       Writes each snapshot's review/index.html shell (called by build-archive-index.py)
scripts/site/gallery.py            Writes site/latest/gallery/ (called by build-archive-index.py)
scripts/agent/flag-screen.py        Writes a review-flag issue for one screen (agents: pipe to gh api)
scripts/site/build-snapshot-diff.py What changed since the previous snapshot: per screen x cell pixel diffs + changes/ pages
config/snapshot-diff.json     Extra (snapshot, older base) diffs to build besides "vs previous"
scripts/agent/ui-lint.py            Agent CLI: UI lint pass/fail for one capture, or new/fixed vs a baseline
scripts/site/build-lint-page.py    Builds a snapshot's UI lint page + summary (diff vs previous, thumbnails)
scripts/capture/              capture.mjs (shoot), hook.mjs, extra-screens.mjs (recipe screens), lint.mjs (UI lint rules), plan.mjs,
                              publish.py (build snapshot), stability.py
config/capture.json           Capture cells (profile x form -> viewport), profiles (default, bryce, light) and determinism knobs
config/extra-screens.json     Archive recipe screens f1-game's catalog never shoots (UI clicks from a catalog screen)
site/                         What GitHub Pages serves
  index.html                  Landing page: latest snapshot (one is kept, so no history list)
  history.json                Machine-readable snapshot list (newest first)
  latest/                     Redirects to the screenshot gallery (latest/gallery/)
  latest/gallery/index.html   Phone-first screenshot gallery of the newest snapshot (scripts/site/gallery.py; deep links
                              #<screen>/<portrait|landscape|desktop|ipadportrait|ipadlandscape>/<default|bryce|both>)
  latest/index.json etc.      Agent manifest (scripts/site/agent_manifest.py, generated): index.json + screens/<id>.json,
                              AGENTS.md / agents.txt (agent usage)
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
  snapshots/<YYYY-MM-DD>-<sha>/
    meta.json                 Snapshot metadata
    digest/                   Review digest: digest.md, digest.json, sheets/*.webp, index.html (phone page)
    review/index.html         Phone review page (shell for site/review/)
    compare/                  Interactive compare site: index.html, plus web/*.webp in git for
                              manual snapshots (automated ones point at site/assets/ instead)
    changes/                  What changed vs the previous snapshot: index.html + changes.json
                              (changes/vs-<older-sid>/ for pairs listed in config/snapshot-diff.json)
    flow-map/                 ui-flow-map.{html,png,svg,json,mmd} (+ reach.md); automated snapshots get the same set
                              from scripts/site/build-flow-map.py (pure Python + Pillow, no browser); the
                              landing page shows each flow-map button when its file exists
    lint/                     UI lint: index.html, lint.json (findings + new/still + gone),
                              summary.json (counts; see "UI lint")
.github/workflows/deploy-pages.yml      Publishes site/ to GitHub Pages on push to main
.github/workflows/detect-ui-changes.yml Detects UI changes, keeps the rolling ui-change-detected issue,
                                        calls capture-snapshot.yml when the UI changed
.github/workflows/capture-snapshot.yml  Gate -> shoot jobs (form x batch) -> publish (commit snapshot,
                                        dispatch Pages + CI, close the issue) / report a failure
.github/workflows/check.yml             PR checks (actionlint, node --check, py_compile, JSON validation)
.github/workflows/test.yml              Unit tests (node --test tests/*.test.mjs)
.github/workflows/land.yml              Merges `land`-labelled PRs once green
.github/workflows/land-deploy.yml       After a Land run: dispatches Check + Test on main's tip if it has no Check run, and deploy-pages.yml when site/ changed
```

## The UI flow map (how screens connect)

`scripts/capture/flow-edges.mjs` derives the edges from f1-game's `tools/ui/menu-screens.mjs` `SCREENS` `open()` recipes at capture time (issue #75):

- Each recipe is read as steps. **UI steps** are taps (`#id`, a selector, `#select=value`, `text:…`); **hook steps** are test entry points a player never takes (`enterMonza`, `apex.*`, `SurveyHud.*`, `LoadingScreen.*`, `SettingsNav.showDirect`, `prepareCareerOffers`/`clickCareerOffersGo`, `show:#id` for `hidden = false`). Route helpers declared in the catalog (`openVisualTuner`, `openGarageTab`, `openPhotoStudio`, `openFieldFold`) are expanded from their own bodies.
- A screen's parent is the screen whose route is its longest prefix; a hook-only prefix never picks a parent unless a UI step follows. Every edge has `path` (the steps past the parent), `trigger` (the last UI step: what the player taps), `entry` (`ui`, `hook` or `synthetic`) and `triggerText`/`pathText` (button text from f1-game's `index.html`).
- `config/flow-overrides.json` gives hook-reached screens their real parent (pause ← HUD `#pausebtn`, spotify ← Music & sound `#as-sp-open`, …), adds `shortcut` and `back` edges, folds the HUD steering modes and the `hudmock-*` set into `variant`s of `hud`, and fixes labels. It is checked against the SHA's catalog on every capture: a screen id the catalog no longer has fails the contract (exit 3). The capture warns when screens remain reachable only through hooks (`tool_contract.flow_edges.max_hook_only`) or share an identical route.
- Title doors (`#mb-*`) that open no catalog screen are listed as `ghosts` ("not captured").
- Areas come from `config/flow-areas.json` (aligned with f1-game's title `DESTINATION_GROUPS`).

`ui-flow-map.json` keeps its `nodes`/`edges` shape and adds per-node `reach` (`depth`, `taps`, `hookOnly`, `breadcrumb`), `thumb` and `compare` (from the snapshot's compare thumbnails), and the top-level `ghosts`. `ui-flow-map.reach.md` lists how to reach every screen. Re-derive a published snapshot's map offline (f1-game checked out at that SHA): `node scripts/capture/rebuild-flow-map.mjs --f1-game ../f1-game --snapshot site/snapshots/<id> --out /tmp/fm`.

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
   - **shoot** runs once per form x batch (`capture.mjs --plan plan.json --forms <form> --screens <batch>`, 15-min timeout, `fail-fast: false`). Each job checks out f1-game at that SHA and shoots its batch for the form's two cells (or the form's HUD cells). With `--screens`, `--plan` judges reuse over the whole catalog as usual and then shoots only the batch's share, so every part carries the same selection. `capture.mjs --retry-skipped N` (default 1) re-shoots only the skipped screen x cell pairs, and failed HUD runs, in a fresh layout-audit process (fresh browser), then replaces their skip entries (`capture.json` `retried`). This also covers the Capture self-test. Anything still skipped fails the job. A red batch is fixed with **Re-run failed jobs** on that run: the green batches' parts (`capture-part-<form>-<batch>`) stay, and publish then runs. These jobs run f1-game's code, so they hold only `contents: read`, and the checkout does not keep its token (#37).
   - **publish** is the only job with a write token, and it runs archive code only. It merges the parts (`scripts/publish/merge.mjs`): every part the gate planned must be present (`--expect`), the parts must agree on which screens were reused, and each form's batches together must have shot the whole selection, builds the snapshot with `scripts/publish/publish.py` (new images into `site/assets/`, reused screens' compare entries pointing at the previous snapshot's content-addressed images, so every snapshot shows the full set; `state/last-capture.json` updated, including `plan: { mode, pt_day }`; landing pages rebuilt), commits `site/` and `state/`, and pushes to `main` with the token passed to that one `git push`. `publish.py` is idempotent per SHA: if `main` already has a snapshot for the SHA, it prints that id and writes nothing. A `force_capture` run passes `--recapture`, so a deliberate re-capture of an archived SHA publishes as `<id>-r2`, `-r3`, ... instead (#49). If `main` moved during the capture, the step resets to the new `main` and publishes again rather than rebasing. Then it dispatches `deploy-pages.yml`, `check.yml` and `test.yml`, comments the snapshot link on the issue with thumbnails of a few screens that changed since the previous snapshot (from `site/assets/` via the Pages URL), and closes the issue. It warns when a batch used more than 70% of its 15-min job.
   - **report**: if a capture is partial (layout-audit exits non-zero or any cell is still skipped after the in-job re-shoot) or a shoot job fails, nothing is published and the state does not move. The reason (skipped cells, or the failed step) is commented on the issue and the issue stays open, so the next run retries the SHA.

   **Selective re-capture.** The plan is **full** (every screen) when a shared file changed (`index.html`, shared CSS, a `js/` file no container owns in f1-game's `tests/data/dom-ownership-baseline.json`, locales, ...), on the first run after 00:00 PT (daily safety net: `state/last-capture.json` `last_full_pt_day` is an earlier Pacific day), on `force_capture`, or when the detector result asks for one (`full_capture`: capture inputs changed, last captured SHA unreachable, no diff); otherwise it is **selective**: only the screens whose owning container's files changed are shot. Every other screen is reused from the previous snapshot, provided its pair exists there in every configured form with all images in `site/assets/`; a screen without them (new screen, new form, missing asset) is re-shot in every form. Only a full run moves `last_full_pt_day`, so a selective run that finishes after midnight does not count as the day's full capture.
7. Bursts collapse to the newest SHA: the detect job runs in concurrency group `detect-ui-changes` and the capture job (the whole `capture-snapshot.yml` call) in `capture-ui` (both `cancel-in-progress: false`, so a running capture is never cancelled and GitHub keeps only the newest pending one). When a capture starts, its gate job (`detect-ui-changes.mjs --should-capture`, pure decision `decideCaptureSkip`) skips it if a newer dispatched or scheduled run of the workflow is already queued or running; that run re-resolves the live SHA and diffs it against `last_captured_sha`, so it captures everything the skipped one would have.

### Measured runtime

Capture runs as a **form x batch matrix** (#57): LPT-balanced gallery batches per form (#84, per-cell plans #108), one HUD job per form x profile, and heavy screens shot alone at the end of their job (heavy lane, `config/capture.json` `heavy`, #111). Each shoot job has a 15-min timeout and publish a 20-min one; there is no whole-run timeout. A **full run takes about 15 min** from dispatch to a published snapshot. Example: [run 50526332090](https://github.com/brycejmurrin/f1-game-ui-archive/actions/runs/50526332090) (2026-12-19, full plan, 29 shoot jobs), 15 min 12 s:

| Phase | Measured |
|---|---|
| Detect job | 9 s |
| Gate (re-check, plan, batches) | 24 s |
| Shoot jobs (concurrent) | 86 s to 11 min 38 s each; the slowest batch (landscape b5) sets the pace |
| Publish (merge, `publish.py`, gate, prune, commit, push, dispatch Pages, close issue) | 2 min 25 s |
| Whole run (queued to done) | 15 min 12 s |

Another full run, [50521899346](https://github.com/brycejmurrin/f1-game-ui-archive/actions/runs/50521899346), took 14 min 21 s (slowest batch 10 min 21 s, publish 2 min 54 s). Wall time is the gate, plus the slowest shoot job (queueing for runners included), plus publish. A selective run shoots only the planned screens and reuses the rest, so it is usually shorter; publish time is about the same. The first run of each Pacific day, and any run whose previous snapshot lacks a form now in `config/capture.json`, is full.

History: the first end-to-end run ([50411148951](https://github.com/brycejmurrin/f1-game-ui-archive/actions/runs/50411148951), 2026-12-18, 4 cells) was a single job of 13 min 8 s. With 6 cells and HUD a single job no longer fit its old 25-min timeout, which is why capture was split.

Per-job budget: the publish step warns when a batch used more than 70% of its 15-min job; `capture.json` records `parts.<form>-<batch>.seconds` and `hud_seconds`, and `state/shot-times.json` feeds the next plan, so a creeping batch shows up before it times out.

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

## For agents

**Just need a screenshot of a live screen?** Don't boot the game. One command:
`curl -sO https://brycejmurrin.github.io/f1-game-ui-archive/latest/apex-shot.mjs && node apex-shot.mjs <screen> [profile/form] [--sha <f1-game sha>] [--dom]`
saves the image (and DOM outline) and prints JSON whose `state` is `fresh`, `stale` (with the reason), `pending`
(a capture is running) or `missing`. It reads `latest/index.json`, `latest/status.json` (live pipeline status:
last capture, live sha, running/queued captures, last failure; `scripts/ops/pipeline_status.mjs`, built on every Pages
deploy and refreshed by `pipeline-status.yml` within ~15 min of a change) and `latest/ui-rules.json` (the
detector's UI path rules). To get an unshipped commit captured, open an issue labelled `capture-request` with
`ref: <sha or branch>` in the body (owner/collaborators only; `capture-request.yml` starts `capture-candidate.yml`,
which comments the result and closes the issue). Or by hand, one GET:
[`latest/index.json`](https://brycejmurrin.github.io/f1-game-ui-archive/latest/index.json) (schema `apex-ui-latest/1`)
lists every screen (`screens[]`, race HUD in `hud[]`) of the newest snapshot with, per cell `<profile>/<form>`,
the full image `url` (content-addressed `assets/<sha256>.webp`), `thumb_url`, `width`, `height`, `sha256` and
`changed_since_previous`, `dom_url` / `dom_sha256` / `dom_nodes` (the cell's DOM outline, null when absent), flow-map `parent` / `from[]` / `to[]`, plus top-level `flow_map` URLs (json, png, html), the f1-game `sha` it shows and `skipped` / `not_captured` cells.
`latest/screens/<id>.json` is the same for one screen. Each candidate capture gets the same manifest at
`candidates/<id>/index.json` (`kind: "candidate"`; `apex-shot.mjs --candidate <id>` reads it). Stable page URLs:
`latest/changes/`, `latest/lint/`, `latest/compare/`, `latest/flow-map/`, `latest/review/`, `latest/digest/`
(listed in `latest_pages`). Compare `sha.full` with your f1-game commit: if your UI
change is newer, shoot it yourself or run a candidate capture. Usage with curl and node:
[`latest/AGENTS.md`](https://brycejmurrin.github.io/f1-game-ui-archive/latest/AGENTS.md) (also `latest/agents.txt`).
Built by `scripts/site/agent_manifest.py` from build-archive-index.py on every publish, prune and deploy; only
`site/latest/` and `site/candidates/<id>/{index.json,screens/}` are written (all gitignored). Tests: `tests/agent-manifest.test.mjs`.

Start here. You need a checkout of this repo (`python3` + Pillow + numpy) or just the Pages URLs.
The archive holds f1-game's live UI as **snapshots**: every screen, shot per **cell** = profile x form
(`default|bryce` x `portrait|landscape|desktop|ipadportrait|ipadlandscape`; Bryce plays on an iPhone 15, so
`bryce/landscape` 852x393 matters most). The forms: `portrait` 393x852 and `landscape` 852x393 (iPhone 15, @3x),
`desktop` 1280x800 (@1x), `ipadportrait` 834x1194 and `ipadlandscape` 1194x834 (f1-game's own `ios-ipad-*`
layout-audit cells: iPad Pro 11, touch, iPadOS Safari UA, @1x as layout-audit shoots them; `bryce/ipad*` is the
same iPad on Bryce's live settings export, like `bryce/desktop`). 10 pair cells, plus `light/portrait` and `light/desktop` (below); a form name never contains `-`. A **candidate** is the same manifest shape for UI that is not live yet (an f1-game
branch, PR head or working tree), under `site/candidates/<id>/` or `candidates/<id>/`.

**Light-theme profile (#129 W12).** `config/capture.json` `profiles.light` shoots f1-game's own LIGHT theme (`uiTheme: light`, chosen by players in Settings > Appearance) on default settings, for a curated subset only: the title, every settings sheet, the play and career menus, Data Hub, and the in-race pause, results and standings (34 screens), in portrait and desktop (68 images, +7%). 3D scenes and the race HUD keep their own palettes, so they are left out. Its cells (`archive-light-portrait`, `archive-light-desktop-1280x800`) are f1-game's default portrait and desktop viewports with `context.archiveTheme: "light"`, which `hook.mjs` turns into Playwright `colorScheme: light` plus the game's `apex26.uiTheme` setting before the first script. A lane profile (`lane: true`) never joins the parallel gallery: `batches.mjs` plans each light cell as its own item (`state/shot-times.json` `<screen>@light`, seeded from the pair's seconds x `seed.scale` until measured) and lists them as the job's `lane`; `capture.mjs --lane` shoots them alone after the job's gallery, like heavy cells. The light image rides on the screen's compare entry (`img.light`, `img.lightThumb`): `latest/index.json` lists `light/portrait` and `light/desktop` cells (screens outside the subset have them under `not_applicable`), the gallery has a Light filter, and the publish gate checks screens per profile. Simulated makespan for a full plan: 506 s before, 513 s with light (a light profile on every non-heavy screen in all 5 forms: 634 s).

**Job 1: look for issues in the latest snapshot.**
1. Latest id: `site/history.json` `.latest` (or `state/last-capture.json` `snapshot_id`).
2. Read `site/snapshots/<id>/digest/digest.md` (Pages: `.../snapshots/<id>/digest/digest.md`). The first line
   says what changed vs the previous snapshot. Then look at the contact sheets it lists.
3. Drill in with `digest.json`, crop with `review-crop.py`, file findings (see the reference below).
4. For "where is X / what does it say / is it tappable" read the DOM outline instead of pixels:
   `snapshots/<id>/dom/index.json` → `screens.<screen>.cells["bryce/landscape"].path` (e.g.
   `assets/<sha256>.json` under the Pages root). See "UI lint" → DOM outline for the fields.

**Job 2: test a new UI design idea.**
1. Capture the candidate (f1-game branch/PR/working tree) into `candidates/<id>/` (see *Candidate capture* below the table).
2. `python3 scripts/agent/review-compare.py <latest-id> <candidate-id> --digest` prints every changed (screen, cell),
   writes A | B side-by-side sheets to `review-compare/<a>..<b>/`, and writes `candidates/<id>/digest/`
   (digest.md, digest.json, contact sheets). `--screen <id>` / `--cell bryce/landscape` narrow it.
3. Read the candidate's `digest.md`, the sheets, and its lint deltas. Check that the intended screens changed,
   that nothing else did, and that the change works on `bryce/landscape` and portrait. Then flag problems.

Entry points an agent can run from a checkout or fetch from Pages. Each review tool adds its rows here. Image paths in the screen-history JSON are relative to the site root (in `changes.json`, to that file): `site/<path>` in a checkout, `https://brycejmurrin.github.io/f1-game-ui-archive/<path>` live.

| Job | Run / fetch | Output |
|---|---|---|
| When did screen X last change, and what did it look like before? | `python3 scripts/site/screen_history.py <screen> [--cell default/landscape] [--json]` | Per cell: versions oldest first and `last_change` = `good` (last snapshot + f1-game SHA with the old image), `bad` (first with the new one), `before`/`after` image paths, `commits_url` (f1-game compare good...bad). Schema `apex-screen-history/1`. Unknown id exits 2 and suggests similar ids |
| When did screen X last change, even though older snapshots are pruned? | `python3 scripts/site/screen_history.py --ledger <screen> [--json]` or `latest/screens/<id>.json` `history` | The screen ledger (`state/screen-ledger.json`, schema `apex-screen-ledger/1`): per cell, first-seen plus the newest changes with snapshot, f1-game SHA, time, image/DOM hash prefixes, lint counts and % changed. `--ledger` alone lists every screen's last change |
| Which screens changed most recently? | `python3 scripts/site/screen_history.py --list [--json]` or `screens/index.json` | Screens newest change first, with version/change counts |
| Place a candidate design against a screen's history | `python3 scripts/site/screen_history.py <screen> --candidate candidates/<id>/ --json` | `candidate.cells[cell]`: `matches_v` (archived version it equals, or null = new image), `same_as_latest`, `latest` image path |
| Cheap visual read | add `--sheet out.png` (needs Pillow) | Contact sheet: one row per cell, every version's thumbnail labelled with version, f1-game SHA and capture time (PT); the candidate last, in blue |
| Same data without a checkout | `screens/<screen>/history.json`, `screens/index.json` on Pages | Built by `build-archive-index.py` on every publish and deploy |
| File a UI problem you found (no browser, no token in the script) | `python3 scripts/agent/flag-screen.py <snapshot-id\|candidates/<id>> <screen> [<profile>/<form>] --note "..." [--crop x,y,w,h] [--base <id>] --format json \| gh api repos/brycejmurrin/f1-game-ui-archive/issues --input -` | The `review-flag` issue (title `review: <screen> <cell> @ <id>`, image links for this capture and its baseline, f1-game commit, review deep link, crop, note). `--format body\|title\|url`, `--out FILE`; exit 2 when the target, screen or cell is unknown (the message lists the screens). Same template as the review page's Flag button. |
| Show a human your design idea next to the current UI | Open `candidates/<id>/review/` or any `.../review/?base=<snapshot-id\|candidates/<id>>`; deep link with `#screen=<screen>&cell=<profile>/<form>` | Phone review page; baseline is the candidate's `meta.json` `baseline`, else the latest snapshot. The mode button flips tap to Baseline / After |
| Is anything broken in this capture? (UI lint) | `python3 scripts/agent/ui-lint.py <manifest> [--json] [--fail-on error\|warn\|info\|none] [-v]` | Findings by severity; exit 0 pass, 1 fail (any finding at or above `--fail-on`, default `error`), 2 no lint data |
| Did my design idea add UI problems? (UI lint) | `python3 scripts/agent/ui-lint.py --baseline <manifest> --candidate <manifest> [--json] [--fail-on ...]` | NEW / FIXED / UNCHANGED findings; exit 1 only on a **new** finding at or above `--fail-on` |
| What changed in snapshot `<id>` vs the previous one | already built: `site/snapshots/<id>/changes/changes.json` (live: `https://brycejmurrin.github.io/f1-game-ui-archive/snapshots/<id>/changes/changes.json`); rebuild with `python3 scripts/site/build-snapshot-diff.py --snapshot <id> --force` | `changes.json`, then `contact.webp` (one image: the 24 biggest changes as before / after / heatmap strips), then each row's `crops` |
| Test a UI idea: candidate vs baseline | `python3 scripts/site/build-snapshot-diff.py --candidate candidates/<id> [--baseline latest\|<snapshot id>\|DIR] [--out DIR] [--fail-on-change]` | stdout brief (counts, top 20 changed cells with boxes and crop paths, added / removed keys), then `<out>/changes.json`, `<out>/contact.webp` |
| Look for issues in snapshot `<id>` (Job 1) | `site/snapshots/<id>/digest/digest.md` (rebuild: `python3 scripts/site/review-digest.py <id>` or `--all`; publish.py runs it) | `digest/`: md summary, `digest.json`, contact sheets per cell, phone page (see *Reference: digest files*) |
| Compare any two snapshots or candidates (Job 2) | `python3 scripts/agent/review-compare.py A B [--digest] [--screen <id>] [--cell bryce/landscape]` | Every changed (screen, cell), A \| B side-by-side sheets in `review-compare/<a>..<b>/`; `--digest` also writes the candidate's `digest/` |
| Close look at one screen | `python3 scripts/agent/review-crop.py <id> <screen> <cell> --box x0,y0,x1,y1 [--scale 2] --out crop.png` | Full-resolution crop (`--box` takes a digest `bbox` as is) |

UI lint: `<manifest>` is a `lint.json`, a `capture.json`, a capture `--out` dir, a snapshot or candidate dir (`<dir>/lint/lint.json`), or a snapshot id under `site/snapshots/`. Lint facts are recorded by `scripts/capture/capture.mjs` itself, so any capture (snapshot, candidate, local run) can be linted. No browser is needed, only the standard library. A finding is identified by screen, cell, rule, element and text, so it still matches if it only moved. `--json` gives `{mode, pass, failing, fail_on, cells, sha, counts}`. Single mode adds `findings`; diff mode adds `baseline_sha`, `new`, `fixed`, `unchanged` and `counts_new|fixed|unchanged`. Each finding is `{screen, profile, form, rule, sev, el, text, detail, box}`, with `box` in CSS px. Rules and severities are listed under "UI lint".

`--candidate` / `--baseline` take any manifest: a dir with `compare/index.html` (`site/snapshots/<id>/`, `candidates/<id>/`), a compare `index.html`, or a `build-compare-site.py --manifest` JSON; a snapshot id also works. `--baseline` defaults to the latest snapshot. `--out` defaults to `<candidate>/changes/`, images go to `<out>/assets/` (`--store` to change). `--fail-on-change` exits 1 when any cell changed. Needs Pillow + numpy.

**`changes.json` schema `apex-ui-diff/1`.** Every image path is relative to the `changes.json` file itself.

```
schema "apex-ui-diff/1" · version (algorithm; results recompute when it changes)
snapshot, base            candidate / baseline name (snapshot id or dir name)
baseline_path, candidate_path   absolute manifest paths (agent mode; null for site snapshots)
threshold 30, min_neighbors 4, max_pct 0.1, unstable_screens [..]   the noise rule used
counts {changed, unchanged, added, removed, unstable}   cells; screens_changed: distinct screen ids changed
contact "contact.webp" | null
rows[]  one per cell, biggest pct first:
  key "<screen id>|<form>|<profile>", id, screen, label, area, form (portrait|landscape|desktop|ipadportrait|ipadlandscape), profile (default|bryce|light)
  status changed | unchanged | added | removed | unstable (3D-canvas screen that differs; never "changed")
  pct      % of pixels counted as changed (after the fringe filter); raw_pct before it
  size [w, h] compared size; resized true if the size changed; res full|thumb; note (e.g. "compared at thumbnail size")
  boxes [[x, y, w, h], ..]  changed regions in px of `size`, largest first (max 12)
  before, after, heat       image paths (changed rows; added/removed rows carry after/before when already stored)
  crops [..]                before|after side-by-side crops of the 3 largest regions (changed rows)
```

Other inputs the digest uses or points at:

- Deterministic race HUD (`scripts/capture/hud.mjs`): screens `hudmock-<set>-<cam>` (f1-game hud-mock, 5 cameras, default+bryce, landscape+desktop+both iPad forms; no phone portrait). It has no race behind it (black, by design). For the HUD over a real race use `hudtouch`, `hudbuttons`, `hudmanual` and `pause` (posed race frame, on the unstable list); `hud`/`hudpause` are SurveyHud fakes with no race.
- UI lint (`lint.json`): layout findings; the digest attaches them under `screens.<id>.lint`. Check a capture with `scripts/agent/ui-lint.py` (rows above).
- Candidate capture: `candidates/<id>/` from an f1-game branch, PR head or working tree (see "Candidate capture" below).

### Reference: digest files

`site/snapshots/<id>/digest/` (rebuild all with `python3 scripts/site/review-digest.py --all`) compares each image with
the baseline's image of the same screen and cell. Bryce: **What Changed (Review Digest)** on the landing page.

- `digest.md`: a headline ("8 of 63 screens changed vs ... (+3 unstable, likely 3D noise); biggest: ..."), the
  biggest changes, and the sheets per cell.
- `sheets/<profile>-<viewport>-<n>.webp`: 1179 px wide (iPhone width at 3x), up to 12 numbered screens per sheet.
  Order: stable changes (biggest % first), then unstable-screen changes (labelled "unstable"), then new
  screens. The changed region is outlined red. At most 3 sheets per cell; the rest are named in `not_on_sheets`.
- `digest.json` `screens.<id>`: `status` (`new` / `changed` / `same`), `unstable` (reason, when the screen is in
  `config/capture.json` `unstable`: a 3D canvas that renders differently run to run, so its pixel change is
  usually noise), `lint`, `diff`. Per cell under `cells.<cell>`: `pct` (% pixels changed vs the baseline),
  `bbox` (changed region, fractions `[x0, y0, x1, y1]`), `url` / `prev_url` (full images on Pages),
  `hash` / `prev_hash` (sha256) and `default_vs_bryce_pct`. Also `removed.screens` and `cells_not_captured`.
  A renamed screen id shows as one gone and one new.
- `all.html` + `sheets/all-<profile>-<viewport>-<n>.webp` (#74): **every** screen of the snapshot, not just the
  changed ones, in catalog order with labels (5 per row in portrait, 4 in iPad portrait, 3 otherwise; ~150 KB per sheet). Linked from
  the gallery (▦ button) and the landing page's More tools. `digest.json` `all_sheets` lists them.
- `digest.json` `aliases` (config/screen-aliases.json pairs measured per cell), `suspected_duplicates` (a cheap
  scan for screen pairs that are near-identical in most cells) and `not_applicable` (cells not shot by design:
  hud-mock has no phone-portrait layout (the iPad forms have HUD mocks in both orientations); archive recipes with `only`, e.g. steerphone on touch and phonepad on desktop;
  `scripts/site/screen_meta.py`). `screens.<id>.duplicate_of` / `alias_kind` mark the near-duplicates.
- Add the extras to an existing digest without re-measuring against a (maybe pruned) baseline:
  `python3 scripts/site/review-digest.py <id> --extras-only`.
- Crop: `python3 scripts/agent/review-crop.py <id> <screen> <cell> --box 0.6,0.4,1,1 --scale 2 --out crop.png`
  (`--box` takes `bbox` as is; stored images are 1280 px on the longest side). Without a checkout, download
  `url` and crop it with Pillow: `im.crop((x0*W, y0*H, x1*W, y1*H))`.

### Reference: filing a finding

One issue per problem in this repo, with the label `review-flag`. Search first and comment on an open issue for the same screen
instead of filing a duplicate:
`gh api -X GET search/issues -f q='repo:brycejmurrin/f1-game-ui-archive label:review-flag <screen>'`

`scripts/agent/flag-screen.py` (in the table above) writes the issue in the review page's template; or file it by hand:

```bash
gh api repos/brycejmurrin/f1-game-ui-archive/issues -f title="review-flag: <screen> <cell>: <what is wrong>" \
  -f body="Snapshot or candidate <id> (f1-game <short sha or branch>) · screen <screen> · cell <cell> · bbox <x0,y0,x1,y1>
Image: <url> (baseline: <prev_url>) · digest: <digest url or path>
What is wrong / expected: ...
Since: first seen in <id> (changed <pct>% vs <baseline id>)" -f 'labels[]=review-flag'
```

Flag real UI defects: clipped or overlapping text, unreadable contrast, a wrong screen, a broken layout, or a
regression vs the baseline. Don't flag 3D-scene noise (unstable screens, or a red box spanning the background).

### Candidate capture (try a UI design idea before it ships)

`scripts/capture/capture-candidate.mjs` captures an **unshipped** f1-game UI through the same path as the scheduled snapshots (`capture.mjs` with `config/capture.json`, then `publish.py --candidate`) and compares it with the baseline snapshot (default: `state/last-capture.json`).

| Want | Command |
| --- | --- |
| Capture your f1-game working tree (uncommitted edits count) | `node scripts/capture/capture-candidate.mjs --f1-game ../f1-game` |
| Capture a branch, PR number or SHA (read-only clone into `.candidate-src/`) | `node scripts/capture/capture-candidate.mjs --ref 13801` |
| Choose screens | `--screens title,settings` · `--screens all` · default `changed`: only screens whose files changed vs the baseline's f1-game SHA (detector path rules + `plan.mjs`) |
| Choose cells | `--cells default/landscape,desktop` (profile/form, form, profile or viewport name) |
| See the plan without a browser | `--dry-run` |
| Publish to the site (`site/candidates/<id>/`, kept out of snapshot history, the index and state) | `--publish`, or ask a session that may dispatch runs to start `capture-candidate.yml` with `ref` |

Output: `candidates/<id>/` (gitignored) with `meta.json` (a snapshot's `meta.json` plus `candidate: {ref, sha, dirty, base_snapshot, base_sha, changed_files, screen_selection}`), `compare/index.html`, `flow-map/`, `assets/` and the raw `capture/`. It then runs the review tools above against the baseline (`ui-lint.py --baseline <id> --candidate <dir>`, `build-snapshot-diff.py --candidate <dir> --baseline <id>`, and `review-compare.py <id> <dir> --digest`, written to `<dir>/review/`). The candidate's lint page counts findings as new against the baseline snapshot. Lint crops and compare images stay in the candidate's own `assets/`. Exit 6: partial capture (still written and recorded).

## Screen history (find when a screen changed)

[`site/screens/`](https://brycejmurrin.github.io/f1-game-ui-archive/screens/) follows ONE screen through every retained snapshot. The landing page links it ("Screen history").

- **Index** (`screens/`): search box (name, id, area), a thumbnail of each screen's latest image (default/landscape first), and its version count; sort A–Z, by most recently changed, or by most versions.
- **Screen page** (`screens/<screen-id>/`): one tab per cell (profile/viewport, e.g. `default/portrait`) and a filmstrip, oldest first, of each *distinct* image of that cell. Consecutive snapshots with the same image content hash fold into one entry with a date range (Pacific). Each entry shows the f1-game commit link and a link to that snapshot's compare site (deep-linked to the pair). A snapshot that lacks the screen does not start a new entry; an image that returns after a change is tagged `revert`.
- **Compare**: tap a thumbnail (or its A / B buttons) to pick two entries, then view them side by side (stacked on a portrait phone for landscape shots) or as a wipe (drag on the image or use the slider; touch works). For each selected entry the page says which snapshot it **first appeared in** (capture and commit time, commit), how long it lasted, and where the previous image was last seen. State is in the URL hash (`#cell=default/landscape&a=1&b=2&mode=wipe`), so a link reopens the same comparison.
- **Machine-readable** (see [For agents](#for-agents)): `screens/<screen>/history.json` (schema `apex-screen-history/1`), `screens/index.json`, and the CLI `python3 scripts/site/screen_history.py`, which reads `site/` in a checkout directly (no build needed).

**Screen ledger** (#77 finding 6, #129 W7). With `keep_snapshots: 1` the filmstrip only ever has one version, so `publish.py` also folds every snapshot into `state/screen-ledger.json` (committed with the snapshot, after the snapshot diff, before the publish gate decides whether anything is committed). Per screen × cell it keeps the first-seen event plus the newest changes (`config/retention.json` `ledger_events_per_cell`, 6 events in all): snapshot id, f1-game SHA, capture time, image and DOM hash prefixes, lint counts and % pixels changed. Unchanged runs collapse, and so do byte changes the snapshot diff measured as visually unchanged. It is idempotent per snapshot id. Each screen page shows "Last changed <date> at <sha>" and the newest rows (hashes and dates, since pruned images are gone; a snapshot link only while it is on the site), as does the gallery viewer. `latest/screens/<id>.json` has `history`, `latest/index.json` has `ledger_url` (`screens/ledger.json`). Rebuild it from git history with `python3 scripts/site/screen_history.py --ledger-seed-git`. Tests: `tests/screen-ledger.test.mjs`.

How it is built: `scripts/site/build-archive-index.py` calls `screen_history.build()`, so it runs wherever the index is rebuilt: in `publish.py` (automated snapshots) and in `deploy-pages.yml` after `--pack-site` (manual and automated snapshots alike). It reads each snapshot's `meta.json` and the manifest embedded in `compare/index.html` (`<script id="apex-data">`). An image's identity is its sha256: the file name of a content-addressed `site/assets/<sha256>.webp`, else the hash of the `compare/web/` file, which is the name `--pack-site` gives it, so the history is the same before and after packing. Single-profile screens that only have a thumbnail compare by thumbnail hash. Pages are regenerated from scratch each build (screens dropped by retention disappear) and are not committed (`.gitignore`). Tests: `tests/screen-history.test.mjs`.

## Reviewing a snapshot on a phone

Every snapshot has a phone review page at `snapshots/<id>/review/` (the landing page's **Review latest** button opens the newest). One screen at a time, full-bleed, built for an iPhone in either orientation:

- **Swipe** left/right (or arrow keys, or the `‹` `›` buttons) to move; the bar on top shows `n / N`.
- **Tap** the image to toggle Default / Bryce. The mode button switches tap to Before / After (before = the same screen in the previous snapshot in `history.json`, or the baseline named by `?base=<snapshot id | candidates/<id>>`; candidates under `site/candidates/<id>/` get the same page and default to their `meta.json` `baseline`, else the latest snapshot). Space / up / down also toggle; `m` switches mode.
- **Pinch** to zoom, drag to pan while zoomed; `1×` (or double-click, or `0`) resets.
- **Chips:** Changed / All, and Any form / Landscape / Portrait / Desktop.
- **Flag** opens a prefilled GitHub new-issue form in this repo (title `review: <screen> <profile/form> @ <snapshot>`, label `review-flag`, image links, the f1-game commit, a prompt to describe the problem). No token and no server: GitHub asks you to sign in. Agents use `scripts/agent/flag-screen.py` (see "For agents"), which writes the same issue. Seen / flagged marks are kept per browser in `localStorage` (`apexReview:<snapshot>`); a private window simply starts fresh.
- **Deep links:** `snapshots/<id>/review/#screen=<screen>&cell=<profile>/<form>` (for example `#screen=settings&cell=bryce/landscape`) opens that screen; the hash follows you as you swipe, so the address bar is always a shareable link.

"Changed" comes from a snapshot-diff changes file when the snapshot has one (`changes.json`, `diff/changes.json` or `compare/changes.json`; any of a few shapes, see `parseChanges` in `site/review/review-core.mjs`). Without it a screen counts as changed when its content-addressed image differs from the previous snapshot's, or it is new; with no previous snapshot every screen is shown.

How it is built: the app is static and shared, `site/review/` (`review.mjs` UI, `review-core.mjs` pure logic, `review.css`), and reads the snapshot's own `compare/index.html` data at runtime, so it works before and after the Pages pack step. `scripts/site/review_pages.py` writes the small per-snapshot shell; `build-archive-index.py` calls it for every snapshot on each run, so `publish.py` and `deploy-pages.yml` cover new snapshots and old ones are backfilled. Tests: `tests/review.test.mjs`. Screenshots from a local iPhone 15 check: `docs/review-mode/`.

## Adding a snapshot by hand

The capture job above is the normal path. By hand (for example with screenshots taken elsewhere):

1. Capture the Default vs Bryce screenshot set and UI flow map for the new deployed SHA (three WebGL2).
2. Build the compare site with `scripts/site/build-compare-site.py --mode linked` and copy `linked/index.html` + `linked/web/` to `site/snapshots/<YYYY-MM-DD>-<shortsha>/compare/`, and the flow map files to `.../flow-map/`. Commit the snapshot with its `web/` images as-is; do not pack them by hand (see step 5).
3. Write `site/snapshots/<YYYY-MM-DD>-<shortsha>/meta.json` (same shape as the seed snapshot).
4. Update `state/last-capture.json` to the new SHA, snapshot id, capture time and stats.
5. Run `python3 scripts/site/build-snapshot-diff.py --snapshot <id>` (needs Pillow + numpy) and `python3 scripts/site/build-archive-index.py`, commit and push to `main`. `deploy-pages.yml` then runs the retention prune (below; `keep_snapshots` is 1) and `python3 scripts/site/build-compare-site.py --pack-site site --keep 40 --budget-mb 900` on the runner's checkout only (after the prune only `keep_snapshots` snapshots are left, so `--keep 40` and the 900 MiB budget are backstops that no longer bind): it moves each snapshot's `compare/web/**` into `site/assets/<sha256>.webp` (identical images stored once), repoints `compare/index.html`, re-renders each kept snapshot's compare and flow-map pages with the current templates (their data and images unchanged, so page fixes reach old snapshots), rebuilds the index and publishes `site/`. Full compare frames are stored at native capture resolution (`--max-dim 2560`; the @3x phone shots are 2556 px), thumbnails at 360 px. Git keeps every snapshot in full.
   - Optional: building with `--asset-store site/assets --asset-url ../../../assets/` writes images straight into the content-addressed store instead of `web/`; the pack step is idempotent, so either layout deploys.
6. Close the open `ui-change-detected` issue.

**Retention (#21).** Only the newest `config/retention.json` `keep_snapshots` snapshots (currently 1) are kept. Capture's publish job runs `python3 scripts/ops/prune_snapshots.py --site site --protect <new id> --apply` right after publishing, so `main`'s tree holds only the kept snapshots too (#70). Before packing, `deploy-pages.yml` runs `python3 scripts/ops/prune_snapshots.py --site site --apply` again on the runner's checkout. It drops older snapshots and the images only they used, and repoints links to them at their git history. Run it without `--apply` for a dry run. On `main`, run it only after a new snapshot has published, because capture reuses the newest snapshot's images and diffs against it. Git history keeps everything it removes.

**Publish sanity gate (#77).** With one retained snapshot, a broken capture would replace the only good set. So the capture's publish step runs `scripts/publish/publish_gate.py` after `publish.py` and before that prune and the commit. It flags blank or mostly-black frames, one image shared by more than two screens of a form, and frames that perceptually match a known gate (the "Rotate to landscape" overlay). Only cells not already flagged the same way in the previous snapshot count. It also fails on a mass change (over 80% of cells on a selective plan) or a drop of more than 7 screens (or 10%). Limits and references live in `config/publish-gate.json`. On failure nothing is pushed or pruned, the reasons are commented on the rolling issue (which stays open), and the job fails. To publish anyway, run **Detect UI changes** with `force_capture` and `accept_gate` both on.

`scripts/ops/storage_report.py` measures the site (size, new vs reused images per snapshot), and the deploy fails before upload above 950 MiB.

## Capturing screenshots in this repo

Design: issue #5. `scripts/capture/capture.mjs` shoots the UI from an **f1-game checkout at a given SHA** using f1-game's own `tools/ui/layout-audit.mjs --gallery` (its screen catalog and routes are right for that SHA), with `scripts/capture/hook.mjs` preloaded for determinism (reduced motion, clock fixed to the commit time, seeded `Math.random`, zero-length CSS animations) and for archive-only viewports. The hook wraps every way f1-game's harness can get a browser (`launch`, and the `launchServer` + `connect` pair that `tools/lib/harness.mjs` `launchChromium` uses).

```bash
git clone --depth 1 https://github.com/brycejmurrin/f1-game ../f1-game   # or fetch one SHA
(cd ../f1-game && npm ci --ignore-scripts && npx playwright install --with-deps chromium)
node scripts/capture/capture.mjs --f1-game ../f1-game --out capture/ [--screens title,settings]
python3 scripts/capture/stability.py capture-a/ capture-b/   # same SHA twice: pixel noise report
```

Output: `capture/images/<default|bryce|light>/<landscape|desktop|portrait|ipadportrait|ipadlandscape>/<screen>.png`, `capture/ui-flow-map.json` and `capture/capture.json`, which `scripts/site/build-compare-site.py --gallery capture/ --flowmap capture/ui-flow-map.json` reads. Cells (profile x form -> f1-game viewport), the tool contract and the determinism knobs live in `config/capture.json`. `capture.mjs` exits 6 on a partial gallery (after writing `capture.json`). Flow-map edges come from f1-game's own `SCREENS` catalog at that SHA: `scripts/capture/flow-edges.mjs` reads each screen's `open()` route as steps and links a screen to the one whose route is its longest prefix (one route per screen, so a spanning tree of nodes - 1 edges); `scripts/capture/flow-back.mjs` adds back edges (dashed red) from each screen's layer door in f1-game (`data-esc-close` in index.html or set in js/, else a close button), and `build-flow-map.py` flags dead ends (no route back to the title, red outline) and layers that swallow Escape (`data-esc="none"`); `node scripts/capture/rebuild-flow-map.mjs` re-derives a published snapshot's map offline; the capture exits 3 when the catalog is missing or too few routes read (`tool_contract.flow_edges`). The Data Hub's live APIs (OpenF1, Jolpica) are served from committed fixtures in `fixtures/data-api/` during capture (`config/capture.json` `api_fixtures`, `scripts/capture/api-fixtures.mjs`): no rate limits, same data every run; a URL with no fixture goes live and logs `api fixture miss (live)`. Refresh them with `node scripts/capture/record-api-fixtures.mjs --f1-game ../f1-game` (records live, then a replay pass fails on any miss) when `determinism.fixed_time` moves or that log line appears. Unit tests: `node --test tests/*.test.mjs` (no browser; the site tests need `python3`, and one needs Pillow + numpy).

**Shot state (#74, `config/capture.json` `shot_state` and `readiness`).** The hook makes each shot show the screen a player sees, and records what it did per cell in `capture.json`: `shot_state` (`[{screen, profile, form, rotate_gate?, race_hud?, not_ready?}]`, only cells it changed or flagged) and `ready` (every cell's ready time, `{<screen>: {"<profile>/<form>": {ms, wait_ms, first, stable?, scene?, reveal?}}}`; `ms` is from the screen's `open()`, for batch balancing and to spot screens getting slower; the log prints the slowest).
- *Rotate gate.* On a held portrait phone f1-game covers every in-race screen with its "Rotate to landscape" gate (css/overlays.css: portrait, coarse pointer, at most 743x956; an iPad in portrait races with no gate, so `ipadportrait` cells never show or pass it). The hook passes it the way a player does, with the gate's own RACE IN PORTRAIT button, right after the race starts (before the screen opens its panels: pressing it later resumes the race and closes them). The setting is put back at the next screen start. A gate it cannot pass is recorded (`rotate_gate.passed: false`, lint `rotateGate`), never shot as if it were the screen.
- *Readiness* (`scripts/capture/readiness.mjs`). After the screen's `open()` and before layout-audit measures it, the hook waits until: no loading indicator shows in the screen root (Data Hub's `.dh-loading`, `aria-busy`, a select reading "loading…"); fonts are loaded; visible images are decoded; no fetch/XHR has been in flight for `network_idle_ms`; the screen's own f1-game signal holds (`ready`, a JS expression, e.g. the garage's `__apex.garagePrebuild().firstFrame`); `min_ms` has passed since `open()`; and, for `stable: true` screens (garage, Photo Studio, studio tuners), two frames `stable_gap_ms` apart differ in at most `stable_max_pct` % of pixels with at most `blank_max_pct` % near-black (the 3D view has drawn and settled). For `scene: true` screens the visible 3D scene itself must be drawn: the grid points where the topmost element is the canvas (so panels covering the scene don't count) must be at most `scene_black_max_pct` % near-black with a mean luma of at least `scene_min_luma`. A black scene behind a big panel passes the whole-frame check, but not this one. The tuner and free-camera screens (`reveal_scene: true`: lighting tuner, free camera, photo controls, camera tuner, flyby editor) *are* the race's 3D view. f1-game's gallery boots every cell headless (`__apex.headless(true)`, so `render()` is skipped) with `#game` hidden, so those screens came out black or stale (#74 row 4). The hook now shows `#game`, paints `reveal_frames` frames with headless off, then turns headless back on so the frame holds still for the shot. The between-cell reset hides `#game` again. Those screens also run over a *live* race, and on CI SwiftShader the reveal's frames were still being rasterised during the two stability shots, so they never settled (run 50497969959). With `freeze_scene: true` the reveal first freezes the sim (`__apex.freeze(true)`), then after its frames waits for f1-game's own soft present (`__apex.awaitPresent`, a synchronous readback blitted onto `#game-soft`, so no GL work is left in flight) before render goes off. The frame on screen is then finished and still, so it is checked with **one** shot for "drawn" (black / scene grid) instead of two that must match. Without a soft present it falls back to the two-shot check. The next screen start unfreezes the race. `ready_selector` is an optional CSS selector that must match (a positive done signal; datalive waits for the Data Hub panel not to be `aria-busy` (f1-game #13936; older deploys have no attribute) and for the LIVE tab's own data batch to settle). `open_timeout_ms` is a floor for the screen's own recipe timeouts (`waitForFunction`, `selectOption`, `waitForSelector`, `click`) while it is open: photostudiocircuit's cold circuit switch outlasts the recipe's 90 s when two cells share a CI runner. Photo Studio (`photostudio*`) is revealed and frozen like the tuners, and also has `settle`: a JS expression for something that arrives *without* frames, here the garage exterior (`__apex.garagePrebuild().exterior`), which loads on a headless page by itself. It is waited for without painting, because painting every second starved the load. A frame painted before it held is painted again before the check. Before this, the shot was whatever frame the recipe's single present caught: usually the bay before the exterior loaded (bright fallback floor, ~40 % near-black), sometimes after it (exterior lighting and mirror floor, ~63 %), which `blank_max_pct` 60 rejected (run 50536461902). The settled studio is legitimately dark, so `photostudio*` uses thresholds measured against undrawn frames (`docs/capture-3d-ready/README.md`). `capture.json` `ready` records `scene` (`{points, blackPct, luma}`) and `reveal`. Budgets are per screen (`readiness.screens`, exact id or `prefix*`). A screen not ready within `max_ms` is **not shot**: the cell is skipped as `not ready after Ns (<what is missing>)`, the retry pass runs it alone with every budget x `retry_scale`, and if it is still not ready the capture is partial. `enforce: false` only records (for measuring).
- *Watchdog* (`scripts/capture/watchdog.mjs`, config `watchdog`). Every wait above has its own budget, but nothing bounded a whole cell or job: run 50592754504's desktop b5 heavy lane ran 2-3.5x its usual seconds and GitHub cancelled the job 73 s into cameratuner, so nothing was uploaded. Now a cell (from its screen reset) may take its `open_timeout_ms` (else `open_ms`) + `max_ms` + `margin_ms`. Every page call the hook makes or wraps (evaluate, click, selectOption, waitFor*, goto, screenshot, and the readiness steps: facts/settle, reveal + present/freeze, stability shots) races that budget. On expiry the cell is skipped as `watchdog: <step> (...)` and the retry pass shoots it alone. A cell stuck in a call the hook does not wrap has its page closed `grace_ms` after the deadline. After an expiry, a page that does not answer within `probe_ms` is closed too, so its remaining cells skip at once and go to the retry pass. A cell running longer than `heartbeat_ms` logs its current step. The shoot job also passes `--deadline` (its `SHOOT_TIMEOUT` measured from the job's first step, less 150 s). After the deadline no cell, heavy viewport, retry pass or HUD retry starts, and a gallery still running `kill_grace_ms` past it is killed. The capture then writes `capture.json` (`watchdog.deadline_hit`) and exits 6 (partial), so the job fails loudly with its part uploaded.
- Not a load: the Flyby editor's APEX 26 track card is the real race-intro card, which the editor holds over the scene on purpose (f1-game `js/camera/flyby-editor.js`). The in-race HUD and pause screens get a posed race frame (next item); standings is still shot without the 3D scene behind it.
- *In-race HUD (`config/capture.json` `hud.in_race`, `scripts/capture/hud.mjs`).* f1-game's gallery boots with render() off and `#game` hidden, so the live-race HUD screens (`hudtouch`, `hudbuttons`, `hudmanual`, `pause`) were shot over black, or over a stale garage frame on desktop, although the race had started. For screens rooted at `#hud` or `#pausemenu` over a live race, the hook now freezes the sim with the player at a fixed lap fraction, speed and lateral and snaps the game camera (so the HUD readouts no longer depend on runner speed), renders one real track frame (render on, two frames, the soft-GL present, render off, as f1-game's own HUD survey does), then samples the game canvas (before the readiness wait, so readiness sees the rendered race) and re-renders a black frame until it is lit or `lit.wait_ms` is spent. The record is `shot_state[].race_hud` `{pose, scene, frame: {lit, mean, dark, render_ms, waited_ms, renders}}`. All of it is undone at the next screen start. These screens stay on the `unstable` list (the SwiftShader frame still differs run to run); `hudmock-*` is the deterministic HUD record and is labelled "Race HUD mock (no race, on black)". `hud` and `hudpause` are f1-game's SurveyHud fakes, with no race by design. Before/after shots and timings: `docs/hud-capture/`.

### Extra screens (archive recipes)

f1-game's catalog never shoots most title doors, the pause menu's other doors and folds, the select screen's chips, the career hub's doors or the live HUD (review #75). `config/extra-screens.json` describes those 23 screens as **recipes**: start from a catalog screen (`from`, its own `open()` route), click real controls (selectors from f1-game's `index.html` and `js/ui/*`), wait for `ready`. `scripts/capture/extra-screens.mjs` turns each into a `SCREENS` entry and `hook.mjs` appends them at capture time (as it does extra viewports), so layout-audit shoots them in every cell like its own screens. They are in `plan.mjs`'s catalog (planned by root), batched by `batches.mjs`, merged, published, and drawn in the flow map as real nodes with an edge from their start screen (trigger = the door, e.g. `#mb-daily`, which replaces flow map v2's ghost door). f1-game is never edited.

A recipe **never fails a capture**. A selector id that is in neither `index.html` nor `js/**`, or a start screen gone from the catalog, drops that screen before shooting; a step or readiness wait that times out skips the cell with `recipe broken: <id> step N (...)`. Either way it lands in `capture.json` `extra_screens.broken` (and `meta.json` `capture.extra_screens`), so a game change shows up as a broken recipe instead of a red run or a silently missing screen. `only: "touch" | "fine" | "landscape" | "portrait" | "rotategate"` screens (USE AS CONTROLLER on phones and iPads, PHONE CONTROLLER on desktop) are `not_applicable` in the other cells; `only` is a media query (`extra-screens.mjs` `ONLY_MEDIA`), so iPads are touch. A step can carry `only` too: the live HUD (`hudlive`) waits for and taps RACE IN PORTRAIT only where f1-game shows that gate (`rotategate`, a phone held in portrait), not on an iPad in portrait. `--no-extra` turns them off. `node scripts/capture/extra-screens.mjs --suggest` prints the recipes as f1-game `SCREENS` entries, to move them into f1-game's own catalog (then retire the recipe: a recipe whose id the catalog gains is reported broken). Tests: `tests/extra-screens.test.mjs`; samples: `docs/extra-screens/`.

## UI lint

Every capture also records, per screen x cell, the layout facts that suggest a UI problem, so a reviewer can open the suspicious screens first.

- **Source.** During the gallery, and at each hud-mock shot for the `hudmock-*` race-HUD cells (root `#hud`), `hook.mjs` runs f1-game's own layout-audit geometry probe on each screen just before its screenshot. The probe is the `const PROBE = (rootSel) => {...}` in `tools/ui/layout-audit.mjs`, read from the checkout at that SHA and never vendored. It reports clipped/overflowing text, off-screen elements, elements under the notch or home indicator, starved scrollers, tap targets under the house floor and under 24 px, truncated text, deep scrolls, blank maps and page-wide horizontal overflow. The hook calls f1-game's `ensureTapFloor` first. Facts layout-audit does not have are computed by the archive in `scripts/capture/lint.mjs` `archiveProbe`: WCAG text contrast (gradient stops count as backgrounds; text over an image is skipped), overlapping controls, 44 px touch targets on coarse-pointer cells, and element boxes for the thumbnails.
- **Contract.** `config/capture.json` `tool_contract.lint` lists what is needed. If f1-game renames any of it, lint turns off for that run (`capture.json` `lint.off` says why) and the capture still succeeds. Set `lint.enabled` to `false` to turn it off.
- **Severities.** `error`: clipped text, page overflow, off-screen, under hardware, starved scroller, tap target under 24 px (any pointer). `warn`: blank map, blank minimap, overlapping controls, under 44 px on touch, low contrast. `info`: truncated, deep scroll, probe errors, clipped decoration without text, low contrast softened by a text shadow (at least 3:1). A tap target under f1-game's house floor (74 px on phones) but at least 44 px on touch, or 24 px with a mouse, is not a finding (#76): it is counted per cell as `below_house_floor`. A clipped box clipped by the same element as a bigger clipped box it sits in folds into that one (`children`, "+N inside"). Each rule keeps at most `lint.max_per_rule` findings per cell.
- **Files.** `capture.mjs` writes raw facts next to each shot (`raw*/lint/<shot>.json`, `raw-hud/<profile>/lint/<cell>.json`) and `<out>/lint.json` (`{version: 2, sha, rules, counts, shots, cells_without_lint, not_linted: [{screen, profile, form, reason}], below_house_floor, cells: [{screen, profile, form, viewport, vw, vh, coarse, below_house_floor?, findings: [{rule, sev, el, text, detail, box, children?}]}]}`; `box` is in CSS px). Coverage is the FINAL shot list (first pass, retries and HUD): every shot is a lint cell or a `not_linted` entry, so `cells_without_lint = shots - cells`. `publish.py` runs `scripts/site/build-lint-page.py`, which compares against the newest older snapshot that has `lint/lint.json`. A finding is the same if its screen, cell, rule and element match (plus, for an element without an id, its text with digits folded to `#`), wherever its box is and whatever a live readout shows. Each finding is marked `new` or `still`, or `unc` (not compared) when the previous snapshot did not lint that cell; findings that disappeared from cells linted both times are listed as gone. The script writes `snapshots/<id>/lint/index.html`, `lint.json` and `summary.json`.
- **Summary for automation.** `snapshots/<id>/lint/summary.json` holds `{snapshot_id, sha, baseline, previous, new, total, fixed, not_compared, by_severity: {error|warn|info: {total, new}}, cells, cells_without_lint, page}`. `total` and `new` count errors and warnings only; `new` is `null` on the first linted snapshot. The same `lint_total`, `lint_new` and `lint_errors` go into `meta.json` `stats` and into `state/last-capture.json` `stats`.
- **Minimap and n/a (#76 row 7).** `archiveProbe` records the `#minimap` canvas box (cell `canvases`, with `top`: the canvas is what shows at its centre). `build-lint-page.py` (and `ui-lint.py` on a capture dir) reads the screenshot inside that box: at least 97% one colour and under 0.4% edge pixels is `minimapBlank` (warn), a never-drawn map. A covered canvas, a rotate-gate shot or a box under 24 px is never flagged. `hudOverlap` is listed as "not measured here" because layout-audit computes it outside `PROBE`. A `hudOverlap` pair where the readout is its own control's state (`INTENDED_HUD`, e.g. `ot+btn-ot`) is marked `na`. It is listed with an n/a badge (also in the gallery viewer's lint badge), but it is never counted and never fails `ui-lint.py`.
- **Pages.** The lint page is phone-first (screenshots in `docs/lint-page/`). It has a sticky header with severity filter chips, "New only" and "Expand all", and one collapsible group per screen; groups with a new error start open. Each card has a crop of the offending box, or "N px off the left" when the box is off screen. Tapping the crop opens the full screenshot with the box drawn on it. Each card also links to the cell in `latest/gallery/#<screen>/<form>/<profile>` and has a "Copy issue" button (paste-ready text: screen, cell, rule, evidence URLs, suggested fix). Several elements with the same cause share a card. The gallery viewer links back to `lint/#<screen>`. The landing page shows a badge on each snapshot row (`N new / T lint`) linking to it.
- **DOM outline.** Right before each shot the hook also records a trimmed DOM / accessibility outline of the page (`scripts/capture/dom.mjs`; `config/capture.json` `dom.enabled`): every rendered node that is focusable, has its own text, a role, a label, an id, is an image/canvas or scrolls, with `box` and `vis` (CSS px, `vis` cut by clipping ancestors), `role`, accessible `name`, `text`, `state`, `fixed`, `hidden` (aria-hidden), `inert`, and `p` (parent index), plus the viewport, pointer and safe-area insets. Capped at 700 nodes / 96 KB per cell (about 2-3 KB gzipped). `capture.mjs` writes `<out>/dom/<profile>/<form>/<screen>.json`; `publish.py` stores each once as `site/assets/<sha256>.json` and indexes them in `snapshots/<id>/dom/index.json` (`screens.<id>.cells["<profile>/<form>"] = {sha256, path, bytes, nodes}`; `path` is relative to the site root). Retention treats them like images: kept while a kept snapshot indexes them, collected otherwise.
- **No backfill.** Snapshots captured before lint existed have no DOM facts stored, so they have no lint page and no badge. The first linted snapshot is the baseline.

## Landing a PR

No session merges a PR. To ask for a merge, a session (or Bryce) adds the `land` label. `.github/workflows/land.yml` then merges it with a merge commit once all of these hold: not a draft, branch in this repo (no forks), no conflicts, and every check on the head commit (at least the `check` job from `check.yml`) passed. It merges exactly the commit it checked; a later push waits for its own checks. It re-checks when each `Check` or `Test capture scripts` run finishes (so after every push), when `land-request.yml` finishes (it runs on a `land` label, removal of `hold`, or ready-for-review), every 30 minutes, and on manual dispatch. Land does not use `pull_request_target`: GitHub blocks that event in public repositories by default since 2026-12-02, so `land-request.yml` runs instead, on `pull_request` with a read-only token, and does nothing; Land follows it on `workflow_run`, which reads `land.yml` from `main`. The `hold` label vetoes landing for as long as it is on the PR. Land's gate and every read use `GITHUB_TOKEN`; the merge itself uses the `LAND_TOKEN` secret (a fine-grained token with Contents, Pull requests and Workflows write on this repo only), because a `GITHUB_TOKEN` may not write workflow files and its merge is refused when the merge commit would change `.github/workflows/`. If `LAND_TOKEN` is not set, or is rejected (401), Land merges with `GITHUB_TOKEN`; then a PR that carries workflow changes needs `main` merged into it last. The run log says which token merged (`merge token: ...`), never its value. A `LAND_TOKEN` merge is a push by a user, so Check, Test and deploy-pages start on their own; a `GITHUB_TOKEN` merge triggers no push workflows. Either way, after each Land run `land-deploy.yml` dispatches `check.yml` and `test.yml` on `main` when its tip has no Check run yet (so Land merges and snapshot commits are tested on `main` too), and `deploy-pages.yml` if `main` changed the Pages site since the last successful deploy and no deploy-pages run is already queued or running there. One PR's merge error is logged as a warning and does not stop the sweep. Land never checks out or runs PR code.

## Local check

```bash
node scripts/capture/detect-ui-changes.mjs          # prints JSON; uses GITHUB_TOKEN/GH_TOKEN if set
node scripts/capture/sync-dom-owners.mjs --check    # is config/dom-owners.json current with f1-game's baseline?
python3 scripts/site/build-archive-index.py
```

PRs also run `check.yml` (`actionlint`, `node --check scripts/*/*.mjs`, `py_compile scripts/*/*.py`, JSON validation of `config/` and `state/`); Land requires it to pass. Every `uses:` in `.github/workflows/` is pinned to a full commit SHA (Dependabot keeps them current); `tests/workflow.test.mjs` enforces that, a `timeout-minutes` on every job, and no persisted token in any job that can write `contents`.
