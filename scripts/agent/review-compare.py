#!/usr/bin/env python3
"""Compare a baseline with a candidate: print what changed, write side-by-side sheets, optionally a digest.

  python3 scripts/agent/review-compare.py BASELINE CANDIDATE [--screen ID] [--cell default/landscape] [--out DIR] [--json] [--digest]

BASELINE and CANDIDATE are any two manifests: archived snapshot ids, candidate ids (site/candidates/<id>/ or
candidates/<id>/: an f1-game branch, PR head or working tree captured with the same manifest shape), or paths
to a dir holding compare/index.html. Typical: the newest snapshot (site/history.json .latest) vs your candidate. Prints one
line per changed/new/gone (screen, cell), biggest change first. Writes DIR/compare-<n>.jpg (default
DIR: ./review-compare/<A>..<B>/): rows of A | B per changed image, change outlined red, ~6 rows per
1179px-wide sheet. --screen limits to one screen (all its cells, changed or not). Screens on the
config/capture.json "unstable" list (3D canvas noise) are marked "unstable" and listed after real changes.
--digest also writes the full review digest (digest.md, digest.json, contact sheets) of CANDIDATE vs
BASELINE into CANDIDATE/digest/ (or DIR/digest/ with --out), the same files a snapshot gets.
"""
import argparse, json, os, sys

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "site"))
import review_lib as rl  # noqa: E402


def changes(site, a_dir, b_dir, screen=None, cell=None):
    cur, prev = rl.images(site, b_dir), rl.images(site, a_dir)
    res, removed = rl.compare_images(cur, prev)
    rows = []
    for k, x in res.items():
        if (screen and k[0] != screen) or (cell and k[1] != cell):
            continue
        if x["status"] != "same" or screen:
            rows.append({"screen": k[0], "cell": k[1], "status": x["status"], "pct": x["pct"], "bbox": x["bbox"],
                         "a": x["prev"], "b": cur[k]})
    for k in removed:
        if (not screen or k[0] == screen) and (not cell or k[1] == cell):
            rows.append({"screen": k[0], "cell": k[1], "status": "gone", "pct": None, "bbox": None, "a": prev[k], "b": None})
    for r in rows:
        r["unstable"] = bool(rl.unstable_reason(r["screen"]))
    rank = {"changed": 0, "new": 1, "gone": 2, "same": 3}
    rows.sort(key=lambda r: (rank[r["status"]], r["unstable"], -(r["pct"] or 0), r["screen"], r["cell"]))
    return rows


def side_by_side(rows, title, per_sheet=6):
    from PIL import Image, ImageDraw
    gap, lab = 8, 40
    out = []
    pages = [rows[i:i + per_sheet] for i in range(0, len(rows), per_sheet)]
    for pi, page in enumerate(pages):
        cw = (rl.SHEET_W - 3 * gap) // 2
        heights = []
        for r in page:
            vp = (r["b"] or r["a"])["viewport"]
            heights.append(round(cw * rl.screen_meta.form_aspect(vp)))
        H = 60 + sum(h + lab + gap for h in heights) + gap
        sheet = Image.new("RGB", (rl.SHEET_W, H), (16, 16, 20))
        dr = ImageDraw.Draw(sheet)
        dr.text((gap * 2, 14), f"{title} · {pi + 1}/{len(pages)}", fill=(240, 240, 244), font=rl.font(28))
        y = 60
        for r, h in zip(page, heights):
            pct = f"{r['pct']}%" if r["pct"] is not None else r["status"]
            pct += " · unstable" if r["unstable"] else ""
            dr.text((gap * 2, y + 6), rl._clip(f"{r['screen']} · {r['cell']} · {pct}", rl.font(24), rl.SHEET_W - 32),
                    fill=(255, 120, 100), font=rl.font(24))
            y += lab
            for i, rec in enumerate((r["a"], r["b"])):
                x = gap + i * (cw + gap)
                im = rl.tile_image(rec, cw, h, r["bbox"]) if rec else rl.placeholder(cw, h, "absent")
                sheet.paste(im, (x + (cw - im.size[0]) // 2, y + (h - im.size[1]) // 2))
            y += h + gap
        out.append(sheet)
    return out


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("a")
    ap.add_argument("b")
    ap.add_argument("--site", default=None)
    ap.add_argument("--screen", default=None)
    ap.add_argument("--cell", default=None, help="profile/viewport, e.g. bryce/portrait")
    ap.add_argument("--out", default=None)
    ap.add_argument("--max-sheets", type=int, default=5)
    ap.add_argument("--json", action="store_true", help="print the change list as JSON instead of text")
    ap.add_argument("--digest", action="store_true", help="also write the full review digest of B vs A")
    args = ap.parse_args()
    site, a, a_dir = rl.resolve_snapshot(args.a, args.site)
    _, b, b_dir = rl.resolve_snapshot(args.b, args.site)
    rows = changes(site, a_dir, b_dir, args.screen, args.cell)
    if args.json:
        print(json.dumps([{k: v for k, v in r.items() if k not in ("a", "b")} | {
            "url_a": r["a"] and r["a"]["url"], "url_b": r["b"] and r["b"]["url"]} for r in rows], indent=1))
    else:
        print(f"{a} -> {b}: {sum(r['status'] == 'changed' for r in rows)} changed, "
              f"{sum(r['status'] == 'new' for r in rows)} new, {sum(r['status'] == 'gone' for r in rows)} gone")
        for r in rows:
            pct = f"{r['pct']:6.2f}%" if r["pct"] is not None else "      -"
            print(f"  {r['status']:8} {pct}  {r['cell']:18} {r['screen']}{'  (unstable)' if r['unstable'] else ''}")
    out = args.out or os.path.join("review-compare", f"{a}..{b}")
    if args.digest:
        import importlib.util
        spec = importlib.util.spec_from_file_location("review_digest", os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "site", "review-digest.py"))
        rd = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(rd)
        dd = os.path.join(args.out, "digest") if args.out else os.path.join(b_dir, "digest")
        print(f"digest: {rd.headline(rd.build(site, b_dir, a_dir, out_dir=dd))} -> {dd}/digest.md", file=sys.stderr)
    shown = [r for r in rows if r["status"] != "same" or args.screen]
    if not shown:
        return
    os.makedirs(out, exist_ok=True)
    sheets = side_by_side(shown, f"{a[11:]} | {b[11:]}" + (f" · {args.screen}" if args.screen else ""))[:args.max_sheets]
    for i, im in enumerate(sheets):
        rl.save_jpeg(im, os.path.join(out, f"compare-{i + 1}.jpg"))
    print(f"wrote {len(sheets)} sheet(s) to {out}/", file=sys.stderr)


if __name__ == "__main__":
    main()
