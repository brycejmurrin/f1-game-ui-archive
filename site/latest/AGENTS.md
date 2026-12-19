# f1-game UI screenshots for agents

Every screen of the live f1-game (https://brycejmurrin.github.io/f1-game/) is already shot after each
UI-changing deploy. Fetch the image instead of booting the game and taking a screenshot yourself.

Manifest (always the newest snapshot):
  https://brycejmurrin.github.io/f1-game-ui-archive/latest/index.json
One screen only (small):
  https://brycejmurrin.github.io/f1-game-ui-archive/latest/screens/<screen-id>.json

## 1. Pick a screen and a cell

A cell is "<profile>/<form>":
  profile  default = Apex default settings, bryce = Bryce's live settings export
  form     portrait (393x852 @3x), landscape (852x393 @3x), desktop (1280x800 @1x)
Bryce plays on an iPhone 15 in landscape, so "bryce/landscape" matters most.

index.json (schema "apex-ui-latest/1"):
  snapshot, previous_snapshot      archive snapshot ids
  sha.full, sha.short              f1-game commit that was live when it was shot
  captured_at.utc, captured_at.pt  capture time (ISO UTC, Pacific)
  live_url, catalog_url            the live game; the human compare site for this snapshot
  digest_url, changes_url, lint_url   deeper data for this snapshot (may be null)
  flow_map {json, png, html, svg, mmd}  the UI flow map of this snapshot (null for a missing file)
  screens[]   menus and pages      hud[]   deterministic race HUD (hudmock-<set>-<cam>, landscape + desktop)
    id, title, area, unstable (3D canvas: noisy run to run)
    parent  flow-map parent screen id (first incoming edge) or null
    from[]  screen ids with a flow-map edge INTO this screen (where you navigate from)
    to[]    screen ids this screen navigates TO (flow-map edges out)
    cells["default/landscape"] = { url, thumb_url, width, height, sha256, changed_since_previous }
      url       full-resolution WebP (content-addressed: the file name is its sha256, never changes)
      thumb_url 360 px thumbnail (cheap preview)
      changed_since_previous  true/false vs previous_snapshot (null when unknown)
  skipped[]       cells the capture tried and failed
  not_captured[]  {id, cells[]}: cells a screen should have but this snapshot lacks
A screen or cell missing from the manifest is NOT in the archive: shoot it yourself.

Screen ids are f1-game's own gallery ids (tools/ui/menu-screens.mjs SCREENS), e.g. title, settings,
garage, career, select, results.

## 2. Check freshness before you trust it

The images show f1-game at sha.full. Compare it with the commit you care about:
  - same commit, or your change does not touch UI: use the images.
  - your commit is newer and changes UI (not deployed yet, or deployed but not captured yet): the
    archive does not have it. Shoot it yourself in f1-game, or ask for a candidate capture
    (f1-game-ui-archive scripts/capture-candidate.mjs, #54) of your branch or PR.
  - check what is live: the f1-game Pages shell's <meta name="apex-sha"> at live_url.
Newer snapshots appear a few minutes after a UI-changing deploy; only the newest is kept here.

## 3. Examples

curl + jq:

  M=https://brycejmurrin.github.io/f1-game-ui-archive/latest/index.json
  curl -s $M | jq -r '.sha.full, .captured_at.utc'
  curl -s $M | jq -r '.screens[] | select(.id=="settings") | .cells["bryce/landscape"].url' \
    | xargs curl -s -o settings.webp
  curl -s $M | jq -r '.screens[].id'                       # every screen id
  curl -s $M | jq -r '.screens[] | select(any(.cells[]; .changed_since_previous)) | .id'
  curl -s $M | jq -c '.screens[] | select(.id=="garage") | {from, to}'   # walk the navigation
  curl -s $M | jq -r '.flow_map.png' | xargs curl -s -o flow-map.png      # the whole UI flow map

  # one screen without the whole manifest
  curl -s https://brycejmurrin.github.io/f1-game-ui-archive/latest/screens/settings.json \
    | jq -r '.screen.cells["bryce/landscape"].url'

node 18+ (an .mjs file; global fetch):

  import { writeFileSync } from "node:fs";
  const myCommit = process.env.F1_SHA;  // the f1-game commit you care about
  const M = "https://brycejmurrin.github.io/f1-game-ui-archive/latest/index.json";
  const m = await (await fetch(M)).json();
  const s = [...m.screens, ...m.hud].find((x) => x.id === "settings");
  const cell = s?.cells["bryce/landscape"];
  if (!cell) throw new Error("not in the archive: shoot it yourself");
  if (m.sha.full !== myCommit) console.warn(`archive shows f1-game ${m.sha.short}, not ${myCommit}`);
  const buf = Buffer.from(await (await fetch(cell.url)).arrayBuffer());
  writeFileSync("settings.webp", buf);

Images are WebP. Convert if your tool needs PNG: `dwebp in.webp -o out.png`, or Pillow
`Image.open(path).save("out.png")`, or playwright/sharp.

## 4. More

History of one screen across snapshots:  .../screens/<id>/history.json
What changed vs the previous snapshot:   changes_url (pixel diff, boxes) and digest_url
Navigation edges with triggers:          flow_map.json (edges[]: from, to, kind, trigger)
Archive README (all tools):              https://github.com/brycejmurrin/f1-game-ui-archive#for-agents
