// UI lint (scripts/capture/lint.mjs rules, scripts/site/build-lint-page.py diff/summary/page) on fixtures.
// No browser. The page test spawns python3 with Pillow, as the capture job has.
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";
import { fileURLToPath } from "node:url";
import { extractProbe, checkLintContract, lintCell, buildLint, findingKey, pickBox, probeDescs, PROBE_MARKER, archiveProbe, contrastNeed, inkFits, typicalRatio } from "../scripts/capture/lint.mjs";
import { createRequire } from "node:module";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SCRIPTS = path.join(ROOT, "scripts");
const HAS_PIL = spawnSync("python3", ["-c", "import PIL"]).status === 0;
const tmp = (p) => fs.mkdtempSync(path.join(os.tmpdir(), p));

const AUDIT_SRC = `import x from "y";
// ---- the probe
${PROBE_MARKER}
  const out = { clipped: [] };
  if (!rootSel) { return out; }
  return out;
};
export function later() {}
`;

test("extractProbe lifts layout-audit's in-page PROBE arrow and nothing after it", () => {
  const src = extractProbe(AUDIT_SRC);
  assert.ok(src.startsWith("(rootSel) => {"));
  assert.ok(src.endsWith("return out;\n}"));
  assert.ok(!src.includes("later"));
  assert.deepEqual(new Function(`return (${src})`)()("#x"), { clipped: [] });
  assert.equal(extractProbe("const PROBE = (root) => {};"), null, "renamed: no probe, lint turns off");
});

test("checkLintContract: problems disable lint, they are reported per file", () => {
  const files = { "/g/tools/ui/layout-audit.mjs": AUDIT_SRC, "/g/tools/ui/tap-floor.mjs": "export async function ensureTapFloor(page) {}" };
  const read = (p) => { if (!(p in files)) throw new Error("ENOENT"); return files[p]; };
  const contract = { sources: { "tools/ui/layout-audit.mjs": [PROBE_MARKER] }, exports: { "tools/ui/tap-floor.mjs": ["ensureTapFloor"] } };
  assert.deepEqual(checkLintContract("/g", contract, read), []);
  files["/g/tools/ui/tap-floor.mjs"] = "export const nothing = 1;";
  delete files["/g/tools/ui/layout-audit.mjs"];
  assert.deepEqual(checkLintContract("/g", contract, read), ["missing file tools/ui/layout-audit.mjs", "tools/ui/tap-floor.mjs no longer exports ensureTapFloor"]);
});

const RAW = {
  probe: {
    clipped: [
      { el: "#pm-open-driving", by: "#pm-settings-body", past: { top: 0, bottom: 0, left: 0, right: 9 }, text: "DRIVING AIDS" },
      { el: "path", by: "#title-car", past: { top: 26, bottom: 8, left: 0, right: 0 }, text: "" },
    ],
    offscreen: [{ el: "#far", box: [900, 10, 40, 40], text: "Far" }],
    underHardware: [{ el: "#back", into: { top: 0, bottom: 0, left: 12, right: 0 }, worst: 12, kind: "control", text: "BACK" }],
    starved: [{ el: "#list", h: 9, hidden: 300, text: "" }],
    smallTaps: [
      { el: "#tiny", w: 20, h: 20, text: "x" },
      { el: "#small", w: 40, h: 40, text: "Go" },
      { el: "#ok44", w: 60, h: 48, text: "OK" },
    ],
    tinyTaps: [{ el: "#tiny", w: 20, h: 20, text: "x" }],
    truncated: [{ el: "span.name", text: "SUSPENSI…" }],
    deepScroll: [{ el: "#body", screens: 5.2, h: 300, content: 1560 }],
    maps: [{ el: "#sel-preview-map", blank: true }, { el: "#track-detail-canvas", cropped: false }],
    docOverflowX: true,
    thresholds: { smallTaps: { floor: 52 } },
  },
  archive: {
    vw: 852, vh: 393, coarse: true,
    contrast: [
      { el: "p.lo", text: "faint", ratio: 1.5, need: 4.5, fontPx: 12, shadow: false, box: [1, 2, 3, 4] },
      { el: "p.sh", text: "shadowed", ratio: 3.4, need: 4.5, fontPx: 12, shadow: true, box: [1, 2, 3, 4] },
    ],
    overlaps: [{ el: "#a", text: "A", over: "#b", overText: "B", pct: 56, box: [30, 210, 60, 30] }],
    boxes: {
      "#pm-open-driving": [{ box: [5, 5, 10, 10], text: "OTHER", w: 10, h: 10 }, { box: [100, 50, 300, 44], text: "DRIVING AIDS…", w: 300, h: 44 }],
      "#small": [{ box: [7, 8, 40, 40], text: "Go", w: 40, h: 40 }],
    },
  },
};

