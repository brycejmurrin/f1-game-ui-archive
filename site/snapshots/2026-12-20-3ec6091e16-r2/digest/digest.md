# Review digest · 2026-12-20-3ec6091e16-r2

18 of 96 screens changed vs 2026-12-20-3ec6091e16 (+17 unstable, likely 3D noise); biggest: selectcar 44.42% (default/desktop).

- Compare site: https://brycejmurrin.github.io/f1-game-ui-archive/snapshots/2026-12-20-3ec6091e16-r2/compare/
- Commit: `3ec6091e16` Merge pull request #14102 from brycejmurrin/train/20261220T1220-14097
- Baseline: 2026-12-20-3ec6091e16
- Images: 998 across 12 cells; screens new 0, changed 18, unstable-changed 17, same 61, gone 0
- Unstable screens (3D canvas noise; ignore pixel change unless the UI itself differs): cameratuner, flybyeditor, garage, garagewheels, hudbuttons, hudlive, hudmanual, hudtouch, lightingtuner, lightingtunerfly, pause, photocontrols, photostudio, results, resultsseason, steerphone, trackdesigner
- Lint: 0 findings from `lint/lint.json`

## Biggest changes

| screen | cell | % changed |
|---|---|---|
| selectcar | default/desktop | 44.42 |
| careergarage | default/desktop | 38.5 |
| selectcar | bryce/ipadportrait | 38.37 |
| selectcar | bryce/desktop | 35.44 |
| pausequit | default/desktop | 28.25 |
| pauserestart | default/ipadlandscape | 28.23 |
| pausecheckpoints | default/ipadlandscape | 26.72 |
| careergarage | bryce/landscape | 26.38 |
| pauseinputs | default/ipadportrait | 23.96 |
| pauserestart | bryce/desktop | 23.12 |

## Near-duplicate screens (config/screen-aliases.json)

