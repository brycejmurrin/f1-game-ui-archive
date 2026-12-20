# Review digest · 2026-12-19-7b7f17641f

34 of 95 screens changed vs 2026-12-19-96c29173d3 (+16 unstable, likely 3D noise); biggest: garagelivery 53.23% (default/desktop); 1 screens gone; new cells default/ipadportrait, bryce/ipadportrait, default/ipadlandscape, bryce/ipadlandscape.

- Compare site: https://brycejmurrin.github.io/f1-game-ui-archive/snapshots/2026-12-19-7b7f17641f/compare/
- Commit: `7b7f17641f` Merge pull request #14031 from brycejmurrin/train/20261220T0324-14015-on14027
- Baseline: 2026-12-19-96c29173d3
- Images: 920 across 10 cells; screens new 0, changed 34, unstable-changed 16, same 45, gone 1
- Unstable screens (3D canvas noise; ignore pixel change unless the UI itself differs): cameratuner, flybyeditor, garage, garagewheels, hud, hudbuttons, hudlive, hudmanual, hudtouch, lightingtuner, lightingtunerfly, pause, photocontrols, results, resultsseason, steerphone
- Lint: 0 findings from `lint/lint.json`

## Biggest changes

| screen | cell | % changed |
|---|---|---|
| garagelivery | default/desktop | 53.23 |
| careergarage | bryce/desktop | 52.87 |
| selectcar | bryce/landscape | 43.34 |
| selectcar | bryce/desktop | 38.77 |
| careergarage | default/desktop | 36.79 |
| careergarage | bryce/portrait | 35.13 |
| selectcar | bryce/portrait | 32.47 |
| garagelivery | default/landscape | 32.23 |
| selectcar | default/desktop | 31.23 |
| careergarage | bryce/landscape | 28.41 |

## Near-duplicate screens (config/screen-aliases.json)

