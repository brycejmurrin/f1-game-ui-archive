# f1-game-ui-archive

Automated archive of the **live deployed UI** of [brycejmurrin/f1-game](https://github.com/brycejmurrin/f1-game). When the live GitHub Pages build of f1-game changes UI-affecting files, a new snapshot (Default vs Bryce's settings compare site + UI flow map) is captured and replaces the previous one. Pages serves only the newest snapshot (id `<YYYY-MM-DD>-<short sha>`, see [Retention](docs/OPERATIONS.md#retention-publish-gate-and-storage)); older snapshots live in git history.

**Live site:** https://brycejmurrin.github.io/f1-game-ui-archive/

- Latest snapshot: [`latest/`](https://brycejmurrin.github.io/f1-game-ui-archive/latest/). Pages keeps only the newest snapshot (see [Retention](docs/OPERATIONS.md#retention-publish-gate-and-storage)); older ones live in git history.
- Seed snapshot: [`2026-12-18-03d0825dd1`](https://github.com/brycejmurrin/f1-game-ui-archive/tree/5d7c3439a17fcc8db0af802dae5085b5b17585c5/site/snapshots/2026-12-18-03d0825dd1) (git history; pruned from Pages) — 255 Default vs Bryce pairs (519 screenshots), UI flow map with 94 nodes / 141 edges, captured Fri Dec 18, 2026, 3:28 AM PT on three WebGL2.

**Agents:** start at [For agents](#for-agents) (find issues in the latest snapshot, or test a UI idea against it).

This repository only **reads** f1-game (public API + live Pages). It never pushes to or modifies f1-game.

## Quick start

| You want | Go to |
| --- | --- |
| Look at the current UI on a phone | [Gallery](https://brycejmurrin.github.io/f1-game-ui-archive/latest/gallery/) · [Review](https://brycejmurrin.github.io/f1-game-ui-archive/latest/review/) (swipe, tap for Default / Bryce, Flag) · [What changed](https://brycejmurrin.github.io/f1-game-ui-archive/latest/changes/) |
| A screenshot or DOM outline from an agent | [`latest/AGENTS.md`](https://brycejmurrin.github.io/f1-game-ui-archive/latest/AGENTS.md); repo-side reference: [docs/AGENTS.md](docs/AGENTS.md) |
| Screenshots of an unshipped f1-game commit | A `capture-request` issue, or a [candidate capture](docs/AGENTS.md#candidate-capture-try-a-ui-design-idea-before-it-ships) |
| How detect, capture, publish and Pages fit together | [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) |
| How a screen is shot (profiles, forms, readiness, watchdog, heavy lane, lint) | [docs/CAPTURE.md](docs/CAPTURE.md) |
| Land a PR, health, retention, security model | [docs/OPERATIONS.md](docs/OPERATIONS.md) |

Work on this repo:

```bash
node --test tests/*.test.mjs                         # unit tests (pip install pillow numpy for the image tests)
node scripts/capture/detect-ui-changes.mjs           # what would the detector do now? (prints JSON)
python3 scripts/site/build-archive-index.py          # rebuild the landing page, history and latest/ from site/
```

Then add the `land` label to your PR ([Landing a PR](docs/OPERATIONS.md#landing-a-pr)).

## For agents

**Just need a screenshot of a live screen?** Don't boot the game:
`curl -sO https://brycejmurrin.github.io/f1-game-ui-archive/latest/apex-shot.mjs && node apex-shot.mjs <screen> [profile/form] [--sha <f1-game sha>] [--dom]`.
The full guide is [`latest/AGENTS.md`](https://brycejmurrin.github.io/f1-game-ui-archive/latest/AGENTS.md). The manifest, the review tools in a checkout, and the digest and finding formats are in [docs/AGENTS.md](docs/AGENTS.md).

## Repository layout

```
scripts/capture/   the shoot path: detect, plan, batches, capture.mjs + hook, HUD, recipes, lint facts, candidates
scripts/publish/   merge the shoot parts, publish.py, the publish gate, the candidate publish job
scripts/site/      page builders: index, gallery, compare, flow map, changes, digest, lint page, agent manifest
scripts/ops/       retention prune, storage guard, health check, pipeline status, self-test gate
scripts/agent/     agent CLIs: review-compare, review-crop, flag-screen, ui-lint
config/  state/  fixtures/  tests/  site/ (what Pages serves)  docs/
```

File by file: [docs/ARCHITECTURE.md#structure](docs/ARCHITECTURE.md#structure).

## Track lighting

[Lighting gallery](site/lighting/) holds development screenshots separately from the automatically replaced live UI snapshot. After deployment, open [Track lighting](https://brycejmurrin.github.io/f1-game-ui-archive/lighting/) or use **More tools → Track lighting** on the home page. For a local preview run `python3 -m http.server --directory site 8000` and visit `http://localhost:8000/lighting/`.

Import completed game wx-grid folders with Pillow installed. Give each run a unique name such as `monaco-dawn-v2-review`. Keep the track name first. Both T1 and T5 must contain luminance.json and all 24 PNGs.

```sh
python3 scripts/site/import-lighting.py ../f1-game/artifacts/lighting/monaco-all-review
```

The importer appends to `site/lighting/index.json` and stores exact PNGs once by SHA-256 in `site/lighting/images/`. Repeating an unchanged import is safe. Changed content requires a new run name. Only pass folders cleared for public release. No logs, private notes or ZIPs are needed. These images persist outside snapshot pruning and count toward the Pages storage budget.

Sets are ordered by report time. Initial is the unqualified run name. Before, road, night, rain, style and all refer to iterations of the lighting work. A later set can reuse unchanged frames. The report time describes the set, not necessarily each image. Compare like cameras, seeds and render settings using the capture data.

### Lighting changes

Open [Lighting changes](site/lighting/changes.html) for a cross-circuit gallery.
The first-to-latest view compares the earliest and newest completed passes for each matching camera and render setup. Every revision shows each consecutive change, including reversals. Both modes skip identical PNGs. A circuit with a single pass has no comparison yet. Image differences can include weather effects and do not by themselves prove an improvement. Select a pair to drag the divider, browse revisions and compare the full-frame brightness. The gallery link preserves the filters, sort order and page.

[Light studies](site/lighting/studies.html) compares the circuit palette pass with the follow-up sky and weather pass. This separate contact sheet accepts matched pairs of views at Turns 1 and 5 without claiming complete grids. A circuit pair limits the condition menu to common captures. Without JavaScript the full contact sheet is still readable. The settings tab includes all 52 circuits. Study images live in `site/lighting/studies/` by SHA-256, reusing complete-grid images when available.
