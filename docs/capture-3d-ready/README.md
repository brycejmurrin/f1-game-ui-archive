# Black 3D backgrounds: root cause and fix (#74 row 4)

## Root cause
f1-game's gallery (`tools/ui/menu-capture.mjs` `bootPage`, `hideGame: true`) boots every cell with
`__apex.headless(true)`, which skips `render()`, and sets `#game` (the race's 3D canvas) to `visibility: hidden`.
Menus don't need the race view. The tuner and free-camera screens, though, *are* the race view: lighting tuner,
free camera, photo controls, camera tuner and flyby editor. So they came out black, or showed a stale backdrop
(the Haas garage) by luck.

This is not a readiness-timing problem: a shot taken 1 ms after `open()` is just as black. Measured in-page on a
black cell: `#game` and `#game-soft` were both `visibility: hidden`, and the topmost element at the scene points
was `BODY`. #92's whole-frame check (`blank_max_pct` 60) skipped some of these cells and let others through:
a black scene behind a large panel is only about 60% of the frame.

The published snapshot 2026-12-19-78ae42e329 was captured by run head `0bfcd89`, before #92. The "after #92"
list in #98 / docs/screens-extras is therefore a pre-readiness list. The local runs below are the after-#92 evidence.

## Fix (scripts/capture/readiness.mjs; one undo block in hook.mjs)
- **`scene: true`** (garage*, photostudio*, the tuners): the visible 3D scene must be drawn. This is judged on
  the grid points whose topmost element is a `<canvas>`, so UI panels covering the scene don't count. At most
  `scene_black_max_pct` (80) % of those points may be near-black, and their mean luma must be at least
  `scene_min_luma` (12). If fewer than 12 scene points are visible, the check passes.
- **`reveal_scene: true`** (lightingtuner*, photocontrols, cameratuner, flybyeditor): before each stability check,
  `revealScene` shows `#game`, paints 3 frames with headless off, then turns headless back on. The drawn
  frame then holds still for the two-frame stability check and the shot. Leaving the race rendering live made
  the frames differ by about 10% and starved `page.screenshot` on software GL. The between-cell
  `undoShotState` hides `#game` again.
- As before: a cell not ready within its budget is skipped, re-tried alone at `retry_scale` 2x, then left
  skipped with the reason (`3D scene not drawn (N% of M scene points black, luma L)`).
- `capture.json` `ready` now records `scene` `{points, blackPct, luma}` and `reveal` `{revealed, frames, ms, was}`.

## Evidence (local, f1-game 78ae42e329, all 6 cells)
Before/after sheets (columns: the published snapshot, main with #92 readiness, this PR):
`before-after-portrait.jpg`, `before-after-landscape.jpg`, `before-after-desktop.jpg`.

- **main (#92):** 30 tuner cells: **12 skipped** "not ready (frame mostly black)". Of the 18 shot, the
  free-camera / photo-controls / tuner cells in portrait and Bryce landscape/desktop are black.
- **this PR:** lightingtuner, lightingtunerfly, photocontrols, cameratuner, flybyeditor, photostudio and garage
  on 6 cells: **42/42 shot, 0 skipped**. One garage default/portrait cell failed the scene check in the sweep
  (85% black, luma 8.5) and passed on the retry pass alone. That is the gate doing its job.
- The Bryce cells show the helmet-cam visor rim (Bryce's camera is HELMET).

Per-cell scene stats (this PR):

| screen | cell | ready from open | scene points | scene black | luma | reveal |
|---|---|---|---|---|---|---|
| cameratuner | default/landscape | 2.7 s | 422 | 36.7% | 56.5 | 3 frames, 954 ms |
| cameratuner | default/portrait | 4.7 s | 312 | 72.8% | 16.7 | 3 frames, 1065 ms |
| cameratuner | bryce/landscape | 4.1 s | 422 | 16.4% | 73.8 | 3 frames, 1572 ms |
| cameratuner | bryce/portrait | 3.5 s | 312 | 23.4% | 41 | 3 frames, 1014 ms |
| cameratuner | default/desktop | 8.1 s | 408 | 22.5% | 68.7 | 3 frames, 4760 ms |
| cameratuner | bryce/desktop | 11.5 s | 408 | 19.1% | 67.9 | 3 frames, 2063 ms |
| flybyeditor | default/landscape | 2.5 s | 422 | 30.8% | 44.6 | 3 frames, 702 ms |
| flybyeditor | bryce/landscape | 2.9 s | 422 | 18% | 53.1 | 3 frames, 843 ms |
| flybyeditor | default/portrait | 4.3 s | 312 | 32.7% | 24 | 3 frames, 1899 ms |
| flybyeditor | bryce/portrait | 4.5 s | 312 | 17.9% | 32.8 | 3 frames, 674 ms |
| flybyeditor | default/desktop | 12.3 s | 408 | 16.9% | 66 | 3 frames, 3978 ms |
| flybyeditor | bryce/desktop | 9.4 s | 408 | 13% | 62.1 | 3 frames, 1241 ms |
| garage | default/landscape | 2.2 s | 324 | 61.4% | 26.6 | - |
| garage | bryce/landscape | 2.2 s | 304 | 45.1% | 37.3 | - |
| garage | bryce/portrait | 2.6 s | 312 | 37.8% | 65.7 | - |
| garage | default/desktop | 3.1 s | 376 | 46.3% | 39.1 | - |
| garage | bryce/desktop | 3.2 s | 329 | 30.1% | 70.6 | - |
| garage | default/portrait | 6.2 s | 136 | 77.9% | 17.8 | - |
| lightingtuner | default/landscape | 7.1 s | 422 | 58.8% | 29.2 | 3 frames, 2636 ms |
| lightingtuner | default/portrait | 14.1 s | 312 | 72.8% | 16.7 | 3 frames, 3054 ms |
| lightingtuner | bryce/landscape | 8.1 s | 369 | 13.3% | 66 | 3 frames, 3050 ms |
| lightingtuner | bryce/portrait | 12.7 s | 312 | 23.4% | 41 | 3 frames, 4846 ms |
| lightingtuner | default/desktop | 16.4 s | 408 | 42.4% | 39.3 | 3 frames, 2280 ms |
| lightingtuner | bryce/desktop | 17.4 s | 369 | 9.5% | 85.1 | 3 frames, 2430 ms |
| lightingtunerfly | default/landscape | 3.2 s | 303 | 30% | 49.3 | 3 frames, 937 ms |
| lightingtunerfly | bryce/landscape | 6.2 s | 192 | 20.3% | 52.7 | 3 frames, 2934 ms |
| lightingtunerfly | default/portrait | 4.8 s | 195 | 64.6% | 21 | 3 frames, 1025 ms |
| lightingtunerfly | bryce/portrait | 7.0 s | 195 | 59% | 30.2 | 3 frames, 3219 ms |
| lightingtunerfly | default/desktop | 6.0 s | 380 | 18.4% | 82.6 | 3 frames, 2193 ms |
| lightingtunerfly | bryce/desktop | 7.2 s | 294 | 27.9% | 58 | 3 frames, 2929 ms |
| photocontrols | default/landscape | 3.3 s | 303 | 32.3% | 46.5 | 3 frames, 968 ms |
| photocontrols | bryce/landscape | 5.5 s | 192 | 20.8% | 52.7 | 3 frames, 2214 ms |
| photocontrols | default/portrait | 4.4 s | 195 | 64.6% | 21 | 3 frames, 1730 ms |
| photocontrols | bryce/portrait | 6.5 s | 195 | 59% | 30.2 | 3 frames, 2726 ms |
| photocontrols | default/desktop | 8.5 s | 380 | 17.4% | 75.8 | 3 frames, 4171 ms |
| photocontrols | bryce/desktop | 7.2 s | 294 | 27.2% | 57.7 | 3 frames, 2918 ms |
| photostudio | default/portrait | 14.9 s | 356 | 72.5% | 17.1 | - |
| photostudio | default/landscape | 13.9 s | 439 | 58.3% | 26.7 | - |
| photostudio | bryce/landscape | 8.8 s | 415 | 43.4% | 45.9 | - |
| photostudio | bryce/portrait | 12.2 s | 356 | 59.6% | 28.9 | - |
| photostudio | default/desktop | 18.2 s | 408 | 44.1% | 39.6 | - |
| photostudio | bryce/desktop | 12.4 s | 408 | 29.4% | 69.3 | - |

## Photo Studio and the garage exterior (run 50536461902, #77)

The `photostudio` recipe (f1-game `openPhotoStudio`) draws with headless off until one soft present, then
turns headless back on, so the shot was whatever frame that present caught. At that point the garage exterior
(`__apex.garagePrebuild().exterior`, js/garage/exterior.js) is usually still `loading`, and the bay draws its
bright fallback floor (js/garage/scene.js `exteriorFallbackMesh`). Once the exterior is `ready`, the next frame
takes the exterior's lighting and the mirror floor and is much darker. Run 50536461902 (landscape b7) presented
after the load, twice: `not ready after 30s / 60s (frame mostly black (63.2%))`. A drawn frame failed
`blank_max_pct` 60, and headless held that same frame through the retry.

Local, f1-game 966c1a554b, ios-iphone-landscape: 39.8-41.7 % near-black while the exterior loads, 62.7-64.1 %
once it is ready (with and without the archive's determinism). The value stays the same over 80 more frames,
and the darkening comes exactly when the status flips to `ready`. photostudiocircuit draws the track world, and
its frame is the same either way (23 % -> 22 %).

Fix: `photostudio*` has `settle` (exterior not loading / failed; waited for **without** painting, because a
paint every second during the load stretched it from 10-15 s to over 60 s and 3 of 12 cells ran out of time),
then `reveal_scene` + `freeze_scene` paint the settled scene and await f1-game's present. homeReady, which the
home scene clears when the exterior arrives, is painted for only after settle. photostudiocircuit is revealed
and frozen too, with its default thresholds.

Thresholds (exterior settled, presented frame, same scene grid; "undrawn" = the same frame with #game /
#game-soft hidden):

| cell | drawn: frame / scene black / luma | undrawn: frame / scene black / luma |
|---|---|---|
| ios-iphone-landscape | 62.7 % / 82.4 % / 9.3 | 75.1 % / 100 % / 12.1 |
| ios-iphone-portrait | 46.2 % / 78.1 % / 9.3 | 59.6 % / 100 % / 12.2 |
| desktop-1440x900 | 59.3 % / 76.9 % / 14.8 | 76.7 % / 100 % / 12.4 |
| bryce-standalone | 47.1 % / 66.9 % / 26.4 | 67.7 % / 100 % / 11.9 |
| bryce-portrait | 40.6 % / 65.7 % / 22.7 | 59.6 % / 100 % / 12.2 |
| desktop-macbook-pro-16-m4 | 60.2 % / 78 % / 14.9 | 77.6 % / 100 % / 12.4 |

Scene black % separates drawn from undrawn (82.4 or less vs 100), so `scene_black_max_pct` is 90. Luma does
not, because the dark bay is darker than the page behind it, so `scene_min_luma` 6 only rejects a black clear.
Whole-frame black overlaps across cells (portrait undrawn 59.6 is below landscape drawn 62.7), so
`blank_max_pct` is 70 and the scene grid decides.
