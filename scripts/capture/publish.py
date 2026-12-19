#!/usr/bin/env python3
"""Turn a capture.mjs output dir into an archive snapshot (issue #5, section 6).

  python3 scripts/capture/publish.py CAPTURE_DIR --f1-game F1_GAME_DIR [--plan plan.json] [--site site]

Writes site/snapshots/<YYYY-MM-DD PT>-<shortsha>/{compare/index.html, flow-map/ui-flow-map.{json,mmd,svg,html,png},
meta.json}, stores images once in site/assets/<sha256>.webp (build-compare-site.py --asset-store),
updates state/last-capture.json and rebuilds the landing pages. Never deletes anything.
Prints the snapshot id on stdout.

Candidate mode (scripts/capture-candidate.mjs): --candidate FILE (JSON {id, ref, sha, dirty, base_snapshot, ...})
writes the same meta.json shape plus a `candidate` block into --out (default <site>/candidates/<id>), with
images in --asset-store/--asset-url; it never touches state/last-capture.json or the landing pages, and
records a partial capture instead of refusing it (an unshipped design idea is still worth looking at).
"""
import argparse, datetime, json, os, subprocess, sys
from zoneinfo import ZoneInfo

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.abspath(os.path.join(HERE, "..", ".."))
PT = ZoneInfo("America/Los_Angeles")


def git(d, *a):
    return subprocess.run(["git", "-C", d, *a], capture_output=True, text=True, check=True).stdout.strip()


