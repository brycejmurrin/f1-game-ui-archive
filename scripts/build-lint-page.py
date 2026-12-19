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
"total"/"new"/"fixed" count error + warn findings only (info is listed on the page, not counted).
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
            fixed.append({"screen": c["screen"], "profile": c["profile"], "form": c["form"], **{x: f.get(x) for x in ("rule", "sev", "el", "text", "detail")}})
    return cur, fixed


def summarize(doc, fixed, baseline, sid=None, previous=None):
    by = {s: {"total": 0, "new": 0} for s in SEVS}
    for c in doc.get("cells", []):
        for f in c.get("findings", []):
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
                                                  if f.get("status") == "unc" and f.get("sev") in COUNTED),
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
            if f["sev"] in COUNTED and f.get("box"):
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


CSS = """
:root{--bg:#0d0f14;--panel:#171a22;--panel2:#20242f;--ink:#eef0f5;--mute:#9aa3b5;--line:#2c3140;
--err:#ff4d61;--warn:#f5a623;--info:#5a96ff;--new:#2ecc71}
@media (prefers-color-scheme:light){:root:not([data-theme=dark]){--bg:#f5f6f9;--panel:#fff;--panel2:#eef0f5;--ink:#141821;--mute:#566074;--line:#d9dde6}}
:root[data-theme=light]{--bg:#f5f6f9;--panel:#fff;--panel2:#eef0f5;--ink:#141821;--mute:#566074;--line:#d9dde6}
*{box-sizing:border-box}html{-webkit-text-size-adjust:100%}
body{margin:0;background:var(--bg);color:var(--ink);font:15px/1.45 -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif}
main{max-width:1100px;margin:0 auto;padding:max(12px,env(safe-area-inset-top)) max(12px,env(safe-area-inset-right)) 40px max(12px,env(safe-area-inset-left))}
a{color:inherit}h1{font-size:1.25rem;margin:4px 0}h2{font-size:1.05rem;margin:0}h3{font-size:.95rem;margin:14px 0 8px;color:var(--mute)}
.sub{color:var(--mute);margin:0 0 10px;font-size:.9rem}
.chips{display:flex;flex-wrap:wrap;gap:6px;margin:8px 0 12px;padding:0;list-style:none}
.chips li{background:var(--panel2);border-radius:10px;padding:5px 10px;font-size:.88rem}
.bar{position:sticky;top:0;z-index:2;background:var(--bg);padding:8px 0;display:flex;gap:8px;flex-wrap:wrap}
.bar button{min-height:44px;min-width:44px;padding:0 14px;border-radius:12px;border:1px solid var(--line);background:var(--panel);color:var(--ink);font:inherit}
.bar button[aria-pressed=true]{background:var(--ink);color:var(--bg)}
details.sev{background:var(--panel);border-radius:14px;margin:10px 0;border-left:5px solid var(--c)}
details.sev>summary{min-height:48px;display:flex;align-items:center;gap:8px;padding:8px 14px;cursor:pointer;list-style:none}
details.sev>summary::-webkit-details-marker{display:none}
.sev-error{--c:var(--err)}.sev-warn{--c:var(--warn)}.sev-info{--c:var(--info)}
.body{padding:0 12px 12px}
.grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(260px,1fr));gap:10px}
.card{background:var(--panel2);border-radius:12px;overflow:hidden;display:flex;flex-direction:column}
.card img{display:block;width:100%;height:auto;max-height:220px;object-fit:contain;background:#000}
.card .t{padding:8px 10px;font-size:.86rem}
.card code,.rows code{font-size:.8rem;word-break:break-all}
.tag{display:inline-block;font-size:.72rem;font-weight:700;border-radius:6px;padding:1px 6px;margin-right:4px;vertical-align:1px}
.tag.new{background:var(--new);color:#06210f}.tag.still{background:var(--line);color:var(--mute)}
.mute{color:var(--mute)}
table.rows{width:100%;border-collapse:collapse;font-size:.85rem}
table.rows td{border-top:1px solid var(--line);padding:6px 4px;vertical-align:top}
body.only-new [data-status=still]{display:none}
details.more summary{min-height:44px;display:flex;align-items:center;cursor:pointer;color:var(--mute)}
details.more ul{margin:0;padding-left:18px}
.empty{padding:16px;color:var(--mute)}
"""

