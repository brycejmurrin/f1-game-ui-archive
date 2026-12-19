# Review digest · 2026-12-19-a783ae22c4

37 of 96 screens changed vs 2026-12-19-933d5b72ad (+16 unstable, likely 3D noise); biggest: selectcar 51.93% (default/desktop).

- Compare site: https://brycejmurrin.github.io/f1-game-ui-archive/snapshots/2026-12-19-a783ae22c4/compare/
- Commit: `a783ae22c4` Merge pull request #13980 from brycejmurrin/train/20261219T2304-13966-13978-on13979
- Baseline: 2026-12-19-933d5b72ad
- Images: 550 across 6 cells; screens new 0, changed 37, unstable-changed 16, same 43, gone 0
- Unstable screens (3D canvas noise; ignore pixel change unless the UI itself differs): cameratuner, garage, garagewheels, hud, hudbuttons, hudlive, hudmanual, hudtouch, lightingtuner, lightingtunerfly, pause, photocontrols, results, resultsseason, steerphone, trackdesigner
- Lint: 0 findings from `lint/lint.json`

## Biggest changes

| screen | cell | % changed |
|---|---|---|
| selectcar | default/desktop | 51.93 |
| careergarage | bryce/landscape | 45.8 |
| selectcar | bryce/portrait | 42.84 |
| selectcar | bryce/desktop | 42.77 |
| garageteam | bryce/desktop | 42.69 |
| careergarage | default/landscape | 37.28 |
| garageteam | default/desktop | 37.24 |
| garageteam | bryce/portrait | 36.49 |
| selectcar | default/landscape | 36.12 |
| garageteam | bryce/landscape | 35.11 |

## Near-duplicate screens (config/screen-aliases.json)

- datahub is an alias of dataschedule: The Data hub opens on its SCHEDULE tab (catalog view #dh-tab-schedule), and dataschedule opens the same hub and clicks that already-selected tab, so both show the same schedule panel: the images are byte-identical in all six cells on 2026-12-19-966c1a554b. datahub stays the flow-map parent of the other data* tabs. Measured: default/portrait same image, bryce/portrait same image, default/landscape same image, bryce/landscape same image, default/desktop same image, bryce/desktop same image.
- hudpause is a variant of pause: The same pause sheet over the survey HUD with no race: only the session card differs (NO RACE / 'Your session is held here' instead of MONZA RACE . LAP 1/3). 0.3% of pixels differ in landscape, 5-15% in portrait and desktop where the card is taller. Measured: default/portrait 0.51%, bryce/portrait 0.53%, default/landscape 14.76%, bryce/landscape 15.98%, default/desktop 14.91%, bryce/desktop 27.93%.
- photocontrols is an alias of lightingtunerfly: Same catalog route as lightingtunerfly (#pc-toggle on the Lighting tuner), so it shows the same Lighting panel in free camera: 0.03-0.05% of pixels differ on phones. On desktop only the 3D backdrop differs (garage vs black). The real Pause > PHOTO door is the archive recipe pausephoto (#95). Measured: default/portrait 0.63%, bryce/portrait 0.82%, default/landscape 0.19%, bryce/landscape 1.42%, default/desktop 1.14%, bryce/desktop 0.23%.
- resultsseason is a variant of results: Results after a season round: title ROUND 1 - MONZA, a 'Round objective missed' line and RETURN TO CAREER instead of RACE AGAIN. 0.6% of pixels differ on desktop, 3-11% on phones. Measured: default/portrait 7.58%, bryce/portrait 9.96%, default/landscape 2.9%, bryce/landscape 2.93%, default/desktop 22.6%, bryce/desktop 9.12%.
- Not shot by design in some cells: hudmock-all-on-chase, hudmock-all-on-cockpit, hudmock-all-on-helmet, hudmock-all-on-hood, hudmock-all-on-tv, hudmock-shipped-chase, hudmock-shipped-cockpit, hudmock-shipped-helmet, hudmock-shipped-hood, hudmock-shipped-tv: f1-game's HUD mock (tools/shot/hud-mock.mjs) has no portrait layout: the race HUD is landscape-only on phones, so hudmock-* is shot in landscape and desktop only
- Not shot by design in some cells: phonepad: the door only exists on touch devices (phones), so there is no desktop screen
- Not shot by design in some cells: steerphone: the door is hidden on touch devices (mouse/trackpad only), so there is no phone screen

All screens: [all.html](all.html) (24 sheets)

## Contact sheets

- default/portrait: 35 changed, 0 new of 85: [sheets/default-portrait-1.jpg](sheets/default-portrait-1.jpg), [sheets/default-portrait-2.jpg](sheets/default-portrait-2.jpg), [sheets/default-portrait-3.jpg](sheets/default-portrait-3.jpg)
- bryce/portrait: 33 changed, 0 new of 85: [sheets/bryce-portrait-1.jpg](sheets/bryce-portrait-1.jpg), [sheets/bryce-portrait-2.jpg](sheets/bryce-portrait-2.jpg), [sheets/bryce-portrait-3.jpg](sheets/bryce-portrait-3.jpg)
- default/landscape: 39 changed, 0 new of 95: [sheets/default-landscape-1.jpg](sheets/default-landscape-1.jpg), [sheets/default-landscape-2.jpg](sheets/default-landscape-2.jpg), [sheets/default-landscape-3.jpg](sheets/default-landscape-3.jpg); not on sheets: resultsseason, lightingtunerfly, trackdesigner
- bryce/landscape: 35 changed, 0 new of 95: [sheets/bryce-landscape-1.jpg](sheets/bryce-landscape-1.jpg), [sheets/bryce-landscape-2.jpg](sheets/bryce-landscape-2.jpg), [sheets/bryce-landscape-3.jpg](sheets/bryce-landscape-3.jpg)
- default/desktop: 33 changed, 0 new of 95: [sheets/default-desktop-1.jpg](sheets/default-desktop-1.jpg), [sheets/default-desktop-2.jpg](sheets/default-desktop-2.jpg), [sheets/default-desktop-3.jpg](sheets/default-desktop-3.jpg)
- bryce/desktop: 30 changed, 0 new of 95: [sheets/bryce-desktop-1.jpg](sheets/bryce-desktop-1.jpg), [sheets/bryce-desktop-2.jpg](sheets/bryce-desktop-2.jpg), [sheets/bryce-desktop-3.jpg](sheets/bryce-desktop-3.jpg)
