#!/usr/bin/env python3
"""Apex UI — Interactive HTML Compare Site generator (Default vs Bryce's Settings).

Inventory images/{default,bryce}/{portrait,landscape,desktop,ipadportrait,ipadlandscape}/, match pairs by
screen + viewport, Lanczos-align mismatched sizes, measure % pixels changed
(max channel abs diff > 30) and mean abs diff, join ui-flow-map.json metadata,
encode WebP frames + thumbnails, and emit the interactive compare site.

Modes:
  self-contained  one portable .html with inline data: URLs (default)
  linked          index.html + optimized WebP files under web/ (light folder viewer)
  per-viewport    one self-contained .html per viewport (+ manifest)

Content-addressed images (linked mode): --asset-store DIR --asset-url PREFIX writes
each WebP once as DIR/<sha256>.webp and points img paths at PREFIX<sha256>.webp, so
screens that did not change between snapshots share one file. For the archive:
  --asset-store site/assets --asset-url ../../../assets/

Archive maintenance (no Pillow/numpy needed):
  --pack-site SITE [--keep N] [--budget-mb MB]
      Moves every snapshot's compare/web/** into SITE/assets/<sha256>.<ext> (stored
      once), rewrites compare/index.html to point there, keeps only the newest N
      snapshots (then drops more, oldest first, until SITE fits in MB), and deletes
      assets no kept snapshot references, and re-renders each kept snapshot's compare
      and flow-map pages with the current templates (data kept as is), so template
      fixes reach old snapshots. Idempotent; edits SITE in place.
      deploy-pages.yml runs it on the runner's checkout before upload, so git keeps
      every snapshot and the Pages artifact stays under the 1 GB limit.

Read-only on images/, logs/ and capture.lock. Re-runnable.
"""
import argparse, base64, datetime, glob, hashlib, io, json, os, re, shutil, sys, time
from concurrent.futures import ThreadPoolExecutor
from zoneinfo import ZoneInfo
try:  # only the screenshot build needs these; --pack-site runs without them
    from PIL import Image
    import numpy as np
except ImportError:
    Image = np = None
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from snapshot_order import snapshot_sort_key  # noqa: E402
import screen_meta  # noqa: E402

GALLERY = "/workspace/apex-ui-shots/2026-12-18-full-ui-gallery"
FLOWMAP = "/workspace/apex-ui-shots/2026-12-18-ui-flow-map/ui-flow-map.json"
PROFILES = ["default", "bryce"]  # the compare pair
# Lane profiles (config/capture.json profiles, the light theme, #129 W12): not compared; their image rides on the
# screen's pair (or single) entry as img.<profile> / img.<profile>Thumb, or is a single of its own when neither exists.
VARIANTS = [p for p in screen_meta.PROFILES if p not in PROFILES]
def format_pacific(dt):
    """Real Pacific time (America/Los_Angeles, DST-correct) with the zone abbreviation (PST/PDT)."""
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=datetime.timezone.utc)
    return dt.astimezone(ZoneInfo("America/Los_Angeles")).strftime("%a %b %d %Y, %-I:%M %p %Z")


VPS = list(screen_meta.FORMS)
VP_LABEL = dict(screen_meta.FORM_LABEL)
VP_DESC = {v: screen_meta.form_desc(v) for v in VPS}
# area chip order: config/flow-areas.json (the flow map's columns), then the names older snapshots used
_AREAS_CFG = json.load(open(os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "..", "config", "flow-areas.json")))
AREAS = _AREAS_CFG["order"] + _AREAS_CFG.get("legacy_order", [])
SOURCE_ONLY = ["career-history", "career-offers", "spotify", "claude-link"]
IMG_EXT = (".webp", ".png", ".jpg", ".jpeg")


def log(*a):
    print(*a, file=sys.stderr, flush=True)


def open_stable(path, tries=6):
    """Open an image; retry briefly if the capture worker is mid-write."""
    last = None
    for i in range(tries):
        try:
            im = Image.open(path)
            im.load()
            return im.convert("RGB")
        except Exception as e:  # truncated / partial file
            last = e
            time.sleep(0.5 * (i + 1))
    raise last


def scan(images_dir):
    found = {p: {v: {} for v in VPS} for p in PROFILES + VARIANTS}
    for p in PROFILES + VARIANTS:
        for v in VPS:
            d = os.path.join(images_dir, p, v)
            if not os.path.isdir(d):
                continue
            for f in sorted(os.listdir(d)):
                stem, ext = os.path.splitext(f)
                if ext.lower() in IMG_EXT and not stem.startswith("."):
                    found[p][v][stem] = os.path.join(d, f)
    return found


def fit(im, longest):
    m = max(im.size)
    if m <= longest:
        return im
    s = longest / m
    return im.resize((max(1, round(im.size[0] * s)), max(1, round(im.size[1] * s))), Image.LANCZOS)


def thumb(im, longest):
    return fit(im, longest)


def encode_webp(im, q):
    buf = io.BytesIO()
    im.save(buf, "WEBP", quality=q, method=4)
    return buf.getvalue()


def data_url(b):
    return "data:image/webp;base64," + base64.b64encode(b).decode("ascii")


def align(a, b):
    """Return (a, b, note) for measure(): the larger image Lanczos-resized to the smaller one's grid. Only the diff numbers
    use these copies; the site keeps each picture at its own size (bryce/desktop is a different window, f1-game #15708)."""
    if a.size == b.size:
        return a, b, None
    note = f"size mismatch: default {a.size[0]}x{a.size[1]} vs bryce {b.size[0]}x{b.size[1]}"
    aa, ab = a.size[0] * a.size[1], b.size[0] * b.size[1]
    if aa >= ab:
        a = a.resize(b.size, Image.LANCZOS)
        note += f"; compared with default Lanczos-downscaled to {b.size[0]}x{b.size[1]}"
    else:
        b = b.resize(a.size, Image.LANCZOS)
        note += f"; compared with bryce Lanczos-downscaled to {a.size[0]}x{a.size[1]}"
    ra = a.size[0] / a.size[1]
    return a, b, note


def measure(a, b, thr):
    A = np.asarray(a, dtype=np.int16)
    B = np.asarray(b, dtype=np.int16)
    d = np.abs(A - B)
    return (round(float((d.max(axis=2) > thr).mean() * 100), 2), round(float(d.mean()), 3))


def safe_json(obj):
    """JSON safe to embed inside <script>: no raw '<', '>', '&', U+2028/2029."""
    s = json.dumps(obj, ensure_ascii=False, separators=(",", ":"))
    return (s.replace("<", "\\u003c").replace(">", "\\u003e").replace("&", "\\u0026")
             .replace("\u2028", "\\u2028").replace("\u2029", "\\u2029"))


def build(args):
    t0 = time.time()
    images_dir = os.path.join(args.gallery, "images")
    fmap = json.load(open(args.flowmap))
    nodes = {n["id"]: n for n in fmap["nodes"]}
    order = [n["id"] for n in fmap["nodes"]]
    found = scan(images_dir)
    counts = {p: {v: len(found[p][v]) for v in VPS} for p in PROFILES}

    screens = [s for s in order]
    extra = sorted({s for p in PROFILES + VARIANTS for v in VPS for s in found[p][v]} - set(order))
    screens += extra

    tasks = []  # (screen, vp, kind)
    singles, missing, unreadable = [], [], []
    for s in screens:
        for vp in VPS:
            d_ok = s in found["default"][vp]
            b_ok = s in found["bryce"][vp]
            if d_ok and b_ok:
                tasks.append((s, vp))
            elif d_ok or b_ok:
                singles.append((s, vp, "default" if d_ok else "bryce"))
            elif s not in SOURCE_ONLY and (s in order or s in extra):
                pass
    # missing = mapped, capturable screen/viewport with no image in either profile,
    # only counted where the viewport folder has any captures at all (avoid noise mid-run)
    started_vp = {v: any(found[p][v] for p in PROFILES) for v in VPS}

    def meta(s, vp):
        base = s
        suffix_label = ""
        sub_ord = 0.0
        for suf, lbl, o in (("--expanded--mid", " (Expanded · Mid)", 0.45), ("--expanded--bottom", " (Expanded · Bottom)", 0.50), ("--expanded", " (Expanded)", 0.40), ("--mid", " (Mid)", 0.15), ("--bottom", " (Bottom)", 0.25)):
            if s.endswith(suf):
                base = s[:-len(suf)]
                suffix_label = lbl
                sub_ord = o
                break
        n = nodes.get(s) or nodes.get(base) or {}
        base_label = n.get("label") or base.replace("-", " ").title()
        base_ord = order.index(s) if s in order else (order.index(base) + sub_ord if base in order else len(order) + extra.index(s))
        return {
            "id": f"{s}__{vp}", "screen": s,
            "label": base_label + (suffix_label if s not in nodes else ""),
            "area": n.get("category", "Data, Learn & Extras"),
            "viewport": vp,
            "order": base_ord,
            "bryceShaped": bool(n.get("bryceShaped")),
            "bryceNote": n.get("bryceNotes", "") or "",
        }

    def do_pair(t):
        s, vp = t
        e = meta(s, vp)
        try:
            a = open_stable(found["default"][vp][s])
            b = open_stable(found["bryce"][vp][s])
        except Exception as ex:
            return {"error": f"{e['id']}: {ex}"}
        e["native"] = {"default": list(a.size), "bryce": list(b.size)}
        ma, mb, note = align(a, b)
        e["align"] = note
        e["size"] = list(a.size)  # the stage's shape; each picture's own size is in native
        e["pctChanged"], e["mad"] = measure(ma, mb, args.threshold)
        e["identical"] = e["pctChanged"] == 0
        imgs = {}
        for name, im in (("default", a), ("bryce", b)):
            imgs[name] = encode_webp(fit(im, args.max_dim), args.quality)
            imgs[name + "Thumb"] = encode_webp(thumb(im, args.thumb_dim), args.thumb_quality)
        e["_imgs"] = imgs
        e["bytes"] = {k: len(b) for k, b in imgs.items()}  # #21 storage report tracks the cost of full-res frames
        e["sources"] = {p: os.path.relpath(found[p][vp][s], args.gallery) for p in PROFILES}
        return e

    def do_single(t):
        s, vp, prof = t
        e = meta(s, vp)
        try:
            im = open_stable(found[prof][vp][s])
        except Exception as ex:
            return {"error": f"{e['id']}: {ex}"}
        e["single"] = prof
        e["size"] = list(im.size)
        # singles are listed as thumbnails only (keeps the self-contained file small)
        e["_imgs"] = {prof + "Thumb": encode_webp(thumb(im, args.thumb_dim), args.thumb_quality)}
        if args.singles_full:
            e["_imgs"][prof] = encode_webp(fit(im, args.max_dim), args.quality)
        e["sources"] = {prof: os.path.relpath(found[prof][vp][s], args.gallery)}
        return e

    vtasks = [(s, vp, p) for p in VARIANTS for vp in VPS for s in found[p][vp]]

    def do_variant(t):
        s, vp, prof = t
        try:
            im = open_stable(found[prof][vp][s])
        except Exception as ex:
            return {"error": f"{s}__{vp} {prof}: {ex}"}
        return {"key": f"{s}__{vp}", "prof": prof, "native": list(im.size),
                "_imgs": {prof: encode_webp(fit(im, args.max_dim), args.quality), prof + "Thumb": encode_webp(thumb(im, args.thumb_dim), args.thumb_quality)},
                "source": os.path.relpath(found[prof][vp][s], args.gallery)}

    with ThreadPoolExecutor(max_workers=args.jobs) as ex:
        pres = list(ex.map(do_pair, tasks))
        sres = list(ex.map(do_single, singles))
        vres = list(ex.map(do_variant, vtasks))
    pairs = []
    for r in pres:
        (unreadable if "error" in r else pairs).append(r.get("error", r))
    single_entries = []
    for r in sres:
        (unreadable if "error" in r else single_entries).append(r.get("error", r))
    by_id = {e["id"]: e for e in pairs + single_entries}
    for r in vres:
        if "error" in r:
            unreadable.append(r["error"])
            continue
        e = by_id.get(r["key"])
        if e is None:  # no pair and no single: the variant is the screen's only image here
            s, vp = r["key"].split("__", 1)
            e = meta(s, vp)
            e.update({"single": r["prof"], "size": r["native"], "_imgs": {}, "sources": {}})
            single_entries.append(e)
            by_id[e["id"]] = e
        e["_imgs"].update(r["_imgs"])
        e.setdefault("sources", {})[r["prof"]] = r["source"]
        e.setdefault("native", {})[r["prof"]] = r["native"]
        e.setdefault("variants", []).append(r["prof"])
        e.setdefault("bytes", {}).update({k: len(b) for k, b in r["_imgs"].items()})

    vp_rank = {v: i for i, v in enumerate(VPS)}
    pairs.sort(key=lambda e: (e["order"], vp_rank[e["viewport"]]))
    single_entries.sort(key=lambda e: (e["order"], vp_rank[e["viewport"]]))
    for i, e in enumerate(pairs):
        e["playIndex"] = i

    # Screens known from the flow map but not captured in either profile for a viewport
    # that has captures (only meaningful once a pass is finished).
    for s in order:
        if s in SOURCE_ONLY:
            continue
        for vp in VPS:
            if started_vp[vp] and s not in found["default"][vp] and s not in found["bryce"][vp]:
                missing.append({"screen": s, "viewport": vp})

    changed = [e for e in pairs if not e["identical"]]
    summary = {
        "pairs": len(pairs),
        "pairsByViewport": {v: sum(1 for e in pairs if e["viewport"] == v) for v in VPS},
        "changedPairs": len(changed),
        "identicalPairs": len(pairs) - len(changed),
        "bryceShapedPairs": sum(1 for e in pairs if e["bryceShaped"]),
        "singleProfile": len(single_entries),
        "singlesByProfileViewport": {f"{p}/{v}": sum(1 for e in single_entries if e["single"] == p and e["viewport"] == v)
                                     for p in PROFILES for v in VPS},
        "imagesOnDisk": counts,
        "variantImages": {p: {v: len(found[p][v]) for v in VPS} for p in VARIANTS},
        "alignedPairs": [e["id"] for e in pairs if e["align"]],
        "unreadable": unreadable,
        "sourceOnlyScreens": SOURCE_ONLY,
    }
    now = datetime.datetime.now(datetime.timezone.utc)
    meta_doc = {
        "title": "Apex UI — Default vs Bryce's Settings",
        "generatedAt": now.isoformat(timespec="seconds"),
        "generatedAtPT": format_pacific(now),
        "build": fmap.get("build"), "backend": fmap.get("backend"),
        "bryceSettings": fmap.get("bryceSettings", {}),
        "draft": bool(args.draft),
        "threshold": args.threshold, "maxDim": args.max_dim, "thumbDim": args.thumb_dim, "quality": args.quality,
        "areas": AREAS, "viewports": VPS, "viewportLabel": VP_LABEL, "viewportDesc": VP_DESC,
        "summary": summary,
    }
    return meta_doc, pairs, single_entries, missing, t0


