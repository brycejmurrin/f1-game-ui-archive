// scripts/publish/publish_gate.py + config/publish-gate.json (#77 finding 1: a bad capture must not
// replace the only snapshot). Each test builds a tiny site (two snapshots, content-addressed WebP
// assets) from image specs, then runs the gate CLI on it: healthy, blank, black, duplicate, rotate
// gate, mass change, screen drop, pre-existing, accept. Needs python3 + Pillow + numpy.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const GATE = path.join(ROOT, "scripts/publish/publish_gate.py");
const env = { ...process.env, PYTHONDONTWRITEBYTECODE: "1" };
const HAS_PIL = spawnSync("python3", ["-c", "import PIL, numpy"], { env }).status === 0;
const opts = { skip: !HAS_PIL && "needs python3 Pillow + numpy (pip install pillow numpy)" };

const PREV = "2026-12-01-aaaaaaaaaa";
const NEW = "2026-12-02-bbbbbbbbbb";
const VPS = ["portrait", "landscape", "desktop"];
const SCREENS = ["title", "garage", "settings", "standings", "replay", "career", "store", "credits", "photo", "lobby"];

// Image specs: "n:<seed>" healthy noise-and-panels frame, "blank", "black", "gate" (a rotate-gate-like
// frame: black with one centred white glyph and three buttons), "same" (one shared healthy frame).
const BUILD = String.raw`
import hashlib, io, json, os, sys
import numpy as np
from PIL import Image
site, spec = sys.argv[1], json.loads(sys.argv[2])
os.makedirs(os.path.join(site, "assets"), exist_ok=True)
def frame(s):
    if s == "blank": a = np.full((120, 80, 3), 128, np.uint8)
    elif s == "black":
        a = np.zeros((120, 80, 3), np.uint8); a[2, 2] = 255
    elif s == "gate":
        a = np.zeros((120, 80, 3), np.uint8); a[30:40, 35:45] = 255
        for y in (55, 70, 85): a[y:y + 8, 15:65] = 40
    else:
        seed = 999 if s == "same" else int(s.split(":")[1])
        rng = np.random.default_rng(seed)
        a = rng.integers(0, 255, (12, 8, 3), dtype=np.uint8).repeat(10, 0).repeat(10, 1)
    b = io.BytesIO(); Image.fromarray(a).save(b, "WEBP", lossless=True); data = b.getvalue()
    h = hashlib.sha256(data).hexdigest()
    open(os.path.join(site, "assets", h + ".webp"), "wb").write(data)
    return "../../../assets/" + h + ".webp"
for sid, snap in spec.items():
    comp = os.path.join(site, "snapshots", sid, "compare"); os.makedirs(comp, exist_ok=True)
    pairs, singles = [], []
    thumb_only = set(snap.get("thumb_only", []))
    missing_single = set(snap.get("missing_single", []))
    for sc, vps in snap["cells"].items():
        for vp, profs in vps.items():
            entry = {"id": f"{sc}__{vp}", "screen": sc, "viewport": vp, "src": {}}
            for p, s in profs.items():
                key = f"{sc}|{vp}|{p}"
                if key in thumb_only or key in missing_single:
                    assert len(profs) == 1, "singleton fixture must have a single profile"
                    entry["single"] = p
                    if key not in missing_single:
                        entry["src"][p + "Thumb"] = frame(s)
                else:
                    entry["src"][p] = frame(s)
            (singles if "single" in entry else pairs).append(entry)
    open(os.path.join(comp, "index.html"), "w").write(
        '<html><script id="apex-data" type="application/json">' + json.dumps({"pairs": pairs, "singles": singles}) + "</script></html>")
    json.dump({"snapshot_id": sid, "capture": {"selection": {"mode": snap.get("mode", "full")}}},
              open(os.path.join(site, "snapshots", sid, "meta.json"), "w"))
`;

let seed = 0;
/** Every screen x viewport x profile a distinct healthy frame; `over` replaces cells by "screen|vp|profile". */
function snap(over = {}, { screens = SCREENS, mode = "full", base = null, vps = VPS } = {}) {
  const cells = {};
  for (const sc of screens) {
    cells[sc] = {};
    for (const vp of vps) {
      cells[sc][vp] = {};
      for (const p of ["default", "bryce"]) {
        const k = `${sc}|${vp}|${p}`;
        cells[sc][vp][p] = over[k] ?? base?.cells[sc]?.[vp]?.[p] ?? `n:${++seed}`;
      }
    }
  }
  return { mode, cells };
}

