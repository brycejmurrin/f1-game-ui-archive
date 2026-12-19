#!/usr/bin/env python3
"""Build ui-flow-map.{json,mmd,svg,html,png} from a flow-map JSON plus an optional capture directory.

  # automated snapshot (publish.py): the capture's ui-flow-map.json + its images/<profile>/<form>/
  python3 scripts/build-flow-map.py --base CAPTURE/ui-flow-map.json --gallery CAPTURE --out SNAP/flow-map --png
  # re-render an existing snapshot's JSON in place (backfill); --forms marks every node as shot in those forms
  python3 scripts/build-flow-map.py --base SNAP/flow-map/ui-flow-map.json --out SNAP/flow-map --forms landscape,desktop --png

Pure Python: the PNG is drawn with Pillow (no browser); without Pillow --png is skipped with a warning.
"""
import argparse, html, json, sys
from collections import defaultdict
from pathlib import Path

VPS = ("portrait", "landscape", "desktop")
VP_LABEL = {"portrait": "portrait 393x852", "landscape": "landscape 852x393", "desktop": "desktop 1280x800"}
CATS = ["Main Menus", "Career", "Mode Flows", "Settings", "Garage & Studio", "Data, Learn & Extras", "In-Race / Post-Race"]
CAT_COLOR = {"Main Menus": "#f2f2f2", "Career": "#d9c8ff", "Mode Flows": "#c6e2ff", "Settings": "#fff0b8", "Garage & Studio": "#c9f2d4", "Data, Learn & Extras": "#ffd9c2", "In-Race / Post-Race": "#e3e3e3"}

def split_variant(stem):
    for suf in ("--expanded--mid", "--expanded--bottom", "--expanded", "--mid", "--bottom"):
        if stem.endswith(suf):
            return stem[:-len(suf)], suf.lstrip("-")
    return stem, None

