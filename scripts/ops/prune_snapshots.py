#!/usr/bin/env python3
"""Retention (#21): keep only the newest N archive snapshots and the images they use.

  python3 scripts/ops/prune_snapshots.py [--site site] [--keep N] [--candidate-ttl-days D] [--now ISO] [--apply]

Dry run by default: prints the plan as JSON and changes nothing. With --apply it:
  1. removes site/snapshots/<id>/ for every snapshot but the newest N (snapshot_order.py's order);
  2. repoints links in the kept pages to a removed snapshot (the "Compare site (previous)" link on a
     changes/ page, the lint page's "vs <previous>" link) to that snapshot's history in git, so the
     site has no dangling links;
  3. removes site/candidates/<id>/ (with its own assets/ store) for every candidate captured more than
     D days ago, and drops those ids from site/candidates/index.json (candidate TTL, #77);
  4. deletes site/assets/<sha256>.<ext> files that no kept file references.
N defaults to config/retention.json keep_snapshots, D to candidate_ttl_days (absent or 0: candidates are
kept). A candidate's age is its meta.json captured_at_utc, else the UTC time its id starts with
(capture-candidate.mjs candidateId: YYYYMMDD-HHMM-...); a candidate with neither is kept. N < 1 is refused: the capture pipeline reuses the
newest snapshot's images (publish.py selection.reuse_from) and diffs against it, so it must stay.

Run it only AFTER a new snapshot has published: capture-snapshot.yml runs it with --apply right
after publish.py (with --protect <the new id>), before the commit. deploy-pages.yml runs it with --apply on the runner's
checkout before --pack-site, so Pages serves only the kept snapshots. On main, git history keeps
everything removed (recover with `git checkout <commit> -- site/snapshots/<id>` plus its assets).
After --apply on a checkout, rebuild the landing page: python3 scripts/site/build-archive-index.py.

Standard library only.
"""
import argparse, json, os, re, shutil, sys
from datetime import datetime, timedelta, timezone

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.join(HERE, "..", "site"))
from snapshot_order import snapshot_sort_key  # noqa: E402

CONFIG = os.path.join(HERE, "..", "..", "config", "retention.json")
REPO_URL = "https://github.com/brycejmurrin/f1-game-ui-archive"
ASSET_RE = re.compile(r"\b([0-9a-f]{64}\.[A-Za-z0-9]+)\b")
TEXT_EXT = {".html", ".json", ".js", ".css", ".svg", ".mmd", ".txt"}
# relative hrefs; relink() resolves each against the page's own path to find the snapshot it lands in
# (both "../../../snapshots/<id>/compare/" and a lint page's sibling "../../<id>/lint/")
REL_HREF_RE = re.compile(r'href="((?:\.\./)+[^"#?:]*)([^"]*)"')


def config_keep():
    with open(CONFIG) as f:
        return int(json.load(f)["keep_snapshots"])


def config_candidate_ttl():
    with open(CONFIG) as f:
        return float(json.load(f).get("candidate_ttl_days") or 0)


CAND_ID_RE = re.compile(r"^(\d{8})-(\d{4})")


def candidate_time(cdir, cid):
    """UTC capture time of site/candidates/<cid>/, or None when unknown."""
    try:
        with open(os.path.join(cdir, cid, "meta.json")) as f:
            t = json.load(f).get("captured_at_utc")
        if t:
            d = datetime.fromisoformat(t.replace("Z", "+00:00"))
            return d if d.tzinfo else d.replace(tzinfo=timezone.utc)
    except (OSError, ValueError, AttributeError):
        pass
    m = CAND_ID_RE.match(cid)
    if m:
        try:
            return datetime.strptime(m.group(1) + m.group(2), "%Y%m%d%H%M").replace(tzinfo=timezone.utc)
        except ValueError:
            return None
    return None


