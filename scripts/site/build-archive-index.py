#!/usr/bin/env python3
"""Build the archive landing pages from site/snapshots/*/meta.json.

Writes:
  site/history.json        newest-first list of snapshots
  site/index.html          landing page (latest snapshot hero; one snapshot is kept, so no history list)
  site/latest/index.html   redirects to the screenshot gallery (site/latest/gallery/, scripts/site/gallery.py)
  site/latest/<page>/      stable aliases of the newest snapshot's pages: changes, lint, compare, flow-map,
                           review, digest (redirect stubs; agent_manifest.LATEST_PAGES)
  site/latest/index.json   agent manifest of the newest snapshot (scripts/site/agent_manifest.py)
  site/candidates/<id>/index.json  the same manifest for each candidate capture
  site/screens/            per-screen history pages (scripts/site/screen_history.py)

No external dependencies (Python 3 standard library only).
"""
import argparse
import html
import json
import os
import base64
import struct
import sys
import zlib
from pathlib import Path

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from snapshot_order import snapshot_sort_key  # noqa: E402
from review_pages import REVIEW_DIR, write_review_pages  # noqa: E402
import screen_history  # noqa: E402
import gallery  # noqa: E402
import agent_manifest  # noqa: E402

ROOT = Path(__file__).resolve().parents[2]
SITE = ROOT / "site"
SNAP = SITE / "snapshots"
REPO_URL = "https://github.com/brycejmurrin/f1-game-ui-archive"


DESCRIPTION = "Snapshots of the live f1-game UI: Default vs Bryce's settings, compared screen by screen."


def _touch_icon_png(n=180):
    """A tiny apple-touch-icon (no image library): red square with a white racing stripe."""
    def chunk(t, d):
        return struct.pack(">I", len(d)) + t + d + struct.pack(">I", zlib.crc32(t + d))
    red, white = b"\xe1\x06\x00", b"\xff\xff\xff"
    rows = b"".join(b"\x00" + (white if 0.40 * n <= y < 0.60 * n else red) * n for y in range(n))
    return (b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", n, n, 8, 2, 0, 0, 0))
            + chunk(b"IDAT", zlib.compress(rows, 9)) + chunk(b"IEND", b""))


HEAD_META = (f'<meta name="description" content="{html.escape(DESCRIPTION)}">\n'
             '<meta name="theme-color" content="#f4f4f6" media="(prefers-color-scheme: light)">\n'
             '<meta name="theme-color" content="#0b0b0d" media="(prefers-color-scheme: dark)">\n'
             '<meta name="apple-mobile-web-app-title" content="Apex UI">\n'
             '<link rel="apple-touch-icon" href="data:image/png;base64,' + base64.b64encode(_touch_icon_png()).decode() + '">\n')


def load_snapshots(snap=None):
    snaps = []
    for meta_path in sorted((snap or SNAP).glob("*/meta.json")):
        meta = json.loads(meta_path.read_text())
        sid = meta.get("snapshot_id") or meta_path.parent.name
        meta["_id"] = sid
        meta["_dir"] = meta_path.parent.name
        meta["_path"] = meta_path.parent
        snaps.append(meta)
    # Newest first, in the same order --pack-site keeps snapshots by (snapshot_order.py).
    snaps.sort(key=lambda m: snapshot_sort_key(m["_dir"], m), reverse=True)
    return snaps


def e(v):
    return html.escape(str(v), quote=True)


VIEWPORT_KEYS = [("portrait_pairs", "portrait"), ("landscape_pairs", "landscape"), ("desktop_pairs", "desktop"),
                 ("ipadportrait_pairs", "iPad portrait"), ("ipadlandscape_pairs", "iPad landscape")]


