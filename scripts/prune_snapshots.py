#!/usr/bin/env python3
"""Retention (#21): keep only the newest N archive snapshots and the images they use.

  python3 scripts/prune_snapshots.py [--site site] [--keep N] [--apply]

Dry run by default: prints the plan as JSON and changes nothing. With --apply it:
  1. removes site/snapshots/<id>/ for every snapshot but the newest N (snapshot_order.py's order);
  2. repoints links in the kept pages to a removed snapshot (the "Compare site (previous)" link on a
     changes/ page, the lint page's "vs <previous>" link) to that snapshot's history in git, so the
     site has no dangling links;
  3. deletes site/assets/<sha256>.<ext> files that no kept file references.
N defaults to config/retention.json keep_snapshots. N < 1 is refused: the capture pipeline reuses the
newest snapshot's images (publish.py selection.reuse_from) and diffs against it, so it must stay.

Run it only AFTER a new snapshot has published: capture-snapshot.yml runs it with --apply right
after publish.py (with --protect <the new id>), before the commit. deploy-pages.yml runs it with --apply on the runner's
checkout before --pack-site, so Pages serves only the kept snapshots. On main, git history keeps
everything removed (recover with `git checkout <commit> -- site/snapshots/<id>` plus its assets).
After --apply on a checkout, rebuild the landing page: python3 scripts/build-archive-index.py.

Standard library only.
"""
import argparse, json, os, re, shutil, sys

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
from snapshot_order import snapshot_sort_key  # noqa: E402

CONFIG = os.path.join(HERE, "..", "config", "retention.json")
REPO_URL = "https://github.com/brycejmurrin/f1-game-ui-archive"
ASSET_RE = re.compile(r"\b([0-9a-f]{64}\.[A-Za-z0-9]+)\b")
TEXT_EXT = {".html", ".json", ".js", ".css", ".svg", ".mmd", ".txt"}
# relative hrefs; relink() resolves each against the page's own path to find the snapshot it lands in
# (both "../../../snapshots/<id>/compare/" and a lint page's sibling "../../<id>/lint/")
REL_HREF_RE = re.compile(r'href="((?:\.\./)+[^"#?:]*)([^"]*)"')


def config_keep():
    with open(CONFIG) as f:
        return int(json.load(f)["keep_snapshots"])


def snapshots_newest_first(site):
    root = os.path.join(site, "snapshots")
    out = []
    for d in os.listdir(root) if os.path.isdir(root) else []:
        mp = os.path.join(root, d, "meta.json")
        if os.path.isfile(mp):
            with open(mp) as f:
                out.append((snapshot_sort_key(d, json.load(f)), d))
    return [d for _, d in sorted(out, reverse=True)]


def _text_files(root, skip=()):
    for d, dirs, names in os.walk(root):
        dirs[:] = [x for x in dirs if os.path.join(d, x) not in skip]
        for n in names:
            if os.path.splitext(n)[1].lower() in TEXT_EXT:
                yield os.path.join(d, n)


def _read(p):
    with open(p, encoding="utf-8", errors="replace") as f:
        return f.read()


def live_assets(site, kept):
    """Asset names referenced by any text file outside assets/ and the dropped snapshots."""
    snaps = os.path.join(site, "snapshots")
    skip = {os.path.join(site, "assets")}
    skip |= {os.path.join(snaps, d) for d in (os.listdir(snaps) if os.path.isdir(snaps) else []) if d not in kept}
    live = set()
    for p in _text_files(site, skip):
        live.update(ASSET_RE.findall(_read(p)))
    return live


def plan(site, keep, protect=()):
    if keep < 1:
        raise SystemExit("prune_snapshots: --keep must be at least 1 (the newest snapshot is never pruned)")
    snaps = snapshots_newest_first(site)
    missing = sorted(set(protect) - set(snaps))
    if missing:
        raise SystemExit(f"prune_snapshots: --protect {missing[0]} is not a snapshot under {site}/snapshots")
    kept = [s for i, s in enumerate(snaps) if i < keep or s in protect]
    dropped = [s for s in snaps if s not in kept]
    store = os.path.join(site, "assets")
    live = live_assets(site, set(kept))
    orphans = sorted(n for n in (os.listdir(store) if os.path.isdir(store) else []) if n not in live)
    return {
        "site": site, "keep": keep, "kept": kept, "dropped": dropped,
        "droppedBytes": sum(_tree_bytes(os.path.join(site, "snapshots", d)) for d in dropped),
        "orphanAssets": len(orphans),
        "orphanAssetBytes": sum(os.path.getsize(os.path.join(store, n)) for n in orphans),
        "_orphans": orphans,
    }


def _tree_bytes(d):
    return sum(os.path.getsize(os.path.join(r, n)) for r, _, ns in os.walk(d) for n in ns)


def relink(site, kept, dropped):
    """Point hrefs at a dropped snapshot to its git history. Returns the number of files changed."""
    gone, changed = set(dropped), 0
    snaps = os.path.abspath(os.path.join(site, "snapshots"))
    for sid in kept:
        for p in _text_files(os.path.join(site, "snapshots", sid)):
            if not p.endswith(".html"):
                continue
            here = os.path.dirname(os.path.abspath(p))

            def sub(m):
                target = os.path.relpath(os.path.normpath(os.path.join(here, m.group(1))), snaps).split(os.sep)[0]
                if target not in gone:
                    return m.group(0)
                return (f'href="{REPO_URL}/commits/main/site/snapshots/{target}" '
                        f'title="Pruned from the archive site (#21); kept in git history"')

            t = _read(p)
            n = REL_HREF_RE.sub(sub, t)
            if n != t:
                with open(p + ".tmp", "w", encoding="utf-8") as f:
                    f.write(n)
                os.replace(p + ".tmp", p)
                changed += 1
    return changed


def apply(site, pl):
    for sid in pl["dropped"]:
        shutil.rmtree(os.path.join(site, "snapshots", sid))
    pl["pagesRelinked"] = relink(site, pl["kept"], pl["dropped"])
    for n in pl["_orphans"]:
        os.remove(os.path.join(site, "assets", n))
    return pl


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--site", default="site")
    ap.add_argument("--keep", type=int, default=None, help="newest snapshots to keep (default: config/retention.json)")
    ap.add_argument("--protect", action="append", default=[], metavar="ID",
                    help="also keep this snapshot (the one just published, e.g. an older SHA's force_capture -rN)")
    ap.add_argument("--apply", action="store_true", help="delete; without it, only print the plan")
    args = ap.parse_args(argv)
    keep = args.keep if args.keep is not None else config_keep()
    pl = plan(args.site, keep, args.protect)
    if args.apply:
        apply(args.site, pl)
    pl["applied"] = args.apply
    pl.pop("_orphans")
    print(json.dumps(pl, indent=1))
    return 0


if __name__ == "__main__":
    sys.exit(main())
