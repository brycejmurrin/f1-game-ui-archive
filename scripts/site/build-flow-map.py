#!/usr/bin/env python3
"""Build ui-flow-map.{json,mmd,svg,html,png} from a flow-map JSON plus an optional capture directory.

  # automated snapshot (publish.py): the capture's ui-flow-map.json + its images/<profile>/<form>/
  python3 scripts/site/build-flow-map.py --base CAPTURE/ui-flow-map.json --gallery CAPTURE --out SNAP/flow-map --png
  # re-render an existing snapshot's JSON in place (backfill); --forms marks every node as shot in those forms
  python3 scripts/site/build-flow-map.py --base SNAP/flow-map/ui-flow-map.json --out SNAP/flow-map --forms landscape,desktop --png

Pure Python: the PNG is drawn with Pillow (no browser); without Pillow --png is skipped with a warning.
"""
import argparse, html, json, re, sys
from collections import Counter, defaultdict
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(Path(__file__).resolve().parent))
import screen_meta  # noqa: E402

VPS = tuple(screen_meta.FORMS)
VP_LABEL = {v: f"{screen_meta.FORM_LABEL[v].lower()} {screen_meta.FORM_SIZE[v][0]}x{screen_meta.FORM_SIZE[v][1]}" for v in VPS}
AREAS = json.loads((ROOT / "config" / "flow-areas.json").read_text())
CATS = AREAS["order"] + AREAS.get("legacy_order", [])
CAT_COLOR = {"Main Menus": "#f2f2f2", "Play": "#c6e2ff", "Career": "#d9c8ff", "Garage": "#c9f2d4", "Create": "#bfeee8",
             "Watch & Explore": "#ffd9c2", "Settings & Utilities": "#fff0b8", "In-Race / Post-Race": "#e3e3e3",
             # names older snapshots were published with
             "Mode Flows": "#c6e2ff", "Settings": "#fff0b8", "Garage & Studio": "#c9f2d4", "Data, Learn & Extras": "#ffd9c2"}
# title door groups (f1-game js/ui/title-menu.js DESTINATION_GROUPS) -> flow-map area, for ghost doors
GHOST_AREA = {"Play": "Play", "Garage": "Garage", "Watch & Explore": "Watch & Explore", "Create": "Create", "Utilities": "Settings & Utilities"}
TREE_KINDS = ("nav", "tab", "variant")


def area_for(sid):
    """config/flow-areas.json rules, first match wins (same as scripts/capture/capture.mjs areaFor)."""
    for rx, area in AREAS["rules"]:
        if re.search(rx, sid):
            return area
    return AREAS["default"]


def split_variant(stem):
    for suf in ("--expanded--mid", "--expanded--bottom", "--expanded", "--mid", "--bottom"):
        if stem.endswith(suf):
            return stem[:-len(suf)], suf.lstrip("-")
    return stem, None


def is_hook(step):
    """Same test as flow-edges.mjs isHook: a test entry point, not a tap."""
    if not isinstance(step, str):
        return False
    return bool(re.match(r"^(apex\.|show:|enterMonza|prepareCareerOffers|clickCareerOffersGo|monzaLive|settle|seedStoreInPage)", step)
                or re.match(r"^[A-Z]\w*\.\w+", step))


def step_label(step, text=None):
    """Breadcrumb text of one step: its resolved button text, else a readable selector."""
    if text:
        return text
    if step.startswith("text:"):
        return re.sub(r"\(([^|)]*)\|[^)]*\)", r"\1", step[5:])
    return step


def edge_crumb(e):
    """One edge's part of a breadcrumb: its UI steps' texts; a hook edge reads as a test-only jump."""
    if e.get("entry") == "synthetic":
        return f'({e.get("triggerText") or e.get("trigger") or "automatic"})'
    path = e.get("path") or ([e["trigger"]] if e.get("trigger") else [])
    if e.get("kind") == "variant" and not path:
        return "(variant)"
    texts = e.get("pathText") or [None] * len(path)
    if len(path) == 1 and e.get("triggerText"):
        texts = [e["triggerText"]]
    ui = [step_label(t, x) for t, x in zip(path, texts) if not is_hook(t)]
    if e.get("entry") == "hook":
        hooks = [t for t in path if is_hook(t)]
        ui = [f"⟨test hook: {hooks[-1] if hooks else e.get('trigger')}⟩"] + ui
    return " › ".join(ui) if ui else (e.get("trigger") or e.get("kind") or "")


def reach_of(nodes, edges, root="title"):
    """Per node: how to get there from the root along the tree edges (one parent per node).
    {depth, taps, hookOnly, steps:[{from,to,trigger,text,entry,kind}], breadcrumb}; None when the
    node hangs off nothing (no route) or sits on a cycle."""
    parent = {}
    for e in edges:
        if e.get("kind", "nav") in TREE_KINDS and e["to"] not in parent:
            parent[e["to"]] = e
    out = {}
    for n in nodes:
        nid, chain, seen = n["id"], [], set()
        while nid != root and nid in parent and nid not in seen:
            seen.add(nid)
            chain.append(parent[nid])
            nid = parent[nid]["from"]
        if nid != root and n["id"] != root:
            out[n["id"]] = None
            continue
        chain.reverse()
        taps = sum(sum(1 for t in (e.get("path") or [e.get("trigger")]) if t and not is_hook(t)) for e in chain if e.get("entry", "ui") == "ui")
        out[n["id"]] = {
            "depth": len(chain), "taps": taps,
            "hookOnly": any(e.get("entry") == "hook" for e in chain if e.get("kind") != "variant"),
            "steps": [{"from": e["from"], "to": e["to"], "kind": e.get("kind", "nav"), "trigger": e.get("trigger"),
                       "text": e.get("triggerText"), "entry": e.get("entry", "ui")} for e in chain],
            "breadcrumb": " › ".join(edge_crumb(e) for e in chain),
        }
    return out