def stat_chips(stats):
    items = [
        ("pairs", "pairs"),
        ("total_screenshots", "screenshots"),
        ("flow_nodes", "flow nodes"),
        ("flow_edges", "flow edges"),
        # Default-vs-Bryce pairs that differ / match (not "changed since the last snapshot": see What changed).
        ("changed_pairs", "Default \u2260 Bryce"),
        ("identical_pairs", "Default = Bryce"),
    ]
    out = []
    for key, label in items:
        if key in stats:
            out.append(f'<li><b>{e(stats[key])}</b> {e(label)}</li>')
    vp = [f'{stats[k]} {n}' for k, n in VIEWPORT_KEYS if k in stats]
    if vp:
        out.append(f'<li><b>{e(" / ".join(vp))}</b> by viewport</li>')
    return "\n".join(out)


CSS = """
:root{color-scheme:dark light;
 --bg:light-dark(#f4f4f6,#0b0b0d); --panel:light-dark(#ffffff,#151518); --panel2:light-dark(#ececf0,#1e1e23);
 --text:light-dark(#15151a,#f2f2f4); --muted:light-dark(#5b5b66,#a0a0aa); --line:light-dark(#dcdce2,#2a2a31);
 --accent:#e10600; --accentText:#ffffff;}
:root[data-theme="light"]{color-scheme:light}
:root[data-theme="dark"]{color-scheme:dark}
*{box-sizing:border-box}
html,body{margin:0;padding:0;max-width:100%;overflow-x:hidden}
body{background:var(--bg);color:var(--text);font:16px/1.45 -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,Helvetica,Arial,sans-serif;
 -webkit-text-size-adjust:100%;padding:env(safe-area-inset-top) env(safe-area-inset-right) env(safe-area-inset-bottom) env(safe-area-inset-left)}
main{max-width:860px;margin:0 auto;padding:16px}
header.top{display:flex;align-items:center;justify-content:space-between;gap:12px;margin-bottom:12px}
h1{font-size:1.45rem;margin:0;letter-spacing:.01em}
h1 span{color:var(--accent)}
.sub{color:var(--muted);margin:.25rem 0 0;font-size:.95rem}
button.theme{min-width:44px;min-height:44px;border-radius:12px;border:1px solid var(--line);background:var(--panel);color:var(--text);font-size:1.1rem;cursor:pointer}
.card{background:var(--panel);border:1px solid var(--line);border-radius:16px;padding:16px;margin:14px 0}
.card.hero{border-top:4px solid var(--accent)}
.kicker{font-size:.78rem;text-transform:uppercase;letter-spacing:.08em;color:var(--accent);font-weight:700}
h2{font-size:1.2rem;margin:.2rem 0 .4rem}
.meta{color:var(--muted);font-size:.92rem;margin:0 0 10px;overflow-wrap:anywhere}
.meta a{color:inherit}
ul.stats{list-style:none;display:flex;flex-wrap:wrap;gap:8px;padding:0;margin:0 0 14px}
ul.stats li{background:var(--panel2);border-radius:10px;padding:6px 10px;font-size:.9rem}
.btns{display:flex;flex-direction:column;gap:10px}
a.btn{display:flex;align-items:center;justify-content:center;min-height:48px;padding:10px 16px;border-radius:12px;
 background:var(--accent);color:var(--accentText);text-decoration:none;font-weight:600;text-align:center}
a.btn.browse{min-height:64px;font-size:1.2rem;margin:10px 0 8px}
.snapline{margin:0}
details.more{margin-top:12px;border-top:1px solid var(--line);padding-top:4px}
details.more>summary,details.hist>summary{display:flex;align-items:center;min-height:44px;cursor:pointer;font-weight:600;list-style:none}
details>summary::-webkit-details-marker{display:none}
details.more>summary::after,details.hist>summary::after{content:"\\25BE";margin-left:8px;color:var(--muted)}
details[open]>summary::after{content:"\\25B4"}
details.more ul.stats{margin-top:6px}
.wide details.more{border-top:none;padding-top:0}
.wide details.more>summary{display:none}
a.btn.secondary{background:var(--panel2);color:var(--text);border:1px solid var(--line)}
ol.history{list-style:none;padding:0;margin:0;display:flex;flex-direction:column;gap:10px}
ol.history li{background:var(--panel);border:1px solid var(--line);border-radius:14px;padding:12px 14px}
.row{display:flex;flex-wrap:wrap;justify-content:space-between;gap:6px;align-items:baseline}
.row .id{font-weight:700;overflow-wrap:anywhere}
.links{display:flex;flex-wrap:wrap;gap:8px;margin-top:8px}
a.lint{font-weight:700}a.lint::before{content:"";display:inline-block;width:.6em;height:.6em;border-radius:50%;margin-right:6px;background:#2ecc71}
a.lint.warn::before{background:#f5a623}a.lint.bad::before{background:#ff4d61}
.links a{display:inline-flex;align-items:center;min-height:44px;padding:6px 12px;border-radius:10px;background:var(--panel2);
 color:var(--text);text-decoration:none;border:1px solid var(--line);font-size:.92rem}
code{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:.9em}
footer{color:var(--muted);font-size:.85rem;margin:20px 0 8px;text-align:center}
footer a{display:inline-flex;align-items:center;min-height:44px;padding:0 6px}
@media (min-width:640px){.btns{flex-direction:row;flex-wrap:wrap}.btns a.btn{flex:1 1 160px}}
"""

