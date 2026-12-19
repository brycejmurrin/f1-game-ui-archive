#!/usr/bin/env python3
"""Build a snapshot's UI lint page from capture.mjs's lint.json (README "UI lint").

  python3 scripts/build-lint-page.py --lint CAPTURE/lint.json --images CAPTURE --snapshot site/snapshots/<id> \
      [--site site] [--prev site/snapshots/<older>/lint/lint.json | --prev auto]

Writes <snapshot>/lint/{index.html, lint.json, summary.json} and cropped thumbnails (the offending box
drawn on the screenshot) into <site>/assets/<sha256>.webp, shared like the compare images.
Each finding is marked "new" or "still there" against the previous snapshot's lint.json (--prev auto:
the newest other snapshot that has one); findings of the previous snapshot that are gone from cells
captured in both are listed as fixed. Prints summary.json.

summary.json (small, stable; the rolling ui-change-detected issue reads it):
  { "snapshot_id", "sha", "baseline", "previous", "new", "total", "fixed",
    "by_severity": {"error": {"total", "new"}, "warn": {...}, "info": {...}}, "page": "lint/" }
"total"/"new"/"fixed" count error + warn findings only (info is listed on the page, not counted); "na" counts
findings that are the intended layout (INTENDED_HUD), listed as n/a and never counted.
Before diffing, add_canvas_findings() adds minimapBlank from the screenshots (cell "canvases" boxes).
"""
import argparse, hashlib, html, io, json, os, re, sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
from snapshot_order import snapshot_sort_key  # noqa: E402

SEVS = ["error", "warn", "info"]
COUNTED = ("error", "warn")
SEV_LABEL = {"error": "Errors", "warn": "Warnings", "info": "Info"}
SEV_COLOR = {"error": (230, 40, 60), "warn": (245, 166, 35), "info": (90, 150, 255)}
MAX_THUMBS = 400
PAD = 28  # CSS px of context around the box


def norm(s):
    return " ".join(str(s or "").split())[:40]


NUM_RE = re.compile(r"[+-]?\d+(?:[.,:]\d+)*")
WORD_RE = re.compile(r"[^\W\d_]{2,}")
ID_RE = re.compile(r"^#[^\s.]+$")


def stable_text(s):
    """lint.mjs stableText: digits collapse to '#'; a text with no word in it is dropped."""
    t = NUM_RE.sub("#", norm(s))
    return t if WORD_RE.search(t) else ""


def finding_key(cell, f):
    """Same identity as lint.mjs findingKey (an #id alone; otherwise el + stable text), scoped to the cell."""
    el = f.get("el", "") or ""
    k = f'{f["rule"]}|{el}' if ID_RE.match(el) else f'{f["rule"]}|{el}|{stable_text(f.get("text"))}'
    return f'{cell["screen"]}|{cell["profile"]}|{cell["form"]}|{k}'


def diff(cur, prev):
    """Mark each finding of cur new/still against prev (both lint.json docs; prev may be None).
    Returns (cur with f["status"] set, fixed list). Fixed = prev findings missing from a cell linted in both.
    A finding in a cell prev did not lint is "unc" (not compared), never new: coverage changes are not defects."""
    prev_keys, prev_by_key, prev_cells = set(), {}, set()
    if prev:
        for c in prev.get("cells", []):
            prev_cells.add((c["screen"], c["profile"], c["form"]))
            for f in c.get("findings", []):
                k = finding_key(c, f)
                prev_keys.add(k)
                prev_by_key[k] = (c, f)
    cur_keys, cur_cells = set(), set()
    for c in cur.get("cells", []):
        cur_cells.add((c["screen"], c["profile"], c["form"]))
        for f in c.get("findings", []):
            k = finding_key(c, f)
            cur_keys.add(k)
            f["status"] = "still" if k in prev_keys else ("new" if not prev or (c["screen"], c["profile"], c["form"]) in prev_cells else "unc")
    fixed = []
    for k, (c, f) in prev_by_key.items():
        if k not in cur_keys and (c["screen"], c["profile"], c["form"]) in cur_cells:
            fixed.append({"screen": c["screen"], "profile": c["profile"], "form": c["form"], **{x: f.get(x) for x in ("rule", "sev", "el", "text", "detail", "na") if x != "na" or f.get(x)}})
    return cur, fixed


def summarize(doc, fixed, baseline, sid=None, previous=None):
    by = {s: {"total": 0, "new": 0} for s in SEVS}
    na = 0
    for c in doc.get("cells", []):
        for f in c.get("findings", []):
            if f.get("na"):  # intended layout: listed, never counted
                na += 1
                continue
            b = by.setdefault(f["sev"], {"total": 0, "new": 0})
            b["total"] += 1
            if f.get("status") == "new" and not baseline:
                b["new"] += 1
    return {
        "snapshot_id": sid, "sha": doc.get("sha"), "baseline": baseline, "previous": previous,
        "new": None if baseline else sum(by[s]["new"] for s in COUNTED),
        "total": sum(by[s]["total"] for s in COUNTED),
        "fixed": None if baseline else len([f for f in fixed if f.get("sev") in COUNTED]),
        "not_compared": None if baseline else sum(1 for c in doc.get("cells", []) for f in c.get("findings", [])
                                                  if f.get("status") == "unc" and f.get("sev") in COUNTED and not f.get("na")),
        "na": na,
        "by_severity": by, "cells": len(doc.get("cells", [])), "cells_without_lint": doc.get("cells_without_lint"),
        "page": "lint/",
    }


def find_prev(site, sid):
    snaps = []
    for mp in Path(site, "snapshots").glob("*/meta.json"):
        d = mp.parent.name
        if d == sid or not (mp.parent / "lint" / "lint.json").is_file():
            continue
        try:
            snaps.append((snapshot_sort_key(d, json.loads(mp.read_text())), d))
        except ValueError:
            continue
    return max(snaps)[1] if snaps else None