def exits_of(nodes, edges, root="title"):
    """Way back per node (issue #129 W8): {deadEnd, backTo, escape}. A dead end is a screen with no
    route back to the root over any edge (taps forward, shortcuts, back/close edges). Screens that
    are states of one layer move together: variant and tab edges count both ways, and screens sharing
    a layer (`exit.layer`, scripts/capture/flow-back.mjs) share its controls. escape: the layer's
    Escape/Back-gesture/pad-B behaviour ("door", "swallowed": data-esc="none", "none": not handled)."""
    ids = {n["id"] for n in nodes}
    rev = defaultdict(set)  # to -> {from}: walk backwards from the root
    def link(a, b):
        if a in ids and b in ids: rev[b].add(a)
    for e in edges:
        link(e["from"], e["to"])
        if e.get("kind") in ("variant", "tab"): link(e["to"], e["from"])
    by_layer = defaultdict(list)
    for n in nodes:
        lay = (n.get("exit") or {}).get("layer")
        if lay: by_layer[lay].append(n["id"])
        if (n.get("exit") or {}).get("via"): link(n["id"], n["exit"]["via"]); link(n["exit"]["via"], n["id"])
    for mates in by_layer.values():
        for a in mates:
            for b in mates:
                if a != b: link(a, b)
    ok, todo = {root}, [root]
    while todo:
        for a in rev[todo.pop()]:
            if a not in ok: ok.add(a); todo.append(a)
    back = defaultdict(list)
    for e in edges:
        if e.get("kind") == "back": back[e["from"]].append(e["to"])
    out = {}
    for n in nodes:
        x = n.get("exit") or {}
        out[n["id"]] = {"deadEnd": n["id"] != root and n["id"] not in ok, "backTo": sorted(set(back.get(n["id"], []))) or None,
                        "escape": x.get("escape")}
    return out


def compare_thumbs(compare_html):
    """screen -> {thumb, pair} from a snapshot's compare/index.html data (the 360px compare thumbs;
    landscape first). Paths are rewritten relative to the sibling flow-map/ directory."""
    try:
        text = Path(compare_html).read_text(encoding="utf-8")
    except OSError:
        return {}
    m = re.search(r'<script id="apex-data" type="application/json">(.*?)</script>', text, re.S)
    if not m:
        return {}
    data = json.loads(m.group(1))
    rank = {"landscape": 0, "portrait": 1, "desktop": 2, "ipadlandscape": 3, "ipadportrait": 4}
    out = {}
    for e in sorted(data.get("pairs", []) + data.get("singles", []), key=lambda e: rank.get(e.get("viewport"), 9)):
        img = e.get("img") or {}
        src = img.get("defaultThumb") or img.get("bryceThumb") or (img.get(e.get("single", "") + "Thumb") if e.get("single") else None)
        if not src or src.startswith("data:") or e.get("screen") in out:
            continue
        if not src.startswith(("../", "/", "http")):
            src = "../compare/" + src
        out[e["screen"]] = {"thumb": src, "pair": e.get("id") or f'{e["screen"]}__{e.get("viewport")}'}
    return out

NW, NH, GX, GY, PAD_X, PAD_Y = 240, 38, 44, 10, 30, 100


NW, NH, GX, GY, PAD_X, PAD_Y = 240, 38, 44, 10, 30, 118


def ghost_nodes(data):
    """Title doors with no catalog screen, as drawable nodes (kind ghost, "not captured")."""
    return [{"id": g["id"], "label": g.get("label") or g["id"], "category": GHOST_AREA.get(g.get("group"), "Main Menus"),
             "kind": "ghost", "door": g.get("door")} for g in data.get("ghosts", [])]


def ghost_edges(data):
    return [{"from": g.get("from", "title"), "to": g["id"], "kind": "ghost", "trigger": g.get("door"), "triggerText": g.get("label"),
             "entry": "ui"} for g in data.get("ghosts", [])]


def layout(data):
    """Column per category (known order first, then any other category the data has, none dropped);
    ghost doors sit at the bottom of their column."""
    by_cat = {c: [] for c in CATS}
    for n in data["nodes"] + ghost_nodes(data):
        by_cat.setdefault(n.get("category") or AREAS["default"], []).append(n)
    cats = [c for c in by_cat if by_cat[c]]
    pos, max_y = {}, 0
    for ci, cat in enumerate(cats):
        x, y = PAD_X + ci * (NW + GX), PAD_Y
        for n in by_cat[cat]:
            pos[n["id"]] = (x, y)
            y += NH + GY
        max_y = max(max_y, y)
    W = PAD_X * 2 + max(1, len(cats)) * NW + max(0, len(cats) - 1) * GX
    return cats, by_cat, pos, max(W, 900), max_y + 60


def forms_line(data):
    labels = {v for n in data["nodes"] for v in n.get("verifiedLive", [])}
    # older maps have bare "portrait ..." labels; a label is its form's VP_LABEL or starts with the form name
    got = [screen_meta.FORM_LABEL[v] for v in VPS
           if VP_LABEL[v] in labels or any(x.split(" ")[0] == v for x in labels)]
    return " & ".join(got) if got else "no captured viewports"


# (stroke, dash) per edge: kind picks the colour, entry the dash (issue #75 section 5.5)
DEAD_END = "#ff2d55"  # outline of a screen with no way back to the title
EDGE_STYLE = {"nav": "#9ca3af", "tab": "#60a5fa", "back": "#f87171", "shortcut": "#c084fc", "variant": "#fbbf24", "ghost": "#6b7280"}
ENTRY_DASH = {"ui": None, "hook": "6 4", "synthetic": "2 4"}
LEGEND = [("nav", "ui", "tap (nav)"), ("tab", "ui", "tab"), ("nav", "hook", "test-only route (hook)"), ("nav", "synthetic", "automatic (race start/finish)"),
          ("shortcut", "ui", "shortcut"), ("back", "ui", "back"), ("variant", "ui", "variant"), ("ghost", "ghost", "not captured")]


def edge_color(e):
    return EDGE_STYLE.get(e.get("kind"), EDGE_STYLE["nav"])


def edge_dash(e):
    if e.get("kind") == "ghost":
        return "1 3"
    return "5 4" if e.get("kind") == "back" and e.get("entry", "ui") == "ui" else ENTRY_DASH.get(e.get("entry", "ui"))


def node_text(n):
    lbl = n.get("label", n["id"])
    if len(lbl) > 31: lbl = lbl[:30] + "…"
    if n.get("kind") == "ghost":
        return lbl, f'{n.get("door") or n["id"]} · not captured'
    vc = len(n.get("verifiedLive", []))
    vn = len(n.get("variants", []))
    r = n.get("reach")
    sub = f'{n["id"]} · {vc}vp' + (f' +{vn}' if vn else "") + (f' · d{r["depth"]}' if r else "")
    flag = " · DEAD END" if n.get("deadEnd") else (" · Esc swallowed" if (n.get("exit") or {}).get("escape") == "swallowed" else "")
    if len(sub) + len(flag) > 38: sub = sub[:37 - len(flag)] + "…"
    sub += flag
    return lbl, sub


