#!/usr/bin/env python3
"""Turn a capture.mjs output dir into an archive snapshot (issue #5, section 6).

  python3 scripts/publish/publish.py CAPTURE_DIR --f1-game F1_GAME_DIR [--plan plan.json] [--site site]
  (or --commit-subject S --commit-time UNIX instead of --f1-game: candidate publish job, no f1-game tree)

Writes site/snapshots/<YYYY-MM-DD PT>-<shortsha>/{compare/index.html, flow-map/ui-flow-map.{json,mmd,svg,html,png},
meta.json, dom/index.json}, stores images once in site/assets/<sha256>.webp (build-compare-site.py --asset-store)
and DOM outlines once in site/assets/<sha256>.json (dom/index.json: screens.<id>.cells["<profile>/<form>"].path),
updates state/last-capture.json (and state/shot-times.json from merge.mjs), folds the snapshot into the per-screen
history ledger state/screen-ledger.json (scripts/site/screen_history.py, #129 W7) and rebuilds the landing pages. Never deletes anything.
Prints the snapshot id on stdout.

Selective captures (capture.mjs --plan, #5 section 5): every screen capture.json lists under
selection.reused is filled from the previous snapshot (selection.reuse_from): its compare entries
point at the same content-addressed site/assets/ images, so the new snapshot still shows the full
set without re-shooting. state/last-capture.json records the run's plan mode and PT day; only a
full run moves last_full_pt_day, which plan.mjs's daily safety net reads.

Stale cells (scripts/capture/carry.mjs, config/capture.json carry_forward): capture.json `stale` lists cells a
shoot job's watchdog cut (a desktop 3D cell stuck in SwiftShader) after its retries. A cut half of the compared pair
(default or bryce) carries the whole compare entry (screen x form: the pair and its light variant) from the previous
snapshot (state's snapshot_id) and drops the fresh images of that screen x form, so a pair's diff is never of two
builds. A cut lane variant (the light theme) whose pair was shot carries only that image into the fresh entry (run
50920408392: 16 light cells cut cost 32 fresh pair images and 34 stale entries). Either way the entry is marked
`stale` {from, cells, reasons, profiles} (`profiles`: the images carried, `cells`: the cells cut); meta.json records
capture.stale and stats.stale_cells. More stale cells than the cap (min(max_cells, max_pct % of shot + stale cells),
counted in cells cut), or carry_forward off: not published. A cut cell the previous snapshot has no image for (a
screen or variant new at this SHA; run 50955881798: garagelivery-body bryce/desktop) cannot be carried: it is published
as `not_captured` instead (a ::warning, meta.json capture.not_captured and stats.not_captured_cells, latest/index.json
not_captured with its reason, the closing comment), still counted against the cap, and re-shot by the next capture
(selectScreens finds no previous pair). A previous image missing from the asset store still refuses the publish.

Idempotent per SHA (#33): when state/last-capture.json already names this SHA, or a
site/snapshots/*-<shortsha> dir exists, it prints that snapshot id, writes nothing and
exits 0, so a re-run or a queued duplicate never mints a second snapshot for one SHA.
--recapture (force_capture) skips that check: a deliberate re-capture of an archived SHA
gets <id>-r2, -r3, ... (#49) instead of being dropped.

Candidate mode (scripts/capture/capture-candidate.mjs): --candidate FILE (JSON {id, ref, sha, dirty, base_snapshot, ...})
writes the same meta.json shape plus a `candidate` block into --out (default <site>/candidates/<id>), with
images in --asset-store/--asset-url; it never touches state/last-capture.json or the landing pages, never
reuses screens from a snapshot, and records a partial capture instead of refusing it (an unshipped design
idea is still worth looking at).
"""
import argparse, datetime, glob, hashlib, importlib.util, json, os, re, shutil, subprocess, sys
from zoneinfo import ZoneInfo

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.abspath(os.path.join(HERE, "..", ".."))
PT = ZoneInfo("America/Los_Angeles")
ASSET_SRC_RE = re.compile(r"^\.\./\.\./\.\./assets/[0-9a-f]{64}\.webp$")  # capture.mjs ASSET_SRC_RE
DATA_RE = re.compile(r'(<script id="apex-data" type="application/json">)(.*?)(</script>)', re.S)
DAY_RE = re.compile(r"^\d{4}-\d{2}-\d{2}$")


def load_script(name):
    spec = importlib.util.spec_from_file_location(name.replace("-", "_"), os.path.join(ROOT, "scripts", "site", name + ".py"))
    m = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(m)
    return m


def read_compare(path):
    m = DATA_RE.search(open(path, encoding="utf-8").read())
    if not m:
        raise ValueError(f"{path}: no apex-data block")
    return json.loads(m.group(2))


def carried_entries(site, sid, screens):
    """The previous snapshot's pair entries for `screens`, each image checked in the asset store."""
    comp = os.path.join(site, "snapshots", sid, "compare")
    data = read_compare(os.path.join(comp, "index.html"))
    want = set(screens)
    out = [e for e in data.get("pairs", []) if e.get("screen") in want]
    for e in out:
        for k, src in (e.get("src") or {}).items():
            if not ASSET_SRC_RE.match(src or "") or not os.path.isfile(os.path.normpath(os.path.join(comp, src))):
                raise SystemExit(f"reused screen {e['screen']}: {k} image {src} is not in {site}/assets; not publishing")
    got = {e["screen"] for e in out}
    if want - got:
        raise SystemExit(f"previous snapshot {sid} has no entries for reused screen(s) {sorted(want - got)}; not publishing")
    return data, out


