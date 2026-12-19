# Review digest · 2026-12-19-78ae42e329

10 of 73 screens changed vs 2026-12-19-0483c8a401 (+15 unstable, likely 3D noise); biggest: datahub 7.07% (bryce/portrait).

- Compare site: https://brycejmurrin.github.io/f1-game-ui-archive/snapshots/2026-12-19-78ae42e329/compare/
- Commit: `78ae42e329` Merge pull request #13916 from brycejmurrin/train/20261219T1129-13897-13893-13896
- Baseline: 2026-12-19-0483c8a401
- Images: 418 across 6 cells; screens new 0, changed 10, unstable-changed 15, same 48, gone 0
- Unstable screens (3D canvas noise; ignore pixel change unless the UI itself differs): cameratuner, flybyeditor, garage, garagewheels, hud, hudbuttons, hudmanual, hudtouch, lightingtuner, lightingtunerfly, photocontrols, photostudio, results, season-setup, trackdesigner
- Lint: 0 findings from `lint/lint.json`

## Biggest changes

| screen | cell | % changed |
|---|---|---|
| datahub | bryce/portrait | 7.07 |
| datalive | bryce/portrait | 4.57 |
| datalive | bryce/desktop | 3.55 |
| select | bryce/portrait | 3.0 |
| datalive | default/landscape | 2.99 |
| career | bryce/portrait | 2.97 |
| datalive | default/desktop | 2.81 |
| datalive | default/portrait | 2.74 |
| dataresults | bryce/portrait | 2.67 |
| dataresults | bryce/desktop | 2.65 |

## Near-duplicate screens (config/screen-aliases.json)

- hudpause is a variant of pause: The same pause sheet over the survey HUD with no race: only the session card differs (NO RACE / 'Your session is held here' instead of MONZA RACE . LAP 1/3). 0.3% of pixels differ in landscape, 5-15% in portrait and desktop where the card is taller. Measured: default/portrait 9.32%, bryce/portrait 15.21%, default/landscape 0.28%, bryce/landscape 0.28%, default/desktop 4.61%, bryce/desktop 5.26%.
- photocontrols is an alias of lightingtunerfly: Same catalog route as lightingtunerfly (#pc-toggle on the Lighting tuner), so it shows the same Lighting panel in free camera: 0.03-0.05% of pixels differ on phones. On desktop only the 3D backdrop differs (garage vs black). The real Pause > PHOTO door is the archive recipe pausephoto (#95). Measured: default/portrait 0.03%, bryce/portrait 0.03%, default/landscape 0.05%, bryce/landscape 0.05%, default/desktop 59.76%, bryce/desktop 46.75%.
- resultsseason is a variant of results: Results after a season round: title ROUND 1 - MONZA, a 'Round objective missed' line and RETURN TO CAREER instead of RACE AGAIN. 0.6% of pixels differ on desktop, 3-11% on phones. Measured: default/portrait 8.83%, bryce/portrait 10.79%, default/landscape 2.73%, bryce/landscape 4.93%, default/desktop 0.63%, bryce/desktop 0.62%.
- Not shot by design in some cells: hudmock-all-on-chase, hudmock-all-on-cockpit, hudmock-all-on-helmet, hudmock-all-on-hood, hudmock-all-on-tv, hudmock-shipped-chase, hudmock-shipped-cockpit, hudmock-shipped-helmet, hudmock-shipped-hood, hudmock-shipped-tv: f1-game's HUD mock (tools/shot/hud-mock.mjs) has no portrait layout: the race HUD is landscape-only on phones, so hudmock-* is shot in landscape and desktop only

All screens: [all.html](all.html) (18 sheets)

## Contact sheets

- default/portrait: 13 changed, 0 new of 63: [sheets/default-portrait-1.jpg](sheets/default-portrait-1.jpg), [sheets/default-portrait-2.jpg](sheets/default-portrait-2.jpg)
- bryce/portrait: 21 changed, 0 new of 63: [sheets/bryce-portrait-1.jpg](sheets/bryce-portrait-1.jpg), [sheets/bryce-portrait-2.jpg](sheets/bryce-portrait-2.jpg)
- default/landscape: 4 changed, 0 new of 73: [sheets/default-landscape-1.jpg](sheets/default-landscape-1.jpg)
- bryce/landscape: 3 changed, 0 new of 73: [sheets/bryce-landscape-1.jpg](sheets/bryce-landscape-1.jpg)
- default/desktop: 7 changed, 0 new of 73: [sheets/default-desktop-1.jpg](sheets/default-desktop-1.jpg)
- bryce/desktop: 5 changed, 0 new of 73: [sheets/bryce-desktop-1.jpg](sheets/bryce-desktop-1.jpg)