test("lintCell: each rule gets its severity; boxes come from the archive lookup", () => {
  const { findings } = lintCell(RAW);
  const by = Object.fromEntries(findings.map((f) => [`${f.rule}:${f.el}`, f]));
  assert.equal(by["clipped:#pm-open-driving"].sev, "error");
  assert.deepEqual(by["clipped:#pm-open-driving"].box, [100, 50, 300, 44], "box picked by matching text");
  assert.match(by["clipped:#pm-open-driving"].detail, /right 9px/);
  assert.equal(by["clipped:path"].sev, "info", "clipped artwork without text is decoration");
  assert.equal(by["overflowX:html"].sev, "error");
  assert.deepEqual(by["offscreen:#far"].box, [900, 10, 40, 40]);
  assert.equal(by["underHardware:#back"].sev, "error");
  assert.equal(by["starved:#list"].sev, "error");
  assert.equal(by["tinyTap:#tiny"].sev, "error");
  assert.equal(by["tap44:#small"].sev, "warn");
  assert.deepEqual(by["tap44:#small"].box, [7, 8, 40, 40]);
  assert.equal(by["smallTap:#ok44"], undefined, "over 44 px on touch: under the house floor is not a finding (#76)");
  assert.equal(by["mapBlank:#sel-preview-map"].sev, "warn");
  assert.equal(by["mapBlank:#track-detail-canvas"], undefined);
  assert.equal(by["contrast:p.lo"].sev, "warn");
  assert.equal(by["contrast:p.sh"].sev, "info", "shadowed text over 3:1 is only info");
  assert.equal(by["overlap:#a"].sev, "warn");
  assert.match(by["overlap:#a"].detail, /56% under #b "B"/);
  assert.equal(by["truncated:span.name"].sev, "info");
  assert.equal(by["deepScroll:#body"].sev, "info");
});

test("lintCell: a fine-pointer (desktop) cell never gets the 44 px touch rule", () => {
  const raw = structuredClone(RAW);
  raw.archive.coarse = false;
  const r = lintCell(raw);
  assert.deepEqual(r.findings.filter((f) => f.el === "#small").map((f) => f.rule), [], "40 px with a mouse: over the 24 px WCAG floor");
  assert.equal(r.belowHouseFloor, 2, "#small and #ok44 are counted, not listed");
});

test("lintCell: probe failure is a finding, duplicates collapse, each rule is capped and the cap counted", () => {
  const raw = { error: "probe: boom", probe: { truncated: [] }, archive: { contrast: [] } };
  for (let i = 0; i < 30; i++) raw.probe.truncated.push({ el: `span.n${i}`, text: "t" });
  raw.probe.truncated.push({ el: "span.n0", text: "t" });
  const { findings, capped } = lintCell(raw, { maxPerRule: 25 });
  assert.equal(findings[0].rule, "probeError");
  assert.equal(findings.filter((f) => f.rule === "truncated").length, 25);
  assert.deepEqual(capped, { truncated: 5 });
});

test("findingKey ignores position; pickBox falls back to the first match; probeDescs lists named elements", () => {
  assert.equal(findingKey({ rule: "clipped", el: "span.a", text: "  Hello   world " }), "clipped|span.a|Hello world");
  assert.equal(findingKey({ rule: "clipped", el: "#a", text: "Hello" }), "clipped|#a", "an id is unique: no text in the key");
  assert.deepEqual(pickBox({ "#x": [{ box: [1, 1, 1, 1], text: "" }] }, { el: "#x", text: "zzz" }), [1, 1, 1, 1]);
  assert.equal(pickBox({}, { el: "#x" }), null);
  assert.deepEqual(probeDescs(RAW.probe).slice(0, 5), ["#pm-open-driving", "#pm-settings-body", "path", "#title-car", "#far"], "clipped findings add their container (by)");
});

test("buildLint covers the FINAL shots: retries and HUD cells count, unlinted ones are listed with a reason (#76)", () => {
  const shots = [
    { screen: "settings", profile: "default", form: "landscape", viewport: "ios-iphone-landscape", lint: "/raw/lint/settings__a.json" },
    { screen: "customize", profile: "bryce", form: "desktop", lint: "/raw-retry1-0/lint/customize__b.json" },   // shot on retry
    { screen: "hudmock-shipped-chase", profile: "default", form: "landscape", lint: "/raw-hud/default/lint/c.json" },
    { screen: "settings", profile: "bryce", form: "landscape", lint: "/raw/lint/settings__missing.json" },
    { screen: "title", profile: "bryce", form: "landscape", lint: null, lintOff: "lint off: probe renamed" },
  ];
  const read = [];
  const doc = buildLint({ shots, sha: "ab".repeat(20), readRaw: (f) => { read.push(f); return f.includes("missing") ? null : RAW; } });
  assert.deepEqual(read, shots.slice(0, 4).map((s) => s.lint), "a shot without a lint file is not read");
  assert.equal(doc.shots, 5);
  assert.equal(doc.cells.length, 3, "retry and HUD shots are linted");
  assert.equal(doc.cells_without_lint, 2, "shots - linted cells");
  assert.equal(doc.cells.length + doc.cells_without_lint, doc.shots);
  assert.deepEqual(doc.not_linted.map((x) => [x.screen, x.reason]), [["settings", "no lint facts written"], ["title", "lint off: probe renamed"]]);
  assert.deepEqual([doc.cells[0].profile, doc.cells[0].form, doc.cells[0].viewport, doc.cells[0].vw, doc.cells[0].coarse], ["default", "landscape", "ios-iphone-landscape", 852, true]);
  assert.equal(doc.cells[0].below_house_floor, 1, "#ok44 is counted per cell");
  assert.equal(doc.below_house_floor, 3);
  const n = doc.cells.reduce((k, c) => k + c.findings.length, 0);
  assert.equal(doc.counts.error + doc.counts.warn + doc.counts.info, n);
  assert.ok(doc.rules.contrast.label);
  assert.equal(doc.version, 3);
});

test("smallTap thresholds (#76): <24 px is tinyTap on any pointer, 24-43 px is tap44 on touch only, >=44 px is never a finding", () => {
  const tap = (w, h, coarse) => {
    const { findings, belowHouseFloor } = lintCell({ probe: { smallTaps: [{ el: "#t", w, h, text: "T" }], tinyTaps: [] }, archive: { coarse } });
    return [findings.map((f) => f.rule).join(",") || "-", belowHouseFloor];
  };
  assert.deepEqual(tap(20, 60, true), ["tinyTap", 0]);
  assert.deepEqual(tap(20, 60, false), ["tinyTap", 0], "under the WCAG floor with a mouse too");
  assert.deepEqual(tap(43, 60, true), ["tap44", 0]);
  assert.deepEqual(tap(43, 60, false), ["-", 1]);
  assert.deepEqual(tap(44, 44, true), ["-", 1], "44 px on a phone is fine");
  assert.deepEqual(tap(70, 52, true), ["-", 1], "under the 74 px house floor: counted only");
  assert.deepEqual(tap(24, 30, false), ["-", 1]);
});

test("findingKey is stable across live values (#76): timers and driver codes do not churn new/fixed", () => {
  const k = (el, text, rule = "clipped") => findingKey({ rule, el, text });
  assert.equal(k("#hud-gap-ahead", "▲ STR 110.6s"), k("#hud-gap-ahead", "▲ PER 123.7s"));
  assert.equal(k("span.sec-val", "23.456"), k("span.sec-val", "1:02.003"), "numbers only: keyed on el");
  assert.equal(k("div.lap", "LAP 3/57"), k("div.lap", "LAP 12/57"));
  assert.notEqual(k("button.opt", "Soft"), k("button.opt", "Hard"), "siblings keep their words");
  assert.notEqual(k("#a", "x"), k("#a", "x", "contrast"));
  // A finding whose live text changed between two cells of the same element dedupes to one.
  const { findings } = lintCell({ probe: { clipped: [
    { el: "#hud-gaps", by: "#hud", past: { left: 70 }, text: "▲ STR 110.6s" },
    { el: "#hud-gaps", by: "#hud", past: { left: 70 }, text: "▲ PER 123.7s" }] }, archive: {} });
  assert.equal(findings.length, 1);
});

test("collapseClipped: a clipped box's descendants fold into it as children (#76 cascade)", () => {
  const f = (el, box, by = "#hud", text = "S1") => ({ el, by, past: { right: 50 }, text, box });
  const raw = { probe: { clipped: [
    f("span.sec-val", [1300, 30, 20, 10]), f("#hud-sectors", [1293, 26, 38, 48]), f("div.sec-row", [1295, 28, 34, 14]),
    f("span.sec-lbl", [1296, 29, 10, 10]), f("#other", [1293, 26, 38, 48], "#panel", "Other"),
  ] }, archive: { boxes: {} } };
  for (const c of raw.probe.clipped) raw.archive.boxes[c.el] = [{ box: c.box, text: c.text, w: c.box[2], h: c.box[3] }];
  const { findings } = lintCell(raw);
  const by = Object.fromEntries(findings.map((x) => [x.el, x]));
  assert.deepEqual(Object.keys(by).sort(), ["#hud-sectors", "#other"]);
  assert.equal(by["#hud-sectors"].children, 3);
  assert.match(by["#hud-sectors"].detail, /\(\+3 inside\)$/);
  assert.equal(by["#other"].children, undefined, "clipped by another element: not folded");
});

// ---- build-lint-page.py ------------------------------------------------------------------------

function py(code, args = []) {
  const prelude = `
import importlib.util, json, sys
def load(name):
    spec = importlib.util.spec_from_file_location(name.replace("-", "_"), __import__("glob").glob(${JSON.stringify(SCRIPTS)} + "/*/" + name + ".py")[0])
    m = importlib.util.module_from_spec(spec); spec.loader.exec_module(m); return m
`;
  const r = spawnSync("python3", ["-c", prelude + code, ...args], { encoding: "utf8", env: { ...process.env, PYTHONDONTWRITEBYTECODE: "1" } });
  assert.equal(r.status, 0, r.stderr);
  return JSON.parse(r.stdout);
}

const cell = (screen, findings, extra = {}) => ({ screen, profile: "default", form: "landscape", viewport: "ios-iphone-landscape", vw: 100, vh: 50, findings, ...extra });
const F = (rule, el, sev = "error", text = "", box = [10, 10, 20, 10]) => ({ rule, sev, el, text, box, detail: `${rule} past the edge` });

test("diff + summary: new vs still there, gone only for cells captured in both, info not counted", () => {
  const prev = { cells: [
    cell("settings", [F("clipped", "#a"), F("clipped", "#gone"), F("truncated", "span", "info")]),
    cell("garage", [F("clipped", "#not-recaptured")]),
  ] };
  const cur = { sha: "s", cells: [cell("settings", [F("clipped", "#a", "error", "", [50, 5, 20, 10]), F("overlap", "#new", "warn"), F("truncated", "span", "info"), F("truncated", "span2", "info")])] };
  const r = py(`
m = load("build-lint-page")
cur, prev = json.loads(sys.argv[1]), json.loads(sys.argv[2])
doc, fixed = m.diff(cur, prev)
print(json.dumps({"status": [f["status"] for c in doc["cells"] for f in c["findings"]], "fixed": fixed,
  "summary": m.summarize(doc, fixed, False, "sid", "prev"), "base": m.summarize(m.diff(json.loads(sys.argv[1]), None)[0], [], True)}))
`, [JSON.stringify(cur), JSON.stringify(prev)]);
  assert.deepEqual(r.status, ["still", "new", "still", "new"], "a moved box is still the same finding");
  assert.deepEqual(r.fixed.map((f) => f.el), ["#gone"], "garage was not captured this time: not 'gone'");
  assert.equal(r.summary.total, 2);
  assert.equal(r.summary.new, 1);
  assert.equal(r.summary.fixed, 1);
  assert.deepEqual(r.summary.by_severity.info, { total: 2, new: 1 });
  assert.equal(r.base.baseline, true);
  assert.equal(r.base.new, null, "first linted snapshot: no 'new' count");
  assert.equal(r.base.total, 2);
});

test("crop_box scales CSS px to image px, pads, clamps; off-image boxes snap to the edge", () => {
  const r = py(`
m = load("build-lint-page")
print(json.dumps([m.crop_box([10, 10, 20, 10], 100, 50, 300, 150), m.crop_box([90, 40, 50, 50], 100, 50, 300, 150), m.crop_box([500, 10, 40, 40], 100, 50, 300, 150)]))
`);
  assert.deepEqual(r[0], [[0, 0, 174, 144], [30, 30, 90, 60]]);
  assert.deepEqual(r[1][1], [270, 120, 300, 150]);
  assert.deepEqual(r[2][1].slice(0, 1), [298], "off to the right: the right edge");
});

/** Minimal solid RGB PNG (no Pillow needed to make fixtures). */
function png(w, h) {
  const crc = (b) => { let c, t = []; for (let n = 0; n < 256; n++) { c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } c = 0xffffffff; for (const x of b) c = t[(c ^ x) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
  const chunk = (type, data) => { const len = Buffer.alloc(4); len.writeUInt32BE(data.length); const td = Buffer.concat([Buffer.from(type), data]); const c = Buffer.alloc(4); c.writeUInt32BE(crc(td)); return Buffer.concat([len, td, c]); };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 2;
  const raw = Buffer.alloc((w * 3 + 1) * h, 40);
  for (let y = 0; y < h; y++) raw[y * (w * 3 + 1)] = 0;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", ihdr), chunk("IDAT", zlib.deflateSync(raw)), chunk("IEND", Buffer.alloc(0))]);
}

test("build-lint-page.py: page, summary, thumbnails in the asset store, auto previous snapshot", () => {
  const site = tmp("lint-site-"), cap = tmp("lint-cap-");
  const old = path.join(site, "snapshots", "2026-12-17-aaaaaaaaaa");
  fs.mkdirSync(path.join(old, "lint"), { recursive: true });
  fs.writeFileSync(path.join(old, "meta.json"), JSON.stringify({ commit_date_utc: "2026-12-17T00:00:00Z" }));
  fs.writeFileSync(path.join(old, "lint", "lint.json"), JSON.stringify({ cells: [cell("settings", [F("clipped", "#a"), F("clipped", "#gone")])] }));
  const snap = path.join(site, "snapshots", "2026-12-18-bbbbbbbbbb");
  fs.mkdirSync(snap, { recursive: true });
  fs.mkdirSync(path.join(cap, "images", "default", "landscape"), { recursive: true });
  fs.writeFileSync(path.join(cap, "images", "default", "landscape", "settings.png"), png(300, 150));
  const lint = { sha: "c".repeat(40), rules: { clipped: { label: "Clipped / overflowing", src: "layout-audit" } },
    cells: [cell("settings", [F("clipped", "#a", "error", "x"), F("clipped", "#a2", "error", "y"), F("overlap", "#n", "warn", "<b>"), F("truncated", "s", "info")])] };
  lint.cells[0].findings[0].text = "";
  fs.writeFileSync(path.join(cap, "lint.json"), JSON.stringify(lint));
  const r = spawnSync("python3", [path.join(SCRIPTS, "site/build-lint-page.py"), "--lint", path.join(cap, "lint.json"), "--images", cap, "--snapshot", snap, "--site", site], { encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
  const summary = JSON.parse(r.stdout);
  assert.equal(summary.previous, "2026-12-17-aaaaaaaaaa");
  assert.deepEqual([summary.new, summary.total, summary.fixed], [2, 3, 1]);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(snap, "lint", "summary.json"), "utf8")), summary);
  const out = JSON.parse(fs.readFileSync(path.join(snap, "lint", "lint.json"), "utf8"));
  const thumbs = out.cells[0].findings.filter((f) => f.thumb).map((f) => f.thumb);
  // Without Pillow (the no-browser unit job) the page is built without thumbnails.
  assert.equal(thumbs.length, HAS_PIL ? 3 : 0, "error + warn with a box get a thumbnail, info does not");
  for (const t of thumbs) assert.ok(fs.existsSync(path.join(site, "assets", t)) && /^[0-9a-f]{64}\.webp$/.test(t));
  const page = fs.readFileSync(path.join(snap, "lint", "index.html"), "utf8");
  assert.match(page, /data-filter="error"[^>]*><i><\/i>Errors 2</, "severity filter chip with its count");
  assert.match(page, /<details class="scr" id="s-settings" open>/, "one collapsible group per screen, open when it has a new error");
  assert.match(page, /\+1 more, same cause/, "same cell + rule + detail is one card");
  assert.match(page, /Gone since 2026-12-17-aaaaaaaaaa \(1\)/);
  assert.match(page, /href="\.\.\/\.\.\/\.\.\/latest\/gallery\/#settings\/landscape\/default"/, "each finding links to its gallery cell");
  assert.match(page, /<button class="btn copy" type="button">Copy issue<\/button>/, "copy-as-issue button (text built in the page)");
  assert.match(page, /<script id="fixes" type="application\/json">\{"clipped":/, "suggested fixes ship once, not per finding");
  assert.match(page, /&lt;b&gt;/, "finding text is escaped");
  assert.ok(!page.includes("<b>\u201d"));
  if (HAS_PIL) assert.match(page, /src="\.\.\/\.\.\/\.\.\/assets\/[0-9a-f]{64}\.webp"/);
});

test("landing badge: new / total from lint/summary.json; none without one", () => {
  const r = py(`
from pathlib import Path
idx = load("build-archive-index")
d = Path(sys.argv[1]); (d / "lint").mkdir(parents=True)
m = {"_dir": "2026-12-19-abcdefabcd", "_path": d, "sha": "ab" * 20, "stats": {"pairs": 1}}
none = idx.history_item(dict(m, _path=Path(sys.argv[2])))
(d / "lint" / "summary.json").write_text(json.dumps({"new": 2, "total": 9, "by_severity": {"error": {"total": 4}}}))
item, hero = idx.history_item(m), idx.hero(m)
(d / "lint" / "summary.json").write_text(json.dumps({"new": None, "total": 0, "baseline": True}))
print(json.dumps({"none": none, "item": item, "hero": hero, "base": idx.history_item(m)}))
`, [tmp("lint-badge-"), tmp("lint-nobadge-")]);
  assert.ok(!r.none.includes("lint/"));
  assert.match(r.item, /class="lint bad" href="\.\/snapshots\/2026-12-19-abcdefabcd\/lint\/"[^>]*>2 new \/ 9 lint</);
  assert.match(r.hero, />UI lint: 2 new \/ 9 findings</);
  assert.match(r.base, /class="lint ok"[^>]*>0 lint</);
});

// ---- ui-lint.py (agent CLI) --------------------------------------------------------------------

function cli(args) {
  const r = spawnSync("python3", [path.join(SCRIPTS, "agent/ui-lint.py"), ...args], { encoding: "utf8" });
  return { code: r.status, out: r.stdout, err: r.stderr };
}

test("ui-lint.py: single mode fails on errors, resolves capture dirs / capture.json / snapshot dirs", () => {
  const d = tmp("lint-cli-");
  const doc = { sha: "a", cells: [cell("settings", [F("clipped", "#a"), F("truncated", "s", "info")])] };
  fs.writeFileSync(path.join(d, "lint.json"), JSON.stringify(doc));
  fs.writeFileSync(path.join(d, "capture.json"), "{}");
  for (const arg of [d, path.join(d, "capture.json"), path.join(d, "lint.json")]) {
    const r = cli([arg, "--json"]);
    assert.equal(r.code, 1, r.err);
    const rep = JSON.parse(r.out);
    assert.deepEqual([rep.mode, rep.pass, rep.failing, rep.counts.error, rep.counts.info], ["single", false, 1, 1, 1]);
  }
  const snap = tmp("lint-cli-snap-");
  fs.mkdirSync(path.join(snap, "lint"));
  fs.writeFileSync(path.join(snap, "lint", "lint.json"), JSON.stringify({ cells: [cell("t", [F("truncated", "s", "info")])] }));
  assert.equal(cli([snap]).code, 0);
  assert.match(cli([snap]).out, /PASS/);
  assert.equal(cli([path.join(d, "missing")]).code, 2);
  assert.equal(cli([d, "--fail-on", "none"]).code, 0);
});

test("ui-lint.py: baseline vs candidate passes on old problems, fails on a new one", () => {
  const b = tmp("lint-cli-b-"), c = tmp("lint-cli-c-");
  fs.writeFileSync(path.join(b, "lint.json"), JSON.stringify({ sha: "b", cells: [cell("settings", [F("clipped", "#a"), F("clipped", "#gone")])] }));
  const write = (fs_) => fs.writeFileSync(path.join(c, "lint.json"), JSON.stringify({ sha: "c", cells: [cell("settings", fs_)] }));
  write([F("clipped", "#a"), F("overlap", "#n", "warn")]);
  let r = cli(["--baseline", b, "--candidate", c, "--json"]);
  assert.equal(r.code, 0, "a new warn does not fail at the default --fail-on error");
  let rep = JSON.parse(r.out);
  assert.deepEqual([rep.new.map((x) => x.el), rep.fixed.map((x) => x.el), rep.unchanged.map((x) => x.el)], [["#n"], ["#gone"], ["#a"]]);
  assert.equal(cli(["--baseline", b, "--candidate", c, "--fail-on", "warn"]).code, 1);
  write([F("clipped", "#a"), F("offscreen", "#x")]);
  r = cli(["--baseline", b, "--candidate", c]);
  assert.equal(r.code, 1);
  assert.match(r.out, /NEW: 1 error[\s\S]*offscreen #x[\s\S]*FAIL: 1 new finding/);
  assert.equal(cli(["--baseline", b]).code, 2, "argparse error: needs both");
});

test("diff: a cell the previous snapshot did not lint is 'not compared', never new; the python key matches findingKey (#76)", () => {
  const prev = { cells: [cell("settings", [F("clipped", "#hud-gap-ahead", "error", "▲ STR 110.6s"), F("clipped", "span.v", "error", "12.3")])] };
  const cur = { sha: "s", cells: [
    cell("settings", [F("clipped", "#hud-gap-ahead", "error", "▲ PER 123.7s"), F("clipped", "span.v", "error", "45.6")]),
    cell("hudmock-shipped-chase", [F("contrast", "#btn-throttle", "warn", "GAS")]),
  ] };
  const r = py(`
m = load("build-lint-page")
cur, prev = json.loads(sys.argv[1]), json.loads(sys.argv[2])
doc, fixed = m.diff(cur, prev)
s = m.summarize(doc, fixed, False, "sid", "prev")
print(json.dumps({"status": [f["status"] for c in doc["cells"] for f in c["findings"]], "fixed": len(fixed), "new": s["new"], "unc": s["not_compared"],
  "keys": [m.finding_key(c, f) for c in cur["cells"] for f in c["findings"]]}))
`, [JSON.stringify(cur), JSON.stringify(prev)]);
  assert.deepEqual(r.status, ["still", "still", "unc"], "live values do not churn; the HUD cell was never linted before");
  assert.deepEqual([r.fixed, r.new, r.unc], [0, 0, 1]);
  const js = cur.cells.flatMap((c) => c.findings.map((f) => `${c.screen}|${c.profile}|${c.form}|${findingKey(f)}`));
  assert.deepEqual(r.keys, js, "build-lint-page.py finding_key == lint.mjs findingKey");
});

test("lint coverage across the pipeline: lintSidecar finds first-pass and retry facts; merge counts unlinted parts (#76)", async () => {
  const { lintSidecar } = await import("../scripts/capture/capture.mjs");
  const { mergeLint } = await import("../scripts/publish/merge.mjs");
  assert.equal(lintSidecar("/o/raw/shots/settings__ios.png"), "/o/raw/lint/settings__ios.json");
  assert.equal(lintSidecar("/o/raw-retry1-0/shots/customize__x.png"), "/o/raw-retry1-0/lint/customize__x.json", "a retried shot's lint sits in its own raw dir");
  const doc = (n, missing) => ({ version: 2, counts: { error: n, warn: 0, info: 0 }, shots: 3, cells_without_lint: missing, not_linted: [], below_house_floor: 4, cells: [{ screen: "s", findings: [] }] });
  const m = mergeLint([doc(1, 0), null, doc(2, 1)], [{ part: "desktop-b2", shots: 7, reason: "lint off: x" }, { part: "landscape-b9", shots: 0, reason: "no lint.json" }]);
  assert.deepEqual([m.shots, m.cells_without_lint, m.below_house_floor, m.counts.error], [13, 8, 8, 3]);
  assert.deepEqual(m.not_linted, [{ part: "desktop-b2", cells: 7, reason: "lint off: x" }]);
});

test("--pack-site's GC keeps assets any page of a kept snapshot references (lint thumbnails), collects the rest", () => {
  const site = tmp("lint-pack-");
  const thumb = "a".repeat(64) + ".webp", stray = "b".repeat(64) + ".webp";
  fs.mkdirSync(path.join(site, "assets"), { recursive: true });
  for (const n of [thumb, stray]) fs.writeFileSync(path.join(site, "assets", n), "x");
  const d = path.join(site, "snapshots", "2026-12-19-cccccccccc");
  fs.mkdirSync(path.join(d, "lint"), { recursive: true });
  fs.writeFileSync(path.join(d, "meta.json"), JSON.stringify({ snapshot_id: "2026-12-19-cccccccccc", captured_at_utc: "2026-12-19T12:00:00.000000Z" }));
  fs.writeFileSync(path.join(d, "lint", "index.html"), `<img src="../../../assets/${thumb}">`);
  const r = spawnSync("python3", [path.join(SCRIPTS, "site/build-compare-site.py"), "--pack-site", site, "--keep", "40"], { encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(fs.readdirSync(path.join(site, "assets")), [thumb]);
});

// ---- #76 rule tuning: intended layers are counted, real defects stay findings ----

// Overlap facts as archiveProbe (lint v3) records them, from the live cases in #76.
const OVERLAPS = [
  // racesettings portrait: the sticky .sheet-foot BACK over a summary in the scrolling .sheet.
  { el: "#rs-fold-assists-sum", text: "ASSISTS & WEAR", over: "#rs-cancel", overText: "BACK", pct: 79, box: [28, 754, 170, 36],
    underTab: 0, overTab: 0, cover: "sticky", scrollsOut: true },
  // select landscape: the tabindex=-1 map backdrop under its keyboard chip.
  { el: "#sel-map-btn", text: "Circuit layout", over: "#sel-detail-chip", overText: "CIRCUIT DETAIL", pct: 100, box: [670, 262, 104, 44],
    underTab: -1, overTab: 0, underPct: 3 },
  // photocontrols portrait: the tabindex=-1 D-pad ▲ half under EXIT. A touch control, still tappable: flagged.
  { el: "#pc-up", text: "▲", over: "#pc-exit", overText: "EXIT", pct: 53, box: [300, 60, 40, 30],
    underTab: -1, overTab: 0, underPct: 53, cover: "fixed", scrollsOut: false },
  // hud portrait: two fixed pedals on top of each other, nothing scrolls. A real overlap.
  { el: "#btn-brake", text: "BRAKE", over: "#btn-throttle", overText: "GAS", pct: 100, box: [16, 715, 87, 87],
    underTab: 0, overTab: 0, cover: "fixed", scrollsOut: false },
  // A tabindex=-1 element ON TOP of a real control still hides it: flagged.
  { el: "#real", text: "REAL", over: "#twin", overText: "TWIN", pct: 60, box: [0, 0, 40, 40], underTab: 0, overTab: -1 },
  // Cover inside an [aria-modal] the control is not in: not inert -> behindModal; inert -> counted.
  { el: "#menu-play", text: "PLAY", over: "#dlg-ok", overText: "OK", pct: 40, box: [0, 0, 40, 40], underTab: 0, overTab: 0,
    cover: "fixed", scrollsOut: false, modal: "aria", underInert: false },
  { el: "#menu-quit", text: "QUIT", over: "#dlg-ok", overText: "OK", pct: 40, box: [0, 0, 40, 40], underTab: 0, overTab: 0,
    cover: "fixed", scrollsOut: true, modal: "native", underInert: true },
];

test("overlap tuning (#76): sticky/fixed layer and tabindex=-1 twin are counted; pedals, -1 on top and behind-modal stay", () => {
  const { findings, suppressed } = lintCell({ archive: { coarse: true, overlaps: OVERLAPS } });
  const by = Object.fromEntries(findings.map((f) => [f.el, f]));
  assert.equal(by["#rs-fold-assists-sum"], undefined, "under a sticky footer it scrolls out of: intended layer");
  assert.equal(by["#sel-map-btn"], undefined, "tabindex=-1 backdrop under its focusable twin");
  assert.equal(by["#btn-brake"].rule, "overlap", "a fixed control over a control that cannot scroll away is still a defect");
  assert.equal(by["#real"].rule, "overlap", "a tabindex=-1 element covering a real control is still a defect");
  assert.equal(by["#pc-up"].rule, "overlap", "a tabindex=-1 touch control half covered is still a defect");
  assert.equal(by["#menu-play"].rule, "behindModal");
  assert.equal(by["#menu-play"].sev, "warn");
  assert.match(by["#menu-play"].detail, /not inert/);
  assert.equal(by["#menu-quit"], undefined, "inert behind a native modal: correct");
  assert.deepEqual(suppressed, { overlap_under_fixed_layer: 1, overlap_tabindex_twin: 1, overlap_inert_behind_modal: 1 });
  // Without the v3 facts (older raw lint) nothing is dropped.
  const old = OVERLAPS.map(({ el, text, over, overText, pct, box }) => ({ el, text, over, overText, pct, box }));
  assert.equal(lintCell({ archive: { overlaps: old } }).findings.filter((f) => f.rule === "overlap").length, OVERLAPS.length);
});

test("contrast is scale-aware (#76): WCAG large-text 3:1 at the RENDERED size and weight", () => {
  assert.equal(contrastNeed(17.1), 4.5);
  assert.equal(contrastNeed(24), 3);
  assert.equal(contrastNeed(18.7, 700), 3);
  assert.equal(contrastNeed(18.7, 600), 4.5);
  assert.equal(contrastNeed(18.6, 700), 4.5);
  const pedal = (el, text, ratio) => ({ el, text, ratio, need: 3, fontPx: 28, cssPx: 17.1, scale: 1.64, weight: 800, shadow: false, box: [0, 0, 87, 87] });
  const contrast = [
    pedal("#btn-throttle", "GAS", 2.5), pedal("#btn-brake", "BRAKE", 4.18), pedal("#btn-ot", "OT", 1.66),
    { el: "span.tag", text: "small", ratio: 4.18, need: 4.5, fontPx: 12, cssPx: 12, scale: 1, weight: 400, shadow: false, box: [0, 0, 9, 9] },
    // Older facts (no weight): their own need is kept.
    { el: "p.old", text: "old", ratio: 4.18, need: 4.5, fontPx: 17.1, shadow: false, box: [0, 0, 9, 9] },
  ];
  const { findings, suppressed } = lintCell({ archive: { contrast } });
  const by = Object.fromEntries(findings.map((f) => [f.el, f]));
  assert.equal(by["#btn-throttle"].rule, "contrast", "#76 defect: the GAS label at 2.5:1 fails even the large-text minimum");
  assert.match(by["#btn-throttle"].detail, /2\.5:1 \(needs 3:1, 28px rendered \(17\.1px x1\.64\)/);
  assert.ok(by["#btn-ot"]);
  assert.equal(by["#btn-brake"], undefined, "28 px bold at 4.18:1 passes 3:1");
  assert.equal(by["span.tag"].detail.startsWith("4.18:1 (needs 4.5:1, 12px"), true);
  assert.ok(by["p.old"]);
  assert.deepEqual(suppressed, { contrast_large_text: 1 });
});

test("#76 real defects stay findings after the tuning: Bryce desktop HUD sectors, iPhone safe-area pedals, GAS contrast", () => {
  const shots = [
    { screen: "hudtouch", profile: "bryce", form: "desktop", lint: "a" },
    { screen: "hud", profile: "bryce", form: "landscape", lint: "b" },
  ];
  const raws = {
    a: { probe: { clipped: [
      { el: "#hud-sectors", by: "body.desktop.in-race", past: { top: 0, bottom: 0, left: 0, right: 50 }, text: "S1--S2--S3--" },
      { el: "div.hud-gaps", by: "body.desktop.in-race", past: { top: 0, bottom: 0, left: 70, right: 0 }, text: "▲ STR 100.1s" } ] },
      archive: { vw: 1280, vh: 720, coarse: false, boxes: { "#hud-sectors": [{ box: [1293, 26, 38, 48], text: "S1", w: 38, h: 48 }] } } },
    b: { probe: { underHardware: [
      { el: "#btn-throttle", into: { top: 0, bottom: 15, left: 7, right: 0 }, kind: "control", text: "GAS" },
      { el: "#btn-boost", into: { top: 0, bottom: 0, left: 0, right: 23 }, kind: "control", text: "BOOST" } ] },
      archive: { vw: 852, vh: 393, coarse: true,
        contrast: [{ el: "#btn-throttle", text: "GAS", ratio: 2.5, need: 3, fontPx: 28, cssPx: 17.1, scale: 1.64, weight: 800, shadow: false, box: [16, 290, 87, 87] }],
        overlaps: [{ el: "#btn-brake", text: "BRAKE", over: "#btn-throttle", overText: "GAS", pct: 30, box: [16, 290, 40, 40], underTab: 0, overTab: 0, cover: "fixed", scrollsOut: false }] } },
  };
  const doc = buildLint({ shots, readRaw: (k) => raws[k] });
  const keys = doc.cells.flatMap((c) => c.findings.map((f) => `${c.screen}/${c.form}:${f.rule}:${f.el}:${f.sev}`));
  for (const k of ["hudtouch/desktop:clipped:#hud-sectors:error", "hudtouch/desktop:clipped:div.hud-gaps:error",
    "hud/landscape:underHardware:#btn-throttle:error", "hud/landscape:underHardware:#btn-boost:error",
    "hud/landscape:contrast:#btn-throttle:warn", "hud/landscape:overlap:#btn-brake:warn"]) assert.ok(keys.includes(k), k);
  assert.deepEqual(doc.suppressed, {});
});

let chromium = null;
try { ({ chromium } = createRequire(import.meta.url)("playwright")); } catch { /* not installed */ }

test("archiveProbe in Chromium records the v3 facts: sticky footer, tabindex twin, fixed pedals, aria-modal, rendered font size",
  { skip: !chromium && "needs playwright (preinstalled in Claude Code cloud sessions)", timeout: 120000 }, async () => {
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({ viewport: { width: 400, height: 600 } });
    await page.setContent(`<!doctype html><body style="margin:0;font:16px sans-serif;background:#000;color:#fff">
<main id="root">
  <div id="sheet" style="position:absolute;top:0;left:0;width:300px;height:300px;overflow:auto;background:#111">
    <div style="height:240px"></div>
    <button id="under-foot" style="display:block;width:280px;height:44px">ASSISTS</button>
    <div style="height:400px"></div>
    <div style="position:sticky;bottom:0;height:60px;background:#222"><button id="back" style="width:200px;height:44px">BACK</button></div>
  </div>
  <div style="position:absolute;top:320px;left:0;width:300px;height:100px">
    <button id="map" tabindex="-1" style="position:absolute;inset:0;width:300px;height:100px">map</button>
    <button id="chip" style="position:absolute;right:0;bottom:0;width:100px;height:44px">DETAIL</button>
  </div>
  <button id="brake" style="position:fixed;left:310px;top:10px;width:80px;height:80px;background:#d9534f;color:#fff;border:0;font-weight:800;font-size:17.1px;transform:scale(1.64);transform-origin:0 0">BRAKE</button>
  <button id="gas" style="position:fixed;left:310px;top:40px;width:80px;height:80px;background:#2e8b57;color:#999;border:0;font-weight:800;font-size:17.1px;transform:scale(1.64);transform-origin:0 0">GAS</button>
  <button id="play" style="position:absolute;left:310px;top:500px;width:80px;height:44px">PLAY</button>
  <div role="dialog" aria-modal="true" style="position:fixed;left:300px;top:480px;width:100px;height:100px">
    <button id="ok" style="width:100px;height:100px">OK</button>
  </div>
  <div id="energy" style="position:absolute;left:0;top:440px;width:120px;height:20px;overflow:hidden;white-space:nowrap">ERS <span id="energy-n" style="padding-right:80px">4.0 MJ</span></div>
  <div id="cut" style="position:absolute;left:0;top:470px;width:60px;height:20px;overflow:hidden;white-space:nowrap"><span id="cut-n">A VERY LONG LABEL</span></div>
  <button id="dis" disabled style="position:absolute;left:0;top:500px;width:90px;height:40px;background:#333;color:#555;border:0">OFF</button>
  <button id="grad" style="position:absolute;left:100px;top:500px;width:120px;height:40px;background:linear-gradient(#000,#fff);color:#fff;border:0">RESUME</button>
  <button id="primary" style="position:absolute;left:0;top:550px;width:120px;height:40px;background:linear-gradient(135deg in oklab, #f08070 0%, #8a1a12 100%);color:#fff;border:0;font-size:14px">RACE SETUP</button>
  <div style="position:absolute;left:130px;top:550px;width:280px;height:40px;background:linear-gradient(90deg, #f08070 0 3px, #161a22 3px)"><span id="striped" style="display:block;color:#fff;font-size:14px">DAILY TIME TRIAL</span></div>
  <div style="position:absolute;left:130px;top:440px;width:280px;height:40px;background:linear-gradient(90deg, #f08070 0 3px, #161a22 3px)"><span id="beside" style="margin-left:40px;color:#fff;font-size:14px">BESIDE</span></div>
</main></body>`);
    const out = await page.evaluate(archiveProbe, { root: "#root", descs: probeDescs({ clipped: [
      { el: "#energy-n", by: "#energy", text: "4.0 MJ" }, { el: "#cut-n", by: "#cut", text: "A VERY LONG LABEL" }] }) });
    const ov = Object.fromEntries(out.overlaps.map((o) => [o.el, o]));
    assert.equal(ov["#under-foot"].over, "#back");
    assert.equal(ov["#under-foot"].cover, "sticky");
    assert.equal(ov["#under-foot"].scrollsOut, true);
    assert.equal(ov["#map"].underTab, -1);
    assert.equal(ov["#map"].overTab, 0);
    assert.ok(ov["#map"].underPct < 20, `map ${ov["#map"].underPct}% covered`);
    // The scaled GAS pedal covers BRAKE; both fixed, nothing scrolls: a real overlap.
    assert.equal(ov["#brake"].over, "#gas");
    assert.equal(ov["#brake"].cover, "fixed");
    assert.equal(ov["#brake"].scrollsOut, false);
    assert.equal(ov["#play"].modal, "aria");
    assert.equal(ov["#play"].underInert, false);
    const findings = lintCell({ archive: out }).findings;
    const rules = Object.fromEntries(findings.filter((f) => f.rule !== "contrast").map((f) => [f.el, f.rule]));
    assert.deepEqual(rules, { "#brake": "overlap", "#play": "behindModal" });
    const gas = out.contrast.find((c) => c.el === "#gas");
    assert.ok(gas, "GAS is under 4.5:1");
    assert.ok(Math.abs(gas.scale - 1.64) < 0.02, `scale ${gas.scale}`);
    assert.ok(gas.fontPx >= 27 && gas.fontPx <= 29, `rendered ${gas.fontPx}px`);
    assert.equal(gas.cssPx, 17.1);
    const cf = Object.fromEntries(findings.filter((f) => f.rule === "contrast").map((f) => [f.el, f]));
    assert.ok(cf["#gas"], "GAS fails 3:1 even as large text");
    // #117: disabled text is exempt (counted); a gradient is judged by its worst stop.
    assert.equal(out.contrast.find((c) => c.el === "#dis")?.disabled, true);
    assert.equal(cf["#dis"], undefined);
    assert.ok(cf["#grad"], "white on the gradient's white stop");
    assert.match(cf["#grad"].detail, /worst gradient stop; median 1:1, best 21:1/);
    assert.equal(cf["#grad"].sev, "warn", "black-to-white: half the button fails");
    // #117 finding 9 shape: a smooth two-stop primary gradient, white text fails on the light half: WARN.
    assert.equal(cf["#primary"]?.sev, "warn");
    // A 3 px light accent stripe on a dark 280 px card, under the start of a full-width label: fails on ~1 % of
    // the stretch the text spans: info. Text that starts after the stripe is not judged by it at all.
    assert.equal(out.contrast.find((c) => c.el === "#beside"), undefined);
    assert.equal(cf["#striped"]?.sev, "info");
    assert.match(cf["#striped"].detail, /only at the worst gradient stop: [0-2]% of the background; median 17\.\d+:1/);
    // #117 #hud-energy-n: the box overflows (padding / a hidden pseudo-element) but every glyph is inside.
    assert.equal(out.boxes["#energy-n"][0].bare, true);
    assert.ok(out.boxes["#energy"][0].box, "the clipping container is measured too");
    const clip = lintCell({ archive: out, probe: { clipped: [
      { el: "#energy-n", by: "#energy", past: { right: 40 }, text: "4.0 MJ" },
      { el: "#cut-n", by: "#cut", past: { right: 60 }, text: "A VERY LONG LABEL" }] } });
    assert.deepEqual(clip.findings.filter((f) => f.rule === "clipped").map((f) => f.el), ["#cut-n"], "glyphs cut off: still clipped");
    assert.equal(clip.suppressed.clipped_text_fits, 1);
    assert.equal(cf["#brake"], undefined, "BRAKE ~3.96:1 at 17.1px x1.64 (28px bold) passes the 3:1 large-text minimum");
    assert.ok(out.contrast.find((c) => c.el === "#brake"), "the probe still reports it with its rendered size; lintCell decides");
  } finally { await browser.close(); }
});

test("build-lint-page.py: suppressed counts are stated in the About note, behindModal has a fix hint (#76)", () => {
  const code = `import importlib.util, json, sys
sp = importlib.util.spec_from_file_location("b", sys.argv[1]); m = importlib.util.module_from_spec(sp); sp.loader.exec_module(m)
doc = {"cells": [], "counts": {"error": 0, "warn": 0, "info": 0}, "rules": {}, "suppressed": {"overlap_under_fixed_layer": 3, "contrast_large_text": 0}}
print(json.dumps({"html": m.render(doc, m.summarize(doc, [], None, "x"), [], "x", "a/", None), "hint": "behindModal" in m.FIX}))`;
  const r = spawnSync("python3", ["-I", "-c", code, path.join(SCRIPTS, "site/build-lint-page.py")], { encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
  const { html, hint } = JSON.parse(r.stdout);
  assert.match(html, /Not listed by design \(counted in lint.json suppressed\): 3 overlaps under a fixed\/sticky layer/);
  assert.doesNotMatch(html, /0 contrast/);
  assert.ok(hint);
});

test("#117 lint rules: disabled text is exempt from contrast; clipped ink check keeps real clips", () => {
  const c = lintCell({ archive: { contrast: [
    { el: "#pm-skip", text: "SKIP", ratio: 3.08, need: 4.5, fontPx: 14, cssPx: 14, scale: 1, weight: 700, disabled: true, box: [0, 0, 9, 9] },
    { el: "#pm-resume", text: "RESUME", ratio: 2.56, best: 4.9, need: 4.5, fontPx: 14, cssPx: 14, scale: 1, weight: 700, gradient: true, box: [0, 0, 9, 9] },
  ] } });
  assert.deepEqual(c.findings.map((f) => f.el), ["#pm-resume"]);
  assert.match(c.findings[0].detail, /2\.56:1 .*worst gradient stop \(best 4\.9:1\)/);
  assert.deepEqual(c.suppressed, { contrast_disabled: 1 });
  const boxes = {
    "#hud-energy-n": [{ box: [60, 10, 75, 12], text: "4.0 MJ", bare: true, ink: [80, 10, 40, 12] }],
    "#hud-energy": [{ box: [0, 8, 130, 14] }],
    // Bryce desktop sectors (#76): not a bare leaf, and past the viewport: never demoted.
    "#hud-sectors": [{ box: [1293, 26, 38, 48], text: "S1--S2--S3--" }],
    "span.sec-val": [{ box: [1300, 30, 20, 12], text: "--", bare: true, ink: [1300, 30, 20, 12] }],
    "body.desktop.in-race": [{ box: [0, 0, 1280, 720] }],
  };
  assert.equal(inkFits(boxes, { el: "#hud-energy-n", by: "#hud-energy", text: "4.0 MJ" }), true);
  assert.equal(inkFits(boxes, { el: "#hud-sectors", by: "body.desktop.in-race", text: "S1--S2--S3--" }), false);
  assert.equal(inkFits(boxes, { el: "span.sec-val", by: "body.desktop.in-race", text: "--" }), false, "glyphs past the edge");
  assert.equal(inkFits(boxes, { el: "#hud-energy-n", by: "#unknown", text: "4.0 MJ" }), false, "container not measured: kept");
  const { findings, suppressed } = lintCell({ archive: { boxes }, probe: { clipped: [
    { el: "#hud-energy-n", by: "#hud-energy", past: {}, text: "4.0 MJ" },
    { el: "#hud-sectors", by: "body.desktop.in-race", past: { right: 50 }, text: "S1--S2--S3--" }] } });
  assert.deepEqual(findings.map((f) => `${f.rule}:${f.el}:${f.sev}`), ["clipped:#hud-sectors:error"]);
  assert.deepEqual(suppressed, { clipped_text_fits: 1 });
});

test("clipped by at most 1 px on every side is counted, not listed; 2 px or more stays (#117 #hud-energy-n)", () => {
  const { findings, suppressed } = lintCell({ probe: { clipped: [
    // Live raw facts (hud mock, Bryce 852x393): 1 px over top and bottom, inside left/right.
    { el: "#hud-energy-n", by: "#hud-energy", past: { top: 1, bottom: 1, left: -51, right: -11 }, text: "4.0 MJ" },
    { el: "#two", by: "#box", past: { top: 0, bottom: 2, left: 0, right: 0 }, text: "TWO" },
    { el: "#hud-sectors", by: "body.desktop.in-race", past: { top: 0, bottom: 0, left: 0, right: 50 }, text: "S1--S2--S3--" },
    { el: "#nopast", by: "#box", text: "NO PAST" },
  ] } });
  assert.deepEqual(findings.map((f) => f.el), ["#two", "#hud-sectors", "#nopast"], "unknown overflow is kept");
  assert.deepEqual(suppressed, { clipped_subpixel: 1 });
});

test("gradient contrast is area-weighted (#117 follow-up): finding 9's buttons and GAS stay warn; a minor stop alone is info", () => {
  assert.equal(typicalRatio([[2.5, 0.5], [7.03, 0.5]]), 2.5, "smooth two-stop: the light half is half the button");
  assert.equal(typicalRatio([[3.08, 0.01], [14.05, 0.99]]), 14.05);
  assert.equal(typicalRatio([[2, 0.3], [4, 0.3], [9, 0.4]]), 4);
  const btn = (el, text, ratio, best) => ({ el, text, ratio, best, need: 4.5, fontPx: 14, cssPx: 20, scale: 0.7, weight: 800, shadow: false,
    gradient: true, stops: [[ratio, 0.5], [best, 0.5]], box: [0, 0, 120, 44] });
  const contrast = [
    btn("#sel-go", "RACE SETUP", 2.5, 7.03), btn("#cs-done", "CLOSE GARAGE", 2.5, 7.03), btn("#pm-resume", "RESUME", 2.57, 7.23),
    btn("#rs-go", "START QUALIFYING", 2.5, 7.03), btn("#res-next", "RACE AGAIN", 2.5, 7.03),
    { el: "#btn-throttle", text: "GAS", ratio: 2.5, need: 3, fontPx: 28.8, cssPx: 17.1, scale: 1.68, weight: 800, shadow: false, box: [0, 0, 87, 87] },
    { el: "span", text: "DAILY TIME TRIAL SUZUKA", ratio: 3.08, best: 14.05, need: 4.5, fontPx: 16.6, cssPx: 16.6, scale: 1, weight: 700, shadow: false,
      gradient: true, stops: [[3.08, 0.012], [14.05, 0.988]], box: [0, 0, 200, 20] },
  ];
  const { findings } = lintCell({ archive: { contrast } });
  const sev = Object.fromEntries(findings.map((f) => [f.el, f.sev]));
  for (const el of ["#sel-go", "#cs-done", "#pm-resume", "#rs-go", "#res-next", "#btn-throttle"]) assert.equal(sev[el], "warn", el);
  assert.equal(sev.span, "info");
  assert.match(findings.find((f) => f.el === "span").detail, /only at the worst gradient stop: 1% of the background; median 14\.05:1/);
  // Older facts (no `stops`) are judged as before: worst stop, warn.
  const old = lintCell({ archive: { contrast: [{ ...contrast[6], stops: undefined }] } }).findings[0];
  assert.equal(old.sev, "warn");
});

test("build-lint-page.py: the same finding in several cells of a screen is one card with cell chips (#117 follow-up)", () => {
  const code = `import importlib.util, json, sys
sp = importlib.util.spec_from_file_location("b", sys.argv[1]); m = importlib.util.module_from_spec(sp); sp.loader.exec_module(m)
f = lambda ratio: {"rule": "contrast", "sev": "warn", "el": "#btn-throttle", "text": "GAS", "detail": ratio + " (needs 3:1, 28px)", "box": None}
cells = [{"screen": "hud", "profile": p, "form": fm, "vw": 852, "vh": 393, "findings": [f("2.5:1")]} for p in ("default", "bryce") for fm in ("landscape", "portrait")]
cells.append({"screen": "hud", "profile": "bryce", "form": "desktop", "vw": 1280, "vh": 800, "findings": [f("4.1:1")]})
doc = {"cells": cells, "counts": {"error": 0, "warn": 5, "info": 0}, "rules": {"contrast": {"label": "Low text contrast", "sev": "warn"}}}
print(m.render(doc, m.summarize(doc, [], None, "x"), [], "x", "a/", None))`;
  const r = spawnSync("python3", ["-I", "-c", code, path.join(SCRIPTS, "site/build-lint-page.py")], { encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
  const cards = r.stdout.match(/<article class="f /g) || [];
  assert.equal(cards.length, 2, "2.5:1 in four cells -> one card; a different ratio stays its own card");
  assert.match(r.stdout, /data-cells=4/);
  assert.match(r.stdout, /\+3 more cells, same finding:/);
  assert.equal((r.stdout.match(/class="cchip"/g) || []).length, 3);
});
