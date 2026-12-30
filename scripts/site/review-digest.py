#!/usr/bin/env python3
"""Write a review digest for one archive snapshot: what changed since the previous snapshot, cheap to read.

  python3 scripts/site/review-digest.py SNAPSHOT [--site site] [--prev ID|none] [--per-sheet 12] [--max-sheets 3]
  python3 scripts/site/review-digest.py --all [--site site]      # backfill every snapshot (oldest first)
  python3 scripts/site/review-digest.py SNAPSHOT --pages-only    # re-render index.html/all.html from digest.json

SNAPSHOT is an id (2026-12-18-b6020dde34) or a path to site/snapshots/<id>. Writes site/snapshots/<id>/digest/:
  digest.md      short human summary (start here)
  digest.json    per screen id: cells, content hashes, status vs previous (new/changed/same), % changed,
                 bbox of the change, image URLs (current + previous), lint findings and snapshot-diff data
                 when those workers' files exist in the snapshot
  sheets/*.webp  contact sheets of the new/changed screens per cell (profile/viewport), ~12 labelled
                 screens per 1179px-wide image (iPhone width at 3x), biggest change first, change outlined red
  index.html     the summary + sheets as a phone page
  all.html       every screen of the snapshot, one set of labelled WebP contact sheets per cell
                 (sheets/all-<profile>-<form>-N.webp): a full visual audit without a custom script (#74)

digest.json also has "aliases" (config/screen-aliases.json pairs measured per cell), "suspected_duplicates"
(screen pairs whose images are near-identical in most cells, found by a cheap scan) and "not_applicable"
(cells a screen is not shot in by design, scripts/site/screen_meta.py).

publish.py runs it for every new snapshot. Pillow + numpy. Re-runnable: replaces digest/ wholesale.
"""
import argparse, datetime, glob, html, json, os, shutil, sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import review_lib as rl  # noqa: E402
import screen_meta  # noqa: E402

ALL_COLS = {"portrait": 5, "landscape": 3, "desktop": 3, "ipadportrait": 4, "ipadlandscape": 3}   # all-screens sheets: tiles per row
ALL_PER_SHEET = {"portrait": 25, "landscape": 30, "desktop": 30, "ipadportrait": 24, "ipadlandscape": 30}
DUP_PCT = 0.5       # suspected duplicate: fewer changed pixels than this (at SCAN_DIM) ...
DUP_MIN_CELLS = 2   # ... in at least this many cells, and in at least half of the cells both screens have
SCAN_DIM = 96


def find_extra(snap, name):
    """Feature-detect another worker's output (lint.json, diff.json) anywhere in the snapshot but digest/."""
    hits = sorted(p for p in glob.glob(os.path.join(snap, "**", name), recursive=True)
                  if os.sep + "digest" + os.sep not in p)
    for p in hits:
        try:
            with open(p) as f:
                return os.path.relpath(p, snap), json.load(f)
        except (OSError, ValueError):
            continue
    return None, None


def by_screen(doc, list_keys=("findings", "issues", "results", "screens", "items")):
    """Group a lint/diff document's records by screen id. Accepts a list of records, {key: [records]},
    or {key: {screen_id: data}}; a record names its screen as screen / screen_id / screenId / id."""
    out = {}
    if isinstance(doc, dict):
        for k in list_keys:
            if k in doc:
                doc = doc[k]
                break
    if isinstance(doc, dict):
        for sid, v in doc.items():
            out.setdefault(sid, []).extend(v if isinstance(v, list) else [v])
        return out
    for r in doc if isinstance(doc, list) else []:
        if isinstance(r, dict):
            sid = r.get("screen") or r.get("screen_id") or r.get("screenId") or r.get("id")
            if isinstance(sid, str):
                out.setdefault(sid.split("__")[0], []).append(r)
    return out


def lint_by_screen(doc):
    """v3 stores each finding inside its captured cell; legacy lint uses by_screen."""
    if not (isinstance(doc, dict) and doc.get("version") == 3 and isinstance(doc.get("cells"), list)):
        return by_screen(doc)
    out = {}
    for cell in doc["cells"]:
        if not isinstance(cell, dict) or not isinstance(cell.get("screen"), str):
            continue
        context = {k: cell[k] for k in ("screen", "profile", "form", "viewport") if k in cell}
        for finding in cell.get("findings") or []:
            if isinstance(finding, dict):
                # The enclosing cell is authoritative for capture identity; preserve finding evidence.
                out.setdefault(cell["screen"], []).append({**finding, **context})
    return out


def lint_totals(d):
    """Actual finding rows, not unique issues. Include informational rows; unknown legacy severity is explicit."""
    rows = [f for s in d["screens"].values() for f in s.get("lint", [])]
    rows += [f for fs in d.get("unmatched_lint", {}).values() for f in fs]
    counts = {sev: 0 for sev in ("error", "warn", "info", "other")}
    new = 0
    for f in rows:
        sev = f.get("sev") if isinstance(f, dict) else None
        counts[sev if isinstance(sev, str) and sev in counts else "other"] += 1
        if sev in ("error", "warn") and f.get("status") == "new":
            new += 1
    return len(rows), counts, new


