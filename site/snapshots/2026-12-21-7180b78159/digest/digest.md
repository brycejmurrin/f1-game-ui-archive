# Review digest · 2026-12-21-7180b78159

19 of 96 screens changed vs 2026-12-21-3c316b2ec2 (+15 unstable, likely 3D noise); biggest: garagelivery 43.77% (default/desktop).

- Compare site: https://brycejmurrin.github.io/f1-game-ui-archive/snapshots/2026-12-21-7180b78159/compare/
- Commit: `7180b78159` Merge pull request #14363 from brycejmurrin/train/20261222T0053-14288-14307-14327-14328-14329-14332-14333-14336-on14359
- Baseline: 2026-12-21-3c316b2ec2
- Images: 998 across 12 cells; screens new 0, changed 19, unstable-changed 15, same 62, gone 0
- Unstable screens (3D canvas noise; ignore pixel change unless the UI itself differs): cameratuner, garage, garagewheels, hudbuttons, hudlive, hudmanual, hudtouch, lightingtuner, lightingtunerfly, pause, photocontrols, results, resultsseason, steerphone, trackdesigner
- Lint: 0 findings from `lint/lint.json`

## Biggest changes

| screen | cell | % changed |
|---|---|---|
| garagelivery | default/desktop | 43.77 |
| careergarage | bryce/desktop | 43.47 |
| careergarage | bryce/ipadlandscape | 38.15 |
| garageteam | default/ipadlandscape | 33.32 |
| pausequit | default/desktop | 31.52 |
| pauserestart | default/desktop | 31.47 |
| pausequit | default/ipadportrait | 28.71 |
| pauserestart | default/ipadportrait | 26.61 |
| pausemessages | default/ipadportrait | 26.02 |
| garagelivery | bryce/portrait | 24.26 |

## Near-duplicate screens (config/screen-aliases.json)