def classify_new_node(sid):
    if sid.startswith("career-hub-"):
        sub = sid[len("career-hub-"):].replace("-", " ").title()
        return f"Career Hub · {sub}", "Career", "career-hub", "tab", sub
    if sid == "career-guide-myteam":
        return "My Team Guide", "Career", "career-my-team", "nav", "#cr-guide-myteam"
    if sid.startswith("season-setup-"):
        sub = sid[len("season-setup-"):].replace("-", " ").title()
        return f"Season Setup · {sub}", "Mode Flows", "season-setup", "tab", sub
    if sid == "select-filters":
        return "Circuit Select · Filters", "Mode Flows", "select-gp", "tab", "Filter chip"
    if sid == "settings-search":
        return "Settings · Search Results", "Settings", "settings", "nav", "Find a setting"
    if sid.startswith("settings-appearance-"):
        sub = sid[len("settings-appearance-"):].replace("-", " ").title()
        return f"Appearance · {sub}", "Settings", "settings-appearance", "tab", sub
    if sid.startswith("settings-files-"):
        sub = sid[len("settings-files-"):].replace("-", " ").title()
        return f"Saves & Data · {sub}", "Settings", "settings-files", "tab", sub
    if sid == "screen-arranger":
        return "Screen Arranger", "Settings", "settings-appearance", "nav", "Arrange screen"
    if sid == "dock-edit-bar":
        return "Touch Control Arranger", "Settings", "settings-controls", "nav", "#dock-edit-bar"
    if sid == "claude-link":
        return "Claude Link Dialog", "Settings", "settings", "nav", "#pm-claude-link"
    if sid == "spotify":
        return "Spotify Player", "Settings", "settings-audio", "nav", "#as-sp-open"
    if sid == "livery-design-editor":
        return "Livery Design Editor", "Garage & Studio", "garage-livery", "nav", "Create livery"
    if sid.startswith("livery-design-"):
        sub = sid[len("livery-design-"):].replace("-", " ").title()
        return f"Livery Editor · {sub}", "Garage & Studio", "livery-design-editor", "tab", sub
    if sid == "my-team-customize":
        return "My Team Identity (#customize)", "Garage & Studio", "garage-team", "nav", "#cs-customize"
    if sid == "garage-cam-panel":
        return "Garage Camera Panel", "Garage & Studio", "garage-team", "nav", "#cs-cam"
    if sid.startswith("garage-arrival-"):
        sub = sid[len("garage-arrival-"):].replace("-", " ").title()
        return f"Garage Enter/Leave · {sub}", "Garage & Studio", "garage-arrival", "tab", sub
    if sid == "photo-frame-editor":
        return "Photo Frame Editor", "Garage & Studio", "photo-studio", "nav", "#photo-frame-editor"
    if sid == "datahub-dev-menu":
        return "Data Hub · Developer Menu", "Data, Learn & Extras", "datahub", "nav", "⋯ menu"
    if sid == "thumb-trainer":
        return "Vegas Thumb Trainer", "Data, Learn & Extras", "learn", "nav", "#learn-open-thumbs"
    if sid == "drill-brief":
        return "Learn In-Car Drill Brief", "Data, Learn & Extras", "learn", "nav", "#drill-brief"
    if sid.startswith("learn-") and sid != "learn-lab":
        sub = sid[len("learn-"):].replace("-", " ").title()
        return f"Learn Page · {sub}", "Data, Learn & Extras", "learn", "nav", f"learn/{sid[6:]}/"
    if sid.startswith("track-designer-"):
        sub = sid[len("track-designer-"):].replace("-", " ").title()
        return f"Track Designer · {sub}", "Data, Learn & Extras", "track-designer", "tab", sub
    if sid.startswith("phone-controller-"):
        sub = sid[len("phone-controller-"):].replace("-", " ").title()
        return f"Phone Controller · {sub}", "Data, Learn & Extras", "phone-controller", "nav", sub
    if sid == "overlay-page":
        return "Broadcast Overlay (overlay.html)", "Data, Learn & Extras", "title", "nav", "overlay.html"
    if sid == "cockpit-view-page":
        return "Cockpit Preview (cockpit-view.html)", "Data, Learn & Extras", "title", "nav", "cockpit-view.html"
    if sid == "rotate-controls":
        return "Rotate Gate · Controls", "In-Race / Post-Race", "rotate-gate", "nav", "#rotate-controls"
    if sid == "standings":
        return "Championship Standings", "In-Race / Post-Race", "pause", "nav", "#pm-standings"
    if sid == "freecam":
        return "Free Camera", "In-Race / Post-Race", "flyby-editor", "nav", "#fb-freecam"
    if sid.startswith("lighting-"):
        sub = sid[len("lighting-"):].replace("-", " ").title()
        return f"Lighting · {sub}", "In-Race / Post-Race", "lighting-tuner", "tab", sub
    if sid.startswith("camtune-"):
        sub = sid[len("camtune-"):].replace("-", " ").title()
        return f"Camera Tuner · {sub}", "In-Race / Post-Race", "camera-tuner", "tab", sub
    return sid.replace("-", " ").title(), "Data, Learn & Extras", "title", "nav", sid

NW, NH, GX, GY, PAD_X, PAD_Y = 240, 38, 44, 10, 30, 100


def layout(data):
    """Column per category (known order first, then any other category the data has, none dropped)."""
    by_cat = {c: [] for c in CATS}
    for n in data["nodes"]:
        by_cat.setdefault(n.get("category") or "Data, Learn & Extras", []).append(n)
    cats = [c for c in by_cat if by_cat[c] or c in CATS]
    pos, max_y = {}, 0
    for ci, cat in enumerate(cats):
        x, y = PAD_X + ci * (NW + GX), PAD_Y
        for n in by_cat[cat]:
            pos[n["id"]] = (x, y)
            y += NH + GY
        max_y = max(max_y, y)
    W = PAD_X * 2 + len(cats) * NW + (len(cats) - 1) * GX
    return cats, by_cat, pos, W, max_y + 60