def unaccounted_cuts(cap, cfg):
    """Watchdog-cut cells (carry_forward.reasons) the capture neither shot nor listed as stale: merge.mjs `unaccounted`
    and recipe-screen errors (extra_screens.errors). Run 50730289410 published without 4 desktop images this way,
    none marked stale; the carry (carry.mjs splitCarryAll) must take them, so publish refuses instead of dropping them."""
    reasons = [re.compile(r) for r in ((cfg.get("carry_forward") or {}).get("reasons") or ["^watchdog: "])]
    xs = cap.get("extra_screens") or {}
    out, seen = [], set()
    for c in list(cap.get("unaccounted") or []) + list(xs.get("errors") or []):
        if not isinstance(c, dict) or not any(r.search(str(c.get("reason") or "")) for r in reasons):
            continue
        k = (c.get("screen"), c.get("profile"), c.get("form"))
        if k not in seen:
            seen.add(k)
            out.append(c)
    return out


def carry_limit(cfg, shots, stale):
    """The run-wide stale-cell cap (carry.mjs): min(max_cells, max_pct % of shot + stale cells), at least 1; 0 when off."""
    c = (cfg or {}).get("carry_forward") or {}
    if c.get("enabled") is not True:
        return 0
    return min(int(c.get("max_cells", 20)), max(1, int(float(c.get("max_pct", 2)) / 100 * (shots + stale))))


def foreign_stale(stale, cfg):
    """Stale cells whose reason carry.mjs does not allow (carry_forward.reasons / timeout_reasons). The parts come from
    jobs that ran f1-game's code, so publish checks the rule itself instead of trusting their `stale` list."""
    c = (cfg or {}).get("carry_forward") or {}
    ok = [re.compile(r) for r in list(c.get("reasons") or ["^watchdog: "]) + list(c.get("timeout_reasons") or [])]
    return [s for s in stale if not any(r.search(str(s.get("reason") or "")) for r in ok)]


def degraded_record(site, prev_sid, stale, uncaptured, cfg, limit):
    """meta.json capture.degraded: every cell not shot at this SHA, `carried` (the image is `from` an earlier snapshot)
    or `missing` (no image at all), with `in_a_row`: how many published snapshots in a row, this one included, it has
    been carried or missing. A previous snapshot from before this record counts as one. None when nothing was lost."""
    if not stale and not uncaptured:
        return None
    try:
        with open(os.path.join(site, "snapshots", prev_sid or "", "meta.json")) as f:
            before = json.load(f).get("capture") or {}
    except (OSError, ValueError):
        before = {}
    prev = (before.get("degraded") or {}).get("cells")
    if prev is None:
        prev = list(before.get("stale") or []) + list(before.get("not_captured") or [])
    key = lambda c: (c.get("screen"), c.get("profile"), c.get("form"))  # noqa: E731
    runs = {key(c): int(c.get("in_a_row") or 1) for c in prev if isinstance(c, dict)}
    cells = [{**{k: c.get(k) for k in ("screen", "profile", "form")}, "state": state, "from": c.get("from"),
              "reason": str(c.get("reason") or "")[:300], "in_a_row": runs.get(key(c), 0) + 1}
             for state, group in (("carried", stale), ("missing", uncaptured)) for c in group]
    after = int(((cfg or {}).get("carry_forward") or {}).get("report_after", 3))
    return {"limit": limit, "report_after": after, "cells": cells}


PAIR = ("default", "bryce")  # build-compare-site PROFILES: the compared pair; lane profiles ride on it as variants


def image_profiles(e):
    """The profiles a compare entry has an image (or a single's thumbnail) of."""
    return sorted({k[:-5] if k.endswith("Thumb") else k for k in (e.get("src") or {})})


def whole_carry(e):
    """True when a stale entry is the previous snapshot's whole entry (a pair half was cut), not single images
    spliced into this run's fresh entry (only lane-variant cells were cut)."""
    return set((e.get("stale") or {}).get("profiles") or ()) >= set(image_profiles(e))


def stale_entries(site, sid, stale, capture=None):
    """The previous snapshot's compare entries (pairs or singles) for the stale cells' screen x form, each image
    checked in the asset store and marked stale {from, cells, reasons, profiles}. `from` is the snapshot that shot
    the image: an entry that was already stale keeps its own `from`. `profiles` are the images carried: every image
    of the entry when a pair half (PAIR) was cut, or no fresh pair half was shot in `capture`; only the cut lane
    variants (light) when the fresh pair was shot, so splice_cells keeps it. Returns (entries, not_captured): the cut
    cells the previous snapshot has no image for (a new screen or variant) are not carried; they are returned so the
    caller publishes them as declared not-captured cells. Exits (not publishing) when there is no previous snapshot,
    or a previous image is not in the asset store."""
    if not sid or not re.match(r"^[\w.-]+$", sid):
        raise SystemExit(f"{len(stale)} stale cell(s) but no previous snapshot to carry them from; not publishing")
    comp = os.path.join(site, "snapshots", sid, "compare")
    try:
        data = read_compare(os.path.join(comp, "index.html"))
    except (OSError, ValueError) as err:
        raise SystemExit(f"stale cells: previous snapshot {sid} has no readable compare page ({err}); not publishing")
    by_id = {e.get("id"): e for e in data.get("pairs", []) + data.get("singles", [])}
    want = {}
    for c in stale:
        want.setdefault(f"{c['screen']}__{c['form']}", []).append(c)
    out, uncaptured = [], []
    for key, cells in sorted(want.items()):
        e = by_id.get(key)
        have = image_profiles(e) if e is not None else []
        new = [c for c in cells if c["profile"] not in have]
        if new:  # nothing to carry: a cell new at this SHA (run 50955881798), declared not captured
            uncaptured.extend({**{k: c.get(k) for k in ("screen", "profile", "form", "reason")},
                               "why": f"{'cut by the watchdog' if str(c.get('reason') or '').startswith('watchdog: ') else 'timed out'}; previous snapshot {sid} has no image to carry"} for c in new)
            cells = [c for c in cells if c["profile"] in have]
            if not cells:
                continue
        for k, src in (e.get("src") or {}).items():
            if not ASSET_SRC_RE.match(src or "") or not os.path.isfile(os.path.normpath(os.path.join(comp, src))):
                raise SystemExit(f"stale cell {key}: {k} image {src} is not in {site}/assets; not publishing")
        cut = sorted({c["profile"] for c in cells})
        pair = [p for p in PAIR if p in have]
        screen, form = key.split("__", 1)
        splice = capture is not None and pair and not any(p in PAIR for p in cut) and all(
            os.path.isfile(os.path.join(capture, "images", p, form, screen + ".png")) for p in pair)
        carry = cut if splice else have
        was = e.get("stale") or {}  # already stale there: its carried images keep their own `from`
        was_from = was.get("from") if set(carry) & set(was.get("profiles") or have) else None
        e = dict(e)
        e["stale"] = {"from": was_from or sid, "cells": cut,
                      "reasons": {c["profile"]: str(c.get("reason") or "")[:300] for c in cells},
                      "profiles": carry}
        out.append(e)
    return out, uncaptured