def candidates_plan(site, ttl_days, now):
    """(dropped ids, undated ids) of site/candidates/* past ttl_days. ttl_days <= 0 keeps everything."""
    cdir = os.path.join(site, "candidates")
    ids = sorted(d for d in os.listdir(cdir) if os.path.isdir(os.path.join(cdir, d))) if os.path.isdir(cdir) else []
    if ttl_days <= 0:
        return [], []
    cutoff = now - timedelta(days=ttl_days)
    dropped, undated = [], []
    for cid in ids:
        t = candidate_time(cdir, cid)
        if t is None:
            undated.append(cid)
        elif t < cutoff:
            dropped.append(cid)
    return dropped, undated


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


def live_assets(site, kept, dropped_candidates=()):
    """Asset names referenced by any text file outside assets/, the dropped snapshots and the dropped candidates."""
    snaps = os.path.join(site, "snapshots")
    skip = {os.path.join(site, "assets")}
    skip |= {os.path.join(snaps, d) for d in (os.listdir(snaps) if os.path.isdir(snaps) else []) if d not in kept}
    skip |= {os.path.join(site, "candidates", c) for c in dropped_candidates}
    live = set()
    for p in _text_files(site, skip):
        live.update(ASSET_RE.findall(_read(p)))
    return live


def plan(site, keep, protect=(), candidate_ttl_days=0, now=None):
    if keep < 1:
        raise SystemExit("prune_snapshots: --keep must be at least 1 (the newest snapshot is never pruned)")
    snaps = snapshots_newest_first(site)
    missing = sorted(set(protect) - set(snaps))
    if missing:
        raise SystemExit(f"prune_snapshots: --protect {missing[0]} is not a snapshot under {site}/snapshots")
    kept = [s for i, s in enumerate(snaps) if i < keep or s in protect]
    dropped = [s for s in snaps if s not in kept]
    cand_dropped, cand_undated = candidates_plan(site, candidate_ttl_days, now or datetime.now(timezone.utc))
    store = os.path.join(site, "assets")
    live = live_assets(site, set(kept), cand_dropped)
    orphans = sorted(n for n in (os.listdir(store) if os.path.isdir(store) else []) if n not in live)
    return {
        "site": site, "keep": keep, "kept": kept, "dropped": dropped,
        "droppedBytes": sum(_tree_bytes(os.path.join(site, "snapshots", d)) for d in dropped),
        "candidateTtlDays": candidate_ttl_days,
        "droppedCandidates": cand_dropped,
        "droppedCandidateBytes": sum(_tree_bytes(os.path.join(site, "candidates", c)) for c in cand_dropped),
        "undatedCandidates": cand_undated,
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
    for cid in pl["droppedCandidates"]:
        shutil.rmtree(os.path.join(site, "candidates", cid))
    idx = os.path.join(site, "candidates", "index.json")
    if pl["droppedCandidates"] and os.path.isfile(idx):
        with open(idx) as f:
            entries = json.load(f)
        if isinstance(entries, list):
            gone = set(pl["droppedCandidates"])
            keep_entries = [e for e in entries if not (isinstance(e, dict) and e.get("id") in gone)]
            if len(keep_entries) != len(entries):
                with open(idx + ".tmp", "w") as f:
                    f.write(json.dumps(keep_entries, indent=1) + "\n")
                os.replace(idx + ".tmp", idx)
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
    ap.add_argument("--candidate-ttl-days", type=float, default=None, metavar="D",
                    help="drop site/candidates/* captured more than D days ago (default: config/retention.json candidate_ttl_days; 0 keeps all)")
    ap.add_argument("--now", default=None, metavar="ISO", help="reference time for the candidate TTL (tests; default: now, UTC)")
    ap.add_argument("--apply", action="store_true", help="delete; without it, only print the plan")
    args = ap.parse_args(argv)
    keep = args.keep if args.keep is not None else config_keep()
    ttl = args.candidate_ttl_days if args.candidate_ttl_days is not None else config_candidate_ttl()
    now = datetime.fromisoformat(args.now.replace("Z", "+00:00")) if args.now else None
    if now is not None and now.tzinfo is None:
        now = now.replace(tzinfo=timezone.utc)
    pl = plan(args.site, keep, args.protect, ttl, now)
    if args.apply:
        apply(args.site, pl)
    pl["applied"] = args.apply
    pl.pop("_orphans")
    print(json.dumps(pl, indent=1))
    return 0


if __name__ == "__main__":
    sys.exit(main())
