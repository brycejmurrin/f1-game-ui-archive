# Review digest · 2026-12-19-60339a16ea

64 of 96 screens changed vs 2026-12-19-017167e695-r2 (+18 unstable, likely 3D noise); biggest: careergarage 51.61% (default/desktop).

- Compare site: https://brycejmurrin.github.io/f1-game-ui-archive/snapshots/2026-12-19-60339a16ea/compare/
- Commit: `60339a16ea` Merge pull request #13958 from brycejmurrin/train/20261219T1743-13894
- Baseline: 2026-12-19-017167e695-r2
- Images: 550 across 6 cells; screens new 0, changed 64, unstable-changed 18, same 14, gone 0
- Unstable screens (3D canvas noise; ignore pixel change unless the UI itself differs): cameratuner, flybyeditor, garage, garagewheels, hud, hudbuttons, hudlive, hudmanual, hudtouch, lightingtuner, lightingtunerfly, pause, photocontrols, photostudio, results, resultsseason, season-setup, trackdesigner
- Lint: 0 findings from `lint/lint.json`

## Biggest changes

| screen | cell | % changed |
|---|---|---|
| careergarage | default/desktop | 51.61 |
| careergarage | bryce/desktop | 48.54 |
| garagelivery | default/desktop | 48.28 |
| garagelivery | default/landscape | 42.0 |
| garageteam | default/landscape | 38.98 |
| pausephoto | default/desktop | 38.23 |
| selectcar | bryce/desktop | 31.52 |
| garagelivery | bryce/desktop | 31.1 |
| vsfriend | bryce/landscape | 29.01 |
| pausequit | default/desktop | 27.99 |

## Near-duplicate screens (config/screen-aliases.json)

- hudpause is a variant of pause: The same pause sheet over the survey HUD with no race: only the session card differs (NO RACE / 'Your session is held here' instead of MONZA RACE . LAP 1/3). 0.3% of pixels differ in landscape, 5-15% in portrait and desktop where the card is taller. Measured: default/portrait 11.24%, bryce/portrait 15.77%, default/landscape 3.88%, bryce/landscape 0.91%, default/desktop 4.21%, bryce/desktop 5.3%.
- photocontrols is an alias of lightingtunerfly: Same catalog route as lightingtunerfly (#pc-toggle on the Lighting tuner), so it shows the same Lighting panel in free camera: 0.03-0.05% of pixels differ on phones. On desktop only the 3D backdrop differs (garage vs black). The real Pause > PHOTO door is the archive recipe pausephoto (#95). Measured: default/portrait 0.58%, bryce/portrait 0.53%, default/landscape 2.34%, bryce/landscape 2.75%, default/desktop 2.58%, bryce/desktop 2.22%.
- resultsseason is a variant of results: Results after a season round: title ROUND 1 - MONZA, a 'Round objective missed' line and RETURN TO CAREER instead of RACE AGAIN. 0.6% of pixels differ on desktop, 3-11% on phones. Measured: default/portrait 15.77%, bryce/portrait 9.63%, default/landscape 3.21%, bryce/landscape 3.26%, default/desktop 6.52%, bryce/desktop 0.67%.
- Not shot by design in some cells: hudmock-all-on-chase, hudmock-all-on-cockpit, hudmock-all-on-helmet, hudmock-all-on-hood, hudmock-all-on-tv, hudmock-shipped-chase, hudmock-shipped-cockpit, hudmock-shipped-helmet, hudmock-shipped-hood, hudmock-shipped-tv: f1-game's HUD mock (tools/shot/hud-mock.mjs) has no portrait layout: the race HUD is landscape-only on phones, so hudmock-* is shot in landscape and desktop only
- Not shot by design in some cells: phonepad: the door only exists on touch devices (phones), so there is no desktop screen
- Not shot by design in some cells: steerphone: the door is hidden on touch devices (mouse/trackpad only), so there is no phone screen

All screens: [all.html](all.html) (24 sheets)

## Contact sheets

- default/portrait: 51 changed, 0 new of 85: [sheets/default-portrait-1.jpg](sheets/default-portrait-1.jpg), [sheets/default-portrait-2.jpg](sheets/default-portrait-2.jpg), [sheets/default-portrait-3.jpg](sheets/default-portrait-3.jpg); not on sheets: hud, garagewheels, hudtouch, lightingtuner, hudmanual, hudbuttons, resultsseason, results, pause, trackdesigner, garage, lightingtunerfly, hudlive, cameratuner, photocontrols
- bryce/portrait: 54 changed, 0 new of 85: [sheets/bryce-portrait-1.jpg](sheets/bryce-portrait-1.jpg), [sheets/bryce-portrait-2.jpg](sheets/bryce-portrait-2.jpg), [sheets/bryce-portrait-3.jpg](sheets/bryce-portrait-3.jpg); not on sheets: pausequit, hudpause, settingspractice, hud, garagewheels, garage, hudmanual, hudtouch, hudbuttons, photostudio, lightingtuner, resultsseason, trackdesigner, results, cameratuner, lightingtunerfly, photocontrols, pause
- default/landscape: 64 changed, 0 new of 95: [sheets/default-landscape-1.jpg](sheets/default-landscape-1.jpg), [sheets/default-landscape-2.jpg](sheets/default-landscape-2.jpg), [sheets/default-landscape-3.jpg](sheets/default-landscape-3.jpg); not on sheets: bench, datalive, settings, settingscontrols, settingscredits, settingsvisual, pausemessages, customize, pausecheckpoints, datahub, audioset, dataschedule, careerhub, quali, hud, garagewheels, hudmanual, hudlive, garage, resultsseason …
- bryce/landscape: 65 changed, 0 new of 95: [sheets/bryce-landscape-1.jpg](sheets/bryce-landscape-1.jpg), [sheets/bryce-landscape-2.jpg](sheets/bryce-landscape-2.jpg), [sheets/bryce-landscape-3.jpg](sheets/bryce-landscape-3.jpg); not on sheets: settingsreview, weekly, select, settingsdriving, evening, settingsgraphics, settingsfiles, hudpause, settingsappearance, pauseinputs, careerhistory, pauserestart, pausehowto, careerhub, hud, garagewheels, hudlive, garage, photostudio, hudmanual …
- default/desktop: 54 changed, 0 new of 95: [sheets/default-desktop-1.jpg](sheets/default-desktop-1.jpg), [sheets/default-desktop-2.jpg](sheets/default-desktop-2.jpg), [sheets/default-desktop-3.jpg](sheets/default-desktop-3.jpg); not on sheets: duelpicker, careerhub, settings, hud, hudbuttons, garagewheels, hudmanual, results, resultsseason, lightingtuner, hudtouch, cameratuner, photocontrols, lightingtunerfly, trackdesigner, pause, season-setup, flybyeditor
- bryce/desktop: 51 changed, 0 new of 95: [sheets/bryce-desktop-1.jpg](sheets/bryce-desktop-1.jpg), [sheets/bryce-desktop-2.jpg](sheets/bryce-desktop-2.jpg), [sheets/bryce-desktop-3.jpg](sheets/bryce-desktop-3.jpg); not on sheets: title, careerhub, titlecontinue, hud, garagewheels, hudbuttons, lightingtuner, hudmanual, resultsseason, results, season-setup, photocontrols, trackdesigner, lightingtunerfly, flybyeditor
