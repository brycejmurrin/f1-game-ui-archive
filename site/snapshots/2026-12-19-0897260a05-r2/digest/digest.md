# Review digest · 2026-12-19-0897260a05-r2

49 of 96 screens changed vs 2026-12-19-0897260a05 (+18 unstable, likely 3D noise); biggest: pausephoto 58.04% (default/desktop).

- Compare site: https://brycejmurrin.github.io/f1-game-ui-archive/snapshots/2026-12-19-0897260a05-r2/compare/
- Commit: `0897260a05` Merge pull request #13953 from brycejmurrin/train/20261219T1429-13923-13936-on13952
- Baseline: 2026-12-19-0897260a05
- Images: 550 across 6 cells; screens new 0, changed 49, unstable-changed 18, same 29, gone 0
- Unstable screens (3D canvas noise; ignore pixel change unless the UI itself differs): cameratuner, flybyeditor, garage, garagewheels, hud, hudbuttons, hudlive, hudmanual, hudtouch, lightingtuner, lightingtunerfly, pause, photocontrols, photostudio, results, resultsseason, season-setup, trackdesigner
- Lint: 0 findings from `lint/lint.json`

## Biggest changes

| screen | cell | % changed |
|---|---|---|
| pausephoto | default/desktop | 58.04 |
| pausephoto | bryce/desktop | 52.67 |
| garageteam | default/desktop | 49.23 |
| pausephoto | bryce/landscape | 48.68 |
| garageteam | bryce/desktop | 48.58 |
| pausephoto | default/landscape | 48.15 |
| careergarage | default/desktop | 45.08 |
| careergarage | bryce/landscape | 37.99 |
| careergarage | bryce/portrait | 37.88 |
| garageteam | bryce/portrait | 35.27 |

## Near-duplicate screens (config/screen-aliases.json)

