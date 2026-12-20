"""Per-cell detail for screens/<id>.json (#129 W9) and the selector -> screen map dom/selectors.json (#129 W13).

Kept apart from agent_manifest.py (which only calls in), so index.json stays small: these fields are written
to the per-screen files only.

Per cell, next to the existing url / sha256 / dom_url fields (screens/<id>.json screen.cells[<cell>]):
  lint    {counts {error, warn, info}, new, total, top[] {rule, label, sev, selector, text, detail, status,
          box, thumb_url}}: the cell's UI lint findings (lint/lint.json), worst first; null without lint.json
  change  {status, changed, pct, raw_pct, boxes, before_url, after_url, heat_url, base}: the cell's row of
          changes/changes.json vs the previous snapshot; null when changes.json has no row for it
  links   {gallery, compare, lint, changes, review, dom}: deep links to this cell on the site's pages
          (null for a page the snapshot lacks, or lint/changes when the cell has nothing there)

dom/selectors.json: every interactive element with an id (a focusable element, or a button / link / form
control / tab ... role) in any cell's DOM outline, as {"#id": [{screen, cells[], hidden_cells[], role, name}]}.
cells = where it is visible; hidden_cells = in the DOM but hidden there (aria-hidden, inert, no visible box).
"""
import json
import posixpath
import re
from pathlib import Path

SEV = {"error": 0, "warn": 1, "info": 2}
TOP = 5
INTERACTIVE_ROLES = {"button", "link", "tab", "menuitem", "menuitemcheckbox", "menuitemradio", "option", "checkbox",
                     "radio", "switch", "slider", "spinbutton", "textbox", "searchbox", "combobox", "listbox", "treeitem"}
INTERACTIVE_TAGS = {"button", "a", "input", "select", "textarea", "summary"}
SELECTORS_SCHEMA = "apex-ui-selectors/1"


