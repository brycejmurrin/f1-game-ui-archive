#!/usr/bin/env python3
"""Compare two capture runs of the same f1-game SHA and report pixel noise (issue #5, section 4).

  python3 scripts/capture/stability.py RUN_A RUN_B [--threshold 30] [--max-pct 0.1] [--json out.json]

RUN_A / RUN_B are capture.mjs --out dirs (images/<profile>/<form>/<screen>.png).
A pixel counts as changed when its max channel diff exceeds --threshold (the compare
site's own rule). An image is NOISY when more than --max-pct percent of its pixels
changed, or its size differs. Screens listed under "unstable" in config/capture.json are
reported but do not fail the run; an unstable screen that was stable in every image is listed
as a candidate to take off the list. Exit 1 when any other image is noisy or missing, or when
nothing was compared (an empty run proves nothing).
"""
import argparse, json, os, sys

from PIL import Image
import numpy as np


def scan(root):
    out = {}
    base = os.path.join(root, "images")
    for dp, _, files in os.walk(base):
        for f in files:
            if f.endswith(".png"):
                rel = os.path.relpath(os.path.join(dp, f), base)
                out[rel] = os.path.join(dp, f)
    return out


def pct_changed(a, b, thr):
    A = np.asarray(Image.open(a).convert("RGB"), dtype=np.int16)
    B = np.asarray(Image.open(b).convert("RGB"), dtype=np.int16)
    if A.shape != B.shape:
        return None
    return float((np.abs(A - B).max(axis=2) > thr).mean() * 100)


def compare(run_a, run_b, thr=30, max_pct=0.1, unstable=()):
    a, b = scan(run_a), scan(run_b)
    rows = []
    for rel in sorted(set(a) | set(b)):
        screen = os.path.splitext(os.path.basename(rel))[0]
        row = {"image": rel, "screen": screen, "allowed": screen in unstable}
        if rel not in a or rel not in b:
            row.update(status="missing", pct=None)
        else:
            p = pct_changed(a[rel], b[rel], thr)
            row["pct"] = None if p is None else round(p, 4)
            row["status"] = "size" if p is None else ("noisy" if p > max_pct else ("exact" if p == 0 else "ok"))
        rows.append(row)
    both = [r for r in rows if r["status"] != "missing"]
    noisy = [r for r in rows if r["status"] in ("noisy", "size")]
    failing = [r for r in rows if r["status"] in ("noisy", "size", "missing") and not r["allowed"]]
    worst = {}
    for r in rows:
        w = worst.setdefault(r["screen"], {"images": 0, "stable": True, "max_pct": 0.0, "allowed": r["allowed"]})
        w["images"] += 1
        w["stable"] = w["stable"] and r["status"] in ("exact", "ok")
        if r["pct"] is not None:
            w["max_pct"] = max(w["max_pct"], r["pct"])
    return {
        "threshold": thr, "max_pct": max_pct, "images": len(rows), "compared": len(both),
        "exact": sum(r["status"] == "exact" for r in rows),
        "noisy": len(noisy), "missing": sum(r["status"] == "missing" for r in rows),
        "noise_rate_pct": round(100 * len(noisy) / len(both), 2) if both else None,
        "failing": [r["image"] for r in failing], "screens": worst,
        "unstable_but_stable": sorted(s for s, w in worst.items() if w["allowed"] and w["stable"]), "rows": rows,
    }


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("run_a")
    ap.add_argument("run_b")
    ap.add_argument("--threshold", type=int, default=30)
    ap.add_argument("--max-pct", type=float, default=0.1)
    ap.add_argument("--config", default=os.path.join(os.path.dirname(__file__), "..", "..", "config", "capture.json"))
    ap.add_argument("--json", default=None)
    args = ap.parse_args()
    unstable = {}
    if os.path.isfile(args.config):
        unstable = json.load(open(args.config)).get("unstable", {})
    rep = compare(args.run_a, args.run_b, args.threshold, args.max_pct, set(unstable))
    if args.json:
        with open(args.json, "w") as f:
            json.dump(rep, f, indent=1)
    for r in rep["rows"]:
        if r["status"] not in ("exact", "ok"):
            print(f"{r['status']:8} {r['pct'] if r['pct'] is not None else '-':>8}  {r['image']}{'  (allowed: unstable)' if r['allowed'] else ''}")
    print(f"{rep['compared']} compared, {rep['exact']} byte-identical in pixels, {rep['noisy']} noisy "
          f"({rep['noise_rate_pct']}%), {rep['missing']} missing; failing: {len(rep['failing'])}")
    if rep["unstable_but_stable"]:
        print("listed unstable but stable in every image here: " + ", ".join(rep["unstable_but_stable"]))
    if not rep["compared"]:
        print("nothing compared: an empty run proves nothing")
    sys.exit(1 if rep["failing"] or not rep["compared"] else 0)


if __name__ == "__main__":
    main()
