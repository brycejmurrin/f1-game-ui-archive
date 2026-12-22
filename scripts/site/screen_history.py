"""Per-screen history pages: follow ONE screen through every snapshot to find when it changed.

Called by build-archive-index.py (so publish.py and deploy-pages.yml get it for free). Writes:
  site/screens/index.html          search + thumbnail of each screen's latest image + version counts
  site/screens/<screen>/index.html filmstrip per cell (profile/viewport) of each distinct image,
                                    identical images in consecutive snapshots folded into one entry
                                    with a date range; pick two to compare side by side or as a wipe
  site/screens/<screen>/history.json  agent API (schema apex-screen-history/1, see screen_report)
  site/screens/index.json          agent API: every screen's summary
  site/screens/screens.json        the raw fold of all screens (used by tests)
  site/screens/ledger.json         copy of state/screen-ledger.json, the screen ledger (below)

Screen ledger (#77 finding 6, #129 W7): with keep_snapshots: 1 the fold above sees one snapshot, so
publish.py folds each snapshot into state/screen-ledger.json (update_ledger), a committed, bounded list of
change events per screen x cell (hashes, f1-game SHA, time, lint counts, % changed; never images). The
screen pages, the gallery viewer (gallery.py) and latest/screens/<id>.json `history` (agent_manifest.py) read it.
  python3 scripts/site/screen_history.py --ledger [SCREEN] [--json]   last change of every screen / one screen's events
  python3 scripts/site/screen_history.py --ledger-update SNAPSHOT     fold one snapshot in (idempotent)
  python3 scripts/site/screen_history.py --ledger-seed-git            rebuild from git history + site/

CLI (agents): python3 scripts/site/screen_history.py <screen> [--cell C] [--candidate DIR] [--sheet PNG] [--json]
              python3 scripts/site/screen_history.py --list [--json]

Source of truth per snapshot: its meta.json (from load_snapshots) plus the JSON manifest embedded in
compare/index.html (<script id="apex-data">). Image identity is the content hash: the asset file name
for content-addressed images (site/assets/<sha256>.webp), else the sha256 of the file under
compare/web/ (manual snapshots before --pack-site), which is the same hash pack-site later gives it.

Python 3 standard library only.
"""
import hashlib
import html
import json
import posixpath
import re
import shutil
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import screen_meta  # noqa: E402

PROFILES = list(screen_meta.PROFILES)  # config/capture.json profiles (+ light, #129 W12)
VIEWPORTS = list(screen_meta.FORMS)
CELLS = [f"{p}/{v}" for p in PROFILES for v in VIEWPORTS]
DATA_RE = re.compile(r'<script id="apex-data" type="application/json">(.*?)</script>', re.S)
HEX64_RE = re.compile(r"^([0-9a-f]{64})\.[A-Za-z0-9]+$")
SAFE_ID_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]*$")
REPO_URL = "https://github.com/brycejmurrin/f1-game-ui-archive"


def compare_data(html_text):
    """The apex-data manifest embedded in a compare/index.html, or None."""
    m = DATA_RE.search(html_text or "")
    if not m:
        return None
    try:
        return json.loads(m.group(1))
    except ValueError:
        return None


def site_path(sid, compare_rel, src, base=None):
    """An image reference in snapshots/<sid>/<compare_rel>index.html as a site-root-relative path.

    base overrides "snapshots/<sid>" (a candidate dir, relative to the site root or absolute)."""
    if not src or src.startswith(("data:", "http:", "https:", "/")):
        return None
    p = posixpath.normpath(posixpath.join(base or posixpath.join("snapshots", sid), compare_rel or "compare/", src))
    return None if p.startswith("..") else p


def content_hash(site, rel, cache):
    """sha256 of an image: the content-addressed file name, else the file's bytes. None if unreadable."""
    name = posixpath.basename(rel)
    m = HEX64_RE.match(name)
    if m:
        return m.group(1)
    if rel not in cache:
        f = Path(site) / rel
        cache[rel] = hashlib.sha256(f.read_bytes()).hexdigest() if f.is_file() else None
    return cache[rel]


def snapshot_images(site, meta, data, cache=None, base=None):
    """[{screen, label, area, cell, full, thumb, hash}] for one snapshot (paths relative to the site root)."""
    cache = {} if cache is None else cache
    sid = meta["_dir"]
    comp = (meta.get("compare") or {}).get("path", "compare/")
    out = []
    for e in (data or {}).get("pairs", []) + (data or {}).get("singles", []):
        screen, vp = e.get("screen"), e.get("viewport")
        if not screen or vp not in VIEWPORTS or not SAFE_ID_RE.match(screen):
            continue
        img = e.get("img") or e.get("src") or {}
        # a lane profile's image (light) rides on the pair's (or single's) entry: img.light (build-compare-site.py)
        profs = ([e["single"]] if e.get("single") else screen_meta.PAIR_PROFILES) + [v for v in e.get("variants") or [] if v != e.get("single")]
        for prof in profs:
            if prof not in PROFILES:
                continue
            full = site_path(sid, comp, img.get(prof), base)
            thumb = site_path(sid, comp, img.get(prof + "Thumb"), base)
            if not (full or thumb):
                continue
            # Hash the full image when there is one; a thumb-only entry (single-profile screens) hashes its thumb.
            th = content_hash(site, thumb, cache) if thumb else None
            h = content_hash(site, full, cache) if full else None
            if h is None:
                full = None
                h = "t:" + th if th else None
            if h is None:
                continue
            rec = {"screen": screen, "label": e.get("label") or screen, "area": e.get("area") or "",
                   "cell": f"{prof}/{vp}", "full": full, "thumb": thumb or full, "hash": h, "thumbHash": th}
            st = e.get("stale")
            # carried from an earlier snapshot (publish.py, carry.mjs): not shot at this SHA. `profiles` names the
            # carried images (a lane-variant cut carries only its own); without it (before run 50920408392) all are.
            if isinstance(st, dict) and (not isinstance(st.get("profiles"), list) or prof in st["profiles"]):
                rec["stale"] = {"from": st.get("from"), "reason": (st.get("reasons") or {}).get(prof)
                                or next(iter((st.get("reasons") or {}).values()), None)}
            out.append(rec)
    return out


def snap_info(meta):
    sha = meta.get("sha", "")
    return {
        "id": meta["_dir"],
        "sha": sha,
        "short": meta.get("short_sha") or sha[:10],
        "repo": meta.get("source_repo", "brycejmurrin/f1-game"),
        "captured": meta.get("captured_at_pt") or meta.get("date_label", ""),
        "commitDate": meta.get("commit_date_pt", ""),
        "compare": f"snapshots/{meta['_dir']}/" + (meta.get("compare") or {}).get("path", "compare/"),
    }


def same_image(a, b):
    """Same full-image hash; or, when either side only has a thumbnail, the same thumbnail hash."""
    if a["hash"] == b["hash"]:
        return True
    thumb_only = a["hash"].startswith("t:") or b["hash"].startswith("t:")
    return bool(thumb_only and a.get("thumbHash") and a.get("thumbHash") == b.get("thumbHash"))


def build_history(snaps_oldest_first):
    """Fold per-snapshot images into per-screen, per-cell version lists.

    snaps_oldest_first: [(meta, images)] with images from snapshot_images(). A new version starts when a
    cell's hash differs from the cell's previous version; a snapshot without the screen leaves the run
    open (absence is not a change). Returns (screens, snapshots) where screens maps screen id to
    {id, label, area, cells: {cell: [version]}} and a version is
    {hash, full, thumb, snaps: [snapshot ids], first: snapshot id, firstSeen: id where the hash first
    appeared in this cell (earlier than first for a revert)}.
    """
    screens, snapshots = {}, {}
    first_seen = {}
    for meta, images in snaps_oldest_first:
        info = snap_info(meta)
        snapshots[info["id"]] = info
        seen = set()
        for im in images:
            key = (im["screen"], im["cell"])
            if key in seen:
                continue
            seen.add(key)
            s = screens.setdefault(im["screen"], {"id": im["screen"], "label": im["label"], "area": im["area"], "cells": {}})
            s["label"], s["area"] = im["label"] or s["label"], im["area"] or s["area"]  # newest label wins
            versions = s["cells"].setdefault(im["cell"], [])
            fs = first_seen.setdefault(key + (im["hash"],), info["id"])
            if versions and same_image(versions[-1], im):
                v = versions[-1]
                v["snaps"].append(info["id"])
                # Newest paths (retention drops older snapshots' files first), but never trade a full image for a thumbnail.
                if im["full"] or not v["full"]:
                    v["hash"], v["full"], v["thumb"], v["thumbHash"] = im["hash"], im["full"], im["thumb"], im["thumbHash"]
            else:
                versions.append({"hash": im["hash"], "thumbHash": im["thumbHash"], "full": im["full"], "thumb": im["thumb"],
                                 "snaps": [info["id"]], "first": info["id"], "firstSeen": fs})
    for s in screens.values():
        s["cells"] = {c: s["cells"][c] for c in CELLS if c in s["cells"]}
    return screens, snapshots


