#!/usr/bin/env python3
"""Write a prefilled `review-flag` issue for one screen of a snapshot or candidate. No browser, no token.

For agents (and people) who found a UI problem in the archive and want to file it:

  python3 scripts/agent/flag-screen.py 2026-12-18-b6020dde34 settings bryce/landscape --note "Toggle labels clipped" \\
      --format json | gh api repos/brycejmurrin/f1-game-ui-archive/issues --input -

<target> is a snapshot id, a candidate id, "candidates/<id>" or "snapshots/<id>" (looked up under --site).
<cell> is "<profile>/<form>" (default|bryce / landscape|portrait|desktop); either part may be left out.
The body is the same template as the review page's Flag button (site/review/review-core.mjs flagIssue;
tests/review.test.mjs checks the two match): screen, cell, review deep link, f1-game commit, optional crop,
image links (this capture and its baseline), and the note.

--format body (default) prints the Markdown body; title prints the title; json prints {title, body, labels}
for `gh api .../issues --input -`; url prints a github.com/.../issues/new link with everything prefilled.
Exit 2 when the target, screen or cell is not found. Standard library only.
"""
import argparse
import hashlib
import json
import os
import re
import sys
from pathlib import Path
from urllib.parse import quote_plus, urljoin

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "site"))
from snapshot_order import snapshot_sort_key  # noqa: E402
import screen_meta  # noqa: E402

ROOT = Path(__file__).resolve().parents[2]
PAGES = "https://brycejmurrin.github.io/f1-game-ui-archive/"
ARCHIVE_REPO = "brycejmurrin/f1-game-ui-archive"
FLAG_LABEL = "review-flag"
# preference order when a flag names no form (Bryce plays landscape); every form of screen_meta.FORMS
FORMS = ["landscape", "portrait", "desktop"] + [f for f in screen_meta.FORMS if f not in ("landscape", "portrait", "desktop")]
PROFILES = list(screen_meta.PROFILES)  # config/capture.json profiles (+ light, #129 W12)
DATA_RE = re.compile(r'<script id="apex-data" type="application/json">(.*?)</script>', re.S)


class NotFound(Exception):
    pass


def parse_cell(cell):
    out = {"profile": None, "form": None}
    for part in re.split(r"[/_:\s-]+", str(cell or "").lower()):
        if part in PROFILES:
            out["profile"] = part
        elif part in FORMS:
            out["form"] = part
    return out


def qs(pairs):
    """URLSearchParams.toString() for the characters screen ids and cells use, with '/' kept (buildHash)."""
    return "&".join(f"{quote_plus(k, safe='*')}={quote_plus(v, safe='*')}" for k, v in pairs).replace("%2F", "/")


def locate(site, target):
    """(kind, id, dir) for a snapshot/candidate id or kind/id."""
    t = target.strip("/")
    m = re.match(r"^(snapshots|candidates)/(.+)$", t)
    tries = [(m.group(1), m.group(2))] if m else [("snapshots", t), ("candidates", t)]
    for kind, sid in tries:
        d = site / kind / sid
        if (d / "compare" / "index.html").is_file():
            return kind, sid, d
    raise NotFound(f"no snapshot or candidate {target!r} with compare/index.html under {site}")


def load_meta(d):
    p = d / "meta.json"
    return json.loads(p.read_text()) if p.is_file() else {}


def image_url(site, kind, sid, src):
    """Public URL of a compare image. web/... files are packed into assets/<sha256> on Pages, so link that."""
    if src.startswith("web/"):
        f = site / kind / sid / "compare" / src
        if f.is_file():
            return urljoin(PAGES, "assets/" + hashlib.sha256(f.read_bytes()).hexdigest() + (f.suffix.lower() or ".bin"))
    return urljoin(f"{PAGES}{kind}/{sid}/compare/", src)