def old_image(rec):
    """Caption prefix of a tile whose image was carried from an earlier snapshot (not shot at this SHA)."""
    return f"OLD IMAGE from {short(rec['stale_from'] or '?')}" if "stale_from" in rec else None


def caption(rec, res):
    return " · ".join(x for x in (old_image(rec), _caption(rec, res)) if x)


def _caption(rec, res):
    if res["status"] == "new":
        return "new"
    c = "changed (not measured)" if res["pct"] is None else f"{res['pct']}% changed"
    return ("unstable · " + c) if rec.get("unstable") else c


def short(i):
    """2026-12-18-b6020dde34 -> b6020dde34; any other id (a candidate) as is."""
    return i[11:] if len(i) > 11 and i[:4].isdigit() and i[10] == "-" else i


def alias_report(cur, al):
    """Declared near-duplicates measured on this snapshot: {screen: {of, kind, why, cells: {cell: {pct, same}}}}."""
    out = {}
    for scr, a in sorted(al.items()):
        cells = {}
        for cell in rl.cells_sorted(k[1] for k in cur if k[0] == scr):
            x, y = cur.get((scr, cell)), cur.get((a["of"], cell))
            if not (x and y):
                continue
            same = bool(x["hash"]) and x["hash"] == y["hash"]
            pct = 0.0 if same else (rl.measure(x["local"], y["local"])[0] if x["local"] and y["local"] else None)
            cells[cell] = {"pct": pct, "same": same}
        if cells or any(k[0] in (scr, a["of"]) for k in cur):
            pcts = [c["pct"] for c in cells.values() if c["pct"] is not None]
            out[scr] = {**a, "cells": cells, "min_pct": min(pcts) if pcts else None, "max_pct": max(pcts) if pcts else None}
    return out


def suspected_duplicates(cur, al, pct=DUP_PCT, dim=SCAN_DIM):
    """Screen pairs whose images are near-identical in most cells (cheap scan at `dim` px). Declared pairs
    are flagged with "declared"; the same image (sha) in every shared cell is "identical"."""
    import numpy as np
    from PIL import Image
    near = {}   # (a, b) -> [cells near-identical]
    shared = {}
    for cell in rl.cells_sorted(k[1] for k in cur):
        recs = sorted(((k[0], r) for k, r in cur.items() if k[1] == cell and r["local"]), key=lambda t: t[0])
        if len(recs) < 2:
            continue
        w, h = rl.load_rgb(recs[0][1]["local"], dim).size
        arr = np.stack(rl.pmap(lambda t: np.asarray(rl.load_rgb(t[1]["local"], dim).resize((w, h), Image.BILINEAR), dtype=np.int16), recs))
        for i in range(len(recs) - 1):
            d = (np.abs(arr[i + 1:] - arr[i]).max(axis=3) > rl.THRESHOLD).mean(axis=(1, 2)) * 100
            for j, v in enumerate(d):
                key = (recs[i][0], recs[i + 1 + j][0])
                shared[key] = shared.get(key, 0) + 1
                if v < pct:
                    near.setdefault(key, []).append(cell)
    out = []
    for (a, b), cells in near.items():
        n = shared[(a, b)]
        if len(cells) >= DUP_MIN_CELLS and len(cells) * 2 >= n:
            same = all(cur[(a, c)]["hash"] == cur[(b, c)]["hash"] for c in cells)
            out.append({"screens": [a, b], "cells": cells, "shared_cells": n, "identical": same,
                        "declared": (al.get(a) or {}).get("of") == b or (al.get(b) or {}).get("of") == a})
    return sorted(out, key=lambda r: (-len(r["cells"]), r["screens"]))


def extras(cur, changed, out_dir, sid, archived):
    """The whole-snapshot parts of digest.json (#74): all-screens sheets, aliases, duplicates scan, n/a cells.
    Writes the sheets/all-*.webp files (old ones are removed first)."""
    for f in glob.glob(os.path.join(out_dir, "sheets", "all-*")):
        os.remove(f)
    al = screen_meta.aliases()
    rx = screen_meta.recipes()
    na = {}
    for scr in sorted({k[0] for k in cur}):
        for cell, why in screen_meta.na_cells(scr, rx).items():
            na.setdefault(why, {}).setdefault(scr, []).append(cell)
    return {"all_sheets": all_sheets(cur, changed, out_dir, sid, archived, al),
            "aliases": alias_report(cur, al),
            "suspected_duplicates": suspected_duplicates(cur, al),
            "not_applicable": [{"reason": why, "screens": scrs} for why, scrs in na.items()]}