def screen_summary(s, snapshots):
    """Index-card data: latest thumbnail (prefer default/landscape), version counts, last change."""
    order = ["default/landscape", "default/portrait", "default/desktop", "bryce/landscape", "bryce/portrait", "bryce/desktop"]
    latest = None
    for c in order:
        if c in s["cells"]:
            latest = s["cells"][c][-1]
            break
    snap_order = list(snapshots)
    last_change, last_change_idx = None, -1
    for vs in s["cells"].values():
        if len(vs) > 1:
            i = snap_order.index(vs[-1]["first"])
            if i > last_change_idx:
                last_change_idx, last_change = i, vs[-1]["first"]
    return {
        "id": s["id"], "label": s["label"], "area": s["area"],
        "thumb": latest["thumb"] if latest else None,
        "versions": sum(len(v) for v in s["cells"].values()),
        "changes": sum(len(v) - 1 for v in s["cells"].values()),
        "cells": len(s["cells"]),
        "lastChange": last_change, "lastChangeIdx": last_change_idx,
    }


def e(v):
    return html.escape(str(v), quote=True)


def js_json(obj):
    return json.dumps(obj, ensure_ascii=False, separators=(",", ":")).replace("</", "<\\/")


CSS = """
:root{color-scheme:dark light;
 --bg:light-dark(#f4f4f6,#0b0b0d); --panel:light-dark(#ffffff,#151518); --panel2:light-dark(#ececf0,#1e1e23);
 --text:light-dark(#15151a,#f2f2f4); --muted:light-dark(#5b5b66,#a0a0aa); --line:light-dark(#dcdce2,#2a2a31);
 --accent:#e10600; --accentText:#ffffff; --b:#2f7df6;}
:root[data-theme="light"]{color-scheme:light}
:root[data-theme="dark"]{color-scheme:dark}
*{box-sizing:border-box}
html,body{margin:0;padding:0;max-width:100%;overflow-x:hidden}
body{background:var(--bg);color:var(--text);font:16px/1.45 -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,Helvetica,Arial,sans-serif;
 -webkit-text-size-adjust:100%;padding:env(safe-area-inset-top) env(safe-area-inset-right) env(safe-area-inset-bottom) env(safe-area-inset-left)}
main{max-width:1100px;margin:0 auto;padding:12px 16px}
a{color:inherit}
header.top{display:flex;align-items:center;justify-content:space-between;gap:12px;margin-bottom:8px}
header.top .crumbs{font-size:.9rem;color:var(--muted)}
h1{font-size:1.3rem;margin:0;overflow-wrap:anywhere}
.sub{color:var(--muted);margin:.2rem 0 0;font-size:.9rem;overflow-wrap:anywhere}
button,select,input{font:inherit;color:var(--text)}
button.theme{min-width:44px;min-height:44px;border-radius:12px;border:1px solid var(--line);background:var(--panel);font-size:1.1rem;cursor:pointer;flex:none}
.pills{display:flex;gap:8px;overflow-x:auto;padding:4px 0 8px;-webkit-overflow-scrolling:touch}
.pills button{flex:none;min-height:44px;padding:6px 12px;border-radius:22px;border:1px solid var(--line);background:var(--panel);cursor:pointer;white-space:nowrap}
.pills button[aria-pressed="true"]{background:var(--accent);border-color:var(--accent);color:var(--accentText)}
.pills button small{opacity:.8}
.strip{display:flex;gap:10px;overflow-x:auto;padding:4px 2px 10px;scroll-snap-type:x proximity;-webkit-overflow-scrolling:touch}
.ver{flex:none;width:168px;scroll-snap-align:start;background:var(--panel);border:2px solid var(--line);border-radius:12px;padding:6px;font-size:.8rem}
.ver.selA{border-color:var(--accent)} .ver.selB{border-color:var(--b)}
.ver .shot{display:block;width:100%;aspect-ratio:16/10;object-fit:contain;background:#000;border-radius:8px;cursor:pointer}
.ver .when{margin:4px 0 2px;font-weight:600;line-height:1.25}
.ver .meta{color:var(--muted);line-height:1.3;overflow-wrap:anywhere}
.ver .ab{display:flex;gap:6px;margin-top:6px}
.ver .ab button{flex:1;min-height:44px;border-radius:10px;border:1px solid var(--line);background:var(--panel2);cursor:pointer;font-weight:700}
.ver .ab button.a[aria-pressed="true"]{background:var(--accent);color:#fff;border-color:var(--accent)}
.ver .ab button.b[aria-pressed="true"]{background:var(--b);color:#fff;border-color:var(--b)}
.tag{display:inline-block;border-radius:6px;padding:0 5px;font-size:.72rem;font-weight:700;background:var(--panel2)}
.tag.new{background:var(--accent);color:#fff}
.card{background:var(--panel);border:1px solid var(--line);border-radius:14px;padding:10px;margin:8px 0}
.bar{display:flex;flex-wrap:wrap;gap:8px;align-items:center;justify-content:space-between}
.seg{display:inline-flex;border:1px solid var(--line);border-radius:12px;overflow:hidden}
.seg button{min-height:44px;min-width:64px;padding:6px 12px;border:0;background:var(--panel);cursor:pointer}
.seg button[aria-pressed="true"]{background:var(--accent);color:#fff}
.info{font-size:.85rem;color:var(--muted);overflow-wrap:anywhere;margin:6px 0}
.info b{color:var(--text)}
.info .a{color:var(--accent);font-weight:700} .info .b{color:var(--b);font-weight:700}
.sbs{display:flex;gap:8px}
.sbs figure{flex:1 1 0;min-width:0;margin:0}
.sbs.stack{flex-direction:column}
figure img{display:block;width:100%;height:auto;background:#000;border-radius:8px}
figcaption{font-size:.78rem;color:var(--muted);margin-top:2px;overflow-wrap:anywhere}
.wipe{position:relative;touch-action:pan-y;user-select:none;-webkit-user-select:none;border-radius:8px;overflow:hidden;background:#000}
.wipe img{display:block;width:100%;height:auto;pointer-events:none}
.wipe img.top{position:absolute;inset:0;height:100%;object-fit:fill}
.wipe .handle{position:absolute;top:0;bottom:0;width:3px;margin-left:-1.5px;background:#fff;box-shadow:0 0 0 1px #0008}
.wipe .lbl{position:absolute;top:6px;padding:2px 8px;border-radius:8px;font-size:.75rem;font-weight:700;color:#fff}
.wipe .lbl.a{left:6px;background:var(--accent)} .wipe .lbl.b{right:6px;background:var(--b)}
input[type=range]{width:100%;min-height:44px}
.empty{color:var(--muted);padding:20px;text-align:center}
.tools{display:flex;flex-wrap:wrap;gap:8px;margin:6px 0 10px}
.tools input{flex:1 1 220px;min-height:44px;padding:8px 12px;border-radius:12px;border:1px solid var(--line);background:var(--panel)}
.tools select{min-height:44px;padding:6px 10px;border-radius:12px;border:1px solid var(--line);background:var(--panel)}
.grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(160px,1fr));gap:10px}
.grid a.sc{display:block;background:var(--panel);border:1px solid var(--line);border-radius:12px;padding:6px;text-decoration:none;font-size:.85rem}
.grid a.sc img{display:block;width:100%;aspect-ratio:16/10;object-fit:contain;background:#000;border-radius:8px}
.grid a.sc .t{font-weight:600;margin-top:4px;overflow-wrap:anywhere}
.grid a.sc .m{color:var(--muted);font-size:.78rem}
footer{color:var(--muted);font-size:.8rem;margin:18px 0 8px;text-align:center}
.ledger h2{font-size:1rem;margin:0 0 4px}.ledger p{margin:4px 0;font-size:.9rem}
.ledger summary{cursor:pointer;min-height:44px;display:flex;align-items:center;font-size:.9rem}\n.ledger ol{margin:6px 0 0;padding-left:1.2em;font-size:.85rem}.ledger li{margin:4px 0;overflow-wrap:anywhere}
.ledger code{font-size:.8rem}.ledger .m{color:var(--muted)}
.grid a.sc .lc{color:var(--text);font-size:.78rem}
@media (max-width:380px){.grid{grid-template-columns:repeat(2,1fr)}}
"""

THEME_JS = """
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
})();
"""

