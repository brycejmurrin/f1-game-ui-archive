# Review digest · 2026-12-20-f4f40bfc19

29 of 96 screens changed vs 2026-12-20-bb6e29bd25 (+15 unstable, likely 3D noise); biggest: careergarage 45.24% (bryce/ipadportrait).

- Compare site: https://brycejmurrin.github.io/f1-game-ui-archive/snapshots/2026-12-20-f4f40bfc19/compare/
- Commit: `f4f40bfc19` Merge pull request #14230 from brycejmurrin/train/20261221T0452-14221
- Baseline: 2026-12-20-bb6e29bd25
- Images: 997 across 12 cells; screens new 0, changed 29, unstable-changed 15, same 52, gone 0
- Unstable screens (3D canvas noise; ignore pixel change unless the UI itself differs): cameratuner, garage, garagewheels, hudbuttons, hudlive, hudmanual, hudtouch, lightingtuner, lightingtunerfly, pause, photocontrols, photostudio, results, resultsseason, steerphone
- Lint: 0 findings from `lint/lint.json`

## Biggest changes

| screen | cell | % changed |
|---|---|---|
| careergarage | bryce/ipadportrait | 45.24 |
| pauserestart | default/ipadportrait | 33.48 |
| careergarage | default/ipadlandscape | 32.27 |
| pausemessages | default/ipadportrait | 30.99 |
| pausecheckpoints | default/desktop | 30.03 |
| pauserestart | default/desktop | 28.51 |
| careergarage | bryce/landscape | 26.85 |
| careergarage | bryce/portrait | 26.48 |
| pausemessages | default/ipadlandscape | 26.31 |
| selectcar | bryce/portrait | 24.8 |

## Near-duplicate screens (config/screen-aliases.json)