- hudpause is a variant of pause: The same pause sheet over the survey HUD with no race: only the session card differs (NO RACE / 'Your session is held here' instead of MONZA RACE . LAP 1/3). 0.3% of pixels differ in landscape, 5-15% in portrait and desktop where the card is taller. Measured: default/portrait 9.89%, bryce/portrait 15.27%, default/landscape 4.24%, bryce/landscape 0.57%, default/desktop 33.82%, bryce/desktop 8.71%.
- photocontrols is an alias of lightingtunerfly: Same catalog route as lightingtunerfly (#pc-toggle on the Lighting tuner), so it shows the same Lighting panel in free camera: 0.03-0.05% of pixels differ on phones. On desktop only the 3D backdrop differs (garage vs black). The real Pause > PHOTO door is the archive recipe pausephoto (#95). Measured: default/portrait 6.69%, bryce/portrait 4.51%, default/landscape 21.85%, bryce/landscape 19.72%, default/desktop 25.49%, bryce/desktop 16.14%.
- resultsseason is a variant of results: Results after a season round: title ROUND 1 - MONZA, a 'Round objective missed' line and RETURN TO CAREER instead of RACE AGAIN. 0.6% of pixels differ on desktop, 3-11% on phones. Measured: default/portrait 7.81%, bryce/portrait 9.84%, default/landscape 10.48%, bryce/landscape 5.28%, default/desktop 8.03%, bryce/desktop 4.0%.
- Not shot by design in some cells: hudmock-all-on-chase, hudmock-all-on-cockpit, hudmock-all-on-helmet, hudmock-all-on-hood, hudmock-all-on-tv, hudmock-shipped-chase, hudmock-shipped-cockpit, hudmock-shipped-helmet, hudmock-shipped-hood, hudmock-shipped-tv: f1-game's HUD mock (tools/shot/hud-mock.mjs) has no portrait layout: the race HUD is landscape-only on phones, so hudmock-* is shot in landscape and desktop only
- Not shot by design in some cells: phonepad: the door only exists on touch devices (phones), so there is no desktop screen
- Not shot by design in some cells: steerphone: the door is hidden on touch devices (mouse/trackpad only), so there is no phone screen

All screens: [all.html](all.html) (24 sheets)

## Contact sheets

- default/portrait: 54 changed, 1 new of 85: [sheets/default-portrait-1.jpg](sheets/default-portrait-1.jpg), [sheets/default-portrait-2.jpg](sheets/default-portrait-2.jpg), [sheets/default-portrait-3.jpg](sheets/default-portrait-3.jpg); not on sheets: vsfriend, selectseason, lightingtuner, hud, hudlive, garagewheels, flybyeditor, hudtouch, hudmanual, photocontrols, cameratuner, lightingtunerfly, resultsseason, hudbuttons, results, garage, season-setup, trackdesigner, watch
- bryce/portrait: 53 changed, 0 new of 85: [sheets/bryce-portrait-1.jpg](sheets/bryce-portrait-1.jpg), [sheets/bryce-portrait-2.jpg](sheets/bryce-portrait-2.jpg), [sheets/bryce-portrait-3.jpg](sheets/bryce-portrait-3.jpg); not on sheets: settingsfiles, pausecheckpoints, lightingtuner, hud, garagewheels, hudlive, flybyeditor, hudmanual, hudbuttons, photocontrols, cameratuner, lightingtunerfly, hudtouch, resultsseason, trackdesigner, season-setup, results
- default/landscape: 55 changed, 1 new of 95: [sheets/default-landscape-1.jpg](sheets/default-landscape-1.jpg), [sheets/default-landscape-2.jpg](sheets/default-landscape-2.jpg), [sheets/default-landscape-3.jpg](sheets/default-landscape-3.jpg); not on sheets: pausecheckpoints, careergo, pausehowto, lightingtuner, hudlive, flybyeditor, garage, hudmanual, hudtouch, garagewheels, cameratuner, lightingtunerfly, photocontrols, hud, results, hudbuttons, resultsseason, season-setup, trackdesigner, watch
- bryce/landscape: 57 changed, 1 new of 95: [sheets/bryce-landscape-1.jpg](sheets/bryce-landscape-1.jpg), [sheets/bryce-landscape-2.jpg](sheets/bryce-landscape-2.jpg), [sheets/bryce-landscape-3.jpg](sheets/bryce-landscape-3.jpg); not on sheets: timetrial, settingsa11y, pausehowto, weekly, cameratuner, lightingtuner, hudlive, garage, hud, flybyeditor, hudtouch, photostudio, photocontrols, lightingtunerfly, garagewheels, hudbuttons, hudmanual, season-setup, results, resultsseason …
- default/desktop: 56 changed, 2 new of 95: [sheets/default-desktop-1.jpg](sheets/default-desktop-1.jpg), [sheets/default-desktop-2.jpg](sheets/default-desktop-2.jpg), [sheets/default-desktop-3.jpg](sheets/default-desktop-3.jpg); not on sheets: settingsstrategy, settingsa11y, duelpicker, settingsgraphics, hudlive, lightingtuner, garage, hudtouch, garagewheels, hudmanual, hud, lightingtunerfly, photocontrols, cameratuner, hudbuttons, results, resultsseason, season-setup, trackdesigner, flybyeditor …
- bryce/desktop: 57 changed, 1 new of 95: [sheets/bryce-desktop-1.jpg](sheets/bryce-desktop-1.jpg), [sheets/bryce-desktop-2.jpg](sheets/bryce-desktop-2.jpg), [sheets/bryce-desktop-3.jpg](sheets/bryce-desktop-3.jpg); not on sheets: settingsa11y, selectclassics, pausecheckpoints, settingsgraphics, hudbuttons, lightingtuner, flybyeditor, cameratuner, hud, hudlive, garagewheels, hudtouch, photocontrols, garage, hudmanual, lightingtunerfly, season-setup, results, resultsseason, trackdesigner …