function gateConfig() {
  // The real limits, plus a reference hash for the fixture's "gate" frame (computed by the module).
  const cfg = JSON.parse(fs.readFileSync(path.join(ROOT, "config/publish-gate.json"), "utf8"));
  const r = spawnSync("python3", ["-c", `
import sys; sys.path.insert(0, ${JSON.stringify(path.join(ROOT, "scripts/publish"))})
import numpy as np; from PIL import Image; import publish_gate as g
a = np.zeros((120, 80, 3), np.uint8); a[30:40, 35:45] = 255
for y in (55, 70, 85): a[y:y + 8, 15:65] = 40
print(g.dhash(Image.fromarray(a).convert("L")))`], { encoding: "utf8", env });
  assert.equal(r.status, 0, r.stderr);
  cfg.gate_references = [{ name: "fixture gate", viewports: ["portrait"], dhash: r.stdout.trim() }];
  return cfg;
}

function run(prev, next, { accept = false, noPrev = false, cfg = gateConfig(), extra = [] } = {}) {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), "gate-"));
  const site = path.join(d, "site");
  const spec = noPrev ? { [NEW]: next } : { [PREV]: prev, [NEW]: next };
  const b = spawnSync("python3", ["-c", BUILD, site, JSON.stringify(spec)], { encoding: "utf8", env });
  assert.equal(b.status, 0, b.stderr);
  fs.writeFileSync(path.join(d, "cfg.json"), JSON.stringify(cfg));
  const args = [GATE, "--site", site, "--snapshot", NEW, "--config", path.join(d, "cfg.json"), "--md", path.join(d, "gate.md")];
  if (!noPrev) args.push("--prev", PREV);
  if (accept) args.push("--accept");
  args.push(...extra);
  const r = spawnSync("python3", args, { encoding: "utf8", env });
  return { status: r.status, stderr: r.stderr, rep: r.stdout ? JSON.parse(r.stdout) : null, md: fs.existsSync(path.join(d, "gate.md")) ? fs.readFileSync(path.join(d, "gate.md"), "utf8") : null,
    published: path.join(site, "snapshots", NEW, "gate.json") };
}

test("config/publish-gate.json: every limit the gate reads, plus the real rotate-gate reference", () => {
  const cfg = JSON.parse(fs.readFileSync(path.join(ROOT, "config/publish-gate.json"), "utf8"));
  for (const k of ["uniform_max_std", "black_level", "black_fraction", "max_same_image", "gate_max_distance"]) assert.equal(typeof cfg.cell[k], "number", k);
  for (const ch of ["uniform", "black", "duplicate", "undeclared", "gate"]) assert.equal(typeof cfg.limits.max_new_bad_cells[ch], "number", ch);
  assert.ok(cfg.limits.max_changed_fraction.selective <= 0.8);
  assert.ok(cfg.gate_references.some((r) => /^[0-9a-f]{64}$/.test(r.dhash)));
});

test("healthy: a full re-capture with some changes passes", opts, () => {
  const prev = snap();
  const next = snap({ "title|portrait|default": "n:5001", "garage|desktop|bryce": "n:5002" }, { base: prev });
  const { status, rep, md } = run(prev, next);
  assert.equal(status, 0, JSON.stringify(rep?.reasons));
  assert.equal(rep.passed, true);
  assert.equal(rep.numbers.cells, 60);
  assert.equal(rep.numbers.changed_cells, 2);
  assert.equal(rep.numbers.bad_cells, 0);
  assert.match(md, /gate: passed/);
});

test("blank: one near-uniform frame fails (uniform)", opts, () => {
  const prev = snap();
  const { status, rep, md } = run(prev, snap({ "career|landscape|default": "blank" }, { base: prev }));
  assert.equal(status, 1);
  assert.equal(rep.numbers.new_bad_by_check.uniform, 1);
  assert.match(rep.reasons.join("\n"), /newly flagged uniform .*career\|landscape\|default/);
  assert.match(md, /FAILED: not published, previous snapshot kept/);
  assert.match(md, /accept_gate=true/);
});

test("black: one mostly-black frame fails (black)", opts, () => {
  const prev = snap();
  const { status, rep } = run(prev, snap({ "store|desktop|bryce": "black" }, { base: prev }));
  assert.equal(status, 1);
  assert.equal(rep.numbers.new_bad_by_check.black, 1);
  assert.match(rep.reasons.join("\n"), /newly flagged black/);
});

