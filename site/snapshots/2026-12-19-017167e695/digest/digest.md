# Review digest · 2026-12-19-017167e695

7 of 96 screens changed vs 2026-12-19-0897260a05-r2 (+6 unstable, likely 3D noise); biggest: settingsstrategy 24.35% (bryce/portrait).

- Compare site: https://brycejmurrin.github.io/f1-game-ui-archive/snapshots/2026-12-19-017167e695/compare/
- Commit: `017167e695` Merge pull request #13955 from brycejmurrin/train/20261219T1632-13934
- Baseline: 2026-12-19-0897260a05-r2
- Images: 550 across 6 cells; screens new 0, changed 7, unstable-changed 6, same 83, gone 0
- Unstable screens (3D canvas noise; ignore pixel change unless the UI itself differs): cameratuner, flybyeditor, lightingtuner, lightingtunerfly, pause, photocontrols
- Lint: 0 findings from `lint/lint.json`

## Biggest changes

| screen | cell | % changed |
|---|---|---|
| settingsstrategy | bryce/portrait | 24.35 |
| settingsstrategy | bryce/desktop | 20.27 |
| settingspractice | bryce/portrait | 19.23 |
| settingspractice | default/portrait | 17.44 |
| settingsreview | bryce/portrait | 16.31 |
| settingsreview | bryce/desktop | 14.12 |
| settingspractice | bryce/desktop | 13.93 |
| settingspractice | default/desktop | 13.24 |
| settingsstrategy | bryce/landscape | 11.69 |
| settingsstrategy | default/landscape | 11.45 |

## Near-duplicate screens (config/screen-aliases.json)

- hudpause is a variant of pause: The same pause sheet over the survey HUD with no race: only the session card differs (NO RACE / 'Your session is held here' instead of MONZA RACE . LAP 1/3). 0.3% of pixels differ in landscape, 5-15% in portrait and desktop where the card is taller. Measured: default/portrait 9.41%, bryce/portrait 15.22%, default/landscape 0.28%, bryce/landscape 0.29%, default/desktop 4.99%, bryce/desktop 5.31%.
- photocontrols is an alias of lightingtunerfly: Same catalog route as lightingtunerfly (#pc-toggle on the Lighting tuner), so it shows the same Lighting panel in free camera: 0.03-0.05% of pixels differ on phones. On desktop only the 3D backdrop differs (garage vs black). The real Pause > PHOTO door is the archive recipe pausephoto (#95). Measured: default/portrait 0.32%, bryce/portrait 0.4%, default/landscape 0.34%, bryce/landscape 0.2%, default/desktop 1.07%, bryce/desktop 1.01%.
- resultsseason is a variant of results: Results after a season round: title ROUND 1 - MONZA, a 'Round objective missed' line and RETURN TO CAREER instead of RACE AGAIN. 0.6% of pixels differ on desktop, 3-11% on phones. Measured: default/portrait 7.81%, bryce/portrait 9.84%, default/landscape 10.48%, bryce/landscape 5.28%, default/desktop 8.03%, bryce/desktop 4.0%.
- Not shot by design in some cells: hudmock-all-on-chase, hudmock-all-on-cockpit, hudmock-all-on-helmet, hudmock-all-on-hood, hudmock-all-on-tv, hudmock-shipped-chase, hudmock-shipped-cockpit, hudmock-shipped-helmet, hudmock-shipped-hood, hudmock-shipped-tv: f1-game's HUD mock (tools/shot/hud-mock.mjs) has no portrait layout: the race HUD is landscape-only on phones, so hudmock-* is shot in landscape and desktop only
- Not shot by design in some cells: phonepad: the door only exists on touch devices (phones), so there is no desktop screen
- Not shot by design in some cells: steerphone: the door is hidden on touch devices (mouse/trackpad only), so there is no phone screen

All screens: [all.html](all.html) (24 sheets)

## Contact sheets

- default/portrait: 10 changed, 0 new of 85: [sheets/default-portrait-1.jpg](sheets/default-portrait-1.jpg)
- bryce/portrait: 9 changed, 0 new of 85: [sheets/bryce-portrait-1.jpg](sheets/bryce-portrait-1.jpg)
- default/landscape: 10 changed, 0 new of 95: [sheets/default-landscape-1.jpg](sheets/default-landscape-1.jpg)
- bryce/landscape: 10 changed, 0 new of 95: [sheets/bryce-landscape-1.jpg](sheets/bryce-landscape-1.jpg)
- default/desktop: 11 changed, 0 new of 95: [sheets/default-desktop-1.jpg](sheets/default-desktop-1.jpg)
- bryce/desktop: 12 changed, 0 new of 95: [sheets/bryce-desktop-1.jpg](sheets/bryce-desktop-1.jpg)
