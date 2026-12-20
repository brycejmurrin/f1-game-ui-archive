// minimapBlank (#76 row 7) and n/a for the intended HUD layout. No browser.
// Fixtures: tests/fixtures/minimap/{blank,drawn}.png are 1x crops of the 2026-12-19 shots: `hud` bryce/landscape
// (the never-drawn black #minimap of #74) and `hudbuttons` bryce/landscape (a drawn track). The box is the
// minimap's CSS box in the crop, as archiveProbe would record it.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { buildLint, RULES } from "../scripts/capture/lint.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SCRIPTS = path.join(HERE, "..", "scripts");
const FIX = path.join(HERE, "fixtures", "minimap");
const HAS_PIL = spawnSync("python3", ["-c", "import PIL"]).status === 0;
const BOX = [30, 6, 174, 174];
const tmp = (p) => fs.mkdtempSync(path.join(os.tmpdir(), p));

function py(code, args = []) {
  const prelude = `
import importlib.util, json, sys
sys.path.insert(0, ${JSON.stringify(path.join(SCRIPTS, "site"))})
def load(name):
    spec = importlib.util.spec_from_file_location(name.replace("-", "_"), __import__("glob").glob(${JSON.stringify(SCRIPTS)} + "/*/" + name + ".py")[0])
    m = importlib.util.module_from_spec(spec); spec.loader.exec_module(m); return m
m = load("build-lint-page")
`;
  const r = spawnSync("python3", ["-c", prelude + code, ...args], { encoding: "utf8", env: { ...process.env, PYTHONDONTWRITEBYTECODE: "1" } });
  assert.equal(r.status, 0, r.stderr);
  return JSON.parse(r.stdout);
}

/** A capture dir: one image per cell (copied fixture) + lint.json cells with the minimap's canvases entry. */
function capture(cells) {
  const cap = tmp("mm-cap-");
  const out = [];
  for (const c of cells) {
    const dir = path.join(cap, "images", c.profile || "bryce", c.form || "landscape");
    fs.mkdirSync(dir, { recursive: true });
    fs.copyFileSync(path.join(FIX, c.fixture + ".png"), path.join(dir, c.screen + ".png"));
    out.push({ screen: c.screen, profile: c.profile || "bryce", form: c.form || "landscape", vw: 234, vh: 210, coarse: true,
      findings: c.findings || [], canvases: { "#minimap": { box: c.box || BOX, vis: c.box || BOX, top: c.top ?? true, buf: [280, 280] } } });
  }
  fs.writeFileSync(path.join(cap, "lint.json"), JSON.stringify({ version: 2, sha: "d".repeat(40), rules: RULES, cells: out }));
  return cap;
}

test("buildLint keeps archiveProbe's canvas boxes on the cell; the rules table has minimapBlank and hudOverlap n/a", () => {
  const doc = buildLint({ shots: [{ screen: "hud", profile: "bryce", form: "landscape", lint: "x" }],
    readRaw: () => ({ probe: {}, archive: { vw: 852, vh: 393, canvases: { "#minimap": { box: [90, 6, 174, 174], vis: [90, 6, 174, 174], top: true } } } }) });
  assert.deepEqual(doc.cells[0].canvases["#minimap"].vis, [90, 6, 174, 174]);
  assert.equal(doc.rules.minimapBlank.sev, "warn");
  assert.match(doc.rules.hudOverlap.na, /not measured in gallery/);
});

test("canvas_pixels: the never-drawn minimap is blank at 1x and 3x; a drawn track is not", { skip: !HAS_PIL }, () => {
  const r = py(`
from PIL import Image
out = {}
for n in ("blank", "drawn"):
    im = Image.open(sys.argv[1] + "/" + n + ".png")
    big = im.resize((im.size[0] * 3, im.size[1] * 3))
    out[n] = [m.is_blank(m.canvas_pixels(x, ${JSON.stringify(BOX)}, im.size[0], im.size[1])) for x in (im, big)]
    out[n + "_px"] = m.canvas_pixels(im, ${JSON.stringify(BOX)}, im.size[0], im.size[1])
out["tiny"] = m.canvas_pixels(im, [30, 6, 20, 20], im.size[0], im.size[1])
print(json.dumps(out))
`, [FIX]);
  assert.deepEqual(r.blank, [true, true]);
  assert.deepEqual(r.drawn, [false, false]);
  assert.ok(r.drawn_px.edges > 0.01, `a drawn track has edges (${r.drawn_px.edges})`);
  assert.equal(r.blank_px.edges, 0);
  assert.equal(r.tiny, null, "under 24 px each way is never checked");
});

