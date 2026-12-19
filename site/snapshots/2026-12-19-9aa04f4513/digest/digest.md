# Review digest · 2026-12-19-9aa04f4513

35 of 96 screens changed vs 2026-12-19-c74a2f7ef8 (+16 unstable, likely 3D noise); biggest: careergarage 51.95% (default/desktop).

- Compare site: https://brycejmurrin.github.io/f1-game-ui-archive/snapshots/2026-12-19-9aa04f4513/compare/
- Commit: `9aa04f4513` Merge pull request #13977 from brycejmurrin/train/20261219T2227-13970-13974-13971
- Baseline: 2026-12-19-c74a2f7ef8
- Images: 550 across 6 cells; screens new 0, changed 35, unstable-changed 16, same 45, gone 0
- Unstable screens (3D canvas noise; ignore pixel change unless the UI itself differs): cameratuner, flybyeditor, garage, garagewheels, hud, hudbuttons, hudlive, hudmanual, hudtouch, lightingtuner, lightingtunerfly, pause, photocontrols, results, resultsseason, trackdesigner
- Lint: 0 findings from `lint/lint.json`

## Biggest changes

| screen | cell | % changed |
|---|---|---|
| careergarage | default/desktop | 51.95 |
| garagelivery | default/desktop | 51.85 |
| garageteam | default/desktop | 43.88 |
| garagelivery | bryce/desktop | 41.65 |
| selectcar | bryce/landscape | 41.33 |
| garagelivery | bryce/portrait | 36.51 |
| careergarage | bryce/landscape | 34.95 |
| careergarage | bryce/desktop | 34.82 |
| selectcar | default/desktop | 32.42 |
| careergarage | bryce/portrait | 30.86 |

## Near-duplicate screens (config/screen-aliases.json)

- datahub is an alias of dataschedule: The Data hub opens on its SCHEDULE tab (catalog view #dh-tab-schedule), and dataschedule opens the same hub and clicks that already-selected tab, so both show the same schedule panel: the images are byte-identical in all six cells on 2026-12-19-966c1a554b. datahub stays the flow-map parent of the other data* tabs. Measured: default/portrait 5.15%, bryce/portrait 4.73%, default/landscape 3.46%, bryce/landscape 6.12%, default/desktop same image, bryce/desktop same image.
- hudpause is a variant of pause: The same pause sheet over the survey HUD with no race: only the session card differs (NO RACE / 'Your session is held here' instead of MONZA RACE . LAP 1/3). 0.3% of pixels differ in landscape, 5-15% in portrait and desktop where the card is taller. Measured: default/portrait 16.09%, bryce/portrait 23.15%, default/landscape 12.65%, bryce/landscape 15.76%, default/desktop 15.45%, bryce/desktop 27.93%.
- photocontrols is an alias of lightingtunerfly: Same catalog route as lightingtunerfly (#pc-toggle on the Lighting tuner), so it shows the same Lighting panel in free camera: 0.03-0.05% of pixels differ on phones. On desktop only the 3D backdrop differs (garage vs black). The real Pause > PHOTO door is the archive recipe pausephoto (#95). Measured: default/portrait 0.72%, bryce/portrait 0.62%, default/landscape 3.85%, bryce/landscape 6.96%, default/desktop 1.73%, bryce/desktop 4.51%.
- resultsseason is a variant of results: Results after a season round: title ROUND 1 - MONZA, a 'Round objective missed' line and RETURN TO CAREER instead of RACE AGAIN. 0.6% of pixels differ on desktop, 3-11% on phones. Measured: default/portrait 15.51%, bryce/portrait 9.93%, default/landscape 2.71%, bryce/landscape 2.75%, default/desktop 19.44%, bryce/desktop 6.65%.
- Not shot by design in some cells: hudmock-all-on-chase, hudmock-all-on-cockpit, hudmock-all-on-helmet, hudmock-all-on-hood, hudmock-all-on-tv, hudmock-shipped-chase, hudmock-shipped-cockpit, hudmock-shipped-helmet, hudmock-shipped-hood, hudmock-shipped-tv: f1-game's HUD mock (tools/shot/hud-mock.mjs) has no portrait layout: the race HUD is landscape-only on phones, so hudmock-* is shot in landscape and desktop only
- Not shot by design in some cells: phonepad: the door only exists on touch devices (phones), so there is no desktop screen
- Not shot by design in some cells: steerphone: the door is hidden on touch devices (mouse/trackpad only), so there is no phone screen

All screens: [all.html](all.html) (24 sheets)

## Contact sheets

- default/portrait: 35 changed, 0 new of 85: [sheets/default-portrait-1.jpg](sheets/default-portrait-1.jpg), [sheets/default-portrait-2.jpg](sheets/default-portrait-2.jpg), [sheets/default-portrait-3.jpg](sheets/default-portrait-3.jpg)
- bryce/portrait: 36 changed, 0 new of 85: [sheets/bryce-portrait-1.jpg](sheets/bryce-portrait-1.jpg), [sheets/bryce-portrait-2.jpg](sheets/bryce-portrait-2.jpg), [sheets/bryce-portrait-3.jpg](sheets/bryce-portrait-3.jpg)
- default/landscape: 34 changed, 0 new of 95: [sheets/default-landscape-1.jpg](sheets/default-landscape-1.jpg), [sheets/default-landscape-2.jpg](sheets/default-landscape-2.jpg), [sheets/default-landscape-3.jpg](sheets/default-landscape-3.jpg)
- bryce/landscape: 33 changed, 0 new of 95: [sheets/bryce-landscape-1.jpg](sheets/bryce-landscape-1.jpg), [sheets/bryce-landscape-2.jpg](sheets/bryce-landscape-2.jpg), [sheets/bryce-landscape-3.jpg](sheets/bryce-landscape-3.jpg)
- default/desktop: 31 changed, 0 new of 95: [sheets/default-desktop-1.jpg](sheets/default-desktop-1.jpg), [sheets/default-desktop-2.jpg](sheets/default-desktop-2.jpg), [sheets/default-desktop-3.jpg](sheets/default-desktop-3.jpg)
- bryce/desktop: 32 changed, 0 new of 95: [sheets/bryce-desktop-1.jpg](sheets/bryce-desktop-1.jpg), [sheets/bryce-desktop-2.jpg](sheets/bryce-desktop-2.jpg), [sheets/bryce-desktop-3.jpg](sheets/bryce-desktop-3.jpg)
