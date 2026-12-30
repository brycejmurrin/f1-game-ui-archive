"""Shared core of the snapshot review tools (review-digest.py, review-compare.py, review-crop.py).

A snapshot's screens live in compare/index.html's <script id="apex-data"> JSON: each pair entry holds
a default and a bryce image, each single entry one profile's image. A "cell" is profile/viewport
(default/landscape, bryce/portrait, ...); one image per (screen, cell). Image paths are either
content-addressed (../../../assets/<sha256>.webp) or, for manual snapshots before the Pages pack step,
compare/web/...; the pack step names every file by the sha256 of its bytes, so the content hash (and
the public Pages URL site/assets/<hash>.webp) is the same either way.

Pure Python + Pillow + numpy. No network: everything is read from a site/ checkout.
"""
import hashlib, json, os, re, sys, threading
from concurrent.futures import ThreadPoolExecutor

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from snapshot_order import snapshot_sort_key  # noqa: E402
import screen_meta  # noqa: E402

PAGES_BASE = "https://brycejmurrin.github.io/f1-game-ui-archive/"
REPO = "brycejmurrin/f1-game-ui-archive"
VIEWPORTS = list(screen_meta.FORMS)
PROFILES = list(screen_meta.PROFILES)  # config/capture.json profiles: the pair, then light (#129 W12)
DATA_RE = re.compile(r'<script id="apex-data" type="application/json">(.*?)</script>', re.S)
HEX64 = re.compile(r"^[0-9a-f]{64}$")
THRESHOLD = 30      # per-channel abs diff that counts a pixel as changed (same as build-compare-site.py)
MEASURE_DIM = 640   # longest side both images are scaled to before measuring (fast, stable)
MIN_PCT = 0.1       # hash differs but fewer changed pixels than this: re-encode noise, counts as same


