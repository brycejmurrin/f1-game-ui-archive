"""Mobile-first screenshot gallery for the newest snapshot: site/latest/gallery/index.html.

The page is a small static shell with the snapshot's screens inlined as JSON (<script id="gallery-data">);
the app itself is shared in site/gallery/ (gallery.mjs, gallery-core.mjs, gallery.css), like site/review/.
Images are the snapshot's own compare images: content-addressed site/assets/<sha256>.<ext> files (stored
as "<sha256>.<ext>" and resolved against "../../assets/"), or, for a manual snapshot that was not packed
yet, the relative path to its compare/web/ file. Nothing is copied. The "changed" dot per screen x form
comes from the snapshot's digest/digest.json (review-digest.py), else changes/changes.json.
Near-duplicate screens (config/screen-aliases.json) get an "alias of X" / "variant of X" badge, and forms a
screen is not shot in by design (scripts/site/screen_meta.py: hud-mock has no portrait layout, touch-only or
mouse-only doors) are explained under the grid (#74). The ▦ button opens the all-screens contact sheets.
The viewer shows each screen's "last changed <date> at <sha>" from the screen ledger (state/screen-ledger.json,
scripts/site/screen_history.py) with its newest changes in the tooltip, linked to screens/<id>/#ledger.

build-archive-index.py calls build() on every run (publish.py, deploy-pages.yml after the prune + pack
steps, capture-snapshot.yml's prune reindex), so the gallery always shows the newest snapshot.
Standard library only.
"""
import html
import json
import os
import shutil
from pathlib import Path

import review_lib as rl
import screen_history
import screen_meta

APP_DIR = "gallery"                 # site/gallery/: shared app files
OUT_DIR = Path("latest") / "gallery"  # site/latest/gallery/index.html
ASSETS_URL = "../../assets/"
APP_FILES = ("gallery.mjs", "gallery-core.mjs", "gallery.css")
REPO_SITE = Path(__file__).resolve().parents[2] / "site"
HUD = "HUD"
# Short chip labels for the compare site's areas (unknown areas keep their own name).
AREA_LABELS = {"Data, Learn & Extras": "Data/Learn/Extras", "In-Race / Post-Race": "In-Race/Post-Race"}
FORMS = screen_meta.FORMS


def group_of(screen, area):
    """Chip a screen belongs to: the race HUD shots (hud*, hudmock-*) get their own chip."""
    if screen == "hud" or screen.startswith("hud"):
        return HUD
    return area or "Other"


def _img(site, snap, gal, src):
    """An img src as written in compare/index.html -> "<hash>.<ext>" (in site/assets) or a path from gal."""
    if not src:
        return None
    rec = rl._image(str(snap), str(site), src)
    ext = os.path.splitext(src)[1]
    if rec["hash"] and (Path(site) / "assets" / (rec["hash"] + ext)).is_file():
        return rec["hash"] + ext
    if rec["local"]:
        return os.path.relpath(rec["local"], gal).replace(os.sep, "/")
    return None


def changed_cells(snap):
    """({(screen, form)} that changed vs the previous snapshot, previous id, changed screen count) or Nones."""
    d = Path(snap)
    try:
        dg = json.loads((d / "digest" / "digest.json").read_text())
    except (OSError, ValueError):
        dg = None
    if dg and dg.get("previous"):
        out = set()
        for scr, s in (dg.get("screens") or {}).items():
            for cell, c in (s.get("cells") or {}).items():
                if c.get("status") in ("changed", "new"):
                    out.add((scr, cell.split("/")[-1]))
        n = (dg.get("counts") or {})
        return out, dg["previous"], n.get("changed_screens", 0) + n.get("new_screens", 0)
    try:
        ch = json.loads((d / "changes" / "changes.json").read_text())
    except (OSError, ValueError):
        return None, None, None
    out = {(r["screen"], r["form"]) for r in ch.get("rows") or []
           if r.get("status") not in (None, "unchanged", "same") and r.get("screen") and r.get("form")}
    return out, ch.get("base"), ch.get("screens_changed", len({s for s, _ in out}))


# Per-profile key in a cell (gallery-core.mjs KEY): "w" for light, since "l" is a cell's lint (#129 W12).
KEY = {"default": "d", "bryce": "b", "light": "w"}


def lint_cells(snap):
    """{(screen, form): {"d"|"b": [findings, n/a]}} from the snapshot's lint/lint.json (error + warn only).
    n/a = the intended HUD layout (build-lint-page.py marks those "na"): the gallery shows them as a badge."""
    try:
        doc = json.loads((Path(snap) / "lint" / "lint.json").read_text())
    except (OSError, ValueError):
        return {}
    out = {}
    for c in doc.get("cells") or []:
        fs = [f for f in c.get("findings") or [] if f.get("sev") in ("error", "warn")]
        if not fs or c.get("profile") not in rl.PROFILES:
            continue
        na = sum(1 for f in fs if f.get("na"))
        out.setdefault((c.get("screen"), c.get("form")), {})[KEY.get(c["profile"], c["profile"][0])] = [len(fs) - na, na]
    return out