def load_items(site, kind, sid):
    """{key: item} for one entry, same shape as review-core.mjs buildItems (full image, else thumb)."""
    html = (site / kind / sid / "compare" / "index.html").read_text(encoding="utf-8")
    m = DATA_RE.search(html)
    if not m:
        raise NotFound(f"{kind}/{sid}/compare/index.html has no apex-data block")
    data = json.loads(m.group(1))
    items = {}
    for e in (data.get("pairs") or []) + (data.get("singles") or []):
        img = e.get("img") or e.get("src") or {}
        imgs = {}
        for p in PROFILES:
            u = img.get(p) or img.get(p + "Thumb")
            if u:
                imgs[p] = image_url(site, kind, sid, u)
        if not imgs:
            continue
        key = f"{e['screen']}__{e['viewport']}"
        if key in items:
            for p, u in imgs.items():
                items[key]["imgs"].setdefault(p, u)
            continue
        items[key] = {"key": key, "screen": e["screen"], "label": e.get("label") or e["screen"], "form": e["viewport"], "imgs": imgs}
    return items


def resolve_baseline(site, kind, sid, meta, param=None):
    """Mirror of review-core.mjs resolveBaseline, reading site/ instead of history.json. (dir, id) or None."""
    def parse(v):
        if not v:
            return None
        i = (v.get("snapshot_id") or v.get("id")) if isinstance(v, dict) else str(v)
        if not i:
            return None
        m = re.match(r"^(snapshots|candidates)/(.+?)/?$", i)
        return (m.group(1), m.group(2)) if m else ("snapshots", i)
    explicit = parse(param) or parse(meta.get("baseline") or meta.get("baseline_snapshot") or meta.get("base"))
    if explicit and explicit != (kind, sid):
        return explicit
    snaps = []
    for mp in (site / "snapshots").glob("*/meta.json"):
        snaps.append((snapshot_sort_key(mp.parent.name, json.loads(mp.read_text())), mp.parent.name))
    order = [d for _, d in sorted(snaps, reverse=True)]
    if kind == "candidates":
        return ("snapshots", order[0]) if order else None
    if sid in order and order.index(sid) + 1 < len(order):
        return ("snapshots", order[order.index(sid) + 1])
    return None


def flag_issue(ctx):
    """Same template as review-core.mjs flagIssue. Keep the two in step (tests/review.test.mjs)."""
    item, cell, sid = ctx["item"], ctx["cell"], ctx["snapshotId"]
    who = lambda p: {"bryce": "Bryce", "light": "Light theme"}.get(p, "Default")  # noqa: E731
    kind_word = "Candidate" if ctx.get("kind") == "candidate" else "Snapshot"
    lines = [f"**Screen:** {item['label']} (`{item['screen']}`) · **Cell:** `{cell}` · **{kind_word}:** `{sid}`"]
    if ctx.get("reviewUrl"):
        lines.append(f"**Review link:** {ctx['reviewUrl']}")
    sha = ctx.get("sha") or ""
    if sha:
        lines.append(f"**f1-game commit:** https://github.com/{ctx.get('sourceRepo') or 'brycejmurrin/f1-game'}/commit/{sha} (`{sha}`)")
    crop = ctx.get("crop")
    if crop:
        lines.append(f"**Crop:** x={crop['x']} y={crop['y']} w={crop['w']} h={crop['h']} (px on the full image)")
    lines += ["", "**Images**"]
    for p in PROFILES:
        if item["imgs"].get(p):
            lines.append(f"- {who(p)}: {item['imgs'][p]}")
    prev = ctx.get("prevId")
    for p in PROFILES:
        if (item.get("before") or {}).get(p):
            lines.append(f"- Before{f' ({prev})' if prev else ''}, {who(p)}: {item['before'][p]}")
    lines += ["", "**What looks wrong?**", ctx.get("note") or "<!-- Describe the problem here: what you expected vs what the screenshot shows. -->", ""]
    return {"title": f"review: {item['screen']} {cell} @ {sid}", "body": "\n".join(lines), "labels": [FLAG_LABEL]}


