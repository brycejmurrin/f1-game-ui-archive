"""Stable agent manifest of the newest snapshot: site/latest/index.json (+ site/latest/screens/<id>.json).

One GET gives an agent every screen's screenshot URL for every cell, so agents working in f1-game do not
have to boot the game to look at the live UI. Called by build-archive-index.py, so it is regenerated
wherever the landing pages are: publish.py, the capture job's prune + reindex, and deploy-pages.yml.

Live:  https://brycejmurrin.github.io/f1-game-ui-archive/latest/index.json
Usage: site/latest/AGENTS.md (same text: site/latest/agents.txt).

Built only from data the snapshot already has (no images are copied):
  compare/index.html  embedded apex-data manifest: screens, cells, content-addressed images
  meta.json           SHA, capture time, skipped cells
  digest/digest.json  per-cell status vs the previous snapshot (changed_since_previous)
  changes/changes.json  fallback for changed_since_previous when there is no digest
  flow-map/ui-flow-map.json  flow-map parent of each screen
  dom/index.json      per-cell DOM/a11y outline (#81): dom_url, dom_sha256, dom_nodes (null when absent)
  state/screen-ledger.json  per-screen change history that survives pruning (#129 W7): screens/<id>.json
                      `history` (newest first) and index.json `ledger_url`
  config/screen-aliases.json  near-duplicate screens (#74): duplicate_of, alias_kind, alias_note, aliases
  scripts/site/screen_meta.py      cells a screen is not shot in by design (#74): not_applicable
Image identity and size are read from the stored webp (sha256 = content-addressed file name).

Writes ONLY under <site>/latest/: index.json, screens/ and ui-rules.json (all regenerated, gitignored).
write_latest_aliases() (called by build-archive-index.py) adds the stable page aliases latest/<page>/index.html
(LATEST_PAGES: changes, lint, compare, flow-map, review, digest): redirect stubs to the newest snapshot's pages,
which keep ?query and #hash. They are listed in index.json as latest_pages.

Candidates (#77): write_candidates() writes site/candidates/<id>/index.json (+ screens/<id>.json) for every
candidate capture (capture-candidate.mjs --publish), in the same apex-ui-latest/1 schema plus kind "candidate"
and a `candidate` block (ref, sha, dirty, base_snapshot). latest/apex-shot.mjs --candidate <id> reads it.
It runs wherever the landing pages are rebuilt, so deploy-pages.yml builds it after a candidate push.
ui-rules.json is the detector's UI path rules (config/ui-paths.json + config/dom-owners.json), so
latest/apex-shot.mjs can tell whether an f1-game commit changed UI since the archived one.

  python3 scripts/site/agent_manifest.py [--site site] [--out DIR]
"""
import argparse
import hashlib
import json
import posixpath
import shutil
import struct
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(Path(__file__).resolve().parent))
import agent_detail  # noqa: E402
import screen_history  # noqa: E402
import screen_meta  # noqa: E402

SCHEMA = "apex-ui-latest/1"
PAGES = "https://brycejmurrin.github.io/f1-game-ui-archive/"
PROFILES = list(screen_meta.PROFILES)  # config/capture.json profiles: default, bryce, light (#129 W12)
FORMS = list(screen_meta.FORMS)
# every cell the archive shoots: the pair in every form, a lane profile (light) in its own forms only
CELL_KEYS = [f"{p}/{f}" for p in PROFILES for f in FORMS
             if p in screen_meta.PAIR_PROFILES or f in (screen_meta.PROFILE_FORMS.get(p) or [])]
HUD_PREFIX = "hudmock-"
# Stable /latest/<name>/ aliases: (name, path in the snapshot, what it is). The path is resolved per snapshot
# by build-archive-index.py (compare/ and the flow-map html come from meta.json); a page the snapshot lacks
# still gets a stub (to the gallery), so the URL never 404s.
LATEST_PAGES = [
    ("changes", "changes/", "what changed since the previous snapshot (cells, wipe/heatmap)"),
    ("lint", "lint/", "UI lint findings"),
    ("compare", "compare/", "Default vs Bryce compare catalog"),
    ("flow-map", "flow-map/ui-flow-map.html", "interactive UI flow map"),
    ("review", "review/", "phone review page"),
    ("digest", "digest/", "screen-level change digest and contact sheets"),
]