- datahub is an alias of dataschedule: The Data hub opens on its SCHEDULE tab (catalog view #dh-tab-schedule), and dataschedule opens the same hub and clicks that already-selected tab, so both show the same schedule panel: the images are byte-identical in all six cells on 2026-12-19-966c1a554b. datahub stays the flow-map parent of the other data* tabs. Measured: default/portrait 0.0%, bryce/portrait 0.0%, light/portrait 0.0%, default/landscape same image, bryce/landscape same image, default/desktop same image, bryce/desktop same image, light/desktop same image, default/ipadportrait same image, bryce/ipadportrait same image, default/ipadlandscape same image, bryce/ipadlandscape same image.
- hudpause is a variant of pause: The same pause sheet over the survey HUD with no race: only the session card differs (NO RACE / 'Your session is held here' instead of MONZA RACE . LAP 1/3). 0.3% of pixels differ in landscape, 5-15% in portrait and desktop where the card is taller. Measured: default/portrait 9.35%, bryce/portrait 15.2%, default/landscape 10.62%, bryce/landscape 15.42%, default/desktop 8.44%, bryce/desktop 5.46%, default/ipadportrait 11.82%, bryce/ipadportrait 8.52%, default/ipadlandscape 5.2%, bryce/ipadlandscape 6.68%.
- photocontrols is an alias of lightingtunerfly: Same catalog route as lightingtunerfly (#pc-toggle on the Lighting tuner), so it shows the same Lighting panel in free camera: 0.03-0.05% of pixels differ on phones. On desktop only the 3D backdrop differs (garage vs black). The real Pause > PHOTO door is the archive recipe pausephoto (#95). Measured: default/portrait 0.66%, bryce/portrait 0.25%, default/landscape 0.27%, bryce/landscape 6.79%, default/desktop 0.93%, bryce/desktop 0.0%, default/ipadportrait 2.37%, bryce/ipadportrait 0.16%, default/ipadlandscape 3.24%, bryce/ipadlandscape 1.17%.
- resultsseason is a variant of results: Results after a season round: title ROUND 1 - MONZA, a 'Round objective missed' line and RETURN TO CAREER instead of RACE AGAIN. 0.6% of pixels differ on desktop, 3-11% on phones. Measured: default/portrait 7.76%, bryce/portrait 9.9%, default/landscape 0.89%, bryce/landscape 0.83%, default/desktop 2.47%, bryce/desktop 2.47%, default/ipadportrait 1.28%, bryce/ipadportrait 0.78%, default/ipadlandscape 1.45%, bryce/ipadlandscape 1.31%.
- Not shot by design in some cells: bench, cameratuner, careergarage, careergo, careerguide, careerhistory, customize, dataexport, datalive, datatelemetry, duelpicker, evening, flybyeditor, garage, garagelivery, garageteam, garagewheels, hud, hudbuttons, hudlive, hudmanual, hudpause, hudtouch, lightingtuner, lightingtunerfly, loading, pausecheckpoints, pausehowto, pauseinputs, pausemessages, pausephoto, pausequit, pauserestart, phonepad, photocontrols, photostudio, photostudiocircuit, practice, resultsseason, selectcar, selectclassics, selectseason, settingscredits, spotify, steerphone, teampicker, titlecontinue, trackdesigner, trackdetail, vsfriend, watch, weekly: the light profile is a subset by design: only the screens config/capture.json profiles.light.screens lists, in portrait and desktop
- Not shot by design in some cells: hudmock-all-on-chase, hudmock-all-on-cockpit, hudmock-all-on-helmet, hudmock-all-on-hood, hudmock-all-on-tv, hudmock-shipped-chase, hudmock-shipped-cockpit, hudmock-shipped-helmet, hudmock-shipped-hood, hudmock-shipped-tv: f1-game's HUD mock (tools/shot/hud-mock.mjs) has no portrait layout: the race HUD is landscape-only on phones, so hudmock-* is shot in landscape, desktop and the iPad forms only
- Not shot by design in some cells: phonepad: the door only exists on touch devices (phones and iPads), so there is no desktop screen
- Not shot by design in some cells: steerphone: the door is hidden on touch devices (mouse/trackpad only), so there is no phone or iPad screen

All screens: [all.html](all.html) (44 sheets)

## Contact sheets

- default/portrait: 18 changed, 0 new of 85: [sheets/default-portrait-1.webp](sheets/default-portrait-1.webp), [sheets/default-portrait-2.webp](sheets/default-portrait-2.webp)
- bryce/portrait: 19 changed, 0 new of 85: [sheets/bryce-portrait-1.webp](sheets/bryce-portrait-1.webp), [sheets/bryce-portrait-2.webp](sheets/bryce-portrait-2.webp)
- light/portrait: no changes (34 images)
- default/landscape: 21 changed, 0 new of 95: [sheets/default-landscape-1.webp](sheets/default-landscape-1.webp), [sheets/default-landscape-2.webp](sheets/default-landscape-2.webp)
- bryce/landscape: 21 changed, 0 new of 95: [sheets/bryce-landscape-1.webp](sheets/bryce-landscape-1.webp), [sheets/bryce-landscape-2.webp](sheets/bryce-landscape-2.webp)
- default/desktop: 19 changed, 0 new of 95: [sheets/default-desktop-1.webp](sheets/default-desktop-1.webp), [sheets/default-desktop-2.webp](sheets/default-desktop-2.webp)
- bryce/desktop: 22 changed, 0 new of 95: [sheets/bryce-desktop-1.webp](sheets/bryce-desktop-1.webp), [sheets/bryce-desktop-2.webp](sheets/bryce-desktop-2.webp)
- light/desktop: 2 changed, 0 new of 34: [sheets/light-desktop-1.webp](sheets/light-desktop-1.webp)
- default/ipadportrait: 22 changed, 0 new of 95: [sheets/default-ipadportrait-1.webp](sheets/default-ipadportrait-1.webp), [sheets/default-ipadportrait-2.webp](sheets/default-ipadportrait-2.webp)
- bryce/ipadportrait: 20 changed, 0 new of 95: [sheets/bryce-ipadportrait-1.webp](sheets/bryce-ipadportrait-1.webp), [sheets/bryce-ipadportrait-2.webp](sheets/bryce-ipadportrait-2.webp)
- default/ipadlandscape: 19 changed, 0 new of 95: [sheets/default-ipadlandscape-1.webp](sheets/default-ipadlandscape-1.webp), [sheets/default-ipadlandscape-2.webp](sheets/default-ipadlandscape-2.webp)
- bryce/ipadlandscape: 17 changed, 0 new of 95: [sheets/bryce-ipadlandscape-1.webp](sheets/bryce-ipadlandscape-1.webp), [sheets/bryce-ipadlandscape-2.webp](sheets/bryce-ipadlandscape-2.webp)
