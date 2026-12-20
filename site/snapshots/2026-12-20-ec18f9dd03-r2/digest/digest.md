# Review digest · 2026-12-20-ec18f9dd03-r2

18 of 96 screens changed vs 2026-12-20-ec18f9dd03 (+17 unstable, likely 3D noise); biggest: selectcar 38.84% (bryce/desktop); new cells light/portrait, light/desktop.

- Compare site: https://brycejmurrin.github.io/f1-game-ui-archive/snapshots/2026-12-20-ec18f9dd03-r2/compare/
- Commit: `ec18f9dd03` Merge pull request #14100 from brycejmurrin/train/20261220T0956-14090-14006-14094-on14099
- Baseline: 2026-12-20-ec18f9dd03
- Images: 998 across 12 cells; screens new 0, changed 18, unstable-changed 17, same 61, gone 0
- Unstable screens (3D canvas noise; ignore pixel change unless the UI itself differs): cameratuner, flybyeditor, garage, garagewheels, hudbuttons, hudlive, hudmanual, hudtouch, lightingtuner, lightingtunerfly, pause, photocontrols, photostudio, results, resultsseason, steerphone, trackdesigner
- Lint: 0 findings from `lint/lint.json`

## Biggest changes

| screen | cell | % changed |
|---|---|---|
| selectcar | bryce/desktop | 38.84 |
| careergarage | bryce/ipadlandscape | 37.48 |
| pauserestart | default/ipadportrait | 34.7 |
| garageteam | bryce/desktop | 32.77 |
| careergarage | bryce/portrait | 30.84 |
| selectcar | default/desktop | 29.52 |
| pausequit | default/desktop | 28.25 |
| careergarage | default/ipadlandscape | 27.34 |
| careergarage | bryce/landscape | 26.38 |
| pauseinputs | default/ipadportrait | 24.0 |

## Near-duplicate screens (config/screen-aliases.json)