def emit_assets(entries, web_dir, gallery):
    """Write optimized WebP files for linked mode; set relative src paths on entries."""
    for e in entries:
        for key, b in e["_imgs"].items():
            prof = key.replace("Thumb", "")
            kind = "thumb" if key.endswith("Thumb") else "full"
            rel = f"web/{prof}/{e['viewport']}/{e['screen']}{'' if kind == 'full' else '.thumb'}.webp"
            path = os.path.join(gallery, rel)
            os.makedirs(os.path.dirname(path), exist_ok=True)
            with open(path, "wb") as f:
                f.write(b)
            e.setdefault("src", {})[key] = rel


def public_entry(e, linked):
    out = {k: v for k, v in e.items() if not k.startswith("_")}
    if linked:
        out["img"] = e.get("src", {})
    else:
        out["img"] = {k: data_url(b) for k, b in e["_imgs"].items()}
    return out


def snapshot_info(meta):
    """The compare page's view of a snapshot's meta.json (identity, commit link, sibling pages)."""
    fm = meta.get("flow_map") or {}
    sha = meta.get("sha") or ""
    return {
        "id": meta.get("snapshot_id") or meta.get("_dir"),
        "sha": sha, "shortSha": meta.get("short_sha") or sha[:10],
        "repo": meta.get("source_repo") or "brycejmurrin/f1-game",
        "subject": meta.get("commit_subject") or "",
        "commitDatePT": meta.get("commit_date_pt") or "",
        "dateLabel": meta.get("date_label") or "",
        "flowMap": fm.get("html"),
    }


def crumbs_html(snap):
    """Static nav row for a compare page that lives at site/snapshots/<id>/compare/."""
    if not snap:
        return ""
    esc = lambda t: str(t).replace("&", "&amp;").replace("<", "&lt;").replace('"', "&quot;")
    links = ['<a href="../../../">← Archive</a>', '<a href="../../../latest/">Latest</a>']
    if snap.get("flowMap"):
        links.append(f'<a href="../{esc(snap["flowMap"])}">Flow map</a>')
    return "".join(links)


def render(meta_doc, pairs, singles, linked, only_vp=None, snapshot=None):
    """snapshot: snapshot_info(meta.json) when the page is part of the archive (adds nav, title, SHA, triage key)."""
    if only_vp:
        pairs = [p for p in pairs if p["viewport"] == only_vp]
        singles = [p for p in singles if p["viewport"] == only_vp]
        meta_doc = dict(meta_doc)
        meta_doc["onlyViewport"] = only_vp
    data = dict(meta_doc)
    data["linked"] = linked
    data["pairs"] = [public_entry(e, linked) for e in pairs]
    data["singles"] = [public_entry(e, linked) for e in singles]
    return render_data(data, snapshot)


def render_data(data, snapshot=None):
    """HTML for a compare page from its DATA dict (pairs already public). Also used to re-render
    an existing page with the current template (--pack-site), so fixes reach old snapshots."""
    data = dict(data)
    snapshot = snapshot or data.get("snapshot")
    if snapshot:
        data["snapshot"] = snapshot
    only_vp = data.get("onlyViewport")
    title = data["title"] + (f" — {VP_LABEL[only_vp]}" if only_vp else "")
    if snapshot:
        title += " — " + " · ".join(x for x in (snapshot.get("shortSha"), snapshot.get("dateLabel")) if x)
    title += " (draft)" if data.get("draft") else ""
    html = TEMPLATE.replace('<nav class="crumbs" id="crumbs" aria-label="Archive"></nav>',
                            f'<nav class="crumbs" id="crumbs" aria-label="Archive"{"" if snapshot else " hidden"}>{crumbs_html(snapshot)}</nav>')
    html = html.replace("<\\/script>", "</" + "script>")  # EMIT_CLOSE: always emit closing tags unescaped
    html = html.replace("__TITLE__", title.replace("&", "&amp;").replace("<", "&lt;"))
    return html.replace("/*__DATA__*/null", safe_json(data))  # last, so no template edit can touch the data


# ---- content-addressed image store + snapshot retention ----------------------

ASSET_URL_FROM_COMPARE = "../../../assets/"  # site/snapshots/<id>/compare/ -> site/assets/
WEB_REF_RE = re.compile(r'"(web/[^"]+)"')
CAS_REF_RE = re.compile(r'assets/([0-9a-f]{64}\.[A-Za-z0-9]+)"')


def cas_put(store, data, ext=".webp"):
    """Store bytes once under store/<sha256><ext>; return the file name."""
    name = hashlib.sha256(data).hexdigest() + ext
    path = os.path.join(store, name)
    if not os.path.exists(path):
        os.makedirs(store, exist_ok=True)
        tmp = path + ".tmp"
        with open(tmp, "wb") as f:
            f.write(data)
        os.replace(tmp, path)
    return name


def tree_size(d):
    n = b = 0
    for root, _, files in os.walk(d):
        for f in files:
            n += 1
            b += os.path.getsize(os.path.join(root, f))
    return n, b


def snapshots_newest_first(snap_root):
    out = []
    for d in os.listdir(snap_root) if os.path.isdir(snap_root) else []:
        mp = os.path.join(snap_root, d, "meta.json")
        if os.path.isfile(mp):
            with open(mp) as f:
                m = json.load(f)
            out.append((snapshot_sort_key(d, m), d))
    return [d for _, d in sorted(out, reverse=True)]


def pack_snapshot(site, sid):
    """Move snapshots/<sid>/compare/web/** into site/assets and repoint index.html."""
    comp = os.path.join(site, "snapshots", sid, "compare")
    web, idx = os.path.join(comp, "web"), os.path.join(comp, "index.html")
    if not os.path.isdir(web) or not os.path.isfile(idx):
        return 0
    store = os.path.join(site, "assets")
    mapping = {}
    for root, _, files in os.walk(web):
        for f in files:
            p = os.path.join(root, f)
            rel = os.path.relpath(p, comp).replace(os.sep, "/")
            with open(p, "rb") as fh:
                mapping[rel] = cas_put(store, fh.read(), os.path.splitext(f)[1].lower() or ".bin")
    with open(idx, encoding="utf-8") as f:
        html = f.read()
    missing = sorted({m for m in WEB_REF_RE.findall(html) if m not in mapping})
    if missing:
        raise SystemExit(f"pack-site: {idx} references {len(missing)} missing file(s), e.g. {missing[0]}")
    html = WEB_REF_RE.sub(lambda m: '"' + ASSET_URL_FROM_COMPARE + mapping[m.group(1)] + '"', html)
    with open(idx + ".tmp", "w", encoding="utf-8") as f:
        f.write(html)
    os.replace(idx + ".tmp", idx)
    shutil.rmtree(web)
    return len(mapping)


DATA_RE = re.compile(r'(<script id="apex-data" type="application/json">)(.*?)(</script>)', re.S)