HEAD = """<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="color-scheme" content="dark light">
<title>{title}</title>
<script>(function(){{try{{var t=localStorage.getItem("apexArchiveTheme");if(t==="light"||t==="dark"){{document.documentElement.setAttribute("data-theme",t);}}}}catch(e){{}}}})();</script>
<link rel="stylesheet" href="{css}">
</head>
<body>
<main>
"""

SCREEN_JS = r"""
(function(){
var D=JSON.parse(document.getElementById("screen-data").textContent);
var R=D.root, S=D.snapshots, cells=Object.keys(D.screen.cells);
function $(id){return document.getElementById(id);}
function esc(s){return String(s==null?"":s).replace(/[&<>"']/g,function(c){return {"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c];});}
var st={cell:cells[0],a:null,b:null,mode:"sbs",pos:50};
function vers(){return D.screen.cells[st.cell]||[];}
function readHash(){var o={};location.hash.replace(/^#/,"").split("&").forEach(function(kv){var i=kv.indexOf("=");if(i>0)o[decodeURIComponent(kv.slice(0,i))]=decodeURIComponent(kv.slice(i+1));});return o;}
function writeHash(){var h="#cell="+encodeURIComponent(st.cell)+"&a="+st.a+"&b="+st.b+"&mode="+st.mode;try{history.replaceState(null,"",h);}catch(e){}}
function defaults(){var n=vers().length;st.b=n-1;st.a=Math.max(0,n-2);}
function range(v){var f=S[v.snaps[0]],l=S[v.snaps[v.snaps.length-1]];
  return v.snaps.length>1? f.captured+" \u2192 "+l.captured : f.captured;}
function snapLink(id){var s=S[id];return '<a href="'+esc(R+s.compare+"#pair="+encodeURIComponent(D.screen.id+"__"+st.cell.split("/")[1]))+'">'+esc(s.id)+'</a>';}
function commitLink(id){var s=S[id];return '<a href="https://github.com/'+esc(s.repo)+'/commit/'+esc(s.sha)+'"><code>'+esc(s.short)+'</code></a>';}
function renderCells(){var h="";cells.forEach(function(c){var n=D.screen.cells[c].length;
  h+='<button type="button" data-cell="'+esc(c)+'" aria-pressed="'+(c===st.cell)+'">'+esc(c)+' <small>'+n+(n===1?" version":" versions")+'</small></button>';});
  $("cells").innerHTML=h;}
function renderStrip(){var vs=vers(),h="";
  vs.forEach(function(v,i){var f=S[v.first];
    h+='<div class="ver'+(i===st.a?" selA":"")+(i===st.b?" selB":"")+'" data-i="'+i+'">'
     +'<img class="shot" loading="lazy" alt="'+esc(D.screen.label+" "+st.cell+" version "+(i+1))+'" src="'+esc(R+v.thumb)+'" data-i="'+i+'">'
     +'<div class="when">v'+(i+1)+(i===vs.length-1?' <span class="tag new">latest</span>':'')+(v.firstSeen!==v.first?' <span class="tag">revert</span>':'')+(v.full?'':' <span class="tag">thumb only</span>')+'<br>'+esc(range(v))+'</div>'
     +'<div class="meta">'+v.snaps.length+(v.snaps.length===1?" snapshot":" snapshots")+' \u00b7 commit '+commitLink(v.first)+'<br>'+snapLink(v.first)+'</div>'
     +'<div class="ab"><button type="button" class="a" data-set="a" data-i="'+i+'" aria-pressed="'+(i===st.a)+'" aria-label="Compare as A">A</button>'
     +'<button type="button" class="b" data-set="b" data-i="'+i+'" aria-pressed="'+(i===st.b)+'" aria-label="Compare as B">B</button></div></div>';});
  $("strip").innerHTML=h;
  var sel=$("strip").querySelector(".selB");if(sel&&sel.scrollIntoView){try{sel.scrollIntoView({block:"nearest",inline:"nearest"});}catch(e){}}}
function describe(k,i){var v=vers()[i];if(!v)return "";var f=S[v.first],fs=S[v.firstSeen],last=S[v.snaps[v.snaps.length-1]];
  var prev=i>0?vers()[i-1]:null;
  return '<div><span class="'+k+'">'+k.toUpperCase()+'</span> <b>v'+(i+1)+'</b> \u00b7 first appeared in '+snapLink(v.first)
   +' (captured '+esc(f.captured)+(f.commitDate?', committed '+esc(f.commitDate):'')+', commit '+commitLink(v.first)+')'
   +(v.firstSeen!==v.first?' \u00b7 same image first seen in '+snapLink(v.firstSeen)+' (revert)':'')
   +(v.snaps.length>1?' \u00b7 unchanged through '+snapLink(last.id):'')
   +(prev?' \u00b7 previous image last seen in '+snapLink(prev.snaps[prev.snaps.length-1]):' \u00b7 earliest archived image of this cell')+'</div>';}
function renderView(){var vs=vers(),A=vs[st.a],B=vs[st.b];
  $("info").innerHTML=describe("a",st.a)+describe("b",st.b);
  if(!A||!B){$("view").innerHTML='<p class="empty">No images.</p>';return;}
  if(st.mode==="wipe"){
    $("view").innerHTML='<div class="wipe" id="wipe"><img alt="A" src="'+esc(R+(A.full||A.thumb))+'"><img class="top" alt="B" src="'+esc(R+(B.full||B.thumb))+'">'
     +'<div class="handle" id="handle"></div><span class="lbl a">A v'+(st.a+1)+'</span><span class="lbl b">B v'+(st.b+1)+'</span></div>'
     +'<input type="range" id="pos" min="0" max="100" step="0.5" value="'+st.pos+'" aria-label="Wipe position">';
    setPos(st.pos);
    var w=$("wipe"),drag=false;
    function at(ev){var r=w.getBoundingClientRect();setPos(Math.max(0,Math.min(100,(ev.clientX-r.left)/r.width*100)));}
    w.addEventListener("pointerdown",function(ev){drag=true;try{w.setPointerCapture(ev.pointerId);}catch(e){}at(ev);});
    w.addEventListener("pointermove",function(ev){if(drag)at(ev);});
    w.addEventListener("pointerup",function(){drag=false;});w.addEventListener("pointercancel",function(){drag=false;});
    $("pos").addEventListener("input",function(){setPos(+this.value);});
  } else {
    $("view").innerHTML='<div class="sbs" id="sbs"><figure><img alt="A" src="'+esc(R+(A.full||A.thumb))+'"><figcaption><span style="color:var(--accent);font-weight:700">A</span> v'+(st.a+1)+' \u00b7 '+esc(S[A.first].captured)+'</figcaption></figure>'
     +'<figure><img alt="B" src="'+esc(R+(B.full||B.thumb))+'"><figcaption><span style="color:var(--b);font-weight:700">B</span> v'+(st.b+1)+' \u00b7 '+esc(S[B.first].captured)+'</figcaption></figure></div>';
    var im=$("sbs").querySelector("img");
    function lay(){var wide=im.naturalWidth>im.naturalHeight, narrow=window.innerWidth<window.innerHeight;$("sbs").classList.toggle("stack",wide&&narrow);}
    if(im.complete)lay();else im.addEventListener("load",lay);
  }}
function setPos(p){st.pos=p;var w=$("wipe");if(!w)return;var t=w.querySelector("img.top");t.style.clipPath="inset(0 0 0 "+p+"%)";t.style.webkitClipPath="inset(0 0 0 "+p+"%)";$("handle").style.left=p+"%";var r=$("pos");if(r&&+r.value!==p)r.value=p;}
function renderMode(){[].forEach.call($("mode").querySelectorAll("button"),function(b){b.setAttribute("aria-pressed",String(b.getAttribute("data-mode")===st.mode));});}
function all(){renderCells();renderStrip();renderMode();renderView();writeHash();}
$("cells").addEventListener("click",function(ev){var b=ev.target.closest("button[data-cell]");if(!b)return;st.cell=b.getAttribute("data-cell");defaults();all();});
$("strip").addEventListener("click",function(ev){var b=ev.target.closest("[data-set]");var i;
  if(b){i=+b.getAttribute("data-i");st[b.getAttribute("data-set")]=i;}
  else{var im=ev.target.closest("img.shot");if(!im)return;i=+im.getAttribute("data-i");if(i===st.b)return;st.a=st.b;st.b=i;if(st.a>st.b){var t=st.a;st.a=st.b;st.b=t;}}
  all();});
$("mode").addEventListener("click",function(ev){var b=ev.target.closest("button[data-mode]");if(!b)return;st.mode=b.getAttribute("data-mode");all();});
$("swap").addEventListener("click",function(){var t=st.a;st.a=st.b;st.b=t;all();});
window.addEventListener("resize",function(){if(st.mode==="sbs")renderView();});
var o=readHash();
if(o.cell&&D.screen.cells[o.cell])st.cell=o.cell;
defaults();
var n=vers().length;
if(o.a!=null&&+o.a>=0&&+o.a<n)st.a=+o.a; if(o.b!=null&&+o.b>=0&&+o.b<n)st.b=+o.b;
if(o.mode==="wipe"||o.mode==="sbs")st.mode=o.mode;
all();
})();
"""

