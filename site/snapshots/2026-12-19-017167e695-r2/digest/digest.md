# Review digest · 2026-12-19-017167e695-r2

62 of 96 screens changed vs 2026-12-19-017167e695 (+18 unstable, likely 3D noise); biggest: garagelivery 48.29% (default/desktop).

- Compare site: https://brycejmurrin.github.io/f1-game-ui-archive/snapshots/2026-12-19-017167e695-r2/compare/
- Commit: `017167e695` Merge pull request #13955 from brycejmurrin/train/20261219T1632-13934
- Baseline: 2026-12-19-017167e695
- Images: 550 across 6 cells; screens new 0, changed 62, unstable-changed 18, same 16, gone 0
- Unstable screens (3D canvas noise; ignore pixel change unless the UI itself differs): cameratuner, flybyeditor, garage, garagewheels, hud, hudbuttons, hudlive, hudmanual, hudtouch, lightingtuner, lightingtunerfly, pause, photocontrols, photostudio, results, resultsseason, season-setup, trackdesigner
- Lint: 0 findings from `lint/lint.json`

## Biggest changes

| screen | cell | % changed |
|---|---|---|
| garagelivery | default/desktop | 48.29 |
| careergarage | default/desktop | 45.71 |
| garageteam | bryce/desktop | 45.6 |
| careergarage | bryce/desktop | 40.21 |
| pausephoto | bryce/desktop | 38.1 |
| garageteam | default/desktop | 37.89 |
| careergarage | bryce/portrait | 37.57 |
| garageteam | bryce/portrait | 34.12 |
| pauseinputs | default/landscape | 33.35 |
| pausephoto | default/desktop | 30.51 |

## Near-duplicate screens (config/screen-aliases.json)

- hudpause is a variant of pause: The same pause sheet over the survey HUD with no race: only the session card differs (NO RACE / 'Your session is held here' instead of MONZA RACE . LAP 1/3). 0.3% of pixels differ in landscape, 5-15% in portrait and desktop where the card is taller. Measured: default/portrait 12.0%, bryce/portrait 15.36%, default/landscape 0.27%, bryce/landscape 0.25%, default/desktop 10.58%, bryce/desktop 7.17%.
- photocontrols is an alias of lightingtunerfly: Same catalog route as lightingtunerfly (#pc-toggle on the Lighting tuner), so it shows the same Lighting panel in free camera: 0.03-0.05% of pixels differ on phones. On desktop only the 3D backdrop differs (garage vs black). The real Pause > PHOTO door is the archive recipe pausephoto (#95). Measured: default/portrait 0.78%, bryce/portrait 1.09%, default/landscape 1.15%, bryce/landscape 1.42%, default/desktop 2.47%, bryce/desktop 2.12%.
- resultsseason is a variant of results: Results after a season round: title ROUND 1 - MONZA, a 'Round objective missed' line and RETURN TO CAREER instead of RACE AGAIN. 0.6% of pixels differ on desktop, 3-11% on phones. Measured: default/portrait 15.22%, bryce/portrait 10.42%, default/landscape 22.97%, bryce/landscape 8.08%, default/desktop 3.43%, bryce/desktop 6.11%.
- Not shot by design in some cells: hudmock-all-on-chase, hudmock-all-on-cockpit, hudmock-all-on-helmet, hudmock-all-on-hood, hudmock-all-on-tv, hudmock-shipped-chase, hudmock-shipped-cockpit, hudmock-shipped-helmet, hudmock-shipped-hood, hudmock-shipped-tv: f1-game's HUD mock (tools/shot/hud-mock.mjs) has no portrait layout: the race HUD is landscape-only on phones, so hudmock-* is shot in landscape and desktop only
- Not shot by design in some cells: phonepad: the door only exists on touch devices (phones), so there is no desktop screen
- Not shot by design in some cells: steerphone: the door is hidden on touch devices (mouse/trackpad only), so there is no phone screen

All screens: [all.html](all.html) (24 sheets)

## Contact sheets

- default/portrait: 49 changed, 0 new of 85: [sheets/default-portrait-1.jpg](sheets/default-portrait-1.jpg), [sheets/default-portrait-2.jpg](sheets/default-portrait-2.jpg), [sheets/default-portrait-3.jpg](sheets/default-portrait-3.jpg); not on sheets: hudlive, hudmanual, hudtouch, lightingtuner, cameratuner, resultsseason, lightingtunerfly, photocontrols, hudbuttons, garagewheels, results, pause, trackdesigner
- bryce/portrait: 50 changed, 0 new of 85: [sheets/bryce-portrait-1.jpg](sheets/bryce-portrait-1.jpg), [sheets/bryce-portrait-2.jpg](sheets/bryce-portrait-2.jpg), [sheets/bryce-portrait-3.jpg](sheets/bryce-portrait-3.jpg); not on sheets: garagewheels, garage, hudmanual, hudlive, hudtouch, lightingtuner, hudbuttons, photocontrols, lightingtunerfly, trackdesigner, resultsseason, results, pause, cameratuner
- default/landscape: 62 changed, 0 new of 95: [sheets/default-landscape-1.jpg](sheets/default-landscape-1.jpg), [sheets/default-landscape-2.jpg](sheets/default-landscape-2.jpg), [sheets/default-landscape-3.jpg](sheets/default-landscape-3.jpg); not on sheets: settingscredits, pausemessages, settingsappearance, customize, careerhistory, datahub, hudpause, audioset, pausehowto, careerhub, quali, hudlive, hud, garagewheels, garage, hudtouch, resultsseason, hudmanual, cameratuner, results …
- bryce/landscape: 64 changed, 0 new of 95: [sheets/bryce-landscape-1.jpg](sheets/bryce-landscape-1.jpg), [sheets/bryce-landscape-2.jpg](sheets/bryce-landscape-2.jpg), [sheets/bryce-landscape-3.jpg](sheets/bryce-landscape-3.jpg); not on sheets: selectseason, datalive, datastandings, customize, settingsreview, career, careergo, settingsfiles, settingsgraphics, settingsstrategy, hudpause, weekly, hudlive, hud, garage, garagewheels, photostudio, hudtouch, hudmanual, cameratuner …
- default/desktop: 60 changed, 0 new of 95: [sheets/default-desktop-1.jpg](sheets/default-desktop-1.jpg), [sheets/default-desktop-2.jpg](sheets/default-desktop-2.jpg), [sheets/default-desktop-3.jpg](sheets/default-desktop-3.jpg); not on sheets: settingsreview, audioset, settingsfiles, title, steerphone, weekly, racesettings, careerhub, titlecontinue, hudlive, hud, garage, hudtouch, photostudio, cameratuner, resultsseason, results, lightingtuner, hudbuttons, photocontrols …
- bryce/desktop: 63 changed, 0 new of 95: [sheets/bryce-desktop-1.jpg](sheets/bryce-desktop-1.jpg), [sheets/bryce-desktop-2.jpg](sheets/bryce-desktop-2.jpg), [sheets/bryce-desktop-3.jpg](sheets/bryce-desktop-3.jpg); not on sheets: selectclassics, practice, photostudiocircuit, pauserestart, settingsreview, hudpause, daily, evening, title, standings, careerhub, titlecontinue, hud, hudbuttons, hudlive, cameratuner, hudtouch, lightingtuner, garage, results …
