#!/usr/bin/env python3
"""Cut a full-resolution crop of one screen from a snapshot (for a close look or a review-flag issue).

  python3 scripts/agent/review-crop.py SNAPSHOT_OR_CANDIDATE SCREEN CELL [--box x0,y0,x1,y1] [--out crop.png] [--scale 1]

CELL is profile/viewport (bryce/landscape). --box is in fractions of the image (0..1, as digest.json's
bbox), default the whole image. Reads the image from the site/ checkout. Without a checkout, fetch the
image URL from digest.json (screens.<id>.cells.<cell>.url) and crop it with Pillow the same way.
"""
import argparse, os, sys

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "site"))
import review_lib as rl  # noqa: E402


def crop(site, snap_dir, screen, cell, box=(0, 0, 1, 1), scale=1.0):
    from PIL import Image
    sid = os.path.basename(snap_dir)
    rec = rl.images(site, snap_dir).get((screen, cell))
    if not rec or not rec["local"]:
        raise SystemExit(f"{sid}: no image for {screen} in {cell}")
    im = Image.open(rec["local"]).convert("RGB")
    W, H = im.size
    x0, y0, x1, y1 = box
    c = im.crop((round(x0 * W), round(y0 * H), round(x1 * W), round(y1 * H)))
    if scale != 1:
        c = c.resize((max(1, round(c.size[0] * scale)), max(1, round(c.size[1] * scale))), Image.LANCZOS)
    return c, rec


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("snapshot")
    ap.add_argument("screen")
    ap.add_argument("cell")
    ap.add_argument("--box", default="0,0,1,1")
    ap.add_argument("--scale", type=float, default=1.0)
    ap.add_argument("--out", default="crop.png")
    ap.add_argument("--site", default=None)
    args = ap.parse_args()
    site, sid, snap_dir = rl.resolve_snapshot(args.snapshot, args.site)
    box = tuple(float(v) for v in args.box.split(","))
    if len(box) != 4 or not (0 <= box[0] < box[2] <= 1 and 0 <= box[1] < box[3] <= 1):
        sys.exit("--box must be x0,y0,x1,y1 fractions with x0<x1, y0<y1")
    c, rec = crop(site, snap_dir, args.screen, args.cell, box, args.scale)
    c.save(args.out)
    print(f"{args.out} {c.size[0]}x{c.size[1]} from {rec['url']}")


if __name__ == "__main__":
    main()