def parse_crop(s):
    if not s:
        return None
    parts = [p for p in re.split(r"[,\s]+", s.strip()) if p]
    if len(parts) != 4 or not all(re.fullmatch(r"\d+", p) for p in parts):
        raise SystemExit("--crop wants x,y,w,h in whole pixels, e.g. --crop 120,40,600,300")
    return dict(zip("xywh", (int(p) for p in parts)))


def build(site, target, screen, cell, note="", crop=None, base=None):
    kind, sid, d = locate(site, target)
    meta = load_meta(d)
    items = load_items(site, kind, sid)
    want = parse_cell(cell)
    cands = [it for it in items.values() if it["screen"] == screen]
    if not cands:
        raise NotFound(f"screen {screen!r} not in {kind}/{sid} (screens: {', '.join(sorted({i['screen'] for i in items.values()}))})")
    if want["form"]:
        cands = [it for it in cands if it["form"] == want["form"]]
        if not cands:
            raise NotFound(f"{screen!r} has no {want['form']} capture in {kind}/{sid}")
    cands.sort(key=lambda it: FORMS.index(it["form"]) if it["form"] in FORMS else 9)
    item = dict(cands[0])
    profile = want["profile"] or "default"
    if profile not in item["imgs"]:
        profile = next(iter(item["imgs"]))
    cell_out = f"{profile}/{item['form']}"
    bl = resolve_baseline(site, kind, sid, meta, base)
    prev_id = None
    item["before"] = {}
    if bl:
        try:
            p = load_items(site, bl[0], bl[1]).get(item["key"])
        except (OSError, NotFound):
            p = None
        prev_id = bl[1] if bl[0] == "snapshots" else f"candidates/{bl[1]}"
        if p:
            item["before"] = dict(p["imgs"])
    search = "?" + qs([("base", base)]) if base else ""
    review_url = f"{PAGES}{kind}/{sid}/review/{search}#" + qs([("screen", screen), ("cell", cell_out)])
    return flag_issue({
        "snapshotId": sid, "kind": "candidate" if kind == "candidates" else "snapshot",
        "sha": meta.get("sha", ""), "sourceRepo": meta.get("source_repo"), "item": item, "cell": cell_out,
        "reviewUrl": review_url, "prevId": prev_id, "note": note, "crop": crop,
    })


def issue_url(f, repo=ARCHIVE_REPO):
    return f"https://github.com/{repo}/issues/new?" + "&".join(
        f"{k}={quote_plus(v, safe='*')}" for k, v in (("title", f["title"]), ("labels", ",".join(f["labels"])), ("body", f["body"])))


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("target", help="snapshot id, candidate id, or snapshots/<id> / candidates/<id>")
    ap.add_argument("screen", help="screen id, e.g. settings (as in the compare site / review deep link)")
    ap.add_argument("cell", nargs="?", default="", help="<profile>/<form>, e.g. bryce/landscape (default: default profile, first form)")
    ap.add_argument("--note", default="", help="what looks wrong (goes under 'What looks wrong?')")
    ap.add_argument("--crop", help="region of interest x,y,w,h in px on the full image")
    ap.add_argument("--base", help="baseline to compare with (snapshot id or candidates/<id>); default: previous snapshot, or latest for a candidate")
    ap.add_argument("--format", choices=["body", "title", "json", "url"], default="body")
    ap.add_argument("--out", help="write to this file instead of stdout")
    ap.add_argument("--site", default=str(ROOT / "site"))
    a = ap.parse_args(argv)
    try:
        f = build(Path(a.site), a.target, a.screen, a.cell, a.note, parse_crop(a.crop), a.base)
    except NotFound as e:
        print(f"flag-screen: {e}", file=sys.stderr)
        return 2
    out = {"body": f["body"], "title": f["title"] + "\n", "json": json.dumps(f, ensure_ascii=False, indent=1) + "\n", "url": issue_url(f) + "\n"}[a.format]
    if a.out:
        Path(a.out).write_text(out, encoding="utf-8")
    else:
        sys.stdout.write(out)
    return 0


if __name__ == "__main__":
    sys.exit(main())
