# Review digest · 2026-12-19-0897260a05

36 of 96 screens changed vs 2026-12-19-78ae42e329 (+17 unstable, likely 3D noise); biggest: garagelivery 55.36% (default/desktop); 23 new screens.

- Compare site: https://brycejmurrin.github.io/f1-game-ui-archive/snapshots/2026-12-19-0897260a05/compare/
- Commit: `0897260a05` Merge pull request #13953 from brycejmurrin/train/20261219T1429-13923-13936-on13952
- Baseline: 2026-12-19-78ae42e329
- Images: 544 across 6 cells; screens new 23, changed 36, unstable-changed 17, same 20, gone 0
- Unstable screens (3D canvas noise; ignore pixel change unless the UI itself differs): cameratuner, flybyeditor, garage, garagewheels, hud, hudbuttons, hudmanual, hudtouch, lightingtuner, lightingtunerfly, pause, photocontrols, photostudio, results, resultsseason, season-setup, trackdesigner
- Lint: 0 findings from `lint/lint.json`

## Biggest changes

| screen | cell | % changed |
|---|---|---|
| garagelivery | default/desktop | 55.36 |
| garagelivery | bryce/desktop | 53.3 |
| garagelivery | bryce/landscape | 41.67 |
| garageteam | default/desktop | 39.64 |
| garageteam | bryce/desktop | 39.42 |
| garagelivery | default/landscape | 38.41 |
| garagelivery | bryce/portrait | 35.1 |
| bench | bryce/desktop | 30.67 |
| garageteam | bryce/landscape | 30.6 |
| garageteam | default/landscape | 27.52 |

## Near-duplicate screens (config/screen-aliases.json)

- hudpause is a variant of pause: The same pause sheet over the survey HUD with no race: only the session card differs (NO RACE / 'Your session is held here' instead of MONZA RACE . LAP 1/3). 0.3% of pixels differ in landscape, 5-15% in portrait and desktop where the card is taller. Measured: default/portrait 14.07%, bryce/portrait 15.32%, default/landscape 8.42%, bryce/landscape 0.33%, default/desktop 28.31%, bryce/desktop 9.38%.
- photocontrols is an alias of lightingtunerfly: Same catalog route as lightingtunerfly (#pc-toggle on the Lighting tuner), so it shows the same Lighting panel in free camera: 0.03-0.05% of pixels differ on phones. On desktop only the 3D backdrop differs (garage vs black). The real Pause > PHOTO door is the archive recipe pausephoto (#95). Measured: default/portrait 6.36%, bryce/portrait 6.22%, default/landscape 18.89%, bryce/landscape 18.2%, default/desktop 21.51%, bryce/desktop 16.21%.
- resultsseason is a variant of results: Results after a season round: title ROUND 1 - MONZA, a 'Round objective missed' line and RETURN TO CAREER instead of RACE AGAIN. 0.6% of pixels differ on desktop, 3-11% on phones. Measured: default/portrait 7.66%, bryce/portrait 9.18%, default/landscape 2.86%, bryce/landscape 2.9%, default/desktop 2.39%, bryce/desktop 2.42%.
- Not shot by design in some cells: hudmock-all-on-chase, hudmock-all-on-cockpit, hudmock-all-on-helmet, hudmock-all-on-hood, hudmock-all-on-tv, hudmock-shipped-chase, hudmock-shipped-cockpit, hudmock-shipped-helmet, hudmock-shipped-hood, hudmock-shipped-tv: f1-game's HUD mock (tools/shot/hud-mock.mjs) has no portrait layout: the race HUD is landscape-only on phones, so hudmock-* is shot in landscape and desktop only
- Not shot by design in some cells: phonepad: the door only exists on touch devices (phones), so there is no desktop screen
- Not shot by design in some cells: steerphone: the door is hidden on touch devices (mouse/trackpad only), so there is no phone screen

All screens: [all.html](all.html) (24 sheets)

## Contact sheets

- default/portrait: 45 changed, 21 new of 84: [sheets/default-portrait-1.jpg](sheets/default-portrait-1.jpg), [sheets/default-portrait-2.jpg](sheets/default-portrait-2.jpg), [sheets/default-portrait-3.jpg](sheets/default-portrait-3.jpg); not on sheets: lightingtuner, resultsseason, flybyeditor, results, pause, garagewheels, garage, season-setup, trackdesigner, titlecontinue, selectseason, practice, pauserestart, careergarage, evening, phonepad, pauseinputs, daily, pausemessages, weekly …
- bryce/portrait: 48 changed, 22 new of 85: [sheets/bryce-portrait-1.jpg](sheets/bryce-portrait-1.jpg), [sheets/bryce-portrait-2.jpg](sheets/bryce-portrait-2.jpg), [sheets/bryce-portrait-3.jpg](sheets/bryce-portrait-3.jpg); not on sheets: garage, garagewheels, lightingtuner, hudtouch, hudbuttons, hudmanual, flybyeditor, resultsseason, trackdesigner, results, season-setup, pause, titlecontinue, selectseason, practice, pauserestart, careergarage, evening, phonepad, pauseinputs …
- default/landscape: 46 changed, 21 new of 94: [sheets/default-landscape-1.jpg](sheets/default-landscape-1.jpg), [sheets/default-landscape-2.jpg](sheets/default-landscape-2.jpg), [sheets/default-landscape-3.jpg](sheets/default-landscape-3.jpg); not on sheets: hudbuttons, photocontrols, lightingtunerfly, garagewheels, flybyeditor, garage, resultsseason, results, pause, trackdesigner, titlecontinue, selectseason, practice, pauserestart, careergarage, evening, phonepad, pauseinputs, daily, pausemessages …
- bryce/landscape: 48 changed, 21 new of 94: [sheets/bryce-landscape-1.jpg](sheets/bryce-landscape-1.jpg), [sheets/bryce-landscape-2.jpg](sheets/bryce-landscape-2.jpg), [sheets/bryce-landscape-3.jpg](sheets/bryce-landscape-3.jpg); not on sheets: hudbuttons, lightingtunerfly, photocontrols, lightingtuner, flybyeditor, garage, garagewheels, cameratuner, resultsseason, results, trackdesigner, pause, titlecontinue, selectseason, practice, pauserestart, careergarage, evening, phonepad, pauseinputs …
- default/desktop: 47 changed, 20 new of 93: [sheets/default-desktop-1.jpg](sheets/default-desktop-1.jpg), [sheets/default-desktop-2.jpg](sheets/default-desktop-2.jpg), [sheets/default-desktop-3.jpg](sheets/default-desktop-3.jpg); not on sheets: lightingtuner, lightingtunerfly, flybyeditor, cameratuner, garagewheels, garage, photostudio, resultsseason, results, pause, trackdesigner, titlecontinue, selectseason, practice, pauserestart, careergarage, evening, daily, steerphone, pausemessages …
- bryce/desktop: 47 changed, 21 new of 94: [sheets/bryce-desktop-1.jpg](sheets/bryce-desktop-1.jpg), [sheets/bryce-desktop-2.jpg](sheets/bryce-desktop-2.jpg), [sheets/bryce-desktop-3.jpg](sheets/bryce-desktop-3.jpg); not on sheets: photocontrols, lightingtuner, garagewheels, garage, lightingtunerfly, pause, cameratuner, resultsseason, results, flybyeditor, trackdesigner, titlecontinue, selectseason, practice, pauserestart, careergarage, evening, pauseinputs, daily, steerphone …
