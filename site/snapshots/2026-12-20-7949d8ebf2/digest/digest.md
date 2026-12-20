# Review digest · 2026-12-20-7949d8ebf2

40 of 96 screens changed vs 2026-12-20-07205d41a2 (+15 unstable, likely 3D noise); biggest: careergarage 45.5% (bryce/ipadportrait); 1 new screens.

- Compare site: https://brycejmurrin.github.io/f1-game-ui-archive/snapshots/2026-12-20-7949d8ebf2/compare/
- Commit: `7949d8ebf2` Merge pull request #14083 from brycejmurrin/train/20261220T0759-14013-14020-14021-14023-14024-14025-14029-14022
- Baseline: 2026-12-20-07205d41a2
- Images: 930 across 10 cells; screens new 1, changed 40, unstable-changed 15, same 40, gone 0
- Unstable screens (3D canvas noise; ignore pixel change unless the UI itself differs): cameratuner, garage, garagewheels, hud, hudbuttons, hudlive, hudmanual, hudtouch, lightingtuner, lightingtunerfly, pause, photocontrols, results, resultsseason, steerphone
- Lint: 0 findings from `lint/lint.json`

## Biggest changes

| screen | cell | % changed |
|---|---|---|
| careergarage | bryce/ipadportrait | 45.5 |
| garageteam | default/desktop | 44.15 |
| careergarage | bryce/desktop | 42.1 |
| careergarage | bryce/ipadlandscape | 35.0 |
| pauserestart | default/desktop | 32.12 |
| careergarage | bryce/landscape | 31.61 |
| pausecheckpoints | default/desktop | 29.66 |
| careergarage | default/ipadlandscape | 29.53 |
| garagelivery | default/landscape | 29.18 |
| garageteam | bryce/desktop | 29.11 |

## Near-duplicate screens (config/screen-aliases.json)