def refresh_extras(site, snap):
    """Add/refresh the #74 extras of an existing digest without re-measuring against the previous snapshot
    (which may be pruned already). Rewrites digest.json, digest.md, index.html and all.html."""
    out_dir = os.path.join(snap, "digest")
    with open(os.path.join(out_dir, "digest.json")) as f:
        d = json.load(f)
    cur = rl.images(site, snap)
    changed = {(scr, c) for scr, s in d.get("screens", {}).items() for c, v in s.get("cells", {}).items()
               if v.get("status") in ("changed", "new")} if d.get("previous") else set()
    sid = os.path.basename(os.path.abspath(snap))
    d.update(extras(cur, changed, out_dir, sid, rl.is_archived(site, snap)))
    al = screen_meta.aliases()
    for scr, s in d.get("screens", {}).items():
        s.pop("duplicate_of", None), s.pop("alias_kind", None)
        if scr in al:
            s["duplicate_of"], s["alias_kind"] = al[scr]["of"], al[scr]["kind"]
    # keep key order: extras before "screens"
    d = {k: v for k, v in d.items() if k != "screens"} | {"screens": d.get("screens", {})}
    with open(os.path.join(out_dir, "digest.json"), "w") as f:
        json.dump(d, f, indent=1, ensure_ascii=False)
        f.write("\n")
    for name, body in (("digest.md", summary_md(d)), ("index.html", page(d, out_dir)), ("all.html", all_page(d, out_dir))):
        with open(os.path.join(out_dir, name), "w") as f:
            f.write(body)
    return d


def all_caption(rec, al, children, changed):
    a = al.get(rec["screen"])
    bits = [old_image(rec)] if old_image(rec) else []
    if a:
        bits.append(f"{a['kind']} of {a['of']}")
    if children.get(rec["screen"]):
        bits.append("canonical")
    if changed:
        bits.append("changed")
    return " · ".join(bits) or rec["area"] or ""


def all_sheets(cur, changed, out_dir, sid, archived, al):
    """Every screen of every cell on labelled WebP contact sheets. {cell: {images, sheets: [{file, url, screens}]}}.
    changed: {(screen, cell)} that changed vs the previous snapshot (marked on the tile)."""
    children = screen_meta.alias_children(al)
    out = {}
    for cell in rl.cells_sorted(k[1] for k in cur):
        recs = sorted((r for k, r in cur.items() if k[1] == cell), key=lambda r: (r["order"], r["screen"]))
        vp = recs[0]["viewport"]
        items = [(r, all_caption(r, al, children, (r["screen"], cell) in changed), None) for r in recs]
        title = f"{short(sid)} · {cell} · all {len(recs)} screens"
        files, start = [], 0
        sheets = rl.contact_sheets(items, title, ALL_PER_SHEET.get(vp, 30), None, ALL_COLS.get(vp))
        names = [f"sheets/all-{cell.replace('/', '-')}-{i + 1}.webp" for i in range(len(sheets))]
        rl.pmap(lambda t: rl.save_webp(t[0][0], os.path.join(out_dir, t[1])), zip(sheets, names))  # WebP method 6 is slow: encode in parallel
        for (im, n), name in zip(sheets, names):
            files.append({"file": name, "url": f"{rl.PAGES_BASE}snapshots/{sid}/digest/{name}" if archived else None,
                          "w": im.width, "h": im.height, "screens": [r["screen"] for r in recs[start:start + n]]})
            start += n
        out[cell] = {"images": len(recs), "sheets": files}
    return out