def _flow_map_module():
    import importlib.util
    spec = importlib.util.spec_from_file_location("build_flow_map", os.path.join(os.path.dirname(os.path.abspath(__file__)), "build-flow-map.py"))
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


def retemplate_snapshot(site, sid, flow_mod=None):
    """Re-render a snapshot's compare page (and flow-map page) with the current templates and its
    meta.json identity. The page's data (pairs, metrics, image paths) is kept exactly; only the
    template around it changes. Returns the number of pages rewritten."""
    snap_dir = os.path.join(site, "snapshots", sid)
    try:
        with open(os.path.join(snap_dir, "meta.json")) as f:
            meta = json.load(f)
    except (OSError, ValueError):
        return 0
    meta.setdefault("_dir", sid)
    n = 0
    idx = os.path.join(snap_dir, "compare", "index.html")
    if os.path.isfile(idx):
        with open(idx, encoding="utf-8") as f:
            old = f.read()
        m = DATA_RE.search(old)
        if m:
            html = render_data(json.loads(m.group(2)), snapshot_info(meta))
            # keep build-snapshot-diff.py's "What changed" link (injected after the #sub line)
            link = re.search(r"<!--snapshot-diff-->.*?<!--/snapshot-diff-->", old, re.S)
            sub = '<div class="sub" id="sub"></div>'
            if link and sub in html:
                html = html.replace(sub, sub + "\n  " + link.group(0), 1)
            with open(idx + ".tmp", "w", encoding="utf-8") as f:
                f.write(html)
            os.replace(idx + ".tmp", idx)
            n += 1
    fm = os.path.join(snap_dir, "flow-map")
    paths = {ext: os.path.join(fm, f"ui-flow-map.{ext}") for ext in ("html", "json", "svg")}
    if flow_mod and all(os.path.isfile(p) for p in paths.values()):
        with open(paths["json"], encoding="utf-8") as f:
            fdata = json.load(f)
        with open(paths["svg"], encoding="utf-8") as f:
            svg = f.read()
        with open(paths["html"] + ".tmp", "w", encoding="utf-8") as f:
            f.write(flow_mod.render_html(fdata, svg, nav=True))
        os.replace(paths["html"] + ".tmp", paths["html"])
        n += 1
    return n


GC_TEXT_EXT = (".html", ".json", ".js", ".css", ".svg", ".mmd", ".txt")  # prune_snapshots.py TEXT_EXT
GC_REF_RE = re.compile(r"\b([0-9a-f]{64}\.[A-Za-z0-9]+)\b")              # prune_snapshots.py ASSET_RE


def gc_assets(site, kept):
    """Delete site/assets files no text file of the site references. Every page and JSON outside assets/
    counts (compare, changes, lint thumbnails, digest sheets, dom/index.json, latest/), the same rule as
    prune_snapshots.py; snapshots not in `kept` are already removed from disk by the caller."""
    store = os.path.join(site, "assets")
    if not os.path.isdir(store):
        return 0
    snaps = os.path.join(site, "snapshots")
    skip = {os.path.abspath(store)} | {os.path.abspath(os.path.join(snaps, d)) for d in
                                        (os.listdir(snaps) if os.path.isdir(snaps) else []) if d not in set(kept)}
    live = set()
    for root, dirs, files in os.walk(site):
        dirs[:] = [d for d in dirs if os.path.abspath(os.path.join(root, d)) not in skip]
        for n in files:
            if n.lower().endswith(GC_TEXT_EXT):
                with open(os.path.join(root, n), encoding="utf-8", errors="replace") as f:
                    live.update(GC_REF_RE.findall(f.read()))
    dropped = 0
    for name in os.listdir(store):
        if name not in live:
            os.remove(os.path.join(store, name))
            dropped += 1
    return dropped


def pack_site(site, keep, budget_mb):
    keep = max(1, keep)
    files_before, bytes_before = tree_size(site)
    snaps = snapshots_newest_first(os.path.join(site, "snapshots"))
    kept, pruned = snaps[:keep], snaps[keep:]
    for sid in pruned:
        shutil.rmtree(os.path.join(site, "snapshots", sid))
    moved = sum(pack_snapshot(site, sid) for sid in kept)
    flow_mod = _flow_map_module()
    retemplated = sum(retemplate_snapshot(site, sid, flow_mod) for sid in kept)
    gc = gc_assets(site, kept)
    budget = budget_mb * 1048576
    while tree_size(site)[1] > budget and len(kept) > 1:
        sid = kept.pop()
        shutil.rmtree(os.path.join(site, "snapshots", sid))
        pruned.append(sid)
        gc += gc_assets(site, kept)
    files_after, bytes_after = tree_size(site)
    n_assets = len(os.listdir(os.path.join(site, "assets"))) if os.path.isdir(os.path.join(site, "assets")) else 0
    return {
        "site": site, "keep": keep, "budgetMiB": budget_mb,
        "snapshotsKept": kept, "snapshotsPruned": pruned,
        "imageRefsPacked": moved, "pagesRetemplated": retemplated, "uniqueAssets": n_assets, "assetsCollected": gc,
        "filesBefore": files_before, "filesAfter": files_after,
        "bytesBefore": bytes_before, "bytesAfter": bytes_after,
        "MiBBefore": round(bytes_before / 1048576, 2), "MiBAfter": round(bytes_after / 1048576, 2),
    }


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--gallery", default=GALLERY)
    ap.add_argument("--flowmap", default=FLOWMAP)
    ap.add_argument("--mode", choices=["self-contained", "linked", "per-viewport", "all"], default="self-contained")
    ap.add_argument("--out", default=None, help="output .html (self-contained) or directory base name")
    ap.add_argument("--manifest", default=None, help="manifest json path")
    ap.add_argument("--linked-dir", default=None, help="directory for linked index.html (default <gallery>/linked)")
    ap.add_argument("--max-dim", type=int, default=2560,
                    help="longest edge of full frames (default 2560: the native @3x phone captures, 2556 px, are kept as is)")
    ap.add_argument("--quality", type=int, default=78)
    ap.add_argument("--thumb-dim", type=int, default=360, help="thumbnail longest edge (shown at 120 CSS px: 360 = @3x)")
    ap.add_argument("--thumb-quality", type=int, default=60)
    ap.add_argument("--threshold", type=int, default=30)
    ap.add_argument("--jobs", type=int, default=os.cpu_count() or 4)
    ap.add_argument("--singles-full", action="store_true", help="also embed full-size frames for single-profile screens (default: thumbnails only)")
    ap.add_argument("--draft", action="store_true", help="mark output as draft; default names *-draft.*")
    ap.add_argument("--asset-store", default=None, help="linked mode: write images once to DIR/<sha256>.webp")
    ap.add_argument("--asset-url", default="../../../assets/", help="linked mode: img path prefix for --asset-store files")
    ap.add_argument("--pack-site", default=None, metavar="SITE", help="pack + prune an archive site dir, then exit (see above)")
    ap.add_argument("--keep", type=int, default=40, help="--pack-site: newest snapshots to keep (default 40)")
    ap.add_argument("--budget-mb", type=float, default=900, help="--pack-site: max SITE size in MiB (default 900; Pages limit is 1 GB)")
    args = ap.parse_args()

    if args.pack_site:
        report = pack_site(args.pack_site, args.keep, args.budget_mb)
        print(json.dumps(report, indent=1))
        if report["bytesAfter"] > args.budget_mb * 1048576:
            sys.exit("pack-site: %s still exceeds %s MiB with one snapshot" % (args.pack_site, args.budget_mb))
        return
    if Image is None:
        sys.exit("build needs Pillow and numpy (pip install pillow numpy)")

    meta_doc, pairs, singles, missing, t0 = build(args)
    g = args.gallery
    suffix = "-draft" if args.draft else ""
    outputs = []

    def write(path, text):
        with open(path, "w", encoding="utf-8") as f:
            f.write(text)
        outputs.append((path, os.path.getsize(path)))

    modes = ["self-contained", "linked", "per-viewport"] if args.mode == "all" else [args.mode]
    linked_needed = "linked" in modes
    if linked_needed:
        ldir = args.linked_dir or os.path.join(g, "linked" + suffix)
        os.makedirs(ldir, exist_ok=True)
        # assets live next to linked index.html
        for e in pairs + singles:
            for key, b in e["_imgs"].items():
                prof = key.replace("Thumb", "")
                if args.asset_store:
                    rel = args.asset_url + cas_put(args.asset_store, b)
                else:
                    rel = f"web/{prof}/{e['viewport']}/{e['screen']}{'.thumb' if key.endswith('Thumb') else ''}.webp"
                    p = os.path.join(ldir, rel)
                    os.makedirs(os.path.dirname(p), exist_ok=True)
                    with open(p, "wb") as f:
                        f.write(b)
                e.setdefault("src", {})[key] = rel
        write(os.path.join(ldir, "index.html"), render(meta_doc, pairs, singles, True))
    if "self-contained" in modes:
        out = args.out or os.path.join(g, f"apex-ui-compare{suffix}.html")
        write(out, render(meta_doc, pairs, singles, False))
    if "per-viewport" in modes:
        base = args.out if (args.out and args.mode == "per-viewport" and os.path.isdir(args.out)) else g
        for vp in VPS:
            if any(p["viewport"] == vp for p in pairs + singles):
                write(os.path.join(base, f"apex-ui-compare-{vp}{suffix}.html"), render(meta_doc, pairs, singles, False, vp))

    manifest = dict(meta_doc)
    manifest["missingBothProfiles"] = missing
    manifest["pairs"] = [{k: v for k, v in e.items() if not k.startswith("_")} for e in pairs]
    manifest["singles"] = [{k: v for k, v in e.items() if not k.startswith("_")} for e in singles]
    mpath = args.manifest or os.path.join(g, f"manifest{suffix}.json")
    with open(mpath, "w") as f:
        json.dump(manifest, f, indent=1, ensure_ascii=False)
    outputs.append((mpath, os.path.getsize(mpath)))

    top = sorted(pairs, key=lambda e: (-e["pctChanged"], -e["mad"]))[:10]
    report = {
        "summary": meta_doc["summary"],
        "outputs": [{"path": p, "bytes": b, "MB": round(b / 1048576, 2)} for p, b in outputs],
        "topChanged": [{"id": e["id"], "label": e["label"], "pctChanged": e["pctChanged"], "mad": e["mad"],
                        "bryceShaped": e["bryceShaped"]} for e in top],
        "elapsedSec": round(time.time() - t0, 1),
    }
    print(json.dumps(report, indent=1))