def _load(p):
    try:
        return json.loads(Path(p).read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None


def lint_cells(lint):
    """{(screen, "profile/form"): [finding]} from lint.json (None when there is no lint.json)."""
    if not isinstance(lint, dict):
        return None
    out = {}
    for c in lint.get("cells") or []:
        if c.get("screen") and c.get("profile") and c.get("form"):
            out.setdefault((c["screen"], f"{c['profile']}/{c['form']}"), []).extend(c.get("findings") or [])
    return out


def lint_detail(findings, rules, thumb_url, top=TOP):
    counts = {k: 0 for k in SEV}
    for f in findings:
        if f.get("sev") in counts:
            counts[f["sev"]] += 1
    worst = sorted(findings, key=lambda f: (SEV.get(f.get("sev"), 9), f.get("status") != "new", f.get("rule") or ""))
    return {"counts": counts, "total": len(findings), "new": sum(f.get("status") == "new" for f in findings),
            "top": [{"rule": f.get("rule"), "label": (rules.get(f.get("rule")) or {}).get("label"), "sev": f.get("sev"),
                     "selector": f.get("el"), "text": f.get("text"), "detail": f.get("detail"), "status": f.get("status"),
                     "box": f.get("box"), "thumb_url": thumb_url(f.get("thumb"))} for f in worst[:top]]}


def change_rows(changes):
    """{(screen, "profile/form"): row} from changes.json rows."""
    out = {}
    for r in (changes or {}).get("rows") or []:
        if r.get("screen") and r.get("profile") and r.get("form"):
            out[(r["screen"], f"{r['profile']}/{r['form']}")] = r
    return out


def change_detail(row, changes_rel, url, base):
    def u(p):
        return url(posixpath.normpath(posixpath.join(changes_rel, p))) if p else None
    st = row.get("status")
    return {"status": st, "changed": st in ("changed", "added", "unstable"), "pct": row.get("pct"),
            "raw_pct": row.get("raw_pct"), "boxes": row.get("boxes") or [], "before_url": u(row.get("before")),
            "after_url": u(row.get("after")), "heat_url": u(row.get("heat")), "base": base}


def card_id(key):
    """The changes page's card id for a row key (build-snapshot-diff.py card(): "c-" + key, [^a-z0-9_-] -> _)."""
    return "c-" + re.sub(r"[^a-z0-9_-]", "_", key or "", flags=re.I)


def build(site, sdir, rel_snap, url, pages, doms, cells):
    """{screen: {cell: {lint, change, links}}} for every (screen, cell) in cells (the manifest's).

    url(rel) -> absolute URL; pages {gallery, compare, lint, changes, review: site-relative page dir or None};
    doms {(screen, cell): {path, ...}} (agent_manifest._dom_cells)."""
    site, sdir = Path(site), Path(sdir)
    lint = _load(sdir / "lint" / "lint.json")
    lcells = lint_cells(lint)
    rules = (lint or {}).get("rules") or {}
    lint_screens = {s for (s, _), fs in (lcells or {}).items() if fs}
    changes = _load(sdir / "changes" / "changes.json")
    rows = change_rows(changes)
    base = (changes or {}).get("base")

    def thumb_url(t):
        if not t:
            return None
        if "/" in t:
            return url(t)
        if not (site / "assets" / t).is_file() and (sdir / "assets" / t).is_file():
            return url(rel_snap + "assets/" + t)
        return url("assets/" + t)

    out = {}

    def link(page, frag):
        return url(pages[page] + frag) if pages.get(page) else None

    for s, cell in cells:
        prof, _, form = cell.partition("/")
        row = rows.get((s, cell))
        out.setdefault(s, {})[cell] = {
            "lint": None if lcells is None else lint_detail(lcells.get((s, cell)) or [], rules, thumb_url),
            "change": change_detail(row, rel_snap + "changes", url, base) if row else None,
            "links": {
                "gallery": link("gallery", f"#{s}/{form}/{prof}"),
                "compare": link("compare", f"#pair={s}__{form}"),
                "lint": link("lint", f"#{s}") if s in lint_screens else None,
                "changes": link("changes", "#" + card_id(row.get("key"))) if row and row.get("status") == "changed" and row.get("key") else None,
                "review": link("review", f"#screen={s}&cell={cell}"),
                "dom": url((doms.get((s, cell)) or {}).get("path")),
            },
        }
    return out


def enrich(screen, detail):
    """A copy of a manifest screen entry whose cells carry lint / change / links (detail: build()[screen])."""
    if not detail:
        return screen
    return {**screen, "cells": {k: {**c, **(detail.get(k) or {})} for k, c in screen["cells"].items()}}


def _interactive(n):
    return bool(n.get("focus")) or n.get("role") in INTERACTIVE_ROLES or n.get("tag") in INTERACTIVE_TAGS


def _visible(n):
    v = n.get("vis")
    return not n.get("hidden") and not n.get("inert") and isinstance(v, list) and len(v) == 4 and v[2] > 0 and v[3] > 0


def selector_map(site, doms, order, cell_order):
    """{"#id": [{screen, cells, hidden_cells, role, name}]} from every cell's DOM outline (doms: _dom_cells)."""
    site = Path(site)
    rank = {s: i for i, s in enumerate(order)}
    crank = {c: i for i, c in enumerate(cell_order)}
    acc = {}
    for (s, cell), d in doms.items():
        doc = _load(site / d["path"]) or {}
        for n in doc.get("nodes") or []:
            if not n.get("id") or not _interactive(n):
                continue
            e = acc.setdefault("#" + n["id"], {}).setdefault(s, {"screen": s, "cells": set(), "hidden_cells": set(),
                                                                 "role": n.get("role") or n.get("tag"), "name": None})
            (e["cells"] if _visible(n) else e["hidden_cells"]).add(cell)
            if not e["name"] and (n.get("name") or n.get("text")):
                e["name"] = (n.get("name") or n.get("text"))[:80]
    out = {}
    for sel in sorted(acc):
        lst = []
        for s in sorted(acc[sel], key=lambda x: (rank.get(x, len(rank)), x)):
            e = acc[sel][s]
            srt = lambda cs: sorted(cs - (e["cells"] if cs is e["hidden_cells"] else set()), key=lambda c: (crank.get(c, 99), c))
            lst.append({"screen": s, "cells": srt(e["cells"]), "hidden_cells": srt(e["hidden_cells"]),
                        "role": e["role"], "name": e["name"]})
        out[sel] = lst
    return out


def selectors_doc(m, smap, url):
    return {"schema": SELECTORS_SCHEMA, "kind": m.get("kind"), "snapshot": m.get("snapshot"), "sha": m.get("sha"),
            "manifest_url": m.get("manifest_url"),
            "about": "interactive elements with an id in the snapshot's DOM outlines: {\"#id\": [{screen, cells (visible), "
                     "hidden_cells (in the DOM, hidden), role, name}]}; a screen's JSON is url_base + "
                     "'latest/screens/<screen>.json' (candidates: candidates/<id>/screens/)",
            "url_base": m.get("url_base"), "count": len(smap), "selectors": smap}