- datahub is an alias of dataschedule: The Data hub opens on its SCHEDULE tab (catalog view #dh-tab-schedule), and dataschedule opens the same hub and clicks that already-selected tab, so both show the same schedule panel: the images are byte-identical in all six cells on 2026-12-19-966c1a554b. datahub stays the flow-map parent of the other data* tabs. Measured: default/portrait 0.0%, bryce/portrait 0.0%, default/landscape same image, bryce/landscape same image, default/desktop same image, bryce/desktop same image, default/ipadportrait same image, bryce/ipadportrait same image, default/ipadlandscape same image, bryce/ipadlandscape same image.
- hudpause is a variant of pause: The same pause sheet over the survey HUD with no race: only the session card differs (NO RACE / 'Your session is held here' instead of MONZA RACE . LAP 1/3). 0.3% of pixels differ in landscape, 5-15% in portrait and desktop where the card is taller. Measured: default/portrait 9.43%, bryce/portrait 15.21%, default/landscape 4.57%, bryce/landscape 0.89%, default/desktop 4.21%, bryce/desktop 5.31%, default/ipadportrait 8.4%, bryce/ipadportrait 6.69%, default/ipadlandscape 5.16%, bryce/ipadlandscape 6.68%.
- photocontrols is an alias of lightingtunerfly: Same catalog route as lightingtunerfly (#pc-toggle on the Lighting tuner), so it shows the same Lighting panel in free camera: 0.03-0.05% of pixels differ on phones. On desktop only the 3D backdrop differs (garage vs black). The real Pause > PHOTO door is the archive recipe pausephoto (#95). Measured: default/portrait 0.4%, bryce/portrait 0.96%, default/landscape 1.41%, bryce/landscape 1.35%, default/desktop 0.92%, bryce/desktop 1.0%, default/ipadportrait 0.58%, bryce/ipadportrait 0.56%, default/ipadlandscape 1.63%, bryce/ipadlandscape 1.29%.
- resultsseason is a variant of results: Results after a season round: title ROUND 1 - MONZA, a 'Round objective missed' line and RETURN TO CAREER instead of RACE AGAIN. 0.6% of pixels differ on desktop, 3-11% on phones. Measured: default/portrait 7.76%, bryce/portrait 9.9%, default/landscape 0.84%, bryce/landscape 0.88%, default/desktop 0.64%, bryce/desktop 0.65%, default/ipadportrait 1.37%, bryce/ipadportrait 0.66%, default/ipadlandscape 0.75%, bryce/ipadlandscape 0.67%.
- Not shot by design in some cells: hudmock-all-on-chase, hudmock-all-on-cockpit, hudmock-all-on-helmet, hudmock-all-on-hood, hudmock-all-on-tv, hudmock-shipped-chase, hudmock-shipped-cockpit, hudmock-shipped-helmet, hudmock-shipped-hood, hudmock-shipped-tv: f1-game's HUD mock (tools/shot/hud-mock.mjs) has no portrait layout: the race HUD is landscape-only on phones, so hudmock-* is shot in landscape, desktop and the iPad forms only
- Not shot by design in some cells: phonepad: the door only exists on touch devices (phones and iPads), so there is no desktop screen
- Not shot by design in some cells: steerphone: the door is hidden on touch devices (mouse/trackpad only), so there is no phone or iPad screen

All screens: [all.html](all.html) (40 sheets)

## Contact sheets

- default/portrait: 25 changed, 1 new of 85: [sheets/default-portrait-1.webp](sheets/default-portrait-1.webp), [sheets/default-portrait-2.webp](sheets/default-portrait-2.webp), [sheets/default-portrait-3.webp](sheets/default-portrait-3.webp)
- bryce/portrait: 28 changed, 1 new of 85: [sheets/bryce-portrait-1.webp](sheets/bryce-portrait-1.webp), [sheets/bryce-portrait-2.webp](sheets/bryce-portrait-2.webp), [sheets/bryce-portrait-3.webp](sheets/bryce-portrait-3.webp)
- default/landscape: 43 changed, 1 new of 95: [sheets/default-landscape-1.webp](sheets/default-landscape-1.webp), [sheets/default-landscape-2.webp](sheets/default-landscape-2.webp), [sheets/default-landscape-3.webp](sheets/default-landscape-3.webp); not on sheets: lightingtuner, lightingtunerfly, photocontrols, hudlive, hud, pause, resultsseason, evening
- bryce/landscape: 43 changed, 1 new of 95: [sheets/bryce-landscape-1.webp](sheets/bryce-landscape-1.webp), [sheets/bryce-landscape-2.webp](sheets/bryce-landscape-2.webp), [sheets/bryce-landscape-3.webp](sheets/bryce-landscape-3.webp); not on sheets: hudbuttons, garagewheels, photocontrols, lightingtunerfly, hud, pause, resultsseason, evening
- default/desktop: 24 changed, 1 new of 95: [sheets/default-desktop-1.webp](sheets/default-desktop-1.webp), [sheets/default-desktop-2.webp](sheets/default-desktop-2.webp), [sheets/default-desktop-3.webp](sheets/default-desktop-3.webp)
- bryce/desktop: 25 changed, 1 new of 95: [sheets/bryce-desktop-1.webp](sheets/bryce-desktop-1.webp), [sheets/bryce-desktop-2.webp](sheets/bryce-desktop-2.webp), [sheets/bryce-desktop-3.webp](sheets/bryce-desktop-3.webp)
- default/ipadportrait: 23 changed, 1 new of 95: [sheets/default-ipadportrait-1.webp](sheets/default-ipadportrait-1.webp), [sheets/default-ipadportrait-2.webp](sheets/default-ipadportrait-2.webp)
- bryce/ipadportrait: 19 changed, 1 new of 95: [sheets/bryce-ipadportrait-1.webp](sheets/bryce-ipadportrait-1.webp), [sheets/bryce-ipadportrait-2.webp](sheets/bryce-ipadportrait-2.webp)
- default/ipadlandscape: 23 changed, 1 new of 95: [sheets/default-ipadlandscape-1.webp](sheets/default-ipadlandscape-1.webp), [sheets/default-ipadlandscape-2.webp](sheets/default-ipadlandscape-2.webp)
- bryce/ipadlandscape: 26 changed, 1 new of 95: [sheets/bryce-ipadlandscape-1.webp](sheets/bryce-ipadlandscape-1.webp), [sheets/bryce-ipadlandscape-2.webp](sheets/bryce-ipadlandscape-2.webp), [sheets/bryce-ipadlandscape-3.webp](sheets/bryce-ipadlandscape-3.webp)
