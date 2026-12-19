# Review digest · 2026-12-19-60339a16ea-r2

54 of 96 screens changed vs 2026-12-19-60339a16ea (+17 unstable, likely 3D noise); biggest: careergarage 53.41% (default/desktop).

- Compare site: https://brycejmurrin.github.io/f1-game-ui-archive/snapshots/2026-12-19-60339a16ea-r2/compare/
- Commit: `60339a16ea` Merge pull request #13958 from brycejmurrin/train/20261219T1743-13894
- Baseline: 2026-12-19-60339a16ea
- Images: 550 across 6 cells; screens new 0, changed 54, unstable-changed 17, same 25, gone 0
- Unstable screens (3D canvas noise; ignore pixel change unless the UI itself differs): cameratuner, flybyeditor, garage, garagewheels, hud, hudbuttons, hudlive, hudmanual, hudtouch, lightingtuner, lightingtunerfly, pause, photocontrols, photostudio, results, resultsseason, trackdesigner
- Lint: 0 findings from `lint/lint.json`

## Biggest changes

| screen | cell | % changed |
|---|---|---|
| careergarage | default/desktop | 53.41 |
| pausephoto | default/desktop | 48.2 |
| garageteam | bryce/desktop | 46.48 |
| garagelivery | bryce/landscape | 41.89 |
| selectcar | bryce/desktop | 41.29 |
| selectcar | bryce/portrait | 40.66 |
| garagelivery | default/landscape | 40.38 |
| careergarage | bryce/portrait | 39.08 |
| garagelivery | default/desktop | 38.73 |
| garageteam | default/desktop | 37.9 |

## Near-duplicate screens (config/screen-aliases.json)

- hudpause is a variant of pause: The same pause sheet over the survey HUD with no race: only the session card differs (NO RACE / 'Your session is held here' instead of MONZA RACE . LAP 1/3). 0.3% of pixels differ in landscape, 5-15% in portrait and desktop where the card is taller. Measured: default/portrait 17.08%, bryce/portrait 23.14%, default/landscape 0.28%, bryce/landscape 0.28%, default/desktop 4.21%, bryce/desktop 5.3%.
- photocontrols is an alias of lightingtunerfly: Same catalog route as lightingtunerfly (#pc-toggle on the Lighting tuner), so it shows the same Lighting panel in free camera: 0.03-0.05% of pixels differ on phones. On desktop only the 3D backdrop differs (garage vs black). The real Pause > PHOTO door is the archive recipe pausephoto (#95). Measured: default/portrait 0.67%, bryce/portrait 0.11%, default/landscape 0.67%, bryce/landscape 1.43%, default/desktop 0.83%, bryce/desktop 0.38%.
- resultsseason is a variant of results: Results after a season round: title ROUND 1 - MONZA, a 'Round objective missed' line and RETURN TO CAREER instead of RACE AGAIN. 0.6% of pixels differ on desktop, 3-11% on phones. Measured: default/portrait 7.67%, bryce/portrait 9.84%, default/landscape 18.32%, bryce/landscape 5.39%, default/desktop 22.4%, bryce/desktop 3.16%.
- Not shot by design in some cells: hudmock-all-on-chase, hudmock-all-on-cockpit, hudmock-all-on-helmet, hudmock-all-on-hood, hudmock-all-on-tv, hudmock-shipped-chase, hudmock-shipped-cockpit, hudmock-shipped-helmet, hudmock-shipped-hood, hudmock-shipped-tv: f1-game's HUD mock (tools/shot/hud-mock.mjs) has no portrait layout: the race HUD is landscape-only on phones, so hudmock-* is shot in landscape and desktop only
- Not shot by design in some cells: phonepad: the door only exists on touch devices (phones), so there is no desktop screen
- Not shot by design in some cells: steerphone: the door is hidden on touch devices (mouse/trackpad only), so there is no phone screen

All screens: [all.html](all.html) (24 sheets)

## Contact sheets

- default/portrait: 45 changed, 0 new of 85: [sheets/default-portrait-1.jpg](sheets/default-portrait-1.jpg), [sheets/default-portrait-2.jpg](sheets/default-portrait-2.jpg), [sheets/default-portrait-3.jpg](sheets/default-portrait-3.jpg); not on sheets: pause, hudbuttons, hudtouch, resultsseason, trackdesigner, lightingtunerfly, cameratuner, photocontrols, lightingtuner
- bryce/portrait: 54 changed, 0 new of 85: [sheets/bryce-portrait-1.jpg](sheets/bryce-portrait-1.jpg), [sheets/bryce-portrait-2.jpg](sheets/bryce-portrait-2.jpg), [sheets/bryce-portrait-3.jpg](sheets/bryce-portrait-3.jpg); not on sheets: settingsa11y, settingsfiles, settingsdriving, garagewheels, garage, hud, photostudio, hudmanual, pause, cameratuner, hudtouch, results, resultsseason, photocontrols, trackdesigner, lightingtunerfly, hudbuttons, lightingtuner
- default/landscape: 48 changed, 0 new of 95: [sheets/default-landscape-1.jpg](sheets/default-landscape-1.jpg), [sheets/default-landscape-2.jpg](sheets/default-landscape-2.jpg), [sheets/default-landscape-3.jpg](sheets/default-landscape-3.jpg); not on sheets: garage, resultsseason, cameratuner, lightingtuner, hudmanual, results, hudbuttons, pause, lightingtunerfly, trackdesigner, hudtouch, photocontrols
- bryce/landscape: 50 changed, 0 new of 95: [sheets/bryce-landscape-1.jpg](sheets/bryce-landscape-1.jpg), [sheets/bryce-landscape-2.jpg](sheets/bryce-landscape-2.jpg), [sheets/bryce-landscape-3.jpg](sheets/bryce-landscape-3.jpg); not on sheets: hudlive, photostudio, garagewheels, lightingtuner, cameratuner, hudtouch, hudbuttons, resultsseason, results, lightingtunerfly, trackdesigner, pause, photocontrols, flybyeditor
- default/desktop: 42 changed, 0 new of 95: [sheets/default-desktop-1.jpg](sheets/default-desktop-1.jpg), [sheets/default-desktop-2.jpg](sheets/default-desktop-2.jpg), [sheets/default-desktop-3.jpg](sheets/default-desktop-3.jpg); not on sheets: results, lightingtuner, photocontrols, cameratuner, lightingtunerfly, trackdesigner
- bryce/desktop: 37 changed, 0 new of 95: [sheets/bryce-desktop-1.jpg](sheets/bryce-desktop-1.jpg), [sheets/bryce-desktop-2.jpg](sheets/bryce-desktop-2.jpg), [sheets/bryce-desktop-3.jpg](sheets/bryce-desktop-3.jpg); not on sheets: flybyeditor
