# For agents

The served, canonical agent guide is [`latest/AGENTS.md`](https://brycejmurrin.github.io/f1-game-ui-archive/latest/AGENTS.md)
(same text at `latest/agents.txt`; source `site/latest/AGENTS.md`, deployed as is). This page is the repo-side reference:
the manifest, the review tools in this checkout, the digest and finding formats, and candidate captures.

<!-- Moved verbatim from README.md in the #77 restructure; edit here. -->

**Just need a screenshot of a live screen?** Don't boot the game. One command:
`curl -sO https://brycejmurrin.github.io/f1-game-ui-archive/latest/apex-shot.mjs && node apex-shot.mjs <screen> [profile/form] [--sha <f1-game sha>] [--dom]`
saves the image (and DOM outline) and prints JSON whose `state` is `fresh`, `stale` (with the reason), `pending`
(a capture is running) or `missing`. It reads `latest/index.json`, `latest/status.json` (live pipeline status:
last capture, live sha, running/queued captures, last failure; `scripts/ops/pipeline_status.mjs`, built on every Pages
deploy and refreshed by `pipeline-status.yml` within ~15 min of a change) and `latest/ui-rules.json` (the
detector's UI path rules). To get an unshipped commit captured, open an issue labelled `capture-request` with
`ref: <sha or branch>` in the body (owner/collaborators only; `capture-request.yml` starts `capture-candidate.yml`,
which comments the result and closes the issue). Or by hand, one GET:
[`latest/index.json`](https://brycejmurrin.github.io/f1-game-ui-archive/latest/index.json) (schema `apex-ui-latest/1`)
lists every screen (`screens[]`, race HUD in `hud[]`) of the newest snapshot with, per cell `<profile>/<form>`,
the full image `url` (content-addressed `assets/<sha256>.webp`), `thumb_url`, `width`, `height`, `sha256` and
`changed_since_previous`, `dom_url` / `dom_sha256` / `dom_nodes` (the cell's DOM outline, null when absent), flow-map `parent` / `from[]` / `to[]`, plus top-level `flow_map` URLs (json, png, html), the f1-game `sha` it shows and `skipped` / `not_captured` cells. A cell with `stale: {from, reason}` was **not shot at this SHA**: it was cut or timed out, and its image is the one snapshot `from` took (top-level `stale[]` and `counts.stale` list them; see CAPTURE.md "Carry-forward"). Do not read a stale cell as evidence about this SHA. `degraded` (null when nothing was lost) lists every carried or missing cell with `in_a_row`, the snapshots in a row it was lost in: 3 or more probably means a broken screen.
`latest/screens/<id>.json` is the same for one screen. Each candidate capture gets the same manifest at
`candidates/<id>/index.json` (`kind: "candidate"`; `apex-shot.mjs --candidate <id>` reads it). Stable page URLs:
`latest/changes/`, `latest/lint/`, `latest/compare/`, `latest/flow-map/`, `latest/review/`, `latest/digest/`
(listed in `latest_pages`). Compare `sha.full` with your f1-game commit: if your UI
change is newer, shoot it yourself or run a candidate capture. Usage with curl and node:
[`latest/AGENTS.md`](https://brycejmurrin.github.io/f1-game-ui-archive/latest/AGENTS.md) (also `latest/agents.txt`).
Built by `scripts/site/agent_manifest.py` from build-archive-index.py on every publish, prune and deploy; only
`site/latest/` and `site/candidates/<id>/{index.json,screens/}` are written (all gitignored). Tests: `tests/agent-manifest.test.mjs`.

Start here. You need a checkout of this repo (`python3` + Pillow + numpy) or just the Pages URLs.
The archive holds f1-game's live UI as **snapshots**: every screen, shot per **cell** = profile x form
(`default|bryce` x `portrait|landscape|desktop|ipadportrait|ipadlandscape`; Bryce plays on an iPhone 15, so
`bryce/landscape` 852x393 matters most). The forms: `portrait` 393x852 and `landscape` 852x393 (iPhone 15, @3x),
`desktop` 1280x800 (@1x; `bryce/desktop` is 1728x1117 @1x, the window of Bryce's own computer, where the game picks UI SIZE 115% by itself, f1-game #15708), `ipadportrait` 834x1194 and `ipadlandscape` 1194x834 (f1-game's own `ios-ipad-*`
layout-audit cells: iPad Pro 11, touch, iPadOS Safari UA, @1x as layout-audit shoots them; `bryce/ipad*` is the
same iPad on Bryce's live settings export, like `bryce/desktop`). 10 pair cells, plus `light/portrait` and `light/desktop` (below); a form name never contains `-`. A **candidate** is the same manifest shape for UI that is not live yet (an f1-game
branch, PR head or working tree), under `site/candidates/<id>/` or `candidates/<id>/`.

**Light-theme profile (#129 W12).** `config/capture.json` `profiles.light` shoots f1-game's own LIGHT theme (`uiTheme: light`, chosen by players in Settings > Appearance) on default settings, for a curated subset only: the title, every settings sheet, the play and career menus, Data Hub, and the in-race pause, results and standings (34 screens), in portrait and desktop (68 images, +7%). 3D scenes and the race HUD keep their own palettes, so they are left out. Its cells (`archive-light-portrait`, `archive-light-desktop-1280x800`) are f1-game's default portrait and desktop viewports with `context.archiveTheme: "light"`, which `hook.mjs` turns into Playwright `colorScheme: light` plus the game's `apex26.uiTheme` setting before the first script. A lane profile (`lane: true`) never joins the parallel gallery: `batches.mjs` plans each light cell as its own item (`state/shot-times.json` `<screen>@light`, seeded from the pair's seconds x `seed.scale` until measured) and lists them as the job's `lane`; `capture.mjs --lane` shoots them alone after the job's gallery, like heavy cells. The light image rides on the screen's compare entry (`img.light`, `img.lightThumb`): `latest/index.json` lists `light/portrait` and `light/desktop` cells (screens outside the subset have them under `not_applicable`), the gallery has a Light filter, and the publish gate checks screens per profile. Simulated makespan for a full plan: 506 s before, 513 s with light (a light profile on every non-heavy screen in all 5 forms: 634 s).

**Job 1: look for issues in the latest snapshot.**
1. Latest id: `site/history.json` `.latest` (or `state/last-capture.json` `snapshot_id`).
2. Read `site/snapshots/<id>/digest/digest.md` (Pages: `.../snapshots/<id>/digest/digest.md`). The first line
   says what changed vs the previous snapshot. Then look at the contact sheets it lists.
3. Drill in with `digest.json`, crop with `review-crop.py`, file findings (see the reference below).
4. For "where is X / what does it say / is it tappable" read the DOM outline instead of pixels:
   `snapshots/<id>/dom/index.json` → `screens.<screen>.cells["bryce/landscape"].path` (e.g.
   `assets/<sha256>.json` under the Pages root). See "UI lint" → DOM outline for the fields.

**Job 2: test a new UI design idea.**
1. Capture the candidate (f1-game branch/PR/working tree) into `candidates/<id>/` (see *Candidate capture* below the table).
2. `python3 scripts/agent/review-compare.py <latest-id> <candidate-id> --digest` prints every changed (screen, cell),
   writes A | B side-by-side sheets to `review-compare/<a>..<b>/`, and writes `candidates/<id>/digest/`
   (digest.md, digest.json, contact sheets). `--screen <id>` / `--cell bryce/landscape` narrow it.
3. Read the candidate's `digest.md`, the sheets, and its lint deltas. Check that the intended screens changed,
   that nothing else did, and that the change works on `bryce/landscape` and portrait. Then flag problems.

Entry points an agent can run from a checkout or fetch from Pages. Each review tool adds its rows here. Image paths in the screen-history JSON are relative to the site root (in `changes.json`, to that file): `site/<path>` in a checkout, `https://brycejmurrin.github.io/f1-game-ui-archive/<path>` live.

| Job | Run / fetch | Output |
|---|---|---|
| When did screen X last change, and what did it look like before? | `python3 scripts/site/screen_history.py <screen> [--cell default/landscape] [--json]` | Per cell: versions oldest first and `last_change` = `good` (last snapshot + f1-game SHA with the old image), `bad` (first with the new one), `before`/`after` image paths, `commits_url` (f1-game compare good...bad). Schema `apex-screen-history/1`. Unknown id exits 2 and suggests similar ids |
| When did screen X last change, even though older snapshots are pruned? | `python3 scripts/site/screen_history.py --ledger <screen> [--json]` or `latest/screens/<id>.json` `history` | The screen ledger (`state/screen-ledger.json`, schema `apex-screen-ledger/1`): per cell, first-seen plus the newest changes with snapshot, f1-game SHA, time, image/DOM hash prefixes, lint counts and % changed. `--ledger` alone lists every screen's last change |
| Which screens changed most recently? | `python3 scripts/site/screen_history.py --list [--json]` or `screens/index.json` | Screens newest change first, with version/change counts |
| Place a candidate design against a screen's history | `python3 scripts/site/screen_history.py <screen> --candidate candidates/<id>/ --json` | `candidate.cells[cell]`: `matches_v` (archived version it equals, or null = new image), `same_as_latest`, `latest` image path |
| Cheap visual read | add `--sheet out.png` (needs Pillow) | Contact sheet: one row per cell, every version's thumbnail labelled with version, f1-game SHA and capture time (PT); the candidate last, in blue |
| Same data without a checkout | `screens/<screen>/history.json`, `screens/index.json` on Pages | Built by `build-archive-index.py` on every publish and deploy |
| File a UI problem you found (no browser, no token in the script) | `python3 scripts/agent/flag-screen.py <snapshot-id\|candidates/<id>> <screen> [<profile>/<form>] --note "..." [--crop x,y,w,h] [--base <id>] --format json \| gh api repos/brycejmurrin/f1-game-ui-archive/issues --input -` | The `review-flag` issue (title `review: <screen> <cell> @ <id>`, image links for this capture and its baseline, f1-game commit, review deep link, crop, note). `--format body\|title\|url`, `--out FILE`; exit 2 when the target, screen or cell is unknown (the message lists the screens). Same template as the review page's Flag button. |
| Show a human your design idea next to the current UI | Open `candidates/<id>/review/` or any `.../review/?base=<snapshot-id\|candidates/<id>>`; deep link with `#screen=<screen>&cell=<profile>/<form>` | Phone review page; baseline is the candidate's `meta.json` `baseline`, else the latest snapshot. The mode button flips tap to Baseline / After |
| Is anything broken in this capture? (UI lint) | `python3 scripts/agent/ui-lint.py <manifest> [--json] [--fail-on error\|warn\|info\|none] [-v]` | Findings by severity; exit 0 pass, 1 fail (any finding at or above `--fail-on`, default `error`), 2 no lint data |
| Did my design idea add UI problems? (UI lint) | `python3 scripts/agent/ui-lint.py --baseline <manifest> --candidate <manifest> [--json] [--fail-on ...]` | NEW / FIXED / UNCHANGED findings; exit 1 only on a **new** finding at or above `--fail-on` |
| What changed in snapshot `<id>` vs the previous one | already built: `site/snapshots/<id>/changes/changes.json` (live: `https://brycejmurrin.github.io/f1-game-ui-archive/snapshots/<id>/changes/changes.json`); rebuild with `python3 scripts/site/build-snapshot-diff.py --snapshot <id> --force` | `changes.json`, then `contact.webp` (one image: the 24 biggest changes as before / after / heatmap strips), then each row's `crops` |
| Test a UI idea: candidate vs baseline | `python3 scripts/site/build-snapshot-diff.py --candidate candidates/<id> [--baseline latest\|<snapshot id>\|DIR] [--out DIR] [--fail-on-change]` | stdout brief (counts, top 20 changed cells with boxes and crop paths, added / removed keys), then `<out>/changes.json`, `<out>/contact.webp` |
| Look for issues in snapshot `<id>` (Job 1) | `site/snapshots/<id>/digest/digest.md` (rebuild: `python3 scripts/site/review-digest.py <id>` or `--all`; publish.py runs it) | `digest/`: md summary, `digest.json`, contact sheets per cell, phone page (see *Reference: digest files*) |
| Compare any two snapshots or candidates (Job 2) | `python3 scripts/agent/review-compare.py A B [--digest] [--screen <id>] [--cell bryce/landscape]` | Every changed (screen, cell), A \| B side-by-side sheets in `review-compare/<a>..<b>/`; `--digest` also writes the candidate's `digest/` |
| Close look at one screen | `python3 scripts/agent/review-crop.py <id> <screen> <cell> --box x0,y0,x1,y1 [--scale 2] --out crop.png` | Full-resolution crop (`--box` takes a digest `bbox` as is) |

UI lint: `<manifest>` is a `lint.json`, a `capture.json`, a capture `--out` dir, a snapshot or candidate dir (`<dir>/lint/lint.json`), or a snapshot id under `site/snapshots/`. Lint facts are recorded by `scripts/capture/capture.mjs` itself, so any capture (snapshot, candidate, local run) can be linted. No browser is needed, only the standard library. A finding is identified by screen, cell, rule, element and text, so it still matches if it only moved. `--json` gives `{mode, pass, failing, fail_on, cells, sha, counts}`. Single mode adds `findings`; diff mode adds `baseline_sha`, `new`, `fixed`, `unchanged` and `counts_new|fixed|unchanged`. Each finding is `{screen, profile, form, rule, sev, el, text, detail, box}`, with `box` in CSS px. Rules and severities are listed under "UI lint".

`--candidate` / `--baseline` take any manifest: a dir with `compare/index.html` (`site/snapshots/<id>/`, `candidates/<id>/`), a compare `index.html`, or a `build-compare-site.py --manifest` JSON; a snapshot id also works. `--baseline` defaults to the latest snapshot. `--out` defaults to `<candidate>/changes/`, images go to `<out>/assets/` (`--store` to change). `--fail-on-change` exits 1 when any cell changed. Needs Pillow + numpy.

**`changes.json` schema `apex-ui-diff/1`.** Every image path is relative to the `changes.json` file itself.

```
schema "apex-ui-diff/1" · version (algorithm; results recompute when it changes)
snapshot, base            candidate / baseline name (snapshot id or dir name)
baseline_path, candidate_path   absolute manifest paths (agent mode; null for site snapshots)
threshold 30, min_neighbors 4, max_pct 0.1, unstable_screens [..]   the noise rule used
counts {changed, unchanged, added, removed, unstable}   cells; screens_changed: distinct screen ids changed
contact "contact.webp" | null
rows[]  one per cell, biggest pct first:
  key "<screen id>|<form>|<profile>", id, screen, label, area, form (portrait|landscape|desktop|ipadportrait|ipadlandscape), profile (default|bryce|light)
  status changed | unchanged | added | removed | unstable (3D-canvas screen that differs; never "changed")
  pct      % of pixels counted as changed (after the fringe filter); raw_pct before it
  size [w, h] compared size; resized true if the size changed; res full|thumb; note (e.g. "compared at thumbnail size")
  boxes [[x, y, w, h], ..]  changed regions in px of `size`, largest first (max 12)
  before, after, heat       image paths (changed rows; added/removed rows carry after/before when already stored)
  crops [..]                before|after side-by-side crops of the 3 largest regions (changed rows)
```

Other inputs the digest uses or points at:

- Deterministic race HUD (`scripts/capture/hud.mjs`): screens `hudmock-<set>-<cam>` (f1-game hud-mock, 5 cameras, default+bryce, landscape+desktop+both iPad forms; no phone portrait). It has no race behind it (black, by design). For the HUD over a real race use `hudtouch`, `hudbuttons`, `hudmanual` and `pause` (posed race frame, on the unstable list); `hud`/`hudpause` are SurveyHud fakes with no race.
- UI lint (`lint.json`): layout findings; the digest attaches them under `screens.<id>.lint`. Check a capture with `scripts/agent/ui-lint.py` (rows above).
- Candidate capture: `candidates/<id>/` from an f1-game branch, PR head or working tree (see "Candidate capture" below).

## Reference: digest files

`site/snapshots/<id>/digest/` (rebuild all with `python3 scripts/site/review-digest.py --all`) compares each image with
the baseline's image of the same screen and cell. Bryce: **What Changed (Review Digest)** on the landing page.

- `digest.md`: a headline ("8 of 63 screens changed vs ... (+3 unstable, likely 3D noise); biggest: ..."), the
  biggest changes, and the sheets per cell.
- `sheets/<profile>-<viewport>-<n>.webp`: 1179 px wide (iPhone width at 3x), up to 12 numbered screens per sheet.
  Order: stable changes (biggest % first), then unstable-screen changes (labelled "unstable"), then new
  screens. The changed region is outlined red. At most 3 sheets per cell; the rest are named in `not_on_sheets`.
- `digest.json` `screens.<id>`: `status` (`new` / `changed` / `same`), `unstable` (reason, when the screen is in
  `config/capture.json` `unstable`: a 3D canvas that renders differently run to run, so its pixel change is
  usually noise), `lint`, `diff`. Per cell under `cells.<cell>`: `pct` (% pixels changed vs the baseline),
  `bbox` (changed region, fractions `[x0, y0, x1, y1]`), `url` / `prev_url` (full images on Pages),
  `hash` / `prev_hash` (sha256) and `default_vs_bryce_pct`. Also `removed.screens` and `cells_not_captured`.
  A renamed screen id shows as one gone and one new.
- `all.html` + `sheets/all-<profile>-<viewport>-<n>.webp` (#74): **every** screen of the snapshot, not just the
  changed ones, in catalog order with labels (5 per row in portrait, 4 in iPad portrait, 3 otherwise; ~150 KB per sheet). Linked from
  the gallery (▦ button) and the landing page's More tools. `digest.json` `all_sheets` lists them.
- `digest.json` `aliases` (config/screen-aliases.json pairs measured per cell), `suspected_duplicates` (a cheap
  scan for screen pairs that are near-identical in most cells) and `not_applicable` (cells not shot by design:
  hud-mock has no phone-portrait layout (the iPad forms have HUD mocks in both orientations); archive recipes with `only`, e.g. steerphone on touch and phonepad on desktop;
  `scripts/site/screen_meta.py`). `screens.<id>.duplicate_of` / `alias_kind` mark the near-duplicates.
- Add the extras to an existing digest without re-measuring against a (maybe pruned) baseline:
  `python3 scripts/site/review-digest.py <id> --extras-only`.
- Crop: `python3 scripts/agent/review-crop.py <id> <screen> <cell> --box 0.6,0.4,1,1 --scale 2 --out crop.png`
  (`--box` takes `bbox` as is; stored images are full size, at most 2560 px on the longest side). Without a checkout, download
  `url` and crop it with Pillow: `im.crop((x0*W, y0*H, x1*W, y1*H))`.

## Reference: filing a finding

One issue per problem in this repo, with the label `review-flag`. Search first and comment on an open issue for the same screen
instead of filing a duplicate:
`gh api -X GET search/issues -f q='repo:brycejmurrin/f1-game-ui-archive label:review-flag <screen>'`

`scripts/agent/flag-screen.py` (in the table above) writes the issue in the review page's template; or file it by hand:

```bash
gh api repos/brycejmurrin/f1-game-ui-archive/issues -f title="review-flag: <screen> <cell>: <what is wrong>" \
  -f body="Snapshot or candidate <id> (f1-game <short sha or branch>) · screen <screen> · cell <cell> · bbox <x0,y0,x1,y1>
Image: <url> (baseline: <prev_url>) · digest: <digest url or path>
What is wrong / expected: ...
Since: first seen in <id> (changed <pct>% vs <baseline id>)" -f 'labels[]=review-flag'
```

Flag real UI defects: clipped or overlapping text, unreadable contrast, a wrong screen, a broken layout, or a
regression vs the baseline. Don't flag 3D-scene noise (unstable screens, or a red box spanning the background).

## Candidate capture (try a UI design idea before it ships)

`scripts/capture/capture-candidate.mjs` captures an **unshipped** f1-game UI through the same path as the scheduled snapshots (`capture.mjs` with `config/capture.json`, then `publish.py --candidate`) and compares it with the baseline snapshot (default: `state/last-capture.json`).

| Want | Command |
| --- | --- |
| Capture your f1-game working tree (uncommitted edits count) | `node scripts/capture/capture-candidate.mjs --f1-game ../f1-game` |
| Capture a branch, PR number or SHA (read-only clone into `.candidate-src/`) | `node scripts/capture/capture-candidate.mjs --ref 13801` |
| Choose screens | `--screens title,settings` · `--screens all` · default `changed`: only screens whose files changed vs the baseline's f1-game SHA (detector path rules + `plan.mjs`) |
| Choose cells | `--cells default/landscape,desktop` (profile/form, form, profile or viewport name) |
| See the plan without a browser | `--dry-run` |
| Publish to the site (`site/candidates/<id>/`, kept out of snapshot history, the index and state) | `--publish`, or ask a session that may dispatch runs to start `capture-candidate.yml` with `ref` |

Output: `candidates/<id>/` (gitignored) with `meta.json` (a snapshot's `meta.json` plus `candidate: {ref, sha, dirty, base_snapshot, base_sha, changed_files, screen_selection}`), `compare/index.html`, `flow-map/`, `assets/` and the raw `capture/`. It then runs the review tools above against the baseline (`ui-lint.py --baseline <id> --candidate <dir>`, `build-snapshot-diff.py --candidate <dir> --baseline <id>`, and `review-compare.py <id> <dir> --digest`, written to `<dir>/review/`). The candidate's lint page counts findings as new against the baseline snapshot. When a new snapshot replaces the baseline while `capture-candidate.yml` runs, the publish job compares with the current snapshot instead: `base_snapshot` names the one used, `planned_base: {id, sha}` the one that `changed_files` and the screen selection were measured against, and the run log and the `changes/` page say so (#205). Lint crops and compare images stay in the candidate's own `assets/`. Exit 6: partial capture (still written and recorded).