def webp_size(path):
    """(width, height) from a WebP header (VP8, VP8L, VP8X), or None. Standard library only."""
    try:
        with open(path, "rb") as f:
            b = f.read(30)
    except OSError:
        return None
    if len(b) < 30 or b[:4] != b"RIFF" or b[8:12] != b"WEBP":
        return None
    kind = b[12:16]
    if kind == b"VP8X":
        return (int.from_bytes(b[24:27], "little") + 1, int.from_bytes(b[27:30], "little") + 1)
    if kind == b"VP8L" and b[20] == 0x2F:
        bits = int.from_bytes(b[21:25], "little")
        return ((bits & 0x3FFF) + 1, ((bits >> 14) & 0x3FFF) + 1)
    if kind == b"VP8 " and b[23:26] == b"\x9d\x01\x2a":
        w, h = struct.unpack("<HH", b[26:30])
        return (w & 0x3FFF, h & 0x3FFF)
    return None


def _load_json(p):
    try:
        return json.loads(Path(p).read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None


def _cfg():
    return _load_json(ROOT / "config" / "capture.json") or {}


def expected_cells(cfg, hud):
    cells = (cfg.get("hud") or {}).get("cells") if hud else cfg.get("cells")
    out = [f"{c['profile']}/{c['form']}" for c in (cells or []) if c.get("profile") and c.get("form")]
    return out or list(CELL_KEYS)


def _links(flow):
    """(parent, from, to): first incoming edge's source, and every incoming / outgoing neighbour, per screen id."""
    par, frm, to = {}, {}, {}
    for e in (flow or {}).get("edges") or []:
        a, b = e.get("from"), e.get("to")
        if not (a and b):
            continue
        par.setdefault(b, a)
        if a not in frm.setdefault(b, []):
            frm[b].append(a)
        if b not in to.setdefault(a, []):
            to[a].append(b)
    return par, frm, to


def _changed(digest, changes):
    """{(screen, cell): bool} from digest.json, else changes.json."""
    out = {}
    if digest:
        for sid, s in (digest.get("screens") or {}).items():
            for cell, c in (s.get("cells") or {}).items():
                st = c.get("status")
                if st:
                    out[(sid, cell)] = st != "same"
        if out:
            return out
    for r in (changes or {}).get("rows") or []:
        if r.get("screen") and r.get("profile") and r.get("form"):
            out[(r["screen"], f"{r['profile']}/{r['form']}")] = r.get("status") in ("changed", "added", "unstable")
    return out


def _flow_urls(sdir, rel_snap, meta):
    """{json, png, webp, html, svg, mmd}: Pages URLs of the snapshot's flow-map files that exist (else null)."""
    fm = meta.get("flow_map") or {}
    out = {}
    for k in ("json", "png", "webp", "html", "svg", "mmd"):
        rel = fm.get(k) or f"flow-map/ui-flow-map.{k}"
        out[k] = _url(rel_snap + rel) if (sdir / rel).is_file() else None
    return out


def _dom_cells(sdir):
    """{(screen, cell): {sha256, path, nodes}} from the snapshot's dom/index.json (#81), or {} when absent."""
    idx = _load_json(sdir / "dom" / "index.json") or {}
    out = {}
    for s, e in (idx.get("screens") or {}).items():
        for cell, d in ((e or {}).get("cells") or {}).items():
            if isinstance(d, dict) and d.get("path"):
                out[(s, cell)] = d
    return out


def ui_rules():
    """The detector's UI path rules as one JSON doc (latest/ui-rules.json), for latest/apex-shot.mjs."""
    cfg = _load_json(ROOT / "config" / "ui-paths.json") or {}
    dom = cfg.get("domOwners") or {}
    owners = (_load_json(ROOT / (dom.get("file") or "config/dom-owners.json")) or {}).get("owners") or []
    return {"schema": "apex-ui-rules/1", "source_repo": cfg.get("sourceRepo"), "deploy_branch": cfg.get("deployBranch"),
            "live_url": cfg.get("liveUrl"), "live_sha_meta": cfg.get("liveShaMeta", "apex-sha"),
            # Published text (latest/ui-rules.json, agent API): kept verbatim across the #77 move (the detector is now scripts/capture/detect-ui-changes.mjs).
            "match": "gitignore-style globs on repo-relative paths (scripts/detect-ui-changes.mjs globToRegExp): "
                     "capture_input when it matches capture_inputs; else ui when it matches no exclude and "
                     "any include or is listed in dom_owners",
            "include": cfg.get("include") or [], "exclude": cfg.get("exclude") or [],
            "capture_inputs": cfg.get("captureInputs") or [], "dom_owners": owners}


def _url(rel):
    return PAGES + rel if rel else None


def _degraded(meta):
    """latest/index.json degraded: meta.json capture.degraded with ids and cells spelled as in the rest of the manifest."""
    d = (meta.get("capture") or {}).get("degraded")
    if not isinstance(d, dict) or not d.get("cells"):
        return None
    cells = [{"id": c.get("screen"), "cell": f"{c.get('profile')}/{c.get('form')}", "state": c.get("state"), "from": c.get("from"),
              "reason": c.get("reason"), "in_a_row": c.get("in_a_row") or 1} for c in d["cells"]]
    return {"count": len(cells), "limit": d.get("limit"), "report_after": d.get("report_after"), "cells": cells}


def build_manifest(site, meta, prev_id=None, kind="snapshot", latest_pages=None):
    """The manifest dict for one snapshot (meta from build-archive-index.load_snapshots).

    kind "candidate": meta is site/candidates/<id>/meta.json (load_candidates); URLs point under candidates/<id>/."""
    site = Path(site)
    sid = meta["_dir"]
    sdir = meta["_path"]
    cand = kind == "candidate"
    rel_snap = f"candidates/{sid}/" if cand else f"snapshots/{sid}/"
    out_rel = rel_snap if cand else "latest/"
    data = screen_history.load_compare(meta) or {}
    images = screen_history.snapshot_images(site, meta, data, {}, base=rel_snap.rstrip("/") if cand else None)
    digest = _load_json(sdir / "digest" / "digest.json")
    changes = _load_json(sdir / "changes" / "changes.json")
    flow = _load_json(sdir / ((meta.get("flow_map") or {}).get("json") or "flow-map/ui-flow-map.json"))
    parents, came_from, goes_to = _links(flow)
    changed = _changed(digest, changes)
    doms = _dom_cells(sdir)
    cfg = _cfg()
    unstable = cfg.get("unstable") or {}
    has_prev = bool(digest and digest.get("previous")) or bool(changes and changes.get("base"))
    al = screen_meta.aliases()
    kids = screen_meta.alias_children(al)
    measured = (digest or {}).get("aliases") or {}
    recipes = screen_meta.recipes()

    screens = {}
    order = []
    stale_cells = []
    for im in images:
        s = im["screen"]
        if s not in screens:
            order.append(s)
            screens[s] = {"id": s, "title": im["label"], "area": im["area"], "parent": parents.get(s),
                          "from": came_from.get(s, []), "to": goes_to.get(s, []),
                          "unstable": s in unstable,
                          "duplicate_of": (al.get(s) or {}).get("of"), "alias_kind": (al.get(s) or {}).get("kind"),
                          "alias_note": (al.get(s) or {}).get("why"),
                          "alias_pct": {c: v.get("pct") for c, v in ((measured.get(s) or {}).get("cells") or {}).items()} or None,
                          "aliases": kids.get(s, []),
                          "not_applicable": screen_meta.na_cells(s, recipes), "cells": {}}
        full = im["full"]
        if not full:
            continue  # thumbnail-only (single-profile manual screens): not a usable screenshot
        h = im["hash"]
        if not h or h.startswith("t:"):
            continue
        wh = webp_size(site / full)
        cell = {
            "url": _url(full),
            "thumb_url": _url(im["thumb"]) if im["thumb"] and im["thumb"] != full else None,
            "width": wh[0] if wh else None,
            "height": wh[1] if wh else None,
            "sha256": h,
            # A candidate without a digest has no measured baseline diff: unknown (null), not "all changed".
            "changed_since_previous": changed.get((s, im["cell"]), None if (has_prev or cand) else True),
        }
        if im.get("stale"):
            # not shot at this SHA: a watchdog cut it, the image is `from` an earlier snapshot (carry.mjs, publish.py)
            cell["stale"] = im["stale"]
            stale_cells.append({"id": s, "cell": im["cell"], **im["stale"]})
        d = doms.get((s, im["cell"])) or {}
        cell["dom_url"] = _url(d.get("path"))
        cell["dom_sha256"] = d.get("sha256")
        cell["dom_nodes"] = d.get("nodes")
        screens[s]["cells"][im["cell"]] = cell

    shot_cells = {f"{c.get('profile')}/{c.get('form')}" for c in ((meta.get("capture") or {}).get("cells") or [])
                  if isinstance(c, dict)}
    skipped = list(((meta.get("capture") or {}).get("skipped")) or [])
    if digest:
        for c in digest.get("cells_not_captured") or []:
            skipped.append(c)
    # Forms the snapshot has at all: an older meta.json with no capture.cells still must not expect a form
    # (the iPad forms) that did not exist when it was taken.
    present_forms = {k.split("/", 1)[1] for e in screens.values() for k in e["cells"] if "/" in k}
    present_profiles = {k.split("/", 1)[0] for e in screens.values() for k in e["cells"] if "/" in k}
    not_captured = []
    out_screens, out_hud = [], []
    for s in order:
        e = screens[s]
        hud = s.startswith(HUD_PREFIX)
        exp = expected_cells(cfg, hud)
        if shot_cells:
            # --cells narrowed the candidate capture; a snapshot taken before a form existed (the iPad forms
            # before their first capture) does not count that form's cells as missing
            exp = [c for c in exp if c in shot_cells]
        else:
            exp = [c for c in exp if c.split("/", 1)[1] in present_forms and c.split("/", 1)[0] in present_profiles]
        e["cells"] = {k: e["cells"][k] for k in sorted(e["cells"], key=lambda k: (CELL_KEYS.index(k) if k in CELL_KEYS else 99, k))}
        missing = [c for c in exp if c not in e["cells"] and c not in e["not_applicable"]]
        if missing:
            not_captured.append({"id": s, "cells": missing})
        if hud:
            parts = s[len(HUD_PREFIX):]
            cams = (cfg.get("hud") or {}).get("cams") or []
            cam = next((c for c in cams if parts.endswith("-" + c)), None)
            e["set"] = parts[: -len(cam) - 1] if cam else None
            e["cam"] = cam
            out_hud.append(e)
        else:
            out_screens.append(e)
    for e in out_screens + out_hud:
        e["json_url"] = _url(f"{out_rel}screens/{e['id']}.json")
    # recipe screens whose cells failed (capture.json extra_screens.errors, never fatal): a screen with no image at all
    # is otherwise absent from not_captured (#129: evening is skipped until the game shows an Evening picker)
    xerr = {}
    for x in (((meta.get("capture") or {}).get("extra_screens") or {}).get("errors") or []):
        if isinstance(x, dict) and x.get("screen"):
            xerr.setdefault(x["screen"], []).append(x)
    for s, errs in xerr.items():
        entry = next((n for n in not_captured if n["id"] == s), None)
        if entry is None and s not in screens:
            cells = {f"{x.get('profile')}/{x.get('form')}" for x in errs}
            entry = {"id": s, "cells": sorted(cells, key=lambda k: (CELL_KEYS.index(k) if k in CELL_KEYS else 99, k))}
            not_captured.append(entry)
        if entry is not None:
            entry["reason"] = errs[0].get("reason")
    # watchdog-cut cells with no previous image to carry (publish.py; run 50955881798: a screen new at this SHA):
    # each is listed with its reason, whatever cells the screen has
    for x in ((meta.get("capture") or {}).get("not_captured") or []):
        if not (isinstance(x, dict) and x.get("screen")):
            continue
        cell = f"{x.get('profile')}/{x.get('form')}"
        entry = next((n for n in not_captured if n["id"] == x["screen"]), None)
        if entry is None:
            entry = {"id": x["screen"], "cells": []}
            not_captured.append(entry)
        if cell not in entry["cells"]:
            entry["cells"] = sorted(entry["cells"] + [cell], key=lambda k: (CELL_KEYS.index(k) if k in CELL_KEYS else 99, k))
        entry.setdefault("reason", x.get("reason"))

    sha = meta.get("sha", "")
    cmeta = meta.get("candidate") or {}
    # #129 W9: per-cell lint / change / deep links, written to screens/<id>.json only (index.json stays small)
    if cand:
        dpages = {n: rel_snap + p for n, p in (("compare", (meta.get("compare") or {}).get("path", "compare/")),
                                                ("lint", "lint/"), ("changes", "changes/"), ("review", "review/"))
                  if (sdir / p).is_dir()}
    else:
        dpages = {"gallery": "latest/gallery/", **{n: f"latest/{n}/" for n in ("compare", "lint", "changes", "review")
                                                   if (latest_pages or {}).get(n)}}
    detail = agent_detail.build(site, sdir, rel_snap, _url, dpages, doms,
                                [(s, c) for s, e in screens.items() for c in e["cells"]])
    selectors = agent_detail.selector_map(site, doms, order, CELL_KEYS) if doms else None
    return {
        "schema": SCHEMA,
        "kind": kind,
        "snapshot": sid,
        "previous_snapshot": (cmeta.get("base_snapshot") if cand else None) or prev_id or (digest or {}).get("previous"),
        **({"candidate": {**{k: cmeta.get(k) for k in ("ref", "sha", "dirty", "base_snapshot", "base_sha", "screen_selection")},
                          **({"planned_base": cmeta["planned_base"]} if cmeta.get("planned_base") else {})}}
           if cand else {}),
        "sha": {"full": sha, "short": meta.get("short_sha") or sha[:10]},
        "source_repo": meta.get("source_repo", "brycejmurrin/f1-game"),
        "commit_subject": meta.get("commit_subject"),
        "captured_at": {"utc": meta.get("captured_at_utc") or data.get("generatedAt"),
                        "pt": meta.get("captured_at_pt")},
        "commit_date": {"utc": meta.get("commit_date_utc"), "pt": meta.get("commit_date_pt")},
        "live_url": meta.get("live_url", "https://brycejmurrin.github.io/f1-game/"),
        # Every *_url below is url_base + a site-relative path; images are url_base + "assets/<sha256>.webp" (#129 W16).
        "url_base": PAGES,
        "catalog_url": _url(rel_snap + (meta.get("compare") or {}).get("path", "compare/")),
        "manifest_url": _url(f"{out_rel}index.json"),
        "agents_url": _url("latest/AGENTS.md"),
        "digest_url": _url(rel_snap + "digest/digest.json") if digest else None,
        "changes_url": _url(rel_snap + "changes/changes.json") if changes else None,
        "dom_index_url": _url(rel_snap + "dom/index.json") if (sdir / "dom" / "index.json").is_file() else None,
        # #129 W13: {"#id": [{screen, cells, hidden_cells, role, name}]} from every DOM outline
        "selectors_url": _url(f"{out_rel}dom/selectors.json") if selectors is not None else None,
        # #129 W11: the publish sanity gate's report for this snapshot (publish_gate.py --publish)
        "gate_url": _url(rel_snap + "gate.json") if (sdir / "gate.json").is_file() else None,
        "status_url": _url("latest/status.json"),
        "helper_url": _url("latest/apex-shot.mjs"),
        "ui_rules_url": _url("latest/ui-rules.json"),
        "lint_url": _url(rel_snap + "lint/lint.json") if (sdir / "lint" / "lint.json").is_file() else None,
        "flow_map_url": _url(rel_snap + "flow-map/ui-flow-map.json") if flow else None,
        "flow_map": _flow_urls(sdir, rel_snap, meta),
        "profiles": {p: (meta.get("profiles") or {}).get(p, "") for p in PROFILES},
        "forms": {f: (data.get("viewportDesc") or {}).get(f) or screen_meta.form_desc(f) for f in FORMS},
        "cell_keys": CELL_KEYS,
        "counts": {"screens": len(out_screens), "hud": len(out_hud),
                   "images": sum(len(e["cells"]) for e in out_screens + out_hud), "stale": len(stale_cells)},
        "screens": out_screens,
        "hud": out_hud,
        "skipped": skipped,
        "not_captured": not_captured,
        # cells whose image was carried from an earlier snapshot ({id, cell, from, reason}): not shot at this SHA
        "stale": stale_cells,
        # every cell the capture lost, carried or missing, and for how many snapshots in a row (null: none lost)
        "degraded": _degraded(meta),
        "aliases": {k: {**v, "pct": {c: x.get("pct") for c, x in ((measured.get(k) or {}).get("cells") or {}).items()} or None}
                    for k, v in sorted(al.items())},
        "all_screens_url": _url(rel_snap + "digest/all.html") if (sdir / "digest" / "all.html").is_file() else None,
        # Stable aliases of this snapshot's pages (latest only): {name: url or null when the snapshot lacks it}.
        "latest_pages": None if cand else {n: (_url(f"latest/{n}/") if (latest_pages or {}).get(n) else None)
                                           for n, _, _ in LATEST_PAGES},
        # private (not written to index.json): _write_screens puts these in screens/<id>.json and dom/selectors.json
        "_detail": detail,
        "_selectors": selectors,
    }


def _write_screens(out, m, history=None):
    """history: screen id -> ledger rows (screen_history.ledger_history), or None (candidates: no ledger)."""
    sdir = out / "screens"
    if sdir.is_dir():
        shutil.rmtree(sdir)
    sdir.mkdir(parents=True)
    detail, selectors = m.pop("_detail", None) or {}, m.pop("_selectors", None)
    _write_selectors(out, m, selectors)
    head = {k: m[k] for k in ("schema", "kind", "snapshot", "sha", "captured_at", "live_url", "url_base", "catalog_url", "manifest_url")}
    for e in m["screens"] + m["hud"]:
        rec = {**head, "screen": agent_detail.enrich(e, detail.get(e["id"]))}
        if history is not None:  # per-screen change ledger, newest first; survives the prune (#129 W7)
            rec["history"] = history(e["id"])
        (sdir / f"{e['id']}.json").write_text(json.dumps(rec, indent=1) + "\n", encoding="utf-8")
    # Compact: the full manifest is about 0.4 MB; one screen's record is screens/<id>.json (#129 W16).
    (out / "index.json").write_text(json.dumps(m, separators=(",", ":")) + "\n", encoding="utf-8")


def _write_selectors(out, m, selectors):
    """<out>/dom/selectors.json (#129 W13), or remove a stale one when the snapshot has no DOM outlines."""
    p = out / "dom" / "selectors.json"
    if selectors is None:
        if p.is_file():
            p.unlink()
        return
    p.parent.mkdir(parents=True, exist_ok=True)
    p.write_text(json.dumps(agent_detail.selectors_doc(m, selectors, _url), separators=(",", ":")) + "\n", encoding="utf-8")


def alias_html(target, name, note=""):
    """A redirect stub for latest/<name>/: JS keeps ?query and #hash; meta refresh when JS is off."""
    t = json.dumps(target)
    esc = target.replace("&", "&amp;").replace('"', "&quot;").replace("<", "&lt;")
    return f"""<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>Latest Apex UI: {name}</title>
<script>location.replace({t} + location.search + location.hash);</script>
<noscript><meta http-equiv="refresh" content="0; url={esc}"></noscript>
</head>
<body><p>{note}Latest {name}: <a href="{esc}">{esc}</a></p></body></html>
"""


def write_latest_aliases(site, meta, pages):
    """Write <site>/latest/<name>/index.html for every LATEST_PAGES name.

    pages: {name: path inside the newest snapshot, or None when it lacks that page}. Returns {name: target}."""
    site = Path(site)
    out = {}
    for name, _, what in LATEST_PAGES:
        d = site / "latest" / name
        if d.is_dir():
            shutil.rmtree(d)
        d.mkdir(parents=True)
        rel = (pages or {}).get(name) if meta else None
        target = f"../../snapshots/{meta['_dir']}/{rel}" if rel else "../gallery/"
        note = "" if rel else f"The newest snapshot has no {what}. "
        (d / "index.html").write_text(alias_html(target, name, note), encoding="utf-8")
        out[name] = target
    return out


def load_candidates(site):
    """[meta] of site/candidates/<id>/meta.json, with _dir/_path set like build-archive-index.load_snapshots."""
    out = []
    root = Path(site) / "candidates"
    for mp in sorted(root.glob("*/meta.json")) if root.is_dir() else []:
        meta = _load_json(mp)
        if not isinstance(meta, dict):
            continue
        meta["_id"] = meta["_dir"] = mp.parent.name
        meta["_path"] = mp.parent
        out.append(meta)
    return out


def write_candidates(site, ensure_index=True):
    """Write site/candidates/<id>/index.json + screens/ for every candidate. Returns [id].

    ensure_index: also write site/candidates/index.json as [] when there is none yet (#129 W11): agents and
    apex-shot.mjs read that list, and it 404ed until the first candidate capture (publish-candidate.mjs adds to it)."""
    idx = Path(site) / "candidates" / "index.json"
    if ensure_index and not idx.is_file():
        idx.parent.mkdir(parents=True, exist_ok=True)
        idx.write_text("[]\n", encoding="utf-8")
    ids = []
    ledger = screen_history.load_ledger(screen_history.ledger_path(site))
    for meta in load_candidates(site):
        m = build_manifest(site, meta, kind="candidate")
        m["ledger_url"] = _url("screens/ledger.json") if ledger else None  # the archive's ledger (#129 W7)
        _write_screens(meta["_path"], m)
        ids.append(meta["_dir"])
    return ids


def write(site, snaps, out=None, latest_pages=None):
    """Write <out or site/latest>/index.json and screens/<id>.json for snaps[0]. Returns the manifest."""
    site = Path(site)
    out = Path(out) if out else site / "latest"
    out.mkdir(parents=True, exist_ok=True)
    sdir = out / "screens"
    if sdir.is_dir():
        shutil.rmtree(sdir)
    (out / "ui-rules.json").write_text(json.dumps(ui_rules(), indent=1) + "\n", encoding="utf-8")
    if not snaps:
        (out / "index.json").write_text(json.dumps({"schema": SCHEMA, "snapshot": None, "screens": [], "hud": []}) + "\n")
        return None
    m = build_manifest(site, snaps[0], snaps[1]["_dir"] if len(snaps) > 1 else None, latest_pages=latest_pages)
    # Screen ledger (#129 W7): state/screen-ledger.json, copied to screens/ledger.json by screen_history.build().
    ledger = screen_history.load_ledger(screen_history.ledger_path(site))
    m["ledger_url"] = _url("screens/ledger.json") if ledger else None
    _write_screens(out, m, (lambda sid: screen_history.ledger_history(ledger, sid)) if ledger else None)
    return m


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--site", default=str(ROOT / "site"))
    ap.add_argument("--out", default=None, help="output dir (default: <site>/latest)")
    a = ap.parse_args()
    import importlib.util
    spec = importlib.util.spec_from_file_location("bai", Path(__file__).resolve().parent / "build-archive-index.py")
    bai = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(bai)
    snaps = bai.load_snapshots(Path(a.site) / "snapshots")
    m = write(a.site, snaps, a.out, bai.latest_page_paths(snaps[0]) if snaps else None)
    cands = write_candidates(a.site, ensure_index=not a.out)  # --out: leave <site> as it is
    if cands:
        print(f"candidate manifests: {', '.join(cands)}")
    print(f"agent manifest: {m['snapshot']} {m['counts']}" if m else "agent manifest: no snapshots")


if __name__ == "__main__":
    main()