def gallery_data(site, m):
    """The JSON the gallery page inlines, for snapshot meta m (load_snapshots() entry)."""
    site = Path(site)
    sid = m["_dir"]
    snap = site / "snapshots" / sid
    gal = site / OUT_DIR
    data = rl.load_compare_data(str(snap))
    changed, prev, n_changed = changed_cells(snap)
    lint = lint_cells(snap)
    areas = list(data.get("areas") or [])
    screens = {}
    for kind in ("pairs", "singles"):
        for e in data.get(kind) or []:
            scr, form = e.get("screen"), e.get("viewport")
            if not scr or not form:
                continue
            img = e.get("img") or e.get("src") or {}
            # lane profiles (light) ride on the entry as img.<profile> (build-compare-site.py VARIANTS)
            profs = ([e["single"]] if kind == "singles" else rl.screen_meta.PAIR_PROFILES) + [v for v in e.get("variants") or [] if v != e.get("single")]
            cell = {}
            for p in profs:
                k = KEY.get(p)
                full = _img(site, snap, gal, img.get(p) or img.get(p + "Thumb")) if k else None
                if full:
                    cell[k] = full
                    cell[k + "t"] = _img(site, snap, gal, img.get(p + "Thumb")) or full
            if not cell:
                continue
            st = e.get("stale")  # images carried from an earlier snapshot (publish.py): {profile key: snapshot id}
            if isinstance(st, dict):
                old = {KEY[p]: st.get("from") for p in profs if KEY.get(p) in cell
                       and (not isinstance(st.get("profiles"), list) or p in st["profiles"])}
                if old:
                    cell["o"] = old
            if changed and (scr, form) in changed:
                cell["c"] = 1
            if (scr, form) in lint:
                cell["l"] = lint[(scr, form)]
            area = e.get("area") or ""
            if area and area not in areas:
                areas.append(area)
            s = screens.setdefault(scr, {"id": scr, "label": e.get("label") or scr, "area": area,
                                         "group": group_of(scr, area), "order": e.get("order", 0), "f": {}})
            s["f"][form] = cell
    groups = []
    for a in areas:
        if any(s["group"] == a for s in screens.values()):
            groups.append(a)
        if a.startswith("In-Race") and any(s["group"] == HUD for s in screens.values()):
            groups.append(HUD)
    for g in sorted({s["group"] for s in screens.values()} - set(groups)):
        groups.append(g)
    al = screen_meta.aliases()
    kids = screen_meta.alias_children(al)
    recipes = screen_meta.recipes()
    na_notes = {}
    for s in screens.values():
        a = al.get(s["id"])
        if a:
            s["dup"] = {"of": a["of"], "kind": a["kind"], "why": a["why"],
                        "label": (screens.get(a["of"]) or {}).get("label") or a["of"]}
        if kids.get(s["id"]):
            s["kids"] = kids[s["id"]]
        na = {f: r for f, r in screen_meta.na_forms(s["id"], recipes).items() if f not in s["f"]}
        if na:
            s["na"] = na
            for f, r in na.items():
                na_notes.setdefault((f, r), []).append(s["id"])
    # Screen ledger (#129 W7): "last changed <date> at <sha>" + the newest changes, linked to screens/<id>/#ledger
    ledger = screen_history.load_ledger(screen_history.ledger_path(site))
    for s in screens.values():
        sm = screen_history.ledger_summary(ledger, s["id"]) if ledger else None
        if sm:
            s["h"] = {"t": screen_history.last_changed_text(sm),
                      "r": [f"{screen_history.pt_label(r['at'])} · {r['short']} · "
                            + "; ".join(x for x in (r["cells"] and "changed: " + ", ".join(r["cells"]),
                                                    r["new_cells"] and "first seen: " + ", ".join(r["new_cells"])) if x)
                            for r in sm["rows"][:4]]}
    rank = {g: i for i, g in enumerate(groups)}
    ordered = sorted(screens.values(), key=lambda s: (rank.get(s["group"], 99), s["order"], s["label"].lower(), s["id"]))
    for s in ordered:
        del s["order"]
    sha = m.get("sha", "")
    return {
        "snapshot": sid, "sha": sha, "short": m.get("short_sha", sha[:10]),
        "captured": m.get("captured_at_pt", m.get("date_label", "")), "previous": prev,
        "changedScreens": n_changed, "assets": ASSETS_URL,
        "groups": [{"id": g, "label": AREA_LABELS.get(g, g)} for g in groups],
        "forms": [f for f in FORMS if any(f in s["f"] for s in ordered)],
        "screens": ordered,
        # cells not shot at this SHA (meta.json capture.degraded): listed under the grid, `missing` ones have no image
        **({"lost": lost} if (lost := ((m.get("capture") or {}).get("degraded") or {}).get("cells")) else {}),
        "na": [{"form": f, "reason": r, "screens": sorted(ids)} for (f, r), ids in sorted(na_notes.items())],
        "links": {"home": "../../", "compare": f"../../snapshots/{sid}/" + (m.get("compare") or {}).get("path", "compare/"),
                  "sheets": f"../../snapshots/{sid}/digest/all.html" if (snap / "digest" / "all.html").is_file() else None,
                  **({"lint": f"../../snapshots/{sid}/lint/"} if (snap / "lint" / "index.html").is_file() else {})},
    }


