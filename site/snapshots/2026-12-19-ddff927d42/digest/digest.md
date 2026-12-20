# Review digest · 2026-12-19-ddff927d42

37 of 96 screens changed vs 2026-12-19-30f410eb45 (+16 unstable, likely 3D noise); biggest: careergarage 48.73% (bryce/landscape).

- Compare site: https://brycejmurrin.github.io/f1-game-ui-archive/snapshots/2026-12-19-ddff927d42/compare/
- Commit: `ddff927d42` Merge pull request #13982 from brycejmurrin/train/20261220T0036-13967
- Baseline: 2026-12-19-30f410eb45
- Images: 550 across 6 cells; screens new 0, changed 37, unstable-changed 16, same 43, gone 0
- Unstable screens (3D canvas noise; ignore pixel change unless the UI itself differs): cameratuner, flybyeditor, garage, garagewheels, hudbuttons, hudlive, hudmanual, hudtouch, lightingtuner, lightingtunerfly, pause, photocontrols, photostudio, results, resultsseason, steerphone
- Lint: 0 findings from `lint/lint.json`

## Biggest changes

| screen | cell | % changed |
|---|---|---|
| careergarage | bryce/landscape | 48.73 |
| garagelivery | bryce/desktop | 46.44 |
| selectcar | bryce/landscape | 46.31 |
| garagelivery | bryce/landscape | 42.13 |
| careergarage | bryce/portrait | 40.4 |
| garageteam | bryce/landscape | 36.26 |
| garagelivery | default/landscape | 32.02 |
| pauserestart | default/desktop | 27.33 |
| careergarage | bryce/desktop | 25.92 |
| pausecheckpoints | default/desktop | 24.23 |

## Near-duplicate screens (config/screen-aliases.json)

- datahub is an alias of dataschedule: The Data hub opens on its SCHEDULE tab (catalog view #dh-tab-schedule), and dataschedule opens the same hub and clicks that already-selected tab, so both show the same schedule panel: the images are byte-identical in all six cells on 2026-12-19-966c1a554b. datahub stays the flow-map parent of the other data* tabs. Measured: default/portrait 0.0%, bryce/portrait 0.0%, default/landscape same image, bryce/landscape same image, default/desktop same image, bryce/desktop same image.
- hudpause is a variant of pause: The same pause sheet over the survey HUD with no race: only the session card differs (NO RACE / 'Your session is held here' instead of MONZA RACE . LAP 1/3). 0.3% of pixels differ in landscape, 5-15% in portrait and desktop where the card is taller. Measured: default/portrait 9.41%, bryce/portrait 15.22%, default/landscape 0.28%, bryce/landscape 0.28%, default/desktop 4.21%, bryce/desktop 5.3%.
- photocontrols is an alias of lightingtunerfly: Same catalog route as lightingtunerfly (#pc-toggle on the Lighting tuner), so it shows the same Lighting panel in free camera: 0.03-0.05% of pixels differ on phones. On desktop only the 3D backdrop differs (garage vs black). The real Pause > PHOTO door is the archive recipe pausephoto (#95). Measured: default/portrait 3.06%, bryce/portrait 0.17%, default/landscape 1.18%, bryce/landscape 1.41%, default/desktop 0.05%, bryce/desktop 4.51%.
- resultsseason is a variant of results: Results after a season round: title ROUND 1 - MONZA, a 'Round objective missed' line and RETURN TO CAREER instead of RACE AGAIN. 0.6% of pixels differ on desktop, 3-11% on phones. Measured: default/portrait 7.66%, bryce/portrait 9.81%, default/landscape 18.19%, bryce/landscape 5.36%, default/desktop 0.79%, bryce/desktop 0.74%.
- Not shot by design in some cells: hudmock-all-on-chase, hudmock-all-on-cockpit, hudmock-all-on-helmet, hudmock-all-on-hood, hudmock-all-on-tv, hudmock-shipped-chase, hudmock-shipped-cockpit, hudmock-shipped-helmet, hudmock-shipped-hood, hudmock-shipped-tv: f1-game's HUD mock (tools/shot/hud-mock.mjs) has no portrait layout: the race HUD is landscape-only on phones, so hudmock-* is shot in landscape and desktop only
- Not shot by design in some cells: phonepad: the door only exists on touch devices (phones), so there is no desktop screen
- Not shot by design in some cells: steerphone: the door is hidden on touch devices (mouse/trackpad only), so there is no phone screen

All screens: [all.html](all.html) (24 sheets)

## Contact sheets

- default/portrait: 33 changed, 0 new of 85: [sheets/default-portrait-1.webp](sheets/default-portrait-1.webp), [sheets/default-portrait-2.webp](sheets/default-portrait-2.webp), [sheets/default-portrait-3.webp](sheets/default-portrait-3.webp)
- bryce/portrait: 33 changed, 0 new of 85: [sheets/bryce-portrait-1.webp](sheets/bryce-portrait-1.webp), [sheets/bryce-portrait-2.webp](sheets/bryce-portrait-2.webp), [sheets/bryce-portrait-3.webp](sheets/bryce-portrait-3.webp)
- default/landscape: 33 changed, 0 new of 95: [sheets/default-landscape-1.webp](sheets/default-landscape-1.webp), [sheets/default-landscape-2.webp](sheets/default-landscape-2.webp), [sheets/default-landscape-3.webp](sheets/default-landscape-3.webp)
- bryce/landscape: 36 changed, 0 new of 95: [sheets/bryce-landscape-1.webp](sheets/bryce-landscape-1.webp), [sheets/bryce-landscape-2.webp](sheets/bryce-landscape-2.webp), [sheets/bryce-landscape-3.webp](sheets/bryce-landscape-3.webp)
- default/desktop: 28 changed, 0 new of 95: [sheets/default-desktop-1.webp](sheets/default-desktop-1.webp), [sheets/default-desktop-2.webp](sheets/default-desktop-2.webp), [sheets/default-desktop-3.webp](sheets/default-desktop-3.webp)
- bryce/desktop: 28 changed, 0 new of 95: [sheets/bryce-desktop-1.webp](sheets/bryce-desktop-1.webp), [sheets/bryce-desktop-2.webp](sheets/bryce-desktop-2.webp), [sheets/bryce-desktop-3.webp](sheets/bryce-desktop-3.webp)