- datahub is an alias of dataschedule: The Data hub opens on its SCHEDULE tab (catalog view #dh-tab-schedule), and dataschedule opens the same hub and clicks that already-selected tab, so both show the same schedule panel: the images are byte-identical in all six cells on 2026-12-19-966c1a554b. datahub stays the flow-map parent of the other data* tabs. Measured: default/portrait same image, bryce/portrait same image, light/portrait 0.0%, default/landscape same image, bryce/landscape same image, default/desktop same image, bryce/desktop same image, light/desktop same image, default/ipadportrait same image, bryce/ipadportrait same image, default/ipadlandscape same image, bryce/ipadlandscape same image.
- hudpause is a variant of pause: The same pause sheet over the survey HUD with no race: only the session card differs (NO RACE / 'Your session is held here' instead of MONZA RACE . LAP 1/3). 0.3% of pixels differ in landscape, 5-15% in portrait and desktop where the card is taller. Measured: default/portrait 11.3%, bryce/portrait 15.45%, default/landscape 4.69%, bryce/landscape 0.91%, default/desktop 4.4%, bryce/desktop 5.37%, default/ipadportrait 8.8%, bryce/ipadportrait 7.12%, default/ipadlandscape 5.13%, bryce/ipadlandscape 6.32%.
- photocontrols is an alias of lightingtunerfly: Same catalog route as lightingtunerfly (#pc-toggle on the Lighting tuner), so it shows the same Lighting panel in free camera: 0.03-0.05% of pixels differ on phones. On desktop only the 3D backdrop differs (garage vs black). The real Pause > PHOTO door is the archive recipe pausephoto (#95). Measured: default/portrait 0.67%, bryce/portrait 0.93%, default/landscape 1.3%, bryce/landscape 1.57%, default/desktop 2.72%, bryce/desktop 2.91%, default/ipadportrait 0.07%, bryce/ipadportrait 0.18%, default/ipadlandscape 1.09%, bryce/ipadlandscape 1.3%.
- resultsseason is a variant of results: Results after a season round: title ROUND 1 - MONZA, a 'Round objective missed' line and RETURN TO CAREER instead of RACE AGAIN. 0.6% of pixels differ on desktop, 3-11% on phones. Measured: default/portrait 7.14%, bryce/portrait 9.34%, default/landscape 4.58%, bryce/landscape 7.16%, default/desktop 3.83%, bryce/desktop 5.43%, default/ipadportrait 5.97%, bryce/ipadportrait 6.1%, default/ipadlandscape 4.24%, bryce/ipadlandscape 6.45%.
- Not shot by design in some cells: bench, cameratuner, careergarage, careergo, careerguide, careerhistory, customize, dataexport, datalive, datatelemetry, duelpicker, evening, flybyeditor, garage, garagelivery, garageteam, garagewheels, hud, hudbuttons, hudlive, hudmanual, hudpause, hudtouch, lightingtuner, lightingtunerfly, loading, pausecheckpoints, pausehowto, pauseinputs, pausemessages, pausephoto, pausequit, pauserestart, phonepad, photocontrols, photostudio, photostudiocircuit, practice, resultsseason, selectcar, selectclassics, selectseason, settingscredits, spotify, steerphone, teampicker, titlecontinue, trackdesigner, trackdetail, vsfriend, watch, weekly: the light profile is a subset by design: only the screens config/capture.json profiles.light.screens lists, in portrait and desktop
- Not shot by design in some cells: hudmock-all-on-chase, hudmock-all-on-cockpit, hudmock-all-on-helmet, hudmock-all-on-hood, hudmock-all-on-tv, hudmock-shipped-chase, hudmock-shipped-cockpit, hudmock-shipped-helmet, hudmock-shipped-hood, hudmock-shipped-tv: f1-game's HUD mock (tools/shot/hud-mock.mjs) has no portrait layout: the race HUD is landscape-only on phones, so hudmock-* is shot in landscape, desktop and the iPad forms only
- Not shot by design in some cells: phonepad: the door only exists on touch devices (phones and iPads), so there is no desktop screen
- Not shot by design in some cells: steerphone: the door is hidden on touch devices (mouse/trackpad only), so there is no phone or iPad screen

All screens: [all.html](all.html) (44 sheets)

## Contact sheets

- default/portrait: 29 changed, 0 new of 85: [sheets/default-portrait-1.webp](sheets/default-portrait-1.webp), [sheets/default-portrait-2.webp](sheets/default-portrait-2.webp), [sheets/default-portrait-3.webp](sheets/default-portrait-3.webp)
- bryce/portrait: 31 changed, 0 new of 85: [sheets/bryce-portrait-1.webp](sheets/bryce-portrait-1.webp), [sheets/bryce-portrait-2.webp](sheets/bryce-portrait-2.webp), [sheets/bryce-portrait-3.webp](sheets/bryce-portrait-3.webp)
- light/portrait: 4 changed, 0 new of 34: [sheets/light-portrait-1.webp](sheets/light-portrait-1.webp)
- default/landscape: 30 changed, 0 new of 95: [sheets/default-landscape-1.webp](sheets/default-landscape-1.webp), [sheets/default-landscape-2.webp](sheets/default-landscape-2.webp), [sheets/default-landscape-3.webp](sheets/default-landscape-3.webp)
- bryce/landscape: 28 changed, 0 new of 95: [sheets/bryce-landscape-1.webp](sheets/bryce-landscape-1.webp), [sheets/bryce-landscape-2.webp](sheets/bryce-landscape-2.webp), [sheets/bryce-landscape-3.webp](sheets/bryce-landscape-3.webp)
- default/desktop: 28 changed, 1 new of 95: [sheets/default-desktop-1.webp](sheets/default-desktop-1.webp), [sheets/default-desktop-2.webp](sheets/default-desktop-2.webp), [sheets/default-desktop-3.webp](sheets/default-desktop-3.webp)
- bryce/desktop: 30 changed, 0 new of 94: [sheets/bryce-desktop-1.webp](sheets/bryce-desktop-1.webp), [sheets/bryce-desktop-2.webp](sheets/bryce-desktop-2.webp), [sheets/bryce-desktop-3.webp](sheets/bryce-desktop-3.webp)
- light/desktop: 4 changed, 0 new of 34: [sheets/light-desktop-1.webp](sheets/light-desktop-1.webp)
- default/ipadportrait: 30 changed, 0 new of 95: [sheets/default-ipadportrait-1.webp](sheets/default-ipadportrait-1.webp), [sheets/default-ipadportrait-2.webp](sheets/default-ipadportrait-2.webp), [sheets/default-ipadportrait-3.webp](sheets/default-ipadportrait-3.webp)
- bryce/ipadportrait: 24 changed, 0 new of 95: [sheets/bryce-ipadportrait-1.webp](sheets/bryce-ipadportrait-1.webp), [sheets/bryce-ipadportrait-2.webp](sheets/bryce-ipadportrait-2.webp)
- default/ipadlandscape: 28 changed, 0 new of 95: [sheets/default-ipadlandscape-1.webp](sheets/default-ipadlandscape-1.webp), [sheets/default-ipadlandscape-2.webp](sheets/default-ipadlandscape-2.webp), [sheets/default-ipadlandscape-3.webp](sheets/default-ipadlandscape-3.webp)
- bryce/ipadlandscape: 28 changed, 0 new of 95: [sheets/bryce-ipadlandscape-1.webp](sheets/bryce-ipadlandscape-1.webp), [sheets/bryce-ipadlandscape-2.webp](sheets/bryce-ipadlandscape-2.webp), [sheets/bryce-ipadlandscape-3.webp](sheets/bryce-ipadlandscape-3.webp)