def forms_line(data):
    vps = {v.split(" ")[0] for n in data["nodes"] for v in n.get("verifiedLive", [])}
    got = [v.title() for v in VPS if v in vps]
    return " & ".join(got) if got else "no captured viewports"


def edge_color(e):
    return "#93c5fd" if e.get("kind") == "tab" else ("#f87171" if e.get("kind") == "back" else "#9ca3af")


def node_text(n):
    lbl = n.get("label", n["id"])
    if len(lbl) > 31: lbl = lbl[:30] + "…"
    vc = len(n.get("verifiedLive", []))
    vn = len(n.get("variants", []))
    sub = f'{n["id"]} · {vc}vp' + (f' +{vn}' if vn else "")
    if len(sub) > 38: sub = sub[:37] + "…"
    return lbl, sub


def title_lines(data):
    return (f'Apex 26 UI Flow Map — {data.get("build") or ""} ({len(data["nodes"])} nodes, {len(data["edges"])} edges)',
            f'{data.get("backend") or ""} · Captured in {forms_line(data)}')


def render_svg(data):
    nodes, edges = data["nodes"], data["edges"]
    cats, by_cat, pos, W, H = layout(data)
    t1, t2 = title_lines(data)
    out = [
        f'<svg xmlns="http://www.w3.org/2000/svg" width="{W}" height="{H}" viewBox="0 0 {W} {H}" style="background:#0f1116;font-family:-apple-system,Segoe UI,Roboto,sans-serif">',
        f'<text x="{PAD_X}" y="34" fill="#f3f4f6" font-size="22" font-weight="700">{html.escape(t1)}</text>',
        f'<text x="{PAD_X}" y="56" fill="#9ca3af" font-size="13">{html.escape(t2)}</text>',
    ]
    for ci, cat in enumerate(cats):
        x = PAD_X + ci * (NW + GX)
        cnt = len(by_cat.get(cat, []))
        out.append(f'<rect x="{x}" y="{PAD_Y - 28}" width="{NW}" height="22" rx="6" fill="{CAT_COLOR.get(cat, "#ddd")}" opacity="0.22"/>')
        out.append(f'<text x="{x + 10}" y="{PAD_Y - 13}" fill="#f3f4f6" font-size="12" font-weight="700">{html.escape(cat)} ({cnt})</text>')
    out.append('<g fill="none" stroke-opacity="0.32" stroke-width="1.2">')
    for e in edges:
        a, b = pos.get(e["from"]), pos.get(e["to"])
        if not a or not b: continue
        x1, y1 = a[0] + NW, a[1] + NH / 2
        x2, y2 = b[0], b[1] + NH / 2
        if a[0] == b[0]:
            d = f"M{a[0]+6:.0f},{y1:.0f} Q{a[0]-14:.0f},{(y1+y2)/2:.0f} {b[0]+6:.0f},{y2:.0f}"
        else:
            mx = (x1 + x2) / 2
            d = f"M{x1:.0f},{y1:.0f} C{mx:.0f},{y1:.0f} {mx:.0f},{y2:.0f} {x2:.0f},{y2:.0f}"
        out.append(f'<path d="{d}" stroke="{edge_color(e)}"/>')
    out.append("</g><g>")
    for n in nodes:
        p = pos.get(n["id"])
        if not p: continue
        x, y = p
        col = CAT_COLOR.get(n.get("category"), "#e3e3e3")
        stroke = "#e10600" if n.get("bryceShaped") else "#2a2f3a"
        sw = "2" if n.get("bryceShaped") else "1"
        lbl, sub = node_text(n)
        out.append(f'<rect x="{x}" y="{y}" width="{NW}" height="{NH}" rx="7" fill="{col}" stroke="{stroke}" stroke-width="{sw}"/>')
        out.append(f'<text x="{x + 9}" y="{y + 16}" fill="#111827" font-size="11.5" font-weight="700">{html.escape(lbl)}</text>')
        out.append(f'<text x="{x + 9}" y="{y + 30}" fill="#374151" font-size="9.5">{html.escape(sub)}</text>')
    out.append("</g></svg>")
    return "\n".join(out)