test("duplicate: the wrong route landing 4 screens on one image fails; a known identical set is allowed", opts, () => {
  const prev = snap();
  const over = Object.fromEntries(["title", "garage", "settings", "standings"].flatMap((s) => [[`${s}|landscape|default`, "same"], [`${s}|landscape|bryce`, "same"]]));
  const next = snap(over, { base: prev });
  const bad = run(prev, next);
  assert.equal(bad.status, 1);
  assert.equal(bad.rep.numbers.new_bad_by_check.duplicate, 8);
  assert.match(bad.rep.reasons.join("\n"), /newly flagged duplicate/);
  // a pair of identical screens is within max_same_image 2, but undeclared (#129): see the next test
  const pair = run(prev, snap({ "title|landscape|default": "same", "garage|landscape|default": "same" }, { base: prev }));
  assert.equal(pair.rep.numbers.new_bad_by_check.duplicate, 0);
  const cfg = gateConfig();
  cfg.allow_duplicate_groups = [["title", "garage", "settings", "standings"]];
  assert.equal(run(prev, next, { cfg }).status, 0);
});

test("undeclared: two screens on one image fail unless screen-aliases.json declares them (#129: evening == daily)", opts, () => {
  const prev = snap();
  const over = { "replay|landscape|bryce": "same", "lobby|landscape|bryce": "same" };
  const bad = run(prev, snap(over, { base: prev }));
  assert.equal(bad.status, 1);
  assert.equal(bad.rep.numbers.new_bad_by_check.undeclared, 2);
  assert.equal(bad.rep.numbers.new_bad_by_check.duplicate, 0, "two is within max_same_image");
  assert.match(bad.rep.reasons.join("\n"), /2 cell\(s\) newly flagged undeclared .*lobby\|landscape\|bryce, replay\|landscape\|bryce/);
  // declared (alias or variant, either direction) or an allowed group: passes
  const declared = gateConfig(); declared.declared_aliases = [["lobby", "replay"]];
  assert.equal(run(prev, snap(over, { base: prev }), { cfg: declared }).status, 0);
  const group = gateConfig(); group.allow_duplicate_groups = [["replay", "lobby"]];
  assert.equal(run(prev, snap(over, { base: prev }), { cfg: group }).status, 0);
  // already identical in the previous snapshot: pre-existing, reported, not counted
  const pre = run(snap(over, { base: prev }), snap(over, { base: prev }));
  assert.equal(pre.status, 0, JSON.stringify(pre.rep.reasons));
  assert.equal(pre.rep.numbers.bad_by_check.undeclared, 2);
});

test("rotate gate: many new screens showing the rotate-to-landscape gate fail; one new screen is allowed", opts, () => {
  const prev = snap();
  // distinct images (not duplicates) that all match the reference perceptually
  const many = Object.fromEntries(["title", "garage", "settings"].flatMap((s) => [[`${s}|portrait|default`, "gate"], [`${s}|portrait|bryce`, "gate"]]));
  const bad = run(prev, snap(many, { base: prev }));
  assert.equal(bad.status, 1);
  assert.equal(bad.rep.numbers.new_bad_by_check.gate, 6);
  assert.match(bad.rep.reasons.join("\n"), /newly flagged gate/);
  const one = run(prev, snap({ "replay|portrait|default": "gate", "replay|portrait|bryce": "gate" }, { base: prev }));
  assert.equal(one.status, 0, JSON.stringify(one.rep.reasons));
  assert.equal(one.rep.numbers.new_bad_by_check.gate, 2);
  // the same frames in a landscape cell do not match a portrait-only reference
  const land = run(prev, snap({ "replay|landscape|default": "gate" }, { base: prev }));
  assert.equal(land.rep.numbers.bad_by_check.gate, 0);
});

test("pre-existing: frames flagged the same way in the previous snapshot do not count as new", opts, () => {
  const many = Object.fromEntries(["title", "garage", "settings"].flatMap((s) => [[`${s}|portrait|default`, "gate"], [`${s}|portrait|bryce`, "gate"]]));
  const prev = snap(many);
  const { status, rep } = run(prev, snap({}, { base: prev }));
  assert.equal(status, 0, JSON.stringify(rep.reasons));
  assert.equal(rep.numbers.bad_cells, 6);
  assert.equal(rep.numbers.new_bad_cells, 0);
  assert.match(rep.notes.join("\n"), /6 flagged cell\(s\) were flagged the same way/);
});

test("max_bad_fraction: too many broken cells fail even with no previous snapshot", opts, () => {
  const over = Object.fromEntries(SCREENS.slice(0, 4).flatMap((s) => VPS.map((v) => [`${s}|${v}|default`, "blank"])));
  const { status, rep } = run(null, snap(over), { noPrev: true });
  assert.equal(status, 1);
  assert.match(rep.reasons.join("\n"), /12 of 60 cells \(20\.0%\) look broken; limit 10%/);
  assert.match(rep.notes.join("\n"), /no previous snapshot/);
});

