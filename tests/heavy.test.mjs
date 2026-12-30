// The heavy lane (scripts/capture/heavy.mjs; planner batches.mjs; shot-times.mjs; merge.mjs), #77:
// heavy cells (3D reveal / freeze / garage / studio screens) never share the runner with another page.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { isHeavy, heavyRule, parseHeavy, splitLane } from "../scripts/capture/heavy.mjs";
import { lpt, formItems, buildMatrix, formProfiles, allocate } from "../scripts/capture/batches.mjs";
import { shotClock, formParts, updateState, isoFormSecondsOf, formSecondsOf } from "../scripts/capture/shot-times.mjs";
import { unshot } from "../scripts/publish/merge.mjs";
import { parseArgs } from "../scripts/capture/capture.mjs";
import { readinessFor } from "../scripts/capture/readiness.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const CFG = JSON.parse(fs.readFileSync(path.join(ROOT, "config/capture.json"), "utf8"));

test("isHeavy: config screens (exact / prefix*) or a readiness flag; off when disabled", () => {
  const heavy = { screens: ["garage*", "pauseinputs"], readiness_flags: ["reveal_scene", "freeze_scene"] };
  const readiness = { screens: { cameratuner: { freeze_scene: true }, photocontrols: { reveal_scene: true }, datalive: { max_ms: 1 } } };
  assert.equal(isHeavy("garagewheels", heavy, readiness), true);
  assert.equal(isHeavy("pauseinputs", heavy, readiness), true);
  assert.equal(isHeavy("pausequit", heavy, readiness), false);
  assert.equal(isHeavy("cameratuner", heavy, readiness), true);
  assert.equal(isHeavy("photocontrols", heavy, readiness), true);
  assert.equal(isHeavy("datalive", heavy, readiness), false);
  assert.equal(isHeavy("cameratuner", { ...heavy, readiness_flags: [] }, readiness), false);
  assert.equal(isHeavy("garage", { ...heavy, enabled: false }, readiness), false);
  assert.equal(isHeavy("garage", undefined, readiness), false);
});

test("the shipped config: the screens that failed together on run 50518424193 are heavy, menus are not", () => {
  const h = heavyRule(CFG);
  for (const id of ["garage", "cameratuner", "pauseinputs", "photostudiocircuit", "photostudio", "lightingtunerfly", "flybyeditor", "photocontrols", "selectcar", "careergarage", "pausephoto"]) {
    assert.equal(h(id), true, id);
  }
  for (const id of ["title", "settings", "datalive", "teampicker", "hudlive", "pause"]) assert.equal(h(id), false, id);
});

test("parseHeavy: screen@profile tokens; a bare screen is every cell", () => {
  const m = parseHeavy("garage@bryce, garage@default,cameratuner,photostudio@bryce");
  assert.deepEqual([...m.get("garage")].sort(), ["bryce", "default"]);
  assert.equal(m.get("cameratuner"), null);
  assert.deepEqual([...m.get("photostudio")], ["bryce"]);
  assert.equal(parseHeavy("").size, 0);
  assert.equal(parseHeavy(undefined).size, 0);
  assert.equal(parseHeavy("x,x@bryce").get("x"), null, "a bare token wins");
});

const CELLS = [{ profile: "default", form: "desktop", viewport: "vp-d" }, { profile: "bryce", form: "desktop", viewport: "vp-b" }];

test("splitLane: light screens in parallel; heavy cells per viewport (cells order); tokens restrict the cells", () => {
  const rule = (id) => id === "garage" || id === "cameratuner";
  const r = splitLane(["title", "garage", "cameratuner", "settings"], CELLS, parseHeavy("cameratuner@bryce"), rule);
  assert.deepEqual(r.light, ["title", "settings"]);
  // garage: not named by the planner, heavy by config -> both cells; cameratuner: only bryce here
  assert.deepEqual(r.lane, [{ viewport: "vp-d", screens: ["garage"] }, { viewport: "vp-b", screens: ["garage", "cameratuner"] }]);
  assert.deepEqual(r.covered, { title: ["default", "bryce"], garage: ["default", "bryce"], cameratuner: ["bryce"], settings: ["default", "bryce"] });
  const none = splitLane(["title"], CELLS, new Map(), rule);
  assert.deepEqual(none.lane, []);
  // a named screen shot nowhere in this job's cells (another form's profile) leaves no lane entry
  assert.deepEqual(splitLane(["garage"], CELLS, parseHeavy("garage@nobody"), rule).lane, []);
});

