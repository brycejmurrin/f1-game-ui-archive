# Review digest · 2026-12-19-30f410eb45

49 of 96 screens changed vs 2026-12-19-a783ae22c4 (+15 unstable, likely 3D noise); biggest: garagelivery 46.3% (default/desktop).

- Compare site: https://brycejmurrin.github.io/f1-game-ui-archive/snapshots/2026-12-19-30f410eb45/compare/
- Commit: `30f410eb45` Merge pull request #13981 from brycejmurrin/train/20261219T2317-13940-on13980
- Baseline: 2026-12-19-a783ae22c4
- Images: 550 across 6 cells; screens new 0, changed 49, unstable-changed 15, same 32, gone 0
- Unstable screens (3D canvas noise; ignore pixel change unless the UI itself differs): cameratuner, garage, garagewheels, hud, hudbuttons, hudlive, hudmanual, hudtouch, lightingtuner, lightingtunerfly, pause, photocontrols, results, resultsseason, steerphone
- Lint: 0 findings from `lint/lint.json`

## Biggest changes

| screen | cell | % changed |
|---|---|---|
| garagelivery | default/desktop | 46.3 |
| garageteam | bryce/desktop | 44.66 |
| garageteam | default/desktop | 37.27 |
| garageteam | bryce/landscape | 36.27 |
| garagelivery | bryce/portrait | 36.08 |
| selectcar | default/landscape | 32.57 |
| garagelivery | default/landscape | 32.01 |
| selectcar | bryce/landscape | 31.46 |
| garagelivery | bryce/desktop | 31.09 |
| selectcar | bryce/portrait | 30.56 |

## Near-duplicate screens (config/screen-aliases.json)

- datahub is an alias of dataschedule: The Data hub opens on its SCHEDULE tab (catalog view #dh-tab-schedule), and dataschedule opens the same hub and clicks that already-selected tab, so both show the same schedule panel: the images are byte-identical in all six cells on 2026-12-19-966c1a554b. datahub stays the flow-map parent of the other data* tabs. Measured: default/portrait 5.46%, bryce/portrait 4.84%, default/landscape 3.45%, bryce/landscape 5.29%, default/desktop same image, bryce/desktop same image.
- hudpause is a variant of pause: The same pause sheet over the survey HUD with no race: only the session card differs (NO RACE / 'Your session is held here' instead of MONZA RACE . LAP 1/3). 0.3% of pixels differ in landscape, 5-15% in portrait and desktop where the card is taller. Measured: default/portrait 11.33%, bryce/portrait 15.36%, default/landscape 4.98%, bryce/landscape 1.04%, default/desktop 9.71%, bryce/desktop 21.4%.
- photocontrols is an alias of lightingtunerfly: Same catalog route as lightingtunerfly (#pc-toggle on the Lighting tuner), so it shows the same Lighting panel in free camera: 0.03-0.05% of pixels differ on phones. On desktop only the 3D backdrop differs (garage vs black). The real Pause > PHOTO door is the archive recipe pausephoto (#95). Measured: default/portrait 0.78%, bryce/portrait 0.78%, default/landscape 0.19%, bryce/landscape 1.28%, default/desktop 2.55%, bryce/desktop 4.46%.
- resultsseason is a variant of results: Results after a season round: title ROUND 1 - MONZA, a 'Round objective missed' line and RETURN TO CAREER instead of RACE AGAIN. 0.6% of pixels differ on desktop, 3-11% on phones. Measured: default/portrait 7.77%, bryce/portrait 9.85%, default/landscape 21.45%, bryce/landscape 11.15%, default/desktop 6.19%, bryce/desktop 8.92%.
- Not shot by design in some cells: hudmock-all-on-chase, hudmock-all-on-cockpit, hudmock-all-on-helmet, hudmock-all-on-hood, hudmock-all-on-tv, hudmock-shipped-chase, hudmock-shipped-cockpit, hudmock-shipped-helmet, hudmock-shipped-hood, hudmock-shipped-tv: f1-game's HUD mock (tools/shot/hud-mock.mjs) has no portrait layout: the race HUD is landscape-only on phones, so hudmock-* is shot in landscape and desktop only
- Not shot by design in some cells: phonepad: the door only exists on touch devices (phones), so there is no desktop screen
- Not shot by design in some cells: steerphone: the door is hidden on touch devices (mouse/trackpad only), so there is no phone screen

All screens: [all.html](all.html) (24 sheets)

## Contact sheets

- default/portrait: 39 changed, 0 new of 85: [sheets/default-portrait-1.jpg](sheets/default-portrait-1.jpg), [sheets/default-portrait-2.jpg](sheets/default-portrait-2.jpg), [sheets/default-portrait-3.jpg](sheets/default-portrait-3.jpg); not on sheets: hud, photocontrols, lightingtunerfly
- bryce/portrait: 37 changed, 0 new of 85: [sheets/bryce-portrait-1.jpg](sheets/bryce-portrait-1.jpg), [sheets/bryce-portrait-2.jpg](sheets/bryce-portrait-2.jpg), [sheets/bryce-portrait-3.jpg](sheets/bryce-portrait-3.jpg); not on sheets: results
- default/landscape: 45 changed, 0 new of 95: [sheets/default-landscape-1.jpg](sheets/default-landscape-1.jpg), [sheets/default-landscape-2.jpg](sheets/default-landscape-2.jpg), [sheets/default-landscape-3.jpg](sheets/default-landscape-3.jpg); not on sheets: results, lightingtuner, garage, hudbuttons, resultsseason, lightingtunerfly, photocontrols, hud, hudlive
- bryce/landscape: 44 changed, 0 new of 95: [sheets/bryce-landscape-1.jpg](sheets/bryce-landscape-1.jpg), [sheets/bryce-landscape-2.jpg](sheets/bryce-landscape-2.jpg), [sheets/bryce-landscape-3.jpg](sheets/bryce-landscape-3.jpg); not on sheets: lightingtuner, hudbuttons, hudmanual, results, resultsseason, hud, photocontrols, hudlive
- default/desktop: 30 changed, 0 new of 95: [sheets/default-desktop-1.jpg](sheets/default-desktop-1.jpg), [sheets/default-desktop-2.jpg](sheets/default-desktop-2.jpg), [sheets/default-desktop-3.jpg](sheets/default-desktop-3.jpg)
- bryce/desktop: 32 changed, 0 new of 95: [sheets/bryce-desktop-1.jpg](sheets/bryce-desktop-1.jpg), [sheets/bryce-desktop-2.jpg](sheets/bryce-desktop-2.jpg), [sheets/bryce-desktop-3.jpg](sheets/bryce-desktop-3.jpg)