def title_lines(data):
    st = data.get("stats", {})
    return (f'Apex 26 UI Flow Map — {data.get("build") or ""} ({len(data["nodes"])} nodes, {len(data["edges"])} edges)',
            f'{data.get("backend") or ""} · Captured in {forms_line(data)}'
            + (f' · {st.get("ghosts", 0)} title doors not captured' if st.get("ghosts") else ""))


def edge_curve(a, b):
    """Endpoints and control points: right side -> left side; same column loops on the left."""
    y1, y2 = a[1] + NH / 2, b[1] + NH / 2
    if a[0] == b[0]:
        return "q", ((a[0] + 6, y1), (a[0] - 14, (y1 + y2) / 2), (b[0] + 6, y2))
    if b[0] < a[0]:  # leftward (back edges): leave left, enter right
        x1, x2 = a[0], b[0] + NW
    else:
        x1, x2 = a[0] + NW, b[0]
    mx = (x1 + x2) / 2
    return "c", ((x1, y1), (mx, y1), (mx, y2), (x2, y2))


def all_edges(data):
    return data["edges"] + ghost_edges(data)


def render_svg(data):
    nodes = data["nodes"] + ghost_nodes(data)
    cats, by_cat, pos, W, H = layout(data)
    t1, t2 = title_lines(data)
    out = [
        f'<svg xmlns="http://www.w3.org/2000/svg" width="{W}" height="{H}" viewBox="0 0 {W} {H}" style="background:#0f1116;font-family:-apple-system,Segoe UI,Roboto,sans-serif">',
        f'<text x="{PAD_X}" y="34" fill="#f3f4f6" font-size="22" font-weight="700">{html.escape(t1)}</text>',
        f'<text x="{PAD_X}" y="56" fill="#9ca3af" font-size="13">{html.escape(t2)}</text>',
    ]
    lx = PAD_X
    for kind, entry, label in LEGEND:
        dash = edge_dash({"kind": kind, "entry": entry})
        out.append(f'<line x1="{lx}" y1="72" x2="{lx + 22}" y2="72" stroke="{EDGE_STYLE[kind]}" stroke-width="2"' + (f' stroke-dasharray="{dash}"' if dash else "") + "/>")
        out.append(f'<text x="{lx + 27}" y="76" fill="#9ca3af" font-size="11">{html.escape(label)}</text>')
        lx += 34 + 6.2 * len(label) + 14
    for ci, cat in enumerate(cats):
        x = PAD_X + ci * (NW + GX)
        cnt = len(by_cat.get(cat, []))
        out.append(f'<rect x="{x}" y="{PAD_Y - 28}" width="{NW}" height="22" rx="6" fill="{CAT_COLOR.get(cat, "#ddd")}" opacity="0.22"/>')
        out.append(f'<text x="{x + 10}" y="{PAD_Y - 13}" fill="#f3f4f6" font-size="12" font-weight="700">{html.escape(cat)} ({cnt})</text>')
    out.append('<g fill="none" stroke-opacity="0.5" stroke-width="1.3">')
    for e in all_edges(data):
        a, b = pos.get(e["from"]), pos.get(e["to"])
        if not a or not b: continue
        kind, p = edge_curve(a, b)
        if kind == "q":
            d = f"M{p[0][0]:.0f},{p[0][1]:.0f} Q{p[1][0]:.0f},{p[1][1]:.0f} {p[2][0]:.0f},{p[2][1]:.0f}"
        else:
            d = f"M{p[0][0]:.0f},{p[0][1]:.0f} C{p[1][0]:.0f},{p[1][1]:.0f} {p[2][0]:.0f},{p[2][1]:.0f} {p[3][0]:.0f},{p[3][1]:.0f}"
        dash = edge_dash(e)
        tip = html.escape(f'{e["from"]} → {e["to"]}: {e.get("triggerText") or e.get("trigger") or e.get("kind")} ({e.get("kind")}, {e.get("entry", "ui")})')
        out.append(f'<path d="{d}" stroke="{edge_color(e)}"' + (f' stroke-dasharray="{dash}"' if dash else "")
                   + f' data-kind="{html.escape(e.get("kind", "nav"))}" data-entry="{html.escape(e.get("entry", "ui"))}"><title>{tip}</title></path>')
    out.append("</g><g>")
    for n in nodes:
        p = pos.get(n["id"])
        if not p: continue
        x, y = p
        ghost = n.get("kind") == "ghost"
        col = "none" if ghost else CAT_COLOR.get(n.get("category"), "#e3e3e3")
        stroke = DEAD_END if n.get("deadEnd") else "#e10600" if n.get("bryceShaped") else ("#6b7280" if ghost else "#2a2f3a")
        sw = "3" if n.get("deadEnd") else "2" if n.get("bryceShaped") else "1"
        extra = ' stroke-dasharray="4 3"' if ghost or n.get("kind") == "variant" else ""
        lbl, sub = node_text(n)
        fg, fg2 = ("#9ca3af", "#6b7280") if ghost else ("#111827", "#374151")
        out.append(f'<rect x="{x}" y="{y}" width="{NW}" height="{NH}" rx="7" fill="{col}" stroke="{stroke}" stroke-width="{sw}"{extra}/>')
        out.append(f'<text x="{x + 9}" y="{y + 16}" fill="{fg}" font-size="11.5" font-weight="700">{html.escape(lbl)}</text>')
        out.append(f'<text x="{x + 9}" y="{y + 30}" fill="{fg2}" font-size="9.5">{html.escape(sub)}</text>')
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

    nodes = data["nodes"] + ghost_nodes(data)
    cats, by_cat, pos, W, H = layout(data)
    S = lambda v: round(v * scale)
    img = Image.new("RGBA", (S(W), S(H)), hexa("#0f1116"))
    lines = Image.new("RGBA", img.size, (0, 0, 0, 0))
    ld = ImageDraw.Draw(lines)
    d = ImageDraw.Draw(img)
    t1, t2 = title_lines(data)
    d.text((S(PAD_X), S(14)), t1, fill=hexa("#f3f4f6"), font=font(22, True))
    d.text((S(PAD_X), S(44)), t2, fill=hexa("#9ca3af"), font=font(13))
    f12, f115, f95, f11 = font(12, True), font(11.5, True), font(9.5), font(11)

    def bez(p, k=24):
        pts = []
        for i in range(k + 1):
            t = i / k
            if len(p) == 3:  # quadratic
                pts.append(tuple((1 - t) ** 2 * a + 2 * (1 - t) * t * b + t * t * c for a, b, c in zip(*p)))
            else:
                pts.append(tuple((1 - t) ** 3 * a + 3 * (1 - t) ** 2 * t * b + 3 * (1 - t) * t * t * c + t ** 3 * dd
                                 for a, b, c, dd in zip(*p)))
        return [(S(x), S(y)) for x, y in pts]

    def stroke(pts, color, dash, width):
        if not dash:
            ld.line(pts, fill=color, width=width)
            return
        on, off = (float(v) for v in dash.split())
        # walk the polyline, drawing `on` px, skipping `off` px
        draw_left, drawing = S(on), True
        for (x1, y1), (x2, y2) in zip(pts, pts[1:]):
            seg = ((x2 - x1) ** 2 + (y2 - y1) ** 2) ** 0.5
            t = 0.0
            while seg > 0 and t < seg:
                step = min(draw_left, seg - t)
                if drawing:
                    a, b = t / seg, (t + step) / seg
                    ld.line([(x1 + (x2 - x1) * a, y1 + (y2 - y1) * a), (x1 + (x2 - x1) * b, y1 + (y2 - y1) * b)], fill=color, width=width)
                t += step
                draw_left -= step
                if draw_left <= 1e-6:
                    drawing = not drawing
                    draw_left = S(on) if drawing else S(off)

    lx = PAD_X
    for kind, entry, label in LEGEND:
        stroke([(S(lx), S(72)), (S(lx + 22), S(72))], hexa(EDGE_STYLE[kind]), edge_dash({"kind": kind, "entry": entry}), max(1, S(2)))
        d.text((S(lx + 27), S(66)), label, fill=hexa("#9ca3af"), font=f11)
        lx += 34 + 6.2 * len(label) + 14
    for ci, cat in enumerate(cats):
        x = PAD_X + ci * (NW + GX)
        hdr = Image.new("RGBA", img.size, (0, 0, 0, 0))
        ImageDraw.Draw(hdr).rounded_rectangle([S(x), S(PAD_Y - 28), S(x + NW), S(PAD_Y - 6)], S(6), fill=hexa(CAT_COLOR.get(cat, "#dddddd"), 56))
        img.alpha_composite(hdr)
        d.text((S(x + 10), S(PAD_Y - 25)), f"{cat} ({len(by_cat.get(cat, []))})", fill=hexa("#f3f4f6"), font=f12)

    for e in all_edges(data):
        a, b = pos.get(e["from"]), pos.get(e["to"])
        if not a or not b: continue
        _, p = edge_curve(a, b)
        stroke(bez(p), hexa(edge_color(e), 128), edge_dash(e), max(1, S(1.3)))
    img.alpha_composite(lines)
    d = ImageDraw.Draw(img)
    for n in nodes:
        p = pos.get(n["id"])
        if not p: continue
        x, y = p
        bry, ghost = n.get("bryceShaped"), n.get("kind") == "ghost"
        d.rounded_rectangle([S(x), S(y), S(x + NW), S(y + NH)], S(7), fill=None if ghost else hexa(CAT_COLOR.get(n.get("category"), "#e3e3e3")),
                            outline=hexa(DEAD_END if n.get("deadEnd") else "#e10600" if bry else ("#6b7280" if ghost else "#2a2f3a")),
                            width=S(3) if n.get("deadEnd") else S(2) if bry else max(1, S(1)))
        lbl, sub = node_text(n)
        d.text((S(x + 9), S(y + 5)), lbl, fill=hexa("#9ca3af" if ghost else "#111827"), font=f115)
        d.text((S(x + 9), S(y + 21)), sub, fill=hexa("#6b7280" if ghost else "#374151"), font=f95)
    img = img.convert("RGB")
    img.save(path, optimize=True)
    # Lossless WebP beside the PNG (#90 F: about -74% on the 2026-12-19 map, same pixels). Pages links
    # it; the PNG stays for agents and tools that want PNG. Skipped when Pillow lacks WebP.
    try:
        img.save(Path(path).with_suffix(".webp"), "WEBP", lossless=True, method=6)
    except (OSError, KeyError, ValueError):
        pass
    return True