def crop_box(box, vw, vh, iw, ih):
    """CSS-px box -> (crop rect, box rect) in image px, both clamped to the image."""
    sx = iw / vw if vw else 1.0
    sy = ih / vh if vh else sx
    x, y, w, h = box
    bx0, by0 = max(0, round(x * sx)), max(0, round(y * sy))
    bx1, by1 = min(iw, round((x + w) * sx)), min(ih, round((y + h) * sy))
    if bx1 <= bx0 or by1 <= by0:  # entirely off the image: show the nearest edge
        bx0, bx1 = min(max(0, round(x * sx)), iw - 2), min(max(2, round((x + w) * sx)), iw)
        by0, by1 = min(max(0, round(y * sy)), ih - 2), min(max(2, round((y + h) * sy)), ih)
        bx1, by1 = max(bx1, bx0 + 2), max(by1, by0 + 2)
    p = round(PAD * sx)
    c = (max(0, bx0 - p), max(0, by0 - p), min(iw, bx1 + p), min(ih, by1 + p))
    return c, (bx0, by0, bx1, by1)


def thumb(img, box, vw, vh, sev, assets):
    from PIL import ImageDraw
    c, b = crop_box(box, vw, vh, *img.size)
    im = img.crop(c).convert("RGB")
    d = ImageDraw.Draw(im)
    lw = max(2, round(img.size[0] / (vw or img.size[0]) * 2))
    d.rectangle((b[0] - c[0], b[1] - c[1], b[2] - c[0] - 1, b[3] - c[1] - 1), outline=SEV_COLOR.get(sev, (255, 0, 0)), width=lw)
    im.thumbnail((480, 360))
    buf = io.BytesIO()
    im.save(buf, "WEBP", quality=72, method=4)
    data = buf.getvalue()
    name = hashlib.sha256(data).hexdigest() + ".webp"
    os.makedirs(assets, exist_ok=True)
    out = os.path.join(assets, name)
    if not os.path.exists(out):
        with open(out, "wb") as fh:
            fh.write(data)
    return name


def add_thumbs(doc, images, assets, limit=MAX_THUMBS):
    """Thumbnail every error/warn finding that has a box (new ones first), up to limit."""
    try:
        from PIL import Image
    except ImportError:
        return 0
    todo = []
    for c in doc.get("cells", []):
        for f in c.get("findings", []):
            if f["sev"] in COUNTED and f.get("box") and not f.get("na") and not offscreen(f["box"], c.get("vw"), c.get("vh")):
                todo.append((0 if f.get("status") == "new" else 1, SEVS.index(f["sev"]), c, f))
    todo.sort(key=lambda t: (t[0], t[1]))
    cache, n = {}, 0
    for _, _, c, f in todo[:limit]:
        p = os.path.join(images, "images", c["profile"], c["form"], f'{c["screen"]}.png')
        if p not in cache:
            cache.clear()
            cache[p] = Image.open(p) if os.path.isfile(p) else None
        img = cache[p]
        if img is None:
            continue
        f["thumb"] = thumb(img, f["box"], c.get("vw"), c.get("vh"), f["sev"], assets)
        n += 1
    return n


def e(v):
    return html.escape(str(v), quote=True)


# ---- minimapBlank (#76 row 7) --------------------------------------------------------------------
# A never-drawn #minimap is a flat square on the shot (#74: a black 173 px box over BRAKE). archiveProbe
# records the canvas box (lint.json cell "canvases"); the pixels come from the screenshot itself, so what
# is checked is what a player sees. Precision first: only when the canvas is the topmost element at its
# centre, at least MIN_SIDE px each way, and both near-uniform AND edge-free. A drawn track is thin
# coloured strokes: on the 2026-12-19 shots 92% one colour but 2.6% (3x) to 6.4% (1x) edge pixels;
# the blank one is 100% one colour with 0% edges.
CANVAS_RULES = {"#minimap": "minimapBlank"}
BLANK_DOMINANT = 0.97   # share of the inset box in one (quantised) colour
BLANK_EDGES = 0.004     # share of pixels with a hard step to the next pixel
EDGE_STEP = 48          # 0-255, the largest channel step that counts as an edge
QUANT = 24              # colour bucket for "one colour" (WebP noise stays in one bucket)
INSET = 0.08            # each side of the box is skipped: frame / border / rounded corners
MIN_SIDE = 24           # CSS px
MINIMAP_RULE = {"sev": "warn", "label": "Minimap blank (never drawn)", "src": "archive"}