ROOT = os.path.abspath(os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", ".."))


def _is_manifest_dir(d):
    return os.path.isdir(d) and (os.path.isfile(os.path.join(d, "meta.json")) or
                                 os.path.isfile(os.path.join(d, "compare", "index.html")))


def resolve_snapshot(arg, site=None):
    """(site_dir, id, dir) for a snapshot or candidate: a path to any dir holding compare/index.html (or
    meta.json), or an id looked up in site/snapshots/, site/candidates/, then <repo>/candidates/.
    A candidate (an f1-game branch, PR head or working tree captured but not archived) has the same
    manifest shape as a snapshot; its images resolve against its own paths, then site/assets/ by hash."""
    site = os.path.abspath(site or os.path.join(ROOT, "site"))
    if _is_manifest_dir(arg):
        d = os.path.abspath(arg)
        parent = os.path.dirname(d)
        if os.path.basename(parent) == "snapshots":
            site = os.path.dirname(parent)
        return site, os.path.basename(d), d
    for d in (os.path.join(site, "snapshots", arg), os.path.join(site, "candidates", arg), os.path.join(ROOT, "candidates", arg)):
        if _is_manifest_dir(d):
            return site, arg, d
    raise SystemExit(f"no snapshot or candidate {arg!r} (looked in {site}/snapshots, {site}/candidates, {ROOT}/candidates)")


def is_archived(site, snap_dir):
    return os.path.dirname(os.path.abspath(snap_dir)) == os.path.join(os.path.abspath(site), "snapshots")


_unstable = None


def unstable_screens(path=None):
    """{screen id: reason} from config/capture.json "unstable": screens whose 3D canvas renders differently
    run to run, so a pixel change there is usually noise, not a UI change."""
    global _unstable
    if _unstable is None or path:
        try:
            with open(path or os.environ.get("REVIEW_CAPTURE_CONFIG") or os.path.join(ROOT, "config", "capture.json")) as f:
                _unstable = {k: v for k, v in (json.load(f).get("unstable") or {}).items() if not k.startswith("_")}
        except (OSError, ValueError):
            _unstable = {}
    return _unstable


def unstable_reason(screen):
    u = unstable_screens()
    return u.get(screen) or u.get(screen.split("--")[0])


def snapshots_oldest_first(site):
    root = os.path.join(site, "snapshots")
    out = []
    for d in os.listdir(root) if os.path.isdir(root) else []:
        mp = os.path.join(root, d, "meta.json")
        if os.path.isfile(mp):
            with open(mp) as f:
                out.append((snapshot_sort_key(d, json.load(f)), d))
    return [d for _, d in sorted(out)]


def previous_snapshot(site, sid):
    order = snapshots_oldest_first(site)
    i = order.index(sid) if sid in order else -1
    return order[i - 1] if i > 0 else None


def load_compare_data(snap):
    p = os.path.join(snap, "compare", "index.html")
    if not os.path.isfile(p):
        return {"pairs": [], "singles": []}
    with open(p, encoding="utf-8") as f:
        m = DATA_RE.search(f.read())
    return json.loads(m.group(1)) if m else {"pairs": [], "singles": []}


def file_sha256(path):
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def _image(snap, site, src):
    """{hash, local, url} for an img src as written in compare/index.html."""
    local = os.path.normpath(os.path.join(snap, "compare", src))
    stem, ext = os.path.splitext(os.path.basename(src))
    if HEX64.match(stem):
        h = stem
    elif os.path.isfile(local):
        h = file_sha256(local)
    else:
        h = None
    if not os.path.isfile(local) and h:  # packed checkout: web/ moved into assets/
        cand = os.path.join(site, "assets", h + ext)
        local = cand if os.path.isfile(cand) else None
    elif not os.path.isfile(local):
        local = None
    return {"hash": h, "local": local, "url": f"{PAGES_BASE}assets/{h}{ext}" if h else None}


def snapshot_images(site, sid):
    """{(screen, cell): record} for every image in site/snapshots/<sid> (full size where the site has it)."""
    return images(site, os.path.join(site, "snapshots", sid))


def images(site, snap):
    """{(screen, cell): record} for every image in a snapshot or candidate dir."""
    data = load_compare_data(snap)
    out = {}
    for kind in ("pairs", "singles"):
        for e in data.get(kind) or []:
            # lane profiles (light) ride on the entry as img.<profile> (build-compare-site.py VARIANTS)
            profs = ([e["single"]] if kind == "singles" else screen_meta.PAIR_PROFILES) + [v for v in e.get("variants") or [] if v != e.get("single")]
            for prof in profs:
                img = e.get("img") or e.get("src") or {}
                src, thumb_only = img.get(prof), False
                if not src:
                    src, thumb_only = img.get(prof + "Thumb"), True
                if not src:
                    continue
                cell = f"{prof}/{e['viewport']}"
                rec = {"screen": e["screen"], "label": e.get("label") or e["screen"], "area": e.get("area", ""),
                       "cell": cell, "profile": prof, "viewport": e["viewport"], "order": e.get("order", 0),
                       "thumb_only": thumb_only, "unstable": bool(unstable_reason(e["screen"])),
                       **_image(snap, site, src)}
                st = e.get("stale")  # carried from an earlier snapshot (publish.py): not shot at this SHA
                if isinstance(st, dict) and (not isinstance(st.get("profiles"), list) or prof in st["profiles"]):
                    rec["stale_from"] = st.get("from")
                if kind == "pairs":
                    rec["pair_pct"] = e.get("pctChanged")
                out[(e["screen"], cell)] = rec
    return out


_cache = {}
_cache_lock = threading.Lock()
_pool = None


def pmap(fn, items):
    """list(map(fn, items)) on a shared thread pool (Pillow decodes, resizes and encodes outside the GIL),
    so the digest's image work uses every core of the publish runner; order and results as map()."""
    global _pool
    items = list(items)
    if len(items) < 2:
        return [fn(x) for x in items]
    if _pool is None:
        _pool = ThreadPoolExecutor(max_workers=max(1, min(8, os.cpu_count() or 1)))
    return list(_pool.map(fn, items))


def _load_rgb(path, longest):
    from PIL import Image
    im = Image.open(path)
    im.load()
    im = im.convert("RGB")
    if longest and max(im.size) > longest:
        s = longest / max(im.size)
        im = im.resize((max(1, round(im.size[0] * s)), max(1, round(im.size[1] * s))), Image.LANCZOS)
    return im


def load_rgb(path, longest=None):
    key = (path, longest)
    with _cache_lock:
        if key in _cache:
            return _cache[key]
    im = _load_rgb(path, longest)  # outside the lock: threads decode in parallel
    with _cache_lock:
        if len(_cache) > 64:
            _cache.clear()
        return _cache.setdefault(key, im)


def measure(path_a, path_b, threshold=THRESHOLD, dim=MEASURE_DIM):
    """(pct pixels changed, bbox of the change as fractions [x0, y0, x1, y1] or None).

    b is scaled to a's grid when the sizes differ (a size change then shows as a large %)."""
    import numpy as np
    from PIL import Image
    a = load_rgb(path_a, dim)
    b = load_rgb(path_b, dim)
    if b.size != a.size:
        b = b.resize(a.size, Image.LANCZOS)
    d = np.abs(np.asarray(a, dtype=np.int16) - np.asarray(b, dtype=np.int16)).max(axis=2) > threshold
    pct = round(float(d.mean() * 100), 2)
    if not d.any():
        return pct, None
    ys, xs = np.nonzero(d)
    h, w = d.shape
    return pct, [round(xs.min() / w, 4), round(ys.min() / h, 4), round((xs.max() + 1) / w, 4), round((ys.max() + 1) / h, 4)]


def measured_from_changes(doc):
    """{(screen, "profile/form"): (changed, pct, bbox)} from a build-snapshot-diff.py changes.json, so the
    digest reuses the publish's one diff pass instead of decoding and measuring every pair again (#77).
    changed: the diff's verdict (unstable screens count as changed here; the digest sorts them apart)."""
    out = {}
    for r in (doc or {}).get("rows") or []:
        if r.get("status") not in ("changed", "unstable", "unchanged") or r.get("pct") is None:
            continue
        bbox = None
        w, h = (r.get("size") or [0, 0])[:2]
        boxes = r.get("boxes") or []
        if boxes and w and h:
            x0 = min(b[0] for b in boxes); y0 = min(b[1] for b in boxes)
            x1 = max(b[0] + b[2] for b in boxes); y1 = max(b[1] + b[3] for b in boxes)
            bbox = [round(x0 / w, 4), round(y0 / h, 4), round(min(x1, w) / w, 4), round(min(y1, h) / h, 4)]
        out[(r["screen"], f"{r['profile']}/{r['form']}")] = (r["status"] != "unchanged", round(float(r["pct"]), 2), bbox)
    return out


def compare_images(cur, prev, min_pct=MIN_PCT, measured=None):
    """Per (screen, cell): status new | changed | same, pct and bbox vs prev; plus removed keys.
    measured: {key: (changed, pct, bbox)} already known (measured_from_changes); other keys are measured here."""
    out = {}
    measured = measured or {}
    for k, r in cur.items():
        p = prev.get(k)
        if p is None:
            out[k] = {"status": "new", "pct": None, "bbox": None, "prev": None}
            continue
        res = {"status": "same", "pct": 0.0, "bbox": None, "prev": p, "hash_changed": r["hash"] != p["hash"]}
        if res["hash_changed"]:
            if k in measured:
                changed, res["pct"], res["bbox"] = measured[k]
                if changed:
                    res["status"] = "changed"
            elif r["local"] and p["local"]:
                pct, bbox = measure(r["local"], p["local"])
                res["pct"], res["bbox"] = pct, bbox
                if pct >= min_pct:
                    res["status"] = "changed"
            else:
                res["status"], res["pct"] = "changed", None  # cannot measure: say changed, unknown %
        out[k] = res
    # Gone = absent from a cell this snapshot did capture; a cell it did not capture at all is not "gone".
    cells = {k[1] for k in cur}
    removed = sorted(k for k in prev if k not in cur and k[1] in cells)
    return out, removed


def missing_cells(cur, prev):
    """Cells the previous snapshot had and this one did not capture at all."""
    return cells_sorted({k[1] for k in prev} - {k[1] for k in cur})


def cells_sorted(keys):
    rank = {f"{p}/{v}": i for i, (v, p) in enumerate((v, p) for v in VIEWPORTS for p in PROFILES)}
    return sorted(set(keys), key=lambda c: (rank.get(c, 99), c))


# ---- drawing ------------------------------------------------------------------

SHEET_W = 1179  # iPhone 15 portrait width (393 pt) at 3x: one sheet fills the phone, ~12 screens


def font(size):
    from PIL import ImageFont
    for p in ("/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf", "/usr/share/fonts/dejavu/DejaVuSans.ttf",
              "/Library/Fonts/Arial.ttf", "C:/Windows/Fonts/arial.ttf"):
        if os.path.isfile(p):
            return ImageFont.truetype(p, size)
    return ImageFont.load_default(size=size)


def fit_into(im, w, h):
    from PIL import Image
    s = min(w / im.size[0], h / im.size[1])
    return im.resize((max(1, round(im.size[0] * s)), max(1, round(im.size[1] * s))), Image.LANCZOS)


def placeholder(w, h, text):
    from PIL import Image, ImageDraw
    im = Image.new("RGB", (w, h), (40, 40, 46))
    ImageDraw.Draw(im).text((10, 10), text, fill=(200, 200, 200), font=font(22))
    return im


def tile_image(rec, w, h, bbox=None):
    """The screen fitted into w x h, with the changed region outlined in red."""
    from PIL import ImageDraw
    if not rec or not rec.get("local"):
        return placeholder(w, h, "image not in checkout")
    im = fit_into(load_rgb(rec["local"], max(w, h) * 2), w, h).copy()
    if bbox:
        dr = ImageDraw.Draw(im)
        x0, y0, x1, y1 = bbox
        W, H = im.size
        dr.rectangle([x0 * W - 2, y0 * H - 2, x1 * W + 1, y1 * H + 1], outline=(255, 40, 30), width=3)
    return im


def grid_columns(viewport):
    return {"portrait": 4, "ipadportrait": 3}.get(viewport, 2)


def contact_sheets(items, title, per_sheet=12, max_sheets=None, cols=None):
    """Render items [(rec, caption, bbox)] into SHEET_W-wide grid images; returns [(PIL.Image, n_items)].
    cols: tiles per row (default grid_columns() of the viewport)."""
    from PIL import Image, ImageDraw
    if not items:
        return []
    cols = cols or grid_columns(items[0][0]["viewport"])
    gap, label_h, head_h = 8, 58, 64
    tw = (SHEET_W - gap * (cols + 1)) // cols
    aspect = screen_meta.form_aspect(items[0][0]["viewport"])
    th = round(tw * aspect)
    pages = [items[i:i + per_sheet] for i in range(0, len(items), per_sheet)]
    if max_sheets:
        pages = pages[:max_sheets]
    f_head, f_lab, f_sub = font(30), font(24), font(20)
    out = []
    for pi, page in enumerate(pages):
        rows = (len(page) + cols - 1) // cols
        H = head_h + rows * (th + label_h + gap) + gap
        sheet = Image.new("RGB", (SHEET_W, H), (16, 16, 20))
        dr = ImageDraw.Draw(sheet)
        dr.text((gap * 2, 14), f"{title} · {pi + 1}/{len(pages)}", fill=(240, 240, 244), font=f_head)
        tiles = pmap(lambda it: tile_image(it[0], tw, th, it[2]), page)
        for i, (rec, caption, bbox) in enumerate(page):
            r, c = divmod(i, cols)
            x = gap + c * (tw + gap)
            y = head_h + r * (th + label_h + gap)
            dr.rectangle([x, y, x + tw - 1, y + th - 1], fill=(30, 30, 36))
            im = tiles[i]
            sheet.paste(im, (x + (tw - im.size[0]) // 2, y + (th - im.size[1]) // 2))
            n = pi * per_sheet + i + 1
            dr.text((x + 4, y + th + 4), _clip(f"{n}. {rec['screen']}", f_lab, tw - 8), fill=(240, 240, 244), font=f_lab)
            dr.text((x + 4, y + th + 32), _clip(caption, f_sub, tw - 8), fill=(255, 120, 100) if any(w in caption for w in ("%", "new", "changed", "alias of", "variant of", "OLD IMAGE")) else (170, 170, 180), font=f_sub)
        out.append((sheet, len(page)))
    return out


def _clip(text, fnt, w):
    if fnt.getlength(text) <= w:
        return text
    while text and fnt.getlength(text + "…") > w:
        text = text[:-1]
    return text + "…"


def save_webp(im, path, quality=45):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    im.save(path, "WEBP", quality=quality, method=6)


def save_jpeg(im, path, quality=72):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    im.save(path, "JPEG", quality=quality, optimize=True, progressive=True)
