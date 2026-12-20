#!/usr/bin/env python3
"""Measure the archive site's storage and dedup (#21). Read-only: it never moves, prunes or deletes.

  python3 scripts/ops/storage_report.py [SITE] [--json-out FILE] [--warn-mib 700] [--fail-mib 950]

SITE defaults to site/. Prints a markdown report, then the same numbers as JSON.

What it measures:
  - the whole tree: files, bytes, and the Pages artifact size. upload-pages-artifact tars SITE
    (dereferencing links, skipping .git and .github), so the artifact is estimated as a tar:
    a 512-byte header per entry plus each file rounded up to 512 bytes, padded to 10 KiB records.
  - site/assets/: the content-addressed image store (<sha256>.<ext>), and how much of it no
    snapshot references any more.
  - each snapshot, oldest first: its own files, the images it shows, and how many of those are
    new vs reused from the previous snapshot (by count and by bytes). Images are identified by
    content hash: an assets/<sha256>.<ext> reference in its compare or changes pages, or the
    sha256 of a file still under compare/web/ (a snapshot not yet packed by --pack-site).
  - dedup across consecutive snapshots: reused bytes / image bytes, per snapshot and overall.

Thresholds (CI guard in deploy-pages.yml): above --warn-mib of artifact it prints a GitHub
`::warning::`; above --fail-mib it prints `::error::` and exits 1, so the deploy stops before
upload instead of passing the Pages 1 GB limit silently. Without the flags it only reports.

Standard library only.
"""
import argparse, glob, hashlib, json, os, re, sys

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "site"))
from snapshot_order import snapshot_sort_key  # noqa: E402

MIB = 1048576
CAS_REF_RE = re.compile(r'assets/([0-9a-f]{64}\.[A-Za-z0-9]+)"')  # same as build-compare-site.py
IMAGE_EXT = {".webp", ".png", ".jpg", ".jpeg", ".gif", ".avif"}
TAR_BLOCK, TAR_RECORD = 512, 10240  # GNU tar: 512-byte blocks, archive padded to 20-block records


