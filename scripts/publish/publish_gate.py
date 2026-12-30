#!/usr/bin/env python3
"""Publish sanity gate (#77 finding 1): refuse to publish a capture that looks broken.

  python3 scripts/publish/publish_gate.py --site site --snapshot NEW [--prev PREV]
          [--config config/publish-gate.json] [--json gate.json] [--md gate.md] [--accept]

With keep_snapshots: 1 (#21, #70) the retention prune deletes the previous snapshot right after
publish.py, so a bad capture (blank or black frames, a rotate/loading gate on every screen, the wrong
route landing everything on one screen, a mass change) would replace the only good set, and agents
treat the archive as truth. capture-snapshot.yml runs this gate AFTER publish.py has written NEW into
the working tree and BEFORE prune_snapshots.py and the commit; a failure stops the job there, so
nothing is pushed or pruned, and the failure comment on the rolling issue carries --md.

It reads only the site tree: each snapshot's compare/index.html apex-data (one cell per
screen x viewport x profile, images in the content-addressed site/assets/) and meta.json.

Per-cell checks (on each cell's thumbnail; full image sha256 when present, otherwise the
explicit singleton thumbnail's sha256):
  uniform    luminance stddev below cell.uniform_max_std (a blank frame)
  black      more than cell.black_fraction of pixels darker than cell.black_level
  duplicate  the same image for more than cell.max_same_image distinct screens in one
             viewport x profile (allow_duplicate_groups lists known identical sets)
  undeclared the same image as another screen in one viewport x profile when the two are not declared
             in config/screen-aliases.json (alias or variant) nor in allow_duplicate_groups: a recipe that
             lands on another screen (#129: evening byte-identical to daily), below max_same_image
  gate       perceptual hash (dHash) within cell.gate_max_distance bits of a known-bad
             reference (gate_references: the "rotate to landscape" gate, ...)
A bad cell that was bad for the same reason in PREV is pre-existing (reported, not counted against
max_new_bad_cells): the gate catches regressions, not frames Bryce already accepted. Without PREV
only max_bad_fraction applies.

Whole-snapshot checks:
  - new bad cells for a check > max_new_bad_cells[check], or all bad cells > max_bad_fraction of the cells;
  - cells changed vs PREV (image sha differs) > max_changed_fraction[plan mode];
  - distinct screens dropped vs PREV by more than max_screen_drop (count) or
    max_screen_drop_fraction, in all and in each form (viewport) PREV has (a form that vanished,
    e.g. the iPad forms' jobs shooting nothing); a form PREV lacks is reported in forms_added;
  - missing previously captured screens in every profile/form intersection: reject any complete
    loss, and apply the same count/fraction limits to partial loss. Deliberate large retirements
    use the existing reported --accept override; cells never captured by design are not expected.

Exit 0 when it passes, 1 when it fails (2 on bad input). When it passes (or is accepted) the report is also
written to <site>/snapshots/NEW/gate.json (#129 W11; --no-publish skips it), linked as index.json gate_url. --accept (force_capture with
accept_gate=true) reports the same findings but exits 0: Bryce publishes deliberately.
The JSON report is printed on stdout. evaluate() is pure (tests/publish-gate.test.mjs).
"""
import argparse, json, os, re, sys
from collections import defaultdict

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.abspath(os.path.join(HERE, "..", ".."))
CONFIG = os.path.join(ROOT, "config", "publish-gate.json")
DATA_RE = re.compile(r'<script id="apex-data" type="application/json">(.*?)</script>', re.S)
SHA_RE = re.compile(r"([0-9a-f]{64})\.[A-Za-z0-9]+$")
# config/capture.json profiles (default, bryce, light: #129 W12); a lane profile's image rides on the pair's entry.
sys.path.insert(0, os.path.join(ROOT, "scripts", "site"))
import screen_meta  # noqa: E402
PROFILES = tuple(screen_meta.PROFILES)
CHECKS = ("uniform", "black", "duplicate", "undeclared", "gate")
ALIASES = os.path.join(ROOT, "config", "screen-aliases.json")
CHECK_TEXT = {"uniform": "near-uniform frame", "black": "mostly black frame",
              "duplicate": "same image as other screens", "undeclared": "same image as a screen it is not declared an alias of",
              "gate": "matches a rotate/loading gate reference"}