def render_png(data, path, scale=1):
    """The SVG's layout drawn with Pillow (no browser). Returns False when Pillow is missing."""
    try:
        from PIL import Image, ImageDraw, ImageFont
    except ImportError:
        return False

    def font(size, bold=False):
        for name in (("DejaVuSans-Bold.ttf" if bold else "DejaVuSans.ttf"), ("Arial Bold.ttf" if bold else "Arial.ttf")):
            try:
                return ImageFont.truetype(name, round(size * scale))
            except OSError:
                pass
        try:
            return ImageFont.load_default(size=round(size * scale))
        except TypeError:  # Pillow < 10.1
            return ImageFont.load_default()

    def hexa(c, a=255):
        c = c.lstrip("#")
        return tuple(int(c[i:i + 2], 16) for i in (0, 2, 4)) + (a,)

    nodes, edges = data["nodes"], data["edges"]
    cats, by_cat, pos, W, H = layout(data)
    S = lambda v: round(v * scale)
    img = Image.new("RGBA", (S(W), S(H)), hexa("#0f1116"))
    lines = Image.new("RGBA", img.size, (0, 0, 0, 0))
    ld = ImageDraw.Draw(lines)
    d = ImageDraw.Draw(img)
    t1, t2 = title_lines(data)
    d.text((S(PAD_X), S(14)), t1, fill=hexa("#f3f4f6"), font=font(22, True))
    d.text((S(PAD_X), S(44)), t2, fill=hexa("#9ca3af"), font=font(13))
    f12, f115, f95 = font(12, True), font(11.5, True), font(9.5)
    for ci, cat in enumerate(cats):
        x = PAD_X + ci * (NW + GX)
        hdr = Image.new("RGBA", img.size, (0, 0, 0, 0))
        ImageDraw.Draw(hdr).rounded_rectangle([S(x), S(PAD_Y - 28), S(x + NW), S(PAD_Y - 6)], S(6), fill=hexa(CAT_COLOR.get(cat, "#dddddd"), 56))
        img.alpha_composite(hdr)
        d.text((S(x + 10), S(PAD_Y - 25)), f"{cat} ({len(by_cat.get(cat, []))})", fill=hexa("#f3f4f6"), font=f12)

    def bez(p0, p1, p2, p3=None, k=24):
        pts = []
        for i in range(k + 1):
            t = i / k
            if p3 is None:  # quadratic
                pts.append(tuple((1 - t) ** 2 * a + 2 * (1 - t) * t * b + t * t * c for a, b, c in zip(p0, p1, p2)))
            else:
                pts.append(tuple((1 - t) ** 3 * a + 3 * (1 - t) ** 2 * t * b + 3 * (1 - t) * t * t * c + t ** 3 * dd
                                 for a, b, c, dd in zip(p0, p1, p2, p3)))
        return [(S(x), S(y)) for x, y in pts]

    for e in edges:
        a, b = pos.get(e["from"]), pos.get(e["to"])
        if not a or not b: continue
        y1, y2 = a[1] + NH / 2, b[1] + NH / 2
        if a[0] == b[0]:
            pts = bez((a[0] + 6, y1), (a[0] - 14, (y1 + y2) / 2), (b[0] + 6, y2))
        else:
            x1, x2 = a[0] + NW, b[0]
            mx = (x1 + x2) / 2
            pts = bez((x1, y1), (mx, y1), (mx, y2), (x2, y2))
        ld.line(pts, fill=hexa(edge_color(e), 82), width=max(1, S(1.2)))
    img.alpha_composite(lines)
    d = ImageDraw.Draw(img)
    for n in nodes:
        p = pos.get(n["id"])
        if not p: continue
        x, y = p
        bry = n.get("bryceShaped")
        d.rounded_rectangle([S(x), S(y), S(x + NW), S(y + NH)], S(7), fill=hexa(CAT_COLOR.get(n.get("category"), "#e3e3e3")),
                            outline=hexa("#e10600" if bry else "#2a2f3a"), width=S(2) if bry else max(1, S(1)))
        lbl, sub = node_text(n)
        d.text((S(x + 9), S(y + 5)), lbl, fill=hexa("#111827"), font=f115)
        d.text((S(x + 9), S(y + 21)), sub, fill=hexa("#374151"), font=f95)
    img.convert("RGB").save(path, optimize=True)
    return True