def build(site, snap, prev_dir=None, per_sheet=12, max_sheets=3, now=None, out_dir=None):
    """Digest of snapshot/candidate dir `snap` against `prev_dir` (None: no baseline). Writes out_dir
    (default snap/digest). Pages URLs for the sheets only when snap is an archived snapshot."""
    sid = os.path.basename(os.path.abspath(snap))
    prev_id = os.path.basename(os.path.abspath(prev_dir)) if prev_dir else None
    meta = {}
    if os.path.isfile(os.path.join(snap, "meta.json")):
        with open(os.path.join(snap, "meta.json")) as f:
            meta = json.load(f)
    archived = rl.is_archived(site, snap)
    cur = rl.images(site, snap)
    prev = rl.images(site, prev_dir) if prev_dir else {}
    # One diff pass (#77): when build-snapshot-diff.py already diffed this snapshot against the same
    # baseline (publish), take its verdicts instead of decoding and measuring every pair again.
    changes = None
    if prev_id and os.path.isfile(os.path.join(snap, "changes", "changes.json")):
        with open(os.path.join(snap, "changes", "changes.json")) as f:
            changes = json.load(f)
        if changes.get("snapshot") != sid or changes.get("base") != prev_id:
            changes = None
    res, removed = rl.compare_images(cur, prev, measured=rl.measured_from_changes(changes) if changes else None)
    out_dir = out_dir or os.path.join(snap, "digest")
    shutil.rmtree(out_dir, ignore_errors=True)
    os.makedirs(out_dir)

    lint_src, lint_doc = find_extra(snap, "lint.json")
    diff_src, diff_doc = find_extra(snap, "diff.json")
    lint = lint_by_screen(lint_doc) if lint_doc is not None else {}
    sdiff = by_screen(diff_doc) if diff_doc is not None else {}

    cells_cur = rl.cells_sorted(k[1] for k in cur)
    cells_prev = set(k[1] for k in prev)
    sheets_meta = {}
    for cell in cells_cur:
        items = [(cur[k], res[k]) for k in cur if k[1] == cell and res[k]["status"] != "same"]
        # stable changes first (biggest first), then unstable-screen changes (likely 3D noise), then new screens
        items.sort(key=lambda t: (t[1]["status"] == "new", t[0]["unstable"], -(t[1]["pct"] if t[1]["pct"] is not None else 101), t[0]["order"], t[0]["screen"]))
        title = f"{short(sid)} · {cell} · " + (f"vs {short(prev_id)}" if prev_id else "first snapshot")
        # A first snapshot has nothing to compare: one overview sheet per cell is enough.
        cap = max_sheets if prev_id else min(max_sheets, 1)
        sheets = rl.contact_sheets([(r, caption(r, x), x["bbox"]) for r, x in items], title, per_sheet, cap)
        files = []
        start = 0
        for i, (im, n) in enumerate(sheets):
            name = f"sheets/{cell.replace('/', '-')}-{i + 1}.webp"
            rl.save_webp(im, os.path.join(out_dir, name), quality=60)  # about half a 72-quality JPEG (#129 W6)
            files.append({"file": name, "url": f"{rl.PAGES_BASE}snapshots/{sid}/digest/{name}" if archived else None,
                          "w": im.width, "h": im.height, "screens": [r["screen"] for r, _ in items[start:start + n]]})
            start += n
        sheets_meta[cell] = {"images": sum(1 for k in cur if k[1] == cell),
                             "changed": sum(1 for _, x in items if x["status"] == "changed"),
                             "new": sum(1 for _, x in items if x["status"] == "new"),
                             "new_cell": bool(prev_id) and cell not in cells_prev,
                             "sheets": files, "not_on_sheets": [r["screen"] for r, _ in items[start:]]}

    al = screen_meta.aliases()
    changed = {k for k, x in res.items() if x["status"] != "same"} if prev_id else set()
    ext = extras(cur, changed, out_dir, sid, archived)

    screens = {}
    for (scr, cell), r in sorted(cur.items(), key=lambda kv: (kv[1]["order"], kv[0][0])):
        x = res[(scr, cell)]
        s = screens.setdefault(scr, {"label": r["label"], "area": r["area"], "status": "same", "max_pct": 0.0, "cells": {}})
        if r["unstable"]:
            s["unstable"] = rl.unstable_reason(scr)
        p = x["prev"] or {}
        s["cells"][cell] = {
            "status": x["status"], "pct": x["pct"], "bbox": x["bbox"], "hash": r["hash"], "url": r["url"],
            "local": os.path.relpath(r["local"], os.path.dirname(site)) if r["local"] else None,
            "thumb_only": r["thumb_only"], "prev_hash": p.get("hash"), "prev_url": p.get("url"),
            "default_vs_bryce_pct": r.get("pair_pct"),
        }
        if x["pct"] is not None and x["pct"] > s["max_pct"]:
            s["max_pct"], s["max_cell"] = x["pct"], cell
    for scr, s in screens.items():
        st = [c["status"] for c in s["cells"].values()]
        # new: no cell existed before; changed: some cell's pixels changed; a screen that only gained cells stays same
        s["status"] = "new" if all(x == "new" for x in st) else "changed" if "changed" in st else "same"
        s["new_cells"] = [c for c, v in s["cells"].items() if v["status"] == "new"] if s["status"] != "new" else []
        s["changed"] = s["status"] != "same"
        if scr in lint:
            s["lint"] = lint[scr]
        if scr in sdiff:
            s["diff"] = sdiff[scr]
        if scr in al:
            s["duplicate_of"], s["alias_kind"] = al[scr]["of"], al[scr]["kind"]
    # Do not silently drop a v3 finding if the corresponding screenshot is missing.
    unmatched_lint = ({scr: rows for scr, rows in lint.items() if scr not in screens}
                      if isinstance(lint_doc, dict) and lint_doc.get("version") == 3 else {})
    gone = {}
    for scr, cell in removed:
        gone.setdefault(scr, []).append(cell)
    removed_screens = sorted(s for s in gone if s not in screens)

    n_unstable = sum(1 for s in screens.values() if s["status"] == "changed" and s.get("unstable"))
    n_changed = sum(1 for s in screens.values() if s["status"] == "changed") - n_unstable
    n_new = sum(1 for s in screens.values() if s["status"] == "new")
    now = now or datetime.datetime.now(datetime.timezone.utc)
    digest = {
        "snapshot": sid, "previous": prev_id, "sha": meta.get("sha"), "commit_subject": meta.get("commit_subject"),
        "captured_at_pt": meta.get("captured_at_pt"), "generated_at": now.strftime("%Y-%m-%dT%H:%M:%SZ"),
        "kind": "snapshot" if archived else "candidate", "dir": os.path.relpath(snap, rl.ROOT),
        "pages": f"{rl.PAGES_BASE}snapshots/{sid}/" if archived else None,
        "compare": f"{rl.PAGES_BASE}snapshots/{sid}/compare/" if archived else os.path.relpath(os.path.join(snap, "compare", "index.html"), rl.ROOT),
        "method": {"threshold": rl.THRESHOLD, "measure_dim": rl.MEASURE_DIM, "min_pct": rl.MIN_PCT,
                   "bbox": "fractions [x0, y0, x1, y1] of the image",
                   "unstable": "screens listed in config/capture.json 'unstable' (3D canvas noise run to run): "
                               "their changes are counted apart and sorted after stable changes",
                   "source": ("changes/changes.json (build-snapshot-diff.py: full size, 3x3 fringe filter, "
                              f"max_pct {changes.get('max_pct')})") if changes else "measured here (review_lib.measure)"},
        "counts": {"screens": len(screens), "images": len(cur), "changed_screens": n_changed,
                   "unstable_changed_screens": n_unstable, "new_screens": n_new,
                   "same_screens": len(screens) - n_changed - n_unstable - n_new, "removed_screens": len(removed_screens),
                   "removed_images": len(removed)},
        "sources": {"lint": lint_src, "diff": diff_src},
        **({"unmatched_lint": unmatched_lint} if unmatched_lint else {}),
        "cells": sheets_meta,
        "removed": {"screens": removed_screens, "images": [f"{s}|{c}" for s, c in removed]},
        "cells_not_captured": rl.missing_cells(cur, prev),
        # f1-game commits / PRs of this range, from changes.json (#129 W10; absent when it has none)
        **({k: changes[k] for k in ("commit_range", "commits", "prs") if k in changes} if changes else {}),
        **ext,
        "screens": screens,
    }
    with open(os.path.join(out_dir, "digest.json"), "w") as f:
        json.dump(digest, f, indent=1, ensure_ascii=False)
        f.write("\n")
    md = summary_md(digest)
    with open(os.path.join(out_dir, "digest.md"), "w") as f:
        f.write(md)
    with open(os.path.join(out_dir, "index.html"), "w") as f:
        f.write(page(digest, out_dir))
    with open(os.path.join(out_dir, "all.html"), "w") as f:
        f.write(all_page(digest, out_dir))
    return digest