JS = """
(function(){var b=document.getElementById('onlyNew');if(!b)return;
function set(on){document.body.classList.toggle('only-new',on);b.setAttribute('aria-pressed',on?'true':'false');
try{localStorage.setItem('apexLintOnlyNew',on?'1':'0')}catch(e){}}
var on=false;try{on=localStorage.getItem('apexLintOnlyNew')==='1'}catch(e){}
set(on);b.addEventListener('click',function(){set(b.getAttribute('aria-pressed')!=='true')});})();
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


def cell_label(c):
    return f'{c["screen"]} · {c["profile"]} {c["form"]}'


def render(doc, summ, fixed, sid, asset_url, prev_id):
    rules = doc.get("rules", {})
    groups = {s: {} for s in SEVS}
    for c in doc.get("cells", []):
        for f in c.get("findings", []):
            groups.setdefault(f["sev"], {}).setdefault(f["rule"], []).append((c, f))
    base = summ["baseline"]

    def tag(f):
        if base:
            return ""
        if f.get("status") == "unc":
            return '<span class="tag still" title="this cell was not linted in the previous snapshot">not compared</span>'
        return '<span class="tag new">NEW</span>' if f.get("status") == "new" else '<span class="tag still">still there</span>'

    sections = []
    for s in SEVS:
        rs = groups.get(s, {})
        n = sum(len(v) for v in rs.values())
        nn = sum(1 for v in rs.values() for _, f in v if f.get("status") == "new")
        parts = []
        for rule, items in sorted(rs.items(), key=lambda kv: (-len(kv[1]), kv[0])):
            items.sort(key=lambda cf: (cf[1].get("status") != "new", cf[0]["screen"], cf[0]["profile"], cf[0]["form"]))
            label = rules.get(rule, {}).get("label", rule)
            src = rules.get(rule, {}).get("src", "")
            parts.append(f'<h3>{e(label)} ({len(items)}) <span class="mute">· {e(src)}</span></h3>')
            if s in COUNTED:
                cards = []
                for c, fs in group_cards(items):
                    f = fs[0]
                    img = (f'<a href="{e(asset_url + f["thumb"])}"><img loading="lazy" alt="{e(cell_label(c))}: {e(f.get("el"))}" src="{e(asset_url + f["thumb"])}"></a>'
                           if f.get("thumb") else "")
                    status = "new" if any(x.get("status") == "new" for x in fs) else fs[0].get("status", "")
                    more = ""
                    if len(fs) > 1:
                        lis = "".join(f'<li>{tag(x)}<code>{e(x.get("el"))}</code> {e(x.get("text") or "")}</li>' for x in fs[1:])
                        more = f'<details class="more"><summary>+{len(fs) - 1} more, same cause</summary><ul>{lis}</ul></details>'
                    cards.append(f'<div class="card" data-status="{e(status)}">{img}<div class="t">{tag(fs[0] if status != "new" else {"status": "new"})}<b>{e(cell_label(c))}</b><br>'
                                 f'<code>{e(f.get("el"))}</code>{(" “" + e(f["text"]) + "”") if f.get("text") else ""}<br><span class="mute">{e(f.get("detail", ""))}</span>{more}</div></div>')
                parts.append(f'<div class="grid">{"".join(cards)}</div>')
            else:
                rows = "".join(f'<tr data-status="{e(f.get("status", ""))}"><td>{tag(f)}{e(cell_label(c))}</td><td><code>{e(f.get("el"))}</code> {e(f.get("text", ""))}'
                               f'<br><span class="mute">{e(f.get("detail", ""))}</span></td></tr>' for c, f in items)
                parts.append(f'<table class="rows">{rows}</table>')
        inner = "".join(parts) or '<p class="empty">Nothing found.</p>'
        newtxt = "" if base else f' · <span class="mute">{nn} new</span>'
        sections.append(f'<details class="sev sev-{s}"{" open" if s in COUNTED else ""}><summary><h2>{SEV_LABEL[s]} ({n})</h2>{newtxt}</summary><div class="body">{inner}</div></details>')
    if fixed:
        rows = "".join(f'<tr><td>{e(cell_label(f))}</td><td>{e(rules.get(f["rule"], {}).get("label", f["rule"]))}: <code>{e(f.get("el"))}</code> {e(f.get("text") or "")}</td></tr>' for f in fixed)
        sections.append(f'<details class="sev sev-info"><summary><h2>Gone since {e(prev_id)} ({len(fixed)})</h2></summary><div class="body"><table class="rows">{rows}</table></div></details>')
    if base:
        chips = f'<li><b>{summ["total"]}</b> errors + warnings</li><li>first linted snapshot: nothing to compare against</li>'
    else:
        unc = summ.get("not_compared") or 0
        chips = (f'<li><b>{summ["new"]}</b> new</li><li><b>{summ["total"] - summ["new"] - unc}</b> still there</li>'
                 + (f'<li><b>{unc}</b> not compared</li>' if unc else "")
                 + f'<li><b>{summ["fixed"]}</b> gone</li><li>vs <a href="../../{e(prev_id)}/lint/">{e(prev_id)}</a></li>')
    by = summ["by_severity"]
    chips += "".join(f'<li>{by[s]["total"]} {s}</li>' for s in SEVS)
    capped = sum(sum((c.get("capped") or {}).values()) for c in doc.get("cells", []))
    note = f' {capped} more findings over the per-rule cap are counted in lint.json only.' if capped else ""
    nl = doc.get("cells_without_lint") or 0
    if nl:
        note += f' {nl} shot cell(s) have no lint (lint.json not_linted lists them and why).'
    if doc.get("below_house_floor"):
        note += (f' {doc["below_house_floor"]} tap targets are under the house floor but at least 44 px on touch'
                 f' (24 px with a mouse): counted, not listed.')
    toggle = "" if base else '<div class="bar"><button id="onlyNew" type="button" aria-pressed="false">New only</button><a class="mute" href="../compare/" style="align-self:center">Compare site</a></div>'
    return f"""<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="color-scheme" content="dark light">
<title>UI lint · {e(sid)}</title>
<script>try{{var t=localStorage.getItem("apexArchiveTheme");if(t==="light"||t==="dark")document.documentElement.setAttribute("data-theme",t)}}catch(e){{}}</script>
<style>{CSS}</style></head>
<body><main>
<p class="sub"><a href="../../../">Apex UI Archive</a> › {e(sid)}</p>
<h1>UI lint</h1>
<p class="sub">Measured in the page right before each screenshot: f1-game's own layout-audit probe at this SHA, plus the archive's contrast, overlap and touch-target checks. Heuristics: a finding is a place to look, not a verdict.{note}</p>
<ul class="chips">{chips}</ul>
{toggle}
{"".join(sections)}
<p class="sub"><a href="lint.json">lint.json</a> · <a href="summary.json">summary.json</a></p>
</main><script>{JS}</script></body></html>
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
    doc, fixed = diff(doc, prev_doc)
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
        fh.write(render(doc, summ, fixed, sid, asset_url, prev_id))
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
