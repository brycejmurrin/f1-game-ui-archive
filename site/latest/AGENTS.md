# f1-game UI screenshots for agents

Every screen of the live f1-game (https://brycejmurrin.github.io/f1-game/) is already shot after each
UI-changing deploy. Fetch the image instead of booting the game and taking a screenshot yourself.

## 0. Quickest: apex-shot.mjs (one command, no dependencies, Node 18+)

  curl -sO https://brycejmurrin.github.io/f1-game-ui-archive/latest/apex-shot.mjs
  node apex-shot.mjs <screen> [profile/form] [--sha <f1-game sha> | --ref <f1-game branch>] [--out dir] [--dom]
  # or without saving the helper:
  curl -s https://brycejmurrin.github.io/f1-game-ui-archive/latest/apex-shot.mjs | node --input-type=module - settings bryce/landscape --dom

It saves the screenshot (and with --dom the DOM/a11y outline) under --out (default artifacts/apex-shot),
checks each file's sha256, and prints one JSON object:
  state         fresh | stale | pending | missing      (exit code 0 | 3 | 4 | 5; 1 = error)
  reason        why, in one line (e.g. which UI-affecting files changed since the archived commit)
  image         {url, path, sha256, width, height, changed_since_previous}
  dom           {url, path, sha256, nodes} or {url: null} when this cell has no outline (--dom only)
  review_url    the human compare page: send Bryce this link, not a local path
  target_sha    the commit it checked against: --sha, --ref's tip, else what is live now (the apex-sha meta)
  target_ref    (--ref only) the branch you named; target_sha is its tip commit when it ran
  capture       {state, pending, last_failure} from status.json
  request_capture  (stale or missing) a ready gh command / issue link that asks for a capture. It always
                names a full 40-hex sha (a short --sha is expanded first) or the --ref branch; when a short
                sha cannot be expanded (no GitHub API) the body says so and request_capture.note explains
  resolve_error (only when it happened) --ref or a short --sha could not be resolved to a commit
States:
  fresh    the image shows that commit, or no UI-affecting file changed between it and the archived
           commit (the archive's own detector rules, latest/ui-rules.json)
  stale    UI-affecting files changed, or it could not verify (no network to the GitHub API: set
           GITHUB_TOKEN or GH_TOKEN to lift the anonymous 60/hour limit). The older image is still saved.
  pending  a capture of that commit is running or queued; retry in a few minutes. The older image is saved.
  missing  no such screen or cell in the archive (the reason lists similar ids / the cells it has)
Default cell bryce/landscape; "portrait" means bryce/portrait, "default" means default/landscape.
--form F / --profile P set one half of the cell: --form ipadlandscape = bryce/ipadlandscape.
--sha takes 7-40 hex characters; a short one is expanded to the full sha through the GitHub API.
--ref <branch> checks your f1-game branch's tip commit (GitHub API) instead of a sha:
  node apex-shot.mjs garage bryce/landscape --ref claude/my-garage-fix

A candidate capture (an unshipped commit, section 2a) instead of the latest snapshot:
  node apex-shot.mjs <screen> [profile/form] --candidate <id>
  fresh when the candidate shows --sha (default: its own sha), stale for another sha; missing for a
  screen it did not shoot (a candidate holds only the screens it shot: drop --candidate for the rest).
  Candidate ids: https://brycejmurrin.github.io/f1-game-ui-archive/candidates/index.json ([].id; [] when
  there are none yet)

Manifest (always the newest snapshot):
  https://brycejmurrin.github.io/f1-game-ui-archive/latest/index.json
One screen only (small; it also has each cell's lint findings, change vs the previous snapshot and
deep links, section 1a):
  https://brycejmurrin.github.io/f1-game-ui-archive/latest/screens/<screen-id>.json
Which screens show an element (by its DOM id, section 1b):
  https://brycejmurrin.github.io/f1-game-ui-archive/latest/dom/selectors.json

## 1. Pick a screen and a cell

A cell is "<profile>/<form>":
  profile  default = Apex default settings, bryce = Bryce's live settings export,
           light = default settings in the LIGHT theme (uiTheme: light): a subset only (the title, settings sheets,
           play/career menus, Data Hub, pause, results; no 3D or HUD screens) in portrait and desktop.
           A screen it skips lists light/<form> under not_applicable. Bare "light" means light/portrait.
  form     portrait (393x852 @3x), landscape (852x393 @3x), desktop (1280x800 @1x),
           ipadportrait (834x1194 @1x), ipadlandscape (1194x834 @1x)
Bryce plays on an iPhone 15 in landscape, so "bryce/landscape" matters most. The iPad forms are f1-game's own
layout-audit iPad cells (ios-ipad-*: iPad Pro 11, touch, iPadOS Safari UA); bryce/ipad* is that iPad on his
settings. Snapshots taken before the iPad forms existed have no iPad cells (and do not list them as missing).
index.json forms {form: description}, profiles {profile: description} and cell_keys [every profile x form] list them.

index.json (schema "apex-ui-latest/1"):
  snapshot, previous_snapshot      archive snapshot ids
  sha.full, sha.short              f1-game commit that was live when it was shot
  captured_at.utc, captured_at.pt  capture time (ISO UTC, Pacific)
  live_url, catalog_url            the live game; the human compare site for this snapshot
  digest_url, changes_url, lint_url   deeper data for this snapshot (may be null)
  flow_map {json, png, html, svg, mmd}  the UI flow map of this snapshot (null for a missing file)
  screens[]   menus and pages      hud[]   deterministic race HUD (hudmock-<set>-<cam>, every form but phone portrait)
    id, title, area, unstable (3D canvas: noisy run to run)
    parent  flow-map parent screen id (first incoming edge) or null
    from[]  screen ids with a flow-map edge INTO this screen (where you navigate from)
    to[]    screen ids this screen navigates TO (flow-map edges out)
    cells["default/landscape"] = { url, thumb_url, width, height, sha256, changed_since_previous,
                                   dom_url, dom_sha256, dom_nodes }
      url       full-resolution WebP (content-addressed: the file name is its sha256, never changes)
      thumb_url 360 px thumbnail (cheap preview)
      changed_since_previous  true/false vs previous_snapshot (null when unknown)
      dom_url    the cell's DOM/a11y outline (JSON: nodes with role, name, text, id, box, visibility,
                 state), content-addressed like the image; null when the snapshot has none
      dom_sha256, dom_nodes   its sha256 and node count (null with dom_url)
  dom_index_url   the snapshot's dom/index.json (null when the capture kept no outlines)
  selectors_url   latest/dom/selectors.json: interactive element id -> screens and cells (section 1b; null
                  without DOM outlines)
  gate_url        the publish sanity gate's report for this snapshot (snapshots/<id>/gate.json: ok, reasons,
                  numbers, bad_cells; null for a snapshot published before the gate report was kept)
  status_url, helper_url, ui_rules_url   latest/status.json, latest/apex-shot.mjs, latest/ui-rules.json
  all_screens_url every screen of the snapshot on labelled contact sheets, one set per cell (phone page)
  latest_pages    {changes, lint, compare, flow-map, review, digest}: the stable latest/<page>/ URLs
                  (section 4); null for a page this snapshot lacks
  kind            "snapshot" here; "candidate" in candidates/<id>/index.json (section 2a)
  skipped[]       cells the capture tried and failed
  not_captured[]  {id, cells[]}: cells a screen should have but this snapshot lacks (n/a cells excluded)
  degraded        null, or {count, limit, report_after, cells[]}: every cell not shot at this SHA, {id, cell, state
                  "carried" (older image, `from` that snapshot) or "missing", reason, in_a_row}: snapshots in a row
                  it was lost in; report_after or more probably means a broken screen
  aliases{}       <screen>: {of, kind, why, pct{cell: % pixels differing}}: near-duplicate screens