def render_mmd(data):
    lines = ["flowchart LR"]
    for n in data["nodes"]:
        nid = n["id"].replace("-", "_")
        lbl = n.get("label", n["id"]).replace('"', "'")
        lines.append(f'  {nid}["{lbl}"]')
    for e in data["edges"]:
        a, b = e["from"].replace("-", "_"), e["to"].replace("-", "_")
        tr = (e.get("trigger") or e.get("kind") or "").replace('"', "'")[:32]
        lines.append(f'  {a} -->|"{tr}"| {b}' if tr else f"  {a} --> {b}")
    return "\n".join(lines) + "\n"

def render_html(data, svg_text, nav=True):
    """nav: links back to the archive and this snapshot's compare page (the page lives at
    site/snapshots/<id>/flow-map/ui-flow-map.html)."""
    j = json.dumps(data, ensure_ascii=False).replace("</", "<\\/")
    links = ('<nav class="crumbs" aria-label="Archive"><a href="../../../">&larr; Archive</a>'
             '<a href="../compare/">Compare</a><a href="../../../latest/">Latest</a></nav>') if nav else ""
    b = html.escape(str(data.get("build", "")))
    return """<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<meta name="color-scheme" content="dark light">
<title>Apex 26 UI Flow Map — """ + b + """</title>
<script>(function(){try{var t=localStorage.getItem("apexArchiveTheme");if(t==="light"||t==="dark")document.documentElement.setAttribute("data-theme",t);}catch(e){}})();</script>
<style>
body{font-family:-apple-system,Segoe UI,Roboto,sans-serif;margin:0;background:#0f1116;color:#eee}
.crumbs{display:flex;flex-wrap:wrap;gap:6px;margin:0 0 8px}
.crumbs a{display:inline-flex;align-items:center;min-height:44px;padding:6px 12px;border-radius:10px;background:#222630;color:#eee;text-decoration:none;border:1px solid #3c4252;font-size:14px}
header{padding:12px 16px;background:#171920;border-bottom:2px solid #e10600;position:sticky;top:0;z-index:2}
h1{font-size:18px;margin:0 0 4px}.meta{font-size:12px;color:#aaa}
.ctl{display:flex;flex-wrap:wrap;gap:6px;margin-top:8px;align-items:center}
input#q{background:#222630;color:#eee;border:1px solid #3c4252;border-radius:8px;padding:6px 10px;font-size:14px;min-width:210px}
button.chip{background:#222630;color:#ddd;border:1px solid #3c4252;border-radius:14px;padding:5px 10px;font-size:12px;cursor:pointer}
button.chip.on{background:#e10600;border-color:#e10600;color:#fff}
.tabs{display:flex;gap:6px;margin-top:8px}.tabs button{background:#222630;color:#ddd;border:1px solid #3c4252;border-radius:8px;padding:6px 12px;cursor:pointer}
.tabs button.on{background:#e10600;border-color:#e10600;color:#fff}
main{padding:14px 16px}.grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(290px,1fr));gap:10px}
.card{background:#181b23;border:1px solid #2b303d;border-radius:10px;padding:12px}.card.bryce{border-left:4px solid #e10600}
.card h3{margin:0 0 4px;font-size:14px}.cid{font-family:ui-monospace,monospace;font-size:11px;color:#9ca3af}
.tags{display:flex;flex-wrap:wrap;gap:4px;margin-top:6px}
.tag{font-size:11px;background:#242936;color:#d1d5db;border-radius:6px;padding:2px 6px}.tag.ok{background:#143625;color:#86efac}
.edges{font-size:11.5px;color:#9ca3af;margin-top:6px;line-height:1.4}
#svgWrap{overflow:auto;background:#0b0d12;border:1px solid #2b303d;border-radius:10px;padding:8px;-webkit-overflow-scrolling:touch}
#svgWrap.fit svg{width:100%;height:auto}
.tabs button,button.chip{min-height:44px}
input#q{min-height:44px}
/* Light theme: the archive-wide choice (apexArchiveTheme), shared with the landing and compare pages. */
:root[data-theme="light"]{color-scheme:light}
:root[data-theme="light"] body{background:#f4f4f6;color:#141417}
:root[data-theme="light"] header{background:#fff}
:root[data-theme="light"] .meta,:root[data-theme="light"] .cid,:root[data-theme="light"] .edges{color:#5b5b66}
:root[data-theme="light"] input#q,:root[data-theme="light"] button.chip:not(.on),:root[data-theme="light"] .tabs button:not(.on),:root[data-theme="light"] .crumbs a{background:#ececf0;color:#141417;border-color:#d6d6dc}
:root[data-theme="light"] .card{background:#fff;border-color:#d6d6dc}
:root[data-theme="light"] .tag{background:#ececf0;color:#33333a}:root[data-theme="light"] .tag.ok{background:#d9f2e3;color:#14532d}
html,body{max-width:100%;overflow-x:hidden}
header,main{padding-left:max(16px,env(safe-area-inset-left));padding-right:max(16px,env(safe-area-inset-right))}
/* Phone landscape (e.g. 852x393): a sticky three-row header would cover most of the screen. */
@media (max-height:500px){
header{position:static;padding-top:8px;padding-bottom:8px}
h1{font-size:16px}
.ctl,.tabs{margin-top:6px}
#cats{flex-wrap:nowrap!important;overflow-x:auto;-webkit-overflow-scrolling:touch;max-width:100%}
#cats .chip{flex:0 0 auto}
.grid{grid-template-columns:repeat(auto-fill,minmax(240px,1fr))}
}
@media (max-width:600px){input#q{min-width:0;flex:1 1 100%}}
</style></head><body>
<header>""" + links + """<h1>Apex 26 UI Flow Map &middot; <code>""" + b + """</code></h1>
<div class="meta" id="metaLine"></div>
<div class="ctl"><input id="q" type="search" placeholder="Search screens, IDs, categories…" aria-label="Search screens"><div id="cats" role="group" aria-label="Category" style="display:flex;flex-wrap:wrap;gap:6px"></div></div>
<div class="tabs" role="group" aria-label="View"><button id="tCards" class="on" type="button" aria-pressed="true">Screen Directory</button><button id="tSvg" type="button" aria-pressed="false">Full Flow Diagram (SVG)</button><button id="tFit" type="button" aria-pressed="false" hidden>Fit to width</button></div>
</header><main><div id="cardsView" class="grid"></div><div id="svgView" style="display:none"><div id="svgWrap">""" + svg_text + """</div></div></main>
<script>
const D = """ + j + r""";
document.getElementById("metaLine").textContent = D.nodes.length + " nodes · " + D.edges.length + " edges · " + D.nodes.filter(n => (n.verifiedLive || []).length).length + " captured · " + (D.backend || "three WebGL2");
const outBy = {}, inBy = {};
for (const e of D.edges) { (outBy[e.from] = outBy[e.from] || []).push(e); (inBy[e.to] = inBy[e.to] || []).push(e); }
let activeCat = "All";
const cats = ["All", ...new Set(D.nodes.map(n => n.category))];
const catsEl = document.getElementById("cats");
for (const c of cats) { const b = document.createElement("button"); b.type = "button"; b.className = "chip" + (c === "All" ? " on" : ""); b.setAttribute("aria-pressed", String(c === "All")); b.textContent = c; b.onclick = () => { activeCat = c; for (const x of catsEl.children) { const on = x.textContent === c; x.classList.toggle("on", on); x.setAttribute("aria-pressed", String(on)); } render(); }; catsEl.appendChild(b); }
const qEl = document.getElementById("q"); qEl.oninput = render;
function esc(s){return String(s).replace(/[&<>"]/g,m=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;"}[m]));}
function render() {
  const q = qEl.value.trim().toLowerCase();
  const list = D.nodes.filter(n => (activeCat === "All" || n.category === activeCat) && (!q || (n.id + " " + n.label + " " + n.category + " " + (n.selectorOrRoute || "")).toLowerCase().includes(q)));
  document.getElementById("cardsView").innerHTML = list.map(n => {
    const outs = (outBy[n.id] || []).map(e => "→ " + e.to).slice(0, 6).join(", ");
    const ins = (inBy[n.id] || []).map(e => "← " + e.from).slice(0, 4).join(", ");
    const vps = (n.verifiedLive || []).length, vars = (n.variants || []).length;
    return "<div class=\"card" + (n.bryceShaped ? " bryce" : "") + "\"><h3>" + esc(n.label) + "</h3><div class=\"cid\">" + esc(n.id) + " &middot; " + esc(n.category) + "</div><div class=\"tags\"><span class=\"tag" + (vps ? " ok" : "") + "\">" + (vps ? vps + (vps === 1 ? " viewport" : " viewports") + " captured" : "source-only") + "</span>" + (vars ? "<span class=\"tag\">+" + vars + " expanded/scrolled</span>" : "") + (n.bryceShaped ? "<span class=\"tag\">Bryce-shaped</span>" : "") + "</div>" + ((ins || outs) ? "<div class=\"edges\">" + (ins ? esc(ins) + "<br>" : "") + esc(outs) + "</div>" : "") + "</div>";
  }).join("");
}
const setOn = (id, on) => { const el = document.getElementById(id); el.classList.toggle("on", on); el.setAttribute("aria-pressed", String(on)); };
document.getElementById("tCards").onclick = () => { document.getElementById("tFit").hidden = true; document.getElementById("cardsView").style.display = "grid"; document.getElementById("svgView").style.display = "none"; setOn("tCards", true); setOn("tSvg", false); };
document.getElementById("tSvg").onclick = () => { document.getElementById("cardsView").style.display = "none"; document.getElementById("svgView").style.display = "block"; setOn("tSvg", true); setOn("tCards", false); document.getElementById("tFit").hidden = false; };
document.getElementById("tFit").onclick = () => { const w = document.getElementById("svgWrap"), on = w.classList.toggle("fit"); setOn("tFit", on); };
render();
</script></body></html>"""