- datahub is an alias of dataschedule: The Data hub opens on its SCHEDULE tab (catalog view #dh-tab-schedule), and dataschedule opens the same hub and clicks that already-selected tab, so both show the same schedule panel: the images are byte-identical in all six cells on 2026-12-19-966c1a554b. datahub stays the flow-map parent of the other data* tabs. Measured: default/portrait same image, bryce/portrait same image, light/portrait 0.0%, default/landscape same image, bryce/landscape 0.0%, default/desktop same image, bryce/desktop same image, light/desktop same image, default/ipadportrait same image, bryce/ipadportrait same image, default/ipadlandscape 0.0%, bryce/ipadlandscape 0.0%.
- hudpause is a variant of pause: The same pause sheet over the survey HUD with no race: only the session card differs (NO RACE / 'Your session is held here' instead of MONZA RACE . LAP 1/3). 0.3% of pixels differ in landscape, 5-15% in portrait and desktop where the card is taller. Measured: default/portrait 11.33%, bryce/portrait 15.47%, default/landscape 0.31%, bryce/landscape 0.29%, default/desktop 0.24%, bryce/desktop 0.65%, default/ipadportrait 5.15%, bryce/ipadportrait 5.98%, default/ipadlandscape 10.98%, bryce/ipadlandscape 12.37%.
- photocontrols is an alias of lightingtunerfly: Same catalog route as lightingtunerfly (#pc-toggle on the Lighting tuner), so it shows the same Lighting panel in free camera: 0.03-0.05% of pixels differ on phones. On desktop only the 3D backdrop differs (garage vs black). The real Pause > PHOTO door is the archive recipe pausephoto (#95). Measured: default/portrait 3.35%, bryce/portrait 0.13%, default/landscape 0.17%, bryce/landscape 1.3%, default/desktop 2.46%, bryce/desktop 1.37%, default/ipadportrait 0.11%, bryce/ipadportrait 0.0%, default/ipadlandscape 1.7%, bryce/ipadlandscape 1.19%.
- resultsseason is a variant of results: Results after a season round: title ROUND 1 - MONZA, a 'Round objective missed' line and RETURN TO CAREER instead of RACE AGAIN. 0.6% of pixels differ on desktop, 3-11% on phones. Measured: default/portrait 7.08%, bryce/portrait 9.32%, default/landscape 4.58%, bryce/landscape 7.15%, default/desktop 3.75%, bryce/desktop 5.36%, default/ipadportrait 6.15%, bryce/ipadportrait 5.79%, default/ipadlandscape 4.26%, bryce/ipadlandscape 6.04%.
- Not shot by design in some cells: bench, cameratuner, careergarage, careergo, careerguide, careerhistory, customize, dataexport, datalive, datatelemetry, duelpicker, evening, flybyeditor, garage, garagelivery, garageteam, garagewheels, hud, hudbuttons, hudlive, hudmanual, hudpause, hudtouch, lightingtuner, lightingtunerfly, loading, pausecheckpoints, pausehowto, pauseinputs, pausemessages, pausephoto, pausequit, pauserestart, phonepad, photocontrols, photostudio, photostudiocircuit, practice, resultsseason, selectcar, selectclassics, selectseason, settingscredits, spotify, steerphone, teampicker, titlecontinue, trackdesigner, trackdetail, vsfriend, watch, weekly: the light profile is a subset by design: only the screens config/capture.json profiles.light.screens lists, in portrait and desktop
- Not shot by design in some cells: hudmock-all-on-chase, hudmock-all-on-cockpit, hudmock-all-on-helmet, hudmock-all-on-hood, hudmock-all-on-tv, hudmock-shipped-chase, hudmock-shipped-cockpit, hudmock-shipped-helmet, hudmock-shipped-hood, hudmock-shipped-tv: f1-game's HUD mock (tools/shot/hud-mock.mjs) has no portrait layout: the race HUD is landscape-only on phones, so hudmock-* is shot in landscape, desktop and the iPad forms only
- Not shot by design in some cells: phonepad: the door only exists on touch devices (phones and iPads), so there is no desktop screen
- Not shot by design in some cells: steerphone: the door is hidden on touch devices (mouse/trackpad only), so there is no phone or iPad screen

All screens: [all.html](all.html) (44 sheets)

## Contact sheets

- default/portrait: 17 changed, 0 new of 85: [sheets/default-portrait-1.webp](sheets/default-portrait-1.webp), [sheets/default-portrait-2.webp](sheets/default-portrait-2.webp)
- bryce/portrait: 17 changed, 0 new of 85: [sheets/bryce-portrait-1.webp](sheets/bryce-portrait-1.webp), [sheets/bryce-portrait-2.webp](sheets/bryce-portrait-2.webp)
- light/portrait: 2 changed, 0 new of 34: [sheets/light-portrait-1.webp](sheets/light-portrait-1.webp)
- default/landscape: 18 changed, 0 new of 95: [sheets/default-landscape-1.webp](sheets/default-landscape-1.webp), [sheets/default-landscape-2.webp](sheets/default-landscape-2.webp)
- bryce/landscape: 18 changed, 0 new of 95: [sheets/bryce-landscape-1.webp](sheets/bryce-landscape-1.webp), [sheets/bryce-landscape-2.webp](sheets/bryce-landscape-2.webp)
- default/desktop: 21 changed, 0 new of 95: [sheets/default-desktop-1.webp](sheets/default-desktop-1.webp), [sheets/default-desktop-2.webp](sheets/default-desktop-2.webp)
- bryce/desktop: 23 changed, 0 new of 95: [sheets/bryce-desktop-1.webp](sheets/bryce-desktop-1.webp), [sheets/bryce-desktop-2.webp](sheets/bryce-desktop-2.webp)
- light/desktop: 2 changed, 0 new of 34: [sheets/light-desktop-1.webp](sheets/light-desktop-1.webp)
- default/ipadportrait: 21 changed, 0 new of 95: [sheets/default-ipadportrait-1.webp](sheets/default-ipadportrait-1.webp), [sheets/default-ipadportrait-2.webp](sheets/default-ipadportrait-2.webp)
- bryce/ipadportrait: 20 changed, 0 new of 95: [sheets/bryce-ipadportrait-1.webp](sheets/bryce-ipadportrait-1.webp), [sheets/bryce-ipadportrait-2.webp](sheets/bryce-ipadportrait-2.webp)
- default/ipadlandscape: 21 changed, 0 new of 95: [sheets/default-ipadlandscape-1.webp](sheets/default-ipadlandscape-1.webp), [sheets/default-ipadlandscape-2.webp](sheets/default-ipadlandscape-2.webp)
- bryce/ipadlandscape: 17 changed, 0 new of 95: [sheets/bryce-ipadlandscape-1.webp](sheets/bryce-ipadlandscape-1.webp), [sheets/bryce-ipadlandscape-2.webp](sheets/bryce-ipadlandscape-2.webp)