def render_mmd(data):
    lines = ["flowchart LR"]
    mid = lambda s: re.sub(r"[^\w]", "_", s)
    for n in data["nodes"]:
        lbl = n.get("label", n["id"]).replace('"', "'")
        lines.append(f'  {mid(n["id"])}["{lbl}"]')
    for g in ghost_nodes(data):
        lines.append(f'  {mid(g["id"])}["{g["label"]} (not captured)"]:::ghost')
    for e in all_edges(data):
        a, b = mid(e["from"]), mid(e["to"])
        tr = (e.get("triggerText") or e.get("trigger") or e.get("kind") or "").replace('"', "'")
        if len(tr) > 40: tr = tr[:39] + "…"
        arrow = "-.->" if e.get("entry", "ui") != "ui" or e.get("kind") in ("back", "ghost", "variant") else "-->"
        if e.get("kind") == "back": tr = f"back: {tr}"
        lines.append(f'  {a} {arrow}|"{tr}"| {b}' if tr else f"  {a} {arrow} {b}")
    if data.get("ghosts"):
        lines.append("  classDef ghost stroke-dasharray: 4 3,color:#888")
    dead = [mid(n["id"]) for n in data["nodes"] if n.get("deadEnd")]
    if dead:
        lines.append(f"  classDef deadend stroke:{DEAD_END},stroke-width:3px")
        lines.append(f"  class {','.join(dead)} deadend")
    return "\n".join(lines) + "\n"


