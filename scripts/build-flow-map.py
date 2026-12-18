#!/usr/bin/env python3
"""Build updated ui-flow-map.{json,mmd,svg,html} from a live exhaustive capture directory."""
import argparse, html, json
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

def render_svg(data):
    nodes, edges = data["nodes"], data["edges"]
    by_cat = {c: [] for c in CATS}
    for n in nodes:
        by_cat.setdefault(n.get("category", "Data, Learn & Extras"), []).append(n)
    NW, NH, GX, GY, PAD_X, PAD_Y = 240, 38, 44, 10, 30, 80
    pos, max_y = {}, 0
    for ci, cat in enumerate(CATS):
        x, y = PAD_X + ci * (NW + GX), PAD_Y
        for n in by_cat.get(cat, []):
            pos[n["id"]] = (x, y)
            y += NH + GY
        max_y = max(max_y, y)
    W = PAD_X * 2 + len(CATS) * NW + (len(CATS) - 1) * GX
    H = max_y + 60
    out = [
        f'<svg xmlns="http://www.w3.org/2000/svg" width="{W}" height="{H}" viewBox="0 0 {W} {H}" style="background:#0f1116;font-family:-apple-system,Segoe UI,Roboto,sans-serif">',
        f'<text x="{PAD_X}" y="34" fill="#f3f4f6" font-size="22" font-weight="700">Apex 26 UI Flow Map — {html.escape(str(data.get("build", "")))} ({len(nodes)} nodes, {len(edges)} edges)</text>',
        f'<text x="{PAD_X}" y="56" fill="#9ca3af" font-size="13">{html.escape(str(data.get("backend", "")))} · Exhaustive live capture across Portrait, Landscape &amp; Desktop</text>',
    ]
    for ci, cat in enumerate(CATS):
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
        col = "#93c5fd" if e.get("kind") == "tab" else ("#f87171" if e.get("kind") == "back" else "#9ca3af")
        out.append(f'<path d="{d}" stroke="{col}"/>')
    out.append("</g><g>")
    for n in nodes:
        p = pos.get(n["id"])
        if not p: continue
        x, y = p
        col = CAT_COLOR.get(n.get("category"), "#e3e3e3")
        stroke = "#e10600" if n.get("bryceShaped") else "#2a2f3a"
        sw = "2" if n.get("bryceShaped") else "1"
        lbl = n.get("label", n["id"])
        if len(lbl) > 31: lbl = lbl[:30] + "…"
        vc = len(n.get("verifiedLive", []))
        vn = len(n.get("variants", []))
        sub = f'{n["id"]} · {vc}vp' + (f' +{vn}' if vn else "")
        if len(sub) > 38: sub = sub[:37] + "…"
        out.append(f'<rect x="{x}" y="{y}" width="{NW}" height="{NH}" rx="7" fill="{col}" stroke="{stroke}" stroke-width="{sw}"/>')
        out.append(f'<text x="{x + 9}" y="{y + 16}" fill="#111827" font-size="11.5" font-weight="700">{html.escape(lbl)}</text>')
        out.append(f'<text x="{x + 9}" y="{y + 30}" fill="#374151" font-size="9.5">{html.escape(sub)}</text>')
    out.append("</g></svg>")
    return "\n".join(out)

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