JS = """
(function(){
 var root=document.documentElement, key="apexArchiveTheme";
 function apply(t){ if(t==="light"||t==="dark"){root.setAttribute("data-theme",t);} else {root.removeAttribute("data-theme");} }
 var saved=null; try{saved=localStorage.getItem(key);}catch(e){}
 apply(saved);
 var b=document.getElementById("themeToggle");
 function isDark(){var t=root.getAttribute("data-theme"); if(t) return t==="dark"; return window.matchMedia&&window.matchMedia("(prefers-color-scheme: dark)").matches;}
 function label(){ if(b){ b.textContent=isDark()?"\\u2600\\ufe0f":"\\ud83c\\udf19"; b.setAttribute("aria-label", isDark()?"Switch to light theme":"Switch to dark theme"); } }
 if(b){ b.addEventListener("click", function(){ var next=isDark()?"light":"dark"; apply(next); try{localStorage.setItem(key,next);}catch(e){} label(); }); }
 label();
 // Desktop keeps the tool row open (gallery first); phones get one "More tools" disclosure.
 var more=document.getElementById("moreTools");
 if(more&&window.matchMedia&&window.matchMedia("(min-width: 900px)").matches){root.classList.add("wide");more.open=true;}
})();
"""


def flow_files(m):
    """{ext: path in the snapshot} for each flow-map rendering the snapshot has.

    On disk (load_snapshots sets _path) a rendering counts when its file exists, named by meta.json's
    flow_map entry or the default flow-map/ui-flow-map.<ext>, so a backfilled map shows without a meta edit
    and a meta entry for a missing file never makes a dead button. Without _path, meta.json alone decides.
    """
    fm = m.get("flow_map") or {}
    d = m.get("_path")
    if d is None:
        return {k: fm[k] for k in ("html", "png", "webp") if fm.get(k)}
    out = {}
    for k in ("html", "png", "webp"):
        for rel in (fm.get(k), f"flow-map/ui-flow-map.{k}"):
            if rel and (Path(d) / rel).is_file():
                out[k] = rel
                break
    return out


def flow_image_key(fm):
    """The flow-map still the index links: the lossless WebP when the snapshot has one (#90 F), else the PNG."""
    return "webp" if fm.get("webp") else "png"


def lint_summary(m):
    """The snapshot's lint/summary.json (build-lint-page.py) when it has one on disk, else None."""
    d = m.get("_path")
    p = Path(d) / "lint" / "summary.json" if d is not None else None
    if p is None or not p.is_file():
        return None
    try:
        return json.loads(p.read_text())
    except ValueError:
        return None