def splice_cells(data, entries):
    """Put the carried lane-variant images of the not-whole stale entries into this run's fresh entries (same id),
    marked stale; the fresh pair (and its diff) stays. Exits (not publishing) when the fresh entry is missing."""
    by_id = {e["id"]: e for e in data.get("pairs", []) + data.get("singles", [])}
    for prev in entries:
        e = by_id.get(prev["id"])
        if e is None:
            raise SystemExit(f"stale cell {prev['id']}: no fresh entry to carry {', '.join(prev['stale']['profiles'])} into; not publishing")
        for p in prev["stale"]["profiles"]:
            for field, keys in (("src", (p, p + "Thumb")), ("img", (p, p + "Thumb")), ("bytes", (p, p + "Thumb")),
                                ("native", (p,)), ("sources", (p,))):
                for k in keys:
                    if k in (prev.get(field) or {}):
                        e.setdefault(field, {})[k] = prev[field][k]
            if p not in PAIR and p not in e.setdefault("variants", []):
                e["variants"].append(p)
        e["stale"] = prev["stale"]
    return data


def drop_fresh(capture, entries):
    """Remove this run's images and DOM outlines of the stale entries' screen x form: every profile for a whole
    carry, so build-compare-site neither builds a pair nor a single of the half that did shoot; only the carried
    profiles for a spliced one."""
    n = 0
    for e in entries:
        profs = ["*"] if whole_carry(e) else e["stale"]["profiles"]
        for sub in ("images", "dom"):
            for p in [f for prof in profs for f in glob.glob(os.path.join(capture, sub, prof, e["viewport"], e["screen"] + (".png" if sub == "images" else ".json")))]:
                os.remove(p)
                n += 1
    return n


def merge_compare(data, carried, order, vps, stale=()):
    """Add carried pair entries (and stale pair or single entries) to a compare data doc; re-rank and recompute the summary."""
    rank = {s: i for i, s in enumerate(order)}
    vp_rank = {v: i for i, v in enumerate(vps)}
    over = {c["id"] for c in list(carried) + list(stale)}
    pairs = [e for e in data.get("pairs", []) if e["id"] not in over] + [dict(c) for c in carried] \
        + [dict(c) for c in stale if not c.get("single")]
    singles = [e for e in data.get("singles", []) if e["id"] not in over] + [dict(c) for c in stale if c.get("single")]
    singles.sort(key=lambda e: (rank.get(e["screen"], len(order)), vp_rank.get(e["viewport"], 99)))
    for e in pairs + singles:
        e["order"] = rank.get(e["screen"], len(order))
    pairs.sort(key=lambda e: (e["order"], vp_rank.get(e["viewport"], 99)))
    for i, e in enumerate(pairs):
        e["playIndex"] = i
    changed = [e for e in pairs if not e.get("identical")]
    s = dict(data.get("summary", {}))
    s.update({
        "pairs": len(pairs), "pairsByViewport": {v: sum(1 for e in pairs if e["viewport"] == v) for v in vps},
        "changedPairs": len(changed), "identicalPairs": len(pairs) - len(changed),
        "bryceShapedPairs": sum(1 for e in pairs if e.get("bryceShaped")),
        "alignedPairs": [e["id"] for e in pairs if e.get("align")],
        "reusedPairs": len(carried),
        "singleProfile": len(singles),
        "stalePairs": sum(1 for e in pairs if e.get("stale")),
        "staleCells": sum(len((e.get("stale") or {}).get("cells") or []) for e in pairs + singles),
    })
    data = dict(data, pairs=pairs, singles=singles, summary=s)
    return data


def step(label, since):
    """Log how long a publish sub-step took (the publish job's log shows where its minutes go, #77)."""
    now = datetime.datetime.now().timestamp()
    print(f"publish: {label} {now - since:.1f}s", file=sys.stderr)
    return now


def git(d, *a):
    return subprocess.run(["git", "-C", d, *a], capture_output=True, text=True, check=True).stdout.strip()


def snapshot_id(site, day, short):
    """<PT day>-<short sha>; a re-capture of the same SHA on the same PT day (force_capture) gets
    -r2, -r3, ... instead of failing after the whole capture. Never overwrites a snapshot."""
    base = f"{day}-{short}"
    sid, n = base, 2
    while os.path.exists(os.path.join(site, "snapshots", sid)):
        sid, n = f"{base}-r{n}", n + 1
    return sid


def pt_label(dt):
    return dt.astimezone(PT).strftime("%a %b %-d, %Y, %-I:%M %p PT")