def rerender_pages(snap):
    """Rewrite digest/index.html and all.html from the existing digest.json (sheets and comparison untouched)."""
    out_dir = os.path.join(snap, "digest")
    with open(os.path.join(out_dir, "digest.json")) as f:
        d = json.load(f)
    for name, body in (("index.html", page(d, out_dir)), ("all.html", all_page(d, out_dir))):
        with open(os.path.join(out_dir, name), "w") as f:
            f.write(body)
    return d


def sheet_img(s, alt, out_dir=None):
    """<img> for a contact sheet with its intrinsic width/height (#129 W6). Without them every lazy image is
    0x0 at load, sits inside the lazy-load margin and downloads at once (5 MB on open). Sizes come from the
    sheet entry ("w"/"h"), else from the file's header (older digests)."""
    e = html.escape
    w, h = s.get("w"), s.get("h")
    if not (w and h) and out_dir:
        try:
            from PIL import Image
            with Image.open(os.path.join(out_dir, s["file"])) as im:
                w, h = im.size
        except (OSError, ImportError):
            w = h = None
    size = f' width="{int(w)}" height="{int(h)}"' if w and h else ""
    return f'<img loading="lazy" decoding="async"{size} src="{e(s["file"])}" alt="{e(alt)}">'


def top_changes(d, n=10):
    rows = []
    for scr, s in d["screens"].items():
        for cell, c in s["cells"].items():
            if c["status"] == "changed" and not s.get("unstable"):
                rows.append((c["pct"] if c["pct"] is not None else 101, scr, cell))
    return sorted(rows, key=lambda r: (-r[0], r[1], r[2]))[:n]


def headline(d):
    c = d["counts"]
    if not d["previous"]:
        return f"First snapshot: {c['screens']} screens, {c['images']} images. Nothing to compare against."
    bits = [f"{c['changed_screens']} of {c['screens']} screens changed vs {d['previous']}"
            + (f" (+{c['unstable_changed_screens']} unstable, likely 3D noise)" if c.get("unstable_changed_screens") else "")]
    top = top_changes(d, 1)
    if top:
        pct, scr, cell = top[0]
        bits.append(f"biggest: {scr} {'?' if pct > 100 else pct}% ({cell})")
    if c["new_screens"]:
        bits.append(f"{c['new_screens']} new screens")
    if c["removed_screens"]:
        bits.append(f"{c['removed_screens']} screens gone")
    new_cells = [k for k, v in d["cells"].items() if v["new_cell"]]
    if new_cells:
        bits.append("new cells " + ", ".join(new_cells))
    if d.get("cells_not_captured"):
        bits.append("not captured this time: " + ", ".join(d["cells_not_captured"]))
    return "; ".join(bits) + "."


