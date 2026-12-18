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
site/                         What GitHub Pages serves
  index.html                  Landing page: latest snapshot + snapshot history
  history.json                Machine-readable snapshot list (newest first)
  latest/                     Redirects to the newest snapshot's compare site
  snapshots/<YYYY-MM-DD>-<sha>/
    meta.json                 Snapshot metadata
    compare/                  Interactive compare site (index.html + web/*.webp)
    flow-map/                 ui-flow-map.{html,png,svg,json,mmd}
.github/workflows/deploy-pages.yml      Publishes site/ to GitHub Pages on push to main
.github/workflows/detect-ui-changes.yml Checks every 30 min and opens a ui-change-detected issue
```

## How UI-change detection works

1. `detect-ui-changes.yml` runs on `repository_dispatch` (`f1-game-pages-deployed`) from `f1-game` (plus manual `workflow_dispatch`) (and on demand).
2. `scripts/detect-ui-changes.mjs` resolves the **live deployed SHA** of https://brycejmurrin.github.io/f1-game/ from the `apex-sha` meta tag in the live shell, falling back to the latest successful `github-pages` deployment, the latest successful `pages.yml` run on `claude/f1-game-project-26h3ng`, then the branch tip.
3. If that SHA equals `last_captured_sha` in `state/last-capture.json`, nothing changed.
4. Otherwise it computes the net file diff between the two commits (recursive git trees, exact even past the Compare API's 300-file cap) and keeps files matching `config/ui-paths.json` `include` but not `exclude`: CSS, HTML shells, `js/ui`, `js/garage`, `js/overlay`, UI/HUD/menu/settings/panel modules, locales, fonts, icons and `learn/`; minus docs, tests, tools, workflows, native app shells, etc.
5. If any UI files matched, it opens an issue labeled `ui-change-detected` in this repo, or updates the open issue already tracking that SHA so there are no duplicates, listing the new SHA, the compare URL and the matched files.

## Adding a new snapshot

1. Capture the Default vs Bryce screenshot set and UI flow map for the new deployed SHA (three WebGL2).
2. Build the compare site with `scripts/build-compare-site.py` and copy `linked/index.html` + `linked/web/` to `site/snapshots/<YYYY-MM-DD>-<shortsha>/compare/`, and the flow map files to `.../flow-map/`.
3. Write `site/snapshots/<YYYY-MM-DD>-<shortsha>/meta.json` (same shape as the seed snapshot).
4. Update `state/last-capture.json` to the new SHA, snapshot id, capture time and stats.
5. Run `python3 scripts/build-archive-index.py`, commit and push to `main`; `deploy-pages.yml` republishes Pages.
6. Close the matching `ui-change-detected` issue.

## Capturing screenshots in this repo

Design: issue #5. `scripts/capture/capture.mjs` shoots the UI from an **f1-game checkout at a given SHA** using f1-game's own `tools/ui/layout-audit.mjs --gallery` (its screen catalog and routes are right for that SHA), with `scripts/capture/hook.mjs` preloaded for determinism (reduced motion, clock fixed to the commit time, seeded `Math.random`, zero-length CSS animations) and for archive-only viewports.

```bash
git clone --depth 1 https://github.com/brycejmurrin/f1-game ../f1-game   # or fetch one SHA
(cd ../f1-game && npm ci --ignore-scripts && npx playwright install --with-deps chromium)
node scripts/capture/capture.mjs --f1-game ../f1-game --out capture/ [--screens title,settings]
python3 scripts/capture/stability.py capture-a/ capture-b/   # same SHA twice: pixel noise report
```

Output: `capture/images/<default|bryce>/<landscape|desktop>/<screen>.png`, `capture/ui-flow-map.json` and `capture/capture.json`, which `scripts/build-compare-site.py --gallery capture/ --flowmap capture/ui-flow-map.json` reads. Cells (profile x form -> f1-game viewport), the tool contract and the determinism knobs live in `config/capture.json`. Unit tests: `node --test tests/*.test.mjs`.

## Local check

```bash
node scripts/detect-ui-changes.mjs          # prints JSON; uses GITHUB_TOKEN/GH_TOKEN if set
python3 scripts/build-archive-index.py
```