def lint_badge(sid, ls, hero=False):
    """Findings badge linking to the lint page: "<new> new / <total>" (errors + warnings)."""
    if not ls:
        return ""
    total = ls.get("total", 0)
    new = ls.get("new")
    errors = (ls.get("by_severity") or {}).get("error", {}).get("total", 0)
    cls = "bad" if (new or 0) > 0 else ("warn" if total else "ok")
    txt = f"{total} lint" if new is None else f"{new} new / {total} lint"
    title = f"UI lint: {total} errors + warnings ({errors} errors)" + ("" if new is None else f", {new} new since the previous snapshot")
    if hero:
        txt = f"UI lint: {txt.replace(' lint', ' findings')}"
    return f'<a class="{"btn secondary " if hero else ""}lint {cls}" href="./snapshots/{e(sid)}/lint/" title="{e(title)}">{e(txt)}</a>'


def changes_info(m):
    """build-snapshot-diff.py's result for this snapshot vs the previous one, when it has one on disk."""
    d = m.get("_path")
    p = Path(d) / "changes" / "changes.json" if d is not None else None
    if not p or not p.is_file():
        return None
    try:
        c = json.loads(p.read_text())
    except ValueError:
        return None
    return {"path": "changes/", "base": c.get("base"), "screens_changed": c.get("screens_changed", 0), **(c.get("counts") or {})}


def changes_link(sid, ch, tpl):
    if not ch:
        return ""
    return tpl.format(f"./snapshots/{e(sid)}/changes/", e(f'{ch["changed"]} changed cell{"" if ch["changed"] == 1 else "s"}'))


def flow_link(sid, fm, key, tpl):
    """A flow-map link only when the snapshot has that rendering (fm is flow_files())."""
    return tpl.format(f"./snapshots/{e(sid)}/{e(fm[key])}") if fm.get(key) else ""


def digest_link(m, tpl):
    """Link to the snapshot's review digest (scripts/site/review-digest.py) when it has one on disk."""
    d = m.get("_path")
    if d is None or not (Path(d) / "digest" / "index.html").is_file():
        return ""
    return tpl.format(f"./snapshots/{e(m['_dir'])}/digest/")


def all_screens_link(m, tpl):
    """Link to the snapshot's all-screens contact sheets (review-digest.py digest/all.html, #74) when on disk."""
    d = m.get("_path")
    if d is None or not (Path(d) / "digest" / "all.html").is_file():
        return ""
    return tpl.format(f"./snapshots/{e(m['_dir'])}/digest/all.html")


def latest_page_paths(m):
    """{LATEST_PAGES name: path inside the snapshot, or None when it lacks that page} for latest/<name>/."""
    d = m.get("_path")
    fm = flow_files(m)
    has = (lambda rel: d is not None and (Path(d) / rel).exists())
    comp = (m.get("compare") or {}).get("path", "compare/")
    return {
        "changes": "changes/" if has("changes/index.html") else None,
        "lint": "lint/" if has("lint/index.html") else None,
        "compare": comp if has(comp.rstrip("/") + "/index.html") else None,
        "flow-map": fm.get("html"),
        "review": REVIEW_DIR if has(REVIEW_DIR + "index.html") else None,
        "digest": "digest/" if has("digest/index.html") else None,
    }


def snapshot_line(m):
    """sha · captured (PT) · pairs · screens changed, for the hero's one-line summary."""
    st = m.get("stats", {})
    bits = [f'<code>{e(m.get("short_sha", m.get("sha", "")[:10]))}</code>', e(m.get("captured_at_pt", m.get("date_label", "")))]
    if "pairs" in st:
        bits.append(f'{e(st["pairs"])} pairs')
    _, prev, n = gallery.changed_cells(m["_path"]) if m.get("_path") is not None else (None, None, None)
    if prev and n is not None:
        bits.append(f'{e(n)} screen{"" if n == 1 else "s"} changed')
    lost = ((m.get("capture") or {}).get("degraded") or {}).get("cells") or []
    if lost:  # cells not shot at this SHA (publish.py): never silent
        old = sum(1 for c in lost if c.get("state") == "carried")
        bits.append(f"<b>{e(old)} old, {e(len(lost) - old)} missing image{'' if len(lost) == 1 else 's'}</b>")
    return " &middot; ".join(bits)


