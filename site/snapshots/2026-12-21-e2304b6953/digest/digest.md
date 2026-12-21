# Review digest · 2026-12-21-e2304b6953

9 of 96 screens changed vs 2026-12-21-0488d4c888 (+2 unstable, likely 3D noise); biggest: pausequit 35.56% (default/ipadportrait).

- Compare site: https://brycejmurrin.github.io/f1-game-ui-archive/snapshots/2026-12-21-e2304b6953/compare/
- Commit: `e2304b6953` Merge pull request #14275 from brycejmurrin/train/20261221T0855-14273-14266
- Baseline: 2026-12-21-0488d4c888
- Images: 998 across 12 cells; screens new 0, changed 9, unstable-changed 2, same 85, gone 0
- Unstable screens (3D canvas noise; ignore pixel change unless the UI itself differs): pause, steerphone
- Lint: 0 findings from `lint/lint.json`

## Biggest changes

| screen | cell | % changed |
|---|---|---|
| pausequit | default/ipadportrait | 35.56 |
| pauserestart | default/ipadportrait | 33.54 |
| pausemessages | default/ipadlandscape | 32.56 |
| pauserestart | default/desktop | 31.33 |
| pauserestart | default/ipadlandscape | 28.57 |
| pauseinputs | default/desktop | 26.81 |
| pausecheckpoints | default/ipadlandscape | 26.39 |
| pauseinputs | default/ipadportrait | 24.74 |
| pauseinputs | default/ipadlandscape | 22.96 |
| pausecheckpoints | default/ipadportrait | 22.07 |

## Near-duplicate screens (config/screen-aliases.json)

- datahub is an alias of dataschedule: The Data hub opens on its SCHEDULE tab (catalog view #dh-tab-schedule), and dataschedule opens the same hub and clicks that already-selected tab, so both show the same schedule panel: the images are byte-identical in all six cells on 2026-12-19-966c1a554b. datahub stays the flow-map parent of the other data* tabs. Measured: default/portrait same image, bryce/portrait same image, light/portrait same image, default/landscape same image, bryce/landscape same image, default/desktop same image, bryce/desktop same image, light/desktop same image, default/ipadportrait same image, bryce/ipadportrait same image, default/ipadlandscape same image, bryce/ipadlandscape same image.
- hudpause is a variant of pause: The same pause sheet over the survey HUD with no race: only the session card differs (NO RACE / 'Your session is held here' instead of MONZA RACE . LAP 1/3). 0.3% of pixels differ in landscape, 5-15% in portrait and desktop where the card is taller. Measured: default/portrait 9.45%, bryce/portrait 15.26%, default/landscape 0.31%, bryce/landscape 0.29%, default/desktop 4.23%, bryce/desktop 5.35%, default/ipadportrait 5.17%, bryce/ipadportrait 6.0%, default/ipadlandscape 5.17%, bryce/ipadlandscape 6.5%.
- photocontrols is an alias of lightingtunerfly: Same catalog route as lightingtunerfly (#pc-toggle on the Lighting tuner), so it shows the same Lighting panel in free camera: 0.03-0.05% of pixels differ on phones. On desktop only the 3D backdrop differs (garage vs black). The real Pause > PHOTO door is the archive recipe pausephoto (#95). Measured: default/portrait 0.67%, bryce/portrait 0.66%, default/landscape 1.27%, bryce/landscape 6.96%, default/desktop 0.83%, bryce/desktop 2.68%, default/ipadportrait 0.0%, bryce/ipadportrait 0.1%, default/ipadlandscape 1.46%, bryce/ipadlandscape 1.06%.
- resultsseason is a variant of results: Results after a season round: title ROUND 1 - MONZA, a 'Round objective missed' line and RETURN TO CAREER instead of RACE AGAIN. 0.6% of pixels differ on desktop, 3-11% on phones. Measured: default/portrait 7.14%, bryce/portrait 9.07%, default/landscape 4.55%, bryce/landscape 6.88%, default/desktop 3.75%, bryce/desktop 5.36%, default/ipadportrait 6.36%, bryce/ipadportrait 5.99%, default/ipadlandscape 4.24%, bryce/ipadlandscape 6.45%.
- Not shot by design in some cells: bench, cameratuner, careergarage, careergo, careerguide, careerhistory, customize, dataexport, datalive, datatelemetry, duelpicker, evening, flybyeditor, garage, garagelivery, garageteam, garagewheels, hud, hudbuttons, hudlive, hudmanual, hudpause, hudtouch, lightingtuner, lightingtunerfly, loading, pausecheckpoints, pausehowto, pauseinputs, pausemessages, pausephoto, pausequit, pauserestart, phonepad, photocontrols, photostudio, photostudiocircuit, practice, resultsseason, selectcar, selectclassics, selectseason, settingscredits, spotify, steerphone, teampicker, titlecontinue, trackdesigner, trackdetail, vsfriend, watch, weekly: the light profile is a subset by design: only the screens config/capture.json profiles.light.screens lists, in portrait and desktop
- Not shot by design in some cells: hudmock-all-on-chase, hudmock-all-on-cockpit, hudmock-all-on-helmet, hudmock-all-on-hood, hudmock-all-on-tv, hudmock-shipped-chase, hudmock-shipped-cockpit, hudmock-shipped-helmet, hudmock-shipped-hood, hudmock-shipped-tv: f1-game's HUD mock (tools/shot/hud-mock.mjs) has no portrait layout: the race HUD is landscape-only on phones, so hudmock-* is shot in landscape, desktop and the iPad forms only
- Not shot by design in some cells: phonepad: the door only exists on touch devices (phones and iPads), so there is no desktop screen
- Not shot by design in some cells: steerphone: the door is hidden on touch devices (mouse/trackpad only), so there is no phone or iPad screen

All screens: [all.html](all.html) (44 sheets)

## Contact sheets

- default/portrait: 5 changed, 0 new of 85: [sheets/default-portrait-1.webp](sheets/default-portrait-1.webp)
- bryce/portrait: 3 changed, 0 new of 85: [sheets/bryce-portrait-1.webp](sheets/bryce-portrait-1.webp)
- light/portrait: no changes (34 images)
- default/landscape: 6 changed, 0 new of 95: [sheets/default-landscape-1.webp](sheets/default-landscape-1.webp)
- bryce/landscape: 5 changed, 0 new of 95: [sheets/bryce-landscape-1.webp](sheets/bryce-landscape-1.webp)
- default/desktop: 4 changed, 0 new of 95: [sheets/default-desktop-1.webp](sheets/default-desktop-1.webp)
- bryce/desktop: 5 changed, 0 new of 95: [sheets/bryce-desktop-1.webp](sheets/bryce-desktop-1.webp)
- light/desktop: no changes (34 images)
- default/ipadportrait: 5 changed, 0 new of 95: [sheets/default-ipadportrait-1.webp](sheets/default-ipadportrait-1.webp)
- bryce/ipadportrait: 5 changed, 0 new of 95: [sheets/bryce-ipadportrait-1.webp](sheets/bryce-ipadportrait-1.webp)
- default/ipadlandscape: 5 changed, 0 new of 95: [sheets/default-ipadlandscape-1.webp](sheets/default-ipadlandscape-1.webp)
- bryce/ipadlandscape: 5 changed, 0 new of 95: [sheets/bryce-ipadlandscape-1.webp](sheets/bryce-ipadlandscape-1.webp)
