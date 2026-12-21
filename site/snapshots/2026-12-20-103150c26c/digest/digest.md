# Review digest · 2026-12-20-103150c26c

28 of 96 screens changed vs 2026-12-20-f1e21dc781 (+14 unstable, likely 3D noise); biggest: careergarage 38.5% (bryce/ipadlandscape).

- Compare site: https://brycejmurrin.github.io/f1-game-ui-archive/snapshots/2026-12-20-103150c26c/compare/
- Commit: `103150c26c` Merge pull request #14223 from brycejmurrin/train/20261221T0324-14211-14212-14217
- Baseline: 2026-12-20-f1e21dc781
- Images: 998 across 12 cells; screens new 0, changed 28, unstable-changed 14, same 54, gone 0
- Unstable screens (3D canvas noise; ignore pixel change unless the UI itself differs): cameratuner, flybyeditor, garagewheels, hudbuttons, hudlive, hudmanual, hudtouch, lightingtuner, lightingtunerfly, pause, photocontrols, results, resultsseason, steerphone
- Lint: 0 findings from `lint/lint.json`

## Biggest changes

| screen | cell | % changed |
|---|---|---|
| careergarage | bryce/ipadlandscape | 38.5 |
| pausequit | default/ipadportrait | 36.58 |
| selectcar | bryce/ipadlandscape | 33.08 |
| pauserestart | default/desktop | 28.45 |
| garageteam | bryce/ipadlandscape | 27.19 |
| pausemessages | default/ipadlandscape | 26.1 |
| pauseinputs | default/desktop | 26.09 |
| pausecheckpoints | default/desktop | 25.74 |
| pausequit | default/ipadlandscape | 25.54 |
| pausequit | bryce/desktop | 23.16 |

## Near-duplicate screens (config/screen-aliases.json)