INDEX_JS = r"""
(function(){
var D=JSON.parse(document.getElementById("index-data").textContent);
function $(id){return document.getElementById(id);}
function esc(s){return String(s==null?"":s).replace(/[&<>"']/g,function(c){return {"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c];});}
var key="apexScreenIndex";
try{var sv=JSON.parse(sessionStorage.getItem(key)||"{}");if(sv.q)$("q").value=sv.q;if(sv.sort)$("sort").value=sv.sort;}catch(e){}
function render(){var q=$("q").value.trim().toLowerCase(), sort=$("sort").value;
  var list=D.screens.filter(function(s){return !q||(s.label+" "+s.id+" "+s.area).toLowerCase().indexOf(q)>=0;});
  function lk(s){return (s.ledger&&s.ledger.at)||"";}
  list.sort(sort==="recent"?function(a,b){return lk(b).localeCompare(lk(a))||b.lastChangeIdx-a.lastChangeIdx||a.label.localeCompare(b.label);}
    :sort==="versions"?function(a,b){return b.versions-a.versions||a.label.localeCompare(b.label);}
    :function(a,b){return a.label.localeCompare(b.label)||a.id.localeCompare(b.id);});
  $("count").textContent=list.length+" of "+D.screens.length+" screens";
  $("grid").innerHTML=list.length?list.map(function(s){
    var ch=s.changes?(s.changes+(s.changes===1?" change":" changes")+(s.lastChange?" \u00b7 last in "+esc(D.snapshots[s.lastChange].captured):"")):"unchanged";
    return '<a class="sc" href="./'+encodeURIComponent(s.id)+'/">'+(s.thumb?'<img loading="lazy" alt="" src="../'+esc(s.thumb)+'">':'')
     +'<div class="t">'+esc(s.label)+'</div><div class="m">'+esc(s.id)+' \u00b7 '+esc(s.area)+'</div>'
     +'<div class="m"><b>'+s.versions+'</b> '+(s.versions===1?"version":"versions")+' in '+s.cells+(s.cells===1?" cell":" cells")+' \u00b7 '+ch+'</div>'
     +(s.ledger&&s.ledger.text?'<div class="lc">'+esc(s.ledger.text)+'</div>':'')+'</a>';}).join("")
    :'<p class="empty">No screen matches.</p>';
  try{sessionStorage.setItem(key,JSON.stringify({q:$("q").value,sort:sort}));}catch(e){}}
$("q").addEventListener("input",render);$("sort").addEventListener("change",render);
render();
})();
"""


def header(title_html, sub_html, crumbs_html):
    return f"""<header class="top">
<div><div class="crumbs">{crumbs_html}</div><h1>{title_html}</h1><p class="sub">{sub_html}</p></div>
<button class="theme" id="themeToggle" type="button" aria-label="Toggle theme"></button>
</header>
"""


def pt_label(utc):
    """"2026-12-20T03:45:28Z" -> "Dec 19, 2026, 7:45 PM PT" (the archive's dates are Pacific)."""
    import datetime
    from zoneinfo import ZoneInfo
    try:
        dt = datetime.datetime.fromisoformat(str(utc).replace("Z", "+00:00"))
    except ValueError:
        return str(utc or "")
    return dt.astimezone(ZoneInfo("America/Los_Angeles")).strftime("%b %-d, %Y, %-I:%M %p PT")


def last_changed_text(sm):
    """"last changed Dec 19, 2026, 7:45 PM PT at 96c29173d3" from ledger_summary(), or the first-seen line."""
    if not sm:
        return ""
    if sm["last_changed"]:
        r = sm["last_changed"]
        return f"last changed {pt_label(r['at'])} at {r['short']}"
    r = sm["first_seen"]
    return f"unchanged since {pt_label(r['at'])} ({r['short']})"


def render_ledger(sm, retained, repo="brycejmurrin/f1-game", root="../../"):
    """The screen page's ledger card: last change + the newest rows. Hashes and dates only (the images of
    pruned snapshots are gone); a snapshot link only when that snapshot is still on the site."""
    if not sm:
        return ""
    items = []
    for r in sm["rows"]:
        snap = (f'<a href="{root}snapshots/{e(r["snapshot"])}/compare/">{e(r["snapshot"])}</a>' if r["snapshot"] in retained
                else f'<span class="m">{e(r["snapshot"])}</span>')
        pct = f" &middot; up to {r['pct']}% pixels" if r.get("pct") is not None else ""
        items.append(f'<li><b>{e(pt_label(r["at"]))}</b> &middot; <a href="https://github.com/{e(repo)}/commit/{e(r["sha"])}"><code>{e(r["short"])}</code></a>'
                     f' &middot; ' + "; ".join(x for x in (r["cells"] and "changed: " + e(", ".join(r["cells"])),
                                                       r["new_cells"] and "first seen: " + e(", ".join(r["new_cells"]))) if x) + f'{pct}'
                     f' &middot; {snap}<br><span class="m">{e(r["subject"] or "")}</span></li>')
    more = sm["changes"] + 1 - len(sm["rows"]) + sm["older_dropped"]
    return (f'<section class="card ledger" id="ledger"><h2>History</h2><p><b>{e(last_changed_text(sm)[:1].upper() + last_changed_text(sm)[1:])}</b>'
            f' &middot; {sm["changes"]} change(s) recorded</p>'
            f'<details><summary>Newest {len(items)} event(s)</summary><ol>{"".join(items)}</ol></details>'
            + (f'<p class="m">{more} older event(s) not shown: <a href="./history.json">history.json</a>, '
               f'<a href="../ledger.json">ledger.json</a></p>' if more > 0 else
               f'<p class="m"><a href="./history.json">history.json</a> &middot; <a href="../ledger.json">ledger.json</a></p>')
            + "</section>\n")


def render_screen_page(s, snapshots, sm=None):
    data = {"root": "../../", "screen": s, "snapshots": snapshots}
    nv = sum(len(v) for v in s["cells"].values())
    return (HEAD.format(title=e(f"{s['label']} — screen history · Apex UI Archive"), css="../screens.css")
            + header(e(s["label"]), f"<code>{e(s['id'])}</code> &middot; {e(s['area'])} &middot; {nv} distinct image(s) across {len(snapshots)} snapshot(s). "
                     "Tap a thumbnail to compare it with the selected B, or use the A / B buttons.",
                     '<a href="../../">Archive</a> / <a href="../">Screens</a>')
            + render_ledger(sm, set(snapshots))
            + """<nav class="pills" id="cells" aria-label="Cell (profile / viewport)"></nav>
<div class="strip" id="strip" aria-label="Versions, oldest first"></div>
<section class="card">
<div class="bar"><div class="seg" id="mode" role="group" aria-label="Compare mode"><button type="button" data-mode="sbs">Side by side</button><button type="button" data-mode="wipe">Wipe</button></div>
<div class="seg"><button type="button" id="swap">Swap A/B</button></div></div>
<div class="info" id="info"></div>
<div id="view"></div>
</section>
"""
            + f'<footer><a href="{REPO_URL}">brycejmurrin/f1-game-ui-archive</a> &middot; dates are Pacific</footer>\n</main>\n'
            + f'<script id="screen-data" type="application/json">{js_json(data)}</script>\n'
            + '<script src="../screen.js"></script>\n<script src="../theme.js"></script>\n</body>\n</html>\n')


def render_index_page(summaries, snapshots):
    data = {"screens": summaries, "snapshots": snapshots}
    return (HEAD.format(title="Screen history · Apex UI Archive", css="./screens.css")
            + header("Screen history", f"Follow one screen through {len(snapshots)} snapshot(s) to find when it changed.",
                     '<a href="../">Archive</a>')
            + """<div class="tools"><input id="q" type="search" placeholder="Search screens (name, id, area)" aria-label="Search screens" autocomplete="off">
<select id="sort" aria-label="Sort"><option value="name">A–Z</option><option value="recent">Recently changed</option><option value="versions">Most versions</option></select></div>
<p class="sub" id="count"></p>
<div class="grid" id="grid"></div>
"""
            + f'<footer><a href="{REPO_URL}">brycejmurrin/f1-game-ui-archive</a> &middot; <a href="./screens.json">screens.json</a></footer>\n</main>\n'
            + f'<script id="index-data" type="application/json">{js_json(data)}</script>\n'
            + '<script src="./index.js"></script>\n<script src="./theme.js"></script>\n</body>\n</html>\n')