def summary_md(d):
    c = d["counts"]
    L = [f"# Review digest · {d['snapshot']}", "",
         headline(d), "",
         f"- Compare site: {d['compare']}",
         f"- Commit: `{(d.get('sha') or '')[:10]}` {d.get('commit_subject') or ''}",
         f"- Baseline: {d['previous'] or 'none'}" + (" · this is a candidate (not archived)" if d.get("kind") == "candidate" else ""),
         f"- Images: {c['images']} across {len(d['cells'])} cells; screens new {c['new_screens']}, "
         f"changed {c['changed_screens']}, unstable-changed {c.get('unstable_changed_screens', 0)}, "
         f"same {c['same_screens']}, gone {c['removed_screens']}"]
    unst = sorted(s for s, v in d["screens"].items() if v.get("unstable") and v["status"] == "changed")
    if unst:
        L.append(f"- Unstable screens (3D canvas noise; ignore pixel change unless the UI itself differs): {', '.join(unst)}")
    lint_n, lint_counts, lint_new = lint_totals(d)
    counts_text = f"{lint_counts['error']} error, {lint_counts['warn']} warning, {lint_counts['info']} informational"
    if lint_counts["other"]:
        counts_text += f", {lint_counts['other']} unspecified/other"
    L.append(f"- Lint: {lint_n} findings ({counts_text}; {lint_new} new error/warning) from `{d['sources']['lint']}` "
             "(individual finding rows, including informational; not unique bugs)"
             if d["sources"]["lint"] else "- Lint: no lint.json in this snapshot")
    if d.get("unmatched_lint"):
        L.append(f"- Lint rows without a matching screenshot screen: {sum(map(len, d['unmatched_lint'].values()))} "
                 "(retained under unmatched_lint in digest.json)")
    if d["sources"]["diff"]:
        L.append(f"- Snapshot-diff data: `{d['sources']['diff']}` (per-screen under `screens.<id>.diff`)")
    top = top_changes(d)
    if top:
        L += ["", "## Biggest changes", "", "| screen | cell | % changed |", "|---|---|---|"]
        L += [f"| {scr} | {cell} | {'?' if pct > 100 else pct} |" for pct, scr, cell in top]
    al = alias_lines(d)
    if al:
        L += ["", "## Near-duplicate screens (config/screen-aliases.json)", ""] + [f"- {t}" for _, t in al]
    for x in d.get("not_applicable") or []:
        L.append(f"- Not shot by design in some cells: {', '.join(sorted(x['screens']))}: {x['reason']}")
    if d.get("all_sheets"):
        L += ["", f"All screens: [all.html](all.html) ({sum(len(v['sheets']) for v in d['all_sheets'].values())} sheets)"]
    L += ["", "## Contact sheets", ""]
    for cell, v in d["cells"].items():
        tag = " (new cell)" if v["new_cell"] else ""
        if not v["sheets"]:
            L.append(f"- {cell}{tag}: no changes ({v['images']} images)")
            continue
        L.append(f"- {cell}{tag}: {v['changed']} changed, {v['new']} new of {v['images']}: " +
                 ", ".join(f"[{s['file']}]({s['file']})" for s in v["sheets"]) +
                 (f"; not on sheets: {', '.join(v['not_on_sheets'][:20])}{' …' if len(v['not_on_sheets']) > 20 else ''}" if v["not_on_sheets"] else ""))
    if d["removed"]["screens"]:
        g = d["removed"]["screens"]
        L += ["", f"## Gone since previous ({len(g)})", "", ", ".join(g[:40]) + (f" … (+{len(g) - 40}, see digest.json)" if len(g) > 40 else "")]
    if lint_n:
        L += ["", "## Lint findings", "", "Up to five per screen; see digest.json for all findings.", ""]
        groups = {scr: s.get("lint", []) for scr, s in d["screens"].items()}
        groups.update(d.get("unmatched_lint", {}))
        for scr, findings in groups.items():
            for f in findings[:5]:
                if isinstance(f, dict) and f.get("profile") and f.get("form"):
                    label = f"{scr} ({f['profile']}/{f['form']})"
                    msg = ": ".join(str(x) for x in (f.get("rule"), f.get("detail") or f.get("message")) if x)
                    L.append(f"- {label}: {msg or json.dumps(f)[:120]}")
                else:
                    msg = f.get("message") or f.get("rule") or json.dumps(f)[:120] if isinstance(f, dict) else str(f)
                    L.append(f"- {scr}: {msg}")
    return "\n".join(L) + "\n"