def hero(m, lighting=False):
    sid = m["_dir"]
    fm = flow_files(m)
    sha = m.get("sha", "")
    short = m.get("short_sha", sha[:10])
    src = m.get("source_repo", "brycejmurrin/f1-game")
    return f"""<section class="card hero" aria-labelledby="latestTitle">
<div class="kicker">Latest snapshot</div>
<a class="btn browse" id="browse" href="./latest/gallery/">Browse screenshots</a>
<p class="meta snapline" id="latestTitle">{snapshot_line(m)}</p>
<details class="more" id="moreTools">
<summary>More tools</summary>
<ul class="stats">
{stat_chips(m.get("stats", {}))}
</ul>
<p class="meta">{e(m.get("backend", ""))} &middot; f1-game commit <a href="https://github.com/{e(src)}/commit/{e(sha)}"><code>{e(short)}</code></a></p>
<div class="btns">
<a class="btn secondary" href="./snapshots/{e(sid)}/{e(m.get("compare", {}).get("path", "compare/"))}">Compare</a>
{changes_link(sid, changes_info(m), '<a class="btn secondary" href="{}">What changed ({})</a>')}
<a class="btn secondary" href="./snapshots/{e(sid)}/{REVIEW_DIR}">Review</a>
{flow_link(sid, fm, "html", '<a class="btn secondary" href="{}">Flow map</a>')}
{flow_link(sid, fm, flow_image_key(fm), '<a class="btn secondary" href="{}">Flow map image</a>')}
{digest_link(m, '<a class="btn secondary" href="{}">Digest</a>')}
{all_screens_link(m, '<a class="btn secondary" href="{}">All screens (sheets)</a>')}
{lint_badge(sid, lint_summary(m), hero=True)}
<a class="btn secondary" href="./screens/">Screen history</a>
{'<a class="btn secondary" href="./lighting/">Track lighting</a>' if lighting else ''}
</div>
</details>
</section>"""


def history_item(m, latest=False):
    sid = m["_dir"]
    st = m.get("stats", {})
    fm = flow_files(m)
    sha = m.get("sha", "")
    short = m.get("short_sha", sha[:10])
    src = m.get("source_repo", "brycejmurrin/f1-game")
    tag = ' <span class="kicker">latest</span>' if latest else ""
    bits = []
    for key, label in (("pairs", "pairs"), ("total_screenshots", "shots"), ("flow_nodes", "nodes"), ("flow_edges", "edges")):
        if key in st:
            bits.append(f'{e(st[key])} {label}')
    return f"""<li>
<div class="row"><span class="id">{e(sid)}{tag}</span><span class="meta">{e(m.get("captured_at_pt", m.get("date_label", "")))}</span></div>
<p class="meta">{e(m.get("backend", ""))} &middot; commit <a href="https://github.com/{e(src)}/commit/{e(sha)}"><code>{e(short)}</code></a> &middot; {" &middot; ".join(bits)}</p>
<div class="links">
<a href="./snapshots/{e(sid)}/{REVIEW_DIR}">Review</a>
<a href="./snapshots/{e(sid)}/{e(m.get("compare", {}).get("path", "compare/"))}">Compare site</a>
{changes_link(sid, changes_info(m), '<a href="{}">What changed ({})</a>')}
{flow_link(sid, fm, "html", '<a href="{}">Flow map</a>')}
{flow_link(sid, fm, flow_image_key(fm), '<a href="{}">Flow image</a>')}
{digest_link(m, '<a href="{}">Digest</a>')}
{all_screens_link(m, '<a href="{}">All screens</a>')}
{lint_badge(sid, lint_summary(m))}
<a href="./snapshots/{e(sid)}/meta.json">JSON manifest</a>
</div>
</li>"""


