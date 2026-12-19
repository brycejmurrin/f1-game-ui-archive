# In-race HUD capture (#74)

Before: `main` at 56b2ab9. After: this branch (`claude/archive-hud-race`). Both were shot locally
from f1-game `821d4d3bd2` (the snapshot #74 audited) on SwiftShader. Each image shows before on the
left and after on the right.

| Screen | Image |
|---|---|
| hudtouch, default/desktop | [hudtouch-default-desktop.jpg](hudtouch-default-desktop.jpg) |
| hudmanual, bryce/desktop | [hudmanual-bryce-desktop.jpg](hudmanual-bryce-desktop.jpg) |
| pause, default/desktop | [pause-default-desktop.jpg](pause-default-desktop.jpg) |
| hudbuttons, default/landscape | [hudbuttons-default-landscape.jpg](hudbuttons-default-landscape.jpg) |
| hudmanual, bryce/landscape | [hudmanual-bryce-landscape.jpg](hudmanual-bryce-landscape.jpg) |
| pause, default/landscape | [pause-default-landscape.jpg](pause-default-landscape.jpg) |

## Root cause

f1-game's gallery (`tools/ui/menu-capture.mjs` `bootPage`) boots every page with
`__apex.headless(true)` (render() is skipped) and `#game { visibility: hidden }`. The live-race
recipes in `tools/ui/menu-screens.mjs` (`hudtouch`, `hudbuttons`, `hudmanual`, `pause`) do start a
real Monza race (`enterMonza`, `__apex.go()`, `jump(0.2, 45)`). No frame of that race is ever drawn,
so the HUD was shot over black or over a stale garage frame. The race did start. The 3D view was
switched off on purpose, for speed.

`hud` and `hudpause` are a different case: they are f1-game's SurveyHud fakes, with no race by design
("Survey HUD (no race)"). `hudmock-*` (`tools/shot/hud-mock.mjs`) hides the canvases on purpose to
stay deterministic. It is now labelled "Race HUD mock (no race, on black)".

## Fix (`scripts/capture/hud.mjs`, `config/capture.json` `hud.in_race`)

This applies to a gallery screen rooted at `#hud` or `#pausemenu` over a live race. hook.mjs calls
`prepareRaceHud` right before layout-audit measures the screen:

1. `poseRaceHud`: freeze the sim with the player at `frac`/`speed`/`lateral` and snap the game camera.
   The HUD readouts are then the same every run. Before, speed, gear and AERO distance moved with
   runner speed (175 km/h on one run, 176 km/h on the next).
2. `renderRaceScene`: render one real track frame. It turns render on, waits two frames and the
   soft-GL present, then turns render off, the same steps as f1-game's own HUD survey.
3. `raceFrameStats`: sample the game canvas and re-render a black or mostly-black frame until it is
   lit, or until `lit.wait_ms` is spent.

The result is recorded in `capture.json` `shot_state[].race_hud`. Everything is undone at the next
screen start. The screens stay `unstable`, because the SwiftShader frame still differs a little
between runs (camera settle, sky time).

## Measurements (local, SwiftShader)

Readiness per cell (`render_ms` is the render step, `waited_ms` is the lit check after it):

| Screen | render_ms | waited_ms | re-renders |
|---|---|---|---|
| pause (first live-race screen of the page: shader warm-up) | 10.1-14.7 s | 23-1228 ms | 0 |
| hudtouch, hudbuttons, hudmanual (desktop) | 3.4-4.9 s | 16-1021 ms | 0 |
| hudtouch, hudbuttons, hudmanual (landscape) | 1.6-1.9 s | 9-497 ms | 0 |

Every cell was lit on its first frame, so one ceiling works for all screens:
`present_timeout_ms` 30 s, twice the slowest first frame, and `lit.wait_ms` 20 s.

Wall time for the four in-race screens, both profiles (8 shots):

| Form | main | this branch |
|---|---|---|
| desktop | 12 s | 45 s |
| landscape | 12 s | 33 s |

Almost all of the extra time is the rendered race frame, mostly the first one. The pose and the lit
check cost milliseconds. In a full plan these screens fall into gallery batches; the HUD batch is
separate. The `hudmock` batch (hud-mock, the slowest desktop job at about 6 min) is unchanged: the
in-race HUD code is off in the hud-mock run.

Self-test (f1-game b3bb255; screens title, settings, careerhub, hudmanual, hudpause, standings and
hudmock; run twice, then `stability.py --max-pct 0.1`): 76 images compared. 66 were identical in
pixels and 5 were noisy, all of them `hudmanual` (0.14-4.5%, allowed because it is unstable), with
0 failing. `hudmanual` was posed and lit in all 6 cells. Each run took about 3.5 min locally: the
gallery 92-96 s and hud-mock 112 s.
