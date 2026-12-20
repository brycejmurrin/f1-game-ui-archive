# Review digest · 2026-12-20-a4210f6fc0

8 of 96 screens changed vs 2026-12-20-3fbf92d880 (+6 unstable, likely 3D noise); biggest: pausequit 31.48% (default/desktop).

- Compare site: https://brycejmurrin.github.io/f1-game-ui-archive/snapshots/2026-12-20-a4210f6fc0/compare/
- Commit: `a4210f6fc0` Merge pull request #14144 from brycejmurrin/train/20261220T2015-14042
- Baseline: 2026-12-20-3fbf92d880
- Images: 998 across 12 cells; screens new 0, changed 8, unstable-changed 6, same 82, gone 0
- Unstable screens (3D canvas noise; ignore pixel change unless the UI itself differs): hudbuttons, hudlive, hudmanual, hudtouch, pause, steerphone
- Lint: 0 findings from `lint/lint.json`

## Biggest changes

| screen | cell | % changed |
|---|---|---|
| pausequit | default/desktop | 31.48 |
| pauseinputs | default/ipadportrait | 26.8 |
| pauseinputs | default/desktop | 26.0 |
| pausemessages | default/ipadlandscape | 25.88 |
| pausecheckpoints | default/ipadlandscape | 23.66 |
| pauseinputs | default/ipadlandscape | 22.38 |
| pausemessages | default/portrait | 16.95 |
| pausemessages | default/ipadportrait | 12.48 |
| hudpause | bryce/landscape | 11.0 |
| hudpause | bryce/portrait | 10.93 |

## Near-duplicate screens (config/screen-aliases.json)

- datahub is an alias of dataschedule: The Data hub opens on its SCHEDULE tab (catalog view #dh-tab-schedule), and dataschedule opens the same hub and clicks that already-selected tab, so both show the same schedule panel: the images are byte-identical in all six cells on 2026-12-19-966c1a554b. datahub stays the flow-map parent of the other data* tabs. Measured: default/portrait same image, bryce/portrait same image, light/portrait same image, default/landscape same image, bryce/landscape same image, default/desktop same image, bryce/desktop same image, light/desktop same image, default/ipadportrait 0.0%, bryce/ipadportrait same image, default/ipadlandscape same image, bryce/ipadlandscape same image.
- hudpause is a variant of pause: The same pause sheet over the survey HUD with no race: only the session card differs (NO RACE / 'Your session is held here' instead of MONZA RACE . LAP 1/3). 0.3% of pixels differ in landscape, 5-15% in portrait and desktop where the card is taller. Measured: default/portrait 9.43%, bryce/portrait 15.21%, default/landscape 0.28%, bryce/landscape 0.28%, default/desktop 4.36%, bryce/desktop 5.33%, default/ipadportrait 5.12%, bryce/ipadportrait 5.03%, default/ipadlandscape 5.16%, bryce/ipadlandscape 6.41%.
- photocontrols is an alias of lightingtunerfly: Same catalog route as lightingtunerfly (#pc-toggle on the Lighting tuner), so it shows the same Lighting panel in free camera: 0.03-0.05% of pixels differ on phones. On desktop only the 3D backdrop differs (garage vs black). The real Pause > PHOTO door is the archive recipe pausephoto (#95). Measured: default/portrait 0.16%, bryce/portrait 0.9%, default/landscape 1.15%, bryce/landscape 0.07%, default/desktop 1.0%, bryce/desktop 1.54%, default/ipadportrait 2.15%, bryce/ipadportrait 2.72%, default/ipadlandscape 1.72%, bryce/ipadlandscape 1.31%.
- resultsseason is a variant of results: Results after a season round: title ROUND 1 - MONZA, a 'Round objective missed' line and RETURN TO CAREER instead of RACE AGAIN. 0.6% of pixels differ on desktop, 3-11% on phones. Measured: default/portrait 7.14%, bryce/portrait 9.34%, default/landscape 4.58%, bryce/landscape 7.17%, default/desktop 3.82%, bryce/desktop 5.43%, default/ipadportrait 6.17%, bryce/ipadportrait 6.29%, default/ipadlandscape 4.14%, bryce/ipadlandscape 6.44%.
- Not shot by design in some cells: bench, cameratuner, careergarage, careergo, careerguide, careerhistory, customize, dataexport, datalive, datatelemetry, duelpicker, evening, flybyeditor, garage, garagelivery, garageteam, garagewheels, hud, hudbuttons, hudlive, hudmanual, hudpause, hudtouch, lightingtuner, lightingtunerfly, loading, pausecheckpoints, pausehowto, pauseinputs, pausemessages, pausephoto, pausequit, pauserestart, phonepad, photocontrols, photostudio, photostudiocircuit, practice, resultsseason, selectcar, selectclassics, selectseason, settingscredits, spotify, steerphone, teampicker, titlecontinue, trackdesigner, trackdetail, vsfriend, watch, weekly: the light profile is a subset by design: only the screens config/capture.json profiles.light.screens lists, in portrait and desktop
- Not shot by design in some cells: hudmock-all-on-chase, hudmock-all-on-cockpit, hudmock-all-on-helmet, hudmock-all-on-hood, hudmock-all-on-tv, hudmock-shipped-chase, hudmock-shipped-cockpit, hudmock-shipped-helmet, hudmock-shipped-hood, hudmock-shipped-tv: f1-game's HUD mock (tools/shot/hud-mock.mjs) has no portrait layout: the race HUD is landscape-only on phones, so hudmock-* is shot in landscape, desktop and the iPad forms only
- Not shot by design in some cells: phonepad: the door only exists on touch devices (phones and iPads), so there is no desktop screen
- Not shot by design in some cells: steerphone: the door is hidden on touch devices (mouse/trackpad only), so there is no phone or iPad screen

All screens: [all.html](all.html) (44 sheets)

## Contact sheets

- default/portrait: 8 changed, 0 new of 85: [sheets/default-portrait-1.webp](sheets/default-portrait-1.webp)
- bryce/portrait: 7 changed, 0 new of 85: [sheets/bryce-portrait-1.webp](sheets/bryce-portrait-1.webp)
- light/portrait: 1 changed, 0 new of 34: [sheets/light-portrait-1.webp](sheets/light-portrait-1.webp)
- default/landscape: 8 changed, 0 new of 95: [sheets/default-landscape-1.webp](sheets/default-landscape-1.webp)
- bryce/landscape: 8 changed, 0 new of 95: [sheets/bryce-landscape-1.webp](sheets/bryce-landscape-1.webp)
- default/desktop: 7 changed, 0 new of 95: [sheets/default-desktop-1.webp](sheets/default-desktop-1.webp)
- bryce/desktop: 7 changed, 0 new of 95: [sheets/bryce-desktop-1.webp](sheets/bryce-desktop-1.webp)
- light/desktop: no changes (34 images)
- default/ipadportrait: 8 changed, 0 new of 95: [sheets/default-ipadportrait-1.webp](sheets/default-ipadportrait-1.webp)
- bryce/ipadportrait: 8 changed, 0 new of 95: [sheets/bryce-ipadportrait-1.webp](sheets/bryce-ipadportrait-1.webp)
- default/ipadlandscape: 11 changed, 0 new of 95: [sheets/default-ipadlandscape-1.webp](sheets/default-ipadlandscape-1.webp)
- bryce/ipadlandscape: 10 changed, 0 new of 95: [sheets/bryce-ipadlandscape-1.webp](sheets/bryce-ipadlandscape-1.webp)