def build_index(snaps, lighting=False):
    latest = snaps[0] if snaps else None
    # Retention keeps one snapshot (#21), so the landing page has no "Snapshot history" list (#77);
    # history.json still lists what is kept.
    hero_html = hero(latest, lighting) if latest else '<section class="card"><p>No snapshots yet.</p></section>'
    return f"""<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="color-scheme" content="dark light">
<title>Apex UI Archive — f1-game live UI snapshots</title>
{HEAD_META}<script>(function(){{try{{var t=localStorage.getItem("apexArchiveTheme");if(t==="light"||t==="dark"){{document.documentElement.setAttribute("data-theme",t);}}}}catch(e){{}}}})();</script>
<style>{CSS}</style>
</head>
<body>
<main>
<header class="top">
<div><h1>Apex <span>UI Archive</span></h1><p class="sub">Live deployed UI of <a href="https://brycejmurrin.github.io/f1-game/">brycejmurrin/f1-game</a>, snapshotted whenever the UI changes.</p></div>
<button class="theme" id="themeToggle" type="button" aria-label="Toggle theme"></button>
</header>
{hero_html}
<footer><a href="{REPO_URL}">brycejmurrin/f1-game-ui-archive</a> &middot; <a href="./screens/">Screen history</a> &middot; <a href="./history.json">history.json</a></footer>
</main>
<script>{JS}</script>
</body>
</html>
"""


def build_latest(snaps):
    # The screenshot gallery for the newest snapshot (scripts/site/gallery.py); with no snapshot, the landing page.
    target = "gallery/" if snaps else "../"
    return f"""<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<meta http-equiv="refresh" content="0; url={e(target)}">
<link rel="canonical" href="{e(target)}">
<meta name="viewport" content="width=device-width, initial-scale=1">
{HEAD_META}<title>Latest Apex UI snapshot</title></head>
<body><p>Latest snapshot: <a href="{e(target)}">{e(target)}</a></p></body></html>
"""


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--site", default=str(SITE), help="site dir to rebuild (default: this repo's site/)")
    site = Path(ap.parse_args().site)
    snaps = load_snapshots(site / "snapshots")
    history = []
    for m in snaps:
        d = {k: v for k, v in m.items() if not k.startswith("_")}
        sid = m["_dir"]
        fm = flow_files(m)
        d["paths"] = {
            "meta": f"snapshots/{sid}/meta.json",
            "compare": f"snapshots/{sid}/" + m.get("compare", {}).get("path", "compare/"),
            "review": f"snapshots/{sid}/{REVIEW_DIR}",
            "flow_map_html": f"snapshots/{sid}/{fm['html']}" if fm.get("html") else None,
            "flow_map_png": f"snapshots/{sid}/{fm['png']}" if fm.get("png") else None,
            "flow_map_webp": f"snapshots/{sid}/{fm['webp']}" if fm.get("webp") else None,
            "changes": f"snapshots/{sid}/changes/" if changes_info(m) else None,
        }
        if changes_info(m):
            d["changes"] = changes_info(m)
        history.append(d)
    site.mkdir(parents=True, exist_ok=True)
    write_review_pages(site, [m["_dir"] for m in snaps])
    cands = site / "candidates"
    write_review_pages(site, sorted(p.name for p in cands.iterdir()) if cands.is_dir() else [], "candidates")
    (site / "history.json").write_text(json.dumps({"count": len(history), "latest": snaps[0]["_dir"] if snaps else None, "snapshots": history}, indent=2) + "\n")
    (site / "index.html").write_text(build_index(snaps, (site / "lighting/index.html").is_file()))
    (site / "latest").mkdir(exist_ok=True)
    (site / "latest" / "index.html").write_text(build_latest(snaps))
    gallery.build(site, snaps, HEAD_META)
    pages = latest_page_paths(snaps[0]) if snaps else {}
    agent_manifest.write_latest_aliases(site, snaps[0] if snaps else None, pages)  # site/latest/<page>/ (#77)
    agent_manifest.write(site, snaps, latest_pages=pages)  # site/latest/index.json + screens/<id>.json (agent API)
    agent_manifest.write_candidates(site)  # site/candidates/<id>/index.json (same schema)
    sh = screen_history.build(site, snaps)
    print(f"built screen history: {sh['screens']} screen(s), {sh['versions']} version(s)")
    print(f"built index for {len(snaps)} snapshot(s); latest={snaps[0]['_dir'] if snaps else None}")


if __name__ == "__main__":
    main()