test("lpt: a group's first item in a bin costs the setup once; ties go to the lower bin", () => {
  const items = [{ id: "a", i: 0, c: 10, g: "bryce" }, { id: "b", i: 1, c: 10, g: "bryce" }, { id: "c", i: 2, c: 10 }];
  const r = lpt(items, 2, 5);
  // a -> bin0 (15); b -> bin1 (15) [bin0 would be 25]; c -> bin0 (25) (tie with bin1 25: lower bin)
  assert.deepEqual(r.bins.map((b) => b.map((x) => x.id)), [["a", "c"], ["b"]]);
  assert.deepEqual(r.est, [25, 15]);
  assert.deepEqual(lpt(items, 1, 5).est, [35], "one setup for both bryce cells in one bin");
});

test("formItems: a heavy screen is one item per profile at its isolated seconds, else concurrent x isoScale", () => {
  const cost = { title: 3, garage: 80, cameratuner: 100 };
  const items = formItems(["title", "garage", "cameratuner"], cost, { heavy: (id) => id !== "title", profiles: ["default", "bryce"], iso: { garage: 40 }, isoScale: 0.6 });
  assert.deepEqual(items.map((x) => [x.id, x.p ?? null, x.c]), [["title", null, 3], ["garage", "default", 40], ["garage", "bryce", 40], ["cameratuner", "default", 60], ["cameratuner", "bryce", 60]]);
  assert.ok(items.filter((x) => x.p).every((x) => x.g === x.p));
});

test("buildMatrix with the heavy lane: every light screen once and every heavy cell once per form; the heavy screen's cells may split", () => {
  const shoot = ["title", "settings", "garage", "cameratuner", "photostudio", "careerhub"];
  const heavy = (id) => ["garage", "cameratuner", "photostudio"].includes(id);
  const sec = { title: 5, settings: 5, careerhub: 5, garage: 80, cameratuner: 120, photostudio: 60 };
  const m = buildMatrix({ shoot, hud: false, forms: ["desktop"], formSeconds: { desktop: sec }, budget: 4, target: 0, overhead: 40,
    heavy, profiles: { desktop: ["default", "bryce"] }, isoSeconds: { desktop: { cameratuner: 100 } }, isoScale: 0.5, setup: 15 });
  const jobs = m.matrix.include;
  assert.equal(jobs.length, 4);
  const cells = jobs.flatMap((j) => (j.heavy ? j.heavy.split(",") : []));
  assert.deepEqual(cells.sort(), ["cameratuner@bryce", "cameratuner@default", "garage@bryce", "garage@default", "photostudio@bryce", "photostudio@default"]);
  for (const j of jobs) for (const c of (j.heavy || "").split(",").filter(Boolean)) assert.ok(j.screens.split(",").includes(c.split("@")[0]), `${c} listed in ${j.batch}'s screens`);
  const light = jobs.flatMap((j) => j.screens.split(",")).filter((s) => !heavy(s));
  assert.deepEqual(light.sort(), ["careerhub", "settings", "title"]);
  // cameratuner's two cells (100 s isolated each) do not share a job: each alone beats them back to back
  const ct = jobs.filter((j) => (j.heavy || "").includes("cameratuner"));
  assert.equal(ct.length, 2);
  assert.deepEqual(m.heavy_cells, { desktop: 6 });
  // est: the slowest job is one cameratuner cell + one boot setup, not the pair
  assert.ok(m.est_makespan <= 40 + 100 + 15 + 15, `makespan ${m.est_makespan}`);
});