# ---------- reading a snapshot ----------

def read_cells(site, sid):
    """{cell key: {screen, viewport, profile, sha, image, thumb}} from snapshots/<sid>/compare/."""
    comp = os.path.join(site, "snapshots", sid, "compare")
    with open(os.path.join(comp, "index.html"), encoding="utf-8") as f:
        m = DATA_RE.search(f.read())
    if not m:
        raise ValueError(f"{sid}: compare/index.html has no apex-data block")
    data = json.loads(m.group(1))
    cells = {}
    for e in data.get("pairs", []) + data.get("singles", []):
        src = e.get("src") or {}
        for prof in PROFILES:
            full, thumb = src.get(prof), src.get(prof + "Thumb")
            key = f"{e['screen']}|{e['viewport']}|{prof}"
            singleton = e.get("single") == prof
            if not (full or thumb):
                if singleton:
                    raise ValueError(f"{sid}: singleton {key} declares no image")
                continue
            if not full and not singleton:
                raise ValueError(f"{sid}: {key} has a thumbnail but no full image or singleton declaration")
            primary = full or thumb
            thumbnail = thumb or primary
            m, tm = SHA_RE.search(primary), SHA_RE.search(thumbnail)
            if not m or not tm:
                raise ValueError(f"{sid}: {key} has a non-content-addressed image")
            cells[key] = {
                "screen": e["screen"], "viewport": e["viewport"], "profile": prof, "sha": m.group(1),
                "image": os.path.normpath(os.path.join(comp, primary)),
                "thumb": os.path.normpath(os.path.join(comp, thumbnail)),
                "thumb_sha": tm.group(1), "thumbnail_only": not full,
            }
    return cells


def read_mode(site, sid):
    try:
        with open(os.path.join(site, "snapshots", sid, "meta.json")) as f:
            sel = (json.load(f).get("capture") or {}).get("selection") or {}
        return "selective" if sel.get("mode") == "selective" else "full"
    except (OSError, ValueError):
        return "full"


# ---------- image metrics (Pillow + numpy) ----------