def load_compare(meta):
    d = meta.get("_path")
    if d is None:
        return None
    f = Path(d) / (meta.get("compare") or {}).get("path", "compare/") / "index.html"
    return compare_data(f.read_text(encoding="utf-8")) if f.is_file() else None


def build(site, snaps_newest_first):
    """Write site/screens/. snaps_newest_first: load_snapshots() output (metas with _dir and _path)."""
    site = Path(site)
    cache = {}
    rows = [(m, snapshot_images(site, m, load_compare(m), cache)) for m in reversed(snaps_newest_first)]
    screens, snapshots = build_history(rows)
    out = site / "screens"
    if out.is_dir():
        shutil.rmtree(out)  # screens that no longer exist (retention) must not leave stale pages
    out.mkdir(parents=True)
    ledger = load_ledger(ledger_path(site))
    summaries = [screen_summary(s, snapshots) for s in screens.values()]
    sms = {s["id"]: ledger_summary(ledger, s["id"]) for s in screens.values()} if ledger else {}
    for x in summaries:
        sm = sms.get(x["id"])
        if sm:
            r = sm["last_changed"] or sm["first_seen"]
            x["ledger"] = {"text": last_changed_text(sm), "at": r["at"], "short": r["short"], "changes": sm["changes"]}
    summaries.sort(key=lambda x: (x["label"].lower(), x["id"]))
    for s in screens.values():
        d = out / s["id"]
        d.mkdir()
        (d / "index.html").write_text(render_screen_page(s, snapshots, sms.get(s["id"])), encoding="utf-8")
        rep = screen_report(s, snapshots)
        if ledger:
            rep["ledger"] = {"summary": sms.get(s["id"]), "history": ledger_history(ledger, s["id"]), "url": "screens/ledger.json"}
        (d / "history.json").write_text(json.dumps(rep, indent=1) + "\n", encoding="utf-8")
    if ledger:  # the whole ledger, for agents: PAGES_URL + screens/ledger.json
        shutil.copyfile(ledger_path(site), out / "ledger.json")
    for name, text in (("screens.css", CSS), ("screen.js", SCREEN_JS), ("index.js", INDEX_JS), ("theme.js", THEME_JS)):
        (out / name).write_text(text, encoding="utf-8")
    (out / "index.html").write_text(render_index_page(summaries, snapshots), encoding="utf-8")
    (out / "screens.json").write_text(json.dumps({"snapshots": snapshots, "screens": screens}, separators=(",", ":")) + "\n", encoding="utf-8")
    (out / "index.json").write_text(json.dumps({"schema": SCHEMA, "snapshots": list(snapshots), "screens": summaries}, indent=1) + "\n", encoding="utf-8")
    return {"screens": len(screens), "versions": sum(x["versions"] for x in summaries)}



# ---- screen ledger (#77 finding 6, #129 W7) ---------------------------------------------------------
# keep_snapshots: 1 prunes every older snapshot, so the version history above only ever sees one. The
# ledger is the part that survives pruning: per screen x cell, a bounded list of change events (hashes,
# never images) in state/screen-ledger.json, committed with each snapshot by publish.py and copied to
# site/screens/ledger.json by build(). Seeded once from git history (--seed-git) of state/ + site/snapshots/.

LEDGER_SCHEMA = "apex-screen-ledger/1"
LEDGER_MAX_EVENTS = 6    # per cell: first-seen + the newest LEDGER_MAX_EVENTS - 1 changes
HASH_LEN = 16            # hash prefixes: assets/<prefix>*.webp|json, or `git log --all -- "site/assets/<prefix>*"`
LEDGER_MAX_APPLIED = 60  # snapshot ids remembered for idempotency
LINT_SEVS = ("error", "warn", "info")


def ledger_path(site):
    """state/screen-ledger.json next to <site> (the repo root's state/), or $APEX_SCREEN_LEDGER."""
    import os
    env = os.environ.get("APEX_SCREEN_LEDGER")
    return Path(env) if env else Path(site).resolve().parent / "state" / "screen-ledger.json"


def ledger_max_events():
    try:
        n = int(json.loads((Path(__file__).resolve().parents[2] / "config" / "retention.json").read_text())
                .get("ledger_events_per_cell", LEDGER_MAX_EVENTS))
        return max(2, n)
    except (OSError, ValueError, TypeError, AttributeError):
        return LEDGER_MAX_EVENTS


def empty_ledger():
    return {"schema": LEDGER_SCHEMA, "max_events": ledger_max_events(), "hash_len": HASH_LEN,
            "keys": {"s": "snapshot id", "i": "image sha256 prefix", "d": "DOM outline sha256 prefix (null: none; absent: same as the previous event)",
                     "l": "lint [error, warn, info] (null: not linted; absent: same as the previous event)", "p": "% pixels changed vs the previous snapshot",
                     "k": "new | image | dom | image+dom, + ' (revert)' when the image was seen before in this cell",
                     "cur": "cell: current image prefix when it differs from the last event's only below the diff threshold",
                     "seen": "cell: newest snapshot that had this cell", "dropped": "cell: older change events dropped (cap)"},
            "forms": [], "applied": [], "snapshots": {}, "screens": {}}


def load_ledger(path):
    try:
        d = json.loads(Path(path).read_text(encoding="utf-8"))
        if isinstance(d, dict) and d.get("schema") == LEDGER_SCHEMA:
            return d
    except (OSError, ValueError):
        pass
    return None


def _try_json(text):
    try:
        return json.loads(text) if text else None
    except ValueError:
        return None