- datahub is an alias of dataschedule: The Data hub opens on its SCHEDULE tab (catalog view #dh-tab-schedule), and dataschedule opens the same hub and clicks that already-selected tab, so both show the same schedule panel: the images are byte-identical in all six cells on 2026-12-19-966c1a554b. datahub stays the flow-map parent of the other data* tabs. Measured: default/portrait same image, bryce/portrait same image, light/portrait 0.0%, default/landscape same image, bryce/landscape same image, default/desktop same image, bryce/desktop same image, light/desktop same image, default/ipadportrait same image, bryce/ipadportrait same image, default/ipadlandscape 0.0%, bryce/ipadlandscape 0.0%.
- hudpause is a variant of pause: The same pause sheet over the survey HUD with no race: only the session card differs (NO RACE / 'Your session is held here' instead of MONZA RACE . LAP 1/3). 0.3% of pixels differ in landscape, 5-15% in portrait and desktop where the card is taller. Measured: default/portrait 9.35%, bryce/portrait 15.2%, default/landscape 0.24%, bryce/landscape 0.23%, default/desktop 9.75%, bryce/desktop 24.69%, default/ipadportrait 8.74%, bryce/ipadportrait 6.92%, default/ipadlandscape 0.34%, bryce/ipadlandscape 0.95%.
- photocontrols is an alias of lightingtunerfly: Same catalog route as lightingtunerfly (#pc-toggle on the Lighting tuner), so it shows the same Lighting panel in free camera: 0.03-0.05% of pixels differ on phones. On desktop only the 3D backdrop differs (garage vs black). The real Pause > PHOTO door is the archive recipe pausephoto (#95). Measured: default/portrait 0.55%, bryce/portrait 0.66%, default/landscape 1.09%, bryce/landscape 1.34%, default/desktop 0.95%, bryce/desktop 2.66%, default/ipadportrait 0.62%, bryce/ipadportrait 0.78%, default/ipadlandscape 1.35%, bryce/ipadlandscape 0.1%.
- resultsseason is a variant of results: Results after a season round: title ROUND 1 - MONZA, a 'Round objective missed' line and RETURN TO CAREER instead of RACE AGAIN. 0.6% of pixels differ on desktop, 3-11% on phones. Measured: default/portrait 7.72%, bryce/portrait 9.79%, default/landscape 0.75%, bryce/landscape 0.74%, default/desktop 0.87%, bryce/desktop 0.84%, default/ipadportrait 4.59%, bryce/ipadportrait 3.6%, default/ipadlandscape 0.79%, bryce/ipadlandscape 0.8%.
- Not shot by design in some cells: bench, cameratuner, careergarage, careergo, careerguide, careerhistory, customize, dataexport, datalive, datatelemetry, duelpicker, evening, flybyeditor, garage, garagelivery, garageteam, garagewheels, hud, hudbuttons, hudlive, hudmanual, hudpause, hudtouch, lightingtuner, lightingtunerfly, loading, pausecheckpoints, pausehowto, pauseinputs, pausemessages, pausephoto, pausequit, pauserestart, phonepad, photocontrols, photostudio, photostudiocircuit, practice, resultsseason, selectcar, selectclassics, selectseason, settingscredits, spotify, steerphone, teampicker, titlecontinue, trackdesigner, trackdetail, vsfriend, watch, weekly: the light profile is a subset by design: only the screens config/capture.json profiles.light.screens lists, in portrait and desktop
- Not shot by design in some cells: hudmock-all-on-chase, hudmock-all-on-cockpit, hudmock-all-on-helmet, hudmock-all-on-hood, hudmock-all-on-tv, hudmock-shipped-chase, hudmock-shipped-cockpit, hudmock-shipped-helmet, hudmock-shipped-hood, hudmock-shipped-tv: f1-game's HUD mock (tools/shot/hud-mock.mjs) has no portrait layout: the race HUD is landscape-only on phones, so hudmock-* is shot in landscape, desktop and the iPad forms only
- Not shot by design in some cells: phonepad: the door only exists on touch devices (phones and iPads), so there is no desktop screen
- Not shot by design in some cells: steerphone: the door is hidden on touch devices (mouse/trackpad only), so there is no phone or iPad screen

All screens: [all.html](all.html) (44 sheets)

## Contact sheets

- default/portrait: 19 changed, 0 new of 85: [sheets/default-portrait-1.webp](sheets/default-portrait-1.webp), [sheets/default-portrait-2.webp](sheets/default-portrait-2.webp)
- bryce/portrait: 20 changed, 0 new of 85: [sheets/bryce-portrait-1.webp](sheets/bryce-portrait-1.webp), [sheets/bryce-portrait-2.webp](sheets/bryce-portrait-2.webp)
- light/portrait (new cell): 0 changed, 34 new of 34: [sheets/light-portrait-1.webp](sheets/light-portrait-1.webp), [sheets/light-portrait-2.webp](sheets/light-portrait-2.webp), [sheets/light-portrait-3.webp](sheets/light-portrait-3.webp)
- default/landscape: 21 changed, 0 new of 95: [sheets/default-landscape-1.webp](sheets/default-landscape-1.webp), [sheets/default-landscape-2.webp](sheets/default-landscape-2.webp)
- bryce/landscape: 19 changed, 0 new of 95: [sheets/bryce-landscape-1.webp](sheets/bryce-landscape-1.webp), [sheets/bryce-landscape-2.webp](sheets/bryce-landscape-2.webp)
- default/desktop: 19 changed, 0 new of 95: [sheets/default-desktop-1.webp](sheets/default-desktop-1.webp), [sheets/default-desktop-2.webp](sheets/default-desktop-2.webp)
- bryce/desktop: 23 changed, 0 new of 95: [sheets/bryce-desktop-1.webp](sheets/bryce-desktop-1.webp), [sheets/bryce-desktop-2.webp](sheets/bryce-desktop-2.webp)
- light/desktop (new cell): 0 changed, 34 new of 34: [sheets/light-desktop-1.webp](sheets/light-desktop-1.webp), [sheets/light-desktop-2.webp](sheets/light-desktop-2.webp), [sheets/light-desktop-3.webp](sheets/light-desktop-3.webp)
- default/ipadportrait: 20 changed, 0 new of 95: [sheets/default-ipadportrait-1.webp](sheets/default-ipadportrait-1.webp), [sheets/default-ipadportrait-2.webp](sheets/default-ipadportrait-2.webp)
- bryce/ipadportrait: 19 changed, 0 new of 95: [sheets/bryce-ipadportrait-1.webp](sheets/bryce-ipadportrait-1.webp), [sheets/bryce-ipadportrait-2.webp](sheets/bryce-ipadportrait-2.webp)
- default/ipadlandscape: 20 changed, 0 new of 95: [sheets/default-ipadlandscape-1.webp](sheets/default-ipadlandscape-1.webp), [sheets/default-ipadlandscape-2.webp](sheets/default-ipadlandscape-2.webp)
- bryce/ipadlandscape: 23 changed, 0 new of 95: [sheets/bryce-ipadlandscape-1.webp](sheets/bryce-ipadlandscape-1.webp), [sheets/bryce-ipadlandscape-2.webp](sheets/bryce-ipadlandscape-2.webp)