def build(base, gallery=None, forms=None):
    """Flow-map data from a base JSON; verifiedLive from the gallery's images (or --forms), else kept as-is."""
    gallery = Path(gallery) if gallery else None
    summary = {}
    if gallery:
        for name in ("capture-summary.json", "capture.json"):  # exhaustive live capture / capture.mjs
            if (gallery / name).exists():
                summary = json.loads((gallery / name).read_text())
                break
    captured_vps, variants = defaultdict(set), defaultdict(set)
    if gallery:
        for prof in ("default", "bryce"):
            for vp in VPS:
                d = gallery / "images" / prof / vp
                if not d.is_dir(): continue
                for f in d.iterdir():
                    if f.suffix.lower() not in (".webp", ".png"): continue
                    base_id, var = split_variant(f.stem)
                    if var: variants[base_id].add(var)
                    else: captured_vps[base_id].add(vp)
    elif forms:
        for n in base.get("nodes", []):
            captured_vps[n["id"]] = set(forms)
    nodes_by_id = {n["id"]: dict(n) for n in base.get("nodes", [])}
    node_order = [n["id"] for n in base.get("nodes", [])]
    edges = [dict(e) for e in base.get("edges", [])]
    edge_keys = {(e["from"], e["to"]) for e in edges}
    if gallery or forms:
        for nid, n in nodes_by_id.items():
            vps = sorted(captured_vps.get(nid, set()), key=lambda v: VPS.index(v))
            n["verifiedLive"] = [VP_LABEL[v] for v in vps]
            if variants.get(nid): n["variants"] = sorted(variants[nid])
    for sid in sorted(captured_vps.keys()):
        if sid in nodes_by_id: continue
        label, cat, parent, kind, trigger = classify_new_node(sid)
        vps = sorted(captured_vps[sid], key=lambda v: VPS.index(v))
        node = {"id": sid, "label": label, "category": cat, "selectorOrRoute": trigger, "viewports": [VP_LABEL[v] for v in vps], "verifiedLive": [VP_LABEL[v] for v in vps], "bryceShaped": False}
        if variants.get(sid): node["variants"] = sorted(variants[sid])
        nodes_by_id[sid] = node
        node_order.append(sid)
        if parent in nodes_by_id and (parent, sid) not in edge_keys:
            edges.append({"from": parent, "to": sid, "kind": kind, "trigger": trigger})
            edge_keys.add((parent, sid))
    nodes = [nodes_by_id[nid] for nid in node_order]
    by_cat = defaultdict(int)
    verified_any = verified_all3 = 0
    for n in nodes:
        by_cat[n.get("category", "Other")] += 1
        vc = len(n.get("verifiedLive", []))
        if vc > 0: verified_any += 1
        if vc == 3: verified_all3 += 1
    sha = summary.get("sha") or base.get("sha")
    return {
        "build": summary.get("shortSha") or base.get("build") or (sha[:10] if sha else None),
        "sha": sha,
        "backend": summary.get("backendDetail") or summary.get("backend") or base.get("backend") or "three WebGL2",
        "settingsSource": base.get("settingsSource"),
        "stats": {"nodes": len(nodes), "edges": len(edges), "nodesByCategory": dict(by_cat), "verifiedLiveNodes": verified_any, "verifiedAllThreeViewports": verified_all3, "notVerifiedLive": len(nodes) - verified_any, "totalVariantStates": sum(len(n.get("variants", [])) for n in nodes)},
        "nodes": nodes, "edges": edges,
    }