test("mass change: >80% of cells changed on a selective plan fails; the same on a full plan passes", opts, () => {
  const prev = snap();
  const sel = run(prev, snap({}, { mode: "selective" }));
  assert.equal(sel.status, 1);
  assert.equal(sel.rep.numbers.changed_fraction, 1);
  assert.match(sel.rep.reasons.join("\n"), /60 of 60 cells \(100\.0%\) changed .* selective plan; limit 80%/);
  const cfg = gateConfig();
  cfg.limits.max_changed_fraction.full = 1;
  assert.equal(run(prev, snap({}, { mode: "full" }), { cfg }).status, 0);
});

test("screen count drop beyond the limit fails and names the missing screens", opts, () => {
  const prev = snap();
  const cfg = gateConfig();
  cfg.limits.max_screen_drop = 1;
  const { status, rep } = run(prev, snap({}, { screens: SCREENS.slice(0, 8), base: prev }), { cfg });
  assert.equal(status, 1);
  assert.deepEqual(rep.numbers.screens_removed, ["lobby", "photo"]);
  assert.match(rep.reasons.join("\n"), /screen count dropped 10 -> 8 \(missing: lobby, photo\)/);
  // one screen gone is within max_screen_drop 1 and 10%
  assert.equal(run(prev, snap({}, { screens: SCREENS.slice(0, 9), base: prev }), { cfg }).status, 0);
});

test("--accept (accept_gate=true) reports the same failure but exits 0", opts, () => {
  const prev = snap();
  const { status, rep, md } = run(prev, snap({ "store|desktop|bryce": "black" }, { base: prev }), { accept: true });
  assert.equal(status, 0);
  assert.equal(rep.passed, false);
  assert.equal(rep.accepted, true);
  assert.match(md, /published anyway \(accept_gate=true\)/);
});

const IPAD = ["ipadportrait", "ipadlandscape"];

test("iPad forms: the first capture with them passes (forms_added), the next one fails if an iPad form vanishes", opts, () => {
  const before = snap();
  const first = snap({}, { base: before, vps: [...VPS, ...IPAD] });
  const r1 = run(before, first);
  assert.equal(r1.status, 0, JSON.stringify(r1.rep?.reasons));
  assert.deepEqual(r1.rep.numbers.forms_added, ["ipadlandscape", "ipadportrait"]);
  assert.equal(r1.rep.numbers.cells, 100);
  assert.equal(r1.rep.numbers.common_cells, 60, "new-form cells are not 'changed' cells");
  assert.equal(r1.rep.numbers.screens_by_form.ipadportrait, 10);
  assert.match(r1.rep.notes.join("\n"), /new form\(s\) ipadlandscape, ipadportrait/);
  // the iPad portrait jobs shot nothing: every screen is still in other forms, so only the per-form check sees it
  const lost = snap({}, { base: first, vps: [...VPS, "ipadlandscape"] });
  const r2 = run(first, lost);
  assert.equal(r2.status, 1);
  assert.deepEqual(r2.rep.numbers.screens_removed, []);
  assert.match(r2.rep.reasons.join("\n"), /ipadportrait: screen count dropped 10 -> 0/);
});

test("iPad forms: a rotate-gate frame on iPad portrait is not matched by the phone-portrait gate reference", opts, () => {
  const prev = snap({}, { vps: [...VPS, ...IPAD] });
  const { rep } = run(prev, snap({ "title|ipadportrait|bryce": "gate" }, { base: prev, vps: [...VPS, ...IPAD] }));
  assert.deepEqual(rep.bad_cells.filter((b) => b.checks.includes("gate")), [], "gate_references are scoped to phone portrait");
});

test("#129 W11: a passing (or accepted) gate publishes its report as snapshots/<NEW>/gate.json; a failing one does not", opts, () => {
  const prev = snap();
  let r = run(prev, snap({}, { base: prev }));
  assert.equal(r.status, 0);
  const doc = JSON.parse(fs.readFileSync(r.published, "utf8"));
  assert.equal(doc.schema, "apex-ui-gate/1");
  assert.deepEqual([doc.ok, doc.snapshot, doc.prev, doc.numbers.cells], [true, NEW, PREV, r.rep.numbers.cells]);
  r = run(prev, snap({ "career|landscape|default": "blank" }, { base: prev }));
  assert.equal(r.status, 1);
  assert.ok(!fs.existsSync(r.published), "a failed gate publishes nothing");
  r = run(prev, snap({ "career|landscape|default": "blank" }, { base: prev }), { accept: true });
  assert.equal(JSON.parse(fs.readFileSync(r.published, "utf8")).accepted, true);
  r = run(prev, snap({}, { base: prev }), { extra: ["--no-publish"] });
  assert.equal(r.status, 0);
  assert.ok(!fs.existsSync(r.published));
});

