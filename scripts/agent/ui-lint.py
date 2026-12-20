#!/usr/bin/env python3
"""ui-lint.py: UI lint pass/fail for agents (no browser, standard library only).

  python3 scripts/agent/ui-lint.py <manifest>                                 # findings of one capture
  python3 scripts/agent/ui-lint.py --baseline <manifest> --candidate <manifest>  # new / fixed / unchanged

<manifest> is any of: a lint.json, a capture.json (its lint.json sits beside it), a capture
--out directory, a snapshot or candidate directory (<dir>/lint/lint.json), or a snapshot id
under site/snapshots/. Findings come from the capture step itself (scripts/capture/capture.mjs),
so every capture (snapshot, candidate, local run) has them.

Exit: 0 pass, 1 fail, 2 bad input (no lint data: capture was run with lint off or pre-lint).
A capture dir's screenshots also feed the minimap check (minimapBlank); findings that are the intended HUD
layout are marked n/a and never fail. Fail = any finding at or above --fail-on (default error) in single mode; any NEW finding at or
above --fail-on in baseline/candidate mode. --fail-on none never fails.
--json prints a machine report instead of text (schema in README "For agents").
"""
import argparse, importlib.util, json, sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[1]
_spec = importlib.util.spec_from_file_location("build_lint_page", HERE.parent / "site" / "build-lint-page.py")
blp = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(blp)

RANK = {"error": 0, "warn": 1, "info": 2}


def resolve(arg):
    """Path to the lint.json that <arg> names, or None."""
    p = Path(arg)
    cands = []
    if p.is_file():
        cands = [p] if p.name != "capture.json" else [p.with_name("lint.json")]
    elif p.is_dir():
        cands = [p / "lint.json", p / "lint" / "lint.json"]
    else:
        cands = [ROOT / "site" / "snapshots" / arg / "lint" / "lint.json"]
    return next((c for c in cands if c.is_file()), None)


def load(arg):
    path = resolve(arg)
    if not path:
        print(f"ui-lint: no lint data for {arg!r} (want a lint.json, capture dir, snapshot dir or snapshot id)", file=sys.stderr)
        sys.exit(2)
    doc = json.loads(path.read_text())
    if "cells" not in doc:
        print(f"ui-lint: {path} has no cells", file=sys.stderr)
        sys.exit(2)
    for c in doc["cells"]:
        for f in c.get("findings", []):
            f.pop("status", None)  # a published lint.json carries its own diff; recompute
    if (path.parent / "images").is_dir():  # a capture dir: the minimap check reads its screenshots
        blp.add_canvas_findings(doc, str(path.parent))
    blp.mark_na(doc)
    return doc, path


def flat(doc):
    for c in doc["cells"]:
        for f in c.get("findings", []):
            yield {"screen": c["screen"], "profile": c["profile"], "form": c["form"],
                   **{k: f.get(k) for k in ("rule", "sev", "el", "text", "detail", "box", "status", "na") if k != "na" or f.get(k)}}


def at_or_above(sev, level, na=None):
    """Counts toward --fail-on. An n/a finding (intended layout, build-lint-page INTENDED_HUD) never does."""
    return not na and level != "none" and RANK.get(sev, 9) <= RANK[level]


def report(cur, base=None, fail_on="error"):
    """Pure: the JSON report for one doc, or a baseline/candidate pair."""
    if base is not None:
        cur, fixed = blp.diff(cur, base)
    else:
        fixed = []
    rows = list(flat(cur))
    if base is not None:
        new = [r for r in rows if r["status"] == "new"]
        unchanged = [r for r in rows if r["status"] == "still"]
        failing = [r for r in new if at_or_above(r["sev"], fail_on, r.get("na"))]
    else:
        new, unchanged = [], []
        failing = [r for r in rows if at_or_above(r["sev"], fail_on, r.get("na"))]
    count = lambda rs: {s: sum(r["sev"] == s and not r.get("na") for r in rs) for s in RANK}
    out = {"mode": "diff" if base is not None else "single", "fail_on": fail_on, "pass": not failing,
           "cells": len(cur["cells"]), "sha": cur.get("sha"), "counts": count(rows)}
    if base is not None:
        out.update({"baseline_sha": base.get("sha"), "new": new, "fixed": fixed, "unchanged": unchanged,
                    "counts_new": count(new), "counts_fixed": count(fixed), "counts_unchanged": count(unchanged)})
    else:
        out["findings"] = rows
    out["failing"] = len(failing)
    return out


def line(r):
    t = f' "{r["text"][:40]}"' if r.get("text") else ""
    t += f' (n/a: {r["na"]})' if r.get("na") else ""
    return f'  [{r["sev"]}] {r["screen"]} {r["profile"]}/{r["form"]} {r["rule"]} {r["el"]}{t} - {r.get("detail") or ""}'


def text(rep, verbose):
    o = []
    c = rep["counts"]
    o.append(f'cells {rep["cells"]} · findings: {c["error"]} error, {c["warn"]} warn, {c["info"]} info')
    show = lambda rs: [line(r) for r in sorted(rs, key=lambda r: RANK.get(r["sev"], 9)) if verbose or r["sev"] != "info"]
    if rep["mode"] == "diff":
        for name in ("new", "fixed", "unchanged"):
            k = rep[f"counts_{name}"]
            o.append(f'{name.upper()}: {k["error"]} error, {k["warn"]} warn, {k["info"]} info')
            if name != "unchanged" or verbose:
                o += show(rep[name])
    else:
        o += show(rep["findings"])
    verdict = "PASS" if rep["pass"] else "FAIL"
    scope = "new " if rep["mode"] == "diff" else ""
    o.append(f'{verdict}: {rep["failing"]} {scope}finding(s) at or above {rep["fail_on"]}' if rep["fail_on"] != "none" else f"{verdict} (--fail-on none)")
    return "\n".join(o)


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("manifest", nargs="?")
    ap.add_argument("--baseline")
    ap.add_argument("--candidate")
    ap.add_argument("--fail-on", choices=["error", "warn", "info", "none"], default="error")
    ap.add_argument("--json", action="store_true")
    ap.add_argument("-v", "--verbose", action="store_true", help="also list info and unchanged findings")
    a = ap.parse_args(argv)
    if a.baseline or a.candidate:
        if not (a.baseline and a.candidate) or a.manifest:
            ap.error("use either <manifest> or both --baseline and --candidate")
        cur, _ = load(a.candidate)
        base, _ = load(a.baseline)
    elif a.manifest:
        cur, base = load(a.manifest)[0], None
    else:
        ap.error("give <manifest>, or --baseline and --candidate")
    rep = report(cur, base, a.fail_on)
    print(json.dumps(rep, indent=1) if a.json else text(rep, a.verbose))
    return 0 if rep["pass"] else 1


if __name__ == "__main__":
    sys.exit(main())