def _blocks(n):
    return -(-n // TAR_BLOCK) * TAR_BLOCK


def _tar_entry(name, size):
    # header + data; names over 99 bytes add a GNU ././@LongLink header + the name
    extra = TAR_BLOCK + _blocks(len(name) + 1) if len(name.encode()) > 99 else 0
    return extra + TAR_BLOCK + _blocks(size)


def tree_stats(root, skip=(".git", ".github")):
    """(files, bytes, tar_estimate) for everything under root, following links like tar -h."""
    files = size = tar = 0
    for d, dirs, names in os.walk(root, followlinks=True):
        dirs[:] = sorted(x for x in dirs if x not in skip)
        rel = os.path.relpath(d, root)
        prefix = "./" if rel == "." else "./" + rel.replace(os.sep, "/") + "/"
        tar += _tar_entry(prefix, 0)  # directory entry
        for n in names:
            try:
                s = os.stat(os.path.join(d, n)).st_size
            except OSError:
                continue
            files += 1
            size += s
            tar += _tar_entry(prefix + n, s)
    tar += 2 * TAR_BLOCK  # end-of-archive
    return files, size, -(-tar // TAR_RECORD) * TAR_RECORD


def _sha_file(p):
    h = hashlib.sha256()
    with open(p, "rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def snapshot_images(site, sid):
    """{content_key: bytes} of every image the snapshot shows, keyed by content hash."""
    snap = os.path.join(site, "snapshots", sid)
    store = os.path.join(site, "assets")
    out = {}
    pages = [os.path.join(snap, "compare", "index.html")]
    pages += glob.glob(os.path.join(snap, "changes", "**", "index.html"), recursive=True)
    for p in pages:
        if not os.path.isfile(p):
            continue
        with open(p, encoding="utf-8", errors="replace") as f:
            refs = set(CAS_REF_RE.findall(f.read()))
        for name in refs:
            ap = os.path.join(store, name)
            stem, ext = os.path.splitext(name)
            out[stem + ext.lower()] = os.path.getsize(ap) if os.path.isfile(ap) else 0
    web = os.path.join(snap, "compare", "web")
    for d, _, names in os.walk(web):
        for n in names:
            ext = os.path.splitext(n)[1].lower()
            if ext in IMAGE_EXT:
                p = os.path.join(d, n)
                out[_sha_file(p) + ext] = os.path.getsize(p)
    return out


def snapshots_oldest_first(site):
    root = os.path.join(site, "snapshots")
    out = []
    for d in os.listdir(root) if os.path.isdir(root) else []:
        mp = os.path.join(root, d, "meta.json")
        if os.path.isfile(mp):
            try:
                with open(mp) as f:
                    m = json.load(f)
            except ValueError:
                m = {}
            out.append((snapshot_sort_key(d, m), d))
    return [d for _, d in sorted(out)]


def _ratio(a, b):
    return round(a / b, 4) if b else None


def measure(site, warn_mib=None, fail_mib=None):
    files, size, tar = tree_stats(site)
    store = os.path.join(site, "assets")
    assets = {}
    if os.path.isdir(store):
        for n in os.listdir(store):
            p = os.path.join(store, n)
            if os.path.isfile(p):
                assets[n] = os.path.getsize(p)

    snaps, prev, seen, referenced = [], {}, set(), set()
    img_total = reused_total = 0
    for sid in snapshots_oldest_first(site):
        _, own_bytes, _ = tree_stats(os.path.join(site, "snapshots", sid))
        imgs = snapshot_images(site, sid)
        referenced.update(k for k in imgs if k in assets)
        new = {k: v for k, v in imgs.items() if k not in prev}
        reused = {k: v for k, v in imgs.items() if k in prev}
        first_seen = {k: v for k, v in imgs.items() if k not in seen}
        b = sum(imgs.values())
        row = {
            "id": sid,
            "ownBytes": own_bytes,
            "images": len(imgs), "imageBytes": b,
            "newImages": len(new), "newBytes": sum(new.values()),
            "reusedImages": len(reused), "reusedBytes": sum(reused.values()),
            "firstSeenImages": len(first_seen), "firstSeenBytes": sum(first_seen.values()),
            # reuse vs the previous snapshot; None for the oldest (nothing to reuse from)
            "dedupRatio": _ratio(sum(reused.values()), b) if snaps else None,
        }
        if snaps:
            img_total += b
            reused_total += row["reusedBytes"]
        snaps.append(row)
        seen.update(imgs)
        prev = imgs

    unref = {k: v for k, v in assets.items() if k not in referenced}
    growth = [s["firstSeenBytes"] for s in snaps[1:]][-5:]  # archive growth per new snapshot
    avg_growth = sum(growth) / len(growth) if growth else None
    report = {
        "site": site,
        "files": files, "bytes": size, "MiB": round(size / MIB, 2),
        "artifactBytes": tar, "artifactMiB": round(tar / MIB, 2),
        "assets": {
            "count": len(assets), "bytes": sum(assets.values()), "MiB": round(sum(assets.values()) / MIB, 2),
            "unreferencedCount": len(unref), "unreferencedBytes": sum(unref.values()),
        },
        "snapshotCount": len(snaps),
        "snapshots": snaps,
        "dedupRatioConsecutive": _ratio(reused_total, img_total),
        "avgNewBytesPerSnapshot": round(avg_growth) if avg_growth is not None else None,
    }
    if fail_mib and avg_growth:
        report["snapshotsUntilFail"] = int(max(0, fail_mib * MIB - tar) // avg_growth)
    report["warnMiB"], report["failMiB"] = warn_mib, fail_mib
    level = None
    if fail_mib is not None and tar > fail_mib * MIB:
        level = "error"
    elif warn_mib is not None and tar > warn_mib * MIB:
        level = "warning"
    report["level"] = level
    return report


def _mib(b):
    return f"{b / MIB:,.1f}"


def _pct(r):
    return "-" if r is None else f"{r * 100:.0f}%"


def markdown(r):
    a = r["assets"]
    lines = [
        "### Archive storage",
        "",
        "| | Files | MiB |",
        "|---|---:|---:|",
        f"| Site tree | {r['files']:,} | {_mib(r['bytes'])} |",
        f"| Pages artifact (tar estimate) | | {_mib(r['artifactBytes'])} |",
        f"| assets/ (content-addressed) | {a['count']:,} | {_mib(a['bytes'])} |",
        f"| assets/ not referenced by any snapshot | {a['unreferencedCount']:,} | {_mib(a['unreferencedBytes'])} |",
        "",
        "| Snapshot (oldest first) | Own MiB | Images | Image MiB | New | New MiB | Reused | Reused MiB | Dedup vs previous |",
        "|---|---:|---:|---:|---:|---:|---:|---:|---:|",
    ]
    for s in r["snapshots"]:
        lines.append(
            f"| {s['id']} | {_mib(s['ownBytes'])} | {s['images']:,} | {_mib(s['imageBytes'])} | {s['newImages']:,} | "
            f"{_mib(s['newBytes'])} | {s['reusedImages']:,} | {_mib(s['reusedBytes'])} | {_pct(s['dedupRatio'])} |")
    lines += ["", f"Dedup across consecutive snapshots (reused / image bytes): **{_pct(r['dedupRatioConsecutive'])}**."]
    if r["avgNewBytesPerSnapshot"] is not None:
        lines.append(f"Average archive growth per snapshot (images never seen before, last {min(5, r['snapshotCount'] - 1)}): "
                     f"**{_mib(r['avgNewBytesPerSnapshot'])} MiB**.")
    if r.get("snapshotsUntilFail") is not None:
        lines.append(f"At that rate, about **{r['snapshotsUntilFail']:,}** more snapshots fit under {r['failMiB']:g} MiB.")
    return "\n".join(lines) + "\n"


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("site", nargs="?", default="site")
    ap.add_argument("--json-out", help="also write the JSON report to this file")
    ap.add_argument("--warn-mib", type=float, help="::warning:: when the artifact exceeds this many MiB")
    ap.add_argument("--fail-mib", type=float, help="::error:: and exit 1 when the artifact exceeds this many MiB")
    args = ap.parse_args(argv)
    if not os.path.isdir(args.site):
        sys.exit(f"storage_report: {args.site} is not a directory")
    r = measure(args.site, args.warn_mib, args.fail_mib)
    print(markdown(r))
    print("```json")
    print(json.dumps(r, indent=1))
    print("```")
    if args.json_out:
        with open(args.json_out, "w") as f:
            json.dump(r, f, indent=1)
    size = f"{r['artifactMiB']:,.1f} MiB"
    if r["level"] == "error":
        print(f"::error title=Pages artifact too large::{size} exceeds the {r['failMiB']:g} MiB guard "
              f"(GitHub Pages limit is 1 GB). Not uploading. See #21 for options.")
        return 1
    if r["level"] == "warning":
        print(f"::warning title=Pages artifact growing::{size} exceeds the {r['warnMiB']:g} MiB warning level "
              f"(fails at {r['failMiB']:g} MiB; Pages limit is 1 GB). See #21.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