def render_reach_md(data):
    """How to reach each screen from title (issue #75 section 5.3): one line per node, by depth."""
    rows = [f'# How to reach each screen — {data.get("build") or ""}', "",
            "Depth = screens from title; taps = UI steps along the way. ⟨test hook⟩ marks a route only the test catalog takes.", ""]
    for n in sorted(data["nodes"], key=lambda n: ((n.get("reach") or {}).get("depth", 99), n["id"])):
        r = n.get("reach")
        if not r:
            rows.append(f'- **{n.get("label", n["id"])}** (`{n["id"]}`): no route from title')
            continue
        flag = " · test-only" if r.get("hookOnly") else ""
        rows.append(f'- **{n.get("label", n["id"])}** (`{n["id"]}`), depth {r["depth"]}, {r["taps"]} taps{flag}: {r["breadcrumb"] or "(root)"}')
    dead = [n for n in data["nodes"] if n.get("deadEnd")]
    rows += ["", "## Dead ends (no way back to title)", ""]
    rows += [f'- **{n.get("label", n["id"])}** (`{n["id"]}`)' for n in dead] or ["- none"]
    swallow = [n for n in data["nodes"] if (n.get("exit") or {}).get("escape") == "swallowed"]
    if swallow:
        rows += ["", "## Escape swallowed (data-esc=\"none\": Escape, the Back gesture and pad B do nothing)", ""]
        rows += [f'- **{n.get("label", n["id"])}** (`{n["id"]}`)' + (f': tap back to {", ".join(n["backTo"])}' if n.get("backTo") else "") for n in swallow]
    if data.get("ghosts"):
        rows += ["", "## Title doors not captured", ""]
        rows += [f'- {g.get("label")} (`{g.get("door")}`, {g.get("group")})' for g in data["ghosts"]]
    return "\n".join(rows) + "\n"

