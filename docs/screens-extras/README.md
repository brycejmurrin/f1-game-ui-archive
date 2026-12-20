# #74 leftovers: near-duplicates, all-screens sheets, n/a cells, black 3D backgrounds

Measured on snapshot `2026-12-19-78ae42e329` (f1-game `78ae42e329`, captured after #92's readiness waits).
"% differ" means pixels that differ by more than 30 per channel at 640 px (`review_lib.measure`, the digest's method).

## 1. Near-duplicate screens

Every capture is kept. `config/screen-aliases.json` marks one screen of each pair as canonical. The marks
show up in `digest.json` `aliases` (re-measured every snapshot), `latest/index.json` (`duplicate_of`,
`alias_kind`, `alias_note`, `alias_pct`, plus `aliases[]` on the canonical screen) and the gallery (an
"alias of X" / "variant of X" badge, also shown in the viewer subtitle).

| pair | portrait d / b | landscape d / b | desktop d / b | verdict |
|---|---|---|---|---|
| photocontrols vs lightingtunerfly | 0.03 / 0.03 % | 0.05 / 0.05 % | 59.8 / 46.8 % | **alias.** Same catalog route (`#pc-toggle` on the Lighting tuner), same Lighting panel. Desktop differs only in the 3D backdrop (garage vs black), not the UI. |
| hudpause vs pause | 9.3 / 15.2 % | 0.28 / 0.28 % | 4.6 / 5.3 % | **variant.** Same sheet; only the session card differs (NO RACE / "session is held here" vs MONZA RACE · LAP 1/3). Already `variantOf: pause` in the flow map. |
| resultsseason vs results | 8.8 / 10.8 % | 2.7 / 4.9 % | 0.63 / 0.62 % | **variant.** Season round: ROUND 1 — MONZA title, "Round objective missed", RETURN TO CAREER instead of RACE AGAIN. |

Side by side: `pair-lightingtunerfly-photocontrols.jpg`, `pair-pause-hudpause.jpg`, `pair-results-resultsseason.jpg`
(rows: default/portrait, bryce/landscape, default/desktop, bryce/desktop).

DOM similarity could not be measured: this snapshot has no `dom/index.json` (no DOM outlines were kept). The flow
map confirms the routes. `photocontrols`' edge is overridden with the note "the catalog route is identical to
lightingtunerfly's" (`testRoute: ['#pc-toggle']`). `hudpause` is `kind: variant, variantOf: pause`, and `results`
and `resultsseason` take the same path with different hooks (`apex.career`).

The digest also scans every screen pair (`suspected_duplicates`, at 96 px). Beyond the declared photocontrols
pair, it flagged **hudmock-*-chase vs hudmock-*-tv**: 0.04–0.21 % differ in all 4 cells for both sets. The HUD
mock looks the same for the chase and TV cameras because the 3D view is hidden in hud-mock. Both are left
unmarked; dropping one cam is f1-game's call (below).

### Paste-ready for f1-game (tools/ui/menu-screens.mjs)

```
Catalog near-duplicates found by the UI archive (#74):
1. photocontrols ("Free camera — photo controls") uses the same open() route as lightingtunerfly (#pc-toggle after the Lighting tuner), so it shoots the Lighting panel in free camera again (0.03–0.05% of pixels differ on phones). Re-route it through the real door: Pause > PHOTO (#pm-photo), then wait for the photo-mode panel (the archive's recipe "pausephoto" does exactly this). Or remove photocontrols if pausephoto is added to SCREENS.
2. hudpause and resultsseason are intentional variants of pause and results (no-race card; season-round title and RETURN TO CAREER). Keep them; optionally tag them { variantOf: "pause" } / { variantOf: "results" } in SCREENS so tools can group them.
3. tools/shot/hud-mock.mjs: the chase and tv cams render the same HUD (0.04–0.21% of pixels differ, both sets, landscape and desktop). If the HUD does not depend on the camera in the mock, shoot one of them only.
```

## 2. All-screens contact sheets

`review-digest.py` now also writes `digest/all.html` plus `sheets/all-<profile>-<form>-N.webp`. These sheets show every
screen of the snapshot in catalog order, with its number, id and area or alias/changed status, at 1179 px wide
(5 per row in portrait, 3 otherwise). The page has a sticky cell picker and folds listing the near-duplicates, the
n/a cells and the scan results. The 78ae42e329 set is 18 sheets and 2.7 MB in total (~150 KB each, WebP q45).

- `publish.py` builds it for every new snapshot, because `review-digest.py` is already in the publish path.
- `review-digest.py <id> --extras-only` adds it to an existing digest without re-measuring against a baseline
  that may already be pruned. That is how the current snapshot's sheets were made.
- It is linked from the gallery (▦ button), from the landing page (More tools → "All screens (sheets)"), from
  the history list, from the digest page, and as `all_screens_url` in `latest/index.json`.

Screenshots: `all-screens-top-phone.jpg`, `all-screens-bryce-landscape-phone.jpg`, `landing-more-tools-phone.jpg`.

## 3. By-design n/a cells

`scripts/site/screen_meta.py` holds the rules. They appear in `digest.json` `not_applicable`, as each screen's
`not_applicable {cell: reason}` in `latest/index.json` (and n/a cells no longer count as `not_captured`), in a
dashed note under the gallery grid ("Not shot in Portrait, by design") and on hover in the viewer subtitle. They are
also documented in `latest/AGENTS.md`.

- `hudmock-*` × portrait: f1-game's `tools/shot/hud-mock.mjs` has no portrait layout, so the mocks are shot in
  landscape and desktop only.
- `steerphone` × phones (`only: fine`): the "pair a phone" door is hidden on touch devices.
- `phonepad` × desktop (`only: touch`): the phone wheel page exists on touch only.
- Any recipe in `config/extra-screens.json` (#95) with `only` follows the same rule, read from that file once it lands.

Screenshots: `gallery-na-note-portrait-phone.jpg`, `gallery-badges-pause-phone.jpg`, `gallery-badge-alias-phone.jpg`,
`gallery-viewer-alias-phone.jpg`.

## 4. Black 3D backgrounds after #92

Metric: share of near-black pixels (max channel < 14) in the scene area (left 55%, rows 25–85%, where no
panel sits). Cells above 60% (all are also visibly black, see `3d-screens-land.jpg` / `3d-screens-desk.jpg`):

| screen | black cells (scene-black %) | other cells |
|---|---|---|
| lightingtunerfly | default/landscape 96, bryce/landscape 84, default/desktop 100, bryce/desktop 98; portrait also black | none rendered |
| photocontrols | default/landscape 96, bryce/landscape 84; portrait also black | **desktop renders the garage** (same route as lightingtunerfly) |
| cameratuner | bryce/landscape 100, default/desktop 100, bryce/desktop 100 | default/landscape renders the Haas garage |
| flybyeditor | default/desktop 63, bryce/desktop 66 | landscape renders; the APEX 26 / MONZA loading card is still up in landscape and desktop |
| hudbuttons / hudmanual / hudtouch | landscape both profiles 65–87 | desktop renders the garage. **Owned by archive-22 (HUD in race, PR #93).** |

Evidence (full images):
- lightingtunerfly default/desktop https://brycejmurrin.github.io/f1-game-ui-archive/assets/19025c9dc8539fc2be7b30f99ffd9d4435e1c075bd2c61d0f24a41b311757f52.webp
- photocontrols default/landscape https://brycejmurrin.github.io/f1-game-ui-archive/assets/9ec647b76f437efa005d51aab127cdde0da6f62cc8e563da4bc24ea85431e61f.webp
- cameratuner default/desktop https://brycejmurrin.github.io/f1-game-ui-archive/assets/2a72afa69dea42e6b867ce20e39441f721f29a10b5f9cc2353ae27cba49c2faf.webp
- cameratuner bryce/landscape https://brycejmurrin.github.io/f1-game-ui-archive/assets/74dc4b0c85b120b8b37d60f8ee14333d626fa7baffdd17e88f5b809dd0d6bbba.webp
- flybyeditor bryce/desktop https://brycejmurrin.github.io/f1-game-ui-archive/assets/45d50cb4b33a1d6f50d3752650b8b157375c6a0358bf7c7671bf7f0905f9a743.webp

**Reading:** this is archive-side timing, not missing f1-game UI. The same route renders in one cell and is black
in another: photocontrols vs lightingtunerfly on desktop, and cameratuner default vs bryce landscape. The fix
belongs in the readiness step (`scripts/capture/hook.mjs`, #92). After the free-camera toggle or tuner opens, wait
until the WebGL canvas has a non-black frame, for example by sampling the canvas or the screenshot for a minimum
luminance spread in the scene area with a timeout, then flag `scene_black` in `shot_state`. Not changed here
because hook.mjs is outside this task's files; handed back to the orchestrator.
