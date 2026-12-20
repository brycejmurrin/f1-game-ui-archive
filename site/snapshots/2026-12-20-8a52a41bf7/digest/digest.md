# Review digest · 2026-12-20-8a52a41bf7

0 of 96 screens changed vs 2026-12-20-9355b190b1 (+2 unstable, likely 3D noise).

- Compare site: https://brycejmurrin.github.io/f1-game-ui-archive/snapshots/2026-12-20-8a52a41bf7/compare/
- Commit: `8a52a41bf7` Merge pull request #14092 from brycejmurrin/train/20261220T0849-14034-14036-14064-14067-14068-14069-14087
- Baseline: 2026-12-20-9355b190b1
- Images: 930 across 10 cells; screens new 0, changed 0, unstable-changed 2, same 94, gone 0
- Unstable screens (3D canvas noise; ignore pixel change unless the UI itself differs): steerphone, trackdesigner
- Lint: 0 findings from `lint/lint.json`

## Near-duplicate screens (config/screen-aliases.json)

- datahub is an alias of dataschedule: The Data hub opens on its SCHEDULE tab (catalog view #dh-tab-schedule), and dataschedule opens the same hub and clicks that already-selected tab, so both show the same schedule panel: the images are byte-identical in all six cells on 2026-12-19-966c1a554b. datahub stays the flow-map parent of the other data* tabs. Measured: default/portrait 0.0%, bryce/portrait 0.0%, default/landscape same image, bryce/landscape same image, default/desktop same image, bryce/desktop same image, default/ipadportrait same image, bryce/ipadportrait same image, default/ipadlandscape same image, bryce/ipadlandscape same image.
- hudpause is a variant of pause: The same pause sheet over the survey HUD with no race: only the session card differs (NO RACE / 'Your session is held here' instead of MONZA RACE . LAP 1/3). 0.3% of pixels differ in landscape, 5-15% in portrait and desktop where the card is taller. Measured: default/portrait 9.43%, bryce/portrait 15.21%, default/landscape 4.69%, bryce/landscape 0.91%, default/desktop 4.21%, bryce/desktop 5.31%, default/ipadportrait 5.12%, bryce/ipadportrait 5.03%, default/ipadlandscape 8.63%, bryce/ipadlandscape 6.51%.
- photocontrols is an alias of lightingtunerfly: Same catalog route as lightingtunerfly (#pc-toggle on the Lighting tuner), so it shows the same Lighting panel in free camera: 0.03-0.05% of pixels differ on phones. On desktop only the 3D backdrop differs (garage vs black). The real Pause > PHOTO door is the archive recipe pausephoto (#95). Measured: default/portrait 0.49%, bryce/portrait 0.21%, default/landscape 3.78%, bryce/landscape 1.31%, default/desktop 0.25%, bryce/desktop 0.23%, default/ipadportrait 0.6%, bryce/ipadportrait 2.88%, default/ipadlandscape 2.93%, bryce/ipadlandscape 0.09%.
- resultsseason is a variant of results: Results after a season round: title ROUND 1 - MONZA, a 'Round objective missed' line and RETURN TO CAREER instead of RACE AGAIN. 0.6% of pixels differ on desktop, 3-11% on phones. Measured: default/portrait 7.7%, bryce/portrait 9.83%, default/landscape 2.89%, bryce/landscape 2.93%, default/desktop 0.87%, bryce/desktop 0.84%, default/ipadportrait 1.03%, bryce/ipadportrait 0.56%, default/ipadlandscape 0.79%, bryce/ipadlandscape 0.8%.
- Not shot by design in some cells: hudmock-all-on-chase, hudmock-all-on-cockpit, hudmock-all-on-helmet, hudmock-all-on-hood, hudmock-all-on-tv, hudmock-shipped-chase, hudmock-shipped-cockpit, hudmock-shipped-helmet, hudmock-shipped-hood, hudmock-shipped-tv: f1-game's HUD mock (tools/shot/hud-mock.mjs) has no portrait layout: the race HUD is landscape-only on phones, so hudmock-* is shot in landscape, desktop and the iPad forms only
- Not shot by design in some cells: phonepad: the door only exists on touch devices (phones and iPads), so there is no desktop screen
- Not shot by design in some cells: steerphone: the door is hidden on touch devices (mouse/trackpad only), so there is no phone or iPad screen

All screens: [all.html](all.html) (40 sheets)

## Contact sheets

- default/portrait: no changes (85 images)
- bryce/portrait: no changes (85 images)
- default/landscape: 1 changed, 0 new of 95: [sheets/default-landscape-1.webp](sheets/default-landscape-1.webp)
- bryce/landscape: no changes (95 images)
- default/desktop: 1 changed, 0 new of 95: [sheets/default-desktop-1.webp](sheets/default-desktop-1.webp)
- bryce/desktop: 1 changed, 0 new of 95: [sheets/bryce-desktop-1.webp](sheets/bryce-desktop-1.webp)
- default/ipadportrait: no changes (95 images)
- bryce/ipadportrait: no changes (95 images)
- default/ipadlandscape: no changes (95 images)
- bryce/ipadlandscape: no changes (95 images)
