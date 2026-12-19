# Review digest · 2026-12-19-933d5b72ad

45 of 96 screens changed vs 2026-12-19-9aa04f4513 (+17 unstable, likely 3D noise); biggest: selectcar 56.81% (default/desktop).

- Compare site: https://brycejmurrin.github.io/f1-game-ui-archive/snapshots/2026-12-19-933d5b72ad/compare/
- Commit: `933d5b72ad` Merge pull request #13979 from brycejmurrin/train/20261219T2247-13969-13972
- Baseline: 2026-12-19-9aa04f4513
- Images: 550 across 6 cells; screens new 0, changed 45, unstable-changed 17, same 34, gone 0
- Unstable screens (3D canvas noise; ignore pixel change unless the UI itself differs): cameratuner, flybyeditor, garage, garagewheels, hud, hudbuttons, hudlive, hudmanual, hudtouch, lightingtuner, lightingtunerfly, pause, photocontrols, results, resultsseason, steerphone, trackdesigner
- Lint: 0 findings from `lint/lint.json`

## Biggest changes

| screen | cell | % changed |
|---|---|---|
| selectcar | default/desktop | 56.81 |
| selectcar | bryce/desktop | 47.51 |
| garagelivery | default/desktop | 47.06 |
| selectcar | bryce/portrait | 44.44 |
| garagelivery | bryce/desktop | 41.95 |
| careergarage | default/desktop | 41.7 |
| careergarage | bryce/landscape | 39.4 |
| selectcar | bryce/landscape | 37.99 |
| garagelivery | bryce/landscape | 37.96 |
| daily | bryce/landscape | 36.77 |

## Near-duplicate screens (config/screen-aliases.json)

- datahub is an alias of dataschedule: The Data hub opens on its SCHEDULE tab (catalog view #dh-tab-schedule), and dataschedule opens the same hub and clicks that already-selected tab, so both show the same schedule panel: the images are byte-identical in all six cells on 2026-12-19-966c1a554b. datahub stays the flow-map parent of the other data* tabs. Measured: default/portrait 5.46%, bryce/portrait 4.75%, default/landscape 3.45%, bryce/landscape 6.17%, default/desktop 14.39%, bryce/desktop same image.
- hudpause is a variant of pause: The same pause sheet over the survey HUD with no race: only the session card differs (NO RACE / 'Your session is held here' instead of MONZA RACE . LAP 1/3). 0.3% of pixels differ in landscape, 5-15% in portrait and desktop where the card is taller. Measured: default/portrait 9.39%, bryce/portrait 15.22%, default/landscape 0.31%, bryce/landscape 0.29%, default/desktop 5.01%, bryce/desktop 5.31%.
- photocontrols is an alias of lightingtunerfly: Same catalog route as lightingtunerfly (#pc-toggle on the Lighting tuner), so it shows the same Lighting panel in free camera: 0.03-0.05% of pixels differ on phones. On desktop only the 3D backdrop differs (garage vs black). The real Pause > PHOTO door is the archive recipe pausephoto (#95). Measured: default/portrait 0.64%, bryce/portrait 4.61%, default/landscape 3.83%, bryce/landscape 1.33%, default/desktop 2.49%, bryce/desktop 1.15%.
- resultsseason is a variant of results: Results after a season round: title ROUND 1 - MONZA, a 'Round objective missed' line and RETURN TO CAREER instead of RACE AGAIN. 0.6% of pixels differ on desktop, 3-11% on phones. Measured: default/portrait 15.58%, bryce/portrait 9.8%, default/landscape 18.76%, bryce/landscape 8.33%, default/desktop 0.64%, bryce/desktop 0.65%.
- Not shot by design in some cells: hudmock-all-on-chase, hudmock-all-on-cockpit, hudmock-all-on-helmet, hudmock-all-on-hood, hudmock-all-on-tv, hudmock-shipped-chase, hudmock-shipped-cockpit, hudmock-shipped-helmet, hudmock-shipped-hood, hudmock-shipped-tv: f1-game's HUD mock (tools/shot/hud-mock.mjs) has no portrait layout: the race HUD is landscape-only on phones, so hudmock-* is shot in landscape and desktop only
- Not shot by design in some cells: phonepad: the door only exists on touch devices (phones), so there is no desktop screen
- Not shot by design in some cells: steerphone: the door is hidden on touch devices (mouse/trackpad only), so there is no phone screen

All screens: [all.html](all.html) (24 sheets)

## Contact sheets

- default/portrait: 47 changed, 0 new of 85: [sheets/default-portrait-1.jpg](sheets/default-portrait-1.jpg), [sheets/default-portrait-2.jpg](sheets/default-portrait-2.jpg), [sheets/default-portrait-3.jpg](sheets/default-portrait-3.jpg); not on sheets: hudmanual, resultsseason, results, hudtouch, hudbuttons, garage, trackdesigner, cameratuner, lightingtunerfly, lightingtuner, flybyeditor
- bryce/portrait: 48 changed, 0 new of 85: [sheets/bryce-portrait-1.jpg](sheets/bryce-portrait-1.jpg), [sheets/bryce-portrait-2.jpg](sheets/bryce-portrait-2.jpg), [sheets/bryce-portrait-3.jpg](sheets/bryce-portrait-3.jpg); not on sheets: hudlive, cameratuner, lightingtuner, hudmanual, hudbuttons, hudtouch, lightingtunerfly, trackdesigner, photocontrols, results, resultsseason, flybyeditor
- default/landscape: 43 changed, 0 new of 95: [sheets/default-landscape-1.jpg](sheets/default-landscape-1.jpg), [sheets/default-landscape-2.jpg](sheets/default-landscape-2.jpg), [sheets/default-landscape-3.jpg](sheets/default-landscape-3.jpg); not on sheets: hudbuttons, lightingtuner, trackdesigner, lightingtunerfly, results, photocontrols, flybyeditor
- bryce/landscape: 44 changed, 0 new of 95: [sheets/bryce-landscape-1.jpg](sheets/bryce-landscape-1.jpg), [sheets/bryce-landscape-2.jpg](sheets/bryce-landscape-2.jpg), [sheets/bryce-landscape-3.jpg](sheets/bryce-landscape-3.jpg); not on sheets: photocontrols, hudbuttons, resultsseason, results, lightingtunerfly, lightingtuner, trackdesigner, pause
- default/desktop: 35 changed, 0 new of 95: [sheets/default-desktop-1.jpg](sheets/default-desktop-1.jpg), [sheets/default-desktop-2.jpg](sheets/default-desktop-2.jpg), [sheets/default-desktop-3.jpg](sheets/default-desktop-3.jpg)
- bryce/desktop: 36 changed, 0 new of 95: [sheets/bryce-desktop-1.jpg](sheets/bryce-desktop-1.jpg), [sheets/bryce-desktop-2.jpg](sheets/bryce-desktop-2.jpg), [sheets/bryce-desktop-3.jpg](sheets/bryce-desktop-3.jpg)