def render_html(data, svg_text):
    j = json.dumps(data, ensure_ascii=False).replace("</", "<\\/")
    b = html.escape(str(data.get("build", "")))
    return """<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Apex 26 UI Flow Map — """ + b + """</title>
<style>
body{font-family:-apple-system,Segoe UI,Roboto,sans-serif;margin:0;background:#0f1116;color:#eee}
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
#svgWrap{overflow:auto;background:#0b0d12;border:1px solid #2b303d;border-radius:10px;padding:8px}
</style></head><body>
<header><h1>Apex 26 UI Flow Map &middot; <code>""" + b + """</code></h1>
<div class="meta" id="metaLine"></div>
<div class="ctl"><input id="q" type="search" placeholder="Search screens, IDs, categories…"><div id="cats" style="display:flex;flex-wrap:wrap;gap:6px"></div></div>
<div class="tabs"><button id="tCards" class="on" type="button">Screen Directory</button><button id="tSvg" type="button">Full Flow Diagram (SVG)</button></div>
</header><main><div id="cardsView" class="grid"></div><div id="svgView" style="display:none"><div id="svgWrap">""" + svg_text + """</div></div></main>
<script>
const D = """ + j + """;
document.getElementById("metaLine").textContent = D.stats.nodes + " nodes · " + D.stats.edges + " edges · " + D.stats.verifiedLiveNodes + " verified live · " + (D.backend || "three WebGL2");
const outBy = {}, inBy = {};
for (const e of D.edges) { (outBy[e.from] = outBy[e.from] || []).push(e); (inBy[e.to] = inBy[e.to] || []).push(e); }
let activeCat = "All";
const cats = ["All", ...new Set(D.nodes.map(n => n.category))];
const catsEl = document.getElementById("cats");
for (const c of cats) { const b = document.createElement("button"); b.className = "chip" + (c === "All" ? " on" : ""); b.textContent = c; b.onclick = () => { activeCat = c; for (const x of catsEl.children) x.classList.toggle("on", x.textContent === c); render(); }; catsEl.appendChild(b); }
const qEl = document.getElementById("q"); qEl.oninput = render;
function esc(s){return String(s).replace(/[&<>"]/g,m=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;"}[m]));}
function render() {
  const q = qEl.value.trim().toLowerCase();
  const list = D.nodes.filter(n => (activeCat === "All" || n.category === activeCat) && (!q || (n.id + " " + n.label + " " + n.category + " " + (n.selectorOrRoute || "")).toLowerCase().includes(q)));
  document.getElementById("cardsView").innerHTML = list.map(n => {
    const outs = (outBy[n.id] || []).map(e => "→ " + e.to).slice(0, 6).join(", ");
    const ins = (inBy[n.id] || []).map(e => "← " + e.from).slice(0, 4).join(", ");
    const vps = (n.verifiedLive || []).length, vars = (n.variants || []).length;
    return "<div class=\"card" + (n.bryceShaped ? " bryce" : "") + "\"><h3>" + esc(n.label) + "</h3><div class=\"cid\">" + esc(n.id) + " &middot; " + esc(n.category) + "</div><div class=\"tags\"><span class=\"tag" + (vps ? " ok" : "") + "\">" + (vps ? vps + " viewports verified" : "source-only") + "</span>" + (vars ? "<span class=\"tag\">+" + vars + " expanded/scrolled</span>" : "") + (n.bryceShaped ? "<span class=\"tag\">Bryce-shaped</span>" : "") + "</div>" + ((ins || outs) ? "<div class=\"edges\">" + (ins ? esc(ins) + "<br>" : "") + esc(outs) + "</div>" : "") + "</div>";
  }).join("");
}
document.getElementById("tCards").onclick = () => { document.getElementById("cardsView").style.display = "grid"; document.getElementById("svgView").style.display = "none"; document.getElementById("tCards").classList.add("on"); document.getElementById("tSvg").classList.remove("on"); };
document.getElementById("tSvg").onclick = () => { document.getElementById("cardsView").style.display = "none"; document.getElementById("svgView").style.display = "block"; document.getElementById("tSvg").classList.add("on"); document.getElementById("tCards").classList.remove("on"); };
render();
</script></body></html>"""

def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--base", required=True)
    ap.add_argument("--gallery", required=True)
    ap.add_argument("--out", required=True)
    args = ap.parse_args()
    base = json.loads(Path(args.base).read_text())
    gallery = Path(args.gallery)
    sp = gallery / "capture-summary.json"
    summary = json.loads(sp.read_text()) if sp.exists() else {}
    captured_vps, variants = defaultdict(set), defaultdict(set)
    for prof in ("default", "bryce"):
        for vp in VPS:
            d = gallery / "images" / prof / vp
            if not d.is_dir(): continue
            for f in d.iterdir():
                if f.suffix.lower() not in (".webp", ".png"): continue
                base_id, var = split_variant(f.stem)
                if var: variants[base_id].add(var)
                else: captured_vps[base_id].add(vp)
    nodes_by_id = {n["id"]: dict(n) for n in base.get("nodes", [])}
    node_order = [n["id"] for n in base.get("nodes", [])]
    edges = [dict(e) for e in base.get("edges", [])]
    edge_keys = {(e["from"], e["to"]) for e in edges}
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
    out_data = {
        "build": summary.get("shortSha") or base.get("build"),
        "sha": summary.get("sha"),
        "backend": summary.get("backendDetail") or summary.get("backend") or "three WebGL2",
        "settingsSource": base.get("settingsSource"),
        "stats": {"nodes": len(nodes), "edges": len(edges), "nodesByCategory": dict(by_cat), "verifiedLiveNodes": verified_any, "verifiedAllThreeViewports": verified_all3, "notVerifiedLive": len(nodes) - verified_any, "totalVariantStates": sum(len(n.get("variants", [])) for n in nodes)},
        "nodes": nodes, "edges": edges,
    }
    out_dir = Path(args.out)
    out_dir.mkdir(parents=True, exist_ok=True)
    (out_dir / "ui-flow-map.json").write_text(json.dumps(out_data, indent=1))
    (out_dir / "ui-flow-map.mmd").write_text(render_mmd(out_data))
    svg_text = render_svg(out_data)
    (out_dir / "ui-flow-map.svg").write_text(svg_text)
    (out_dir / "ui-flow-map.html").write_text(render_html(out_data, svg_text))
    print(f"Wrote flow map: {len(nodes)} nodes, {len(edges)} edges ({verified_any} verified live) -> {out_dir}")

if __name__ == "__main__":
    main()