- datahub is an alias of dataschedule: The Data hub opens on its SCHEDULE tab (catalog view #dh-tab-schedule), and dataschedule opens the same hub and clicks that already-selected tab, so both show the same schedule panel: the images are byte-identical in all six cells on 2026-12-19-966c1a554b. datahub stays the flow-map parent of the other data* tabs. Measured: default/portrait same image, bryce/portrait same image, light/portrait same image, default/landscape same image, bryce/landscape same image, default/desktop same image, bryce/desktop same image, light/desktop same image, default/ipadportrait same image, bryce/ipadportrait same image, default/ipadlandscape same image, bryce/ipadlandscape same image.
- hudpause is a variant of pause: The same pause sheet over the survey HUD with no race: only the session card differs (NO RACE / 'Your session is held here' instead of MONZA RACE . LAP 1/3). 0.3% of pixels differ in landscape, 5-15% in portrait and desktop where the card is taller. Measured: default/portrait 11.27%, bryce/portrait 15.47%, default/landscape 0.28%, bryce/landscape 0.28%, default/desktop 8.44%, bryce/desktop 24.87%, default/ipadportrait 5.17%, bryce/ipadportrait 5.98%, default/ipadlandscape 5.13%, bryce/ipadlandscape 6.72%.
- photocontrols is an alias of lightingtunerfly: Same catalog route as lightingtunerfly (#pc-toggle on the Lighting tuner), so it shows the same Lighting panel in free camera: 0.03-0.05% of pixels differ on phones. On desktop only the 3D backdrop differs (garage vs black). The real Pause > PHOTO door is the archive recipe pausephoto (#95). Measured: default/portrait 3.19%, bryce/portrait 0.59%, default/landscape 3.81%, bryce/landscape 1.33%, default/desktop 0.34%, bryce/desktop 0.35%, default/ipadportrait 0.61%, bryce/ipadportrait 0.53%, default/ipadlandscape 1.61%, bryce/ipadlandscape 1.18%.
- resultsseason is a variant of results: Results after a season round: title ROUND 1 - MONZA, a 'Round objective missed' line and RETURN TO CAREER instead of RACE AGAIN. 0.6% of pixels differ on desktop, 3-11% on phones. Measured: default/portrait 7.08%, bryce/portrait 9.3%, default/landscape 4.57%, bryce/landscape 7.14%, default/desktop 3.84%, bryce/desktop 5.44%, default/ipadportrait 6.19%, bryce/ipadportrait 6.1%, default/ipadlandscape 4.23%, bryce/ipadlandscape 6.45%.
- Not shot by design in some cells: bench, cameratuner, careergarage, careergo, careerguide, careerhistory, customize, dataexport, datalive, datatelemetry, duelpicker, evening, flybyeditor, garage, garagelivery, garageteam, garagewheels, hud, hudbuttons, hudlive, hudmanual, hudpause, hudtouch, lightingtuner, lightingtunerfly, loading, pausecheckpoints, pausehowto, pauseinputs, pausemessages, pausephoto, pausequit, pauserestart, phonepad, photocontrols, photostudio, photostudiocircuit, practice, resultsseason, selectcar, selectclassics, selectseason, settingscredits, spotify, steerphone, teampicker, titlecontinue, trackdesigner, trackdetail, vsfriend, watch, weekly: the light profile is a subset by design: only the screens config/capture.json profiles.light.screens lists, in portrait and desktop
- Not shot by design in some cells: hudmock-all-on-chase, hudmock-all-on-cockpit, hudmock-all-on-helmet, hudmock-all-on-hood, hudmock-all-on-tv, hudmock-shipped-chase, hudmock-shipped-cockpit, hudmock-shipped-helmet, hudmock-shipped-hood, hudmock-shipped-tv: f1-game's HUD mock (tools/shot/hud-mock.mjs) has no portrait layout: the race HUD is landscape-only on phones, so hudmock-* is shot in landscape, desktop and the iPad forms only
- Not shot by design in some cells: phonepad: the door only exists on touch devices (phones and iPads), so there is no desktop screen
- Not shot by design in some cells: steerphone: the door is hidden on touch devices (mouse/trackpad only), so there is no phone or iPad screen

All screens: [all.html](all.html) (44 sheets)

## Contact sheets

- default/portrait: 21 changed, 0 new of 85: [sheets/default-portrait-1.webp](sheets/default-portrait-1.webp), [sheets/default-portrait-2.webp](sheets/default-portrait-2.webp)
- bryce/portrait: 18 changed, 0 new of 85: [sheets/bryce-portrait-1.webp](sheets/bryce-portrait-1.webp), [sheets/bryce-portrait-2.webp](sheets/bryce-portrait-2.webp)
- light/portrait: 3 changed, 0 new of 34: [sheets/light-portrait-1.webp](sheets/light-portrait-1.webp)
- default/landscape: 16 changed, 0 new of 95: [sheets/default-landscape-1.webp](sheets/default-landscape-1.webp), [sheets/default-landscape-2.webp](sheets/default-landscape-2.webp)
- bryce/landscape: 22 changed, 0 new of 95: [sheets/bryce-landscape-1.webp](sheets/bryce-landscape-1.webp), [sheets/bryce-landscape-2.webp](sheets/bryce-landscape-2.webp)
- default/desktop: 18 changed, 0 new of 95: [sheets/default-desktop-1.webp](sheets/default-desktop-1.webp), [sheets/default-desktop-2.webp](sheets/default-desktop-2.webp)
- bryce/desktop: 28 changed, 0 new of 95: [sheets/bryce-desktop-1.webp](sheets/bryce-desktop-1.webp), [sheets/bryce-desktop-2.webp](sheets/bryce-desktop-2.webp), [sheets/bryce-desktop-3.webp](sheets/bryce-desktop-3.webp)
- light/desktop: no changes (34 images)
- default/ipadportrait: 22 changed, 0 new of 95: [sheets/default-ipadportrait-1.webp](sheets/default-ipadportrait-1.webp), [sheets/default-ipadportrait-2.webp](sheets/default-ipadportrait-2.webp)
- bryce/ipadportrait: 18 changed, 0 new of 95: [sheets/bryce-ipadportrait-1.webp](sheets/bryce-ipadportrait-1.webp), [sheets/bryce-ipadportrait-2.webp](sheets/bryce-ipadportrait-2.webp)
- default/ipadlandscape: 21 changed, 0 new of 95: [sheets/default-ipadlandscape-1.webp](sheets/default-ipadlandscape-1.webp), [sheets/default-ipadlandscape-2.webp](sheets/default-ipadlandscape-2.webp)
- bryce/ipadlandscape: 30 changed, 0 new of 95: [sheets/bryce-ipadlandscape-1.webp](sheets/bryce-ipadlandscape-1.webp), [sheets/bryce-ipadlandscape-2.webp](sheets/bryce-ipadlandscape-2.webp), [sheets/bryce-ipadlandscape-3.webp](sheets/bryce-ipadlandscape-3.webp)