def existing_snapshot(site, state_path, sha):
    """The snapshot id already published for `sha`, or None.

    When a snapshot dir for `sha` exists but the state names another SHA (it was rolled back,
    e.g. by a late re-run of an older capture), the state is pointed back at that snapshot, so
    the detector stops re-capturing an archived SHA on every run (#57)."""
    state = {}
    try:
        with open(state_path) as f:
            state = json.load(f)
        if state.get("last_captured_sha") == sha and state.get("snapshot_id"):
            return state["snapshot_id"]
    except (OSError, ValueError):
        pass
    hits = sorted(os.path.basename(d) for d in glob.glob(os.path.join(site, "snapshots", f"*-{sha[:10]}")) if os.path.isdir(d))
    if not hits:
        return None
    sid = hits[-1]
    try:
        with open(os.path.join(site, "snapshots", sid, "meta.json")) as f:
            stats = json.load(f).get("stats")
    except (OSError, ValueError):
        stats = None
    print(f"publish: state named {str(state.get('last_captured_sha'))[:10]}; repointing it at {sid}", file=sys.stderr)
    state.update({"last_captured_sha": sha, "short_sha": sha[:10], "snapshot_id": sid})
    if stats is not None:
        state["stats"] = stats
    with open(state_path, "w") as f:
        json.dump(state, f, indent=2)
        f.write("\n")
    return sid


DOM_INDEX = os.path.join("dom", "index.json")


def publish_dom(capture, snap, store, site, reused=(), reuse_from=None, stale=(), stale_from=None):
    """DOM outlines (capture.mjs <capture>/dom/<profile>/<form>/<screen>.json, dom.mjs) -> <store>/<sha256>.json,
    indexed in <snap>/dom/index.json. A reused screen keeps the previous snapshot's entries when their asset
    is still in the store. Returns the index doc, or None when there is nothing to index."""
    cells, root = {}, os.path.join(capture, "dom")
    rel_store = os.path.relpath(store, site).replace(os.sep, "/")
    for path in sorted(glob.glob(os.path.join(root, "*", "*", "*.json"))):
        profile, form = os.path.relpath(path, root).split(os.sep)[:2]
        screen = os.path.basename(path)[:-5]
        with open(path, "rb") as f:
            raw = f.read()
        try:
            doc = json.loads(raw)
        except ValueError:
            continue
        name = cas_put(store, raw)
        cells.setdefault(screen, {})[f"{profile}/{form}"] = {
            "sha256": name[:64], "path": f"{rel_store}/{name}", "bytes": len(raw),
            "nodes": len(doc.get("nodes") or []), **({"truncated": doc["truncated"]} if doc.get("truncated") else {})}
    carried = 0
    if reused and reuse_from:
        try:
            with open(os.path.join(site, "snapshots", reuse_from, DOM_INDEX)) as f:
                prev = json.load(f).get("screens", {})
        except (OSError, ValueError):
            prev = {}
        for screen in reused:
            for cell, e in (prev.get(screen) or {}).get("cells", {}).items():
                if screen not in cells or cell not in cells[screen]:
                    if os.path.isfile(os.path.join(store, e["sha256"] + ".json")):
                        cells.setdefault(screen, {})[cell] = e
                        carried += 1
    if stale and stale_from:  # stale screen x form (carry.mjs): the previous snapshot's outlines, as for its images
        try:
            with open(os.path.join(site, "snapshots", stale_from, DOM_INDEX)) as f:
                prev = json.load(f).get("screens", {})
        except (OSError, ValueError):
            prev = {}
        for (screen, form), profs in (stale.items() if isinstance(stale, dict) else ((k, None) for k in stale)):
            for cell, e in (prev.get(screen) or {}).get("cells", {}).items():
                prof, _, cform = cell.partition("/")
                if cform == form and (profs is None or prof in profs) and os.path.isfile(os.path.join(store, e["sha256"] + ".json")):
                    cells.setdefault(screen, {})[cell] = e
                    carried += 1
    if not cells:
        return None
    idx = {"version": 1, "format": "scripts/capture/dom.mjs (v1 outline: nodes with box, vis, role, name, text, id, state)",
           "url_base": "site root (https://brycejmurrin.github.io/f1-game-ui-archive/)",
           "cells": sum(len(v) for v in cells.values()), "carried": carried,
           "screens": {k: {"cells": dict(sorted(v.items()))} for k, v in sorted(cells.items())}}
    os.makedirs(os.path.join(snap, "dom"), exist_ok=True)
    with open(os.path.join(snap, DOM_INDEX), "w") as f:
        json.dump(idx, f, indent=1)
        f.write("\n")
    return idx