test("add_canvas_findings: only the blank, visible minimap is a finding (covered, rotate gate, drawn are not)", { skip: !HAS_PIL }, () => {
  const cap = capture([
    { screen: "hud", fixture: "blank" },
    { screen: "hudbuttons", fixture: "drawn" },
    { screen: "hudtouch", fixture: "blank", top: false },
    { screen: "hudmanual", fixture: "blank", form: "portrait", findings: [{ rule: "rotateGate", sev: "warn", el: "#rotate-device", text: "", box: null, detail: "" }] },
  ]);
  const r = py(`
doc = json.load(open(sys.argv[1] + "/lint.json"))
n1 = m.add_canvas_findings(doc, sys.argv[1])
n2 = m.add_canvas_findings(doc, sys.argv[1])
print(json.dumps({"n": [n1, n2], "cells": {c["screen"]: [f for f in c["findings"] if f["rule"] == "minimapBlank"] for c in doc["cells"]}, "counts": doc.get("counts")}))
`, [cap]);
  assert.deepEqual(r.n, [1, 1], "idempotent: a second pass replaces, never duplicates");
  assert.equal(r.cells.hud.length, 1);
  assert.deepEqual(r.cells.hud[0].box, BOX);
  assert.match(r.cells.hud[0].detail, /100(\.0)?% one colour .*drew nothing/);
  assert.deepEqual([r.cells.hudbuttons, r.cells.hudtouch, r.cells.hudmanual], [[], [], []]);
});

test("ui-lint.py on a capture dir: the blank minimap fails --fail-on warn, an n/a hudOverlap never does", { skip: !HAS_PIL }, () => {
  const cap = capture([{ screen: "hud", fixture: "blank", findings: [
    { rule: "hudOverlap", sev: "error", el: "ot+btn-ot", text: "", box: null, detail: "ot+btn-ot" }] }]);
  const run = (...a) => spawnSync("python3", [path.join(SCRIPTS, "agent/ui-lint.py"), cap, ...a], { encoding: "utf8" });
  const err = run("--json");
  assert.equal(err.status, 0, "only an n/a error: passes --fail-on error");
  const rep = JSON.parse(err.stdout);
  const byRule = Object.fromEntries(rep.findings.map((f) => [f.rule, f]));
  assert.match(byRule.hudOverlap.na, /OT button/);
  assert.equal(byRule.minimapBlank.sev, "warn");
  assert.deepEqual(rep.counts, { error: 0, warn: 1, info: 0 }, "n/a is not counted");
  assert.equal(run("--fail-on", "warn").status, 1, "the blank minimap is a warn finding");
});

test("mark_na: only the readout that is its control's own state is n/a; the #74 map over BRAKE stays a finding", () => {
  const r = py(`
doc = {"cells": [{"screen": "hudmock-a", "profile": "bryce", "form": "landscape", "findings": [
  {"rule": "hudOverlap", "sev": "error", "el": "ot+btn-ot"}, {"rule": "hudOverlap", "sev": "error", "el": "map+btn-brake"},
  {"rule": "overlap", "sev": "warn", "el": "#btn-ot"}]}]}
n = m.mark_na(doc)
doc2, fixed = m.diff(doc, None)
print(json.dumps({"n": n, "na": [bool(f.get("na")) for f in doc["cells"][0]["findings"]], "summary": m.summarize(doc2, fixed, True)}))
`);
  assert.equal(r.n, 1);
  assert.deepEqual(r.na, [true, false, false]);
  assert.equal(r.summary.by_severity.error.total, 1, "n/a is not counted");
  assert.equal(r.summary.na, 1);
});

test("lint page: n/a badge, the not-measured rule table, an off-screen box says where instead of a black crop", () => {
  const site = tmp("mm-site-"), cap = tmp("mm-cap2-");
  const snap = path.join(site, "snapshots", "2026-12-19-eeeeeeeeee");
  fs.mkdirSync(snap, { recursive: true });
  const rules = { ...RULES };
  fs.writeFileSync(path.join(cap, "lint.json"), JSON.stringify({ sha: "e".repeat(40), rules, cells: [
    { screen: "hudtouch", profile: "bryce", form: "desktop", vw: 1280, vh: 800, findings: [
      { rule: "offscreen", sev: "error", el: "#hud-gap-ahead", text: "", box: [-64, 471, 52, 13], detail: "box -64,471" },
      { rule: "hudOverlap", sev: "error", el: "aero+btn-aero", text: "", box: null, detail: "aero+btn-aero" }] }] }));
  const r = spawnSync("python3", [path.join(SCRIPTS, "site/build-lint-page.py"), "--lint", path.join(cap, "lint.json"), "--images", cap, "--snapshot", snap, "--site", site], { encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
  const summ = JSON.parse(r.stdout);
  assert.equal(summ.na, 1);
  assert.equal(summ.by_severity.error.total, 1);
  const page = fs.readFileSync(path.join(snap, "lint", "index.html"), "utf8");
  assert.match(page, /<span class="tag na"[^>]*>n\/a<\/span>/);
  assert.match(page, /12 px off the left/, "x -64 + w 52 = 12 px past the left edge");
  assert.ok(!/Rules not measured here/.test(page), "hudOverlap has a finding here, so it is not listed as unmeasured");
  fs.writeFileSync(path.join(cap, "lint.json"), JSON.stringify({ sha: "e".repeat(40), rules, cells: [] }));
  spawnSync("python3", [path.join(SCRIPTS, "site/build-lint-page.py"), "--lint", path.join(cap, "lint.json"), "--images", cap, "--snapshot", snap, "--site", site], { encoding: "utf8" });
  assert.match(fs.readFileSync(path.join(snap, "lint", "index.html"), "utf8"), /Rules not measured here \(1\)[\s\S]*not measured in gallery mode/);
});