def write_all(data, out_dir, png=False):
    """Write ui-flow-map.{json,mmd,svg,html} (+ .png); returns the file extensions written."""
    out_dir = Path(out_dir)
    out_dir.mkdir(parents=True, exist_ok=True)
    (out_dir / "ui-flow-map.json").write_text(json.dumps(data, indent=1))
    (out_dir / "ui-flow-map.mmd").write_text(render_mmd(data))
    svg_text = render_svg(data)
    (out_dir / "ui-flow-map.svg").write_text(svg_text)
    (out_dir / "ui-flow-map.html").write_text(render_html(data, svg_text))
    wrote = ["json", "mmd", "svg", "html"]
    if png:
        if render_png(data, out_dir / "ui-flow-map.png"):
            wrote.append("png")
        else:
            print("build-flow-map: Pillow not installed, no ui-flow-map.png", file=sys.stderr)
    return wrote


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--base", required=True, help="flow-map JSON to start from (nodes + edges)")
    ap.add_argument("--gallery", help="capture dir with images/<profile>/<form>/<screen>.(png|webp)")
    ap.add_argument("--forms", help="no gallery: comma list of forms every node was shot in (e.g. landscape,desktop)")
    ap.add_argument("--out", required=True)
    ap.add_argument("--png", action="store_true", help="also draw ui-flow-map.png (Pillow)")
    args = ap.parse_args()
    forms = [f for f in (args.forms or "").split(",") if f]
    bad = [f for f in forms if f not in VPS]
    if bad:
        ap.error(f"unknown form(s) {bad}; expected {VPS}")
    data = build(json.loads(Path(args.base).read_text()), args.gallery, forms)
    wrote = write_all(data, args.out, args.png)
    st = data["stats"]
    print(f"Wrote flow map ({','.join(wrote)}): {st['nodes']} nodes, {st['edges']} edges ({st['verifiedLiveNodes']} captured) -> {args.out}")


if __name__ == "__main__":
    main()