A screen or cell missing from the manifest is NOT in the archive: shoot it yourself (unless it is n/a, below).

Near-duplicate screens (config/screen-aliases.json). Every capture is kept; one screen is canonical:
  duplicate_of   the canonical screen id (null for most screens); aliases[] on the canonical lists the others
  alias_kind     "alias": same route and same UI, use duplicate_of's images instead
                 "variant": same component in another game state; compare the two
  alias_note     why, in one sentence;  alias_pct {cell: % pixels differing} on this snapshot
  Now: photocontrols = alias of lightingtunerfly (the catalog gives both the same route, so both show the
  Lighting panel; the real Pause > PHOTO screen is pausephoto), hudpause = variant of pause (no-race card),
  resultsseason = variant of results (season round: ROUND 1 title, RETURN TO CAREER).

Cells that are n/a by design (not_applicable {cell: reason} on each screen; never a capture failure):
  hudmock-* in portrait     f1-game's hud-mock (tools/shot/hud-mock.mjs) has no phone-portrait layout: the race
                            HUD is landscape-only on phones (an iPad races in portrait, so ipadportrait has mocks).
  steerphone on touch       the "pair a phone" door is hidden on touch devices: desktop cells only (no iPad).
  phonepad on desktop       the phone wheel page (controller.html) only exists on touch: phone and iPad cells.
  The rotate-to-landscape race gate is phone-portrait only: iPad portrait in-race screens show the race itself.
  Any archive recipe screen with "only" in config/extra-screens.json follows the same rule.