def pt_label(dt):
    return dt.astimezone(PT).strftime("%a %b %-d, %Y, %-I:%M %p PT")


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("capture")
    ap.add_argument("--f1-game", required=True)
    ap.add_argument("--plan", default=None)
    ap.add_argument("--site", default=os.path.join(ROOT, "site"))
    ap.add_argument("--state", default=os.path.join(ROOT, "state", "last-capture.json"))
    ap.add_argument("--deploy-branch", default="claude/f1-game-project-26h3ng")
    ap.add_argument("--candidate", default=None, help="candidate JSON (capture-candidate.mjs); see the docstring")
    ap.add_argument("--out", default=None, help="candidate mode: output dir (default <site>/candidates/<id>)")
    ap.add_argument("--asset-store", default=None, help="default <site>/assets")
    ap.add_argument("--asset-url", default="../../../assets/", help="asset store URL as seen from <out>/compare/")
    args = ap.parse_args()
    cand = json.load(open(args.candidate)) if args.candidate else None

    cap = json.load(open(os.path.join(args.capture, "capture.json")))
    # capture.mjs already exits non-zero on a partial gallery; never publish one as complete.
    if not cand and (cap.get("layout_audit_exit", 0) != 0 or cap.get("skipped")):
        sys.exit(f"partial capture (layout-audit exit {cap.get('layout_audit_exit')}, "
                 f"{len(cap.get('skipped') or [])} cell(s) skipped): not publishing, state unchanged")
    sha = cap["sha"]
    short = sha[:10]
    subject = git(args.f1_game, "log", "-1", "--format=%s")
    commit_utc = datetime.datetime.fromtimestamp(int(git(args.f1_game, "log", "-1", "--format=%ct")), datetime.timezone.utc)
    now = datetime.datetime.now(datetime.timezone.utc)
    sid = cand["id"] if cand else f"{now.astimezone(PT):%Y-%m-%d}-{short}"
    snap = args.out or os.path.join(args.site, "candidates" if cand else "snapshots", sid)
    if os.path.exists(os.path.join(snap, "meta.json")) or os.path.exists(os.path.join(snap, "compare")):
        sys.exit(f"{'candidate' if cand else 'snapshot'} {sid} already exists; not overwriting")
    comp = os.path.join(snap, "compare")
    os.makedirs(comp)
    manifest = os.path.join(args.capture, "compare-manifest.json")
    subprocess.run([sys.executable, os.path.join(ROOT, "scripts", "build-compare-site.py"),
                    "--gallery", args.capture, "--flowmap", os.path.join(args.capture, "ui-flow-map.json"),
                    "--mode", "linked", "--linked-dir", comp, "--manifest", manifest,
                    "--asset-store", args.asset_store or os.path.join(args.site, "assets"), "--asset-url", args.asset_url],
                   check=True, stdout=subprocess.DEVNULL)
    # Same flow-map set as the seed snapshot: ui-flow-map.{json,mmd,svg,html,png} (pure Python, no browser).
    subprocess.run([sys.executable, os.path.join(ROOT, "scripts", "build-flow-map.py"), "--base", os.path.join(args.capture, "ui-flow-map.json"),
                    "--gallery", args.capture, "--out", os.path.join(snap, "flow-map"), "--png"], check=True, stdout=subprocess.DEVNULL)
    flow_files = {ext: f"flow-map/ui-flow-map.{ext}" for ext in ("html", "png", "svg", "json", "mmd")
                  if os.path.isfile(os.path.join(snap, "flow-map", f"ui-flow-map.{ext}"))}
    flow = json.load(open(os.path.join(snap, "flow-map", "ui-flow-map.json")))

    s = json.load(open(manifest)).get("summary", {})
    byvp = s.get("pairsByViewport", {})
    plan = None  # recorded only: a missing or truncated plan.json never blocks publishing
    if args.plan and os.path.isfile(args.plan):
        try:
            with open(args.plan) as f:
                plan = json.load(f)
        except ValueError as err:
            print(f"publish: ignoring unreadable plan {args.plan}: {err}", file=sys.stderr)
    stats = {
        "pairs": s.get("pairs", 0),
        "portrait_pairs": byvp.get("portrait", 0), "landscape_pairs": byvp.get("landscape", 0), "desktop_pairs": byvp.get("desktop", 0),
        "changed_pairs": s.get("changedPairs", 0), "identical_pairs": s.get("identicalPairs", 0),
        "bryce_shaped_pairs": s.get("bryceShapedPairs", 0),
        "total_screenshots": cap["shots"], "skipped_cells": len(cap["skipped"]),
        "flow_nodes": len(flow["nodes"]), "flow_edges": len(flow["edges"]),
    }
    meta = {
        "snapshot_id": sid, "source_repo": "brycejmurrin/f1-game", "deploy_branch": args.deploy_branch,
        "sha": sha, "short_sha": short, "commit_subject": subject,
        "commit_date_utc": commit_utc.strftime("%Y-%m-%dT%H:%M:%SZ"), "commit_date_pt": pt_label(commit_utc),
        "captured_at_pt": pt_label(now), "date_label": f"{now.astimezone(PT):%b %-d, %Y} PT",
        "backend": "three WebGL2", "backend_detail": "three WebGL2 (headless Chromium, software GL; in-repo capture)",
        "profiles": {"default": "Apex default settings", "bryce": "Bryce's live settings export (f1-game tests/data)"},
        "live_url": "https://brycejmurrin.github.io/f1-game/",
        "compare": {"path": "compare/", "title": "Apex UI — Default vs Bryce's Settings", "image_format": "webp",
                    "asset_store": "../../assets/"},
        "flow_map": {"path": "flow-map/", **flow_files},
        "stats": stats,
        "capture": {
            "tool": "scripts/capture/capture.mjs (f1-game tools/ui/layout-audit.mjs --gallery at this SHA)",
            "seconds": cap["seconds"], "cells": cap["cells"], "skipped": cap["skipped"],
            "determinism": cap.get("determinism"), "plan": plan and {"mode": plan.get("mode"), "screens": len(plan.get("screens") or [])},
            "run_url": os.environ.get("CAPTURE_RUN_URL", ""),
        },
    }
    if cand:
        meta["candidate"] = {k: cand.get(k) for k in ("ref", "sha", "dirty", "base_snapshot", "base_sha", "changed_files", "screen_selection")}
        meta["compare"]["asset_store"] = os.path.relpath(args.asset_store or os.path.join(args.site, "assets"), snap) + "/"
    with open(os.path.join(snap, "meta.json"), "w") as f:
        json.dump(meta, f, indent=2, ensure_ascii=False)
        f.write("\n")
    if cand:
        print(sid)
        return
    state = {
        "last_captured_sha": sha, "short_sha": short, "snapshot_id": sid,
        "captured_at_pt": now.astimezone(PT).strftime("%Y-%m-%d %I:%M %p PT"),
        "backend": "three WebGL2", "live_url": "https://brycejmurrin.github.io/f1-game/", "stats": stats,
    }
    with open(args.state, "w") as f:
        json.dump(state, f, indent=2)
        f.write("\n")
    subprocess.run([sys.executable, os.path.join(ROOT, "scripts", "build-archive-index.py"), "--site", args.site],
                   check=True, stdout=subprocess.DEVNULL)
    print(sid)


if __name__ == "__main__":
    main()