def page(d, out_dir=None):
    e = html.escape
    parts = []
    for cell, v in d["cells"].items():
        for s in v["sheets"]:
            parts.append(f'<figure><a href="{e(s["file"])}">{sheet_img(s, f"{cell} contact sheet", out_dir)}</a>'
                         f'<figcaption>{e(cell)} · {e(", ".join(s["screens"]))}</figcaption></figure>')
    top = "".join(f"<li><b>{e(scr)}</b> · {e(cell)} · {'?' if pct > 100 else pct}%</li>" for pct, scr, cell in top_changes(d))
    return f"""<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="color-scheme" content="dark light">
<title>Review digest {e(d['snapshot'])}</title>
<style>
:root{{--bg:#0b0b0d;--text:#f2f2f4;--muted:#a0a0aa;--line:#2c2c33}}
@media (prefers-color-scheme: light){{:root{{--bg:#f4f4f6;--text:#141417;--muted:#5b5b66;--line:#d6d6dc}}}}
body{{margin:0;background:var(--bg);color:var(--text);font:15px/1.45 -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif;
 padding:env(safe-area-inset-top) max(12px,env(safe-area-inset-right)) env(safe-area-inset-bottom) max(12px,env(safe-area-inset-left))}}
main{{max-width:1200px;margin:0 auto}} h1{{font-size:1.2rem;overflow-wrap:anywhere}} a{{color:#ff5a4f}}
.meta{{color:var(--muted)}} figure{{margin:14px 0}} img{{width:100%;height:auto;display:block;border:1px solid var(--line);border-radius:8px}}
figcaption{{color:var(--muted);font-size:.85rem;overflow-wrap:anywhere}} .grid{{display:grid;gap:8px}}
@media (min-width:800px){{.grid{{grid-template-columns:1fr 1fr}}}}
</style></head><body><main>
<h1>Review digest · {e(d['snapshot'])}</h1>
<p>{e(headline(d))}</p>
<p class="meta"><a href="all.html">All screens</a> · <a href="../compare/">Compare site</a> · <a href="digest.json">digest.json</a> · <a href="digest.md">digest.md</a>{' · <a href="../../../">Archive</a>' if d.get("kind") != "candidate" else ""}</p>
{f"<h2>Biggest changes</h2><ol>{top}</ol>" if top else ""}
<div class="grid">{"".join(parts) or "<p>No new or changed screens.</p>"}</div>
</main></body></html>
"""


def alias_lines(d):
    """[(screen, text)] one line per declared near-duplicate, with the measured % per cell."""
    out = []
    for scr, a in (d.get("aliases") or {}).items():
        m = ", ".join(f"{c} {'same image' if v['same'] else ('?' if v['pct'] is None else str(v['pct']) + '%')}"
                      for c, v in a["cells"].items())
        out.append((scr, f"{scr} is a{'n' if a['kind'] == 'alias' else ''} {a['kind']} of {a['of']}: {a['why']}"
                         + (f" Measured: {m}." if m else "")))
    return out


def alt_all(cell, s):
    return f"{cell} screens {s['screens'][0]} to {s['screens'][-1]}" if s.get("screens") else f"{cell} screens"