def cas_put(store, data, ext=".json"):
    """build-compare-site.py cas_put: bytes stored once as <store>/<sha256><ext>."""
    name = hashlib.sha256(data).hexdigest() + ext
    path = os.path.join(store, name)
    if not os.path.exists(path):
        os.makedirs(store, exist_ok=True)
        with open(path + ".tmp", "wb") as f:
            f.write(data)
        os.replace(path + ".tmp", path)
    return name


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("capture")
    ap.add_argument("--f1-game", default=None, help="f1-game checkout at the captured SHA (commit subject/date via git)")
    ap.add_argument("--commit-subject", default=None, help="instead of --f1-game: the commit subject (candidate publish job, #37)")
    ap.add_argument("--commit-time", type=int, default=None, help="instead of --f1-game: the commit time, Unix seconds")
    ap.add_argument("--plan", default=None)
    ap.add_argument("--site", default=os.path.join(ROOT, "site"))
    ap.add_argument("--state", default=os.path.join(ROOT, "state", "last-capture.json"))
    ap.add_argument("--deploy-branch", default="claude/f1-game-project-26h3ng")
    ap.add_argument("--recapture", action="store_true",
                    help="force_capture: publish even if the SHA is already archived (as <id>-rN)")
    ap.add_argument("--candidate", default=None, help="candidate JSON (capture-candidate.mjs); see the docstring")
    ap.add_argument("--out", default=None, help="candidate mode: output dir (default <site>/candidates/<id>)")
    ap.add_argument("--asset-store", default=None, help="default <site>/assets")
    ap.add_argument("--asset-url", default="../../../assets/", help="asset store URL as seen from <out>/compare/")
    args = ap.parse_args()
    if not args.f1_game and (args.commit_subject is None or args.commit_time is None):
        ap.error("give --f1-game, or both --commit-subject and --commit-time")
    cand = json.load(open(args.candidate)) if args.candidate else None

    cap = json.load(open(os.path.join(args.capture, "capture.json")))
    # capture.mjs already exits non-zero on a partial gallery; never publish one as complete.
    if not cand and (cap.get("layout_audit_exit", 0) != 0 or cap.get("skipped")):
        sys.exit(f"partial capture (layout-audit exit {cap.get('layout_audit_exit')}, "
                 f"{len(cap.get('skipped') or [])} cell(s) skipped): not publishing, state unchanged")
    stale = [] if cand else [c for c in (cap.get("stale") or []) if isinstance(c, dict)]
    try:
        with open(os.path.join(ROOT, "config", "capture.json")) as f:
            ccfg = json.load(f)
    except (OSError, ValueError):
        ccfg = {}
    if not cand:
        lost = unaccounted_cuts(cap, ccfg)
        if lost:
            sys.exit(f"{len(lost)} watchdog-cut cell(s) neither shot nor carried forward as stale ("
                     + ", ".join(f"{c.get('screen')} {c.get('profile')}/{c.get('form')}" for c in lost)
                     + "): publishing would drop them silently; not publishing, state unchanged")
        for c in (cap.get("unaccounted") or []):
            if isinstance(c, dict):
                print(f"::warning title=Planned cell neither shot, stale nor declared::{c.get('screen')} {c.get('profile')}/{c.get('form')}"
                      f" ({c.get('reason') or 'no image, named by no list'})", file=sys.stderr)
    limit = carry_limit(ccfg, cap.get("shots") or 0, len(stale))
    if stale:
        foreign = foreign_stale(stale, ccfg)
        if foreign:
            sys.exit(f"{len(foreign)} stale cell(s) are not watchdog cuts or timeouts ("
                     + ", ".join(f"{c.get('screen')} {c.get('profile')}/{c.get('form')}: {c.get('reason')}" for c in foreign[:5])
                     + "): not publishing, state unchanged")
        if len(stale) > limit:
            sys.exit(f"{len(stale)} stale (cut or timed-out) cell(s), over the carry-forward cap {limit} "
                     f"(config/capture.json carry_forward): not publishing, state unchanged")
    sha = cap["sha"]
    short = sha[:10]
    # A candidate is often the archived SHA plus uncommitted edits: never short-circuit it.
    done = None if (cand or args.recapture) else existing_snapshot(args.site, args.state, sha)
    if done:
        print(f"publish: {short} is already published as {done}; nothing to do", file=sys.stderr)
        print(done)
        return
    if args.f1_game:
        subject = git(args.f1_game, "log", "-1", "--format=%s")
        commit_ts = int(git(args.f1_game, "log", "-1", "--format=%ct"))
    else:  # the candidate publish job has no f1-game tree (#37): the capture job recorded these
        subject, commit_ts = args.commit_subject, args.commit_time
    commit_utc = datetime.datetime.fromtimestamp(commit_ts, datetime.timezone.utc)
    now = datetime.datetime.now(datetime.timezone.utc)
    if cand:
        sid = cand["id"]
        snap = args.out or os.path.join(args.site, "candidates", sid)
        if os.path.exists(os.path.join(snap, "meta.json")) or os.path.exists(os.path.join(snap, "compare")):
            sys.exit(f"candidate {sid} already exists; not overwriting")
        if not cap["shots"]:
            sys.exit(f"candidate {sid}: capture produced no shots; nothing to publish")
    else:
        sid = snapshot_id(args.site, f"{now.astimezone(PT):%Y-%m-%d}", short)
        snap = os.path.join(args.site, "snapshots", sid)
    sel = {} if cand else (cap.get("selection") or {})
    reused = list(sel.get("reused") or [])
    prev_data, carried = carried_entries(args.site, sel.get("reuse_from") or "", reused) if reused else (None, [])
    stale_from = None
    if stale:
        try:
            with open(args.state) as f:
                stale_from = json.load(f).get("snapshot_id")
        except (OSError, ValueError):
            stale_from = None
    staled, uncaptured = stale_entries(args.site, stale_from, stale, args.capture) if stale else ([], [])
    for c in uncaptured:  # never silent: the snapshot lacks these cells, and says so everywhere
        print(f"::warning title=Cell not captured (no previous image)::{c['screen']} {c['profile']}/{c['form']}"
              f" ({c.get('reason') or ''}): {c['why']}; publishing without it (counted against the carry-forward cap)", file=sys.stderr)
    if uncaptured:
        gone = {(c["screen"], c["profile"], c["form"]) for c in uncaptured}
        stale = [c for c in stale if (c.get("screen"), c.get("profile"), c.get("form")) not in gone]
    for c in stale:  # the snapshot that shot the image, not the one it was carried through
        c["from"] = next((e["stale"]["from"] for e in staled if e["screen"] == c.get("screen") and e["viewport"] == c.get("form")), stale_from)
    degraded = degraded_record(args.site, stale_from, stale, uncaptured, ccfg, limit)
    for c in (degraded or {}).get("cells", []):
        if c["in_a_row"] >= degraded["report_after"]:
            print(f"::warning title=Cell not shot in {c['in_a_row']} snapshots in a row::{c['screen']} {c['profile']}/{c['form']}"
                  f" ({c['state']}; {c['reason']}): the screen may be broken", file=sys.stderr)
    whole = [e for e in staled if whole_carry(e)]
    spliced = [e for e in staled if not whole_carry(e)]
    if staled:
        print(f"publish: carrying {len(stale)} stale cell(s) from {stale_from}: {len(whole)} whole entr{'y' if len(whole) == 1 else 'ies'} "
              f"(a pair half cut), {sum(len(e['stale']['profiles']) for e in spliced)} single image(s) into {len(spliced)} fresh "
              f"entr{'y' if len(spliced) == 1 else 'ies'} (dropped {drop_fresh(args.capture, staled)} fresh file(s))", file=sys.stderr)
    # The cap always allows one lost cell, even when it is all the run planned (#191). Such a snapshot would hold only
    # earlier images under a new SHA. A run that shot nothing because every screen was reused has no lost cell.
    if (stale or uncaptured) and not glob.glob(os.path.join(args.capture, "images", "*", "*", "*.png")):
        sys.exit(f"no new image: this run lost {len(stale) + len(uncaptured)} cell(s) and has no fresh image left to publish; "
                 "not publishing, state unchanged")
    bfm = load_script("build-flow-map")
    for e in carried + staled:  # areas follow config/flow-areas.json now, not the previous snapshot's names
        e["area"] = bfm.area_for(e["screen"])
    order = cap.get("catalog") or cap.get("screens") or []
    base_flow = json.load(open(os.path.join(args.capture, "ui-flow-map.json")))
    if carried or staled:  # reused (and stale) screens join the flow map with the previous snapshot's label and area
        have = {n["id"] for n in base_flow["nodes"]}
        for e in carried + staled:
            if e["screen"] not in have:
                base_flow["nodes"].append({"id": e["screen"], "label": e.get("label") or e["screen"],
                                           "category": e.get("area") or bfm.area_for(e["screen"]), "bryceShaped": bool(e.get("bryceShaped"))})
                have.add(e["screen"])
        rank = {sid_: i for i, sid_ in enumerate(order)}
        base_flow["nodes"].sort(key=lambda n: rank.get(n["id"], len(order)))
    comp = os.path.join(snap, "compare")
    os.makedirs(comp)
    t = datetime.datetime.now().timestamp()
    bcs = load_script("build-compare-site")
    if cap["shots"]:
        manifest = os.path.join(args.capture, "compare-manifest.json")
        flow_in = os.path.join(args.capture, "ui-flow-map.publish.json")
        with open(flow_in, "w") as f:
            json.dump(base_flow, f)
        subprocess.run([sys.executable, os.path.join(ROOT, "scripts", "site", "build-compare-site.py"),
                        "--gallery", args.capture, "--flowmap", flow_in,
                        "--mode", "linked", "--linked-dir", comp, "--manifest", manifest,
                        "--asset-store", args.asset_store or os.path.join(args.site, "assets"), "--asset-url", args.asset_url],
                       check=True, stdout=subprocess.DEVNULL)
        data = read_compare(os.path.join(comp, "index.html"))
        t = step("compare site (build-compare-site.py)", t)
    else:  # every screen reused: the previous page's settings, none of its entries
        data = dict(prev_data, pairs=[], singles=[])
    if spliced:
        data = splice_cells(data, spliced)
    if carried or staled or degraded:
        data = merge_compare(data, carried, order, bcs.VPS, whole)
        if degraded:  # the page lists them above the images
            data["degraded"] = degraded["cells"]
        else:
            data.pop("degraded", None)
        meta_doc = {k: v for k, v in data.items() if k not in ("pairs", "singles", "linked")}
        meta_doc["build"] = cap.get("f1_game_build") or data.get("build")
        if not cap["shots"]:  # header time is this build's, not the previous page's
            meta_doc["generatedAt"] = now.isoformat(timespec="seconds")
            if hasattr(bcs, "format_pacific"):
                meta_doc["generatedAtPT"] = bcs.format_pacific(now)
        with open(os.path.join(comp, "index.html"), "w", encoding="utf-8") as f:
            f.write(bcs.render(meta_doc, data["pairs"], data.get("singles", []), True))
    # Same flow-map set as the seed snapshot: ui-flow-map.{json,mmd,svg,html,png} (pure Python, no browser).
    # node thumbnails + compare links from this snapshot's compare page (the 360px compare thumbs)
    flow = bfm.build(base_flow, args.capture, thumbs=bfm.compare_thumbs(os.path.join(comp, "index.html")))
    for n in flow["nodes"]:  # verifiedLive of a reused (or stale) screen: the forms its carried pairs cover
        vps = {e["viewport"] for e in carried + staled if e["screen"] == n["id"]}
        if vps:
            n["verifiedLive"] = [bfm.VP_LABEL[v] for v in bfm.VPS if v in vps or bfm.VP_LABEL[v] in n.get("verifiedLive", [])]
    flow["stats"]["verifiedLiveNodes"] = sum(1 for n in flow["nodes"] if n.get("verifiedLive"))
    flow["stats"]["notVerifiedLive"] = len(flow["nodes"]) - flow["stats"]["verifiedLiveNodes"]
    flow["stats"]["verifiedAllThreeViewports"] = sum(1 for n in flow["nodes"] if len(n.get("verifiedLive", [])) == 3)
    with open(os.devnull, "w") as devnull:
        out, sys.stdout = sys.stdout, devnull
        try:
            bfm.write_all(flow, os.path.join(snap, "flow-map"), png=True)
        finally:
            sys.stdout = out
    t = step("flow map", t)
    flow_files = {ext: f"flow-map/ui-flow-map.{ext}" for ext in ("html", "png", "webp", "svg", "json", "mmd")
                  if os.path.isfile(os.path.join(snap, "flow-map", f"ui-flow-map.{ext}"))}
    # UI lint (capture.mjs lint.json -> lint/ page, thumbnails, new vs previous snapshot). Best effort:
    # a lint failure never blocks publishing the screenshots.
    lint = None
    if os.path.isfile(os.path.join(args.capture, "lint.json")):
        lint_args = []
        if cand:  # thumbnails in the candidate's own store; "new" is measured against its baseline snapshot
            store = args.asset_store or os.path.join(args.site, "assets")
            base_lint = os.path.join(args.site, "snapshots", cand.get("base_snapshot") or "", "lint", "lint.json")
            lint_args = ["--asset-store", store, "--asset-url", os.path.relpath(store, os.path.join(snap, "lint")) + "/",
                         "--prev", base_lint if cand.get("base_snapshot") and os.path.isfile(base_lint) else ""]
        r = subprocess.run([sys.executable, os.path.join(ROOT, "scripts", "site", "build-lint-page.py"), "--lint", os.path.join(args.capture, "lint.json"),
                            "--images", args.capture, "--snapshot", snap, "--site", args.site, *lint_args], capture_output=True, text=True)
        t = step("lint page (build-lint-page.py)", t)
        if r.returncode == 0:
            lint = json.loads(r.stdout.strip().splitlines()[-1])
        else:
            print(f"publish: lint page failed, publishing without it:\n{r.stderr[-2000:]}", file=sys.stderr)

    # DOM / a11y outlines (#76, #77): content-addressed like the images; never blocks publishing.
    dom = None
    try:
        dom = publish_dom(args.capture, snap, args.asset_store or os.path.join(args.site, "assets"), args.site,
                          reused, sel.get("reuse_from"), stale={(e["screen"], e["viewport"]): (None if whole_carry(e) else set(e["stale"]["profiles"])) for e in staled},
                          stale_from=stale_from)
    except (OSError, ValueError, KeyError) as err:
        print(f"publish: DOM outlines failed, publishing without them: {err}", file=sys.stderr)

    s = data.get("summary", {})
    byvp = s.get("pairsByViewport", {})
    plan = None  # recorded only: a missing or truncated plan.json never blocks publishing
    if args.plan and os.path.isfile(args.plan):
        try:
            with open(args.plan) as f:
                plan = json.load(f)
        except ValueError as err:
            print(f"publish: ignoring unreadable plan {args.plan}: {err}", file=sys.stderr)
    stats = {
        "pairs": s.get("pairs", 0),
        "portrait_pairs": byvp.get("portrait", 0), "landscape_pairs": byvp.get("landscape", 0), "desktop_pairs": byvp.get("desktop", 0),
        "ipadportrait_pairs": byvp.get("ipadportrait", 0), "ipadlandscape_pairs": byvp.get("ipadlandscape", 0),
        "changed_pairs": s.get("changedPairs", 0), "identical_pairs": s.get("identicalPairs", 0),
        "bryce_shaped_pairs": s.get("bryceShapedPairs", 0),
        "total_screenshots": 2 * s.get("pairs", 0) + len(data.get("singles", [])),
        "shot_screenshots": cap["shots"], "reused_pairs": len(carried), "skipped_cells": len(cap["skipped"]),
        "stale_cells": len(stale),
        "not_captured_cells": len(uncaptured),
        "flow_nodes": len(flow["nodes"]), "flow_edges": len(flow["edges"]),
    }
    xs = cap.get("extra_screens")
    if xs:  # archive recipe screens (config/extra-screens.json): shot, and the ones whose recipe broke
        stats.update({"extra_screens": len(xs.get("shot") or []), "extra_screen_cells": xs.get("shot_cells", 0),
                      "extra_screens_broken": len({b["screen"] for b in xs.get("broken") or []})})
    if dom:
        stats["dom_cells"] = dom["cells"]
    if lint:
        stats.update({"lint_total": lint["total"], "lint_new": lint["new"], "lint_errors": lint["by_severity"]["error"]["total"]})
    # Plan mode + PT day for the daily safety net. No selection (no --plan) = everything shot = full.
    run_mode = "selective" if sel.get("mode") == "selective" else "full"
    run_day = sel.get("pt_day") if DAY_RE.match(str(sel.get("pt_day") or "")) else None
    if not run_day:
        try:
            run_day = f"{datetime.datetime.fromisoformat(cap['started_at'].replace('Z', '+00:00')).astimezone(PT):%Y-%m-%d}"
        except (KeyError, TypeError, ValueError):
            run_day = f"{now.astimezone(PT):%Y-%m-%d}"
    try:
        with open(args.state) as f:
            prev_state = json.load(f)
    except (OSError, ValueError):
        prev_state = {}
    prev_full = prev_state.get("last_full_pt_day")
    if not prev_full and "plan" not in prev_state:  # states from before this field: every run was full
        m = re.match(r"(\d{4}-\d{2}-\d{2})\b.*\bPT$", str(prev_state.get("captured_at_pt") or ""))
        prev_full = m and m.group(1)
    last_full = run_day if run_mode == "full" else prev_full
    meta = {
        "snapshot_id": sid, "source_repo": "brycejmurrin/f1-game", "deploy_branch": args.deploy_branch,
        "sha": sha, "short_sha": short, "commit_subject": subject,
        "commit_date_utc": commit_utc.strftime("%Y-%m-%dT%H:%M:%SZ"), "commit_date_pt": pt_label(commit_utc),
        "captured_at_pt": pt_label(now), "captured_at_utc": now.strftime("%Y-%m-%dT%H:%M:%S.%fZ"), "date_label": f"{now.astimezone(PT):%b %-d, %Y} PT",
        "backend": "three WebGL2", "backend_detail": "three WebGL2 (headless Chromium, software GL; in-repo capture)",
        # config/capture.json profiles (#129 W12: + light, a subset of screens and forms)
        "profiles": dict(load_script("screen_meta").PROFILE_LABEL),
        "live_url": "https://brycejmurrin.github.io/f1-game/",
        "compare": {"path": "compare/", "title": "Apex UI — Default vs Bryce's Settings", "image_format": "webp",
                    "asset_store": "../../assets/"},
        "flow_map": {"path": "flow-map/", **flow_files},
        **({"lint": {"path": "lint/", "summary": "lint/summary.json"}} if lint else {}),
        **({"dom": {"path": "dom/index.json", "cells": dom["cells"]}} if dom else {}),
        "stats": stats,
        "capture": {
            "tool": "scripts/capture/capture.mjs (f1-game tools/ui/layout-audit.mjs --gallery at this SHA)",
            "seconds": cap["seconds"], "cells": cap["cells"], "skipped": cap["skipped"],
            # watchdog-cut cells carried from a previous snapshot (carry.mjs): the compare entry is marked stale
            "stale": [{k: c.get(k) for k in ("screen", "profile", "form", "reason", "from")} for c in stale],
            "determinism": cap.get("determinism"), "plan": plan and {"mode": plan.get("mode"), "screens": len(plan.get("screens") or [])},
            "selection": {"mode": run_mode, "pt_day": run_day, "reuse_from": sel.get("reuse_from"),
                          "shot": len(cap.get("screens") or []), "reused": len(reused), "fallback": sel.get("fallback") or {}},
            "run_url": os.environ.get("CAPTURE_RUN_URL", ""),
            # recipe screens: shot, "recipe broken" (a game change to look at), n/a cells, errors
            **({"extra_screens": xs} if xs else {}),
            # watchdog-cut cells with no previous image to carry (a new screen or variant): published without them
            **({"not_captured": uncaptured} if uncaptured else {}),
            # both of the above in one list, with how many snapshots in a row each cell was lost (degraded_record)
            **({"degraded": degraded} if degraded else {}),
            # planned cells neither shot, stale nor declared (merge.mjs; warned, never silent)
            **({"unaccounted": cap["unaccounted"]} if cap.get("unaccounted") else {}),
        },
    }
    if cand:
        meta["candidate"] = {k: cand.get(k) for k in ("ref", "sha", "dirty", "base_snapshot", "base_sha", "changed_files", "screen_selection")}
        if cand.get("planned_base"):  # that baseline was replaced on main during the capture (publish-candidate.mjs, #205)
            meta["candidate"]["planned_base"] = cand["planned_base"]
        meta["compare"]["asset_store"] = os.path.relpath(args.asset_store or os.path.join(args.site, "assets"), snap) + "/"
    with open(os.path.join(snap, "meta.json"), "w") as f:
        json.dump(meta, f, indent=2, ensure_ascii=False)
        f.write("\n")
    if cand:
        print(sid)
        return
    state = {
        "last_captured_sha": sha, "short_sha": short, "snapshot_id": sid,
        "captured_at_pt": now.astimezone(PT).strftime("%Y-%m-%d %I:%M %p PT"),
        "backend": "three WebGL2", "live_url": "https://brycejmurrin.github.io/f1-game/", "stats": stats,
        "plan": {"mode": run_mode, "pt_day": run_day},
    }
    if last_full:
        state["last_full_pt_day"] = last_full
    with open(args.state, "w") as f:
        json.dump(state, f, indent=2)
        f.write("\n")
    # Per-screen shoot seconds (merge.mjs), which batches.mjs balances the next run's shoot jobs on.
    times = os.path.join(args.capture, "shot-times.json")
    if os.path.isfile(times):
        shutil.copyfile(times, os.path.join(os.path.dirname(args.state), "shot-times.json"))
    # What changed since the previous snapshot: heatmaps into site/assets/, snapshots/<sid>/changes/.
    # --commits: the f1-game commits / PRs since the previous snapshot (#129 W10; read-only GitHub API, never fatal).
    # Only where a token is set (the capture job's GH_TOKEN) or APEX_COMMITS=1, so offline runs (tests) stay offline;
    # f1_commits.py still falls back to the anonymous API when the token is refused.
    want_commits = os.environ.get("APEX_COMMITS", "") != "0" and bool(
        os.environ.get("GITHUB_TOKEN") or os.environ.get("GH_TOKEN") or os.environ.get("APEX_COMMITS") == "1")
    subprocess.run([sys.executable, os.path.join(ROOT, "scripts", "site", "build-snapshot-diff.py"), "--site", args.site,
                    "--snapshot", sid] + (["--commits"] if want_commits else []), check=True, stdout=subprocess.DEVNULL)
    t = step("what changed (build-snapshot-diff.py)", t)
    # Review digest (digest/: summary, digest.json, contact sheets of what changed). Never blocks publishing.
    r = subprocess.run([sys.executable, os.path.join(ROOT, "scripts", "site", "review-digest.py"), snap], stdout=subprocess.DEVNULL)
    t = step("review digest (review-digest.py, reads changes.json)", t)
    if r.returncode:
        print(f"publish: review-digest.py exited {r.returncode}; snapshot published without a digest", file=sys.stderr)
    # Screen ledger (#77 finding 6, #129 W7): per screen x cell change events (hashes, SHA, time, lint counts)
    # in state/screen-ledger.json, committed with the snapshot, so "when did X last change" survives the
    # keep_snapshots: 1 prune. Idempotent per snapshot id. Never blocks publishing.
    try:
        sys.path.insert(0, os.path.join(ROOT, "scripts", "site"))
        import screen_history
        led = screen_history.update_ledger(args.site, sid, os.path.join(os.path.dirname(os.path.abspath(args.state)), "screen-ledger.json"))
        t = step(f"screen ledger ({led['events']} new event(s), {led['bytes']} bytes)", t)
    except Exception as err:  # noqa: BLE001 - the screenshots matter more than their history
        print(f"publish: screen ledger not updated: {err!r}", file=sys.stderr)
    subprocess.run([sys.executable, os.path.join(ROOT, "scripts", "site", "build-archive-index.py"), "--site", args.site],
                   check=True, stdout=subprocess.DEVNULL)
    print(sid)


if __name__ == "__main__":
    main()
