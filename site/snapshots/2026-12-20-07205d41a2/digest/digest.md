# Review digest · 2026-12-20-07205d41a2

27 of 95 screens changed vs 2026-12-19-7b7f17641f (+17 unstable, likely 3D noise); biggest: careergarage 44.38% (bryce/desktop).

- Compare site: https://brycejmurrin.github.io/f1-game-ui-archive/snapshots/2026-12-20-07205d41a2/compare/
- Commit: `07205d41a2` Merge pull request #14062 from brycejmurrin/train/20261220T0609-14007-14008-14010
- Baseline: 2026-12-19-7b7f17641f
- Images: 920 across 10 cells; screens new 0, changed 27, unstable-changed 17, same 51, gone 0
- Unstable screens (3D canvas noise; ignore pixel change unless the UI itself differs): cameratuner, flybyeditor, garage, garagewheels, hudbuttons, hudlive, hudmanual, hudtouch, lightingtuner, lightingtunerfly, pause, photocontrols, photostudio, results, resultsseason, steerphone, trackdesigner
- Lint: 0 findings from `lint/lint.json`

## Biggest changes

| screen | cell | % changed |
|---|---|---|
| careergarage | bryce/desktop | 44.38 |
| garageteam | bryce/desktop | 35.44 |
| pausequit | default/desktop | 34.42 |
| pausecheckpoints | default/desktop | 29.24 |
| careergarage | default/ipadlandscape | 28.62 |
| garagelivery | default/landscape | 28.07 |
| careergarage | bryce/portrait | 26.47 |
| pausequit | default/ipadportrait | 25.37 |
| pausemessages | default/desktop | 25.03 |
| garageteam | bryce/ipadportrait | 24.24 |

## Near-duplicate screens (config/screen-aliases.json)

- datahub is an alias of dataschedule: The Data hub opens on its SCHEDULE tab (catalog view #dh-tab-schedule), and dataschedule opens the same hub and clicks that already-selected tab, so both show the same schedule panel: the images are byte-identical in all six cells on 2026-12-19-966c1a554b. datahub stays the flow-map parent of the other data* tabs. Measured: default/portrait same image, bryce/portrait same image, default/landscape same image, bryce/landscape 0.0%, default/desktop same image, bryce/desktop same image, default/ipadportrait 0.0%, bryce/ipadportrait 0.0%, default/ipadlandscape same image, bryce/ipadlandscape same image.
- hudpause is a variant of pause: The same pause sheet over the survey HUD with no race: only the session card differs (NO RACE / 'Your session is held here' instead of MONZA RACE . LAP 1/3). 0.3% of pixels differ in landscape, 5-15% in portrait and desktop where the card is taller. Measured: default/portrait 17.07%, bryce/portrait 23.11%, default/landscape 4.69%, bryce/landscape 0.91%, default/desktop 9.7%, bryce/desktop 24.77%, default/ipadportrait 8.42%, bryce/ipadportrait 6.68%, default/ipadlandscape 8.64%, bryce/ipadlandscape 13.83%.
- photocontrols is an alias of lightingtunerfly: Same catalog route as lightingtunerfly (#pc-toggle on the Lighting tuner), so it shows the same Lighting panel in free camera: 0.03-0.05% of pixels differ on phones. On desktop only the 3D backdrop differs (garage vs black). The real Pause > PHOTO door is the archive recipe pausephoto (#95). Measured: default/portrait 0.67%, bryce/portrait 0.04%, default/landscape 1.42%, bryce/landscape 0.07%, default/desktop 2.45%, bryce/desktop 2.19%, default/ipadportrait 0.77%, bryce/ipadportrait 0.2%, default/ipadlandscape 1.86%, bryce/ipadlandscape 1.4%.
- resultsseason is a variant of results: Results after a season round: title ROUND 1 - MONZA, a 'Round objective missed' line and RETURN TO CAREER instead of RACE AGAIN. 0.6% of pixels differ on desktop, 3-11% on phones. Measured: default/portrait 7.58%, bryce/portrait 9.71%, default/landscape 0.83%, bryce/landscape 0.86%, default/desktop 2.4%, bryce/desktop 2.43%, default/ipadportrait 0.69%, bryce/ipadportrait 0.38%, default/ipadlandscape 0.89%, bryce/ipadlandscape 0.8%.
- Not shot by design in some cells: hudmock-all-on-chase, hudmock-all-on-cockpit, hudmock-all-on-helmet, hudmock-all-on-hood, hudmock-all-on-tv, hudmock-shipped-chase, hudmock-shipped-cockpit, hudmock-shipped-helmet, hudmock-shipped-hood, hudmock-shipped-tv: f1-game's HUD mock (tools/shot/hud-mock.mjs) has no portrait layout: the race HUD is landscape-only on phones, so hudmock-* is shot in landscape, desktop and the iPad forms only
- Not shot by design in some cells: phonepad: the door only exists on touch devices (phones and iPads), so there is no desktop screen
- Not shot by design in some cells: steerphone: the door is hidden on touch devices (mouse/trackpad only), so there is no phone or iPad screen

All screens: [all.html](all.html) (40 sheets)

## Contact sheets

- default/portrait: 21 changed, 0 new of 84: [sheets/default-portrait-1.webp](sheets/default-portrait-1.webp), [sheets/default-portrait-2.webp](sheets/default-portrait-2.webp)
- bryce/portrait: 22 changed, 0 new of 84: [sheets/bryce-portrait-1.webp](sheets/bryce-portrait-1.webp), [sheets/bryce-portrait-2.webp](sheets/bryce-portrait-2.webp)
- default/landscape: 22 changed, 0 new of 94: [sheets/default-landscape-1.webp](sheets/default-landscape-1.webp), [sheets/default-landscape-2.webp](sheets/default-landscape-2.webp)
- bryce/landscape: 13 changed, 0 new of 94: [sheets/bryce-landscape-1.webp](sheets/bryce-landscape-1.webp), [sheets/bryce-landscape-2.webp](sheets/bryce-landscape-2.webp)
- default/desktop: 21 changed, 0 new of 94: [sheets/default-desktop-1.webp](sheets/default-desktop-1.webp), [sheets/default-desktop-2.webp](sheets/default-desktop-2.webp)
- bryce/desktop: 25 changed, 0 new of 94: [sheets/bryce-desktop-1.webp](sheets/bryce-desktop-1.webp), [sheets/bryce-desktop-2.webp](sheets/bryce-desktop-2.webp), [sheets/bryce-desktop-3.webp](sheets/bryce-desktop-3.webp)
- default/ipadportrait: 18 changed, 0 new of 94: [sheets/default-ipadportrait-1.webp](sheets/default-ipadportrait-1.webp), [sheets/default-ipadportrait-2.webp](sheets/default-ipadportrait-2.webp)
- bryce/ipadportrait: 22 changed, 0 new of 94: [sheets/bryce-ipadportrait-1.webp](sheets/bryce-ipadportrait-1.webp), [sheets/bryce-ipadportrait-2.webp](sheets/bryce-ipadportrait-2.webp)
- default/ipadlandscape: 23 changed, 0 new of 94: [sheets/default-ipadlandscape-1.webp](sheets/default-ipadlandscape-1.webp), [sheets/default-ipadlandscape-2.webp](sheets/default-ipadlandscape-2.webp)
- bryce/ipadlandscape: 22 changed, 0 new of 94: [sheets/bryce-ipadlandscape-1.webp](sheets/bryce-ipadlandscape-1.webp), [sheets/bryce-ipadlandscape-2.webp](sheets/bryce-ipadlandscape-2.webp)
