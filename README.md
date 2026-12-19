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
scripts/build-archive-index.py Rebuilds site/index.html, site/history.json, site/latest/, site/screens/
scripts/screen_history.py     Per-screen history pages (called by build-archive-index.py)
scripts/build-compare-site.py Builds a Default vs Bryce compare site from a capture manifest
scripts/build-flow-map.py     Renders the UI flow map (pure Python + Pillow)
scripts/ui-lint.py            Agent CLI: UI lint pass/fail for one capture, or new/fixed vs a baseline
scripts/build-lint-page.py    Builds a snapshot's UI lint page + summary (diff vs previous, thumbnails)
scripts/capture/              capture.mjs (shoot), hook.mjs, lint.mjs (UI lint rules), plan.mjs,
                              publish.py (build snapshot), stability.py
config/capture.json           Capture cells (profile x form -> viewport) and determinism knobs
site/                         What GitHub Pages serves
  index.html                  Landing page: latest snapshot + snapshot history
  history.json                Machine-readable snapshot list (newest first)
  latest/                     Redirects to the newest snapshot's compare site
  screens/                    Screen history (generated at build time, not in git): index.html, <screen>/index.html,
                              screens.json
  assets/                     Content-addressed images (<sha256>.webp), shared across snapshots.
                              Automated snapshots (publish.py) write their images here and the
                              capture job commits them; deploy-pages.yml also packs manual
                              snapshots' compare/web/ into it on the Pages runner
  snapshots/<YYYY-MM-DD>-<sha>/
    meta.json                 Snapshot metadata
    compare/                  Interactive compare site: index.html, plus web/*.webp in git for
                              manual snapshots (automated ones point at site/assets/ instead)
    flow-map/                 ui-flow-map.{html,png,svg,json,mmd}; automated snapshots get the same set
                              from scripts/build-flow-map.py (pure Python + Pillow, no browser); the
                              landing page shows each flow-map button when its file exists
    lint/                     UI lint: index.html, lint.json (findings + new/still + gone),
                              summary.json (counts; see "UI lint")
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

## For agents

Entry points an agent can run from a checkout or fetch from Pages. Each review tool adds its rows here. Image paths in the JSON are relative to the site root: `site/<path>` in a checkout, `https://brycejmurrin.github.io/f1-game-ui-archive/<path>` live.

| Job | Run / fetch | Output |
|---|---|---|
| When did screen X last change, and what did it look like before? | `python3 scripts/screen_history.py <screen> [--cell default/landscape] [--json]` | Per cell: versions oldest first and `last_change` = `good` (last snapshot + f1-game SHA with the old image), `bad` (first with the new one), `before`/`after` image paths, `commits_url` (f1-game compare good...bad). Schema `apex-screen-history/1`. Unknown id exits 2 and suggests similar ids |
| Which screens changed most recently? | `python3 scripts/screen_history.py --list [--json]` or `screens/index.json` | Screens newest change first, with version/change counts |
| Place a candidate design against a screen's history | `python3 scripts/screen_history.py <screen> --candidate candidates/<id>/ --json` | `candidate.cells[cell]`: `matches_v` (archived version it equals, or null = new image), `same_as_latest`, `latest` image path |
| Cheap visual read | add `--sheet out.png` (needs Pillow) | Contact sheet: one row per cell, every version's thumbnail labelled with version, f1-game SHA and capture time (PT); the candidate last, in blue |
| Same data without a checkout | `screens/<screen>/history.json`, `screens/index.json` on Pages | Built by `build-archive-index.py` on every publish and deploy |

## Screen history (find when a screen changed)

[`site/screens/`](https://brycejmurrin.github.io/f1-game-ui-archive/screens/) follows ONE screen through every retained snapshot. The landing page links it ("Screen history").

- **Index** (`screens/`): search box (name, id, area), a thumbnail of each screen's latest image (default/landscape first), and its version count; sort A–Z, by most recently changed, or by most versions.
- **Screen page** (`screens/<screen-id>/`): one tab per cell (profile/viewport, e.g. `default/portrait`) and a filmstrip, oldest first, of each *distinct* image of that cell. Consecutive snapshots with the same image content hash fold into one entry with a date range (Pacific). Each entry shows the f1-game commit link and a link to that snapshot's compare site (deep-linked to the pair). A snapshot that lacks the screen does not start a new entry; an image that returns after a change is tagged `revert`.
- **Compare**: tap a thumbnail (or its A / B buttons) to pick two entries, then view them side by side (stacked on a portrait phone for landscape shots) or as a wipe (drag on the image or use the slider; touch works). For each selected entry the page says which snapshot it **first appeared in** (capture and commit time, commit), how long it lasted, and where the previous image was last seen. State is in the URL hash (`#cell=default/landscape&a=1&b=2&mode=wipe`), so a link reopens the same comparison.
- **Machine-readable** (see [For agents](#for-agents)): `screens/<screen>/history.json` (schema `apex-screen-history/1`), `screens/index.json`, and the CLI `python3 scripts/screen_history.py`, which reads `site/` in a checkout directly (no build needed).

How it is built: `scripts/build-archive-index.py` calls `screen_history.build()`, so it runs wherever the index is rebuilt: in `publish.py` (automated snapshots) and in `deploy-pages.yml` after `--pack-site` (manual and automated snapshots alike). It reads each snapshot's `meta.json` and the manifest embedded in `compare/index.html` (`<script id="apex-data">`). An image's identity is its sha256: the file name of a content-addressed `site/assets/<sha256>.webp`, else the hash of the `compare/web/` file, which is the name `--pack-site` gives it, so the history is the same before and after packing. Single-profile screens that only have a thumbnail compare by thumbnail hash. Pages are regenerated from scratch each build (screens dropped by retention disappear) and are not committed (`.gitignore`). Tests: `tests/screen-history.test.mjs`.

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

Output: `capture/images/<default|bryce>/<landscape|desktop|portrait>/<screen>.png`, `capture/ui-flow-map.json` and `capture/capture.json`, which `scripts/build-compare-site.py --gallery capture/ --flowmap capture/ui-flow-map.json` reads. Cells (profile x form -> f1-game viewport), the tool contract and the determinism knobs live in `config/capture.json`. `capture.mjs` exits 6 on a partial gallery (after writing `capture.json`). Flow-map edges come from f1-game's own `SCREENS` catalog at that SHA: `scripts/capture/flow-edges.mjs` reads each screen's `open()` route as steps and links a screen to the one whose route is its longest prefix (one route per screen, so a spanning tree of nodes - 1 edges; the hand-made seed also drew back edges); the capture exits 3 when the catalog is missing or too few routes read (`tool_contract.flow_edges`). Unit tests: `node --test tests/*.test.mjs` (no browser; the site tests need `python3`, and one needs Pillow + numpy).

## For agents

Entry points for AI sessions testing a UI idea or looking for issues. Each tool adds its rows.

| Task | Command | Output |
| --- | --- | --- |
| UI lint of one capture | `python3 scripts/ui-lint.py <manifest> [--json] [--fail-on error\|warn\|info\|none] [-v]` | Findings by severity; exit 0 pass, 1 fail (any finding at or above `--fail-on`, default `error`), 2 no lint data |
| UI lint of a design idea vs a baseline | `python3 scripts/ui-lint.py --baseline <manifest> --candidate <manifest> [--json] [--fail-on ...]` | NEW / FIXED / UNCHANGED findings; exit 1 only on a **new** finding at or above `--fail-on` |

`<manifest>` is a `lint.json`, a `capture.json`, a capture `--out` dir, a snapshot or candidate dir (`<dir>/lint/lint.json`), or a snapshot id under `site/snapshots/`. Lint facts are recorded by `scripts/capture/capture.mjs` itself, so any capture (snapshot, candidate, local run) can be linted. No browser is needed, only the standard library. A finding is identified by screen, cell, rule, element and text, so it still matches if it only moved. `--json` gives `{mode, pass, failing, fail_on, cells, sha, counts}`. Single mode adds `findings`; diff mode adds `baseline_sha`, `new`, `fixed`, `unchanged` and `counts_new|fixed|unchanged`. Each finding is `{screen, profile, form, rule, sev, el, text, detail, box}`, with `box` in CSS px. Rules and severities are listed under "UI lint".

## UI lint

Every capture also records, per screen x cell, the layout facts that suggest a UI problem, so a reviewer can open the suspicious screens first.

- **Source.** During the gallery, `hook.mjs` runs f1-game's own layout-audit geometry probe on each screen just before its screenshot. The probe is the `const PROBE = (rootSel) => {...}` in `tools/ui/layout-audit.mjs`, read from the checkout at that SHA and never vendored. It reports clipped/overflowing text, off-screen elements, elements under the notch or home indicator, starved scrollers, tap targets under the house floor and under 24 px, truncated text, deep scrolls, blank maps and page-wide horizontal overflow. The hook calls f1-game's `ensureTapFloor` first. Facts layout-audit does not have are computed by the archive in `scripts/capture/lint.mjs` `archiveProbe`: WCAG text contrast (gradient stops count as backgrounds; text over an image is skipped), overlapping controls, 44 px touch targets on coarse-pointer cells, and element boxes for the thumbnails.
- **Contract.** `config/capture.json` `tool_contract.lint` lists what is needed. If f1-game renames any of it, lint turns off for that run (`capture.json` `lint.off` says why) and the capture still succeeds. Set `lint.enabled` to `false` to turn it off.
- **Severities.** `error`: clipped text, page overflow, off-screen, under hardware, starved scroller, tap target under 24 px. `warn`: blank map, overlapping controls, under 44 px on touch, low contrast. `info`: under the house tap floor, truncated, deep scroll, probe errors, clipped decoration without text, low contrast softened by a text shadow (at least 3:1). Each rule keeps at most `lint.max_per_rule` findings per cell.
- **Files.** `capture.mjs` writes `<out>/lint/<shot>.json` (raw) and `<out>/lint.json` (`{version, sha, rules, counts, cells: [{screen, profile, form, viewport, vw, vh, coarse, findings: [{rule, sev, el, text, detail, box}]}]}`; `box` is in CSS px). `publish.py` runs `scripts/build-lint-page.py`, which compares against the newest older snapshot that has `lint/lint.json`. A finding is the same if its screen, cell, rule, element and text match, wherever its box is. Each finding is marked `new` or `still`, and findings that disappeared from cells captured both times are listed as gone. The script writes `snapshots/<id>/lint/index.html`, `lint.json` and `summary.json`.
- **Summary for automation.** `snapshots/<id>/lint/summary.json` holds `{snapshot_id, sha, baseline, previous, new, total, fixed, by_severity: {error|warn|info: {total, new}}, cells, page}`. `total` and `new` count errors and warnings only; `new` is `null` on the first linted snapshot. The same `lint_total`, `lint_new` and `lint_errors` go into `meta.json` `stats` and into `state/last-capture.json` `stats`.
- **Pages.** The lint page groups findings by severity. Errors and warnings appear as cards with a crop of the screenshot showing the offending box (content-addressed in `site/assets/`); several elements with the same cause share a card. It has a "New only" toggle. The landing page shows a badge on each snapshot row (`N new / T lint`) linking to it.
- **No backfill.** Snapshots captured before lint existed have no DOM facts stored, so they have no lint page and no badge. The first linted snapshot is the baseline.

## Landing a PR

No session merges a PR. To ask for a merge, a session (or Bryce) adds the `land` label. `.github/workflows/land.yml` then merges it with a merge commit, using the workflow's own `GITHUB_TOKEN`, once all of these hold: not a draft, branch in this repo (no forks), no conflicts, and every check on the head commit (at least the `check` job from `check.yml`) passed. It merges exactly the commit it checked; a later push waits for its own checks. It re-checks on new labels, pushes, each finished `Check` run, every 30 minutes, and on manual dispatch. The `hold` label vetoes landing for as long as it is on the PR. A merge by `GITHUB_TOKEN` does not trigger push workflows, so after each Land run `land-deploy.yml` dispatches `deploy-pages.yml` if `main` changed the Pages site since the last successful deploy. Land never checks out or runs PR code.

## Local check

```bash
node scripts/detect-ui-changes.mjs          # prints JSON; uses GITHUB_TOKEN/GH_TOKEN if set
python3 scripts/build-archive-index.py
```

PRs also run `check.yml` (`actionlint`, `node --check scripts/*.mjs`, `py_compile scripts/*.py`, JSON validation of `config/` and `state/`); Land requires it to pass.