TEMPLATE = r"""<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="color-scheme" content="dark light">
<title>__TITLE__</title>
<script>
(function(){try{var t=localStorage.getItem("apexArchiveTheme")||localStorage.getItem("apexCompareTheme");if(t==="light"||t==="dark"){document.documentElement.setAttribute("data-theme",t);}}catch(e){}})();
<\/script>
<style>
:root{color-scheme:dark light;
 --bg:light-dark(#f4f4f6,#0b0b0d); --panel:light-dark(#ffffff,#151518); --panel2:light-dark(#ececf0,#1e1e23);
 --text:light-dark(#141417,#f2f2f4); --muted:light-dark(#5b5b66,#a0a0aa); --line:light-dark(#d6d6dc,#2c2c33);
 --ember:#e10600; --ember2:#ff3b30; --stage:#0a0a0c; --ok:#1f9d55; --bug:#e10600; --note:#d99000;
 --mono:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;}
:root[data-theme="dark"]{color-scheme:dark}
:root[data-theme="light"]{color-scheme:light}
*{box-sizing:border-box}
html{-webkit-text-size-adjust:100%}
body{margin:0;background:var(--bg);color:var(--text);font:15px/1.4 -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,Helvetica,Arial,sans-serif;
 padding:env(safe-area-inset-top) env(safe-area-inset-right) env(safe-area-inset-bottom) env(safe-area-inset-left);}
button,select,input{font:inherit;color:inherit}
button{min-height:44px;min-width:44px;border:1px solid var(--line);background:var(--panel2);border-radius:10px;padding:6px 12px;cursor:pointer;
 -webkit-user-select:none;user-select:none;-webkit-tap-highlight-color:transparent;touch-action:manipulation}
button:hover{border-color:var(--muted)}
button[aria-pressed="true"],button[aria-selected="true"],button.on{background:var(--ember);border-color:var(--ember);color:#fff}
button:focus-visible,select:focus-visible,input:focus-visible,a:focus-visible,summary:focus-visible{outline:3px solid var(--ember2);outline-offset:2px}
select{min-height:44px;border:1px solid var(--line);background:var(--panel2);border-radius:10px;padding:6px 10px;max-width:100%}
.mono,.metric{font-family:var(--mono);font-variant-numeric:tabular-nums}
header.top{padding:12px 14px 6px;display:flex;flex-wrap:wrap;gap:8px 14px;align-items:center}
header.top h1{font-size:clamp(1.05rem,2.4vw,1.45rem);margin:0;flex:1 1 auto}
.sub{color:var(--muted);font-size:.85rem;width:100%}
.sub a{color:inherit}
.crumbs{display:flex;flex-wrap:wrap;gap:6px;width:100%}.crumbs[hidden]{display:none}
.crumbs a{display:inline-flex;align-items:center;min-height:44px;padding:6px 12px;border-radius:10px;background:var(--panel2);color:var(--text);text-decoration:none;border:1px solid var(--line);font-size:.9rem}
.summary{display:flex;flex-wrap:wrap;gap:6px;width:100%}
/* Stats and filters fold on phones so the first screen reaches an image (#129 W14); open on wide screens. */
details.fold{width:100%}
details.fold>summary{min-height:44px;display:flex;align-items:center;gap:6px;cursor:pointer;color:var(--muted);font-size:.9rem}
details.fold[open]>summary{margin-bottom:6px}
.filtrows{display:flex;flex-direction:column;gap:8px}
@media (max-width:700px){header.top{padding-top:8px;gap:4px 8px}header.top .crumbs{width:auto;flex:1 1 0;min-width:0}
 header.top #themeBtn{order:1}header.top #themeBtn .tl{display:none}
 header.top h1{flex-basis:100%;order:2;font-size:1rem}
 header.top .sub{order:3;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;font-size:.78rem}
 header.top>a.chip{order:4;margin:0!important}header.top details.fold{order:5}
 .controls{padding:4px 14px;gap:4px}.controls .row{flex-wrap:nowrap;overflow-x:auto;scrollbar-width:none}
 .controls .row .seg{flex-wrap:nowrap}.controls .row select{flex:1 1 auto;min-width:0}
 .controls .row button{white-space:nowrap;padding:6px 10px}.controls>.row>.lbl{display:none}
 .controls .filtrows .row{flex-wrap:wrap}.controls .filtrows .row .seg{flex-wrap:wrap}
 main{padding-top:4px}.pairhead{margin:2px 0 4px}}
.chip{font-size:.8rem;border:1px solid var(--line);border-radius:999px;padding:3px 10px;background:var(--panel)}
.chip b{font-family:var(--mono);font-variant-numeric:tabular-nums}
.draft{background:#d99000;color:#000;border-radius:6px;padding:2px 8px;font-weight:700;font-size:.8rem}
.controls{background:var(--bg);border-bottom:1px solid var(--line);padding:8px 14px;display:flex;flex-direction:column;gap:8px;z-index:20}
@media (min-width:1024px) and (min-height:600px) and (pointer:fine){.controls{position:sticky;top:0}}
.row{display:flex;flex-wrap:wrap;gap:6px;align-items:center}
.row .lbl{font-size:.78rem;color:var(--muted);text-transform:uppercase;letter-spacing:.04em;margin-right:2px}
.seg{display:inline-flex;flex-wrap:wrap;gap:4px}
.seg button{border-radius:10px}
main{padding:10px 14px 24px;max-width:1800px;margin:0 auto}
.pairhead{display:flex;flex-wrap:wrap;gap:6px 12px;align-items:baseline;margin:4px 0 8px}
.pairhead h2{margin:0;font-size:clamp(1rem,2.2vw,1.3rem)}
.badge{font-size:.75rem;border-radius:6px;padding:2px 7px;border:1px solid var(--line);background:var(--panel)}
.badge.shaped{background:var(--ember);border-color:var(--ember);color:#fff;font-weight:700}
.badge.stale{border-style:dashed;font-weight:700}
.lost{margin:4px 0 10px;padding:8px 12px;border:2px dashed var(--ember);border-radius:10px;font-size:.88rem;overflow-wrap:anywhere}
.lost summary{cursor:pointer;font-weight:700;min-height:28px}.lost ul{margin:6px 0 0;padding-left:18px}
.note{width:100%;font-size:.86rem;color:var(--muted);border-left:3px solid var(--ember);padding-left:8px}
.metrics{display:flex;flex-wrap:wrap;gap:6px 14px;font-size:.9rem}
.stagewrap{display:flex;justify-content:center}
.stage{position:relative;z-index:0;isolation:isolate;background:var(--stage);border-radius:12px;overflow:hidden;border:1px solid var(--line);
 width:min(100%, calc(var(--ar,0.4613) * var(--maxh,78dvh)));aspect-ratio:var(--ar,0.4613);--maxh:78dvh;
 touch-action:pan-y pinch-zoom;user-select:none;-webkit-user-select:none}
.stage.slide{cursor:ew-resize}
.stage img.lay,.stage canvas.diff{position:absolute;inset:0;width:100%;height:100%;object-fit:contain;display:block;pointer-events:none}
.stage .clipB{position:absolute;inset:0;clip-path:inset(0 0 0 var(--split,50%));-webkit-clip-path:inset(0 0 0 var(--split,50%))}
.stage img.lay,.stage .handle{-webkit-touch-callout:none;-webkit-user-select:none;user-select:none}
/* Vertical page pan and pinch-zoom stay with the browser; a horizontal drag moves the wipe (see the touch handler). */
.stage *{touch-action:pan-y pinch-zoom}
.stage canvas.diff{z-index:4;opacity:0;transition:opacity .15s}
.stage.diffon canvas.diff{opacity:1}
.divider{position:absolute;top:0;bottom:0;left:var(--split,50%);width:2px;margin-left:-1px;background:#fff;box-shadow:0 0 0 1px rgba(0,0,0,.45);z-index:6;display:none;pointer-events:none}
.handle{position:absolute;top:50%;left:50%;transform:translate(-50%,-50%);width:44px;height:44px;border-radius:50%;background:#fff;color:#111;
 display:flex;align-items:center;justify-content:center;font-weight:800;box-shadow:0 2px 10px rgba(0,0,0,.5);font-size:15px}
.stage.slide .divider{display:block}
.corner{position:absolute;z-index:7;top:8px;padding:3px 8px;border-radius:6px;font-size:.75rem;font-weight:700;letter-spacing:.03em;background:rgba(0,0,0,.62);color:#fff;pointer-events:none}
.corner.l{left:8px}.corner.r{right:8px}
.corner.bryce{background:rgba(225,6,0,.85)}
.sbs{display:none;gap:8px;width:100%;position:relative;z-index:0;isolation:isolate}
.sbs figure{margin:0;position:relative;flex:1 1 0;min-width:0;background:var(--stage);border:1px solid var(--line);border-radius:12px;overflow:hidden}
.sbs img{display:block;width:100%;height:auto}
.sbs figcaption{position:absolute;top:8px;left:8px;padding:3px 8px;border-radius:6px;font-size:.75rem;font-weight:700;background:rgba(0,0,0,.62);color:#fff}
.sbs figure.b figcaption{background:rgba(225,6,0,.85)}
.sbs canvas{position:absolute;inset:0;width:100%;height:100%;opacity:0;pointer-events:none}
.sbs.diffon canvas{opacity:1}
body.mode-sbs .stage{display:none}
body.mode-sbs .sbs{display:flex}
@media (max-width:700px) and (orientation:portrait){body.mode-sbs .sbs{flex-direction:column}}
.modebar{display:flex;flex-wrap:wrap;gap:8px;align-items:center;margin:10px 0 4px}
.modebar .grp{display:flex;flex-wrap:wrap;gap:6px;align-items:center}
.modebar[hidden],.grp[hidden],.stagewrap[hidden]{display:none}
input[type=range]{-webkit-appearance:none;appearance:none;height:44px;background:transparent;flex:1 1 180px;min-width:140px;max-width:520px;margin:0}
input[type=range]::-webkit-slider-runnable-track{height:6px;border-radius:3px;background:var(--line)}
input[type=range]::-webkit-slider-thumb{-webkit-appearance:none;appearance:none;width:30px;height:30px;border-radius:50%;background:var(--ember);margin-top:-12px;border:3px solid #fff}
input[type=range]::-moz-range-track{height:6px;border-radius:3px;background:var(--line)}
input[type=range]::-moz-range-thumb{width:26px;height:26px;border-radius:50%;background:var(--ember);border:3px solid #fff}
.val{min-width:4.5ch;text-align:right}
.nav{display:flex;flex-wrap:wrap;gap:6px;align-items:center;margin:8px 0}
.nav .pos{font-family:var(--mono);font-variant-numeric:tabular-nums;color:var(--muted)}
.strip{display:flex;gap:8px;overflow-x:auto;padding:6px 2px 10px;scroll-snap-type:x proximity;-webkit-overflow-scrolling:touch}
.thumb{flex:0 0 auto;position:relative;padding:0;border-radius:10px;overflow:hidden;width:96px;height:auto;min-height:44px;background:var(--stage);
 content-visibility:auto;contain-intrinsic-size:auto 96px auto 150px;scroll-snap-align:start;display:flex;flex-direction:column}
.thumb img{display:block;width:96px;height:120px;object-fit:contain;background:var(--stage)}
.thumb .cap{font-size:.68rem;line-height:1.15;padding:3px 4px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:96px;background:var(--panel)}
.thumb .pct{position:absolute;top:4px;right:4px;font-family:var(--mono);font-variant-numeric:tabular-nums;font-size:.68rem;background:rgba(0,0,0,.7);color:#fff;border-radius:5px;padding:1px 5px}
.thumb .pct.hot{background:var(--ember)}
.thumb .vp{position:absolute;top:4px;left:4px;font-size:.62rem;background:rgba(0,0,0,.7);color:#fff;border-radius:5px;padding:1px 4px}
.thumb[aria-current="true"]{outline:3px solid var(--ember2);outline-offset:-1px}
.thumb.shaped .cap{border-bottom:3px solid var(--ember)}
.triage{display:flex;flex-wrap:wrap;gap:6px;align-items:center;margin:8px 0;padding:8px;border:1px solid var(--line);border-radius:12px;background:var(--panel)}
.triage textarea,.triage input[type=text]{flex:1 1 220px;min-height:44px;border:1px solid var(--line);border-radius:10px;background:var(--panel2);padding:8px}
.triage button[data-t="ok"][aria-pressed="true"]{background:var(--ok);border-color:var(--ok)}
.triage button[data-t="note"][aria-pressed="true"]{background:var(--note);border-color:var(--note);color:#000}
#exportBox{width:100%;min-height:120px;font-family:var(--mono);font-size:.8rem;background:var(--panel2);border:1px solid var(--line);border-radius:10px;padding:8px}
details.other{margin-top:14px;border:1px solid var(--line);border-radius:12px;padding:6px 10px;background:var(--panel)}
details.other summary{min-height:44px;display:flex;align-items:center;cursor:pointer}
.singles{display:grid;grid-template-columns:repeat(auto-fill,minmax(120px,1fr));gap:8px}
.singles figure{margin:0;font-size:.75rem}
.singles img{width:100%;height:auto;border-radius:8px;background:var(--stage);content-visibility:auto}
.kbd{font-family:var(--mono);font-size:.78rem;color:var(--muted)}
.empty{padding:30px;text-align:center;color:var(--muted)}
.toast{position:fixed;left:50%;bottom:calc(16px + env(safe-area-inset-bottom));transform:translateX(-50%);background:var(--text);color:var(--bg);padding:8px 14px;border-radius:10px;z-index:20;opacity:0;transition:opacity .2s;pointer-events:none}
.toast.show{opacity:1}
@media (prefers-reduced-motion:reduce){*{transition:none!important;animation:none!important}}
@media (orientation:landscape) and (max-height:500px){.stage{--maxh:86dvh}}
</style>
</head>
<body class="mode-slide">
<header class="top">
  <nav class="crumbs" id="crumbs" aria-label="Archive"></nav>
  <h1 id="ttl">Apex UI — Default vs Bryce's Settings</h1>
  <button id="themeBtn" type="button" aria-label="Toggle light/dark theme" title="Theme (T)">◐<span class="tl"> Theme</span></button>
  <div class="sub" id="sub"></div>
  <details class="fold stats" id="statsBox"><summary id="statsSum">Stats</summary><div class="summary" id="summary"></div></details>
</header>
<div class="controls" id="controls">
  <details class="fold filt" id="filtBox"><summary id="filtSum">Filters</summary><div class="filtrows">
  <div class="row"><span class="lbl">Viewport</span><div class="seg" id="vpPills" role="group" aria-label="Viewport filter"></div>
    <span class="lbl">Sort</span><div class="seg" id="sortSeg" role="group" aria-label="Sort">
      <button type="button" data-sort="play" aria-pressed="true">Play order</button><button type="button" data-sort="changed" aria-pressed="false">Most changed</button></div></div>
  <div class="row"><span class="lbl">Area</span><div class="seg" id="areaPills" role="group" aria-label="Area filter"></div></div>
  </div></details>
  <div class="row"><span class="lbl">Mode</span><div class="seg" id="modeSeg" role="group" aria-label="Comparison mode">
      <button type="button" data-mode="slide" aria-pressed="true">1 · Slide</button><button type="button" data-mode="fade" aria-pressed="false">2 · Fade</button>
      <button type="button" data-mode="flip" aria-pressed="false">3 · Flip</button><button type="button" data-mode="sbs" aria-pressed="false">4 · Side by side</button></div>
    <button type="button" id="diffBtn" aria-pressed="false" title="Diff lens (D)">Diff lens</button></div>
  <div class="row"><label class="lbl" for="screenSel">Screen</label><select id="screenSel" aria-label="Screen selector"></select>
    <button type="button" id="prevBtn" aria-label="Previous pair">‹ Prev</button><button type="button" id="nextBtn" aria-label="Next pair">Next ›</button>
    <span class="pos mono" id="pos"></span></div>
</div>
<main>
  <details class="lost" id="lost" hidden></details>
  <div class="pairhead" id="pairhead"></div>
  <div class="stagewrap">
    <div class="stage slide" id="stage" role="img" aria-label="Comparison frame">
      <img class="lay" id="imgA" alt="Default" draggable="false">
      <div class="clipB" id="clipB"><img class="lay" id="imgB" alt="Bryce's Settings" draggable="false"></div>
      <canvas class="diff" id="diffCv" aria-hidden="true"></canvas>
      <div class="divider" id="divider"><div class="handle" aria-hidden="true">&lt; &gt;</div></div>
      <span class="corner l" id="badgeL">Default</span><span class="corner r" id="badgeR">Bryce</span>
    </div>
    <div class="sbs" id="sbs">
      <figure><img id="sbsA" alt="Default"><canvas id="sbsDiffA" aria-hidden="true"></canvas><figcaption>Default</figcaption></figure>
      <figure class="b"><img id="sbsB" alt="Bryce's Settings"><canvas id="sbsDiffB" aria-hidden="true"></canvas><figcaption>Bryce</figcaption></figure>
    </div>
  </div>
  <div class="empty" id="empty" hidden>No pairs match these filters.</div>
  <div class="modebar" id="slideBar"><div class="grp"><label for="slideRange">Wipe</label>
      <input type="range" id="slideRange" min="0" max="100" value="50" step="1" aria-label="Slide divider position, percent showing Default from the left">
      <span class="val mono" id="slideVal">50%</span></div>
    <div class="grp" id="slideSnaps"></div></div>
  <div class="modebar" id="fadeBar" hidden><div class="grp"><label for="fadeRange">Bryce opacity</label>
      <input type="range" id="fadeRange" min="0" max="100" value="50" step="1" aria-label="Fade: Bryce opacity percent">
      <span class="val mono" id="fadeVal">50%</span></div>
    <div class="grp"><button type="button" data-fade="0">Default</button><button type="button" data-fade="50">50%</button><button type="button" data-fade="100">Bryce</button></div></div>
  <div class="modebar" id="flipBar" hidden><div class="grp"><button type="button" id="flipBtn">Flip A/B (Space)</button>
      <button type="button" id="autoBtn" aria-pressed="false">Auto-blink 1 Hz</button><span class="mono" id="flipState">Showing Default</span></div>
    <div class="grp kbd">Tap the frame, press Space, or use the button.</div></div>
  <div class="modebar" id="sbsBar" hidden><div class="grp kbd">Side by side — stacked on portrait phones.</div></div>
  <div class="triage" id="triage">
    <span class="lbl">QA</span>
    <button type="button" data-t="ok" aria-pressed="false">OK</button>
    <button type="button" data-t="bug" aria-pressed="false">Bug</button>
    <button type="button" data-t="note" aria-pressed="false">Note</button>
    <input type="text" id="triageNote" placeholder="Note for this screen…" aria-label="QA note">
    <button type="button" id="copyBugs">Copy Markdown bug list</button>
    <span class="mono" id="triageCount"></span>
    <textarea id="exportBox" hidden aria-label="Markdown bug list" readonly></textarea>
  </div>
  <div class="strip" id="strip" role="list" aria-label="Thumbnail strip"></div>
  <details class="other" id="singlesBox"><summary id="singlesSummary">Single-profile screens</summary><div id="singlesList" class="singles"></div></details>
  <p class="kbd">Shortcuts: ←/→ pairs · 1–4 modes · Space flip · D diff lens · T theme. Deep link: #pair=…&amp;mode=…</p>
</main>
<div class="toast" id="toast" role="status" aria-live="polite"></div>
<script id="apex-data" type="application/json">/*__DATA__*/null</script>
<script>
(function(){
"use strict";
var DATA = JSON.parse(document.getElementById("apex-data").textContent);
var $ = function(id){return document.getElementById(id);};
var MODES = ["slide","fade","flip","sbs"];
var VPS = DATA.viewports || ["portrait","landscape","desktop","ipadportrait","ipadlandscape"];
var VPL = DATA.viewportLabel || {portrait:"Portrait",landscape:"Landscape",desktop:"Desktop",ipadportrait:"iPad portrait",ipadlandscape:"iPad landscape"};
var pairs = DATA.pairs || [], singles = DATA.singles || [];
var byId = {}; pairs.forEach(function(p,i){p._i=i; byId[p.id]=p;});
var state = {vp:"all", area:"all", sort:"play", mode:"slide", diff:false, cur:null, split:50, fade:50, flipB:false, auto:false};
var SNAP = DATA.snapshot || null;
/* QA marks are per snapshot: pair ids repeat across snapshots, and many snapshots share a build number (or none). */
var LS_T = "apexCompareTriage:" + ((SNAP && SNAP.id) || DATA.build || "");
(function(){ try{  /* one-time copy of marks saved under the old build key */
  if(!SNAP || !SNAP.id || DATA.build==null || localStorage.getItem(LS_T)!=null) return;
  var old=localStorage.getItem("apexCompareTriage:"+DATA.build); if(old) localStorage.setItem(LS_T, old);
}catch(e){} })();

function store(k,v){try{if(v===undefined)return localStorage.getItem(k);localStorage.setItem(k,v);}catch(e){return null;}}
function toast(msg){var t=$("toast");t.textContent=msg;t.classList.add("show");clearTimeout(toast._t);toast._t=setTimeout(function(){t.classList.remove("show");},1800);}
function esc(s){return String(s==null?"":s).replace(/[&<>"']/g,function(c){return {"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c];});}
function fmtPct(x){return (x==null?"–":(x>=10?x.toFixed(1):x.toFixed(2))+"%");}

/* ---------- GSAP (optional, guarded, reduced-motion aware) ---------- */
var motionOK = !(window.matchMedia && matchMedia("(prefers-reduced-motion: reduce)").matches);
function animIn(el){
  if(!motionOK || typeof gsap === "undefined" || !el) return;
  try{
    if (gsap.matchMedia){ var mm = gsap.matchMedia(); mm.add("(prefers-reduced-motion: no-preference)", function(){ gsap.fromTo(el,{opacity:0.35},{opacity:1,duration:0.22,ease:"power1.out",clearProps:"opacity"}); }); }
    else gsap.fromTo(el,{opacity:0.35},{opacity:1,duration:0.22,clearProps:"opacity"});
  }catch(e){}
}

/* ---------- theme ---------- */
function curTheme(){var t=document.documentElement.getAttribute("data-theme");if(t)return t;return (window.matchMedia&&matchMedia("(prefers-color-scheme: light)").matches)?"light":"dark";}
function toggleTheme(){var n=curTheme()==="dark"?"light":"dark";document.documentElement.setAttribute("data-theme",n);store("apexArchiveTheme",n);}
$("themeBtn").addEventListener("click",toggleTheme);

/* ---------- cells not shot at this build (publish.py capture.degraded) ---------- */
(function(){
  var L=DATA.degraded||[], box=$("lost"); if(!L.length) return;
  var old=L.filter(function(c){return c.state==="carried";}).length, gone=L.length-old;
  box.innerHTML='<summary>'+esc(L.length+" cell"+(L.length===1?"":"s")+" not shot at this build: "+old+" show an older image, "+gone+" missing")+'</summary><ul>'
    +L.map(function(c){return '<li><b>'+esc(c.screen)+'</b> '+esc(c.profile+" / "+(VPL[c.form]||c.form)+": "+(c.state==="carried"?"older image, from "+c.from:"no image")
      +(c.in_a_row>1?" ("+c.in_a_row+" snapshots in a row)":"")+". "+(c.reason||""))+'</li>';}).join("")+'</ul>';
  box.hidden=false;
})();
/* ---------- header ---------- */
(function(){
  var s = DATA.summary||{};
  if(DATA.draft){var d=document.createElement("span");d.className="draft";d.textContent="DRAFT";$("ttl").appendChild(document.createTextNode(" "));$("ttl").appendChild(d);}
  var sub=$("sub"), bits=[];
  if(DATA.build!=null && (!SNAP || String(DATA.build)!==SNAP.shortSha)) bits.push("Build " + DATA.build);
  if(SNAP && SNAP.sha){
    sub.appendChild(document.createTextNode((bits.length? bits.join(" · ")+" · ":"") + "f1-game "));
    var a=document.createElement("a"); a.href="https://github.com/"+(SNAP.repo||"brycejmurrin/f1-game")+"/commit/"+SNAP.sha; a.className="mono";
    a.textContent=SNAP.shortSha+" ↗"; a.title=SNAP.subject||SNAP.sha; a.target="_blank"; a.rel="noopener"; sub.appendChild(a);
    bits=[]; if(SNAP.commitDatePT) bits.push("committed " + SNAP.commitDatePT);
  } else if(!bits.length) bits.push("Build ?");
  bits.push(DATA.backend||""); bits.push("generated " + (DATA.generatedAtPT||""));
  if(DATA.onlyViewport) bits.push(VPL[DATA.onlyViewport] + " only");
  sub.appendChild(document.createTextNode((sub.childNodes.length? " · ":"") + bits.filter(Boolean).join(" · ")));
  var bs = DATA.bryceSettings||{}; var bsTxt = Object.keys(bs).map(function(k){return k+"="+bs[k];}).join(", ");
  /* "Changed" here meant Default vs Bryce differ, not "changed since the last snapshot" (that is the changes page). */
  var chips = [
    ["Matched pairs", s.pairs], ["Default vs Bryce differ", s.changedPairs+" pairs"], ["Identical", s.identicalPairs],
    ["Bryce-shaped pairs", s.bryceShapedPairs], ["Single-profile", s.singleProfile]
  ];
  var h = chips.map(function(c){return '<span class="chip">'+esc(c[0])+' <b>'+esc(c[1])+'</b></span>';}).join("");
  var pbv = s.pairsByViewport||{};
  h += '<span class="chip">Pairs by viewport <b>'+VPS.map(function(v){return VPL[v]+" "+(pbv[v]||0);}).join(" · ")+'</b></span>';
  if(s.alignedPairs && s.alignedPairs.length) h += '<span class="chip">Lanczos-aligned <b>'+s.alignedPairs.length+'</b></span>';
  if(bsTxt) h += '<span class="chip" title="Bryce settings">Bryce: '+esc(bsTxt)+'</span>';
  h += '<span class="chip">Differ = max channel diff &gt; '+esc(DATA.threshold||30)+'</span>';
  $("summary").innerHTML = h;
  $("statsSum").textContent = "Stats · "+(s.pairs||0)+" pairs, Default vs Bryce differ in "+(s.changedPairs||0);
  var wide=false; try{ wide=matchMedia("(min-width:701px)").matches; }catch(e){}
  if(wide){ $("statsBox").open=true; $("filtBox").open=true; }
})();

/* ---------- filters ---------- */
function pill(parent, label, val, attr, pressed){var b=document.createElement("button");b.type="button";b.textContent=label;b.setAttribute(attr,val);b.setAttribute("aria-pressed",pressed?"true":"false");parent.appendChild(b);return b;}
(function(){
  /* A pill only for values some pair has: a 0-pair pill would only lead to "No pairs match". */
  var has=function(f){return pairs.some(f);};
  var v=$("vpPills"); pill(v,"All","all","data-vp",true);
  VPS.forEach(function(x){ if((!DATA.onlyViewport || DATA.onlyViewport===x) && has(function(p){return p.viewport===x;})) pill(v,VPL[x],x,"data-vp",false); });
  var a=$("areaPills"); pill(a,"All areas","all","data-area",true);
  (DATA.areas||[]).forEach(function(x){ if(has(function(p){return p.area===x;})) pill(a,x,x,"data-area",false);});
  pairs.forEach(function(p){ if(p.area && (DATA.areas||[]).indexOf(p.area)<0 && !a.querySelector('[data-area="'+CSS.escape(p.area)+'"]')) pill(a,p.area,p.area,"data-area",false); });
  if(has(function(p){return p.bryceShaped;})) pill(a,"Bryce-shaped","__shaped","data-area",false).classList.add("shapedPill");
  var snaps=$("slideSnaps"); [0,25,50,75,100].forEach(function(n){var b=document.createElement("button");b.type="button";b.textContent=n+"%";b.setAttribute("data-snap",n);snaps.appendChild(b);});
})();
function syncPressed(parent, attr, val){[].forEach.call(parent.querySelectorAll("button"),function(b){b.setAttribute("aria-pressed", b.getAttribute(attr)===val?"true":"false");});}

function filtered(){
  var list = pairs.filter(function(p){
    if(state.vp!=="all" && p.viewport!==state.vp) return false;
    if(state.area==="__shaped") return !!p.bryceShaped;
    if(state.area!=="all" && p.area!==state.area) return false;
    return true;
  });
  if(state.sort==="changed") list.sort(function(a,b){return (b.pctChanged-a.pctChanged)||(b.mad-a.mad)||(a._i-b._i);});
  else list.sort(function(a,b){return a._i-b._i;});
  return list;
}

/* ---------- diff lens (client canvas) ---------- */
/* Small LRU: each entry is a full-size canvas, and WebKit caps total canvas memory per page (#29). */
var DIFF_KEEP = 3, diffCache = {}, diffOrder = [];
function freeCanvas(c){ if(c){ c.width = 0; c.height = 0; } }  /* WebKit frees the backing store at once */
function touchDiff(id){
  var i=diffOrder.indexOf(id); if(i>=0) diffOrder.splice(i,1); diffOrder.push(id);
  while(diffOrder.length>DIFF_KEEP){ var old=diffOrder.shift(), pr=diffCache[old]; delete diffCache[old]; if(pr) pr.then(freeCanvas); }
}
window.__apexCompare = {diffCacheSize: function(){ return diffOrder.length; }, diffKeep: DIFF_KEEP};
function loadImg(src){return new Promise(function(res,rej){var i=new Image();i.onload=function(){res(i);};i.onerror=rej;i.src=src;});}
function computeDiff(p){
  if(diffCache[p.id]){ touchDiff(p.id); return diffCache[p.id]; }
  diffCache[p.id] = Promise.all([loadImg(p.img["default"]), loadImg(p.img["bryce"])]).then(function(ims){
    var a=ims[0], b=ims[1]; var w=a.naturalWidth, h=a.naturalHeight;
    var ca=document.createElement("canvas"); ca.width=w; ca.height=h; var xa=ca.getContext("2d",{willReadFrequently:true}); xa.drawImage(a,0,0,w,h);
    var cb=document.createElement("canvas"); cb.width=w; cb.height=h; var xb=cb.getContext("2d",{willReadFrequently:true}); xb.drawImage(b,0,0,w,h);
    var da=xa.getImageData(0,0,w,h), db=xb.getImageData(0,0,w,h), A=da.data, B=db.data;
    var out=xa.createImageData(w,h), O=out.data, thr=DATA.threshold||30;
    for(var i=0;i<A.length;i+=4){
      var d=Math.max(Math.abs(A[i]-B[i]),Math.abs(A[i+1]-B[i+1]),Math.abs(A[i+2]-B[i+2]));
      if(d>thr){O[i]=225;O[i+1]=6;O[i+2]=0;O[i+3]=255;}
      else{var g=(0.299*A[i]+0.587*A[i+1]+0.114*A[i+2])*0.45+18;O[i]=O[i+1]=O[i+2]=g;O[i+3]=255;}
    }
    xa.putImageData(out,0,0);
    freeCanvas(cb);
    return ca;
  }).catch(function(e){ if(diffCache[p.id]){ delete diffCache[p.id]; var i=diffOrder.indexOf(p.id); if(i>=0) diffOrder.splice(i,1); } return null; });
  touchDiff(p.id);
  return diffCache[p.id];
}
function paintCanvas(dst, src){
  if(!src){return;}
  dst.width=src.width; dst.height=src.height; var x=dst.getContext("2d"); x.clearRect(0,0,dst.width,dst.height); x.drawImage(src,0,0);
}
function updateDiff(){
  var p = byId[state.cur];
  $("stage").classList.toggle("diffon", state.diff && !!p);
  $("sbs").classList.toggle("diffon", state.diff && !!p);
  $("diffBtn").setAttribute("aria-pressed", state.diff?"true":"false");
  if(!state.diff || !p){ ["diffCv","sbsDiffA","sbsDiffB"].forEach(function(k){freeCanvas($(k));}); return; }
  computeDiff(p).then(function(c){
    if(state.cur!==p.id) return;
    if(!c){toast("Diff lens unavailable for this pair");return;}
    /* Paint only the canvases this mode shows; the others hold no pixels. */
    if(state.mode==="sbs"){ freeCanvas($("diffCv")); paintCanvas($("sbsDiffA"),c); paintCanvas($("sbsDiffB"),c); }
    else { freeCanvas($("sbsDiffA")); freeCanvas($("sbsDiffB")); paintCanvas($("diffCv"),c); }
  });
}

/* ---------- rendering ---------- */
function setSplit(v){v=Math.max(0,Math.min(100,Math.round(v)));state.split=v;$("stage").style.setProperty("--split",v+"%");$("slideRange").value=v;$("slideVal").textContent=v+"%";
  /* The clip follows --split via CSS; clear any stale inline clip so the image split always matches the divider. */
  if(state.mode==="slide"){ var c=$("clipB"); c.style.clipPath=""; c.style.webkitClipPath=""; }}
function setFade(v){v=Math.max(0,Math.min(100,Math.round(v)));state.fade=v;$("fadeRange").value=v;$("fadeVal").textContent=v+"%";applyLayers();}
function applyLayers(){
  var clip=$("clipB"), B=$("imgB");
  clip.style.clipPath=""; clip.style.webkitClipPath=""; B.style.opacity="";
  if(state.mode==="slide"){ clip.style.clipPath=""; clip.style.webkitClipPath=""; clip.style.opacity="1"; }  /* clip comes from CSS clip-path: inset(... var(--split)) */
  else if(state.mode==="fade"){ clip.style.clipPath="none"; clip.style.webkitClipPath="none"; clip.style.opacity=String(state.fade/100); }
  else if(state.mode==="flip"){ clip.style.clipPath="none"; clip.style.webkitClipPath="none"; clip.style.opacity=state.flipB?"1":"0"; }
  $("flipState").textContent = "Showing " + (state.flipB?"Bryce":"Default");
  $("badgeL").textContent = state.mode==="flip" ? (state.flipB?"Bryce":"Default") : "Default";
  $("badgeL").classList.toggle("bryce", state.mode==="flip" && state.flipB);
  $("badgeR").style.display = state.mode==="flip" ? "none" : "";
  if(state.mode==="fade"){ $("badgeR").textContent = "Bryce "+state.fade+"%"; } else { $("badgeR").textContent="Bryce"; }
}
function setMode(m){
  if(MODES.indexOf(m)<0) m="slide";
  if(state.mode==="flip" && m!=="flip") stopAuto();
  state.mode=m;
  document.body.className = "mode-"+m;
  $("stage").classList.toggle("slide", m==="slide");
  MODES.forEach(function(x){$(x+"Bar").hidden = x!==m;});
  syncPressed($("modeSeg"),"data-mode",m);
  if(m==="flip") state.flipB=false;
  applyLayers(); updateDiff(); writeHash();
  animIn(m==="sbs"?$("sbs"):$("stage"));
}
function renderPair(p){
  var head=$("pairhead");
  document.querySelector(".stagewrap").hidden = !p;
  if(!p){ head.innerHTML=""; ["imgA","imgB","sbsA","sbsB"].forEach(function(k){$(k).removeAttribute("src");});
    ["diffCv","sbsDiffA","sbsDiffB"].forEach(function(k){freeCanvas($(k));}); return; }
  /* Each picture has its own size: the two profiles can be shot at different windows. */
  var nat = p.native||{}, sA = nat["default"]||p.size, sB = nat["bryce"]||p.size, dim = function(s){ return s? s[0]+"×"+s[1] : ""; };
  var sz = dim(sA)===dim(sB)? dim(sA) : "Default "+dim(sA)+" · Bryce "+dim(sB);
  var ar = p.size? (p.size[0]/p.size[1]) : 0.4613;
  $("stage").style.setProperty("--ar", ar.toFixed(4));
  $("imgA").src=p.img["default"]; $("imgB").src=p.img["bryce"];
  $("sbsA").src=p.img["default"]; $("sbsB").src=p.img["bryce"];
  [["imgA",sA],["imgB",sB],["sbsA",sA],["sbsB",sB]].forEach(function(x){ if(x[1]){$(x[0]).width=x[1][0];$(x[0]).height=x[1][1];} });
  var h = '<h2>'+esc(p.label)+'</h2><span class="badge">'+esc(VPL[p.viewport]||p.viewport)+'</span><span class="badge">'+esc(p.area)+'</span>';
  if(p.bryceShaped) h += '<span class="badge shaped">Bryce-shaped</span>';
  if(p.stale){ var sp=p.stale.profiles||[], only=sp.length && sp.every(function(x){return x!=="default" && x!=="bryce";});
    h += '<span class="badge stale" title="'+esc("Not captured at this build (cut or timed out: "+(p.stale.cells||[]).join(", ")+"): "
      +(only? sp.join(", ")+" image carried from snapshot "+p.stale.from+"; the default/bryce pair is fresh" : "image carried from snapshot "+p.stale.from))
      +'">Stale'+(only? " "+esc(sp.join(", ")) : "")+': from '+esc(p.stale.from)+'</span>'; }
  h += '<span class="badge mono">'+esc(p.screen)+'</span>';
  h += '<div class="metrics"><span>Changed <b class="metric">'+fmtPct(p.pctChanged)+'</b></span><span>Mean abs diff <b class="metric">'+(p.mad==null?"–":p.mad.toFixed(2))+'</b></span>'
     + (p.identical?'<span class="badge">Identical</span>':'') + '<span class="kbd">'+esc(sz)+'</span></div>';
  if(p.bryceShaped && p.bryceNote) h += '<div class="note">'+esc(p.bryceNote)+'</div>';
  if(p.align) h += '<div class="note">Alignment: '+esc(p.align)+'</div>';
  head.innerHTML = h;
  renderTriage(); updateDiff();
  animIn($("stage"));
}
function renderStrip(list){
  var strip=$("strip"); strip.innerHTML="";
  list.forEach(function(p){
    var b=document.createElement("button"); b.type="button"; b.className="thumb"+(p.bryceShaped?" shaped":""); b.setAttribute("data-id",p.id); b.setAttribute("role","listitem");
    b.setAttribute("aria-label", p.label+" "+(VPL[p.viewport]||"")+", "+fmtPct(p.pctChanged)+" changed");
    if(p.id===state.cur) b.setAttribute("aria-current","true");
    var im=document.createElement("img"); im.loading="lazy"; im.decoding="async"; im.alt=""; im.src=p.img["bryceThumb"]||p.img["defaultThumb"]; im.width=96; im.height=120;
    var pct=document.createElement("span"); pct.className="pct"+(p.pctChanged>=5?" hot":""); pct.textContent=fmtPct(p.pctChanged);
    var vp=document.createElement("span"); vp.className="vp"; vp.textContent=(VPL[p.viewport]||"").charAt(0)+(p.stale?" · OLD":"");
    var cap=document.createElement("span"); cap.className="cap"; cap.textContent=p.label;
    b.appendChild(im); b.appendChild(pct); b.appendChild(vp); b.appendChild(cap); strip.appendChild(b);
  });
  var sel=$("screenSel"); sel.innerHTML="";
  list.forEach(function(p){var o=document.createElement("option");o.value=p.id;o.textContent=p.label+" — "+(VPL[p.viewport]||p.viewport)+" ("+fmtPct(p.pctChanged)+")";sel.appendChild(o);});
  if(state.cur) sel.value=state.cur;
}
/* Mark the current thumb and scroll the strip (only the strip, never the page) so it is in view. */
function markStrip(){
  var strip=$("strip"), t=null;
  [].forEach.call(strip.querySelectorAll('[aria-current="true"]'),function(b){b.removeAttribute("aria-current");});
  if(state.cur){ t=strip.querySelector('[data-id="'+CSS.escape(state.cur)+'"]'); if(t) t.setAttribute("aria-current","true"); }
  var sel=$("screenSel"); if(state.cur && sel.value!==state.cur) sel.value=state.cur;
  if(!t) return;
  var sr=strip.getBoundingClientRect(), tr=t.getBoundingClientRect();
  if(tr.left>=sr.left && tr.right<=sr.right) return;  /* already fully visible: leave the strip where the user put it */
  strip.scrollLeft += (tr.left - sr.left) - (sr.width - tr.width)/2;
}
function filtSummary(){
  var v=state.vp==="all"?"All viewports":(VPL[state.vp]||state.vp), a=state.area==="all"?"all areas":(state.area==="__shaped"?"Bryce-shaped":state.area);
  $("filtSum").textContent="Filters · "+v+" · "+a+" · "+(state.sort==="changed"?"most changed":"play order");
}
function refresh(keepCur){
  filtSummary();
  var list=filtered();
  var ids=list.map(function(p){return p.id;});
  if(!keepCur || ids.indexOf(state.cur)<0){ if(ids.indexOf(state.cur)<0) state.cur = ids.length? ids[0] : null; }
  $("empty").hidden = list.length>0;
  renderStrip(list);
  renderPair(state.cur?byId[state.cur]:null);
  markStrip();
  var idx=ids.indexOf(state.cur);
  $("pos").textContent = list.length? (idx+1)+" / "+list.length : "0 / 0";
  writeHash();
  return list;
}
function go(delta){
  var list=filtered(); if(!list.length) return;
  var idx=list.map(function(p){return p.id;}).indexOf(state.cur);
  idx=(idx+delta+list.length)%list.length; select(list[idx].id);
}
function select(id){
  if(!byId[id]) return;
  state.cur=id; state.flipB=false; applyLayers();
  var list=filtered(); renderPair(byId[id]);
  var idx=list.map(function(p){return p.id;}).indexOf(id);
  $("pos").textContent=(idx+1)+" / "+list.length;
  markStrip();  /* the strip is not rebuilt here, and only the strip scrolls, never the page (#27) */
  writeHash();
}

/* ---------- flip / auto-blink ---------- */
function flip(){ if(state.mode!=="flip") setMode("flip"); state.flipB=!state.flipB; applyLayers(); }
var autoTimer=null;
function startAuto(){ if(state.mode!=="flip") setMode("flip"); state.auto=true; $("autoBtn").setAttribute("aria-pressed","true"); clearInterval(autoTimer); autoTimer=setInterval(function(){state.flipB=!state.flipB;applyLayers();},500); }
function stopAuto(){ state.auto=false; clearInterval(autoTimer); autoTimer=null; $("autoBtn").setAttribute("aria-pressed","false"); }
document.addEventListener("visibilitychange", function(){ if(document.hidden) stopAuto(); });

/* ---------- pointer-captured slide ---------- */
(function(){
  var stage=$("stage"), active=null;
  function pos(e){var r=stage.getBoundingClientRect(); if(!r.width) return; setSplit((e.clientX-r.left)/r.width*100);}
  /* Mouse and pen: pointer capture. Touch has its own direction-locked handler below. */
  stage.addEventListener("click", function(){ if(state.mode==="flip") flip(); });
  stage.addEventListener("pointerdown", function(e){
    if(e.pointerType==="touch" || state.mode!=="slide") return;
    if(e.button!=null && e.button!==0 && e.pointerType==="mouse") return;
    active=e.pointerId;
    try{stage.setPointerCapture(e.pointerId);}catch(err){}
    pos(e); e.preventDefault();
  });
  stage.addEventListener("pointermove", function(e){ if(active===null||e.pointerId!==active) return; pos(e); e.preventDefault(); });
  function end(e){ if(active===null||e.pointerId!==active) return; active=null; try{stage.releasePointerCapture(e.pointerId);}catch(err){} }
  stage.addEventListener("pointerup", end); stage.addEventListener("pointercancel", end); stage.addEventListener("lostpointercapture", function(){active=null;});
  /* Touch (#28): the browser keeps vertical pan and pinch (touch-action: pan-y pinch-zoom).
     A drag is taken for the wipe only once it is clearly horizontal; a still tap moves the
     divider on touchend. Non-passive so a horizontal drag can stop the browser. */
  var t0=null;
  stage.addEventListener("touchstart", function(e){
    if(state.mode!=="slide" || e.touches.length!==1){ t0=null; return; }
    t0={x:e.touches[0].clientX, y:e.touches[0].clientY, lock:null};
  }, {passive:true});
  stage.addEventListener("touchmove", function(e){
    if(!t0) return;
    if(e.touches.length!==1){ t0=null; return; }  /* second finger: a pinch, leave it to the browser */
    var tc=e.touches[0], dx=tc.clientX-t0.x, dy=tc.clientY-t0.y;
    if(!t0.lock){ if(Math.abs(dx)>8 && Math.abs(dx)>Math.abs(dy)) t0.lock="x"; else if(Math.abs(dy)>8) t0.lock="y"; }
    if(t0.lock==="x"){ pos(tc); if(e.cancelable) e.preventDefault(); }
  }, {passive:false});
  stage.addEventListener("touchend", function(e){
    if(t0 && !t0.lock && e.changedTouches && e.changedTouches.length) pos(e.changedTouches[0]);
    t0=null;
  });
  stage.addEventListener("touchcancel", function(){ t0=null; });
})();

/* ---------- triage ---------- */
function triageAll(){ try{ return JSON.parse(localStorage.getItem(LS_T)||"{}")||{}; }catch(e){ return triageAll._m||{}; } }
function triageSave(o){ try{ localStorage.setItem(LS_T, JSON.stringify(o)); }catch(e){ triageAll._m=o; } }
function renderTriage(){
  var all=triageAll(), r=all[state.cur]||{};
  [].forEach.call($("triage").querySelectorAll("button[data-t]"),function(b){b.setAttribute("aria-pressed", r.status===b.getAttribute("data-t")?"true":"false");});
  $("triageNote").value=r.note||"";
  var n={ok:0,bug:0,note:0}; Object.keys(all).forEach(function(k){var s=all[k].status; if(n[s]!=null) n[s]++;});
  $("triageCount").textContent="OK "+n.ok+" · Bug "+n.bug+" · Note "+n.note;
}
$("triage").addEventListener("click", function(e){
  var b=e.target.closest("button[data-t]"); if(!b||!state.cur) return;
  var all=triageAll(), r=all[state.cur]||{}, t=b.getAttribute("data-t");
  r.status = r.status===t ? undefined : t; all[state.cur]=r; triageSave(all); renderTriage();
});
$("triageNote").addEventListener("input", function(){ if(!state.cur) return; var all=triageAll(), r=all[state.cur]||{}; r.note=this.value; all[state.cur]=r; triageSave(all); });
function bugMarkdown(){
  var all=triageAll(), id=SNAP? "snapshot "+SNAP.id+", f1-game "+SNAP.sha : "build "+(DATA.build||"?");
  var lines=["# Apex UI QA — Default vs Bryce's Settings ("+id+")",""];
  var any=false;
  ["bug","note","ok"].forEach(function(st){
    var ids=Object.keys(all).filter(function(k){return all[k].status===st && byId[k];});
    if(!ids.length) return; any=true;
    lines.push("## "+({bug:"Bugs",note:"Notes",ok:"OK"}[st])+" ("+ids.length+")");
    ids.forEach(function(k){var p=byId[k]; lines.push("- **"+p.label+"** — "+(VPL[p.viewport]||p.viewport)+" · "+fmtPct(p.pctChanged)+" changed"+(p.bryceShaped?" · Bryce-shaped":"")+(all[k].note?" — "+all[k].note:"")+" `"+k+"`");});
    lines.push("");
  });
  if(!any) lines.push("_No screens triaged yet._");
  return lines.join("\n");
}
function copyText(txt){
  var box=$("exportBox");
  function fallback(){
    box.hidden=false; box.value=txt; box.focus(); box.select();
    var ok=false; try{ ok=document.execCommand("copy"); }catch(e){}
    toast(ok?"Copied bug list":"Select the text below and copy");
  }
  if(navigator.clipboard && window.isSecureContext){ navigator.clipboard.writeText(txt).then(function(){toast("Copied bug list");}, fallback); }
  else fallback();
}
$("copyBugs").addEventListener("click", function(){ copyText(bugMarkdown()); });

/* ---------- hash deep links ---------- */
var suppressHash=false;
function writeHash(){
  var h="#pair="+encodeURIComponent(state.cur||"")+"&mode="+state.mode+(state.vp!=="all"?"&vp="+state.vp:"")+(state.diff?"&diff=1":"");
  if(location.hash===h) return;
  suppressHash=true;
  try{ history.replaceState(null,"",h); }catch(e){ try{location.hash=h;}catch(e2){} }
  setTimeout(function(){suppressHash=false;},0);
}
function readHash(){
  var h=location.hash.replace(/^#/,""); if(!h) return {};
  var o={}; h.split("&").forEach(function(kv){var i=kv.indexOf("="); if(i<=0) return;
    try{ o[decodeURIComponent(kv.slice(0,i))]=decodeURIComponent(kv.slice(i+1)); }catch(e){}  /* a cut-off link (#pair=%E0) must not stop init */
  });
  return o;
}
function applyHash(){
  var o=readHash();
  if(o.vp && (o.vp==="all"||VPS.indexOf(o.vp)>=0)){state.vp=o.vp; syncPressed($("vpPills"),"data-vp",state.vp);}
  if(o.pair && byId[o.pair]){ state.cur=o.pair; var p=byId[o.pair];
    if(state.vp!=="all" && p.viewport!==state.vp){state.vp="all"; syncPressed($("vpPills"),"data-vp","all");}
    if(state.area!=="all" && !(state.area==="__shaped"?p.bryceShaped:p.area===state.area)){state.area="all"; syncPressed($("areaPills"),"data-area","all");}
  }
  state.diff = o.diff==="1" || state.diff;
  refresh(true);
  if(o.mode) setMode(o.mode);
  /* A deep link (flow map: compare/#pair=X__landscape) names one pair: bring it on screen. */
  if(o.pair && byId[o.pair] && state.cur===o.pair){
    var go2=function(){ var el=$("pairhead"); if(el && el.scrollIntoView) el.scrollIntoView({block:"start"}); };
    if(document.readyState==="complete") requestAnimationFrame(go2); else window.addEventListener("load", go2, {once:true});
  }
}
window.addEventListener("hashchange", function(){ if(!suppressHash) applyHash(); });

/* ---------- events ---------- */
$("vpPills").addEventListener("click", function(e){var b=e.target.closest("button[data-vp]"); if(!b) return; state.vp=b.getAttribute("data-vp"); syncPressed(this,"data-vp",state.vp); refresh(true);});
$("areaPills").addEventListener("click", function(e){var b=e.target.closest("button[data-area]"); if(!b) return; state.area=b.getAttribute("data-area"); syncPressed(this,"data-area",state.area); refresh(true);});
$("sortSeg").addEventListener("click", function(e){var b=e.target.closest("button[data-sort]"); if(!b) return; state.sort=b.getAttribute("data-sort"); syncPressed(this,"data-sort",state.sort); refresh(true);});
$("modeSeg").addEventListener("click", function(e){var b=e.target.closest("button[data-mode]"); if(!b) return; setMode(b.getAttribute("data-mode"));});
$("diffBtn").addEventListener("click", function(){ state.diff=!state.diff; updateDiff(); writeHash(); });
$("screenSel").addEventListener("change", function(){ select(this.value); });
$("prevBtn").addEventListener("click", function(){ go(-1); });
$("nextBtn").addEventListener("click", function(){ go(1); });
$("strip").addEventListener("click", function(e){var b=e.target.closest("button.thumb"); if(b) select(b.getAttribute("data-id"));});
$("slideRange").addEventListener("input", function(){ setSplit(+this.value); applyLayers(); });
$("slideSnaps").addEventListener("click", function(e){var b=e.target.closest("button[data-snap]"); if(b){ setSplit(+b.getAttribute("data-snap")); applyLayers(); }});
$("fadeRange").addEventListener("input", function(){ setFade(+this.value); });
$("fadeBar").addEventListener("click", function(e){var b=e.target.closest("button[data-fade]"); if(b) setFade(+b.getAttribute("data-fade"));});
$("flipBtn").addEventListener("click", flip);
$("autoBtn").addEventListener("click", function(){ if(state.auto) stopAuto(); else startAuto(); });
document.addEventListener("keydown", function(e){
  var t=e.target, tag=(t&&t.tagName||"").toLowerCase();
  if(e.metaKey||e.ctrlKey||e.altKey) return;
  if(tag==="textarea"||tag==="select"||(tag==="input"&&t.type!=="range")) return;
  if(tag==="input" && t.type==="range" && (e.key==="ArrowRight"||e.key==="ArrowLeft")) return; // let the focused scrubber use arrows
  if(e.key==="ArrowRight"){ go(1); e.preventDefault(); }
  else if(e.key==="ArrowLeft"){ go(-1); e.preventDefault(); }
  else if(["1","2","3","4"].indexOf(e.key)>=0){ setMode(MODES[+e.key-1]); e.preventDefault(); }
  else if(e.key===" "||e.code==="Space"){ if(tag==="button"||tag==="summary") return; /* the browser presses it */ flip(); e.preventDefault(); }
  else if(e.key==="d"||e.key==="D"){ state.diff=!state.diff; updateDiff(); writeHash(); }
  else if(e.key==="t"||e.key==="T"){ toggleTheme(); }
});

/* ---------- singles ---------- */
(function(){
  var box=$("singlesList");
  var byPV={};
  singles.forEach(function(s){ var k=s.single+"/"+(VPL[s.viewport]||s.viewport); byPV[k]=(byPV[k]||0)+1; });
  $("singlesSummary").textContent = "Single-profile screens (" + singles.length + ")" + (singles.length? " — " + Object.keys(byPV).map(function(k){return k+": "+byPV[k];}).join(", ") : "")
    + (DATA.draft? " · draft: Bryce passes still capturing, so Default-only entries are expected" : "");
  singles.forEach(function(s){
    var f=document.createElement("figure"); var im=document.createElement("img"); im.loading="lazy"; im.decoding="async";
    im.src=s.img[s.single+"Thumb"]||s.img[s.single]; im.alt=s.label;
    var c=document.createElement("figcaption"); c.textContent=s.label+" · "+(VPL[s.viewport]||s.viewport)+" · only "+s.single;
    f.appendChild(im); f.appendChild(c); box.appendChild(f);
  });
  if(!singles.length) $("singlesBox").hidden=true;
})();

/* ---------- init ---------- */
setSplit(50);
applyHash();
setMode(state.mode);
})();
<\/script>
</body>
</html>
"""

if __name__ == "__main__":
    main()