Screen ids are f1-game's own gallery ids (tools/ui/menu-screens.mjs SCREENS), e.g. title, settings,
garage, career, select, results.

## 1a. One screen in detail: screens/<id>.json

latest/screens/<id>.json = {schema, kind, snapshot, sha, captured_at, live_url, url_base, catalog_url,
manifest_url, screen}. screen is the screen's index.json entry (same fields), and each of its cells also has:
  lint     the cell's UI lint findings (lint/lint.json); null when the snapshot has no lint
    counts {error, warn, info}, total, new (findings not in the previous snapshot)
    top[]  up to 5, worst first (errors, then new before still): {rule, label, sev, selector (the element,
           e.g. "#pm-resume"), text, detail, status (new|still), box [x, y, w, h] in CSS px, thumb_url
           (a crop of the finding, or null)}
  change   the cell's row of changes.json vs the previous snapshot; null when there is no row
    {status: changed|unchanged|added|unstable, changed (bool, as changed_since_previous), pct (% of pixels
     changed), raw_pct, boxes [[x, y, w, h]] (changed regions, image px), before_url, after_url, heat_url,
     base (the previous snapshot id)}
  links    deep links to this cell (null for a page the snapshot lacks):
    gallery  latest/gallery/#<screen>/<form>/<profile>   (opens the viewer on the cell)
    compare  latest/compare/#pair=<screen>__<form>      (Default vs Bryce for that form)
    lint     latest/lint/#<screen>                      (the screen's lint card; null when it has no findings)
    changes  latest/changes/#c-<screen>_<form>_<profile> (its wipe/heatmap card; only when status is changed)
    review   latest/review/#screen=<screen>&cell=<profile>/<form>
    dom      the cell's DOM outline (= dom_url)
Send Bryce links.* rather than local paths. index.json itself does not carry lint, change or links.

## 1b. Which screens show an element: dom/selectors.json

latest/dom/selectors.json (schema "apex-ui-selectors/1"; snapshot, sha, count) maps every interactive element
with an id (buttons, links, form controls, tabs, anything focusable) in the snapshot's DOM outlines to where
it appears:
  selectors["#pm-resume"] = [{screen, cells[], hidden_cells[], role, name}]
    cells         cells where it is visible
    hidden_cells  cells where it is in the DOM but hidden (aria-hidden, inert or no visible box)
Screens are in manifest order, cells in cell_keys order. Elements without an id are not listed: use the
cell's DOM outline (dom_url) for those.

## 2. Check freshness before you trust it

apex-shot.mjs does all of this for you (section 0). By hand:

The images show f1-game at sha.full. Compare it with the commit you care about:
  - same commit, or your change does not touch UI: use the images.
  - your commit is newer and changes UI (not deployed yet, or deployed but not captured yet): the
    archive does not have it. Ask for a capture (below), or shoot it yourself in f1-game.
  - check what is live: the f1-game Pages shell's <meta name="apex-sha"> at live_url.
Newer snapshots appear a few minutes after a UI-changing deploy; only the newest is kept here.

