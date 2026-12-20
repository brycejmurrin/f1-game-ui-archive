# iPad forms (#77)

`ipadportrait` (834x1194) and `ipadlandscape` (1194x834): f1-game's own layout-audit iPad cells
(`ios-ipad-*`, iPad Pro 11, touch, iPadOS Safari UA, DPR 1), for both profiles. `bryce/ipad*` is the same
iPad booted on Bryce's live settings export (`archive-bryce-ipad-*`, config `extra_viewports` with `like`).

Samples from a local capture of f1-game ddff927d42 (22 screens + the HUD mock, both iPad forms, both
profiles: 118 shots, 0 skipped; publish gate cell checks: 0 flagged):

- `contact-sheet.webp`: garage, hudmanual (MANUAL paddles: the motion sensor works on iPad), hudlive in
  portrait (no rotate gate on an iPad: the race runs in portrait), photostudio, the Data Hub, pause and
  two HUD mocks (iPad portrait has a HUD mock layout).
- `gallery-form-filter-phone.png`: the gallery's form filter on an iPhone 13 (five forms, short labels).
