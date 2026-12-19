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
  config/screen-aliases.json  near-duplicate screens (#74): duplicate_of, alias_kind, alias_note, aliases
  scripts/screen_meta.py      cells a screen is not shot in by design (#74): not_applicable
Image identity and size are read from the stored webp (sha256 = content-addressed file name).

Writes ONLY under <site>/latest/: index.json, screens/ and ui-rules.json (all regenerated, gitignored).
ui-rules.json is the detector's UI path rules (config/ui-paths.json + config/dom-owners.json), so
latest/apex-shot.mjs can tell whether an f1-game commit changed UI since the archived one.

  python3 scripts/agent_manifest.py [--site site] [--out DIR]
"""
import argparse
import hashlib
import json
import posixpath
import shutil
import struct
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(Path(__file__).resolve().parent))
import screen_history  # noqa: E402
import screen_meta  # noqa: E402

SCHEMA = "apex-ui-latest/1"
PAGES = "https://brycejmurrin.github.io/f1-game-ui-archive/"
PROFILES = ["default", "bryce"]
FORMS = ["portrait", "landscape", "desktop"]
CELL_KEYS = [f"{p}/{f}" for p in PROFILES for f in FORMS]
HUD_PREFIX = "hudmock-"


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
            "match": "gitignore-style globs on repo-relative paths (scripts/detect-ui-changes.mjs globToRegExp): "
                     "capture_input when it matches capture_inputs; else ui when it matches no exclude and "
                     "any include or is listed in dom_owners",
            "include": cfg.get("include") or [], "exclude": cfg.get("exclude") or [],
            "capture_inputs": cfg.get("captureInputs") or [], "dom_owners": owners}


def _url(rel):
    return PAGES + rel if rel else None


def build_manifest(site, meta, prev_id=None):
    """The manifest dict for one snapshot (meta from build-archive-index.load_snapshots)."""
    site = Path(site)
    sid = meta["_dir"]
    sdir = meta["_path"]
    data = screen_history.load_compare(meta) or {}
    images = screen_history.snapshot_images(site, meta, data, {})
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
            "changed_since_previous": changed.get((s, im["cell"]), True if not has_prev else None),
        }
        d = doms.get((s, im["cell"])) or {}
        cell["dom_url"] = _url(d.get("path"))
        cell["dom_sha256"] = d.get("sha256")
        cell["dom_nodes"] = d.get("nodes")
        screens[s]["cells"][im["cell"]] = cell

    skipped = list(((meta.get("capture") or {}).get("skipped")) or [])
    if digest:
        for c in digest.get("cells_not_captured") or []:
            skipped.append(c)
    not_captured = []
    out_screens, out_hud = [], []
    for s in order:
        e = screens[s]
        hud = s.startswith(HUD_PREFIX)
        exp = expected_cells(cfg, hud)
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
        e["json_url"] = _url(f"latest/screens/{e['id']}.json")

    sha = meta.get("sha", "")
    rel_snap = f"snapshots/{sid}/"
    return {
        "schema": SCHEMA,
        "snapshot": sid,
        "previous_snapshot": prev_id or (digest or {}).get("previous"),
        "sha": {"full": sha, "short": meta.get("short_sha") or sha[:10]},
        "source_repo": meta.get("source_repo", "brycejmurrin/f1-game"),
        "commit_subject": meta.get("commit_subject"),
        "captured_at": {"utc": meta.get("captured_at_utc") or data.get("generatedAt"),
                        "pt": meta.get("captured_at_pt")},
        "commit_date": {"utc": meta.get("commit_date_utc"), "pt": meta.get("commit_date_pt")},
        "live_url": meta.get("live_url", "https://brycejmurrin.github.io/f1-game/"),
        "catalog_url": _url(rel_snap + (meta.get("compare") or {}).get("path", "compare/")),
        "manifest_url": _url("latest/index.json"),
        "agents_url": _url("latest/AGENTS.md"),
        "digest_url": _url(rel_snap + "digest/digest.json") if digest else None,
        "changes_url": _url(rel_snap + "changes/changes.json") if changes else None,
        "dom_index_url": _url(rel_snap + "dom/index.json") if (sdir / "dom" / "index.json").is_file() else None,
        "status_url": _url("latest/status.json"),
        "helper_url": _url("latest/apex-shot.mjs"),
        "ui_rules_url": _url("latest/ui-rules.json"),
        "lint_url": _url(rel_snap + "lint/lint.json") if (sdir / "lint" / "lint.json").is_file() else None,
        "flow_map_url": _url(rel_snap + "flow-map/ui-flow-map.json") if flow else None,
        "flow_map": _flow_urls(sdir, rel_snap, meta),
        "profiles": {p: (meta.get("profiles") or {}).get(p, "") for p in PROFILES},
        "forms": {f: (data.get("viewportDesc") or {}).get(f, "") for f in FORMS},
        "cell_keys": CELL_KEYS,
        "counts": {"screens": len(out_screens), "hud": len(out_hud),
                   "images": sum(len(e["cells"]) for e in out_screens + out_hud)},
        "screens": out_screens,
        "hud": out_hud,
        "skipped": skipped,
        "not_captured": not_captured,
        "aliases": {k: {**v, "pct": {c: x.get("pct") for c, x in ((measured.get(k) or {}).get("cells") or {}).items()} or None}
                    for k, v in sorted(al.items())},
        "all_screens_url": _url(rel_snap + "digest/all.html") if (sdir / "digest" / "all.html").is_file() else None,
    }


def write(site, snaps, out=None):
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
    m = build_manifest(site, snaps[0], snaps[1]["_dir"] if len(snaps) > 1 else None)
    sdir.mkdir()
    head = {k: m[k] for k in ("schema", "snapshot", "sha", "captured_at", "live_url", "catalog_url", "manifest_url")}
    for e in m["screens"] + m["hud"]:
        (sdir / f"{e['id']}.json").write_text(json.dumps({**head, "screen": e}, indent=1) + "\n", encoding="utf-8")
    (out / "index.json").write_text(json.dumps(m, indent=1) + "\n", encoding="utf-8")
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
    m = write(a.site, bai.load_snapshots(Path(a.site) / "snapshots"), a.out)
    print(f"agent manifest: {m['snapshot']} {m['counts']}" if m else "agent manifest: no snapshots")


if __name__ == "__main__":
    main()