// #142 regression: existing per-form/profile counts cannot see a missing cell intersection.
function removeIntersection(prev, profile, form) {
  const next = structuredClone(prev);
  for (const vps of Object.values(next.cells)) delete vps[form]?.[profile];
  return next;
}
function withLight() {
  const prev = snap();
  for (const vps of Object.values(prev.cells)) {
    vps.portrait.light = `n:${++seed}`;
    vps.desktop.light = `n:${++seed}`;
  }
  return prev;
}
for (const profile of ["default", "bryce", "light"]) {
  test(`#142: loss of all ${profile}/desktop cells cannot hide in other forms and profiles`, opts, () => {
    const prev = withLight();
    const next = removeIntersection(prev, profile, "desktop");
    const r = run(prev, next);
    assert.equal(r.status, 1, JSON.stringify(r.rep));
    assert.deepEqual(r.rep.numbers.screens_removed, []);
    assert.match(r.rep.reasons.join("\n"), new RegExp(profile + "/desktop"));
    const row = r.rep.numbers.profile_form_coverage.find((x) => x.profile === profile && x.form === "desktop");
    assert.equal(row.previous, 10);
    assert.equal(row.current, 0);
    assert.deepEqual(row.missing, [...SCREENS].sort());
    assert.match(r.md, /previously covered profile\/form/);
    assert.ok(!fs.existsSync(r.published));
  });
}

test("#142: new, unchanged and deliberately n/a intersections are valid, partial loss respects limits", opts, () => {
  const prev = snap();
  // phonepad only exists for touch devices; prior missing desktop cells aren't expected.
  prev.cells.phonepad = { portrait: { default: "n:14001", bryce: "n:14002" } };
  let next = structuredClone(prev);
  next.cells.title.portrait.light = "n:14003"; // a genuinely new profile/form intersection
  delete next.cells.lobby.desktop.bryce; // 1 / 10 is within the 10% cap
  let r = run(prev, next);
  assert.equal(r.status, 0, JSON.stringify(r.rep?.reasons));
  assert.ok(r.rep.numbers.profile_form_coverage.some((x) => x.profile === "light" && x.form === "portrait" && x.previous === 0));
  delete next.cells.career.desktop.bryce; // 2 / 10 exceeds the cap
  r = run(prev, next);
  assert.equal(r.status, 1);
  assert.match(r.rep.reasons.join("\n"), /bryce\/desktop/);
});

test("#142: an intentional retirement may use the existing explicit accept override, but reports the missing cells", opts, () => {
  const prev = withLight();
  const next = removeIntersection(prev, "light", "desktop");
  const r = run(prev, next, { accept: true });
  assert.equal(r.status, 0);
  assert.equal(r.rep.passed, false);
  assert.equal(r.rep.accepted, true);
  assert.match(r.rep.reasons.join("\n"), /light\/desktop/);
  assert.match(r.md, /published anyway/);
});

test("#142: a thumbnail-only singleton is present and measured, including blank-frame regressions", opts, () => {
  const prev = snap();
  delete prev.cells.title.desktop.bryce; // one actual source for this singleton
  prev.thumb_only = ["title|desktop|default"];
  let next = structuredClone(prev);
  let r = run(prev, next);
  assert.equal(r.status, 0, JSON.stringify(r.rep?.reasons));
  assert.equal(r.rep.numbers.cells, 59);
  assert.equal(r.rep.numbers.thumbnail_only_cells, 1);
  next.cells.title.desktop.default = "blank";
  r = run(prev, next);
  assert.equal(r.status, 1);
  assert.match(r.rep.reasons.join("\n"), /newly flagged uniform .*title\|desktop\|default/);
});

test("#142: a singleton that declares a profile but no image is malformed rather than silently missing", opts, () => {
  const prev = snap();
  const next = structuredClone(prev);
  delete next.cells.title.desktop.bryce;
  next.missing_single = ["title|desktop|default"];
  const r = run(prev, next, { accept: true });
  assert.equal(r.status, 2);
  assert.match(r.stderr, /singleton.*title\|desktop\|default/);
  assert.ok(!fs.existsSync(r.published));
});
