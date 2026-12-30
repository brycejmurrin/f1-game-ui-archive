#!/usr/bin/env python3
"""What changed since the last snapshot: per screen x cell pixel diffs between archive snapshots.

  python3 scripts/site/build-snapshot-diff.py [--site site] [--snapshot SID ...] [--force]
                                         [--manifest config/snapshot-diff.json]

For every snapshot (or only --snapshot SID) it diffs each screen x cell (screen id x form x profile)
against the previous snapshot in snapshot_order.py order and writes
  site/snapshots/<sid>/changes/index.html   touch-first review page (changed screens only, biggest first)
  site/snapshots/<sid>/changes/changes.json machine-readable result
  site/snapshots/<sid>/changes/contact.webp  one-image contact sheet of the biggest changes (before|after|heat)
Agent mode (any two manifests, e.g. a candidates/<id>/ capture vs the latest snapshot):
  python3 scripts/site/build-snapshot-diff.py --candidate candidates/<id> [--baseline latest|<sid>|DIR] [--out DIR]
writes changes.json / contact.webp / index.html (+ assets/) to --out and prints a short JSON brief.
Extra (snapshot, base) pairs from the manifest go to changes/vs-<base>/. Heatmaps are stored once in
site/assets/<sha256>.webp; before/after images are referenced there too (a manual snapshot's
compare/web/ image is copied into the store the same way --pack-site would). Existing results whose
base, algorithm version and unstable-screen list match are kept unless --force. Needs Pillow + numpy.

--commits (publish.py passes it): changes.json also gets the f1-game commits and PRs between the base
snapshot's SHA and this one's (#129 W10: commit_range, commits[], prs[]; f1_commits.py, public GitHub API,
GITHUB_TOKEN or GH_TOKEN when set). Fetched once per (base, head); a failed fetch is retried next run.

Noise rule (see docs/ARCHITECTURE.md "What changed since the last snapshot"): a pixel differs when its max RGB channel
difference exceeds THRESHOLD (30, the compare site's and stability.py's rule). It only counts as changed
when at least MIN_NEIGHBORS of the 9 pixels in its 3x3 block differ, which drops the 1-px
anti-aliasing / WebP edge fringes. A cell is "changed" when more than MAX_PCT (0.1 %, stability.py's
same-SHA noise bound) of its pixels count as changed. Screens config/capture.json lists as "unstable"
(3D canvas, noisy run to run) are reported separately, never as changed.
"""
import argparse, glob, hashlib, html, io, json, os, re, sys, threading
from collections import deque
from concurrent.futures import ThreadPoolExecutor

import numpy as np
from PIL import Image

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.abspath(os.path.join(HERE, "..", ".."))
sys.path.insert(0, HERE)
from snapshot_order import snapshot_sort_key  # noqa: E402
import f1_commits  # noqa: E402
import screen_meta  # noqa: E402

SCHEMA = "apex-ui-diff/1"   # changes.json shape; documented in docs/AGENTS.md
VERSION = 2
THRESHOLD = 30
MIN_NEIGHBORS = 4
MAX_PCT = 0.1
BLOCK = 16          # px grid for grouping changed pixels into regions
MAX_BOXES = 12
DATA_RE = re.compile(r'<script[^>]*id="apex-data"[^>]*>(.*?)</script>', re.S)
LINK_RE = re.compile(r"<!--snapshot-diff-->.*?<!--/snapshot-diff-->", re.S)
FORMS = tuple(screen_meta.FORMS)


# ---------- pure image diff (unit-tested in tests/snapshot-diff.test.mjs) ----------

def to_rgb(im):
    return np.asarray(im.convert("RGB"), dtype=np.int16)


def change_mask(a, b, thr=THRESHOLD, min_neighbors=MIN_NEIGHBORS):
    """(raw, kept) boolean masks. raw: max channel diff > thr. kept: raw pixels with >= min_neighbors raw
    pixels in their 3x3 block (self included), so isolated / 1-px-wide anti-alias fringes drop out."""
    d = a - b  # per channel instead of .max(axis=2): same mask, a fraction of the time (#77)
    raw = (np.abs(d[..., 0]) > thr) | (np.abs(d[..., 1]) > thr) | (np.abs(d[..., 2]) > thr)
    p = np.pad(raw.astype(np.uint8), 1)
    h, w = raw.shape
    n = sum(p[dy:dy + h, dx:dx + w] for dy in range(3) for dx in range(3))
    return raw, raw & (n >= min_neighbors)