def canvas_pixels(img, box, vw, vh):
    """{dominant, edges, colour, size} for the CSS-px box on the screenshot, or None when too small."""
    from PIL import ImageChops
    iw, ih = img.size
    sx = iw / vw if vw else 1.0
    sy = ih / vh if vh else sx
    x, y, w, h = box
    if w < MIN_SIDE or h < MIN_SIDE:
        return None
    x0, y0 = max(0, round((x + w * INSET) * sx)), max(0, round((y + h * INSET) * sy))
    x1, y1 = min(iw, round((x + w * (1 - INSET)) * sx)), min(ih, round((y + h * (1 - INSET)) * sy))
    if x1 - x0 < 8 or y1 - y0 < 8:
        return None
    c = img.crop((x0, y0, x1, y1)).convert("RGB")
    cw, ch = c.size
    if max(cw, ch) > 320:  # speed; a 3 px stroke at 3x still shows as edges at this size
        k = 320 / max(cw, ch)
        c = c.resize((max(8, round(cw * k)), max(8, round(ch * k))))
        cw, ch = c.size
    q = c.point(lambda v: v // QUANT)
    colours = q.getcolors(cw * ch) or []
    n, top = max(colours)
    def edge_share(a, b):
        d = ImageChops.difference(a, b).split()
        m = ImageChops.lighter(ImageChops.lighter(d[0], d[1]), d[2])
        hist = m.histogram()
        return sum(hist[EDGE_STEP:]) / max(1, sum(hist))
    edges = max(edge_share(c.crop((1, 0, cw, ch)), c.crop((0, 0, cw - 1, ch))),
                edge_share(c.crop((0, 1, cw, ch)), c.crop((0, 0, cw, ch - 1))))
    rgb = tuple(min(255, v * QUANT + QUANT // 2) for v in top)
    return {"dominant": n / (cw * ch), "edges": edges, "colour": "#%02x%02x%02x" % rgb, "size": [round(x1 - x0), round(y1 - y0)]}


def is_blank(px):
    return bool(px) and px["dominant"] >= BLANK_DOMINANT and px["edges"] < BLANK_EDGES


def add_canvas_findings(doc, images):
    """Add minimapBlank findings to doc's cells from their screenshots (images/<profile>/<form>/<screen>.png
    under `images`). Idempotent; a cell whose shot is the rotate gate or missing is never flagged. Returns
    the number added (0 without Pillow)."""
    try:
        from PIL import Image
    except ImportError:
        return 0
    rules = doc.setdefault("rules", {})
    added = 0
    for c in doc.get("cells", []):
        p = os.path.join(images, "images", c["profile"], c["form"], f'{c["screen"]}.png')
        if not os.path.isfile(p):  # no shot here (a published lint.json): keep what was measured at publish
            continue
        c["findings"] = [f for f in c.get("findings", []) if f.get("rule") not in CANVAS_RULES.values()]
        cv = c.get("canvases") or {}
        if not cv or any(f.get("rule") == "rotateGate" for f in c["findings"]):
            continue
        img = None
        for sel, rule in CANVAS_RULES.items():
            m = cv.get(sel)
            if not m or not m.get("top") or not m.get("vis"):
                continue
            if img is None:
                img = Image.open(p)
                img.load()
            px = canvas_pixels(img, m["vis"], c.get("vw"), c.get("vh"))
            if not is_blank(px):
                continue
            rules.setdefault(rule, dict(MINIMAP_RULE))
            c["findings"].append({"rule": rule, "sev": rules[rule].get("sev", "warn"), "el": sel, "text": "", "box": m["vis"],
                                  "detail": f'{round(px["dominant"] * 100, 1)}% one colour ({px["colour"]}), '
                                            f'{round(px["edges"] * 100, 2)}% edges: drew nothing'})
            added += 1
    if added and "counts" in doc:
        doc["counts"] = {s: sum(1 for c in doc["cells"] for f in c["findings"] if f["sev"] == s) for s in SEVS}
    return added


# ---- n/a: intended HUD layout (#76 row 7) -------------------------------------------------------
# layout-audit's hudOverlap pairs "<readout>+<control>" (hud-survey-matrix HUD_TARGETS keys). A readout that
# IS the state of the control it sits on overlaps it by design; those findings are listed, marked n/a,
# never counted and never fail ui-lint. Everything else (e.g. map+btn-brake, #74) stays a finding.
INTENDED_HUD = {
    "ot+btn-ot": "the OT readout is the OT button's own charge",
    "aero+btn-aero": "the AERO readout is the AERO button's own state",
    "mirror+hud-mirror-chip": "the mirror chip toggles the mirror it sits on",
    "energy+btn-boost": "the energy bar is drawn on the BOOST button",
}


def na_reason(c, f):
    if f.get("rule") == "hudOverlap":
        pair = str(f.get("el") or "").lstrip("#")
        return INTENDED_HUD.get(pair)
    return None


def mark_na(doc):
    """f["na"] = reason for findings that are the intended layout. Returns how many."""
    n = 0
    for c in doc.get("cells", []):
        for f in c.get("findings", []):
            r = na_reason(c, f)
            if r:
                f["na"] = r
                n += 1
            else:
                f.pop("na", None)
    return n


# ---- page ---------------------------------------------------------------------------------------
FIX = {
    "clipped": "Let the clipping container grow or wrap (min-width: 0; max-width: 100%), or shrink the child so it fits.",
    "overflowX": "Find the element wider than the viewport and give it max-width: 100% / overflow-wrap: anywhere.",
    "offscreen": "Clamp the element to the viewport (minus safe-area insets) after layout and on resize.",
    "underHardware": "Position it from max(<offset>, env(safe-area-inset-*)) so it clears the notch / home bar.",
    "starved": "Give the scroll region the free height (flex: 1; min-height: 0) or move fixed chrome out of it.",
    "tinyTap": "Grow the hit area to at least 24 px (44 px on touch) with padding or a ::after hit slop.",
    "tap44": "Grow the hit area to at least 44 px on touch with padding or a ::after hit slop; the visual can stay.",
    "hudOverlap": "Move the readout or the control so they do not share space in this layout.",
    "mapBlank": "Draw the map as soon as the track is known, or hide the frame until the first draw (data-drawn).",
    "minimapBlank": "Draw #minimap as soon as the track is known, or hide its frame until the first draw (as #sel-preview-map does with data-drawn).",
    "overlap": "Separate the two controls, or make the covered one inert while it is covered.",
    "behindModal": "Make everything outside the open [aria-modal] dialog inert (the inert attribute, or showModal()), or close the dialog first.",
    "contrast": "Raise text/background contrast to 4.5:1 (3:1 for large text): change the text colour per fill or darken the fill.",
    "truncated": "Let the text wrap to two lines, or use a shorter string.",
    "deepScroll": "Split the list into sections or add a filter.",
    "capturedLoading": "Capture quality (archive): the shot was taken while the screen was loading; not an f1-game defect.",
    "rotateGate": "Capture quality (archive): the shot shows the rotate gate; not an f1-game defect.",
}

# lint.mjs lintCell's suppressed reasons (#76): intended layers, counted rather than listed.
SUPPRESSED_LABELS = {
    "overlap_under_fixed_layer": "overlaps under a fixed/sticky layer the control scrolls out of",
    "overlap_tabindex_twin": "overlaps of a tabindex=-1 backdrop under its focusable twin",
    "overlap_inert_behind_modal": "inert controls behind an open modal",
    "contrast_large_text": "contrast results that pass the 3:1 large-text minimum at their rendered size",
    "contrast_disabled": "low-contrast labels on disabled controls (exempt in WCAG 1.4.3)",
    "clipped_text_fits": "clipped boxes whose text glyphs all fit (only empty box space is cut)",
    "clipped_subpixel": "clipped boxes over by at most 1 px on every side (line-box rounding)",
}

CSS = """
:root{--bg:#0d0f14;--panel:#171a22;--panel2:#20242f;--ink:#eef0f5;--mute:#9aa3b5;--line:#2c3140;--acc:#ff7a1a;
--err:#ff4d61;--warn:#f5a623;--info:#5a96ff;--new:#2ecc71;color-scheme:dark}
@media (prefers-color-scheme:light){:root:not([data-theme=dark]){--bg:#f5f6f9;--panel:#fff;--panel2:#eef0f5;--ink:#141821;--mute:#566074;--line:#d9dde6;--err:#d0213a;--warn:#a96500;--info:#2f6bd6;--new:#178a46;color-scheme:light}}
:root[data-theme=light]{--bg:#f5f6f9;--panel:#fff;--panel2:#eef0f5;--ink:#141821;--mute:#566074;--line:#d9dde6;--err:#d0213a;--warn:#a96500;--info:#2f6bd6;--new:#178a46;color-scheme:light}
*{box-sizing:border-box}html{-webkit-text-size-adjust:100%}
body{margin:0;background:var(--bg);color:var(--ink);font:15px/1.45 -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif;overflow-x:hidden}
a{color:inherit}code{font-size:.8rem;overflow-wrap:anywhere}
.top{position:sticky;top:0;z-index:5;background:var(--bg);border-bottom:1px solid var(--line);
padding:max(6px,env(safe-area-inset-top)) max(12px,env(safe-area-inset-right)) 6px max(12px,env(safe-area-inset-left))}
.top .row{display:flex;align-items:center;gap:8px;max-width:1100px;margin:0 auto}
.crumb{flex:1;min-width:0;font-size:.85rem;color:var(--mute);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.crumb b{color:var(--ink)}
.btn,.chip{min-height:44px;min-width:44px;display:inline-flex;align-items:center;justify-content:center;gap:6px;padding:0 12px;
border-radius:12px;border:1px solid var(--line);background:var(--panel);color:var(--ink);font:inherit;font-size:.88rem;text-decoration:none;cursor:pointer}
.chips{display:flex;gap:6px;overflow-x:auto;scrollbar-width:none;padding:6px 0 0;max-width:1100px;margin:0 auto}
.chips::-webkit-scrollbar{display:none}
.chip{flex:none;white-space:nowrap}
.chip[aria-pressed=true]{background:var(--ink);color:var(--bg);border-color:var(--ink)}
.chip i{width:9px;height:9px;border-radius:50%;background:var(--c)}
.stat{font-size:.82rem;color:var(--mute);max-width:1100px;margin:4px auto 0}
.stat b{color:var(--ink)}
main{max-width:1100px;margin:0 auto;padding:8px max(12px,env(safe-area-inset-right)) 40px max(12px,env(safe-area-inset-left))}
.note{color:var(--mute);font-size:.85rem;margin:6px 0 10px}
.about summary{min-height:44px;display:flex;align-items:center;cursor:pointer}
.sev-error{--c:var(--err)}.sev-warn{--c:var(--warn)}.sev-info{--c:var(--info)}
details.scr{background:var(--panel);border-radius:14px;margin:8px 0;scroll-margin-top:130px}
details.scr>summary{min-height:52px;display:flex;align-items:center;gap:8px;padding:6px 12px;cursor:pointer;list-style:none}
details.scr>summary::-webkit-details-marker{display:none}
details.scr>summary::after{content:"\\25B8";margin-left:4px;color:var(--mute);transition:transform .15s}
details.scr[open]>summary::after{transform:rotate(90deg)}
.sname{flex:1;min-width:0;font-weight:650;overflow-wrap:anywhere}
.n{display:inline-flex;align-items:center;gap:4px;font-size:.8rem;color:var(--mute);white-space:nowrap}
.n i{width:8px;height:8px;border-radius:50%;background:var(--c)}
.list{padding:0 8px 8px;display:grid;gap:8px;grid-template-columns:1fr}
@media (min-width:760px){.list{grid-template-columns:repeat(auto-fill,minmax(330px,1fr))}}
.f{background:var(--panel2);border-radius:12px;border-left:4px solid var(--c);display:grid;grid-template-columns:112px 1fr;gap:10px;padding:8px;min-width:0}
.f.nocrop{grid-template-columns:1fr}
.crop{display:block;width:112px;aspect-ratio:4/3;border-radius:8px;overflow:hidden;background:#000;align-self:start}
.crop img{width:100%;height:100%;object-fit:contain;display:block}
.off{display:flex;align-items:center;justify-content:center;text-align:center;font-size:.75rem;color:#fff;padding:4px}
.t{min-width:0;font-size:.86rem}
.t .h{font-weight:650}
.cell{color:var(--mute);font-size:.8rem}
.det{color:var(--mute);font-size:.8rem;overflow-wrap:anywhere}
.cells{color:var(--mute);font-size:.8rem;display:flex;flex-wrap:wrap;gap:4px;align-items:center;margin-top:4px}
.cchip{display:inline-flex;align-items:center;min-height:44px;padding:0 10px;border:1px solid var(--line);border-radius:999px;color:var(--ink);text-decoration:none}
.acts{display:flex;flex-wrap:wrap;gap:6px;margin-top:6px}
.acts .btn{min-height:44px;padding:0 10px;font-size:.8rem}
.tag{display:inline-block;font-size:.7rem;font-weight:700;border-radius:6px;padding:1px 6px;margin-right:4px;vertical-align:1px}
.tag.new{background:var(--new);color:#fff}.tag.still{background:var(--line);color:var(--mute)}.tag.na{background:var(--line);color:var(--ink)}
details.more summary{min-height:44px;display:flex;align-items:center;cursor:pointer;color:var(--mute);font-size:.8rem}
details.more ul{margin:0;padding-left:18px;font-size:.8rem}
table.rows{width:100%;border-collapse:collapse;font-size:.85rem}
table.rows td{border-top:1px solid var(--line);padding:6px 4px;vertical-align:top;overflow-wrap:anywhere}
body.hide-error .f.sev-error,body.hide-warn .f.sev-warn,body.hide-info .f.sev-info,body.only-new .f[data-status=still],
body.only-new .f[data-status=unc],body.only-new .f[data-status=na],.scr.empty{display:none}
.none{padding:16px;color:var(--mute)}
dialog{border:0;padding:0;background:#000;color:#fff;max-width:100vw;max-height:100dvh;width:100vw;height:100dvh;margin:0}
dialog::backdrop{background:#000}
.lb{position:relative;height:100%;display:flex;flex-direction:column}
.lb .bar{display:flex;align-items:center;gap:8px;padding:max(6px,env(safe-area-inset-top)) 10px 6px}
.lb .bar span{flex:1;min-width:0;font-size:.85rem;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.lb .bar .btn{background:#222;color:#fff;border-color:#444}
.lb .stage{flex:1;min-height:0;display:flex;align-items:center;justify-content:center;overflow:auto}
.lb .fig{position:relative;display:inline-block;line-height:0}
.lb .fig img{display:block;max-width:100vw;max-height:calc(100dvh - 70px);width:auto;height:auto}
.lb .box{position:absolute;border:3px solid var(--c,#ff4d61);box-shadow:0 0 0 2px #0009;pointer-events:none}
.toast{position:fixed;left:50%;bottom:max(16px,env(safe-area-inset-bottom));transform:translateX(-50%);background:var(--ink);color:var(--bg);
padding:10px 14px;border-radius:10px;opacity:0;transition:opacity .2s;pointer-events:none;z-index:9}
.toast.on{opacity:1}
"""

JS = r"""
(function(){var B=document.body,K='apexLintView';
function st(){try{return JSON.parse(localStorage.getItem(K)||'null')}catch(e){return null}}
var S=st()||{error:true,warn:true,info:false,onlyNew:false};
function save(){try{localStorage.setItem(K,JSON.stringify(S))}catch(e){}}
function apply(){['error','warn','info'].forEach(function(s){B.classList.toggle('hide-'+s,!S[s])});B.classList.toggle('only-new',!!S.onlyNew);
document.querySelectorAll('[data-filter]').forEach(function(b){var k=b.getAttribute('data-filter');b.setAttribute('aria-pressed',String(!!S[k]))});
document.querySelectorAll('details.scr[id^="s-"]').forEach(function(d){var n=0;d.querySelectorAll('.f').forEach(function(f){var s=(f.className.match(/sev-(\w+)/)||[])[1],st=f.getAttribute('data-status');
if(S[s]&&!(S.onlyNew&&st!=='new'))n++});d.classList.toggle('empty',n===0)});
var v=document.querySelectorAll('details.scr:not(.empty)').length,e=document.getElementById('nothing');if(e)e.hidden=v>0}
document.querySelectorAll('[data-filter]').forEach(function(b){b.addEventListener('click',function(){var k=b.getAttribute('data-filter');S[k]=!S[k];save();apply()})});
var all=document.getElementById('expand');if(all)all.addEventListener('click',function(){var ds=document.querySelectorAll('details.scr:not(.empty)'),open=[].some.call(ds,function(d){return !d.open});
ds.forEach(function(d){d.open=open});all.textContent=open?'Collapse all':'Expand all'});
function hash(){var id=decodeURIComponent(location.hash.slice(1));if(!id)return;var d=document.getElementById('s-'+id)||document.getElementById(id);
if(d&&d.tagName==='DETAILS'){d.open=true;d.scrollIntoView({block:'start'})}}
window.addEventListener('hashchange',hash);
var dlg=document.getElementById('lb'),img=document.getElementById('lbImg'),box=document.getElementById('lbBox'),cap=document.getElementById('lbCap'),gal=document.getElementById('lbGal');
var FIX={};try{FIX=JSON.parse(document.getElementById('fixes').textContent)}catch(e){}
function ab(h){try{return new URL(h,location.href).href}catch(e){return h}}
function q(f,s){var x=f.querySelector(s);return x?x.textContent.trim():''}
function info(f){var d=f.closest('details.scr'),c=q(f,'.cell').split(' · ');return{scr:d?d.id.replace(/^s-/,''):'',prof:c[0],form:c[1],sev:c[2],label:q(f,'.h .l'),el:q(f,'.t>code'),
text:q(f,'.t>q'),det:q(f,'.t>.det'),rule:f.getAttribute('data-rule'),more:+(f.getAttribute('data-more')||0),cells:+(f.getAttribute('data-cells')||1),gal:(f.querySelector('a.gal')||{}).href||''}}
function issue(f){var i=info(f),cr=f.querySelector('a.crop'),im=cr&&cr.querySelector('img'),B=document.body.dataset;
return['**UI lint: '+i.label+'** on `'+i.scr+'` ('+i.prof+' '+i.form+(i.cells>1?' and '+(i.cells-1)+' more cell'+(i.cells>2?'s':''):'')+')','','- Snapshot: '+B.sid+(B.sha?' (f1-game '+B.sha.slice(0,10)+')':''),
'- Rule: `'+i.rule+'` ('+i.sev+')','- Element: `'+(i.el||'?')+'`'+(i.text?' "'+i.text+'"':'')+(i.more?' (+'+i.more+' more, same cause)':''),'- Detail: '+(i.det||'-'),
'- Evidence: '+(cr?ab(cr.getAttribute('data-full')||cr.getAttribute('href')):'(no screenshot)')+(im?' (crop: '+ab(im.getAttribute('src'))+')':''),
'- Gallery: '+i.gal,'- Lint page: '+ab('#'+i.scr),'- Suggested fix: '+(FIX[i.rule]||'Look at the screenshot and decide.')].join('\n')}
function toast(m){var x=document.getElementById('toast');x.textContent=m;x.classList.add('on');setTimeout(function(){x.classList.remove('on')},1500)}
document.addEventListener('click',function(ev){var a=ev.target.closest('a.crop[data-full]');if(a&&dlg&&dlg.showModal){ev.preventDefault();var f=a.closest('.f'),i=info(f);
img.src=a.getAttribute('data-full');img.alt=cap.textContent=i.scr+' · '+i.prof+' '+i.form+': '+i.label+' '+i.el;gal.href=i.gal||'#';
var b=(a.getAttribute('data-box')||'').split(',').map(Number);if(b.length===4&&b.every(isFinite)){box.hidden=false;box.style.left=b[0]+'%';box.style.top=b[1]+'%';box.style.width=b[2]+'%';box.style.height=b[3]+'%';
box.style.setProperty('--c',getComputedStyle(f).getPropertyValue('--c'))}else box.hidden=true;dlg.showModal();return}
var c=ev.target.closest('button.copy');if(c){var t=issue(c.closest('.f'));
if(navigator.clipboard&&navigator.clipboard.writeText)navigator.clipboard.writeText(t).then(function(){toast('Issue text copied')},function(){prompt('Copy',t)});else prompt('Copy',t)}});
var cl=document.getElementById('lbClose');if(cl)cl.addEventListener('click',function(){dlg.close()});
if(dlg)dlg.addEventListener('close',function(){img.removeAttribute('src')});
var th=document.getElementById('theme');if(th)th.addEventListener('click',function(){var r=document.documentElement,t=r.getAttribute('data-theme'),
dark=t?t==='dark':matchMedia('(prefers-color-scheme: dark)').matches,n=dark?'light':'dark';r.setAttribute('data-theme',n);try{localStorage.setItem('apexArchiveTheme',n)}catch(e){}});
apply();hash();})();
"""


def group_cards(items):
    """[(cell, finding)] -> [(cell, [findings])]: one card per cell + rule + detail (one root cause,
    e.g. every child of a container that is 9px too narrow), first-seen order, new findings first."""
    groups, order = {}, []
    for c, f in items:
        k = (c["screen"], c["profile"], c["form"], f["rule"], f.get("detail", ""))
        if k not in groups:
            groups[k] = (c, [])
            order.append(k)
        groups[k][1].append(f)
    for k in order:
        groups[k][1].sort(key=lambda f: (f.get("status") != "new", not f.get("thumb")))
    return [groups[k] for k in order]


def merge_cells(groups):
    """Per-cell groups -> one card per (rule, element, stable text, severity, headline) across cells (#117
    follow-up: GAS 2.5:1 in 6 cells is one row with 5 more cell chips, not 6 rows). The headline is the
    detail up to its first " (" (for contrast, the ratio). Returns [(cell, findings, [other cells])]."""
    out, at = [], {}
    for c, fs in groups:
        f = fs[0]
        k = (f["rule"], f.get("el") or "", stable_text(f.get("text")), f["sev"], bool(f.get("na")),
             (f.get("detail") or "").split(" (")[0])
        if k in at:
            out[at[k]][2].append((c, fs))
            continue
        at[k] = len(out)
        out.append((c, fs, []))
    return out


def cell_label(c):
    return f'{c["screen"]} · {c["profile"]} {c["form"]}'


def full_images(site, snapshot, out_dir):
    """{(screen, profile, form): url relative to out_dir} of the snapshot's full screenshots (compare images)."""
    try:
        import review_lib as rl
        recs = rl.images(str(site), str(snapshot))
    except Exception:  # noqa: BLE001 - best effort: the page still works without full-size links
        return {}
    out = {}
    for (scr, cell), r in recs.items():
        if r.get("local"):
            out[(scr, r["profile"], r["viewport"])] = os.path.relpath(r["local"], out_dir).replace(os.sep, "/")
    return out


def offscreen(box, vw, vh):
    """'70 px off the left' when the box is entirely outside the viewport, else ''."""
    if not box or not vw or not vh:
        return ""
    x, y, w, h = box
    if x + w <= 0:
        return f"{round(-x - w)} px off the left" if x + w < 0 else "off the left edge"
    if x >= vw:
        return f"{round(x - vw)} px off the right"
    if y + h <= 0:
        return f"{round(-y - h)} px off the top"
    if y >= vh:
        return f"{round(y - vh)} px off the bottom"
    return ""


def render(doc, summ, fixed, sid, asset_url, prev_id, full=None, gallery_url="../../../latest/gallery/"):
    full = full or {}
    rules = doc.get("rules", {})
    base = summ["baseline"]
    sha = doc.get("sha")

    def tag(f):
        if f.get("na"):
            return f'<span class="tag na" title="{e(f["na"])}">n/a</span>'
        if base:
            return ""
        if f.get("status") == "unc":
            return '<span class="tag still" title="this cell was not linted in the previous snapshot">not compared</span>'
        return '<span class="tag new">NEW</span>' if f.get("status") == "new" else '<span class="tag still">still there</span>'

    by_screen = {}
    for c in doc.get("cells", []):
        for f in c.get("findings", []):
            by_screen.setdefault(c["screen"], []).append((c, f))
    rank = {s: i for i, s in enumerate(SEVS)}

    def screen_key(kv):
        items = kv[1]
        live = [f for _, f in items if not f.get("na")]
        return (min([rank.get(f["sev"], 9) for f in live] or [9]),
                -sum(1 for f in live if f.get("status") == "new" and f["sev"] in COUNTED),
                -sum(1 for f in live if f["sev"] in COUNTED), kv[0])

    sections = []
    for scr, items in sorted(by_screen.items(), key=screen_key):
        groups = group_cards(sorted(items, key=lambda cf: (bool(cf[1].get("na")), rank.get(cf[1]["sev"], 9),
                                                            cf[1].get("status") != "new", cf[0]["profile"], cf[0]["form"])))
        cards = []
        for c, fs, others in merge_cells(groups):
            f = fs[0]
            sev = f["sev"]
            every = fs + [x for _, xs in others for x in xs]
            status = "na" if f.get("na") else ("new" if any(x.get("status") == "new" for x in every) else f.get("status", ""))
            label = rules.get(f["rule"], {}).get("label", f["rule"])
            key = (c["screen"], c["profile"], c["form"])
            gal = f'{gallery_url}#{c["screen"]}/{c["form"]}/{c["profile"]}'
            fu = full.get(key)
            off = offscreen(f.get("box"), c.get("vw"), c.get("vh"))
            pct = ""
            if f.get("box") and c.get("vw") and c.get("vh"):
                x, y, w, h = f["box"]
                pct = ",".join(f"{v:.2f}" for v in (x / c["vw"] * 100, y / c["vh"] * 100, w / c["vw"] * 100, h / c["vh"] * 100))
            crop = ""
            if off and sev in COUNTED:
                crop = (f'<a class="crop off" href="{e(fu or gal)}"' + (f' data-full="{e(fu)}" data-box="{pct}"' if fu else "") + f'>{e(off)}</a>')
            elif f.get("thumb"):
                crop = (f'<a class="crop" href="{e(fu or asset_url + f["thumb"])}"' + (f' data-full="{e(fu)}" data-box="{pct}"' if fu else "")
                        + f'><img loading="lazy" decoding="async" width="112" height="84" alt="{e(label)}: {e(f.get("el") or "")}" src="{e(asset_url + f["thumb"])}"></a>')
            elif fu and sev in COUNTED:
                crop = f'<a class="crop off" href="{e(fu)}" data-full="{e(fu)}" data-box="{pct}">Full shot</a>'
            more = ""
            if len(fs) > 1:
                lis = "".join(f'<li>{tag(x)}<code>{e(x.get("el"))}</code> {e(x.get("text") or "")}</li>' for x in fs[1:])
                more = f'<details class="more"><summary>+{len(fs) - 1} more, same cause</summary><ul>{lis}</ul></details>'
            if others:
                chips = "".join(f'<a class="cchip" href="{e(gallery_url)}#{e(oc["screen"])}/{e(oc["form"])}/{e(oc["profile"])}">'
                                f'{e(oc["profile"])} · {e(oc["form"])}</a>' for oc, _ in others)
                more += f'<div class="cells">+{len(others)} more cell{"s" if len(others) > 1 else ""}, same finding: {chips}</div>'
            na = f'<div class="det">n/a: {e(f["na"])}</div>' if f.get("na") else ""
            copy = ""
            if sev in COUNTED and not f.get("na"):
                copy = '<button class="btn copy" type="button">Copy issue</button>'
            txt = f' <q>{e(f["text"])}</q>' if f.get("text") else ""
            cards.append(
                f'<article class="f sev-{e(sev)}{"" if crop else " nocrop"}" data-status="{e(status)}" data-rule="{e(f["rule"])}"'
                f'{f" data-more={len(fs) - 1}" if len(fs) > 1 else ""}{f" data-cells={len(others) + 1}" if others else ""}>{crop}<div class="t">'
                f'<div class="h">{tag(f if status != "new" else {"status": "new"})}<span class="l">{e(label)}</span></div>'
                f'<div class="cell">{e(c["profile"])} · {e(c["form"])} · {e(sev)}</div>'
                f'<code>{e(f.get("el"))}</code>{txt}<div class="det">{e(f.get("detail", ""))}</div>{na}{more}'
                f'<div class="acts"><a class="btn gal" href="{e(gal)}">Gallery</a>{copy}</div></div></article>')
        live = [f for _, f in items if not f.get("na")]
        counts = "".join(f'<span class="n sev-{s}"><i></i>{n}</span>' for s in SEVS
                         for n in [sum(1 for f in live if f["sev"] == s)] if n)
        nn = sum(1 for f in live if f.get("status") == "new" and f["sev"] in COUNTED)
        nna = len(items) - len(live)
        badge = (f'<span class="tag new">{nn} NEW</span>' if nn and not base else "") + (f'<span class="tag na">{nna} n/a</span>' if nna else "")
        opened = " open" if any(f["sev"] == "error" and (base or f.get("status") == "new") for f in live) else ""
        sections.append(f'<details class="scr" id="s-{e(scr)}"{opened}><summary><span class="sname">{e(scr)}</span>{badge}{counts}</summary>'
                        f'<div class="list">{"".join(cards)}</div></details>')
    if not sections:
        sections.append('<p class="none">No findings.</p>')
    tail = []
    if fixed:
        rows = "".join(f'<tr><td>{e(cell_label(f))}</td><td>{e(rules.get(f["rule"], {}).get("label", f["rule"]))}: <code>{e(f.get("el"))}</code> {e(f.get("text") or "")}</td></tr>' for f in fixed)
        tail.append(f'<details class="scr" id="gone"><summary><span class="sname">Gone since {e(prev_id)} ({len(fixed)})</span></summary><div class="list"><table class="rows">{rows}</table></div></details>')
    na_rules = [(k, r) for k, r in rules.items() if r.get("na") and not any(f["rule"] == k for _, items in by_screen.items() for _, f in items)]
    if na_rules:
        rows = "".join(f'<tr><td>{e(r.get("label", k))} <code>{e(k)}</code></td><td><span class="tag na">n/a</span>{e(r["na"])}</td></tr>' for k, r in na_rules)
        tail.append(f'<details class="scr" id="na"><summary><span class="sname">Rules not measured here ({len(na_rules)})</span></summary><div class="list"><table class="rows">{rows}</table></div></details>')

    by = summ["by_severity"]
    if base:
        stat = f'<b>{summ["total"]}</b> errors + warnings · first linted snapshot'
    else:
        unc = summ.get("not_compared") or 0
        stat = (f'<b>{summ["new"]}</b> new · <b>{summ["total"] - summ["new"] - unc}</b> still · '
                + (f'<b>{unc}</b> not compared · ' if unc else "")
                + f'<b>{summ["fixed"]}</b> gone · vs <a href="../../{e(prev_id)}/lint/">{e(prev_id)}</a>')
    if summ.get("na"):
        stat += f' · {summ["na"]} n/a'
    chips = "".join(f'<button class="chip sev-{s}" type="button" data-filter="{s}" aria-pressed="true"><i></i>{SEV_LABEL[s]} {by[s]["total"]}</button>' for s in SEVS)
    if not base:
        chips += '<button class="chip" type="button" data-filter="onlyNew" aria-pressed="false">New only</button>'
    chips += '<button class="chip" type="button" id="expand">Expand all</button>'
    capped = sum(sum((c.get("capped") or {}).values()) for c in doc.get("cells", []))
    note = f' {capped} more findings over the per-rule cap are counted in lint.json only.' if capped else ""
    nl = doc.get("cells_without_lint") or 0
    if nl:
        note += f' {nl} shot cell(s) have no lint (lint.json not_linted lists them and why).'
    if doc.get("below_house_floor"):
        note += (f' {doc["below_house_floor"]} tap targets are under the house floor but at least 44 px on touch'
                 f' (24 px with a mouse): counted, not listed.')
    sup = doc.get("suppressed") or {}
    if sum(sup.values()):
        note += " Not listed by design (counted in lint.json suppressed): " + ", ".join(
            f"{v} {SUPPRESSED_LABELS.get(k, k)}" for k, v in sorted(sup.items()) if v) + "."
    return f"""<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="color-scheme" content="dark light">
<title>UI lint · {e(sid)}</title>
<script>try{{var t=localStorage.getItem("apexArchiveTheme");if(t==="light"||t==="dark")document.documentElement.setAttribute("data-theme",t)}}catch(e){{}}</script>
<style>{CSS}</style></head>
<body data-sid="{e(sid)}" data-sha="{e(sha or "")}">
<header class="top">
<div class="row"><a class="btn" href="../../../" aria-label="Archive home">&#8962;</a>
<span class="crumb"><b>UI lint</b> · {e(sid)}</span>
<a class="btn" href="{e(gallery_url)}">Gallery</a><button class="btn" id="theme" type="button" aria-label="Toggle theme">&#9680;</button></div>
<div class="chips" role="toolbar" aria-label="Filter findings">{chips}</div>
<p class="stat">{stat}</p>
</header>
<main>
<details class="note about"><summary>About these findings</summary>Measured in the page right before each screenshot: f1-game's own layout-audit probe at this SHA, plus the archive's contrast, overlap, touch-target and minimap checks. Heuristics: a finding is a place to look, not a verdict. Tap a crop for the full screenshot; "n/a" marks the intended HUD layout (listed, never counted).{note}</details>
{"".join(sections)}
<p class="none" id="nothing" hidden>Nothing matches these filters.</p>
{"".join(tail)}
<p class="note"><a href="lint.json">lint.json</a> · <a href="summary.json">summary.json</a> · <a href="{e(gallery_url)}">Screenshot gallery</a></p>
</main>
<dialog id="lb" aria-label="Full screenshot"><div class="lb"><div class="bar"><button class="btn" id="lbClose" type="button" aria-label="Close">&#10005;</button>
<span id="lbCap"></span><a class="btn" id="lbGal" href="#">Gallery</a></div>
<div class="stage"><div class="fig"><img id="lbImg" alt=""><div class="box" id="lbBox" hidden></div></div></div></div></dialog>
<div class="toast" id="toast" role="status" aria-live="polite"></div>
<script id="fixes" type="application/json">{json.dumps(FIX, separators=(",", ":")).replace("</", "<\\/")}</script>
<script>{JS}</script></body></html>
"""


def build(lint_path, images, snapshot, site, prev="auto", asset_url="../../../assets/", asset_store=None):
    doc = json.load(open(lint_path))
    sid = os.path.basename(os.path.normpath(snapshot))
    prev_id, prev_doc = None, None
    if prev == "auto":
        prev_id = find_prev(site, sid)
        if prev_id:
            prev = os.path.join(site, "snapshots", prev_id, "lint", "lint.json")
    elif prev:
        prev_id = os.path.basename(os.path.dirname(os.path.dirname(os.path.abspath(prev))))
    if prev and prev != "auto" and os.path.isfile(prev):
        prev_doc = json.load(open(prev))
    baseline = prev_doc is None
    add_canvas_findings(doc, images)
    mark_na(doc)
    if prev_doc:
        mark_na(prev_doc)
    doc, fixed = diff(doc, prev_doc)
    fixed = [f for f in fixed if not f.get("na")]
    add_thumbs(doc, images, asset_store or os.path.join(site, "assets"))
    summ = summarize(doc, fixed, baseline, sid, None if baseline else prev_id)
    out = os.path.join(snapshot, "lint")
    os.makedirs(out, exist_ok=True)
    with open(os.path.join(out, "lint.json"), "w") as fh:
        json.dump({**doc, "previous": summ["previous"], "fixed": fixed}, fh, separators=(",", ":"))
    with open(os.path.join(out, "summary.json"), "w") as fh:
        json.dump(summ, fh, indent=1)
        fh.write("\n")
    with open(os.path.join(out, "index.html"), "w") as fh:
        fh.write(render(doc, summ, fixed, sid, asset_url, prev_id, full_images(site, snapshot, out)))
    return summ


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--lint", required=True)
    ap.add_argument("--images", required=True, help="capture dir holding images/<profile>/<form>/<screen>.png")
    ap.add_argument("--snapshot", required=True)
    ap.add_argument("--site", default=str(HERE.parent / "site"))
    ap.add_argument("--prev", default="auto")
    ap.add_argument("--asset-url", default="../../../assets/")
    ap.add_argument("--asset-store", default=None, help="thumbnail dir (default <site>/assets; candidates keep their own)")
    a = ap.parse_args()
    print(json.dumps(build(a.lint, a.images, a.snapshot, a.site, a.prev, a.asset_url, a.asset_store)))


if __name__ == "__main__":
    main()
