# Review digest · 2026-12-19-96c29173d3

39 of 96 screens changed vs 2026-12-19-23c4d468f1 (+17 unstable, likely 3D noise); biggest: garagelivery 53.24% (default/desktop).

- Compare site: https://brycejmurrin.github.io/f1-game-ui-archive/snapshots/2026-12-19-96c29173d3/compare/
- Commit: `96c29173d3` Merge pull request #14027 from brycejmurrin/train/20261220T0316-13983-14009
- Baseline: 2026-12-19-23c4d468f1
- Images: 550 across 6 cells; screens new 0, changed 39, unstable-changed 17, same 40, gone 0
- Unstable screens (3D canvas noise; ignore pixel change unless the UI itself differs): cameratuner, flybyeditor, garage, garagewheels, hud, hudbuttons, hudlive, hudmanual, hudtouch, lightingtuner, lightingtunerfly, pause, photocontrols, results, resultsseason, steerphone, trackdesigner
- Lint: 0 findings from `lint/lint.json`

## Biggest changes

| screen | cell | % changed |
|---|---|---|
| garagelivery | default/desktop | 53.24 |
| careergarage | bryce/desktop | 48.89 |
| garageteam | default/desktop | 46.31 |
| selectcar | bryce/desktop | 41.81 |
| selectcar | bryce/landscape | 37.99 |
| selectcar | bryce/portrait | 37.14 |
| garageteam | bryce/portrait | 36.5 |
| garageteam | bryce/desktop | 32.31 |
| careergarage | default/landscape | 31.82 |
| pausequit | default/desktop | 27.37 |

## Near-duplicate screens (config/screen-aliases.json)

- datahub is an alias of dataschedule: The Data hub opens on its SCHEDULE tab (catalog view #dh-tab-schedule), and dataschedule opens the same hub and clicks that already-selected tab, so both show the same schedule panel: the images are byte-identical in all six cells on 2026-12-19-966c1a554b. datahub stays the flow-map parent of the other data* tabs. Measured: default/portrait 5.46%, bryce/portrait 4.84%, default/landscape 3.45%, bryce/landscape 5.29%, default/desktop 14.38%, bryce/desktop 9.2%.
- hudpause is a variant of pause: The same pause sheet over the survey HUD with no race: only the session card differs (NO RACE / 'Your session is held here' instead of MONZA RACE . LAP 1/3). 0.3% of pixels differ in landscape, 5-15% in portrait and desktop where the card is taller. Measured: default/portrait 16.98%, bryce/portrait 22.69%, default/landscape 14.76%, bryce/landscape 16.01%, default/desktop 9.19%, bryce/desktop 5.44%.
- photocontrols is an alias of lightingtunerfly: Same catalog route as lightingtunerfly (#pc-toggle on the Lighting tuner), so it shows the same Lighting panel in free camera: 0.03-0.05% of pixels differ on phones. On desktop only the 3D backdrop differs (garage vs black). The real Pause > PHOTO door is the archive recipe pausephoto (#95). Measured: default/portrait 3.07%, bryce/portrait 1.09%, default/landscape 3.8%, bryce/landscape 0.05%, default/desktop 1.71%, bryce/desktop 1.84%.
- resultsseason is a variant of results: Results after a season round: title ROUND 1 - MONZA, a 'Round objective missed' line and RETURN TO CAREER instead of RACE AGAIN. 0.6% of pixels differ on desktop, 3-11% on phones. Measured: default/portrait 14.72%, bryce/portrait 10.04%, default/landscape 2.9%, bryce/landscape 2.93%, default/desktop 0.55%, bryce/desktop 0.55%.
- Not shot by design in some cells: hudmock-all-on-chase, hudmock-all-on-cockpit, hudmock-all-on-helmet, hudmock-all-on-hood, hudmock-all-on-tv, hudmock-shipped-chase, hudmock-shipped-cockpit, hudmock-shipped-helmet, hudmock-shipped-hood, hudmock-shipped-tv: f1-game's HUD mock (tools/shot/hud-mock.mjs) has no portrait layout: the race HUD is landscape-only on phones, so hudmock-* is shot in landscape and desktop only
- Not shot by design in some cells: phonepad: the door only exists on touch devices (phones), so there is no desktop screen
- Not shot by design in some cells: steerphone: the door is hidden on touch devices (mouse/trackpad only), so there is no phone screen

All screens: [all.html](all.html) (24 sheets)

## Contact sheets

- default/portrait: 39 changed, 0 new of 85: [sheets/default-portrait-1.webp](sheets/default-portrait-1.webp), [sheets/default-portrait-2.webp](sheets/default-portrait-2.webp), [sheets/default-portrait-3.webp](sheets/default-portrait-3.webp); not on sheets: lightingtunerfly, lightingtuner, trackdesigner
- bryce/portrait: 33 changed, 0 new of 85: [sheets/bryce-portrait-1.webp](sheets/bryce-portrait-1.webp), [sheets/bryce-portrait-2.webp](sheets/bryce-portrait-2.webp), [sheets/bryce-portrait-3.webp](sheets/bryce-portrait-3.webp)
- default/landscape: 38 changed, 0 new of 95: [sheets/default-landscape-1.webp](sheets/default-landscape-1.webp), [sheets/default-landscape-2.webp](sheets/default-landscape-2.webp), [sheets/default-landscape-3.webp](sheets/default-landscape-3.webp); not on sheets: resultsseason, lightingtunerfly
- bryce/landscape: 39 changed, 0 new of 95: [sheets/bryce-landscape-1.webp](sheets/bryce-landscape-1.webp), [sheets/bryce-landscape-2.webp](sheets/bryce-landscape-2.webp), [sheets/bryce-landscape-3.webp](sheets/bryce-landscape-3.webp); not on sheets: lightingtunerfly, photocontrols, pause
- default/desktop: 32 changed, 0 new of 95: [sheets/default-desktop-1.webp](sheets/default-desktop-1.webp), [sheets/default-desktop-2.webp](sheets/default-desktop-2.webp), [sheets/default-desktop-3.webp](sheets/default-desktop-3.webp)
- bryce/desktop: 35 changed, 0 new of 95: [sheets/bryce-desktop-1.webp](sheets/bryce-desktop-1.webp), [sheets/bryce-desktop-2.webp](sheets/bryce-desktop-2.webp), [sheets/bryce-desktop-3.webp](sheets/bryce-desktop-3.webp)