test("buildMatrix: heavy lane off or no recorded times -> no heavy tokens (capture.mjs falls back to the config rule)", () => {
  const shoot = ["title", "garage"];
  const off = buildMatrix({ shoot, hud: false, forms: ["desktop"], formSeconds: { desktop: { title: 2, garage: 50 } }, budget: 2, overhead: 40 });
  assert.ok(off.matrix.include.every((j) => !j.heavy));
  const count = buildMatrix({ shoot, hud: false, forms: ["desktop"], heavy: () => true, profiles: { desktop: ["default", "bryce"] }, budget: 2 });
  assert.equal(count.balance, "count");
  assert.ok(count.matrix.include.every((j) => !j.heavy));
});

test("allocate with items: the floor is the slowest single item (+ its setup), so a heavy cell alone fills a job", () => {
  const items = { desktop: [{ id: "x", i: 0, p: "default", g: "default", c: 100 }, { id: "x", i: 0, p: "bryce", g: "bryce", c: 100 }, { id: "t", i: 1, c: 5 }] };
  // floor 40 + 100 + 15 = 155: two jobs leave t riding on a cell (160 s), a third gets there; never more
  assert.deepEqual(allocate({ forms: ["desktop"], items, budget: 10, target: 0, overhead: 40, setup: 15 }), { desktop: 3 });
  assert.deepEqual(allocate({ forms: ["desktop"], items, budget: 2, target: 0, overhead: 40, setup: 15 }), { desktop: 2 }, "budget");
});

test("formProfiles: each form's profiles in cell order", () => {
  assert.deepEqual(formProfiles(CFG).desktop, ["default", "bryce"]);
});

test("shotClock: isolated runs are flagged; a retry keeps the cell's first kind", () => {
  const clock = shotClock();
  const par = clock.run(0);
  par("title  vp-a  shot x", 4000);
  par("title  vp-b  shot x", 5000);
  const iso = clock.run(10_000, { iso: true });
  iso("garage vp-a  shot x", 40_000);
  const retry = clock.run(50_000);
  retry("garage vp-a  shot x", 60_000);
  const s = clock.screens();
  assert.deepEqual(s.title, { s: 5, boot: true });
  assert.deepEqual(s.garage, { s: 40, boot: true, iso: true });
});

test("formParts + updateState: isolated seconds go to forms.<form>.iso, never into the concurrent history", () => {
  const parts = [
    { _form: "desktop", screen_seconds: { garage: { s: 30, boot: false, iso: true }, title: { s: 3, boot: false } } },
    { _form: "desktop", screen_seconds: { garage: { s: 34, boot: false, iso: true } } },   // the other profile, other job
  ];
  const fp = formParts(parts);
  assert.deepEqual(fp.desktop.garage, { s: 34, boot: false, iso: true }, "the slowest cell");
  const prev = { garage: { s: 80, forms: { desktop: { s: 80, h: [80, 80] } } } };
  const st = updateState(prev, fp);
  assert.deepEqual(st.garage.forms.desktop, { h: [80, 80], iso: { h: [34], s: 34 }, s: 80 });
  const doc = { screens: st };
  assert.deepEqual(isoFormSecondsOf(doc), { desktop: { garage: 34 } });
  assert.equal(formSecondsOf(doc).desktop.garage, 80, "concurrent estimate unchanged");
  const again = updateState(st, { desktop: { garage: { s: 20, boot: false, iso: true } } });
  assert.deepEqual(again.garage.forms.desktop.iso, { h: [34, 20], s: 27 });
  const fresh = updateState({}, { desktop: { cameratuner: { s: 50, boot: false, iso: true } } });
  assert.deepEqual(fresh.cameratuner.forms.desktop, { h: [], iso: { h: [50], s: 50 }, s: 50 });
});