def all_page(d, out_dir=None):
    """digest/all.html: every screen of the snapshot on contact sheets, one section per cell (phone first)."""
    e = html.escape
    cells = d.get("all_sheets") or {}
    nav = "".join(f'<a href="#{e(c.replace("/", "-"))}">{e(c)}</a>' for c in cells)
    secs = []
    for c, v in cells.items():
        figs = "".join(f'<figure><a href="{e(s["file"])}">{sheet_img(s, alt_all(c, s), out_dir)}</a>'
                       f'<figcaption>{i + 1}/{len(v["sheets"])} · {e(", ".join(s["screens"]))}</figcaption></figure>'
                       for i, s in enumerate(v["sheets"]))
        secs.append(f'<section id="{e(c.replace("/", "-"))}"><h2>{e(c)} <small>{v["images"]} screens</small></h2>{figs}</section>')
    al = "".join(f"<li>{e(t)}</li>" for _, t in alias_lines(d))
    na = "".join(f"<li><b>{e(', '.join(sorted(x['screens'])))}</b>: {e(x['reason'])}</li>" for x in d.get("not_applicable") or [])
    sus = "".join(f"<li>{e(' = '.join(x['screens']))} · near-identical in {len(x['cells'])}/{x['shared_cells']} cells"
                  f"{' (same image)' if x['identical'] else ''}{' · declared' if x['declared'] else ''}</li>"
                  for x in (d.get("suspected_duplicates") or [])[:30])
    return f"""<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="color-scheme" content="dark light">
<title>All screens {e(short(d['snapshot']))}</title>
<style>
:root{{--bg:#0b0b0d;--text:#f2f2f4;--muted:#a0a0aa;--line:#2c2c33;--panel:#151518}}
@media (prefers-color-scheme: light){{:root{{--bg:#f4f4f6;--text:#141417;--muted:#5b5b66;--line:#d6d6dc;--panel:#fff}}}}
*{{box-sizing:border-box}} html,body{{max-width:100%;overflow-x:clip}}
body{{margin:0;background:var(--bg);color:var(--text);font:15px/1.45 -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif;
 padding:0 max(12px,env(safe-area-inset-right)) env(safe-area-inset-bottom) max(12px,env(safe-area-inset-left))}}
main{{max-width:1200px;margin:0 auto}} h1{{font-size:1.15rem;margin:12px 0 4px;overflow-wrap:anywhere}} h2{{font-size:1rem;margin:18px 0 6px}}
h2 small{{color:var(--muted);font-weight:normal}} a{{color:#ff5a4f}} .meta{{color:var(--muted);margin:0 0 6px}}
nav{{position:sticky;top:0;z-index:2;display:flex;gap:6px;overflow-x:auto;padding:8px 0;background:var(--bg);border-bottom:1px solid var(--line);scrollbar-width:none}}
nav a{{flex:none;min-height:44px;display:inline-flex;align-items:center;padding:0 12px;border:1px solid var(--line);border-radius:22px;background:var(--panel);color:var(--text);text-decoration:none;white-space:nowrap}}
section{{scroll-margin-top:64px}} figure{{margin:10px 0}} img{{width:100%;height:auto;display:block;border:1px solid var(--line);border-radius:8px}}
figcaption{{color:var(--muted);font-size:.8rem;overflow-wrap:anywhere}} details{{margin:8px 0}} li{{margin:4px 0;overflow-wrap:anywhere}}
@media (min-width:900px){{section{{display:grid;grid-template-columns:1fr 1fr;gap:0 12px}} section h2{{grid-column:1/-1}}}}
</style></head><body><main>
<h1>All screens · {e(d['snapshot'])}</h1>
<p class="meta">Every screen of the snapshot, labelled, one set of sheets per cell. Tap a sheet for full size.
<a href="./">Digest</a> · <a href="../../../latest/gallery/">Gallery</a> · <a href="../compare/">Compare site</a></p>
<nav aria-label="Cell">{nav}</nav>
{f"<details><summary>Near-duplicate screens</summary><ul>{al}</ul></details>" if al else ""}
{f"<details><summary>Not shot in some cells, by design</summary><ul>{na}</ul></details>" if na else ""}
{f"<details><summary>Near-identical pairs found by the scan</summary><ul>{sus}</ul></details>" if sus else ""}
{"".join(secs) or "<p>No images.</p>"}
</main></body></html>
"""


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("snapshot", nargs="?", help="snapshot or candidate: id or path")
    ap.add_argument("--site", default=None)
    ap.add_argument("--prev", "--vs", dest="prev", default=None,
                    help="baseline snapshot/candidate (id or path). Default: the snapshot before it; for a candidate, "
                         "the newest archived snapshot. 'none' for no baseline")
    ap.add_argument("--out", default=None, help="output dir (default <snapshot>/digest)")
    ap.add_argument("--per-sheet", type=int, default=12)
    ap.add_argument("--max-sheets", type=int, default=3, help="contact sheets per cell (the rest are listed by name)")
    ap.add_argument("--all", action="store_true", help="(re)build the digest of every archived snapshot")
    ap.add_argument("--pages-only", action="store_true",
                    help="only re-render index.html and all.html from an existing digest.json (sheets untouched)")
    ap.add_argument("--extras-only", action="store_true",
                    help="only add/refresh all-screens sheets, aliases, duplicates scan and n/a cells in an existing "
                         "digest (keeps its comparison with a previous snapshot that may be pruned)")
    args = ap.parse_args()
    if args.all:
        site = os.path.abspath(args.site or os.path.join(rl.ROOT, "site"))
        jobs = [(sid, os.path.join(site, "snapshots", sid)) for sid in rl.snapshots_oldest_first(site)]
    elif args.snapshot:
        site, sid, d = rl.resolve_snapshot(args.snapshot, args.site)
        jobs = [(sid, d)]
    else:
        ap.error("give a SNAPSHOT or --all")
    for sid, d in jobs:
        if args.pages_only and os.path.isfile(os.path.join(d, "digest", "digest.json")):
            rerender_pages(d)
            print(f"{sid}: pages re-rendered")
            continue
        if args.extras_only:
            if not os.path.isfile(os.path.join(d, "digest", "digest.json")):
                print(f"{sid}: no digest yet, building it")
            else:
                dg = refresh_extras(site, d)
                print(f"{sid}: extras refreshed ({sum(len(v['sheets']) for v in dg['all_sheets'].values())} all-screens sheets)")
                continue
        if args.prev == "none":
            prev = None
        elif args.prev:
            prev = rl.resolve_snapshot(args.prev, site)[2]
        elif rl.is_archived(site, d):
            p = rl.previous_snapshot(site, sid)
            prev = p and os.path.join(site, "snapshots", p)
        else:
            order = rl.snapshots_oldest_first(site)
            prev = order and os.path.join(site, "snapshots", order[-1])
        dg = build(site, d, prev, args.per_sheet, args.max_sheets, out_dir=args.out if not args.all else None)
        print(f"{sid}: {headline(dg)}")


if __name__ == "__main__":
    main()