def _json_script(obj):
    return json.dumps(obj, separators=(",", ":")).replace("</", "<\\/")


def page(data, head_meta=""):
    e = lambda v: html.escape(str(v), quote=True)  # noqa: E731
    # the light-theme profile (#129 W12): a filter button only when the snapshot has light cells
    LIGHT_BTN = ('<button type="button" data-p="light" title="Light theme (a subset of screens, portrait and desktop)">Light</button>'
                 if any("w" in c for s in data.get("screens") or [] for c in (s.get("f") or {}).values()) else "")
    return f"""<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="color-scheme" content="dark light">
<title>Screenshots {e(data.get("short") or "")} — Apex UI Archive</title>
{head_meta}<script>(function(){{try{{var t=localStorage.getItem("apexArchiveTheme");if(t==="light"||t==="dark"){{document.documentElement.setAttribute("data-theme",t);}}}}catch(e){{}}}})();</script>
<link rel="stylesheet" href="../../{APP_DIR}/gallery.css">
<script type="module" src="../../{APP_DIR}/gallery.mjs"></script>
</head>
<body>
<header class="bar" id="bar">
<div class="row">
<a class="ic" href="{e(data["links"]["home"])}" aria-label="Archive home">&#8962;</a>
<input id="q" type="search" placeholder="Search screens" aria-label="Search screens" autocomplete="off" enterkeyhint="search">
{f'<a class="ic" id="sheets" href="{e(data["links"]["sheets"])}" aria-label="All screens on contact sheets" title="All screens on contact sheets">&#9638;</a>' if (data.get("links") or {}).get("sheets") else ""}
<button class="ic" id="theme" type="button" aria-label="Toggle theme">&#127763;</button>
</div>
<div class="chips" id="areas" role="toolbar" aria-label="Area"></div>
<div class="row segs">
<div class="seg" id="forms" role="group" aria-label="Form"></div>
<div class="seg" id="profiles" role="group" aria-label="Profile">
<button type="button" data-p="default">Default</button><button type="button" data-p="bryce">Bryce</button>{LIGHT_BTN}<button type="button" data-p="both">Both</button>
</div>
</div>
</header>
<main>
<p class="snap" id="snap">{e(data.get("short") or "")} &middot; {e(data.get("captured") or "")}</p>
<ul class="grid" id="grid" aria-label="Screens"></ul>
<p class="empty" id="empty" hidden>No screens match.</p>
<div class="na lost" id="lost" hidden></div>
<div class="na" id="na" hidden></div>
</main>
<div class="viewer" id="viewer" role="dialog" aria-modal="true" aria-labelledby="vTitle" hidden>
<div class="vbar">
<button class="ic" id="vClose" type="button" aria-label="Close">&#10005;</button>
<div class="vt"><b id="vTitle"></b><span id="vSub"></span><a id="vHist" hidden></a></div>
<a class="lintb" id="vLint" hidden></a>
<button class="ic" id="vShare" type="button" aria-label="Share link">&#128279;</button>
</div>
<div class="vstage" id="vStage"></div>
<div class="vfoot">
<button class="ic" id="vPrev" type="button" aria-label="Previous screen">&#8249;</button>
<div class="seg" id="vProfiles" role="group" aria-label="Profile">
<button type="button" data-p="default">Default</button><button type="button" data-p="bryce">Bryce</button>{LIGHT_BTN}<button type="button" data-p="both">Both</button>
</div>
<button class="ic" id="vNext" type="button" aria-label="Next screen">&#8250;</button>
</div>
<div class="toast" id="toast" role="status" aria-live="polite"></div>
</div>
<script id="gallery-data" type="application/json">{_json_script(data)}</script>
<noscript><p class="empty">The gallery needs JavaScript. <a href="{e(data["links"]["compare"])}">Open the compare site</a>.</p></noscript>
</body>
</html>
"""


def build(site, snaps, head_meta=""):
    """Write site/latest/gallery/index.html for snaps[0] (newest first). Returns the data written."""
    site = Path(site)
    app = site / APP_DIR
    if app.resolve() != (REPO_SITE / APP_DIR).resolve():  # a --site copy without the app: bring it along
        app.mkdir(parents=True, exist_ok=True)
        for f in APP_FILES:
            shutil.copyfile(REPO_SITE / APP_DIR / f, app / f)
    out = site / OUT_DIR
    out.mkdir(parents=True, exist_ok=True)
    if snaps:
        data = gallery_data(site, snaps[0])
    else:
        data = {"snapshot": None, "short": "", "captured": "No snapshots yet", "assets": ASSETS_URL, "groups": [],
                "forms": [], "screens": [], "links": {"home": "../../", "compare": "../../"}}
    body = page(data, head_meta)
    p = out / "index.html"
    if not p.is_file() or p.read_text(encoding="utf-8") != body:
        p.write_text(body, encoding="utf-8")
    return data