test("unshot: with `covered`, every profile of a heavy screen must be shot by some part of the form", () => {
  const sel = { mode: "full", shot: ["title", "garage"], reused: [], fallback: {}, pt_day: "2026-12-19", plan_mode: "all", reuse_from: null };
  const cells = [{ profile: "default", form: "desktop" }, { profile: "bryce", form: "desktop" }];
  const p = (part, screens, covered) => ({ _form: "desktop", _part: part, screens, cells, selection: sel, covered });
  const both = [p("desktop-b1", ["title", "garage"], { title: ["default", "bryce"], garage: ["default"] }), p("desktop-b2", ["garage"], { garage: ["bryce"] })];
  assert.deepEqual(unshot(both), []);
  assert.deepEqual(unshot(both.slice(0, 1)), ["desktop/garage(bryce)"]);
  // a part from before the heavy lane (no covered) keeps the per-screen check
  const old = [{ ...both[0], covered: undefined }];
  assert.deepEqual(unshot(old), []);
});

test("capture.mjs flags: --heavy and --no-heavy-lane", () => {
  assert.equal(parseArgs(["--heavy", "garage@bryce"]).heavy, "garage@bryce");
  assert.equal(parseArgs(["--no-heavy-lane"]).heavyLane, false);
});

// Deploy run 50961051229 (f1-game fe6365296b, #14310's race-HUD moments): racehud-wet timed out in every form
// ("page.waitForFunction: Timeout 120000ms exceeded.": the recipe waits for 60 live SwiftShader race ticks), and
// racehud-yellow / racehud-night bryce/desktop hit the recipe's 30 s waits next to the runner's other rendering page.
test("run 50961051229: the race-HUD moments are heavy (shot alone) and their recipe waits get a floor", async () => {
  const { readinessFor } = await import("../scripts/capture/readiness.mjs");
  const { withTimeoutFloor } = await import("../scripts/capture/hook.mjs");
  const heavy = heavyRule(CFG);
  for (const id of ["racehud-wet", "racehud-night", "racehud-yellow", "racehud-redflag", "racehud-pit-near"]) assert.ok(heavy(id), id);
  for (const id of ["hudmanual", "hudpause", "title", "results"]) assert.ok(!heavy(id), id);
  const wet = readinessFor(CFG.readiness, "racehud-wet");
  // the recipe's own 120 s wait for 60 ticks, measured ~75 s alone on 4 cores: well under the floor
  assert.deepEqual(withTimeoutFloor("waitForFunction", ["fn", null, { polling: 100, timeout: 120000 }], wet.open_timeout_ms)[2].timeout, 240000);
  const flag = readinessFor(CFG.readiness, "racehud-yellow");
  assert.equal(flag.pattern, "racehud*");
  assert.deepEqual(withTimeoutFloor("waitForFunction", ["fn", null, { polling: 50, timeout: 30000 }], flag.open_timeout_ms)[2].timeout, 90000);
  // the retry pass doubles it (retry_scale), and the cell watchdog's budget covers it
  assert.equal(readinessFor(CFG.readiness, "racehud-wet", CFG.readiness.retry_scale).open_timeout_ms, 480000);
});

// #198: racehud-night and the photo screens ran out of time on frames no shot shows.
test("#198: the night race HUD opens headless, the photo recipes skip their first present, nothing else does", () => {
  const spec = (id) => readinessFor(CFG.readiness, id);
  assert.equal(spec("racehud-night").open_headless, true);
  assert.equal(spec("racehud-night").open_timeout_ms, spec("racehud-yellow").open_timeout_ms, "no longer wait than the other moments");
  for (const id of ["photostudio-review", "photostudio-frame"]) {
    const { open_skip_presents, pattern, ...own } = spec(id), { pattern: _, ...base } = spec("photostudio");
    assert.equal(open_skip_presents, 1, id);
    assert.deepEqual(own, base, `${id}: every budget and check is photostudio*'s`);
  }
  for (const id of ["racehud-wet", "racehud-sc", "photostudio", "photostudiocircuit", "lightingtuner"]) {
    assert.equal(spec(id).open_headless, undefined, id);
    assert.equal(spec(id).open_skip_presents, undefined, id);
  }
});