def dhash(gray, size=16):
    """Difference hash: (size+1) x size grayscale, one bit per horizontal gradient; hex string."""
    import numpy as np
    from PIL import Image
    a = np.asarray(gray.resize((size + 1, size), Image.BILINEAR), dtype=np.int16)
    bits = (a[:, 1:] > a[:, :-1]).flatten()
    return "%0*x" % (size * size // 4, int("".join("1" if b else "0" for b in bits), 2))


def hamming(a, b):
    return bin(int(a, 16) ^ int(b, 16)).count("1")


def image_metrics(path, black_level):
    """{std, dark, dhash} of one image: luminance stddev, fraction of pixels below black_level."""
    import numpy as np
    from PIL import Image
    with Image.open(path) as im:
        gray = im.convert("L")
        gray.load()
    a = np.asarray(gray, dtype=np.float32)
    return {"std": round(float(a.std()), 2), "dark": round(float((a < black_level).mean()), 4), "dhash": dhash(gray)}


def measure(cells, cfg, cache=None):
    """Adds std/dark/dhash to every cell (cached by thumbnail path: shared images are measured once)."""
    cache = {} if cache is None else cache
    level = cfg["cell"]["black_level"]
    for c in cells.values():
        if c["thumb"] not in cache:
            cache[c["thumb"]] = image_metrics(c["thumb"], level)
        c.update(cache[c["thumb"]])
    return cells


# ---------- the gate (pure) ----------

def cell_problems(cells, cfg):
    """{cell key: sorted list of check names that flag it}. Cells must carry sha/std/dark/dhash."""
    cc = cfg["cell"]
    allowed = [set(g) for g in cfg.get("allow_duplicate_groups") or []]
    declared = {frozenset(p) for p in cfg.get("declared_aliases") or []}
    by_image = defaultdict(set)
    for c in cells.values():
        by_image[(c["viewport"], c["profile"], c["sha"])].add(c["screen"])
    refs = [r for r in cfg.get("gate_references") or [] if r.get("dhash")]
    out = {}
    for key, c in cells.items():
        bad = []
        if c["std"] < cc["uniform_max_std"]:
            bad.append("uniform")
        if c["dark"] > cc["black_fraction"]:
            bad.append("black")
        same = by_image[(c["viewport"], c["profile"], c["sha"])]
        if len(same) > cc["max_same_image"] and not any(same <= g for g in allowed):
            bad.append("duplicate")
        others = same - {c["screen"]}
        if others and not any(same <= g for g in allowed) and not all(frozenset((c["screen"], o)) in declared for o in others):
            bad.append("undeclared")
        for r in refs:
            if (not r.get("viewports") or c["viewport"] in r["viewports"]) and hamming(c["dhash"], r["dhash"]) <= cc["gate_max_distance"]:
                bad.append("gate")
                break
        if bad:
            out[key] = bad
    return out


def cells_by_profile(cells):
    """{profile: number of cells} (the pair, then the lane profiles such as light, #129 W12)."""
    out = defaultdict(int)
    for c in cells.values():
        out[c["profile"]] += 1
    return dict(out)


def screens_by_profile(cells):
    """{profile: {screens with a cell in it}}."""
    out = defaultdict(set)
    for c in cells.values():
        out[c["profile"]].add(c["screen"])
    return dict(out)


def screens_by_form(cells):
    """{viewport (form): {screens with a cell in it}}."""
    out = defaultdict(set)
    for c in cells.values():
        out[c["viewport"]].add(c["screen"])
    return dict(out)


def screens_by_profile_form(cells):
    """{(profile, viewport): {screens with a cell in it}}; independent marginals hide lost intersections."""
    out = defaultdict(set)
    for c in cells.values():
        out[(c["profile"], c["viewport"])].add(c["screen"])
    return dict(out)


def image_changed(a, b):
    """Use the corresponding thumbnail when either entry has only a thumbnail."""
    if a.get("thumbnail_only") or b.get("thumbnail_only"):
        return a.get("thumb_sha", a["sha"]) != b.get("thumb_sha", b["sha"])
    return a["sha"] != b["sha"]


def evaluate(new, prev, cfg, mode="full", accept=False):
    """Pure gate: `new`/`prev` are {cell key: cell with sha, std, dark, dhash, screen, viewport,
    profile}; prev may be None (first snapshot: relative checks are skipped). Returns the report."""
    lim = cfg["limits"]
    reasons, notes = [], []
    n = len(new)
    if n == 0:
        reasons.append("the snapshot has no cells")
    bad = cell_problems(new, cfg)
    prev_bad = cell_problems(prev, cfg) if prev else {}
    fresh = {k: [p for p in v if p not in prev_bad.get(k, [])] for k, v in bad.items()}
    fresh = {k: v for k, v in fresh.items() if v}
    by_check = {ch: sum(1 for v in bad.values() if ch in v) for ch in CHECKS}
    new_by_check = {ch: sum(1 for v in fresh.values() if ch in v) for ch in CHECKS}
    for ch in CHECKS if prev else ():  # no baseline: only max_bad_fraction applies
        cap = lim["max_new_bad_cells"].get(ch, 0)
        if new_by_check[ch] > cap:
            cells = sorted(k for k, v in fresh.items() if ch in v)
            reasons.append(f"{new_by_check[ch]} cell(s) newly flagged {ch} ({CHECK_TEXT[ch]}): "
                           f"{', '.join(cells[:8])}{' ...' if len(cells) > 8 else ''}; limit {cap}")
    bad_frac = len(bad) / n if n else 0.0
    if bad_frac > lim["max_bad_fraction"]:
        reasons.append(f"{len(bad)} of {n} cells ({bad_frac:.1%}) look broken; limit {lim['max_bad_fraction']:.0%}")
    if len(bad) > len(fresh):
        notes.append(f"{len(bad) - len(fresh)} flagged cell(s) were flagged the same way in the previous snapshot (pre-existing)")

    numbers = {"cells": n, "screens": len({c["screen"] for c in new.values()}), "mode": mode,
               "cells_by_profile": {p: cells_by_profile(new).get(p, 0) for p in sorted(cells_by_profile(new), key=lambda p: (PROFILES.index(p) if p in PROFILES else 9, p))},
               "thumbnail_only_cells": sum(bool(c.get("thumbnail_only")) for c in new.values()),
               "bad_cells": len(bad), "bad_fraction": round(bad_frac, 4), "new_bad_cells": len(fresh),
               "bad_by_check": by_check, "new_bad_by_check": new_by_check}
    # Require coverage of previously observed intersections, not a Cartesian product:
    # historic partial snapshots, recipe N/A cells and the intentionally sparse light lane are valid.
    old_groups, new_groups = screens_by_profile_form(prev or {}), screens_by_profile_form(new)
    coverage = []
    for profile, form in sorted(old_groups.keys() | new_groups.keys()):
        old = old_groups.get((profile, form), set())
        current = new_groups.get((profile, form), set())
        missing = sorted(old - current)
        coverage.append({"profile": profile, "form": form, "previous": len(old),
                         "current": len(current), "missing": missing, "added": sorted(current - old)})
        if old and (not current or len(missing) > lim["max_screen_drop"]
                    or len(missing) / len(old) > lim["max_screen_drop_fraction"]):
            reasons.append(f"{profile}/{form}: previously covered profile/form lost {len(missing)} of {len(old)} screens "
                           f"(current: {len(current)}; missing: {', '.join(missing[:12])}"
                           f"{' ...' if len(missing) > 12 else ''}); complete loss forbidden; "
                           f"limit {lim['max_screen_drop']} or {lim['max_screen_drop_fraction']:.0%} per intersection")
    numbers["profile_form_coverage"] = coverage
    if prev:
        common = set(new) & set(prev)
        changed = sum(1 for k in common if image_changed(new[k], prev[k]))
        thumbnail_comparisons = sum(bool(new[k].get("thumbnail_only") or prev[k].get("thumbnail_only")) for k in common)
        if thumbnail_comparisons:
            notes.append(f"{thumbnail_comparisons} common cell(s) compared by thumbnail identity because one or both snapshots lack a full image")
        frac = changed / len(common) if common else 0.0
        cap = (lim.get("max_changed_fraction") or {}).get(mode)
        if cap is not None and common and frac > cap:
            reasons.append(f"{changed} of {len(common)} cells ({frac:.1%}) changed vs the previous snapshot on a {mode} plan; limit {cap:.0%}")
        ps = {c["screen"] for c in prev.values()}
        ns = {c["screen"] for c in new.values()}
        gone = sorted(ps - ns)
        drop = len(ps) - len(ns)
        if drop > lim["max_screen_drop"] or (ps and drop / len(ps) > lim["max_screen_drop_fraction"]):
            reasons.append(f"screen count dropped {len(ps)} -> {len(ns)} (missing: {', '.join(gone[:12])}{' ...' if len(gone) > 12 else ''}); "
                           f"limit {lim['max_screen_drop']} or {lim['max_screen_drop_fraction']:.0%}")
        # Per form (viewport): the same screen-count limits, so one form's cells vanishing (an iPad job
        # that shot nothing, a viewport renamed in f1-game) is caught though every screen is still in another form.
        pf, nf = screens_by_form(prev), screens_by_form(new)
        for v in sorted(pf):
            vd = len(pf[v]) - len(nf.get(v, ()))
            if vd > lim["max_screen_drop"] or vd / len(pf[v]) > lim["max_screen_drop_fraction"]:
                vgone = sorted(pf[v] - nf.get(v, set()))
                reasons.append(f"{v}: screen count dropped {len(pf[v])} -> {len(nf.get(v, ()))} (missing: {', '.join(vgone[:12])}"
                               f"{' ...' if len(vgone) > 12 else ''}); limit {lim['max_screen_drop']} or {lim['max_screen_drop_fraction']:.0%} per form")
        # Per profile: the same limits on cells, so a lane profile (light) whose cells vanish is caught too, though
        # the pair still has every screen. A profile new in this snapshot is a note.
        pp, np_ = cells_by_profile(prev), cells_by_profile(new)
        ps_, ns_ = screens_by_profile(prev), screens_by_profile(new)
        for p in sorted(ps_):
            d = len(ps_[p]) - len(ns_.get(p, ()))
            if d > lim["max_screen_drop"] or d / len(ps_[p]) > lim["max_screen_drop_fraction"]:
                pgone = sorted(ps_[p] - ns_.get(p, set()))
                reasons.append(f"profile {p}: screen count dropped {len(ps_[p])} -> {len(ns_.get(p, ()))} (missing: {', '.join(pgone[:12])}"
                               f"{' ...' if len(pgone) > 12 else ''}); limit {lim['max_screen_drop']} or {lim['max_screen_drop_fraction']:.0%} per profile")
        padded = sorted(set(np_) - set(pp))
        if padded:
            notes.append(f"new profile(s) {', '.join(padded)}: {sum(np_[p] for p in padded)} cells with no previous snapshot to compare with; "
                         f"their flagged cells count as new")
        numbers["profiles_added"] = padded
        added = sorted(set(nf) - set(pf))
        if added:
            notes.append(f"new form(s) {', '.join(added)}: their cells have no previous snapshot to compare with "
                         f"({sum(len(nf[v]) for v in added)} screens); their flagged cells count as new")
        numbers.update({"prev_cells": len(prev), "prev_screens": len(ps), "common_cells": len(common),
                        "changed_cells": changed, "changed_fraction": round(frac, 4), "screens_removed": gone,
                        "screens_added": sorted(ns - ps), "forms_added": added,
                        "screens_by_form": {v: len(x) for v, x in sorted(nf.items())}})
    else:
        notes.append("no previous snapshot: new-cell, change and screen-count checks skipped")
    ok = not reasons
    return {"ok": ok or accept, "passed": ok, "accepted": bool(accept and not ok), "reasons": reasons, "notes": notes,
            "numbers": numbers,
            "bad_cells": [{"cell": k, "checks": v, "new": k in fresh} for k, v in sorted(bad.items())]}


def markdown(rep, sid, prev):
    head = ("passed" if rep["passed"] else
            "FAILED, published anyway (accept_gate=true)" if rep["accepted"] else "FAILED: not published, previous snapshot kept")
    n = rep["numbers"]
    lines = [f"### Publish sanity gate: {head}", "",
             f"Snapshot `{sid}` vs previous `{prev or 'none'}` ({n['mode']} plan): {n['cells']} cells, {n['screens']} screens; "
             f"{n['bad_cells']} flagged ({n['new_bad_cells']} new)"
             + (f"; {n['changed_cells']}/{n['common_cells']} cells changed ({n['changed_fraction']:.1%})" if "changed_cells" in n else "") + "."]
    if rep["reasons"]:
        lines += ["", *[f"- {r}" for r in rep["reasons"]]]
    if rep["notes"]:
        lines += ["", *[f"- note: {r}" for r in rep["notes"]]]
    coverage = n.get("profile_form_coverage", [])
    if coverage:
        lines += ["", "<details><summary>Profile/form coverage (previously captured cells)</summary>", "",
                  "| Profile/form | Previous | Current | Missing screens |", "|---|---:|---:|---|",
                  *[f"| {r['profile']}/{r['form']} | {r['previous']} | {r['current']} | "
                    f"{len(r['missing'])}: {', '.join(r['missing'][:12])}{' ...' if len(r['missing']) > 12 else ''} |"
                    for r in coverage], "", "</details>"]
    if n.get("thumbnail_only_cells"):
        lines += ["", f"Thumbnail-only singleton cells measured: {n['thumbnail_only_cells']}."]
    newbad = [b for b in rep["bad_cells"] if b["new"]]
    if newbad:
        lines += ["", "<details><summary>New flagged cells</summary>", "",
                  *[f"- `{b['cell']}`: {', '.join(b['checks'])}" for b in newbad[:60]], "", "</details>"]
    if not rep["passed"] and not rep["accepted"]:
        lines += ["", "If this capture is right, re-run Detect UI changes with force_capture=true and accept_gate=true "
                      "(limits: config/publish-gate.json)."]
    return "\n".join(lines) + "\n"


def load_config(path, aliases=ALIASES):
    """The gate config; its declared_aliases gain the [screen, of] pairs of config/screen-aliases.json (absent file: none)."""
    with open(path) as f:
        cfg = json.load(f)
    pairs = list(cfg.get("declared_aliases") or [])
    try:
        with open(aliases) as f:
            pairs += [[k, v["of"]] for k, v in (json.load(f).get("aliases") or {}).items() if v.get("of")]
    except OSError:
        pass
    cfg["declared_aliases"] = pairs
    return cfg


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--site", default=os.path.join(ROOT, "site"))
    ap.add_argument("--snapshot", required=True)
    ap.add_argument("--prev", default="", help="previous snapshot id ('' = none)")
    ap.add_argument("--config", default=CONFIG)
    ap.add_argument("--aliases", default=ALIASES, help="config/screen-aliases.json (pairs exempt from 'undeclared')")
    ap.add_argument("--json", default=None)
    ap.add_argument("--md", default=None)
    ap.add_argument("--accept", action="store_true", help="accept_gate=true: report but exit 0")
    ap.add_argument("--no-publish", action="store_true",
                    help="do not write the report to <site>/snapshots/<NEW>/gate.json (written when the gate passes)")
    a = ap.parse_args(argv)
    try:
        cfg = load_config(a.config, a.aliases)
        cache = {}
        new = measure(read_cells(a.site, a.snapshot), cfg, cache)
        prev = None
        if a.prev and a.prev != a.snapshot and os.path.isdir(os.path.join(a.site, "snapshots", a.prev)):
            prev = measure(read_cells(a.site, a.prev), cfg, cache)
    except (OSError, ValueError, KeyError) as err:
        print(f"publish_gate: {err}", file=sys.stderr)
        return 2
    rep = evaluate(new, prev, cfg, mode=read_mode(a.site, a.snapshot), accept=a.accept)
    rep.update({"snapshot": a.snapshot, "prev": a.prev if prev else None})
    text = json.dumps(rep, indent=2)
    if a.json:
        with open(a.json, "w") as f:
            f.write(text + "\n")
    if a.md:
        with open(a.md, "w") as f:
            f.write(markdown(rep, a.snapshot, rep["prev"]))
    # #129 W11: a snapshot that is published carries its gate report (index.json gate_url). A failed gate
    # publishes nothing (capture-snapshot.yml stops before the commit), so neither is the report.
    snap_dir = os.path.join(a.site, "snapshots", a.snapshot)
    if rep["ok"] and not a.no_publish and os.path.isdir(snap_dir):
        with open(os.path.join(snap_dir, "gate.json"), "w") as f:
            f.write(json.dumps({"schema": "apex-ui-gate/1", **rep}, indent=1) + "\n")
    print(text)
    for r in rep["reasons"]:
        print(f"publish_gate: {r}", file=sys.stderr)
    return 0 if rep["ok"] else 1


if __name__ == "__main__":
    sys.exit(main())