def render_html(data, svg_text, nav=True):
    """nav: links back to the archive and this snapshot's compare page (the page lives at
    site/snapshots/<id>/flow-map/ui-flow-map.html). Views: an outline from title (default; reads
    well on a phone), a card per screen (thumbnail, tap path, edges) and the full SVG."""
    if any("reach" not in n for n in data.get("nodes", [])):  # an older snapshot's JSON (re-templated on deploy)
        reach = reach_of(data["nodes"], data.get("edges", []))
        data = dict(data, nodes=[n if "reach" in n else dict(n, reach=reach.get(n["id"])) for n in data["nodes"]])
    # Data block, not script text (#37): the page's one script stays static (CSP-hashable on candidate pages).
    j = json.dumps(data, ensure_ascii=False).replace("<", "\\u003c").replace(">", "\\u003e").replace("&", "\\u0026")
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
input#q{background:#222630;color:#eee;border:1px solid #3c4252;border-radius:8px;padding:6px 10px;font-size:16px;min-width:210px}
button.chip{background:#222630;color:#ddd;border:1px solid #3c4252;border-radius:14px;padding:5px 10px;font-size:12px;cursor:pointer}
button.chip.on{background:#e10600;border-color:#e10600;color:#fff}
.tabs{display:flex;flex-wrap:wrap;gap:6px;margin-top:8px}.tabs button{background:#222630;color:#ddd;border:1px solid #3c4252;border-radius:8px;padding:6px 12px;cursor:pointer}
.tabs button.on{background:#e10600;border-color:#e10600;color:#fff}
main{padding:14px 16px}.grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(290px,1fr));gap:10px}
.card{background:#181b23;border:1px solid #2b303d;border-radius:10px;padding:12px;min-width:0}.card.bryce{border-left:4px solid #e10600}
.card.ghost{border-style:dashed;background:transparent;opacity:.8}
.card .thumb{display:block;width:100%;aspect-ratio:16/9;object-fit:cover;border-radius:6px;background:#0b0d12;margin:0 0 8px}
.card h3{margin:0 0 4px;font-size:14px}.cid{font-family:ui-monospace,monospace;font-size:11px;color:#9ca3af;overflow-wrap:anywhere}
.tags{display:flex;flex-wrap:wrap;gap:4px;margin-top:6px}
.tag{font-size:11px;background:#242936;color:#d1d5db;border-radius:6px;padding:2px 6px}.tag.dead{background:#4a1020;color:#fecdd3;border:1px solid #ff2d55}.tag.ok{background:#143625;color:#86efac}.tag.hook{background:#3b2a12;color:#fcd34d}
.path{font-size:12.5px;color:#e5e7eb;margin-top:8px;line-height:1.45;overflow-wrap:anywhere}.path strong{color:#9ca3af;font-weight:600}
.edges{font-size:11.5px;color:#9ca3af;margin-top:6px;line-height:1.5;overflow-wrap:anywhere}
.edges .back{color:#fca5a5}.edges .shortcut{color:#d8b4fe}
.card a.cmp{display:inline-flex;align-items:center;min-height:44px;color:#93c5fd;font-size:13px}
#svgWrap{overflow:auto;background:#0b0d12;border:1px solid #2b303d;border-radius:10px;padding:8px;-webkit-overflow-scrolling:touch}
#svgWrap.fit svg{width:100%;height:auto}
.tabs button,button.chip{min-height:44px}
input#q{min-height:44px}
/* Outline: a collapsible tree from title */
#outlineView ul{list-style:none;margin:0;padding-left:14px;border-left:1px solid #2b303d}
#outlineView>ul{padding-left:0;border-left:0}
#outlineView li{margin:2px 0}
#outlineView summary,#outlineView .leaf{display:flex;align-items:center;gap:8px;min-height:44px;padding:2px 4px;border-radius:8px;cursor:pointer;list-style:none}
#outlineView summary::-webkit-details-marker{display:none}
#outlineView summary::before{content:"▸";color:#9ca3af;width:12px;flex:0 0 12px}
#outlineView details[open]>summary::before{content:"▾"}
#outlineView .leaf::before{content:"";width:12px;flex:0 0 12px}
#outlineView .mini{width:48px;height:27px;object-fit:cover;border-radius:4px;background:#0b0d12;flex:0 0 48px}
#outlineView .nm{font-size:14px;font-weight:600}
#outlineView .via{font-size:12px;color:#9ca3af;overflow-wrap:anywhere}
#outlineView .ghost .nm{color:#9ca3af;font-weight:400;font-style:italic}
.e-hook{border-bottom:1px dashed #fcd34d}.e-synthetic{border-bottom:1px dotted #9ca3af}
.legend{display:flex;flex-wrap:wrap;gap:10px;font-size:12px;color:#9ca3af;margin:0 0 10px}
.legend i{display:inline-block;width:22px;border-top:2px solid;vertical-align:middle;margin-right:4px}
/* Light theme: the archive-wide choice (apexArchiveTheme), shared with the landing and compare pages. */
:root[data-theme="light"]{color-scheme:light}
:root[data-theme="light"] body{background:#f4f4f6;color:#141417}
:root[data-theme="light"] header{background:#fff}
:root[data-theme="light"] .meta,:root[data-theme="light"] .cid,:root[data-theme="light"] .edges,:root[data-theme="light"] #outlineView .via{color:#5b5b66}
:root[data-theme="light"] .path{color:#141417}
:root[data-theme="light"] input#q,:root[data-theme="light"] button.chip:not(.on),:root[data-theme="light"] .tabs button:not(.on),:root[data-theme="light"] .crumbs a{background:#ececf0;color:#141417;border-color:#d6d6dc}
:root[data-theme="light"] .card{background:#fff;border-color:#d6d6dc}
:root[data-theme="light"] .card.ghost{background:transparent}
:root[data-theme="light"] .tag{background:#ececf0;color:#33333a}:root[data-theme="light"] .tag.ok{background:#d9f2e3;color:#14532d}:root[data-theme="light"] .tag.hook{background:#fdf0d5;color:#7c4a03}:root[data-theme="light"] .tag.dead{background:#ffe4e8;color:#9f1239}
:root[data-theme="light"] .card a.cmp{color:#1d4ed8}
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
@media (max-width:600px){input#q{min-width:0;flex:1 1 100%}header{position:static}.grid{grid-template-columns:1fr}}
</style></head><body>
<header>""" + links + """<h1>Apex 26 UI Flow Map &middot; <code>""" + b + """</code></h1>
<div class="meta" id="metaLine"></div>
<div class="ctl"><input id="q" type="search" placeholder="Search screens, IDs, buttons…" aria-label="Search screens"><div id="cats" role="group" aria-label="Category" style="display:flex;flex-wrap:wrap;gap:6px"></div></div>
<div class="tabs" role="group" aria-label="View"><button id="tOutline" class="on" type="button" aria-pressed="true">Outline</button><button id="tCards" type="button" aria-pressed="false">Screen Directory</button><button id="tSvg" type="button" aria-pressed="false">Full Flow Diagram (SVG)</button><button id="tFit" type="button" aria-pressed="false" hidden>Fit to width</button></div>
</header><main>
<div class="legend" id="legend"><span><i style="border-color:#9ca3af"></i>tap</span><span><i style="border-color:#9ca3af;border-top-style:dashed"></i>test-only route</span><span><i style="border-color:#9ca3af;border-top-style:dotted"></i>automatic</span><span><i style="border-color:#c084fc"></i>shortcut</span><span><i style="border-color:#f87171;border-top-style:dashed"></i>back</span><span><i style="border-color:#fbbf24"></i>variant</span><span><i style="border-color:#ff2d55;border-top-width:3px"></i>dead end (outline)</span></div>
<div id="outlineView"></div><div id="cardsView" class="grid" style="display:none"></div><div id="svgView" style="display:none"><div id="svgWrap">""" + svg_text + """</div></div></main>
<script id="flow-data" type="application/json">""" + j + r"""</script>
<script id="flow-cats" type="application/json">""" + json.dumps(CATS).replace("<", "\\u003c") + r"""</script>
<script>
const D = JSON.parse(document.getElementById("flow-data").textContent);
const ghosts = D.ghosts || [];
const st = D.stats || {};
document.getElementById("metaLine").textContent = D.nodes.length + " nodes · " + D.edges.length + " edges · " + D.nodes.filter(n => (n.verifiedLive || []).length).length + " captured"
  + (ghosts.length ? " · " + ghosts.length + " title doors not captured" : "") + (st.hookOnlyNodes != null ? " · " + st.hookOnlyNodes + " test-only routes" : "")
  + (st.deadEnds ? " · " + st.deadEnds.length + " dead ends" + (st.deadEnds.length ? " (" + st.deadEnds.join(", ") + ")" : "") : "") + " · " + (D.backend || "three WebGL2");
const byId = Object.fromEntries(D.nodes.map(n => [n.id, n]));
const outBy = {}, inBy = {}, kids = {};
const TREE = { nav: 1, tab: 1, variant: 1 };
for (const e of D.edges) {
  (outBy[e.from] = outBy[e.from] || []).push(e); (inBy[e.to] = inBy[e.to] || []).push(e);
  if (TREE[e.kind || "nav"] && byId[e.to]) (kids[e.from] = kids[e.from] || []).push(e);
}
let activeCat = "All";
const ORDER = JSON.parse(document.getElementById("flow-cats").textContent);
const rank = (c) => { const i = ORDER.indexOf(c); return i < 0 ? ORDER.length : i; };
const cats = ["All", ...[...new Set(D.nodes.map(n => n.category))].sort((a, b) => rank(a) - rank(b))];
const catsEl = document.getElementById("cats");
for (const c of cats) { const b = document.createElement("button"); b.type = "button"; b.className = "chip" + (c === "All" ? " on" : ""); b.setAttribute("aria-pressed", String(c === "All")); b.textContent = c; b.onclick = () => { activeCat = c; for (const x of catsEl.children) { const on = x.textContent === c; x.classList.toggle("on", on); x.setAttribute("aria-pressed", String(on)); } render(); }; catsEl.appendChild(b); }
const qEl = document.getElementById("q"); qEl.oninput = render;
function esc(s){return String(s == null ? "" : s).replace(/[&<>"]/g,m=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;"}[m]));}
const lbl = (id) => (byId[id] && byId[id].label) || id;
const via = (e) => e.triggerText || e.trigger || e.kind || "";
const thumb = (n, cls) => n.thumb ? "<img class=\"" + cls + "\" loading=\"lazy\" decoding=\"async\" alt=\"\" src=\"" + esc(n.thumb) + "\">" : "";
const hay = (n) => (n.id + " " + n.label + " " + n.category + " " + (n.selectorOrRoute || "") + " " + ((n.reach || {}).breadcrumb || "")).toLowerCase();
function card(n) {
  const r = n.reach, vps = (n.verifiedLive || []).length, vars = (n.variants || []).length;
  const ins = (inBy[n.id] || []).map(e => "<span class=\"" + esc(e.kind) + "\">← " + esc(lbl(e.from)) + " <i>via</i> " + esc(via(e)) + (e.kind === "back" ? " (back)" : e.kind === "shortcut" ? " (shortcut)" : "") + "</span>");
  const outs = (outBy[n.id] || []).map(e => "<span class=\"" + esc(e.kind) + "\">→ " + esc(lbl(e.to)) + " <i>via</i> " + esc(via(e)) + (e.kind === "back" ? " (back)" : "") + "</span>");
  return "<div class=\"card" + (n.bryceShaped ? " bryce" : "") + "\" id=\"n-" + esc(n.id) + "\">" + thumb(n, "thumb") + "<h3>" + esc(n.label) + "</h3><div class=\"cid\">" + esc(n.id) + " &middot; " + esc(n.category) + "</div>"
    + "<div class=\"tags\"><span class=\"tag" + (vps ? " ok" : "") + "\">" + (vps ? vps + (vps === 1 ? " viewport" : " viewports") + " captured" : "source-only") + "</span>"
    + (r ? "<span class=\"tag\">depth " + r.depth + " · " + r.taps + " taps</span>" : "<span class=\"tag hook\">no route from title</span>")
    + (r && r.hookOnly ? "<span class=\"tag hook\">test-only route</span>" : "")
    + (n.deadEnd ? "<span class=\"tag dead\">dead end: no way back</span>" : "")
    + (n.exit && n.exit.escape === "swallowed" ? "<span class=\"tag hook\">Escape swallowed</span>" : n.exit && n.exit.door ? "<span class=\"tag\">Esc → " + esc(n.exit.door) + "</span>" : "")
    + (n.kind === "variant" ? "<span class=\"tag\">variant of " + esc(lbl(n.variantOf)) + "</span>" : "")
    + (vars ? "<span class=\"tag\">+" + vars + " expanded/scrolled</span>" : "") + (n.bryceShaped ? "<span class=\"tag\">Bryce-shaped</span>" : "") + "</div>"
    + (r && r.breadcrumb ? "<div class=\"path\"><strong>Tap path:</strong> Title › " + esc(r.breadcrumb) + "</div>" : "")
    + ((ins.length || outs.length) ? "<div class=\"edges\">" + ins.concat(outs.slice(0, 10)).join("<br>") + (outs.length > 10 ? "<br>… " + (outs.length - 10) + " more" : "") + "</div>" : "")
    + (n.compare ? "<a class=\"cmp\" href=\"" + esc(n.compare) + "\">Open in compare ›</a>" : "") + "</div>";
}
function ghostCard(g) {
  return "<div class=\"card ghost\"><h3>" + esc(g.label) + "</h3><div class=\"cid\">" + esc(g.door) + " &middot; title door (" + esc(g.group) + ")</div><div class=\"tags\"><span class=\"tag\">not captured</span></div><div class=\"edges\">No screen in f1-game's UI catalog opens from this door.</div></div>";
}
function row(e, depth) {
  const n = byId[e.to], ch = depth > 24 ? [] : (kids[e.to] || []).filter(k => k.to !== e.from);
  const head = thumb(n, "mini") + "<span><span class=\"nm\">" + esc(n.label) + "</span><br><span class=\"via e-" + esc(e.entry || "ui") + "\">" + esc(e.kind === "variant" ? "variant: " + (via(e) || n.variantGroup || "") : via(e))
    + (e.entry === "hook" ? " · test-only" : "") + "</span></span>";
  if (!ch.length) return "<li><div class=\"leaf\" data-id=\"" + esc(n.id) + "\">" + head + "</div></li>";
  return "<li><details" + (depth < 1 ? " open" : "") + "><summary data-id=\"" + esc(n.id) + "\">" + head + " <span class=\"via\">(" + ch.length + ")</span></summary><ul>" + ch.map(k => row(k, depth + 1)).join("") + "</ul></details></li>";
}
function outline() {
  const root = D.nodes.find(n => n.id === "title") || D.nodes[0];
  if (!root) return "";
  const top = (kids[root.id] || []);
  const stray = D.nodes.filter(n => n.id !== root.id && !(n.reach));
  return "<ul><li><details open><summary>" + thumb(root, "mini") + "<span class=\"nm\">" + esc(root.label) + "</span></summary><ul>" + top.map(e => row(e, 1)).join("")
    + ghosts.map(g => "<li class=\"ghost\"><div class=\"leaf\"><span><span class=\"nm\">" + esc(g.label) + "</span><br><span class=\"via\">" + esc(g.door) + " · not captured</span></span></div></li>").join("")
    + "</ul></details></li>" + (stray.length ? "<li><details open><summary><span class=\"nm\">No route from title</span></summary><ul>" + stray.map(n => "<li><div class=\"leaf\">" + esc(n.label) + "</div></li>").join("") + "</ul></details></li>" : "") + "</ul>";
}
function render() {
  const q = qEl.value.trim().toLowerCase();
  const list = D.nodes.filter(n => (activeCat === "All" || n.category === activeCat) && (!q || hay(n).includes(q)));
  const gl = ghosts.filter(g => (activeCat === "All") && (!q || (g.label + " " + g.door).toLowerCase().includes(q)));
  document.getElementById("cardsView").innerHTML = list.map(card).join("") + gl.map(ghostCard).join("");
  document.getElementById("outlineView").innerHTML = (q || activeCat !== "All") ? "<div class=\"grid\">" + list.map(card).join("") + gl.map(ghostCard).join("") + "</div>" : outline();
}
document.getElementById("outlineView").addEventListener("click", (ev) => {
  const t = ev.target.closest(".leaf[data-id]");
  if (t) { show("tCards"); const el = document.getElementById("n-" + t.dataset.id); if (el) el.scrollIntoView({ block: "start" }); }
});
const views = { tOutline: "outlineView", tCards: "cardsView", tSvg: "svgView" };
function show(id) {
  for (const [b, v] of Object.entries(views)) { const on = b === id; document.getElementById(v).style.display = on ? (v === "cardsView" ? "grid" : "block") : "none"; const el = document.getElementById(b); el.classList.toggle("on", on); el.setAttribute("aria-pressed", String(on)); }
  document.getElementById("tFit").hidden = id !== "tSvg";
}
for (const b of Object.keys(views)) document.getElementById(b).onclick = () => show(b);
document.getElementById("tFit").onclick = () => { const w = document.getElementById("svgWrap"), on = w.classList.toggle("fit"); const el = document.getElementById("tFit"); el.classList.toggle("on", on); el.setAttribute("aria-pressed", String(on)); };
render();
</script></body></html>"""


def build(base, gallery=None, forms=None, thumbs=None):
    """Flow-map data from a base JSON; verifiedLive from the gallery's images (or --forms), else kept as-is.
    thumbs: compare_thumbs() of the snapshot (node thumbnail + compare link). Adds per-node `reach`
    (tap path from title) and keeps the base's `ghosts` (uncaptured title doors) and `nodeMeta`."""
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
    meta = base.get("nodeMeta") or {}
    nodes_by_id = {n["id"]: {**dict(n), **meta.get(n["id"], {})} for n in base.get("nodes", [])}
    node_order = [n["id"] for n in base.get("nodes", [])]
    edges = [dict(e) for e in base.get("edges", [])]
    if gallery or forms:
        for nid, n in nodes_by_id.items():
            vps = sorted(captured_vps.get(nid, set()), key=lambda v: VPS.index(v))
            n["verifiedLive"] = [VP_LABEL[v] for v in vps]
            if variants.get(nid): n["variants"] = sorted(variants[nid])
    for sid in sorted(captured_vps.keys()):
        if sid in nodes_by_id: continue
        # shot but not in the flow map's catalog: a node with no route (no guessed parent)
        vps = sorted(captured_vps[sid], key=lambda v: VPS.index(v))
        node = {"id": sid, "label": sid, "category": area_for(sid), "viewports": [VP_LABEL[v] for v in vps], "verifiedLive": [VP_LABEL[v] for v in vps], "bryceShaped": False}
        if variants.get(sid): node["variants"] = sorted(variants[sid])
        nodes_by_id[sid] = {**node, **meta.get(sid, {})}
        node_order.append(sid)
        print(f"build-flow-map: {sid} was shot but is not in the flow map; added with no route", file=sys.stderr)
    nodes = [nodes_by_id[nid] for nid in node_order]
    for n in nodes:
        t = (thumbs or {}).get(n["id"])
        if t:
            n["thumb"] = t["thumb"]
            n["compare"] = "../compare/#pair=" + t["pair"]
    reach = reach_of(nodes, edges)
    for n in nodes:
        n["reach"] = reach.get(n["id"]) if n["id"] != "title" else {"depth": 0, "taps": 0, "hookOnly": False, "steps": [], "breadcrumb": ""}
    ways = exits_of(nodes, edges)
    for n in nodes:
        w = ways[n["id"]]
        n["deadEnd"] = w["deadEnd"]
        n["backTo"] = w["backTo"]
    by_cat, by_kind, by_entry = defaultdict(int), defaultdict(int), defaultdict(int)
    verified_any = verified_all3 = 0
    for n in nodes:
        by_cat[n.get("category", "Other")] += 1
        vc = len(n.get("verifiedLive", []))
        if vc > 0: verified_any += 1
        if vc == 3: verified_all3 += 1
    for e in edges:
        by_kind[e.get("kind", "nav")] += 1
        by_entry[e.get("entry", "ui")] += 1
    reached = [n["reach"] for n in nodes if n.get("reach")]
    sha = summary.get("sha") or base.get("sha")
    out = {
        "build": summary.get("shortSha") or base.get("build") or (sha[:10] if sha else None),
        "sha": sha,
        "backend": summary.get("backendDetail") or summary.get("backend") or base.get("backend") or "three WebGL2",
        "settingsSource": base.get("settingsSource"),
        "stats": {"nodes": len(nodes), "edges": len(edges), "nodesByCategory": dict(by_cat), "verifiedLiveNodes": verified_any, "verifiedAllThreeViewports": verified_all3, "notVerifiedLive": len(nodes) - verified_any, "totalVariantStates": sum(len(n.get("variants", [])) for n in nodes),
                  "edgesByKind": dict(by_kind), "edgesByEntry": dict(by_entry), "ghosts": len(base.get("ghosts", [])),
                  "hookOnlyNodes": sum(1 for r in reached if r["hookOnly"]), "noRouteNodes": len(nodes) - len(reached),
                  "maxDepth": max((r["depth"] for r in reached), default=0),
                  "deadEnds": [n["id"] for n in nodes if n.get("deadEnd")],
                  "escapeSwallowed": [n["id"] for n in nodes if (n.get("exit") or {}).get("escape") == "swallowed"],
                  "backEdgesByDerived": dict(Counter(e.get("derived", "?") for e in edges if e.get("kind") == "back"))},
        "nodes": nodes, "edges": edges,
    }
    for k in ("ghosts", "nodeMeta"):
        if base.get(k):
            out[k] = base[k]
    return out


def write_all(data, out_dir, png=False):
    """Write ui-flow-map.{json,mmd,svg,html} (+ .png and lossless .webp) and ui-flow-map.reach.md; returns the extensions written."""
    out_dir = Path(out_dir)
    out_dir.mkdir(parents=True, exist_ok=True)
    (out_dir / "ui-flow-map.json").write_text(json.dumps(data, indent=1, ensure_ascii=False))
    (out_dir / "ui-flow-map.mmd").write_text(render_mmd(data))
    svg_text = render_svg(data)
    (out_dir / "ui-flow-map.svg").write_text(svg_text)
    (out_dir / "ui-flow-map.html").write_text(render_html(data, svg_text))
    (out_dir / "ui-flow-map.reach.md").write_text(render_reach_md(data))
    wrote = ["json", "mmd", "svg", "html", "reach.md"]
    if png:
        if render_png(data, out_dir / "ui-flow-map.png"):
            wrote.append("png")
            if (out_dir / "ui-flow-map.webp").is_file():
                wrote.append("webp")
        else:
            print("build-flow-map: Pillow not installed, no ui-flow-map.png", file=sys.stderr)
    return wrote


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--base", required=True, help="flow-map JSON to start from (nodes + edges)")
    ap.add_argument("--gallery", help="capture dir with images/<profile>/<form>/<screen>.(png|webp)")
    ap.add_argument("--forms", help="no gallery: comma list of forms every node was shot in (e.g. landscape,desktop)")
    ap.add_argument("--compare", help="a snapshot's compare/index.html: node thumbnails and compare links from its data")
    ap.add_argument("--out", required=True)
    ap.add_argument("--png", action="store_true", help="also draw ui-flow-map.png and a lossless ui-flow-map.webp (Pillow)")
    args = ap.parse_args()
    forms = [f for f in (args.forms or "").split(",") if f]
    bad = [f for f in forms if f not in VPS]
    if bad:
        ap.error(f"unknown form(s) {bad}; expected {VPS}")
    thumbs = compare_thumbs(args.compare) if args.compare else None
    data = build(json.loads(Path(args.base).read_text()), args.gallery, forms, thumbs)
    wrote = write_all(data, args.out, args.png)
    st = data["stats"]
    print(f"Wrote flow map ({','.join(wrote)}): {st['nodes']} nodes, {st['edges']} edges ({st['verifiedLiveNodes']} captured) -> {args.out}")


if __name__ == "__main__":
    main()