- datahub is an alias of dataschedule: The Data hub opens on its SCHEDULE tab (catalog view #dh-tab-schedule), and dataschedule opens the same hub and clicks that already-selected tab, so both show the same schedule panel: the images are byte-identical in all six cells on 2026-12-19-966c1a554b. datahub stays the flow-map parent of the other data* tabs. Measured: default/portrait same image, bryce/portrait same image, default/landscape same image, bryce/landscape same image, default/desktop same image, bryce/desktop same image, default/ipadportrait same image, bryce/ipadportrait same image, default/ipadlandscape same image, bryce/ipadlandscape same image.
- hudpause is a variant of pause: The same pause sheet over the survey HUD with no race: only the session card differs (NO RACE / 'Your session is held here' instead of MONZA RACE . LAP 1/3). 0.3% of pixels differ in landscape, 5-15% in portrait and desktop where the card is taller. Measured: default/portrait 11.12%, bryce/portrait 15.4%, default/landscape 4.69%, bryce/landscape 0.89%, default/desktop 4.21%, bryce/desktop 4.94%, default/ipadportrait 8.44%, bryce/ipadportrait 7.42%, default/ipadlandscape 8.68%, bryce/ipadlandscape 6.09%.
- photocontrols is an alias of lightingtunerfly: Same catalog route as lightingtunerfly (#pc-toggle on the Lighting tuner), so it shows the same Lighting panel in free camera: 0.03-0.05% of pixels differ on phones. On desktop only the 3D backdrop differs (garage vs black). The real Pause > PHOTO door is the archive recipe pausephoto (#95). Measured: default/portrait 0.67%, bryce/portrait 0.87%, default/landscape 1.22%, bryce/landscape 0.07%, default/desktop same image, bryce/desktop 0.99%, default/ipadportrait 0.65%, bryce/ipadportrait 0.64%, default/ipadlandscape 1.48%, bryce/ipadlandscape 0.91%.
- resultsseason is a variant of results: Results after a season round: title ROUND 1 - MONZA, a 'Round objective missed' line and RETURN TO CAREER instead of RACE AGAIN. 0.6% of pixels differ on desktop, 3-11% on phones. Measured: default/portrait 7.68%, bryce/portrait 9.61%, default/landscape 0.98%, bryce/landscape 0.98%, default/desktop 0.71%, bryce/desktop 0.65%, default/ipadportrait 0.69%, bryce/ipadportrait 0.38%, default/ipadlandscape 0.88%, bryce/ipadlandscape 0.89%.
- Not shot by design in some cells: hudmock-all-on-chase, hudmock-all-on-cockpit, hudmock-all-on-helmet, hudmock-all-on-hood, hudmock-all-on-tv, hudmock-shipped-chase, hudmock-shipped-cockpit, hudmock-shipped-helmet, hudmock-shipped-hood, hudmock-shipped-tv: f1-game's HUD mock (tools/shot/hud-mock.mjs) has no portrait layout: the race HUD is landscape-only on phones, so hudmock-* is shot in landscape, desktop and the iPad forms only
- Not shot by design in some cells: phonepad: the door only exists on touch devices (phones and iPads), so there is no desktop screen
- Not shot by design in some cells: steerphone: the door is hidden on touch devices (mouse/trackpad only), so there is no phone or iPad screen

All screens: [all.html](all.html) (40 sheets)

## Contact sheets

- default/portrait: 31 changed, 0 new of 84: [sheets/default-portrait-1.webp](sheets/default-portrait-1.webp), [sheets/default-portrait-2.webp](sheets/default-portrait-2.webp), [sheets/default-portrait-3.webp](sheets/default-portrait-3.webp)
- bryce/portrait: 28 changed, 0 new of 84: [sheets/bryce-portrait-1.webp](sheets/bryce-portrait-1.webp), [sheets/bryce-portrait-2.webp](sheets/bryce-portrait-2.webp), [sheets/bryce-portrait-3.webp](sheets/bryce-portrait-3.webp)
- default/landscape: 33 changed, 0 new of 94: [sheets/default-landscape-1.webp](sheets/default-landscape-1.webp), [sheets/default-landscape-2.webp](sheets/default-landscape-2.webp), [sheets/default-landscape-3.webp](sheets/default-landscape-3.webp)
- bryce/landscape: 33 changed, 0 new of 94: [sheets/bryce-landscape-1.webp](sheets/bryce-landscape-1.webp), [sheets/bryce-landscape-2.webp](sheets/bryce-landscape-2.webp), [sheets/bryce-landscape-3.webp](sheets/bryce-landscape-3.webp)
- default/desktop: 35 changed, 0 new of 94: [sheets/default-desktop-1.webp](sheets/default-desktop-1.webp), [sheets/default-desktop-2.webp](sheets/default-desktop-2.webp), [sheets/default-desktop-3.webp](sheets/default-desktop-3.webp)
- bryce/desktop: 33 changed, 0 new of 94: [sheets/bryce-desktop-1.webp](sheets/bryce-desktop-1.webp), [sheets/bryce-desktop-2.webp](sheets/bryce-desktop-2.webp), [sheets/bryce-desktop-3.webp](sheets/bryce-desktop-3.webp)
- default/ipadportrait (new cell): 0 changed, 94 new of 94: [sheets/default-ipadportrait-1.webp](sheets/default-ipadportrait-1.webp), [sheets/default-ipadportrait-2.webp](sheets/default-ipadportrait-2.webp), [sheets/default-ipadportrait-3.webp](sheets/default-ipadportrait-3.webp); not on sheets: datatelemetry, pausequit, careergo, settingsgraphics, duelpicker, loading, dataschedule, dataresults, watch, phonepad, pausehowto, pauserestart, pausemessages, selectseason, spotify, careeroffers, garageteam, datastandings, weekly, howtoplay …
- bryce/ipadportrait (new cell): 0 changed, 94 new of 94: [sheets/bryce-ipadportrait-1.webp](sheets/bryce-ipadportrait-1.webp), [sheets/bryce-ipadportrait-2.webp](sheets/bryce-ipadportrait-2.webp), [sheets/bryce-ipadportrait-3.webp](sheets/bryce-ipadportrait-3.webp); not on sheets: datatelemetry, pausequit, careergo, settingsgraphics, duelpicker, loading, dataschedule, dataresults, watch, phonepad, pausehowto, pauserestart, pausemessages, selectseason, spotify, careeroffers, garageteam, datastandings, weekly, howtoplay …
- default/ipadlandscape (new cell): 0 changed, 94 new of 94: [sheets/default-ipadlandscape-1.webp](sheets/default-ipadlandscape-1.webp), [sheets/default-ipadlandscape-2.webp](sheets/default-ipadlandscape-2.webp), [sheets/default-ipadlandscape-3.webp](sheets/default-ipadlandscape-3.webp); not on sheets: datatelemetry, pausequit, careergo, settingsgraphics, duelpicker, loading, dataschedule, dataresults, watch, phonepad, pausehowto, pauserestart, pausemessages, selectseason, spotify, careeroffers, garageteam, datastandings, weekly, howtoplay …
- bryce/ipadlandscape (new cell): 0 changed, 94 new of 94: [sheets/bryce-ipadlandscape-1.webp](sheets/bryce-ipadlandscape-1.webp), [sheets/bryce-ipadlandscape-2.webp](sheets/bryce-ipadlandscape-2.webp), [sheets/bryce-ipadlandscape-3.webp](sheets/bryce-ipadlandscape-3.webp); not on sheets: datatelemetry, pausequit, careergo, settingsgraphics, duelpicker, loading, dataschedule, dataresults, watch, phonepad, pausehowto, pauserestart, pausemessages, selectseason, spotify, careeroffers, garageteam, datastandings, weekly, howtoplay …

## Gone since previous (1)

evening