def _pt_to_utc(label):
    """meta.json captured_at_pt ("Fri Dec 19, 2026, 1:48 AM PT") -> UTC ISO, for metas without captured_at_utc."""
    import datetime
    from zoneinfo import ZoneInfo
    try:
        dt = datetime.datetime.strptime(str(label or "").replace(" PT", ""), "%a %b %d, %Y, %I:%M %p")
    except ValueError:
        return None
    return dt.replace(tzinfo=ZoneInfo("America/Los_Angeles")).astimezone(datetime.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def snapshot_facts(read, sid, site=None, at_fallback=None):
    """One snapshot's ledger input. read(rel) -> text of site/snapshots/<sid>/<rel> or None (working tree or git).

    Returns {snapshot, sha, at, subject, cells: {(screen, cell): {img, dom, lint, pct}}, labels} or None."""
    meta = _try_json(read("meta.json"))
    if not isinstance(meta, dict):
        return None
    meta = dict(meta, _dir=sid)
    data = compare_data(read((meta.get("compare") or {}).get("path", "compare/") + "index.html"))
    if not data:
        return None
    images = snapshot_images(site or Path("."), meta, data, {})
    dom = (_try_json(read("dom/index.json")) or {}).get("screens") or {}
    lint_doc = _try_json(read("lint/lint.json"))
    lint = {}
    if isinstance(lint_doc, dict):
        for c in lint_doc.get("cells") or []:
            k = (c.get("screen"), f"{c.get('profile')}/{c.get('form')}")
            n = lint.setdefault(k, [0, 0, 0])
            for f in c.get("findings") or []:
                if f.get("sev") in LINT_SEVS and not f.get("na"):
                    n[LINT_SEVS.index(f["sev"])] += 1
    ch = _try_json(read("changes/changes.json")) or {}
    pct, same = {}, set()
    for r in ch.get("rows") or []:
        k = (r.get("screen"), f"{r.get('profile')}/{r.get('form')}")
        if r.get("status") in ("changed", "unstable") and r.get("pct") is not None:
            pct[k] = round(float(r["pct"]), 3)
        elif r.get("status") == "unchanged":
            same.add(k)  # bytes differ at most below the diff threshold: not a visual change
    cells, labels = {}, {}
    for im in images:
        if im["hash"].startswith("t:"):
            continue
        k = (im["screen"], im["cell"])
        if k in cells:
            continue
        labels.setdefault(im["screen"], (im["label"], im["area"]))
        d = ((dom.get(im["screen"]) or {}).get("cells", {}).get(im["cell"]) or {}).get("sha256")
        cells[k] = {"img": im["hash"][:HASH_LEN], "dom": d[:HASH_LEN] if d else None,
                    "lint": lint.get(k, [0, 0, 0]) if isinstance(lint_doc, dict) else None,
                    "pct": pct.get(k), "same": k in same}
    at = meta.get("captured_at_utc") or _pt_to_utc(meta.get("captured_at_pt")) or at_fallback or ""
    return {"snapshot": sid, "sha": meta.get("sha", ""), "at": at[:19] + "Z" if len(at) >= 19 else at,
            "subject": meta.get("commit_subject") or "", "base": ch.get("base"), "cells": cells, "labels": labels}


def _cell_order(cell):
    p, _, f = cell.partition("/")
    return (PROFILES.index(p) if p in PROFILES else 9, VIEWPORTS.index(f) if f in VIEWPORTS else 99, cell)


def _expand(evs):
    """Stored events -> full events (d and l carried forward when absent)."""
    out, d, li = [], None, None
    for e in evs:
        d, li = e.get("d", d), e.get("l", li)
        out.append(dict(e, d=d, l=li))
    return out


def _compact(evs):
    """Full events -> stored events: d and l only where they differ from the previous event."""
    out, prev = [], None
    for e in evs:
        c = {k: v for k, v in e.items() if k not in ("d", "l")}
        for k in ("d", "l"):
            if prev is None or e.get(k) != prev.get(k):
                c[k] = e.get(k)
        out.append(c)
        prev = e
    return out


def ledger_apply(ledger, facts):
    """Fold one snapshot into the ledger (in place). Idempotent per snapshot id; an older snapshot than the
    newest applied one is ignored (a late re-run must not rewrite history). Unchanged runs collapse: a cell
    gets an event only when its image or DOM hash changes (a missing DOM is not a change); otherwise only
    its last_seen moves. Returns the number of new events."""
    sid = facts["snapshot"]
    if sid in ledger["applied"]:
        return 0
    newest = (ledger.get("updated") or {}).get("at")
    if newest and facts["at"] and facts["at"] < newest:
        return 0
    cap = ledger.get("max_events") or LEDGER_MAX_EVENTS
    # changes.json measured against another snapshot than the ledger's previous one: its pct/"same" don't apply
    trust = bool(facts.get("base")) and facts["base"] == (ledger.get("updated") or {}).get("snapshot")
    added = 0
    for (screen, cell), c in facts["cells"].items():
        if not trust:
            c = dict(c, pct=None, same=False)
        sc = ledger["screens"].setdefault(screen, {"label": screen, "area": "", "cells": {}})
        lab = facts["labels"].get(screen)
        if lab:
            sc["label"], sc["area"] = lab[0] or sc["label"], lab[1] or sc["area"]
        lc = sc["cells"].get(cell)
        ev = {"s": sid, "i": c["img"], "d": c["dom"], "l": c["lint"]}
        if lc is None:
            sc["cells"][cell] = {"seen": sid, "dropped": 0, "ev": _compact([dict(ev, k="new")])}
            added += 1
            continue
        evs = _expand(lc["ev"])
        last = evs[-1]
        img_changed = lc.get("cur", last["i"]) != c["img"]
        dom_changed = bool(last.get("d") and c["dom"] and last["d"] != c["dom"])
        lc["seen"] = sid
        if img_changed and not dom_changed and c.get("same"):
            # the snapshot diff measured no visual change (sub-threshold capture noise): no event, but keep the
            # current hash so the next comparison is against the image on the site
            if c["img"] == last["i"]:
                lc.pop("cur", None)
            else:
                lc["cur"] = c["img"]
            continue
        if not (img_changed or dom_changed):
            if c["dom"] and not last.get("d"):
                last["d"] = c["dom"]  # DOM outlines started after this image: same screen, now with its DOM hash
                lc["ev"] = _compact(evs)
            continue
        kind = "image+dom" if img_changed and dom_changed else "image" if img_changed else "dom"
        if img_changed and c["img"] in {e["i"] for e in evs}:
            kind += " (revert)"
        ev.update(k=kind)
        if img_changed and c["pct"] is not None:
            ev["p"] = c["pct"]
        evs.append(ev)
        lc.pop("cur", None)
        added += 1
        while len(evs) > cap:  # keep first-seen (ev[0]); drop the oldest change after it
            evs.pop(1)
            lc["dropped"] += 1
        lc["ev"] = _compact(evs)
    for sc in ledger["screens"].values():
        sc["cells"] = {k: sc["cells"][k] for k in sorted(sc["cells"], key=_cell_order)}
    forms = {k.split("/", 1)[1] for _, k in facts["cells"]} | set(ledger.get("forms") or [])
    ledger["forms"] = [f for f in VIEWPORTS if f in forms] + sorted(forms - set(VIEWPORTS))
    ledger["snapshots"][sid] = {"sha": facts["sha"], "at": facts["at"], "subject": facts["subject"][:100]}
    ledger["applied"] = (ledger["applied"] + [sid])[-LEDGER_MAX_APPLIED:]
    ledger["updated"] = {"snapshot": sid, "at": facts["at"]}
    used = set(ledger["applied"][-1:])  # snapshot table: only ids an event or last_seen still names
    for sc in ledger["screens"].values():
        for lc in sc["cells"].values():
            used.add(lc["seen"])
            used.update(e["s"] for e in lc["ev"])
    ledger["snapshots"] = {k: v for k, v in ledger["snapshots"].items() if k in used}
    return added


def dump_ledger(ledger):
    """Stable text: one line per cell, so a capture's commit diff shows exactly the cells that changed."""
    head = {k: ledger[k] for k in ("schema", "max_events", "hash_len", "keys", "updated", "forms", "applied") if k in ledger}
    lines = ["{"]
    lines += [f" {json.dumps(k)}: {json.dumps(v, separators=(',', ':'))}," for k, v in head.items()]
    lines.append(' "snapshots": {')
    snaps = sorted(ledger["snapshots"].items(), key=lambda kv: (kv[1].get("at") or "", kv[0]))
    lines += [f"  {json.dumps(k)}: {json.dumps(v, separators=(',', ':'), ensure_ascii=False)}" + ("," if i < len(snaps) - 1 else "")
              for i, (k, v) in enumerate(snaps)]
    lines += [" },", ' "screens": {']
    ids = sorted(ledger["screens"])
    for i, sid in enumerate(ids):
        sc = ledger["screens"][sid]
        lines.append(f"  {json.dumps(sid)}: {{\"label\": {json.dumps(sc['label'], ensure_ascii=False)}, \"area\": {json.dumps(sc['area'], ensure_ascii=False)}, \"cells\": {{")
        cells = list(sc["cells"].items())
        lines += [f"   {json.dumps(c)}: {json.dumps(v, separators=(',', ':'))}" + ("," if j < len(cells) - 1 else "")
                  for j, (c, v) in enumerate(cells)]
        lines.append("  }}" + ("," if i < len(ids) - 1 else ""))
    lines += [" }", "}"]
    return "\n".join(lines) + "\n"


def write_ledger(path, ledger):
    path = Path(path)
    text = dump_ledger(ledger)
    if path.is_file() and path.read_text(encoding="utf-8") == text:
        return False
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(path.suffix + ".tmp")
    tmp.write_text(text, encoding="utf-8")
    tmp.replace(path)
    return True


def update_ledger(site, sid, path=None):
    """publish.py: fold snapshot <sid> (working tree) into the ledger file. Returns {events, bytes, changed}."""
    site = Path(site)
    path = Path(path) if path else ledger_path(site)
    base = site / "snapshots" / sid

    def read(rel):
        f = base / rel
        return f.read_text(encoding="utf-8") if f.is_file() else None
    ledger = load_ledger(path) or empty_ledger()
    facts = snapshot_facts(read, sid, site)
    n = ledger_apply(ledger, facts) if facts else 0
    changed = write_ledger(path, ledger)
    return {"events": n, "bytes": path.stat().st_size, "changed": changed}


def seed_ledger_from_git(repo, site_rel="site", state_rel="state/last-capture.json", rev="HEAD"):
    """A ledger rebuilt from every snapshot git still has: the commits that moved state/last-capture.json
    (oldest first), each read at that commit. A shallow clone seeds from the history it has."""
    import datetime
    import subprocess

    def git(*a):
        r = subprocess.run(["git", "-C", str(repo), *a], capture_output=True, text=True)
        return r.stdout if r.returncode == 0 else None
    ledger = empty_ledger()
    commits = [ln.split() for ln in (git("log", "--format=%H %cI", "--reverse", rev, "--", state_rel) or "").splitlines() if ln.strip()]
    seen = set()
    for c, when in commits:
        st = _try_json(git("show", f"{c}:{state_rel}"))
        sid = (st or {}).get("snapshot_id")
        if not sid or sid in seen or not SAFE_ID_RE.match(sid):
            continue
        seen.add(sid)
        utc = datetime.datetime.fromisoformat(when).astimezone(datetime.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
        facts = snapshot_facts(lambda rel, c=c, sid=sid: git("show", f"{c}:{site_rel}/snapshots/{sid}/{rel}"), sid, at_fallback=utc)
        if facts:
            ledger_apply(ledger, facts)
    return ledger


def _ev_row(ledger, ev):
    s = ledger["snapshots"].get(ev["s"], {})
    return {"snapshot": ev["s"], "sha": s.get("sha"), "short": (s.get("sha") or "")[:10], "captured_at": s.get("at"),
            "subject": s.get("subject"), "kind": ev.get("k"), "image_sha256_prefix": ev.get("i"), "dom_sha256_prefix": ev.get("d"),
            "lint": dict(zip(LINT_SEVS, ev["l"])) if ev.get("l") else None, "pct": ev.get("p")}


def ledger_history(ledger, screen, limit=None):
    """screens/<id>.json `history`: change events of one screen, newest first, across its cells merged by
    snapshot ({snapshot, sha, short, captured_at, subject, kind, cells: {cell: {kind, image_sha256_prefix, dom_sha256_prefix,
    lint, pct}}}). Hash prefixes are HASH_LEN hex chars of the asset name (site/assets/<sha256>.webp|.json).
    The cells' first-seen rows are included (kind "new"). [] when the ledger has no such screen."""
    sc = (ledger or {}).get("screens", {}).get(screen)
    if not sc:
        return []
    by = {}
    for cell, lc in sc["cells"].items():
        for ev in _expand(lc["ev"]):
            r = _ev_row(ledger, ev)
            row = by.setdefault(ev["s"], {k: r[k] for k in ("snapshot", "sha", "short", "captured_at", "subject")} | {"cells": {}})
            row["cells"][cell] = {k: r[k] for k in ("kind", "image_sha256_prefix", "dom_sha256_prefix", "lint", "pct")}
    rows = sorted(by.values(), key=lambda r: (r["captured_at"] or "", r["snapshot"]), reverse=True)
    for r in rows:
        kinds = {c["kind"] for c in r["cells"].values()}
        r["kind"] = "new" if kinds == {"new"} else "changed"
    return rows[:limit] if limit else rows


def ledger_last_change(ledger, screen):
    """The newest non-first-seen event row of a screen (or its first-seen row when it never changed)."""
    rows = ledger_history(ledger, screen)
    return next((r for r in rows if r["kind"] == "changed"), rows[-1] if rows else None)


def ledger_summary(ledger, screen):
    """Short form for pages: {last_changed: {at, sha, short, snapshot, cells}, first_seen, changes, rows (<= 6)}."""
    rows = ledger_history(ledger, screen)
    if not rows:
        return None
    lc = next((r for r in rows if r["kind"] == "changed"), None)
    brief = lambda r: {"snapshot": r["snapshot"], "short": r["short"], "sha": r["sha"], "at": r["captured_at"],  # noqa: E731
                       "subject": r["subject"], "kind": r["kind"],
                       "cells": sorted((c for c, v in r["cells"].items() if v["kind"] != "new"), key=_cell_order),
                       "new_cells": sorted((c for c, v in r["cells"].items() if v["kind"] == "new"), key=_cell_order),
                       "pct": max([c["pct"] for c in r["cells"].values() if c.get("pct") is not None] or [None], key=lambda x: -1 if x is None else x)}
    dropped = sum(c["dropped"] for c in ledger["screens"][screen]["cells"].values())
    return {"last_changed": brief(lc) if lc else None, "first_seen": brief(rows[-1]),
            "changes": sum(1 for r in rows if r["kind"] == "changed"), "older_dropped": dropped,
            "rows": [brief(r) for r in rows[:6]]}

# ---- agent API: per-screen JSON report + CLI ----------------------------------------------------

SCHEMA = "apex-screen-history/1"
PAGES_URL = "https://brycejmurrin.github.io/f1-game-ui-archive/"


def _snap_ref(snapshots, sid):
    s = snapshots[sid]
    return {"snapshot": sid, "sha": s["sha"], "short": s["short"], "captured_pt": s["captured"],
            "commit_url": f"https://github.com/{s['repo']}/commit/{s['sha']}", "compare_site": s["compare"]}


def screen_report(s, snapshots):
    """The stable machine-readable history of one screen (schema apex-screen-history/1).

    Image paths are relative to the site root: site/<path> in a checkout, PAGES_URL + <path> live.
    Per cell: versions oldest first, and last_change = the newest image change bisected to the last
    snapshot with the previous image ("good") and the first with the new one ("bad")."""
    cells = {}
    for cell, vs in s["cells"].items():
        versions = []
        for i, v in enumerate(vs):
            versions.append({"v": i + 1, "hash": v["hash"], "thumb_hash": v.get("thumbHash"), "image": v["full"] or v["thumb"], "thumb": v["thumb"],
                             "thumb_only": not v["full"], "snapshots": list(v["snaps"]),
                             "first": _snap_ref(snapshots, v["first"]), "last": _snap_ref(snapshots, v["snaps"][-1]),
                             "first_seen": v["firstSeen"], "revert": v["firstSeen"] != v["first"]})
        last_change = None
        if len(vs) > 1:
            prev, cur = vs[-2], vs[-1]
            good, bad = _snap_ref(snapshots, prev["snaps"][-1]), _snap_ref(snapshots, cur["first"])
            repo = snapshots[cur["first"]]["repo"]
            last_change = {"good": good, "bad": bad, "before": prev["full"] or prev["thumb"], "after": cur["full"] or cur["thumb"],
                           "before_v": len(vs) - 1, "after_v": len(vs),
                           "commits_url": f"https://github.com/{repo}/compare/{good['sha']}...{bad['sha']}"}
        cells[cell] = {"versions": versions, "last_change": last_change}
    return {"schema": SCHEMA, "screen": s["id"], "label": s["label"], "area": s["area"],
            "page": f"screens/{s['id']}/", "snapshots": list(snapshots), "cells": cells}


def place_candidate(report, cand_images, cand_id):
    """Put a candidate capture against a screen's history: per cell, which archived version (if any) it equals."""
    out = {}
    for im in cand_images:
        if im["screen"] != report["screen"] or im["cell"] in out:
            continue
        vs = report["cells"].get(im["cell"], {}).get("versions", [])
        match = next((v["v"] for v in reversed(vs) if same_image({"hash": v["hash"], "thumbHash": v["thumb_hash"]}, im)), None)
        out[im["cell"]] = {"image": im["full"] or im["thumb"], "hash": im["hash"], "matches_v": match,
                           "same_as_latest": bool(vs) and match == vs[-1]["v"],
                           "latest": vs[-1]["image"] if vs else None, "latest_v": vs[-1]["v"] if vs else None}
    return {"id": cand_id, "cells": out}


def load_candidate(site, cand_dir, cache):
    """Images of a candidate capture (candidates/<id>/: meta.json + compare/index.html, same shape as a snapshot)."""
    cand_dir = Path(cand_dir).resolve()
    meta = json.loads((cand_dir / "meta.json").read_text()) if (cand_dir / "meta.json").is_file() else {}
    meta.update({"_dir": meta.get("candidate_id") or meta.get("snapshot_id") or cand_dir.name, "_path": cand_dir})
    site = Path(site).resolve()
    try:
        base = cand_dir.relative_to(site).as_posix()
    except ValueError:
        base = cand_dir.as_posix()
    images = snapshot_images(site, meta, load_compare(meta), cache, base=base)
    for im in images:  # content-addressed refs that do not resolve from outside site/: use site/assets/<hash>
        for k in ("full", "thumb"):
            p = im[k]
            if p and not (site / p).is_file() and HEX64_RE.match(posixpath.basename(p)) and (site / "assets" / posixpath.basename(p)).is_file():
                im[k] = "assets/" + posixpath.basename(p)
    return meta["_dir"], images


def contact_sheet(site, report, out_png, cells=None, candidate=None, tile=240):
    """One row per cell: every version's thumbnail (oldest first), labelled; the candidate last. Needs Pillow."""
    from PIL import Image, ImageDraw
    site = Path(site)
    rows = [c for c in report["cells"] if not cells or c in cells]
    cols = max([len(report["cells"][c]["versions"]) + (1 if candidate and c in candidate["cells"] else 0) for c in rows] or [1])
    th, lab, pad = int(tile * 0.625), 30, 6
    sheet = Image.new("RGB", (pad + cols * (tile + pad), max(1, len(rows)) * (th + lab + 18 + pad) + pad), (20, 20, 24))
    d = ImageDraw.Draw(sheet)
    for r, c in enumerate(rows):
        y = pad + r * (th + lab + 18 + pad)
        d.text((pad, y), f"{report['screen']}  {c}", fill=(255, 255, 255))
        items = [(f"v{v['v']} {v['first']['short']}", v["first"]["captured_pt"], v["thumb"], (90, 90, 100)) for v in report["cells"][c]["versions"]]
        if candidate and c in candidate["cells"]:
            cc = candidate["cells"][c]
            items.append((f"CANDIDATE {candidate['id']}", "= v%s" % cc["matches_v"] if cc["matches_v"] else "new image", cc["image"], (47, 125, 246)))
        for i, (l1, l2, rel, col) in enumerate(items):
            x = pad + i * (tile + pad)
            box = (x, y + 18, x + tile, y + 18 + th)
            d.rectangle(box, outline=col, width=2)
            p = Path(rel) if Path(rel).is_absolute() else site / rel
            if p.is_file():
                im = Image.open(p).convert("RGB")
                im.thumbnail((tile - 4, th - 4))
                sheet.paste(im, (x + (tile - im.width) // 2, y + 18 + (th - im.height) // 2))
            d.text((x + 2, y + 20 + th), l1[:40], fill=(255, 255, 255))
            d.text((x + 2, y + 34 + th), l2[:40], fill=(170, 170, 180))
    Path(out_png).parent.mkdir(parents=True, exist_ok=True)
    sheet.save(out_png)
    return out_png


def _text(report, candidate):
    lines = [f"{report['screen']} ({report['label']}, {report['area']}) across {len(report['snapshots'])} snapshot(s)"]
    for c, cell in report["cells"].items():
        vs, lc = cell["versions"], cell["last_change"]
        if lc:
            lines.append(f"  {c}: {len(vs)} versions; last change v{lc['before_v']}->v{lc['after_v']} between "
                         f"{lc['good']['snapshot']} (f1-game {lc['good']['short']}) and {lc['bad']['snapshot']} (f1-game {lc['bad']['short']}, captured {lc['bad']['captured_pt']})")
            lines.append(f"    before: site/{lc['before']}\n    after:  site/{lc['after']}\n    commits: {lc['commits_url']}")
        else:
            lines.append(f"  {c}: 1 version, unchanged since {vs[0]['first']['snapshot']} (site/{vs[0]['image']})")
        if candidate and c in candidate["cells"]:
            cc = candidate["cells"][c]
            lines.append(f"    candidate {candidate['id']}: " + (f"same as v{cc['matches_v']}" + (" (latest)" if cc["same_as_latest"] else " (an OLDER version)") if cc["matches_v"] else f"NEW image vs latest v{cc['latest_v']}") + f" ({cc['image']})")
    return "\n".join(lines)


def _ledger_cli(a):
    site = Path(a.site)
    path = Path(a.ledger_file) if a.ledger_file else ledger_path(site)
    if a.ledger_seed_git:
        repo = site.resolve().parent
        ledger = seed_ledger_from_git(repo, site_rel=site.resolve().relative_to(repo).as_posix())
        for d in sorted((site / "snapshots").glob("*/meta.json")):
            sid = d.parent.name

            def read(rel, base=d.parent):
                f = base / rel
                return f.read_text(encoding="utf-8") if f.is_file() else None
            facts = snapshot_facts(read, sid, site)
            if facts:
                ledger_apply(ledger, facts)
        write_ledger(path, ledger)
        n = sum(len(lc["ev"]) for sc in ledger["screens"].values() for lc in sc["cells"].values())
        print(f"ledger: {len(ledger['applied'])} snapshot(s), {len(ledger['screens'])} screen(s), {n} event(s), "
              f"{path.stat().st_size} bytes -> {path}")
        return 0
    if a.ledger_update:
        r = update_ledger(site, a.ledger_update, path)
        print(json.dumps(r))
        return 0
    ledger = load_ledger(path)
    if not ledger:
        print(f"no ledger at {path}", file=sys.stderr)
        return 2
    if a.ledger:
        if a.ledger not in ledger["screens"]:
            print(f"unknown screen {a.ledger!r} in the ledger", file=sys.stderr)
            return 2
        rows = ledger_history(ledger, a.ledger)
        if a.json:
            print(json.dumps({"schema": LEDGER_SCHEMA, "screen": a.ledger, "history": rows}, indent=1))
        else:
            for r in rows:
                cells = ", ".join(f"{c} {v['kind']}" + (f" {v['pct']}%" if v.get("pct") is not None else "") for c, v in r["cells"].items())
                print(f"{r['captured_at']}  {r['short']}  {r['kind']:8} {cells}")
        return 0
    rows = []
    for scr in ledger["screens"]:
        sm = ledger_summary(ledger, scr)
        lc = sm and sm["last_changed"]
        rows.append({"screen": scr, "last_changed": lc and lc["at"], "short": lc and lc["short"], "changes": sm["changes"] if sm else 0})
    rows.sort(key=lambda r: (r["last_changed"] or "", r["screen"]), reverse=True)
    if a.json:
        print(json.dumps({"schema": LEDGER_SCHEMA, "screens": rows}, indent=1))
    else:
        for r in rows:
            print(f"{r['screen']:40} {r['changes']:3} changes  last changed: {r['last_changed'] or '-'} {r['short'] or ''}")
    return 0


def main(argv=None):
    import argparse
    import sys
    sys.path.insert(0, str(Path(__file__).resolve().parent))
    ap = argparse.ArgumentParser(description="When did a screen last change, and what did it look like before? "
                                 "Reads site/ in a checkout (no build needed). Image paths are relative to --site.")
    ap.add_argument("screen", nargs="?", help="screen id (e.g. title, settings--bottom); omit with --list")
    ap.add_argument("--site", default=str(Path(__file__).resolve().parents[2] / "site"))
    ap.add_argument("--cell", action="append", help="limit to a cell like default/landscape (repeatable)")
    ap.add_argument("--list", action="store_true", help="list screens, most recently changed first")
    ap.add_argument("--candidate", help="candidate capture dir (meta.json + compare/index.html) to place against the history")
    ap.add_argument("--sheet", help="also write a contact sheet PNG (needs Pillow)")
    ap.add_argument("--json", action="store_true", help=f"print JSON ({SCHEMA})")
    ap.add_argument("--ledger", nargs="?", const="", metavar="SCREEN",
                    help="print the screen ledger's history for SCREEN (state/screen-ledger.json; survives pruning), "
                         "or every screen's last change without SCREEN")
    ap.add_argument("--ledger-update", metavar="SNAPSHOT", help="fold site/snapshots/SNAPSHOT into the ledger (publish.py)")
    ap.add_argument("--ledger-seed-git", action="store_true",
                    help="rebuild the ledger from git history (state/last-capture.json commits), then fold in site/")
    ap.add_argument("--ledger-file", help="ledger path (default: state/screen-ledger.json next to --site)")
    a = ap.parse_args(argv)
    if a.ledger_seed_git or a.ledger_update or a.ledger is not None:
        return _ledger_cli(a)
    from importlib import util
    spec = util.spec_from_file_location("build_archive_index", Path(__file__).resolve().parent / "build-archive-index.py")
    idx = util.module_from_spec(spec)
    spec.loader.exec_module(idx)
    site = Path(a.site)
    snaps = idx.load_snapshots(site / "snapshots")
    cache = {}
    screens, snapshots = build_history([(m, snapshot_images(site, m, load_compare(m), cache)) for m in reversed(snaps)])
    if a.list or not a.screen:
        rows = sorted((screen_summary(s, snapshots) for s in screens.values()), key=lambda x: (-x["lastChangeIdx"], x["id"]))
        if a.json:
            print(json.dumps({"schema": SCHEMA, "snapshots": list(snapshots), "screens": rows}, indent=1))
        else:
            for r in rows:
                print(f"{r['id']:40} {r['versions']:3} versions {r['changes']:3} changes  last change: {r['lastChange'] or '-'}")
        return 0
    if a.screen not in screens:
        near = [k for k in screens if a.screen.lower() in k.lower()][:10]
        print(f"unknown screen {a.screen!r}; similar: {', '.join(near) or 'none'} (try --list)", file=sys.stderr)
        return 2
    s = screens[a.screen]
    if a.cell:
        s = dict(s, cells={c: v for c, v in s["cells"].items() if c in a.cell})
    report = screen_report(s, snapshots)
    if a.candidate:
        cid, cims = load_candidate(site, a.candidate, cache)
        report["candidate"] = place_candidate(report, cims, cid)
    if a.sheet:
        report["sheet"] = contact_sheet(site, report, a.sheet, candidate=report.get("candidate"))
    print(json.dumps(report, indent=1) if a.json else _text(report, report.get("candidate")) + (f"\nsheet: {a.sheet}" if a.sheet else ""))
    return 0


if __name__ == "__main__":
    try:
        raise SystemExit(main())
    except BrokenPipeError:  # e.g. piped into head
        raise SystemExit(0)
