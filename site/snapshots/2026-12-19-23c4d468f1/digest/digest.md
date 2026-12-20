# Review digest · 2026-12-19-23c4d468f1

39 of 96 screens changed vs 2026-12-19-ddff927d42 (+18 unstable, likely 3D noise); biggest: garagelivery 47.36% (bryce/desktop).

- Compare site: https://brycejmurrin.github.io/f1-game-ui-archive/snapshots/2026-12-19-23c4d468f1/compare/
- Commit: `23c4d468f1` Merge pull request #13985 from brycejmurrin/train/20261220T0232-13968-13973
- Baseline: 2026-12-19-ddff927d42
- Images: 550 across 6 cells; screens new 0, changed 39, unstable-changed 18, same 39, gone 0
- Unstable screens (3D canvas noise; ignore pixel change unless the UI itself differs): cameratuner, flybyeditor, garage, garagewheels, hud, hudbuttons, hudlive, hudmanual, hudtouch, lightingtuner, lightingtunerfly, pause, photocontrols, photostudio, results, resultsseason, steerphone, trackdesigner
- Lint: 0 findings from `lint/lint.json`

## Biggest changes

| screen | cell | % changed |
|---|---|---|
| garagelivery | bryce/desktop | 47.36 |
| selectcar | bryce/portrait | 41.82 |
| careergarage | bryce/landscape | 37.98 |
| selectcar | bryce/landscape | 37.98 |
| garageteam | bryce/landscape | 37.97 |
| careergarage | bryce/portrait | 36.23 |
| garagelivery | bryce/landscape | 35.16 |
| careergarage | default/landscape | 31.82 |
| careergarage | bryce/desktop | 25.92 |
| pauseinputs | default/desktop | 25.51 |

## Near-duplicate screens (config/screen-aliases.json)

- datahub is an alias of dataschedule: The Data hub opens on its SCHEDULE tab (catalog view #dh-tab-schedule), and dataschedule opens the same hub and clicks that already-selected tab, so both show the same schedule panel: the images are byte-identical in all six cells on 2026-12-19-966c1a554b. datahub stays the flow-map parent of the other data* tabs. Measured: default/portrait 0.0%, bryce/portrait 0.0%, default/landscape same image, bryce/landscape same image, default/desktop same image, bryce/desktop same image.
- hudpause is a variant of pause: The same pause sheet over the survey HUD with no race: only the session card differs (NO RACE / 'Your session is held here' instead of MONZA RACE . LAP 1/3). 0.3% of pixels differ in landscape, 5-15% in portrait and desktop where the card is taller. Measured: default/portrait 9.41%, bryce/portrait 15.22%, default/landscape 13.32%, bryce/landscape 15.78%, default/desktop 9.71%, bryce/desktop 21.37%.
- photocontrols is an alias of lightingtunerfly: Same catalog route as lightingtunerfly (#pc-toggle on the Lighting tuner), so it shows the same Lighting panel in free camera: 0.03-0.05% of pixels differ on phones. On desktop only the 3D backdrop differs (garage vs black). The real Pause > PHOTO door is the archive recipe pausephoto (#95). Measured: default/portrait 0.69%, bryce/portrait 0.04%, default/landscape 1.19%, bryce/landscape 1.35%, default/desktop 2.49%, bryce/desktop 1.01%.
- resultsseason is a variant of results: Results after a season round: title ROUND 1 - MONZA, a 'Round objective missed' line and RETURN TO CAREER instead of RACE AGAIN. 0.6% of pixels differ on desktop, 3-11% on phones. Measured: default/portrait 15.76%, bryce/portrait 9.85%, default/landscape 18.83%, bryce/landscape 8.43%, default/desktop 22.49%, bryce/desktop 9.35%.
- Not shot by design in some cells: hudmock-all-on-chase, hudmock-all-on-cockpit, hudmock-all-on-helmet, hudmock-all-on-hood, hudmock-all-on-tv, hudmock-shipped-chase, hudmock-shipped-cockpit, hudmock-shipped-helmet, hudmock-shipped-hood, hudmock-shipped-tv: f1-game's HUD mock (tools/shot/hud-mock.mjs) has no portrait layout: the race HUD is landscape-only on phones, so hudmock-* is shot in landscape and desktop only
- Not shot by design in some cells: phonepad: the door only exists on touch devices (phones), so there is no desktop screen
- Not shot by design in some cells: steerphone: the door is hidden on touch devices (mouse/trackpad only), so there is no phone screen

All screens: [all.html](all.html) (24 sheets)

## Contact sheets

- default/portrait: 39 changed, 0 new of 85: [sheets/default-portrait-1.webp](sheets/default-portrait-1.webp), [sheets/default-portrait-2.webp](sheets/default-portrait-2.webp), [sheets/default-portrait-3.webp](sheets/default-portrait-3.webp); not on sheets: trackdesigner, flybyeditor, hudlive
- bryce/portrait: 35 changed, 0 new of 85: [sheets/bryce-portrait-1.webp](sheets/bryce-portrait-1.webp), [sheets/bryce-portrait-2.webp](sheets/bryce-portrait-2.webp), [sheets/bryce-portrait-3.webp](sheets/bryce-portrait-3.webp)
- default/landscape: 37 changed, 0 new of 95: [sheets/default-landscape-1.webp](sheets/default-landscape-1.webp), [sheets/default-landscape-2.webp](sheets/default-landscape-2.webp), [sheets/default-landscape-3.webp](sheets/default-landscape-3.webp); not on sheets: resultsseason
- bryce/landscape: 39 changed, 0 new of 95: [sheets/bryce-landscape-1.webp](sheets/bryce-landscape-1.webp), [sheets/bryce-landscape-2.webp](sheets/bryce-landscape-2.webp), [sheets/bryce-landscape-3.webp](sheets/bryce-landscape-3.webp); not on sheets: pause, hudmanual, resultsseason
- default/desktop: 24 changed, 0 new of 95: [sheets/default-desktop-1.webp](sheets/default-desktop-1.webp), [sheets/default-desktop-2.webp](sheets/default-desktop-2.webp)
- bryce/desktop: 24 changed, 0 new of 95: [sheets/bryce-desktop-1.webp](sheets/bryce-desktop-1.webp), [sheets/bryce-desktop-2.webp](sheets/bryce-desktop-2.webp)