def regions(mask, block=BLOCK, max_boxes=MAX_BOXES):
    """Bounding boxes [x, y, w, h] (px) of changed regions, largest first. Pixels are grouped on a block
    grid, with blocks one apart merged, so a changed label is one box rather than one per glyph."""
    h, w = mask.shape
    gh, gw = -(-h // block), -(-w // block)
    pad = np.zeros((gh * block, gw * block), bool)
    pad[:h, :w] = mask
    grid = pad.reshape(gh, block, gw, block).any(axis=(1, 3))
    seen = np.zeros_like(grid)
    boxes = []
    for y0, x0 in zip(*np.nonzero(grid)):
        if seen[y0, x0]:
            continue
        q = deque([(y0, x0)])
        seen[y0, x0] = True
        cells = []
        while q:
            y, x = q.popleft()
            cells.append((y, x))
            for dy in (-2, -1, 0, 1, 2):
                for dx in (-2, -1, 0, 1, 2):
                    ny, nx = y + dy, x + dx
                    if 0 <= ny < gh and 0 <= nx < gw and grid[ny, nx] and not seen[ny, nx]:
                        seen[ny, nx] = True
                        q.append((ny, nx))
        ys = [c[0] for c in cells]
        xs = [c[1] for c in cells]
        sub = mask[min(ys) * block:(max(ys) + 1) * block, min(xs) * block:(max(xs) + 1) * block]
        sy, sx = np.nonzero(sub)
        bx, by = int(min(xs)) * block + int(sx.min()), int(min(ys)) * block + int(sy.min())
        boxes.append([bx, by, int(sx.max() - sx.min()) + 1, int(sy.max() - sy.min()) + 1])
    boxes.sort(key=lambda b: b[2] * b[3], reverse=True)
    return boxes[:max_boxes]


def heatmap(after, raw, kept):
    """After image greyed and dimmed; noise-only pixels faint blue, counted changes red -> yellow by strength."""
    # == after.mean(axis=2): the sum of three ints is exact in float64, so the result is bit-identical (and faster)
    g = (after[..., 0] + after[..., 1] + after[..., 2]).astype(np.float64)[..., None] / 3 * 0.35 + 20
    out = np.repeat(g, 3, axis=2)
    out[raw & ~kept] = (60, 110, 200)
    out[kept] = (235, 40, 30)
    return Image.fromarray(np.clip(out, 0, 255).astype(np.uint8))


def diff_images(before, after, thr=THRESHOLD, min_neighbors=MIN_NEIGHBORS, max_pct=MAX_PCT, lazy_heat=False):
    """Diff two PIL images. A size change resizes `before` onto `after`'s size and always counts as changed.
    lazy_heat: "heat" is a function that draws the heatmap (only changed cells need one)."""
    resized = before.size != after.size
    if resized:
        before = before.resize(after.size, Image.BILINEAR)
    a, b = to_rgb(before), to_rgb(after)
    raw, kept = change_mask(a, b, thr, min_neighbors)
    pct = float(kept.mean() * 100)
    return {
        "pct": round(pct, 3),
        "raw_pct": round(float(raw.mean() * 100), 3),
        "changed": bool(resized or pct > max_pct),
        "resized": resized,
        "size": list(after.size),
        "boxes": regions(kept),
        "heat": (lambda: heatmap(b, raw, kept)) if lazy_heat else heatmap(b, raw, kept),
    }


# ---------- manifests (snapshot or candidate) ----------

def cas_put(store, data, ext=".webp"):
    name = hashlib.sha256(data).hexdigest() + ext
    path = os.path.join(store, name)
    if not os.path.exists(path):
        os.makedirs(store, exist_ok=True)
        tmp = f"{path}.{os.getpid()}.{threading.get_ident()}.tmp"  # diff_cells writes from several threads
        with open(tmp, "wb") as f:
            f.write(data)
        os.replace(tmp, path)
    return name


class Store:
    """Content-addressed image store plus the URL prefix that reaches it from the output dir
    (so every image URL in changes.json and index.html is relative to the file itself)."""

    def __init__(self, store_dir, out_dir):
        self.dir = os.path.abspath(store_dir)
        self.url = os.path.relpath(self.dir, os.path.abspath(out_dir)).replace(os.sep, "/") + "/"

    def put(self, data, ext=".webp"):
        return self.url + cas_put(self.dir, data, ext)

    def ref(self, path, copy=True):
        """URL of an image file, copying it into the store if needed (copy=False: None unless it is
        already there, so new/gone cells never grow the store)."""
        if os.path.dirname(os.path.abspath(path)) == self.dir:
            return self.url + os.path.basename(path)
        if not copy:
            return None
        with open(path, "rb") as f:
            return self.put(f.read(), os.path.splitext(path)[1].lower() or ".webp")


def list_snapshots(site):
    root = os.path.join(site, "snapshots")
    out = []
    for d in os.listdir(root) if os.path.isdir(root) else []:
        mp = os.path.join(root, d, "meta.json")
        if os.path.isfile(mp):
            with open(mp) as f:
                out.append((snapshot_sort_key(d, json.load(f)), d))
    return [d for _, d in sorted(out)]  # oldest first


def load_manifest(path):
    """(compare data, dir its image paths are relative to) from any of: a snapshot or candidate dir
    (<dir>/compare/index.html, as site/snapshots/<id>/ and candidates/<id>/ have), a compare index.html,
    or a build-compare-site.py --manifest JSON (with pairs/singles)."""
    p = path
    if os.path.isdir(p):
        p = os.path.join(p, "compare", "index.html") if os.path.isdir(os.path.join(p, "compare")) else os.path.join(p, "index.html")
    if not os.path.isfile(p):
        return None, None
    with open(p, encoding="utf-8") as f:
        t = f.read()
    if p.endswith(".json"):
        return json.loads(t), os.path.dirname(os.path.abspath(p))
    m = DATA_RE.search(t)
    return (json.loads(m.group(1)) if m else None), os.path.dirname(os.path.abspath(p))


def cells_from(data, comp):
    """{cell key: entry} for every screenshot in compare data. Key = "<id stem>|<form>|<profile>".
    Pairs give two cells (default, bryce) at full web size; singles of manual snapshots only ship a thumbnail."""
    out = {}
    for e in ((data or {}).get("pairs") or []) + ((data or {}).get("singles") or []):
        form = e.get("viewport")
        stem = e["id"].rsplit("__", 1)[0]
        src = e.get("src") or {}
        profiles = [e["single"]] if e.get("single") else ["default", "bryce"]
        for prof in profiles:
            rel, res = (src.get(prof), "full") if src.get(prof) else (src.get(prof + "Thumb"), "thumb")
            if not rel:
                continue
            path = os.path.normpath(os.path.join(comp, rel))
            if not os.path.isfile(path):
                continue
            out[f"{stem}|{form}|{prof}"] = {
                "key": f"{stem}|{form}|{prof}", "id": stem, "screen": e.get("screen", stem),
                "label": e.get("label", stem), "area": e.get("area", ""), "form": form,
                "profile": prof, "res": res, "path": path,
            }
    return out


def cells(site, sid):
    return cells_from(*load_manifest(os.path.join(site, "snapshots", sid)))


def base_name(screen):
    """Screen name without its --mid/--bottom state, hyphens dropped: manual snapshots say camera-tuner,
    the in-repo capture (and config/capture.json "unstable") says cameratuner."""
    return screen.split("--", 1)[0].replace("-", "")


def crop_pair(bi, ai, box, pad=24, max_w=720):
    """Before | after crop of one region (padded), side by side on a dark gutter: cheap for an agent to read."""
    w, h = ai.size
    x0, y0 = max(0, box[0] - pad), max(0, box[1] - pad)
    x1, y1 = min(w, box[0] + box[2] + pad), min(h, box[1] + box[3] + pad)
    b, a = bi.convert("RGB").crop((x0, y0, x1, y1)), ai.convert("RGB").crop((x0, y0, x1, y1))
    cw, ch = b.size
    sheet = Image.new("RGB", (cw * 2 + 6, ch), (225, 6, 0))
    sheet.paste(b, (0, 0))
    sheet.paste(a, (cw + 6, 0))
    if sheet.width > max_w:
        sheet = sheet.resize((max_w, max(1, round(sheet.height * max_w / sheet.width))), Image.LANCZOS)
    buf = io.BytesIO()
    sheet.save(buf, "WEBP", quality=80, method=4)
    return buf.getvalue()


def contact_sheet(rows, out_dir, limit=24, th=150):
    """contact.webp: one strip per changed cell (biggest first): before | after | heatmap at th px tall, with
    its rank, cell key and percent. One image an agent can read to see a whole diff."""
    from PIL import ImageDraw
    ch = [r for r in rows if r["status"] == "changed"][:limit]
    if not ch:
        return None
    strips = []
    for i, r in enumerate(ch, 1):
        ims = []
        for k in ("before", "after", "heat"):
            im = Image.open(os.path.normpath(os.path.join(out_dir, r[k]))).convert("RGB")
            ims.append(im.resize((max(1, round(im.width * th / im.height)), th), Image.LANCZOS))
        s = Image.new("RGB", (sum(im.width for im in ims) + 12, th + 18), (20, 22, 27))
        x = 0
        for im in ims:
            s.paste(im, (x, 18))
            x += im.width + 6
        ImageDraw.Draw(s).text((4, 3), f"#{i} {r['key']}  {r['pct']}%  ({len(r.get('boxes') or [])} regions)", fill=(240, 180, 40))
        strips.append(s)
    W = min(1600, max(s.width for s in strips))
    strips = [s if s.width <= W else s.resize((W, round(s.height * W / s.width)), Image.LANCZOS) for s in strips]
    sheet = Image.new("RGB", (W, sum(s.height + 4 for s in strips)), (10, 11, 14))
    y = 0
    for s in strips:
        sheet.paste(s, (0, y))
        y += s.height + 4
    sheet.save(os.path.join(out_dir, "contact.webp"), "WEBP", quality=75, method=4)
    return "contact.webp"


def diff_cells(cur, old, store, unstable=(), workers=None):
    """Rows for every cell key in either side, biggest change first (see SCHEMA in docs/AGENTS.md).
    Cells are diffed on a thread pool (PIL decode/encode and numpy release the GIL); the rows do not
    depend on the order they finish in."""

    def one(key):
        c, o = cur.get(key), old.get(key)
        e = c or o
        row = {k: e[k] for k in ("key", "id", "screen", "label", "area", "form", "profile")}
        row["unstable"] = base_name(e["screen"]) in unstable or base_name(e["id"]) in unstable
        if not o:
            row.update(status="added", after=store.ref(c["path"], copy=False))
        elif not c:
            row.update(status="removed", before=store.ref(o["path"], copy=False))
        else:
            with open(c["path"], "rb") as f:
                cb = f.read()
            with open(o["path"], "rb") as f:
                ob = f.read()
            if cb == ob:
                row.update(status="unchanged", pct=0.0)
            else:
                bi, ai = Image.open(io.BytesIO(ob)), Image.open(io.BytesIO(cb))
                if c["res"] != o["res"]:  # one side only has a thumbnail: compare at thumbnail size
                    small = min(bi.size, ai.size)
                    bi, ai = bi.resize(small, Image.LANCZOS), ai.resize(small, Image.LANCZOS)
                    row["note"] = "compared at thumbnail size"
                d = diff_images(bi, ai, lazy_heat=True)
                row.update(pct=d["pct"], raw_pct=d["raw_pct"], size=d["size"], boxes=d["boxes"],
                           resized=d["resized"], res="thumb" if "thumb" in (c["res"], o["res"]) else "full")
                if d["changed"]:
                    buf = io.BytesIO()
                    d["heat"]().save(buf, "WEBP", quality=70, method=4)
                    if d["resized"]:
                        bi = bi.resize(ai.size, Image.BILINEAR)
                    row.update(status="changed", before=store.ref(o["path"]), after=store.ref(c["path"]),
                               heat=store.put(buf.getvalue()),
                               crops=[store.put(crop_pair(bi, ai, b)) for b in d["boxes"][:3]])
                else:
                    row.update(status="unchanged")
                    row.pop("boxes", None)
        if row["unstable"] and row["status"] == "changed":
            row["status"] = "unstable"
        return row

    keys = sorted(set(cur) | set(old))
    with ThreadPoolExecutor(max_workers=workers or min(8, os.cpu_count() or 1)) as pool:
        rows = list(pool.map(one, keys))
    rows.sort(key=lambda r: (-(r.get("pct") or 0), r["key"]))
    return rows


def result(rows, snapshot, base, unstable, baseline_path=None, candidate_path=None):
    counts = {s: sum(r["status"] == s for r in rows) for s in ("changed", "unchanged", "added", "removed", "unstable")}
    return {"schema": SCHEMA, "version": VERSION, "snapshot": snapshot, "base": base,
            "baseline_path": baseline_path, "candidate_path": candidate_path,
            "threshold": THRESHOLD, "min_neighbors": MIN_NEIGHBORS, "max_pct": MAX_PCT,
            "unstable_screens": sorted(unstable), "counts": counts,
            "screens_changed": len({r["id"] for r in rows if r["status"] == "changed"}),
            "contact": None, "rows": rows}


def diff_snapshots(site, sid, base, out_dir, unstable=(), log=lambda *a: None):
    store = Store(os.path.join(site, "assets"), out_dir)
    res = result(diff_cells(cells(site, sid), cells(site, base), store, unstable), sid, base, unstable)
    log(f"{sid} vs {base}: {res['counts']}")
    return res


# ---------- page ----------

def commits_html(res, limit=60):
    """The f1-game PRs and commits of this range (#129 W10) as a folded block; "" when changes.json has none."""
    cr = res.get("commit_range")
    if not cr:
        return ""
    e = lambda v: html.escape(str(v), quote=True)
    prs, commits = res.get("prs") or [], res.get("commits") or []
    total = cr.get("total") if cr.get("total") is not None else len(commits)
    rng = f'<code>{e((cr.get("base_sha") or "?")[:10])}..{e((cr.get("head_sha") or "?")[:10])}</code>'
    if cr.get("compare_url"):
        rng = f'<a href="{e(cr["compare_url"])}">{rng}</a>'
    head = f'f1-game since the previous snapshot: {len(prs)} PR{"" if len(prs) == 1 else "s"}, {total} commit{"" if total == 1 else "s"}'
    body = [f'<p class="note">Range {rng}' + (f' &middot; could not read the commits: {e(cr["error"])}' if cr.get("error") else "")
            + (f' &middot; first {len(commits)} listed' if cr.get("truncated") else "") + "</p>"]
    if prs:
        body.append('<ul class="prs">' + "".join(
            f'<li><a href="{e(p["url"])}">#{e(p["number"])}</a> {e(p.get("title") or "")}</li>' for p in prs) + "</ul>")
    if commits:
        body.append(f'<details class="more"><summary>{len(commits)} commit{"" if len(commits) == 1 else "s"}</summary><ul class="prs">' + "".join(
            f'<li><a href="{e(c["url"])}"><code>{e(c["short"])}</code></a> {e(c.get("subject") or "")}</li>' for c in commits[:limit])
            + (f'<li>+{len(commits) - limit} more in changes.json</li>' if len(commits) > limit else "") + "</ul></details>")
    return f'<details class="more" id="commits"><summary>{head}</summary>{"".join(body)}</details>'


def render(res, title, sub, nav):
    data = json.dumps(res, separators=(",", ":"), ensure_ascii=False).replace("</", "<\\/")
    return PAGE.replace("{{TITLE}}", html.escape(title)).replace("{{SUB}}", sub).replace("{{NAV}}", nav) \
        .replace("{{COMMITS}}", commits_html(res)) \
        .replace("{{H1}}", html.escape(res["snapshot"])).replace("{{DATA}}", data)


def snapshot_page(res, meta, base_meta, depth, others=()):
    e = lambda v: html.escape(str(v), quote=True)
    up = "../" * depth            # from changes/ (depth 1) or changes/vs-x/ (depth 2) back to the snapshot dir
    root = up + "../../"
    sid, base = res["snapshot"], res["base"]
    word = "previous" if depth == 1 else "older"
    when = base_meta.get("captured_at_pt", "")
    sub = (f'Compared with the {word} snapshot <code>{e(base)}</code>{f" ({e(when)})" if when else ""}'
           f' &middot; this one {e(meta.get("captured_at_pt", ""))}')
    nav = (f'<a href="{root}" data-history="{root}history.json">&larr; Archive</a><a href="{up}compare/">Compare site (this snapshot)</a>'
           f'<a href="{root}snapshots/{e(base)}/compare/" data-pruned="{e(base)}">Compare site ({word})</a>'
           + "".join(f'<a href="{"" if depth == 1 else "../"}vs-{e(o)}/">vs {e(o)}</a>' for o in others)
           + ('<a href="../">vs previous</a>' if depth == 2 else "")
           + '<a href="changes.json">changes.json</a>' + ('<a href="contact.webp">Contact sheet</a>' if res.get("contact") else ""))
    title = f"Changes {meta.get('short_sha', sid)} vs {base_meta.get('short_sha', base)}"
    return render(res, title, sub, nav)


def link_compare(site, sid):
    """Put (or refresh) a 'What changed' link in the snapshot's compare page header. Idempotent."""
    idx = os.path.join(site, "snapshots", sid, "compare", "index.html")
    if not os.path.isfile(idx):
        return
    with open(idx, encoding="utf-8") as f:
        t = f.read()
    link = ('<!--snapshot-diff--><a class="chip" id="changesLink" href="../changes/" '
            'style="display:inline-flex;align-items:center;min-height:36px;margin:6px 0;text-decoration:none">'
            'What changed since the last snapshot &rarr;</a><!--/snapshot-diff-->')
    if LINK_RE.search(t):
        n = LINK_RE.sub(link, t)
    elif '<div class="sub" id="sub"></div>' in t:
        n = t.replace('<div class="sub" id="sub"></div>', '<div class="sub" id="sub"></div>\n  ' + link, 1)
    else:
        return
    if n != t:
        with open(idx, "w", encoding="utf-8") as f:
            f.write(n)


def bases_of(snap):
    """Older bases this snapshot was also diffed against (its changes/vs-<id>/ dirs)."""
    return sorted(os.path.basename(d)[3:] for d in glob.glob(os.path.join(snap, "changes", "vs-*")) if os.path.isdir(d))


def load_json(p):
    try:
        with open(p) as f:
            return json.load(f)
    except (OSError, ValueError):
        return None


def write_json(path, res):
    with open(path, "w") as f:
        json.dump(res, f, indent=0, separators=(",", ":"))
        f.write("\n")


def add_commits(res, meta, bmeta, fetch=None):
    """Set res commit_range / commits / prs (#129 W10) for bmeta's sha..meta's sha. True when res changed.

    Kept when already fetched for the same (base, head) without an error; fetch(repo, base, head) is
    f1_commits.commit_range (tests pass a stub)."""
    head = meta.get("sha")
    old = res.get("commit_range") or {}
    base = bmeta.get("sha") or old.get("base_sha") or f1_commits.sha_from_snapshot_id(res.get("base"))
    if not (head and base):
        return False
    if "commits" in res and not old.get("error") and old.get("head_sha") == head and old.get("base_sha") == base:
        return False
    r = (fetch or f1_commits.commit_range)(meta.get("source_repo") or "brycejmurrin/f1-game", base, head)
    res["commit_range"] = {k: r.get(k) for k in ("base_sha", "head_sha", "compare_url", "source", "total", "truncated", "error")}
    res["commits"], res["prs"] = r.get("commits") or [], r.get("prs") or []
    return True


def build(site, sid, base, out_dir, depth, unstable, force, log, others=(), pages_only=False, commits=False):
    """Write out_dir/changes.json (reused when base, VERSION and the unstable list match, unless force),
    contact.webp and index.html. pages_only: only re-render index.html from an existing changes.json.
    commits: add the f1-game commits / PRs of the range (add_commits; kept across reuse)."""
    jp = os.path.join(out_dir, "changes.json")
    res = load_json(jp)
    if pages_only and res:
        pass
    elif (force or not res or res.get("base") != base or res.get("version") != VERSION
            or res.get("unstable_screens") != sorted(unstable)):  # config/capture.json "unstable" changed
        os.makedirs(out_dir, exist_ok=True)
        old = res or {}
        res = diff_snapshots(site, sid, base, out_dir, unstable, log)
        res["contact"] = contact_sheet(res["rows"], out_dir)
        for k in ("commit_range", "commits", "prs"):   # same base: the range is still right (add_commits checks)
            if k in old and old.get("base") == base:
                res[k] = old[k]
        write_json(jp, res)
    meta = load_json(os.path.join(site, "snapshots", sid, "meta.json")) or {}
    bmeta = load_json(os.path.join(site, "snapshots", base, "meta.json")) or {}
    if commits and not pages_only and add_commits(res, meta, bmeta):
        cr = res["commit_range"]
        log(f"{sid}: {len(res['commits'])} f1-game commit(s), {len(res['prs'])} PR(s) since {base}"
            + (f" (error: {cr['error']})" if cr.get("error") else ""))
        write_json(jp, res)
    if not bmeta and os.path.isfile(os.path.join(out_dir, "index.html")):
        # The base is pruned already (pages_only): keep the capture time the old page showed.
        with open(os.path.join(out_dir, "index.html"), encoding="utf-8") as f:
            m = re.search(r"</code> \(([^)<]+)\) &middot; this one", f.read())
        if m:
            bmeta = {"captured_at_pt": html.unescape(m.group(1))}
    with open(os.path.join(out_dir, "index.html"), "w", encoding="utf-8") as f:
        f.write(snapshot_page(res, meta, bmeta, depth, others))
    return res


def brief(res, top=20):
    """What the CLI prints: counts plus the top changed cells with their crops (paths relative to changes.json)."""
    keep = ("key", "label", "pct", "boxes", "crops", "heat", "note")
    return {"snapshot": res["snapshot"], "base": res["base"], "counts": res["counts"],
            "screens_changed": res["screens_changed"], "contact": res.get("contact"),
            "top": [{k: r[k] for k in keep if k in r} for r in res["rows"] if r["status"] == "changed"][:top],
            "added": [r["key"] for r in res["rows"] if r["status"] == "added"][:top],
            "removed": [r["key"] for r in res["rows"] if r["status"] == "removed"][:top]}


def planned_base(cand_path):
    """The baseline a candidate was planned against when it was replaced during the capture (#205), else None."""
    try:
        with open(os.path.join(cand_path, "meta.json"), encoding="utf-8") as f:
            return str(json.load(f)["candidate"]["planned_base"]["id"])
    except (OSError, ValueError, KeyError, TypeError):
        return None


def run_pair(args, unstable, log):
    """Agent mode: any baseline manifest vs any candidate manifest -> --out (changes.json, contact.webp, index.html)."""
    order = list_snapshots(args.site)
    base_path = args.baseline
    if base_path in (None, "latest"):
        if not order:
            sys.exit("no snapshots in --site to use as the baseline")
        base_path = os.path.join(args.site, "snapshots", order[-1])
    elif not os.path.exists(base_path) and base_path in order:
        base_path = os.path.join(args.site, "snapshots", base_path)
    cand_path = args.candidate
    if not os.path.exists(cand_path) and cand_path in order:
        cand_path = os.path.join(args.site, "snapshots", cand_path)
    old, cur = cells_from(*load_manifest(base_path)), cells_from(*load_manifest(cand_path))
    if not old or not cur:
        sys.exit(f"no compare data in {base_path if not old else cand_path} (want a dir with compare/index.html, "
                 "a compare index.html, or a compare-manifest JSON)")
    out = args.out or os.path.join(cand_path if os.path.isdir(cand_path) else os.path.dirname(cand_path), "changes")
    os.makedirs(out, exist_ok=True)
    store = Store(args.store or os.path.join(out, "assets"), out)
    name = lambda p: os.path.basename(os.path.normpath(p if os.path.isdir(p) else os.path.dirname(os.path.dirname(p)) or p))
    res = result(diff_cells(cur, old, store, unstable), name(cand_path), name(base_path), unstable,
                 os.path.abspath(base_path), os.path.abspath(cand_path))
    res["contact"] = contact_sheet(res["rows"], out)
    write_json(os.path.join(out, "changes.json"), res)
    nav = '<a href="changes.json">changes.json</a>' + ('<a href="contact.webp">Contact sheet</a>' if res["contact"] else "")
    sub = f'Candidate <code>{html.escape(res["snapshot"])}</code> vs baseline <code>{html.escape(res["base"])}</code>'
    planned = planned_base(cand_path)
    if planned and planned != res["base"]:
        sub += (f'. Planned against <code>{html.escape(planned)}</code>, which a newer snapshot replaced during the capture, '
                'so changes that shipped in between can show here too')
    with open(os.path.join(out, "index.html"), "w", encoding="utf-8") as f:
        f.write(render(res, f"Changes {res['snapshot']} vs {res['base']}", sub, nav))
    log(f"{res['snapshot']} vs {res['base']}: {res['counts']} -> {out}")
    print(json.dumps({"out": os.path.abspath(out), **brief(res, args.top)}, indent=1))
    return 1 if args.fail_on_change and res["counts"]["changed"] else 0


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--site", default=os.path.join(ROOT, "site"))
    ap.add_argument("--snapshot", action="append", default=None, help="only this snapshot (repeatable)")
    ap.add_argument("--manifest", default=os.path.join(ROOT, "config", "snapshot-diff.json"))
    ap.add_argument("--config", default=os.path.join(ROOT, "config", "capture.json"))
    ap.add_argument("--force", action="store_true", help="recompute even when changes.json is current")
    ap.add_argument("--commits", action="store_true",
                    help="add the f1-game commits and PRs between the two snapshots' SHAs (GitHub API, read only)")
    ap.add_argument("--pages-only", action="store_true",
                    help="only re-render index.html from each existing changes.json (the base may be pruned already)")
    ag = ap.add_argument_group("agent mode: any two manifests (snapshot dir, candidates/<id>/, compare index.html "
                               "or compare-manifest JSON; a snapshot id also works)")
    ag.add_argument("--candidate", help="the new UI to check")
    ag.add_argument("--baseline", default=None, help="what to compare against (default: latest snapshot in --site)")
    ag.add_argument("--out", default=None, help="output dir (default: <candidate dir>/changes)")
    ag.add_argument("--store", default=None, help="image store (default: <out>/assets)")
    ag.add_argument("--top", type=int, default=20, help="changed cells listed on stdout")
    ag.add_argument("--fail-on-change", action="store_true", help="exit 1 when any cell changed")
    args = ap.parse_args()
    log = lambda *a: print(*a, file=sys.stderr)
    unstable = {base_name(s) for s in (load_json(args.config) or {}).get("unstable", {})}
    if args.candidate:
        sys.exit(run_pair(args, unstable, log))
    order = list_snapshots(args.site)
    todo = args.snapshot or order
    extra = (load_json(args.manifest) or {}).get("pairs", [])
    summary = {}
    for sid in todo:
        if sid not in order:
            sys.exit(f"unknown snapshot {sid}")
        i = order.index(sid)
        snap = os.path.join(args.site, "snapshots", sid)
        if args.pages_only:
            for jp in glob.glob(os.path.join(snap, "changes", "**", "changes.json"), recursive=True):
                res, out_dir = load_json(jp), os.path.dirname(jp)
                if not res or not res.get("base"):
                    continue
                depth = 1 if os.path.basename(out_dir) == "changes" else 2
                others = [o for o in bases_of(snap) if o != (res["base"] if depth == 2 else None)]
                build(args.site, sid, res["base"], out_dir, depth, unstable, False, log, others, pages_only=True)
                summary.setdefault(sid, {"pages": 0})["pages"] += 1
            continue
        bases = [p["base"] for p in extra if p.get("snapshot") == sid and p.get("base") in order[:i]]
        if i > 0:
            r = build(args.site, sid, order[i - 1], os.path.join(snap, "changes"), 1, unstable, args.force, log, bases,
                      commits=args.commits)
            summary[sid] = {"base": r["base"], **r["counts"]}
            link_compare(args.site, sid)
        for b in bases:
            build(args.site, sid, b, os.path.join(snap, "changes", "vs-" + b), 2, unstable, args.force, log,
                  [o for o in bases if o != b])
    print(json.dumps(summary, indent=1))


PAGE = r"""<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="color-scheme" content="dark light">
<title>{{TITLE}}</title>
<style>
:root{--bg:#0d0f13;--panel:#161a21;--panel2:#1e232c;--text:#eef1f5;--muted:#9aa4b2;--line:#2a313c;--accent:#e10600;--ok:#3fb37f;--warn:#f0b429;--blue:#5a8fd8}
@media (prefers-color-scheme: light){:root:not([data-theme="dark"]){--bg:#f6f7f9;--panel:#fff;--panel2:#eef0f4;--text:#14171c;--muted:#5b6573;--line:#d7dbe2}}
:root[data-theme="light"]{--bg:#f6f7f9;--panel:#fff;--panel2:#eef0f4;--text:#14171c;--muted:#5b6573;--line:#d7dbe2}
*{box-sizing:border-box}
html,body{margin:0;max-width:100%;overflow-x:hidden;background:var(--bg);color:var(--text);font:15px/1.45 -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif}
main{max-width:1100px;margin:0 auto;padding:12px max(16px,env(safe-area-inset-right)) 40px max(16px,env(safe-area-inset-left))}
a{color:inherit}
h1{font-size:1.25rem;margin:4px 0}
.sub{color:var(--muted);font-size:.9rem;overflow-wrap:anywhere}
.nav{display:flex;flex-wrap:wrap;gap:8px;margin:10px 0}
.nav a,.chipbtn{display:inline-flex;align-items:center;min-height:40px;padding:6px 12px;border-radius:10px;background:var(--panel2);border:1px solid var(--line);text-decoration:none;font:inherit;color:var(--text)}
.counts{display:flex;flex-wrap:wrap;gap:6px;margin:8px 0;padding:0;list-style:none}
details.more{margin:6px 0}
details.more>summary{min-height:44px;font-weight:500;color:var(--muted)}
details.more .nav{margin:4px 0 8px}
.nav span.gone{display:inline-flex;align-items:center;min-height:40px;padding:6px 12px;color:var(--muted);border:1px dashed var(--line);border-radius:10px}
.counts li{background:var(--panel);border:1px solid var(--line);border-radius:999px;padding:3px 10px;font-size:.88rem}
.counts b{color:var(--text)}
.filters{display:flex;flex-wrap:wrap;gap:6px;margin:8px 0}
.chipbtn[aria-pressed="true"]{background:var(--accent);border-color:var(--accent);color:#fff}
.note{color:var(--muted);font-size:.85rem}
.card{background:var(--panel);border:1px solid var(--line);border-radius:14px;margin:14px 0;overflow:hidden}
.card h2{font-size:1rem;margin:0}
.head{display:flex;flex-wrap:wrap;align-items:baseline;gap:6px 10px;padding:10px 12px}
.pct{font-weight:700;color:var(--warn)}
.tabs{display:flex;gap:4px;padding:0 12px 8px;overflow-x:auto}
.tabs button{flex:1 0 auto;min-height:40px;min-width:56px;padding:6px 8px;border-radius:10px;border:1px solid var(--line);background:var(--panel2);color:var(--text);font:inherit}
.tabs button[aria-pressed="true"]{background:var(--text);color:var(--bg)}
.stage{position:relative;margin:0 auto;max-width:100%;touch-action:pan-y;user-select:none;-webkit-user-select:none;background:#000}
.stage img{display:block;width:100%;height:auto}
.stage .top{position:absolute;inset:0;width:100%;height:100%}
.mode-wipe .top{clip-path:inset(0 calc(100% - var(--split,50%)) 0 0)}
.mode-wipe .bar{position:absolute;top:0;bottom:0;left:var(--split,50%);width:3px;margin-left:-1px;background:#fff;box-shadow:0 0 4px #000;pointer-events:none}
.mode-wipe .bar::after{content:"\2194";position:absolute;top:50%;left:50%;transform:translate(-50%,-50%);background:#fff;color:#000;border-radius:50%;width:34px;height:34px;display:flex;align-items:center;justify-content:center;font-weight:700}
.mode-overlay .top{opacity:var(--fade,.5)}
.box{position:absolute;border:2px solid var(--warn);border-radius:3px;pointer-events:none;box-shadow:0 0 0 1px #000}
.ctl{display:flex;align-items:center;gap:10px;padding:8px 12px}
.ctl input[type=range]{flex:1;height:32px}
.ctl label{display:inline-flex;align-items:center;gap:6px;min-height:44px;cursor:pointer}
.ctl input[type=checkbox]{width:24px;height:24px;margin:0}
.lbl{position:absolute;top:6px;padding:2px 8px;border-radius:6px;background:rgba(0,0,0,.65);color:#fff;font-size:.78rem;pointer-events:none}
.lbl.l{left:6px}.lbl.r{right:6px}
details{background:var(--panel);border:1px solid var(--line);border-radius:12px;margin:10px 0;padding:0 12px}
summary{min-height:44px;display:flex;align-items:center;cursor:pointer;font-weight:600}
details ul{margin:0 0 10px;padding-left:18px;columns:2 260px;font-size:.88rem;color:var(--muted)}
details ul.prs{columns:1;color:var(--text)}
ul.prs li{margin:4px 0;overflow-wrap:anywhere}
ul.prs a{display:inline-block;min-height:24px}
.empty{padding:20px;text-align:center;color:var(--muted)}
@media (orientation:landscape) and (max-height:500px){.stage{max-width:calc(82dvh * var(--ar,1.78))}}
@media (orientation:portrait){.stage.tall{max-width:min(100%,calc(70dvh * var(--ar,.46)))}}
</style>
</head>
<body>
<main>
<header>
<h1>What changed: <code>{{H1}}</code></h1>
<p class="sub">{{SUB}}</p>
<ul class="counts" id="counts"></ul>
<div class="filters" id="filters" role="group" aria-label="Filter by form and profile"></div>
<details class="more" id="more"><summary>Links and how changes are measured</summary>
<nav class="nav">{{NAV}}</nav>
<p class="note" id="rule"></p>
</details>
{{COMMITS}}
</header>
<section id="list"></section>
<section id="rest"></section>
</main>
<script type="application/json" id="diff-data">{{DATA}}</script>
<script>
(function(){
var D=JSON.parse(document.getElementById("diff-data").textContent),rows=D.rows||[];
function $(id){return document.getElementById(id);}
function esc(s){return String(s==null?"":s).replace(/[&<>"']/g,function(c){return{"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c];});}
function fmt(p){return p==null?"–":(p>=10?p.toFixed(1):p.toFixed(2))+"%";}
var c=D.counts||{};
// Phones: the header folds its links (they filled the first screen). Wide screens: open.
try{if(matchMedia("(min-width:800px)").matches)$("more").open=true;}catch(e){}
// Retention keeps few snapshots: a link to a pruned one would 404. The site's history.json lists what Pages has.
(function(){
  var ls=document.querySelectorAll("a[data-pruned]"),h=document.querySelector("a[data-history]");
  if(!ls.length||!h||!window.fetch)return;
  fetch(h.getAttribute("data-history")).then(function(r){return r.ok?r.json():null;}).then(function(j){
    if(!j||!j.snapshots)return;var have={};j.snapshots.forEach(function(x){have[x.snapshot_id]=1;});
    [].forEach.call(ls,function(a){if(have[a.dataset.pruned])return;var s=document.createElement("span");s.className="gone";
      s.textContent=a.textContent+": pruned";s.title=a.dataset.pruned+" is no longer on Pages (git history keeps it)";a.replaceWith(s);});
  },function(){});
})();
$("counts").innerHTML=[["changed","changed"],["unchanged","unchanged"],["added","new"],["removed","gone"],["unstable","3D-canvas (not compared)"]]
  .map(function(k){return "<li><b>"+(c[k[0]]||0)+"</b> "+k[1]+"</li>";}).join("")+"<li><b>"+D.screens_changed+"</b> screens changed</li>";
$("rule").textContent="Changed = more than "+D.max_pct+"% of pixels differ by more than "+D.threshold+" (max RGB channel), counting a pixel only when "+D.min_neighbors+"+ of its 3×3 block differ (drops anti-alias fringes). Cell = screen × form × profile.";
var F={form:"all",profile:"all"};
var forms=["all"],profs=["all"];
rows.forEach(function(r){if(forms.indexOf(r.form)<0)forms.push(r.form);if(profs.indexOf(r.profile)<0)profs.push(r.profile);});
function chips(kind,vals){vals.forEach(function(v){var b=document.createElement("button");b.type="button";b.className="chipbtn";b.textContent=v==="all"?"All "+kind+"s":v;b.dataset.k=kind;b.dataset.v=v;b.setAttribute("aria-pressed",String(F[kind]===v));b.onclick=function(){F[kind]=v;[].forEach.call($("filters").querySelectorAll('[data-k="'+kind+'"]'),function(x){x.setAttribute("aria-pressed",String(x.dataset.v===v));});draw();};$("filters").appendChild(b);});}
chips("form",forms);chips("profile",profs);
function keep(r){return (F.form==="all"||r.form===F.form)&&(F.profile==="all"||r.profile===F.profile);}
var io="IntersectionObserver" in window?new IntersectionObserver(function(es){es.forEach(function(e){if(e.isIntersecting){fill(e.target);io.unobserve(e.target);}});},{rootMargin:"300px 0px"}):null;
function card(r){
  var sz=r.size||[16,9];
  // The stage is sized before its images load, so only cards near the viewport fill (they all did at 0 px tall).
  var el=document.createElement("article");el.className="card";el.id="c-"+r.key.replace(/[^a-z0-9_-]/gi,"_");
  el.innerHTML='<div class="head"><h2>'+esc(r.label)+'</h2><span class="note">'+esc(r.id)+" · "+esc(r.form)+" · "+esc(r.profile)+(r.res==="thumb"?" · thumbnail":"")+(r.resized?" · size changed":"")+'</span><span class="pct">'+fmt(r.pct)+'</span><span class="note">'+(r.boxes||[]).length+' region'+((r.boxes||[]).length===1?"":"s")+'</span></div>'
   +'<div class="tabs" role="group" aria-label="View">'+["wipe","overlay","before","after","heat"].map(function(m){return '<button type="button" data-m="'+m+'" aria-pressed="'+(m==="wipe")+'">'+{wipe:"Wipe",overlay:"Overlay",before:"Before",after:"After",heat:"Heatmap"}[m]+'</button>';}).join("")+'</div>'
   +'<div class="stage mode-wipe'+(sz[1]>sz[0]?" tall":"")+'" style="--ar:'+(sz[0]/sz[1]).toFixed(3)+';aspect-ratio:'+sz[0]+'/'+sz[1]+'"></div><div class="ctl"><span class="note" data-cl>Drag</span><input type="range" min="0" max="100" value="50" aria-label="Wipe position"><label class="note"><input type="checkbox" data-bx checked> boxes</label></div>';
  el._r=r;return el;
}
function fill(el){
  var r=el._r,st=el.querySelector(".stage"),size=r.size||[16,9];
  st.style.setProperty("--ar",(size[0]/size[1]).toFixed(3));if(size[1]>size[0])st.classList.add("tall");
  st.innerHTML='<img alt="before" class="base" src="'+esc(r.before)+'" width="'+size[0]+'" height="'+size[1]+'" loading="lazy" decoding="async"><img alt="after" class="top" src="'+esc(r.after)+'" width="'+size[0]+'" height="'+size[1]+'" loading="lazy" decoding="async"><div class="bar"></div><span class="lbl l">Before</span><span class="lbl r">After</span>'
   +(r.boxes||[]).map(function(b){return '<div class="box" style="left:'+(b[0]/size[0]*100)+'%;top:'+(b[1]/size[1]*100)+'%;width:'+(b[2]/size[0]*100)+'%;height:'+(b[3]/size[1]*100)+'%"></div>';}).join("");
  var base=st.querySelector(".base"),top=st.querySelector(".top"),rng=el.querySelector("input[type=range]"),mode="wipe";
  function setMode(m){mode=m;[].forEach.call(el.querySelectorAll(".tabs button"),function(b){b.setAttribute("aria-pressed",String(b.dataset.m===m));});
    st.className="stage mode-"+m+(size[1]>size[0]?" tall":"");
    base.src=m==="after"?r.after:(m==="heat"?r.heat:r.before);
    top.style.display=(m==="wipe"||m==="overlay")?"":"none";
    el.querySelector(".lbl.l").textContent=m==="wipe"||m==="overlay"||m==="before"?"Before":(m==="after"?"After":"Heatmap");
    el.querySelector(".lbl.r").style.display=(m==="wipe")?"":"none";
    el.querySelector(".ctl").style.display=(m==="wipe"||m==="overlay")?"":"none";
    el.querySelector("[data-cl]").textContent=m==="wipe"?"Drag / slide":"Fade";
    rng.setAttribute("aria-label",m==="wipe"?"Wipe position":"After opacity");apply();}
  function apply(){var v=+rng.value;st.style.setProperty("--split",v+"%");st.style.setProperty("--fade",v/100);}
  rng.oninput=apply;
  el.querySelector(".tabs").onclick=function(e){var b=e.target.closest("button");if(b)setMode(b.dataset.m);};
  el.querySelector("[data-bx]").onchange=function(e){[].forEach.call(st.querySelectorAll(".box"),function(x){x.style.display=e.target.checked?"":"none";});};
  var drag=null;
  function pos(x){var b=st.getBoundingClientRect();if(!b.width)return;rng.value=Math.max(0,Math.min(100,(x-b.left)/b.width*100));apply();}
  st.addEventListener("pointerdown",function(e){if(mode!=="wipe"&&mode!=="overlay")return;drag={id:e.pointerId,x:e.clientX,y:e.clientY,on:e.pointerType==="mouse"};if(drag.on){pos(e.clientX);}});
  st.addEventListener("pointermove",function(e){if(!drag||e.pointerId!==drag.id)return;
    if(!drag.on){var dx=Math.abs(e.clientX-drag.x),dy=Math.abs(e.clientY-drag.y);if(dx>8&&dx>dy){drag.on=true;try{st.setPointerCapture(e.pointerId);}catch(err){}}else if(dy>8){drag=null;return;}}
    if(drag.on)pos(e.clientX);});
  function end(){drag=null;}
  st.addEventListener("pointerup",function(e){if(drag&&!drag.on&&e.pointerType!=="mouse")pos(e.clientX);end();});
  st.addEventListener("pointercancel",end);
  setMode("wipe");
}
function draw(){
  var list=$("list"),rest=$("rest");list.innerHTML="";rest.innerHTML="";
  var vis=rows.filter(keep),ch=vis.filter(function(r){return r.status==="changed";});
  if(!ch.length)list.innerHTML='<div class="card empty">No screen changed beyond the noise threshold'+(F.form!=="all"||F.profile!=="all"?" for this filter":"")+".</div>";
  ch.forEach(function(r){var el=card(r);list.appendChild(el);if(io)io.observe(el);else fill(el);});
  [["unchanged","Unchanged"],["added","New in this snapshot"],["removed","Gone since the previous snapshot"],["unstable","3D-canvas screens that differ (noisy run to run; not counted)"]].forEach(function(g){
    var it=vis.filter(function(r){return r.status===g[0];});if(!it.length)return;
    var d=document.createElement("details");d.innerHTML="<summary>"+it.length+" "+g[1]+"</summary><ul>"+it.map(function(r){
      var link=r.after||r.before;return "<li>"+(link?'<a href="'+esc(link)+'">':"")+esc(r.id)+" · "+esc(r.form)+" · "+esc(r.profile)+(link?"</a>":"")+(r.pct?" ("+fmt(r.pct)+")":"")+"</li>";}).join("")+"</ul>";
    rest.appendChild(d);});
}
draw();
// Deep links (screens/<id>.json links.changes: #c-<screen>_<form>_<profile>): the cards are built above, after
// the browser's own fragment scroll, so scroll to the card here.
(function(){var h=location.hash.slice(1);if(!h)return;var el=document.getElementById(decodeURIComponent(h));
  if(el&&el.scrollIntoView){if(el.tagName==="DETAILS")el.open=true;setTimeout(function(){el.scrollIntoView();},0);}})();
})();
</script>
</body>
</html>
"""

if __name__ == "__main__":
    main()