Pipeline status: https://brycejmurrin.github.io/f1-game-ui-archive/latest/status.json (schema apex-ui-status/1)
  archived      {sha, short, snapshot, captured_at_utc, captured_at_pt}   what index.json shows
  live          {sha, checked_at, ui_changed, reason, matched_count}       what is live, and whether
                it changed UI since the archived sha (the capture detector's own verdict)
  capture       {state: idle|queued|running, runs[]}: active snapshot captures and candidate captures
                (runs[]: kind snapshot|candidate, state, phase, url, sha or ref, request issue)
  pending       {sha, issue, issue_url, since}: a live UI change not archived yet (null when none)
  last_failure  {kind, url, at, reason, after_last_capture}: newest failed capture (null when none)
  generated_at  when it was computed: on every Pages deploy, and redeployed within ~15 min of a change.
                Pages caches for up to 10 min, so treat it as "as of a few minutes ago".

## 2a. Ask for a capture of an unshipped commit (capture-request)

Open an issue in brycejmurrin/f1-game-ui-archive labelled capture-request (owner or collaborators
only; others are ignored). The body names the f1-game commit:

  ref: <40-hex f1-game sha, or a branch of brycejmurrin/f1-game>
  screens: changed            (optional: all, or settings,garage)
  cells: all                  (optional: bryce/landscape,desktop)

  gh api repos/brycejmurrin/f1-game-ui-archive/issues -f title='Capture <short sha>' \
    -f body='ref: <sha>' -f 'labels[]=capture-request'

A workflow checks the ref (a branch is resolved to its tip sha at that moment), starts the candidate
capture (capture-candidate.yml) and comments the run link. When it finishes (about 5-15 min) it
comments the result link (https://brycejmurrin.github.io/f1-game-ui-archive/candidates/<id>/compare/)
and closes the issue. A bad request gets a comment saying why and loses the label: fix the body and
re-add the label. While it runs, apex-shot.mjs --sha <that sha> reports "pending".

Each candidate also has a manifest in the same apex-ui-latest/1 schema as latest/index.json:
  https://brycejmurrin.github.io/f1-game-ui-archive/candidates/<id>/index.json
  (+ candidates/<id>/screens/<screen-id>.json). Differences: kind "candidate"; candidate {ref, sha,
  dirty, base_snapshot, base_sha, screen_selection}; previous_snapshot = the baseline snapshot;
  screens[] holds only the screens it shot; changed_since_previous is null; latest_pages is null.
  Read it with apex-shot.mjs --candidate <id> (section 0).

## 3. Examples

curl + jq. One screen: its own small JSON (screens/<id>.json), no need for the whole manifest:

  curl -s https://brycejmurrin.github.io/f1-game-ui-archive/latest/screens/settings.json \
    | jq -r '.screen.cells["bryce/landscape"].url' | xargs curl -s -o settings.webp
  curl -s https://brycejmurrin.github.io/f1-game-ui-archive/latest/screens/garage.json \
    | jq -r '.screen.cells["default/ipadportrait"].url'        # an iPad cell (none in pre-iPad snapshots)

Lint, change and deep links of one cell (section 1a):

  S=https://brycejmurrin.github.io/f1-game-ui-archive/latest/screens/pause.json
  curl -s $S | jq '.screen.cells["bryce/landscape"].lint.counts'
  curl -s $S | jq -r '.screen.cells["bryce/landscape"].lint.top[] | "\(.sev) \(.rule) \(.selector): \(.detail)"'
  curl -s $S | jq '.screen.cells["bryce/landscape"].change | {status, pct, boxes}'   # vs the previous snapshot
  curl -s $S | jq -r '.screen.cells["bryce/landscape"].change.pct'
  curl -s $S | jq -r '.screen.cells["bryce/landscape"].links.compare'               # send Bryce this link
  curl -s $S | jq -r '.screen.cells["bryce/landscape"].links | .gallery, .lint, .changes'

Which screens show #pm-resume, and in which cells (section 1b):

  curl -s https://brycejmurrin.github.io/f1-game-ui-archive/latest/dom/selectors.json \
    | jq -c '.selectors["#pm-resume"][] | {screen, cells}'
  curl -s https://brycejmurrin.github.io/f1-game-ui-archive/latest/dom/selectors.json \
    | jq -r '.selectors | keys[] | select(startswith("#sel-"))'                     # ids by prefix

Which f1-game PRs and commits this snapshot covers (since the previous one; section 4):

  C=$(curl -s https://brycejmurrin.github.io/f1-game-ui-archive/latest/index.json | jq -r .changes_url)
  curl -s $C | jq -r '.prs[] | "#\(.number) \(.title)"'
  curl -s $C | jq -r '.commits[] | "\(.short) \(.subject)"'
  curl -s $C | jq '.commit_range | {base_sha, head_sha, total, compare_url, error}'

Across screens: the manifest (index.json):

  M=https://brycejmurrin.github.io/f1-game-ui-archive/latest/index.json
  curl -s $M | jq -r '.sha.full, .captured_at.utc'
  curl -s $M | jq -r '.screens[] | select(.id=="settings") | .cells["bryce/landscape"].url' \
    | xargs curl -s -o settings.webp
  curl -s $M | jq -r '.screens[].id'                       # every screen id
  curl -s $M | jq -r '.screens[] | select(any(.cells[]; .changed_since_previous)) | .id'
  curl -s $M | jq -c '.screens[] | select(.id=="garage") | {from, to}'   # walk the navigation
  curl -s $M | jq -r '.flow_map.png' | xargs curl -s -o flow-map.png      # the whole UI flow map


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

Stable pages of the newest snapshot (they redirect to snapshots/<id>/..., keeping ?query and #hash; a
snapshot-id URL stops working after the next capture, these never do; a page the snapshot lacks goes to
the gallery):
  https://brycejmurrin.github.io/f1-game-ui-archive/latest/gallery/    screenshot gallery
  https://brycejmurrin.github.io/f1-game-ui-archive/latest/changes/    what changed since the previous snapshot
  https://brycejmurrin.github.io/f1-game-ui-archive/latest/lint/       UI lint findings
  https://brycejmurrin.github.io/f1-game-ui-archive/latest/compare/    Default vs Bryce compare catalog
  https://brycejmurrin.github.io/f1-game-ui-archive/latest/flow-map/   interactive UI flow map
  https://brycejmurrin.github.io/f1-game-ui-archive/latest/review/     phone review page
  https://brycejmurrin.github.io/f1-game-ui-archive/latest/digest/     screen-level change digest

DOM outline of one cell (curl):          jq -r '.screens[] | select(.id=="settings") | .cells["bryce/landscape"].dom_url'

When did screen X last change, at which f1-game SHA, and what changed (survives pruning; hashes, no images):
  curl -s https://brycejmurrin.github.io/f1-game-ui-archive/latest/screens/title.json | jq '.history[0]'
  history[] (newest first): {snapshot, sha, short, captured_at, subject, kind: new|changed,
    cells: {"<profile>/<form>": {kind, image_sha256_prefix, dom_sha256_prefix, lint: {error, warn, info}, pct}}}
  The whole ledger: index.json ledger_url (screens/ledger.json; schema apex-screen-ledger/1, keys explained in it).
  A pruned image: `git log --all --oneline -- "site/assets/<prefix>*"` in the archive repo.
History of one screen across snapshots:  .../screens/<id>/history.json (ledger rows under .ledger)
What changed vs the previous snapshot:   changes_url (pixel diff, boxes) and digest_url
f1-game commits / PRs in that range:     changes_url (and digest_url) commit_range, commits[], prs[]:
  commit_range  {base_sha, head_sha, compare_url, total, truncated, error}: the previous snapshot's sha .. this
                one's (error says why the list is empty when the GitHub API could not be read)
  prs[]         {number, title, url, sha}, newest first (merge "Merge pull request #N" and squash "(#N)" commits)
  commits[]     {sha, short, subject, author, date, url, pr}, newest first (up to 300)
  The changes page shows the same list ("f1-game since the previous snapshot"). Absent on snapshots
  published before this was added.
Publish sanity gate report:              gate_url (snapshots/<id>/gate.json)
Navigation edges with triggers:          flow_map.json (edges[]: from, to, kind, trigger)
Archive README (all tools):              https://github.com/brycejmurrin/f1-game-ui-archive#for-agents
