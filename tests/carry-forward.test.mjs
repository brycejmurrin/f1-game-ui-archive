// node --test tests/*.test.mjs — carry-forward of watchdog-cut cells (scripts/capture/carry.mjs; runs 50668321028,
// 50670157983: 46/47 shoot jobs green, one desktop 3D cell or two stuck in SwiftShader, no snapshot published).
// Unit: carryConfig/splitCarry, capture.mjs --carry-forward and selectScreens, merge.mjs, the closing comment.
// End to end: publish.py carries the cell's compare entry from the previous snapshot, marked stale in compare,
// meta.json and latest/index.json + screens/<id>.json, and refuses over the cap. No browser.
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { KILLED_REASON, bootSkipReason, bootWatch, carryConfig, carryable, splitCarry, splitCarryAll, timedOut, unaccountedCells } from "../scripts/capture/carry.mjs";
import { mergeRetry, normalise, runNode } from "../scripts/capture/capture.mjs";
import { parseArgs, selectScreens } from "../scripts/capture/capture.mjs";
import { mergeSummaries, unaccounted } from "../scripts/publish/merge.mjs";
import { captureDoneComment, captureFailureComment } from "../scripts/capture/detect-ui-changes.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const CFG = JSON.parse(fs.readFileSync(path.join(ROOT, "config/capture.json"), "utf8"));
const CELLS = CFG.cells;
const CC = carryConfig(CFG);
const FORMS = [...new Set(CELLS.map((c) => c.form))];

// The skip reasons the two failed runs left (job logs of 156346784184 and 156352455151).
const RUN_SKIPS = [
  { screen: "garageteam", profile: "bryce", form: "desktop", reason: "watchdog: readiness reveal + present_scene (awaitPresent) (job deadline)" },
  { screen: "photocontrols", profile: "bryce", form: "desktop", reason: "watchdog: page closed (page did not answer in 10s after a watchdog expiry)" },
  // run 50671480179, job 156356785430 (desktop b7): first pass, then the retry cut by the job deadline
  { screen: "cameratuner", profile: "bryce", form: "desktop", reason: "watchdog: readiness reveal + freeze_scene (awaitPresent) (no answer in 96s)" },
  { screen: "cameratuner", profile: "bryce", form: "desktop", reason: "watchdog: readiness reveal + freeze_scene (awaitPresent) (job deadline)" },
];

test("config: carry_forward is on, capped, and its reasons match the watchdog cuts the failed runs left", () => {
  assert.equal(CC.enabled, true);
  assert.ok(CC.max_cells > 0 && CC.max_cells <= 50, "a small absolute cap");
  assert.ok(CC.max_pct > 0 && CC.max_pct <= 5, "a small relative cap");
  for (const s of RUN_SKIPS) assert.ok(carryable(s, CC), s.reason);
  for (const reason of ["recipe broken: hudlive ready: page.waitForFunction: Timeout 90000ms exceeded.", "not in manifest",
    "not ready after 60s (scene)", "no shot"]) assert.ok(!carryable({ reason }, CC), reason);
});

test("splitCarry: all or nothing; watchdog cuts only, a failed HUD run or too many cells keep the capture partial", () => {
  const r = splitCarry(RUN_SKIPS, CC);
  assert.deepEqual(r.skipped, []);
  assert.deepEqual(r.stale.map((s) => s.screen), RUN_SKIPS.map((s) => s.screen));
  assert.deepEqual(Object.keys(r.stale[0]).sort(), ["form", "profile", "reason", "screen"]);
  const hard = [...RUN_SKIPS, { screen: "hudlive", profile: "bryce", form: "desktop", reason: "recipe broken: hudlive ready" }];
  assert.deepEqual(splitCarry(hard, CC).stale, [], "one non-watchdog skip: nothing is carried");
  assert.equal(splitCarry(hard, CC).skipped, hard);
  assert.match(splitCarry(RUN_SKIPS, CC, { hudExit: 1 }).why, /hud-mock exit 1/);
  const many = Array.from({ length: CC.max_cells + 1 }, (_, i) => ({ ...RUN_SKIPS[0], screen: `s${i}` }));
  assert.deepEqual(splitCarry(many, CC).stale, []);
  assert.deepEqual(splitCarry(RUN_SKIPS, { ...CC, enabled: false }).stale, [], "off: as before");
  assert.deepEqual(splitCarry([], CC), { stale: [], skipped: [], why: null });
  assert.equal(carryConfig({}).enabled, false, "no config block: off");
});

// Timeouts left after the retry pass, as the failed runs of 29-30 Dec logged them (run 52734607011 and others).
const TIMEOUTS = [
  { screen: "pause-replay", profile: "bryce", form: "portrait", reason: "page.waitForFunction: Timeout 90000ms exceeded." },
  { screen: "photostudiocircuit", profile: "default", form: "desktop", reason: "page.click: Timeout 30000ms exceeded." },
  { screen: "garage", profile: "bryce", form: "desktop", reason: "not ready after 87s (3D scene not drawn (100.0% of 40 scene points black, luma 0.0))" },
  { screen: "hudtouch", profile: "bryce", form: "landscape", reason: "page.evaluate: Error: awaitSoftPresent timeout after 20000 ms" },
];

test("splitCarry: a timeout that failed its retry too is carried with the watchdog cuts, under the same per-part limit", () => {
  for (const s of TIMEOUTS) { assert.ok(timedOut(s, CC), s.reason); assert.ok(!carryable(s, CC), "not a watchdog cut"); }
  const r = splitCarry([...RUN_SKIPS, ...TIMEOUTS], CC);
  assert.deepEqual(r.skipped, []);
  assert.deepEqual(r.stale.map((s) => s.reason), [...RUN_SKIPS, ...TIMEOUTS].map((s) => s.reason));
  assert.equal(CC.max_cells, 20, "the cap did not move");
  assert.equal(CC.max_pct, 2);
  const many = Array.from({ length: CC.max_cells + 1 }, (_, i) => ({ ...TIMEOUTS[0], screen: `s${i}` }));
  assert.deepEqual(splitCarry(many, CC).stale, []);
  assert.match(splitCarry(TIMEOUTS, CC, { hudExit: 1 }).why, /hud-mock exit 1/, "a failed HUD run still blocks");
});

test("splitCarry: a broken screen is not a timeout: it still fails the job and nothing is carried", () => {
  for (const reason of ["recipe broken: hudlive ready: page.waitForFunction: Timeout 90000ms exceeded.", "not in manifest", "boot failed", "no shot",
    "racehud-lights: its state passed before the shot", "page.evaluate: TypeError: x is not a function", "", undefined]) {
    assert.ok(!timedOut({ reason }, CC), String(reason));
    assert.deepEqual(splitCarry([...TIMEOUTS, { screen: "x", profile: "bryce", form: "desktop", reason }], CC).stale, [], String(reason));
  }
  assert.ok(!timedOut(TIMEOUTS[0], carryConfig({ carry_forward: { enabled: true } })), "no timeout_reasons: watchdog cuts only, as before");
});

test("splitCarryAll: a recipe screen's plain timeout stays an error (never fatal, not counted against the cap)", () => {
  const t = { ...TIMEOUTS[1], screen: "pausephoto" };
  assert.deepEqual(splitCarryAll([], [t], CC), { stale: [], skipped: [], why: null, recipeErrors: [t] });
});

test("capture.mjs: --carry-forward is opt-in (candidates and local runs never carry)", () => {
  assert.equal(parseArgs(["--f1-game", "x"]).carryForward, undefined);
  assert.equal(parseArgs(["--f1-game", "x", "--carry-forward"]).carryForward, true);
  const wf = fs.readFileSync(path.join(ROOT, ".github/workflows/capture-snapshot.yml"), "utf8");
  assert.equal((wf.match(/--carry-forward/g) || []).length >= 1, true);
  assert.match(wf, /node scripts\/capture\/capture\.mjs [^\n]*--plan plan\.json[^\n]*--carry-forward/, "the shoot jobs pass it");
  for (const f of ["capture-candidate.yml", "capture-request.yml"]) {
    const p = path.join(ROOT, ".github/workflows", f);
    if (fs.existsSync(p)) assert.doesNotMatch(fs.readFileSync(p, "utf8"), /--carry-forward/, `${f} never carries`);
  }
});

test("selectScreens: a stale previous entry is never reused; it is re-shot", () => {
  const src = (n) => ({ default: `../../../assets/${n.repeat(64)}.webp`, bryce: `../../../assets/${n.repeat(64)}.webp`,
    defaultThumb: `../../../assets/${n.repeat(64)}.webp`, bryceThumb: `../../../assets/${n.repeat(64)}.webp` });
  const pairs = ["a", "b"].flatMap((s) => FORMS.map((f) => ({ id: `${s}__${f}`, screen: s, viewport: f, src: src("1") })));
  pairs.find((e) => e.id === "b__desktop").stale = { from: "old", cells: ["bryce"] };
  const prev = { sid: "prev", compareDir: "/x", data: { pairs } };
  const r = selectScreens({ catalog: ["a", "b"], plan: { mode: "some", screens: [] }, prev, forms: FORMS, exists: () => true });
  assert.deepEqual(r.reuse, ["a"]);
  assert.deepEqual(r.shoot, ["b"]);
  assert.match(r.fallback.b, /desktop pair forward \(stale\)/);
});

test("merge.mjs: the parts' stale cells are concatenated (publish.py applies the run-wide cap)", () => {
  const part = (form, stale) => ({ sha: "abc", screens: ["x"], cells: [], shots: 4, skipped: [], stale, layout_audit_exit: 0, _form: form, _part: `${form}-b1` });
  const m = mergeSummaries([part("desktop", [RUN_SKIPS[0]]), part("landscape", []), part("portrait", undefined)]);
  assert.deepEqual(m.stale, [RUN_SKIPS[0]]);
  assert.deepEqual(m.skipped, []);
  assert.equal(m.layout_audit_exit, 0);
});

test("comments: the closing comment names stale cells; a failure lists the cells it would have carried", () => {
  const pairs = [{ screen: "garage", viewport: "desktop", src: {}, stale: { from: "2026-12-20-3ec6091e16-r2", cells: ["default"] } }];
  const c = captureDoneComment({ sid: "s2", prevSid: "s1", pagesBase: "https://x/", runUrl: "", prevPairs: pairs, newPairs: pairs });
  assert.match(c, /1 stale cell\(s\)/);
  assert.match(c, /`garage` desktop \(default, from `2026-12-20-3ec6091e16-r2`\)/);
  const f = captureFailureComment({ steps: { publish: { outcome: "failure" } }, capture: { stale: RUN_SKIPS, skipped: [] }, runUrl: "R", sha: "abc" });
  assert.match(f, /step `publish` failed/);
  assert.match(f, new RegExp(`${RUN_SKIPS.length} cut or timed-out cell\\(s\\) were to be carried forward`));
});

// ---- publish.py end to end ----------------------------------------------------------------------------------------

function havePillow() {
  return spawnSync("python3", ["-c", "import PIL, numpy"]).status === 0;
}
const py = (args, env = {}) => spawnSync("python3", args, { encoding: "utf8", env: { ...process.env, APEX_COMMITS: "0", GITHUB_TOKEN: "", GH_TOKEN: "", ...env } });
const readData = (html) => JSON.parse(/<script id="apex-data" type="application\/json">([\s\S]*?)<\/script>/.exec(html)[1]);

test("publish.py carries a watchdog-cut cell's pair from the previous snapshot, marked stale everywhere; refuses over the cap",
  { skip: !havePillow() && "needs Pillow + numpy" }, () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "carry-"));
    const f1 = path.join(dir, "f1");
    fs.mkdirSync(f1);
    const g = (...a) => spawnSync("git", ["-C", f1, ...a], { encoding: "utf8" });
    const commit = (m) => { g("-c", "user.email=a@b", "-c", "user.name=a", "commit", "-q", "--allow-empty", "-m", m); return g("rev-parse", "HEAD").stdout.trim(); };
    g("init", "-q");
    const site = path.join(dir, "site"), state = path.join(dir, "state/last-capture.json");
    fs.mkdirSync(path.dirname(state), { recursive: true });
    const screens = ["title", "garage"];
    const capture = (name, sha, shade, { omit = [], stale = [] } = {}) => {
      const cap = path.join(dir, name);
      fs.mkdirSync(cap, { recursive: true });
      for (const s of screens) for (const p of ["default", "bryce"]) {
        if (omit.includes(`${s}/${p}`)) continue;
        const d = path.join(cap, "images", p, "landscape");
        fs.mkdirSync(d, { recursive: true });
        const col = `(${shade + (p === "bryce" ? 40 : 0)},${s === "garage" ? 90 : 20},30)`;
        spawnSync("python3", ["-c", `from PIL import Image, ImageDraw; im=Image.new("RGB",(120,60),${col}); ImageDraw.Draw(im).rectangle((5,5,40,30),fill=(250,250,250)); im.save("${path.join(d, s + ".png")}")`]);
      }
      fs.writeFileSync(path.join(cap, "ui-flow-map.json"), JSON.stringify({ nodes: screens.map((id) => ({ id, label: id, category: "Main Menus" })), edges: [] }));
      const shots = screens.length * 2 - omit.length;
      fs.writeFileSync(path.join(cap, "capture.json"), JSON.stringify({ sha, shots, cells: CELLS.filter((c) => c.form === "landscape"), seconds: 1,
        layout_audit_exit: 0, skipped: [], stale, screens, catalog: screens, started_at: new Date().toISOString() }));
      return cap;
    };
    const publish = (cap) => py([path.join(ROOT, "scripts/publish/publish.py"), cap, "--f1-game", f1, "--site", site, "--state", state]);

    // 1. a normal snapshot to carry from
    const sha1 = commit("one");
    const r1 = publish(capture("cap1", sha1, 10));
    assert.equal(r1.status, 0, r1.stderr);
    const sid1 = r1.stdout.trim();
    const d1 = readData(fs.readFileSync(path.join(site, "snapshots", sid1, "compare/index.html"), "utf8"));
    const prevGarage = d1.pairs.find((e) => e.id === "garage__landscape");

    // 2. over the cap (2 stale of 4 cells: the cap is max(1, 2 %) = 1): refused, nothing written, state unchanged
    const sha2 = commit("two");
    const cut = (s, p) => ({ screen: s, profile: p, form: "landscape", reason: "watchdog: readiness reveal + present_scene (awaitPresent) (job deadline)" });
    const before = fs.readFileSync(state, "utf8");
    const over = publish(capture("cap2", sha2, 120, { omit: ["garage/bryce", "title/bryce"], stale: [cut("garage", "bryce"), cut("title", "bryce")] }));
    assert.notEqual(over.status, 0);
    assert.match(over.stderr, /2 stale \(cut or timed-out\) cell\(s\), over the carry-forward cap 1/);
    assert.equal(fs.readFileSync(state, "utf8"), before, "state unchanged");
    assert.deepEqual(fs.readdirSync(path.join(site, "snapshots")), [sid1], "no snapshot written");

    // 3. one stale cell: garage's bryce half was cut; the whole garage pair comes from sid1, title is fresh
    const r3 = publish(capture("cap3", sha2, 120, { omit: ["garage/bryce"], stale: [cut("garage", "bryce")] }));
    assert.equal(r3.status, 0, r3.stderr);
    const sid3 = r3.stdout.trim();
    assert.notEqual(sid3, sid1);
    const d3 = readData(fs.readFileSync(path.join(site, "snapshots", sid3, "compare/index.html"), "utf8"));
    const garage = d3.pairs.find((e) => e.id === "garage__landscape");
    assert.ok(garage, "still a pair, not a single of the fresh default half");
    assert.deepEqual(garage.src, prevGarage.src, "the previous snapshot's images");
    assert.deepEqual(garage.stale, { from: sid1, cells: ["bryce"], reasons: { bryce: cut("garage", "bryce").reason }, profiles: ["bryce", "default"] });
    assert.ok(!d3.singles.some((e) => e.screen === "garage"), "the fresh half is not published on its own");
    const title = d3.pairs.find((e) => e.id === "title__landscape");
    assert.ok(!title.stale);
    assert.notDeepEqual(title.src, d1.pairs.find((e) => e.id === "title__landscape").src, "title was shot fresh");
    assert.equal(d3.summary.stalePairs, 1);
    assert.equal(d3.summary.staleCells, 1);
    const meta = JSON.parse(fs.readFileSync(path.join(site, "snapshots", sid3, "meta.json"), "utf8"));
    assert.equal(meta.stats.stale_cells, 1);
    assert.deepEqual(meta.capture.stale, [{ ...cut("garage", "bryce"), from: sid1 }]);
    assert.equal(JSON.parse(fs.readFileSync(state, "utf8")).last_captured_sha, sha2, "published: state moved");
    // the agent API: latest/index.json lists it, every cell of the carried entry says so in screens/<id>.json
    const idx = JSON.parse(fs.readFileSync(path.join(site, "latest/index.json"), "utf8"));
    assert.equal(idx.snapshot, sid3);
    assert.equal(idx.counts.stale, 2, "both cells of the carried pair are from the earlier snapshot");
    assert.deepEqual(idx.stale.map((x) => `${x.id} ${x.cell} ${x.from}`).sort(), [`garage bryce/landscape ${sid1}`, `garage default/landscape ${sid1}`]);
    const scr = JSON.parse(fs.readFileSync(path.join(site, "latest/screens/garage.json"), "utf8"));
    assert.equal(scr.screen.cells["bryce/landscape"].stale.from, sid1);
    assert.match(scr.screen.cells["bryce/landscape"].stale.reason, /^watchdog: /);
    assert.ok(!JSON.parse(fs.readFileSync(path.join(site, "latest/screens/title.json"), "utf8")).screen.cells["default/landscape"].stale);
    assert.deepEqual(meta.capture.degraded.cells.map((c) => [c.screen, c.state, c.from, c.in_a_row]), [["garage", "carried", sid1, 1]]);
    assert.deepEqual(idx.degraded, { count: 1, limit: 1, report_after: 3,
      cells: [{ id: "garage", cell: "bryce/landscape", state: "carried", from: sid1, reason: cut("garage", "bryce").reason, in_a_row: 1 }] });
    // every page that shows the carried image marks it: gallery, landing line, contact sheets; compare lists it on top
    const gal = JSON.parse(/<script id="gallery-data" type="application\/json">([\s\S]*?)<\/script>/.exec(fs.readFileSync(path.join(site, "latest/gallery/index.html"), "utf8"))[1]);
    assert.deepEqual(gal.screens.find((s) => s.id === "garage").f.landscape.o, { d: sid1, b: sid1 });
    assert.ok(!gal.screens.find((s) => s.id === "title").f.landscape.o, "title is fresh");
    assert.equal(gal.lost.length, 1);
    assert.match(fs.readFileSync(path.join(site, "index.html"), "utf8"), /1 old, 0 missing image/);
    assert.equal(d3.degraded.length, 1);
    // the same cell times out (another reason) in the next two snapshots: counted, and named from the third on
    const late = { screen: "garage", profile: "bryce", form: "landscape", reason: "page.waitForFunction: Timeout 90000ms exceeded." };
    const again = (name, shade) => {
      const r = publish(capture(name, commit(name), shade, { omit: ["garage/bryce"], stale: [late] }));
      assert.equal(r.status, 0, r.stderr);
      const m = JSON.parse(fs.readFileSync(path.join(site, "snapshots", r.stdout.trim(), "meta.json"), "utf8"));
      return { r, cell: m.capture.degraded.cells[0], sid: r.stdout.trim() };
    };
    const a2 = again("cap4", 130);
    assert.deepEqual([a2.cell.in_a_row, a2.cell.from], [2, sid1]);
    assert.doesNotMatch(a2.r.stderr, /snapshots in a row/);
    const a3 = again("cap5", 140);
    assert.deepEqual([a3.cell.in_a_row, a3.cell.from], [3, sid1], "from: still the snapshot that shot it");
    assert.match(a3.r.stderr, /::warning title=Cell not shot in 3 snapshots in a row::garage bryce\/landscape/);
    // shot again: nothing is degraded, so the next loss starts from 1
    const ok = publish(capture("cap6", commit("cap6"), 150));
    assert.equal(ok.status, 0, ok.stderr);
    assert.equal(JSON.parse(fs.readFileSync(path.join(site, "latest/index.json"), "utf8")).degraded, null);
    assert.equal(again("cap7", 160).cell.in_a_row, 1);
    // publish checks the reasons itself: a part cannot carry a broken screen by calling it stale
    const st = fs.readFileSync(state, "utf8");
    const bad = publish(capture("cap8", commit("cap8"), 170, { omit: ["garage/bryce"], stale: [{ ...late, reason: "recipe broken: no such button" }] }));
    assert.notEqual(bad.status, 0);
    assert.match(bad.stderr, /not watchdog cuts or timeouts \(garage bryce\/landscape: recipe broken/);
    assert.equal(fs.readFileSync(state, "utf8"), st, "state unchanged");
    // a run that lost the only thing it planned has no new image: refused, state unchanged (#191)
    const noNew = (name, opts, over = {}) => {
      const cap = capture(name, commit(name), 180, opts);
      const f = path.join(cap, "capture.json");
      fs.writeFileSync(f, JSON.stringify({ ...JSON.parse(fs.readFileSync(f, "utf8")), ...over }));
      const snaps = fs.readdirSync(path.join(site, "snapshots"));
      const r = publish(cap);
      return { r, wrote: fs.readdirSync(path.join(site, "snapshots")).length - snaps.length };
    };
    const reuse = { selection: { mode: "selective", reuse_from: JSON.parse(st).snapshot_id, reused: ["title"] }, screens: ["garage"] };
    const all = ["title/default", "title/bryce", "garage/default", "garage/bryce"];
    for (const [name, omit, stale] of [
      ["one planned cell, lost", all, [cut("garage", "bryce")]],
      ["half a pair lost: its fresh half is dropped with it", all.slice(0, 2).concat("garage/bryce"), [cut("garage", "bryce")]],
      ["one planned cell, lost, with no previous image", all, [cut("brandnew", "bryce")]],
    ]) {
      const { r, wrote } = noNew(name.replace(/\W+/g, "-"), { omit, stale }, reuse);
      assert.notEqual(r.status, 0, name);
      assert.match(r.stderr, /no new image: this run lost 1 cell\(s\)/, name);
      assert.equal(wrote, 0, `${name}: no snapshot written`);
      assert.equal(fs.readFileSync(state, "utf8"), st, `${name}: state unchanged`);
    }
    // nothing lost, every screen reused: still published without a new image
    const reusedAll = noNew("all-reused", { omit: all }, { selection: { ...reuse.selection, reused: ["title", "garage"] }, screens: [] });
    assert.equal(reusedAll.r.status, 0, reusedAll.r.stderr);
    assert.equal(reusedAll.wrote, 1);
    // the compare page shows it (badge) and the next plan re-shoots it
    assert.match(fs.readFileSync(path.join(site, "snapshots", sid3, "compare/index.html"), "utf8"), /badge stale/);
    const prev = { sid: sid3, compareDir: path.join(site, "snapshots", sid3, "compare"), data: d3 };
    const next = selectScreens({ catalog: screens, plan: { mode: "some", screens: [] }, prev, forms: ["landscape"] });
    assert.deepEqual(next.shoot, ["garage"]);
    assert.deepEqual(next.reuse, ["title"]);
  });

// ---- run 50730289410 (snapshot 2026-12-20-bb6e29bd25): recipe-screen watchdog cuts dropped, not carried ----------
// Shoot jobs 156542682606 (desktop b11) and 156542682703 (desktop b6). pausephoto and selectcar are archive recipe
// screens (config/extra-screens.json), whose skips go to extra_screens before carry ran: both jobs went green with
// stale [], merge printed "0 skipped, 0 stale" and publish dropped pausephoto + selectcar desktop (4 images), none
// marked stale. Each part held ONE profile of the screen x form (the other was shot in another part, heavy lane).
const DEADLINE_CUT = {
  pausephoto: { screen: "pausephoto", profile: "bryce", form: "desktop", reason: "watchdog: readiness reveal + freeze_scene (awaitPresent) (job deadline)" },
  selectcar: { screen: "selectcar", profile: "default", form: "desktop", reason: "watchdog: readiness reveal + present_scene (awaitPresent) (job deadline)" },
};
const FIRST_CUT = [ // the first-pass reasons, before the retry was cut by the job deadline
  "watchdog: readiness reveal + freeze_scene (awaitPresent) (no answer in 96s)",
  "watchdog: readiness reveal + present_scene (awaitPresent) (no answer in 120s)",
];
const DESKTOP_CELLS = [{ profile: "default", form: "desktop", viewport: "desktop-1280x800" },
  { profile: "bryce", form: "desktop", viewport: "archive-bryce-desktop-1728x1117" }, { profile: "light", form: "desktop", viewport: "archive-light-desktop-1280x800" }];
// capture.json of the two parts as published (covered, extra_screens), trimmed to the screens that matter
const RUN_PARTS = {
  "desktop-b11": { covered: { howtoplay: ["default", "bryce"], photocontrols: ["bryce"], pausephoto: ["bryce"], pauseinputs: ["bryce"], audioset: ["light"] },
    attempted: ["pausephoto", "pauseinputs"], cut: DEADLINE_CUT.pausephoto },
  "desktop-b6": { covered: { datahub: ["default", "bryce"], selectcar: ["default"], pauseinputs: ["default"], title: ["light"] },
    attempted: ["pauseinputs", "selectcar"], cut: DEADLINE_CUT.selectcar },
};
/** A part's capture.json as capture.mjs wrote it in that run (fixed = false) or with the fix (carry applied). */
function runPart(name, fixed) {
  const r = RUN_PARTS[name];
  const errors = [r.cut];
  const carry = fixed ? splitCarryAll([], errors, CC) : { stale: [], skipped: [], recipeErrors: errors };
  return { sha: "bb6e29bd25", screens: Object.keys(r.covered), cells: DESKTOP_CELLS, covered: r.covered, shots: 1, layout_audit_exit: 0,
    skipped: carry.skipped, stale: carry.stale, _form: "desktop", _part: name,
    extra_screens: { config: "config/extra-screens.json", recipes: 2, attempted: r.attempted, shot: r.attempted.filter((s) => s !== r.cut.screen),
      shot_cells: 1, broken: [], not_applicable: [], errors: carry.recipeErrors } };
}
const shotIn = (name) => (p, f, s) => (RUN_PARTS[name].covered[s] || []).includes(p) && !(s === RUN_PARTS[name].cut.screen && p === RUN_PARTS[name].cut.profile);

test("run 50730289410: the real skip reasons are watchdog cuts", () => {
  for (const r of [...Object.values(DEADLINE_CUT).map((c) => c.reason), ...FIRST_CUT]) assert.ok(carryable({ reason: r }, CC), r);
});

test("splitCarryAll: a recipe screen's watchdog cut is carried as stale (one profile of the screen x form cut)", () => {
  // desktop b11: photocontrols bryce recovered on the retry (catalog skips []), pausephoto bryce cut twice
  const r = splitCarryAll([], [DEADLINE_CUT.pausephoto], CC);
  assert.deepEqual(r.stale, [DEADLINE_CUT.pausephoto]);
  assert.deepEqual(r.recipeErrors, [], "out of extra_screens.errors");
  assert.deepEqual(r.skipped, []);
  assert.equal(r.why, null);
  // the old path: splitCarry alone never saw it
  assert.deepEqual(splitCarry([], CC).stale, []);
});

test("splitCarryAll: all or nothing across catalog skips and recipe cuts; non-watchdog recipe errors stay errors", () => {
  const hard = { screen: "garage", profile: "default", form: "desktop", reason: "boot failed" };
  const r = splitCarryAll([hard], [DEADLINE_CUT.selectcar], CC);
  assert.deepEqual(r.stale, []);
  assert.deepEqual(r.skipped, [hard], "the job still fails");
  assert.deepEqual(r.recipeErrors, [DEADLINE_CUT.selectcar]);
  assert.match(r.why, /not watchdog cuts.*1 recipe-screen watchdog cut/);
  const recipeHard = { screen: "selectcar", profile: "bryce", form: "desktop", reason: "selectcar: step 2 click #x: Timeout 10000ms exceeded" };
  const m = splitCarryAll([RUN_SKIPS[0]], [recipeHard, DEADLINE_CUT.selectcar], CC);
  assert.deepEqual(m.stale.map((s) => `${s.screen} ${s.profile}`), ["garageteam bryce", "selectcar default"]);
  assert.deepEqual(m.recipeErrors, [recipeHard], "a recipe error that is not a watchdog cut is reported as before");
  assert.deepEqual(splitCarryAll([], [DEADLINE_CUT.selectcar], CC, { hudExit: 1 }).stale, [], "a failed HUD run: nothing carried");
  assert.deepEqual(splitCarryAll([], [DEADLINE_CUT.selectcar], { ...CC, enabled: false }).stale, []);
  assert.deepEqual(splitCarryAll([], [], CC), { stale: [], skipped: [], why: null, recipeErrors: [] });
});

test("capture.mjs hands the recipe screens' errors to the carry and writes back what stays", () => {
  const src = fs.readFileSync(path.join(ROOT, "scripts/capture/capture.mjs"), "utf8");
  assert.match(src, /splitCarryAll\(skipped, split\.extra\.error, carryConfig\(cfg\)/);
  assert.match(src, /split\.extra\.error = carry\.recipeErrors/);
  // extraSummary (capture.json extra_screens.errors) is built from split.extra after the carry
  assert.ok(src.indexOf("split.extra.error = carry.recipeErrors") < src.indexOf("extras.summarise("));
});

test("unaccountedCells: the 2 dropped cells of run 50730289410 are caught; with the carry none are", () => {
  const before = Object.keys(RUN_PARTS).flatMap((n) => unaccountedCells(runPart(n, false), "desktop", shotIn(n)));
  assert.deepEqual(before, [DEADLINE_CUT.pausephoto, DEADLINE_CUT.selectcar]);
  for (const n of Object.keys(RUN_PARTS)) assert.deepEqual(unaccountedCells(runPart(n, true), "desktop", shotIn(n)), [], n);
  // declared cells are accounted for: skipped, n/a, broken (one cell or a whole recipe), stale
  const part = { covered: { a: ["default"], b: ["default"], c: ["bryce"], d: ["default", "bryce"], e: ["default"] },
    skipped: [{ screen: "a", profile: "default", form: "desktop" }],
    extra_screens: { not_applicable: [{ screen: "b", profile: "default", form: "desktop" }], broken: [{ screen: "d", reason: "recipe broken: x", cells: "all" }],
      errors: [{ screen: "e", profile: "default", form: "desktop", reason: "e: step 1 click: Timeout" }] },
    stale: [{ screen: "c", profile: "bryce", form: "desktop" }] };
  assert.deepEqual(unaccountedCells(part, "desktop", () => false), [{ screen: "e", profile: "default", form: "desktop", reason: "e: step 1 click: Timeout" }]);
  assert.deepEqual(unaccountedCells({ covered: { z: ["light"] } }, "desktop", () => false), [{ screen: "z", profile: "light", form: "desktop", reason: null }], "named by no list");
});

test("merge.mjs: the 2-cell case is carried (2 stale); the run's real parts make merge fail loudly instead of dropping them", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "carry-merge-"));
  const write = (sub, fixed) => Object.keys(RUN_PARTS).map((n) => {
    const d = path.join(dir, sub, `capture-part-${n}`);
    const cap = runPart(n, fixed);
    for (const [s, ps] of Object.entries(cap.covered)) for (const p of ps) if (shotIn(n)(p, "desktop", s)) {
      fs.mkdirSync(path.join(d, "images", p, "desktop"), { recursive: true });
      fs.writeFileSync(path.join(d, "images", p, "desktop", `${s}.png`), "png");
    }
    const { _form, _part, ...json } = cap;
    fs.writeFileSync(path.join(d, "capture.json"), JSON.stringify(json));
    return d;
  });
  const merge = (sub, fixed, extra = []) => spawnSync("node", [path.join(ROOT, "scripts/publish/merge.mjs"), "--out", path.join(dir, sub, "out"), ...extra, ...write(sub, fixed)],
    { encoding: "utf8" });
  const bad = merge("before", false);
  assert.equal(bad.status, 2, bad.stderr);
  assert.match(bad.stderr, /2 watchdog-cut cell\(s\) were neither shot nor carried forward as stale: desktop-b11 pausephoto bryce\/desktop, desktop-b6 selectcar default\/desktop/);
  assert.match(bad.stdout, /::warning title=Planned cell neither shot, stale nor declared::desktop-b11: pausephoto bryce\/desktop \(watchdog: /);
  const good = merge("after", true);
  assert.equal(good.status, 0, good.stderr);
  assert.match(good.stderr, /merged 2 part\(s\): 2 shots, \d+ images, 0 skipped, 2 stale/);
  assert.doesNotMatch(good.stdout, /::warning title=Planned cell/);
  const m = JSON.parse(fs.readFileSync(path.join(dir, "after", "out", "capture.json"), "utf8"));
  assert.deepEqual(m.stale, [DEADLINE_CUT.pausephoto, DEADLINE_CUT.selectcar]);
  assert.deepEqual(m.extra_screens.errors, []);
  assert.equal(m.unaccounted, undefined);
  assert.equal(m._dir, undefined);
  // the failure report (--allow-partial) still writes, with the cells listed
  const partial = merge("partial", false, ["--allow-partial"]);
  assert.equal(partial.status, 0, partial.stderr);
  assert.equal(JSON.parse(fs.readFileSync(path.join(dir, "partial", "out", "capture.json"), "utf8")).unaccounted.length, 2);
  // the helper agrees with the per-part function
  assert.equal(unaccounted([{ ...runPart("desktop-b6", false) }], (p, pr, f, s) => shotIn("desktop-b6")(pr, f, s)).length, 1);
});

test("publish.py: carries the 2 recipe-screen cells (one profile cut each) as stale; refuses a capture that dropped them",
  { skip: !havePillow() && "needs Pillow + numpy" }, () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "carry2-"));
    const f1 = path.join(dir, "f1");
    fs.mkdirSync(f1);
    const g = (...a) => spawnSync("git", ["-C", f1, ...a], { encoding: "utf8" });
    const commit = (m) => { g("-c", "user.email=a@b", "-c", "user.name=a", "commit", "-q", "--allow-empty", "-m", m); return g("rev-parse", "HEAD").stdout.trim(); };
    g("init", "-q");
    const site = path.join(dir, "site"), state = path.join(dir, "state/last-capture.json");
    fs.mkdirSync(path.dirname(state), { recursive: true });
    const screens = ["title", "pausephoto", "selectcar"];
    const capture = (name, sha, shade, { omit = [], extra = {} } = {}) => {
      const cap = path.join(dir, name);
      const cells = screens.flatMap((s) => ["default", "bryce"].map((p) => [s, p])).filter(([s, p]) => !omit.includes(`${s}/${p}`));
      for (const p of ["default", "bryce"]) fs.mkdirSync(path.join(cap, "images", p, "desktop"), { recursive: true });
      const py = cells.map(([s, p]) => `Image.new("RGB",(160,100),(${shade + (p === "bryce" ? 40 : 0)},${20 + 30 * screens.indexOf(s)},30)).save(${JSON.stringify(path.join(cap, "images", p, "desktop", s + ".png"))})`);
      spawnSync("python3", ["-c", `from PIL import Image\n${py.join("\n")}`]);
      fs.writeFileSync(path.join(cap, "ui-flow-map.json"), JSON.stringify({ nodes: screens.map((id) => ({ id, label: id, category: "Main Menus" })), edges: [] }));
      // shots: the run's real count (996), so 2 stale cells are within the run-wide cap (2 % of ~1000 = 19)
      fs.writeFileSync(path.join(cap, "capture.json"), JSON.stringify({ sha, shots: 996, cells: CELLS.filter((c) => c.form === "desktop" && c.profile !== "light"), seconds: 1,
        layout_audit_exit: 0, skipped: [], stale: [], screens, catalog: screens, started_at: new Date().toISOString(), ...extra }));
      return cap;
    };
    const publish = (cap) => py([path.join(ROOT, "scripts/publish/publish.py"), cap, "--f1-game", f1, "--site", site, "--state", state]);
    const r1 = publish(capture("cap1", commit("one"), 10));
    assert.equal(r1.status, 0, r1.stderr);
    const sid1 = r1.stdout.trim();
    const d1 = readData(fs.readFileSync(path.join(site, "snapshots", sid1, "compare/index.html"), "utf8"));

    // the capture as merged in run 50730289410: the cuts in extra_screens.errors, stale [] -> refused, nothing written
    const sha2 = commit("two");
    const omit = ["pausephoto/bryce", "selectcar/default"];
    const xs = (errors) => ({ config: "config/extra-screens.json", recipes: 2, attempted: ["pausephoto", "selectcar"], shot: ["pausephoto", "selectcar"],
      shot_cells: 2, broken: [], not_applicable: [], errors });
    const before = fs.readFileSync(state, "utf8");
    const dropped = publish(capture("cap2", sha2, 120, { omit, extra: { extra_screens: xs([DEADLINE_CUT.pausephoto, DEADLINE_CUT.selectcar]) } }));
    assert.notEqual(dropped.status, 0);
    assert.match(dropped.stderr, /2 watchdog-cut cell\(s\) neither shot nor carried forward as stale \(pausephoto bryce\/desktop, selectcar default\/desktop\)/);
    assert.equal(fs.readFileSync(state, "utf8"), before, "state unchanged");
    assert.deepEqual(fs.readdirSync(path.join(site, "snapshots")), [sid1], "no snapshot written");

    // with the fix: both carried as stale, each whole pair from sid1, the fresh other halves not published alone
    const stale = [DEADLINE_CUT.pausephoto, DEADLINE_CUT.selectcar];
    const r3 = publish(capture("cap3", sha2, 120, { omit, extra: { stale, extra_screens: xs([]) } }));
    assert.equal(r3.status, 0, r3.stderr);
    const sid3 = r3.stdout.trim();
    const d3 = readData(fs.readFileSync(path.join(site, "snapshots", sid3, "compare/index.html"), "utf8"));
    for (const c of stale) {
      const e = d3.pairs.find((x) => x.id === `${c.screen}__desktop`);
      assert.ok(e, `${c.screen} desktop is still a pair`);
      assert.deepEqual(e.src, d1.pairs.find((x) => x.id === `${c.screen}__desktop`).src, "the previous snapshot's images");
      assert.deepEqual(e.stale, { from: sid1, cells: [c.profile], reasons: { [c.profile]: c.reason }, profiles: ["bryce", "default"] });
      assert.ok(!d3.singles.some((x) => x.screen === c.screen), "the fresh half is not published on its own");
    }
    assert.equal(d3.summary.staleCells, 2);
    const meta = JSON.parse(fs.readFileSync(path.join(site, "snapshots", sid3, "meta.json"), "utf8"));
    assert.equal(meta.stats.stale_cells, 2);
    assert.deepEqual(meta.capture.stale, stale.map((c) => ({ ...c, from: sid1 })));
    const idx = JSON.parse(fs.readFileSync(path.join(site, "latest/index.json"), "utf8"));
    assert.equal(idx.counts.stale, 4, "both cells of both carried pairs");
    assert.ok(!(idx.not_captured || []).some((x) => ["pausephoto", "selectcar"].includes(x.id || x.screen)), "not 'not captured'");
    for (const s of ["pausephoto", "selectcar"]) {
      const scr = JSON.parse(fs.readFileSync(path.join(site, `latest/screens/${s}.json`), "utf8"));
      for (const p of ["default", "bryce"]) assert.equal(scr.screen.cells[`${p}/desktop`].stale.from, sid1, `${s} ${p}/desktop`);
    }
  });

// ---- run 50920408392 (snapshot 2026-12-21-03c4599ab7): 16 light cells cut, 50 stale entries ------------------------
// Shoot portrait b4 (job 157187976875): a 7.5-min setup left capture 287 s, so the light-theme heavy lane never started
// and pauseinputs bryce was cut by the job deadline (the part's capture.json `stale`, verbatim). Publish carried each
// screen x form's whole entry: "carrying 17 stale cell(s) in 17 entries ... (dropped 66 fresh file(s) of the same
// screen x form)", and latest/index.json showed 50 stale cells. Now a light cell alone carries only its own image.
const B4_STALE = [
  ...["title", "select", "season-setup", "settings", "settingsdisplay", "settingsprogress", "settingsfiles", "settingspractice",
    "settingsreview", "pause", "quali", "standings", "dataschedule", "datastandings"].map((screen) => ({ screen, profile: "light", form: "portrait", reason: "watchdog: job deadline (heavy lane not started)" })),
  { screen: "pauseinputs", profile: "bryce", form: "portrait", reason: "watchdog: evaluate(fn passRotateGate) (job deadline)" },
  ...["daily", "timetrial"].map((screen) => ({ screen, profile: "light", form: "portrait", reason: "watchdog: job deadline (heavy lane not started)" })),
];

test("run 50920408392: a light-only cut carries only the light image into the fresh pair; a pair-half cut the whole entry",
  { skip: !havePillow() && "needs Pillow + numpy" }, () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "carry3-"));
    const f1 = path.join(dir, "f1");
    fs.mkdirSync(f1);
    const g = (...a) => spawnSync("git", ["-C", f1, ...a], { encoding: "utf8" });
    const commit = (m) => { g("-c", "user.email=a@b", "-c", "user.name=a", "commit", "-q", "--allow-empty", "-m", m); return g("rev-parse", "HEAD").stdout.trim(); };
    g("init", "-q");
    const site = path.join(dir, "site"), state = path.join(dir, "state/last-capture.json");
    fs.mkdirSync(path.dirname(state), { recursive: true });
    const lightScreens = B4_STALE.filter((c) => c.profile === "light").map((c) => c.screen);
    const screens = [...lightScreens, "pauseinputs", "datahub"];  // datahub: shot fresh in every profile
    const profsOf = (s) => (s === "pauseinputs" ? ["default", "bryce"] : ["default", "bryce", "light"]);
    const capture = (name, sha, shade, { omit = [], stale = [] } = {}) => {
      const cap = path.join(dir, name);
      const cells = screens.flatMap((s) => profsOf(s).map((p) => [s, p])).filter(([s, p]) => !omit.includes(`${s}/${p}`));
      for (const p of ["default", "bryce", "light"]) for (const sub of ["images", "dom"]) fs.mkdirSync(path.join(cap, sub, p, "portrait"), { recursive: true });
      const lines = cells.map(([s, p]) => `Image.new("RGB",(60,120),(${shade + (p === "bryce" ? 40 : p === "light" ? 90 : 0)},${3 * screens.indexOf(s)},30)).save(${JSON.stringify(path.join(cap, "images", p, "portrait", s + ".png"))})`);
      spawnSync("python3", ["-c", `from PIL import Image\n${lines.join("\n")}`]);
      for (const [s, p] of cells) fs.writeFileSync(path.join(cap, "dom", p, "portrait", s + ".json"), JSON.stringify({ nodes: [{ id: `${name}-${s}-${p}` }] }));
      fs.writeFileSync(path.join(cap, "ui-flow-map.json"), JSON.stringify({ nodes: screens.map((id) => ({ id, label: id, category: "Main Menus" })), edges: [] }));
      // shots: the run's real count (981), so the 17 stale cells are within the cap (2 % of 998 = 19)
      fs.writeFileSync(path.join(cap, "capture.json"), JSON.stringify({ sha, shots: 981, cells: CELLS.filter((c) => c.form === "portrait"), seconds: 1,
        layout_audit_exit: 0, skipped: [], stale, screens, catalog: screens, started_at: new Date().toISOString() }));
      return cap;
    };
    const publish = (cap) => py([path.join(ROOT, "scripts/publish/publish.py"), cap, "--f1-game", f1, "--site", site, "--state", state]);
    const r1 = publish(capture("cap1", commit("one"), 10));
    assert.equal(r1.status, 0, r1.stderr);
    const sid1 = r1.stdout.trim();
    const d1 = readData(fs.readFileSync(path.join(site, "snapshots", sid1, "compare/index.html"), "utf8"));
    const prev = (id) => d1.pairs.find((e) => e.id === id);
    assert.ok(prev("title__portrait").src.light, "the previous snapshot has the light variant");

    const omit = B4_STALE.map((c) => `${c.screen}/${c.profile}`);
    const r2 = publish(capture("cap2", commit("two"), 120, { omit, stale: B4_STALE }));
    assert.equal(r2.status, 0, r2.stderr);
    assert.match(r2.stderr, /carrying 17 stale cell\(s\) from \S+: 1 whole entry \(a pair half cut\), 16 single image\(s\) into 16 fresh entries \(dropped 2 fresh file\(s\)\)/,
      "only pauseinputs' fresh default image and outline are dropped (was 66 files)");
    const sid2 = r2.stdout.trim();
    const d2 = readData(fs.readFileSync(path.join(site, "snapshots", sid2, "compare/index.html"), "utf8"));
    for (const s of lightScreens) {
      const e = d2.pairs.find((x) => x.id === `${s}__portrait`), p = prev(`${s}__portrait`);
      assert.ok(e, `${s} is a pair`);
      assert.notEqual(e.src.default, p.src.default, `${s}: fresh default`);
      assert.notEqual(e.src.bryce, p.src.bryce, `${s}: fresh bryce`);
      assert.equal(e.src.light, p.src.light, `${s}: light carried`);
      assert.equal(e.img.lightThumb, p.img.lightThumb);
      assert.deepEqual(e.native.light, p.native.light);
      assert.ok(e.variants.includes("light"));
      assert.deepEqual(e.stale, { from: sid1, cells: ["light"], reasons: { light: "watchdog: job deadline (heavy lane not started)" }, profiles: ["light"] });
    }
    const pi = d2.pairs.find((x) => x.id === "pauseinputs__portrait");
    assert.deepEqual(pi.src, prev("pauseinputs__portrait").src, "a cut pair half still carries the whole pair: no diff across two builds");
    assert.deepEqual(pi.stale.profiles, ["bryce", "default"]);
    assert.ok(!d2.singles.length, "no fresh half published alone");
    const dh = d2.pairs.find((x) => x.id === "datahub__portrait");
    assert.ok(!dh.stale && dh.src.light !== prev("datahub__portrait").src.light, "datahub fresh in all three");
    assert.equal(d2.summary.staleCells, 17);
    assert.equal(d2.summary.stalePairs, 17);
    const html = fs.readFileSync(path.join(site, "snapshots", sid2, "compare/index.html"), "utf8");
    assert.match(html, /'">Stale'\+\(only\? " "\+esc\(sp\.join\(", "\)\) : ""\)/, "the badge names the carried profiles");
    // never silent: meta lists the 17 cut cells; the agent API marks exactly the images that are not fresh
    const meta = JSON.parse(fs.readFileSync(path.join(site, "snapshots", sid2, "meta.json"), "utf8"));
    assert.equal(meta.stats.stale_cells, 17);
    assert.deepEqual(meta.capture.stale, B4_STALE.map((c) => ({ ...c, from: sid1 })));
    const idx = JSON.parse(fs.readFileSync(path.join(site, "latest/index.json"), "utf8"));
    assert.equal(idx.counts.stale, 18, "16 light images + pauseinputs' pair (was 50: every image of 17 entries)");
    assert.deepEqual(idx.stale.filter((x) => x.id === "title").map((x) => x.cell), ["light/portrait"]);
    const title = JSON.parse(fs.readFileSync(path.join(site, "latest/screens/title.json"), "utf8")).screen.cells;
    assert.equal(title["light/portrait"].stale.from, sid1);
    assert.ok(!title["default/portrait"].stale && !title["bryce/portrait"].stale, "the fresh pair is not marked stale");
    // DOM outlines follow the images: light from sid1, the pair fresh; pauseinputs all from sid1
    const dom = JSON.parse(fs.readFileSync(path.join(site, "snapshots", sid2, "dom/index.json"), "utf8")).screens;
    const prevDom = JSON.parse(fs.readFileSync(path.join(site, "snapshots", sid1, "dom/index.json"), "utf8")).screens;
    assert.equal(dom.title.cells["light/portrait"].sha256, prevDom.title.cells["light/portrait"].sha256);
    assert.notEqual(dom.title.cells["bryce/portrait"].sha256, prevDom.title.cells["bryce/portrait"].sha256);
    assert.equal(dom.pauseinputs.cells["default/portrait"].sha256, prevDom.pauseinputs.cells["default/portrait"].sha256);
    // the next plan re-shoots every screen with a stale image, and only those
    const next = selectScreens({ catalog: screens, plan: { mode: "some", screens: [] }, prev: { sid: sid2, compareDir: path.join(site, "snapshots", sid2, "compare"), data: d2 }, forms: ["portrait"] });
    assert.deepEqual(next.shoot.sort(), [...lightScreens, "pauseinputs"].sort());
    assert.deepEqual(next.reuse, ["datahub"]);

    // carried again (still cut on the next run): the light image keeps the snapshot that shot it
    const r3 = publish(capture("cap3", commit("three"), 200, { omit: ["title/light"], stale: [B4_STALE[0]] }));
    assert.equal(r3.status, 0, r3.stderr);
    const t3 = readData(fs.readFileSync(path.join(site, "snapshots", r3.stdout.trim(), "compare/index.html"), "utf8")).pairs.find((x) => x.id === "title__portrait");
    assert.equal(t3.src.light, prev("title__portrait").src.light);
    assert.equal(t3.stale.from, sid1, "from: the snapshot that shot it, not the one it was carried through");
  });

test("run 50920408392: the part's real stale list is the shape the e2e test publishes", () => {
  const cap = JSON.parse(fs.readFileSync(path.join(ROOT, "tests/fixtures/run-50920408392-portrait-b4-stale.json"), "utf8"));
  assert.deepEqual(cap.stale, B4_STALE);
  assert.ok(cap.stale.length <= Math.min(CFG.carry_forward.max_cells, Math.floor(CFG.carry_forward.max_pct / 100 * (981 + 17))), "17 cells: within the cap, by 2");
  assert.deepEqual(cap.watchdog.deadline_hit, ["heavy lane archive-light-portrait", "retry 1"]);
});

// Run 50951616936, job 157294027608 (Shoot desktop b8): the light lane's boot was cut by the job deadline, its cells
// were skipped as plain "boot failed", and "carry-forward: not carrying (2 skip(s) are not watchdog cuts)" failed the
// whole snapshot. The lines below are that job's log.
const B8_LOG = [
  "garagelivery-wings archive-bryce-desktop-1728x1117 SKIPPED: watchdog: readiness reveal + present_scene|freeze_scene (awaitPresent) (no answer in 120s)",
  "archive hook: watchdog: waitForFunction(() => window.__apex && window.__apex.race) (job deadline): (opening) 1280x800 after 0s",
  "archive-light-desktop-1280x800: BOOT FAILED — watchdog: waitForFunction(() => window.__apex && window.__apex.race) (job deadline)",
  "settingsprogress archive-light-desktop-1280x800 SKIPPED: boot failed",
  "results          archive-light-desktop-1280x800 SKIPPED: boot failed",
];

test("run 50951616936: a light-lane boot cut by the job deadline is a watchdog cut, so b8 carries instead of failing", () => {
  const vp = "archive-light-desktop-1280x800";
  const boots = bootWatch();
  for (const l of B8_LOG) boots.line(l);
  const man = boots.label({ cells: ["settingsprogress", "results"].map((screen) => ({ screen, viewport: vp, skipped: "boot failed" })) });
  const want = "watchdog: waitForFunction(() => window.__apex && window.__apex.race) (job deadline) (boot failed)";
  const cells = CELLS.filter((c) => c.viewport === vp);
  const { skipped } = normalise(man, cells, ["settingsprogress", "results"]);
  assert.deepEqual(skipped.map((s) => [s.screen, s.profile, s.form, s.reason]),
    [["settingsprogress", "light", "desktop", want], ["results", "light", "desktop", want]]);
  // the same job's bryce cuts plus the two relabelled boot skips: all carried (before: "2 skip(s) are not watchdog cuts or timeouts")
  const bryce = ["garagelivery-wings", "garagelivery-helmet", "lightingtuner"].map((screen) => ({ screen, profile: "bryce", form: "desktop",
    reason: "watchdog: readiness reveal + present_scene|freeze_scene (awaitPresent) (no answer in 120s)" }));
  const r = splitCarry([...bryce, ...skipped], CC);
  assert.equal(r.why, null);
  assert.equal(r.stale.length, 5);
  assert.deepEqual(r.skipped, []);
  // unlabelled, the old behaviour: the job fails
  assert.equal(splitCarry([...bryce, { screen: "results", profile: "light", form: "desktop", reason: "boot failed" }], CC).why, "1 skip(s) are not watchdog cuts or timeouts");
});

test("a boot that failed for any other reason keeps \"boot failed\" and still fails the job", () => {
  for (const err of ["page.waitForFunction: Timeout 60000ms exceeded.", "page.goto: net::ERR_CONNECTION_REFUSED at http://127.0.0.1:5173/",
    "TypeError: Cannot read properties of undefined (reading 'race')", ""]) assert.equal(bootSkipReason(err), null, err);
  const boots = bootWatch();
  boots.line("desktop-1280x800: BOOT FAILED — page.waitForFunction: Timeout 60000ms exceeded.");
  const man = boots.label({ cells: [{ screen: "title", viewport: "desktop-1280x800", skipped: "boot failed" },
    { screen: "title", viewport: "ios-iphone-portrait", skipped: "boot failed" }] });
  assert.deepEqual(man.cells.map((c) => c.skipped), ["boot failed", "boot failed"]);
  const { skipped } = normalise(man, CELLS, ["title"]);
  assert.ok(skipped.some((s) => s.reason === "boot failed"));
  assert.match(splitCarry(skipped.filter((s) => s.reason === "boot failed"), CC).why, /not watchdog cuts/);
  // a watchdog boot cut on one viewport relabels only that viewport's cells, and only "boot failed" ones
  const w = bootWatch();
  w.line("archive-bryce-desktop-1728x1117: BOOT FAILED — watchdog: page closed (page did not answer in 10s after a watchdog expiry)");
  const m2 = w.label({ cells: [{ screen: "title", viewport: "archive-bryce-desktop-1728x1117", skipped: "boot failed" },
    { screen: "settings", viewport: "archive-bryce-desktop-1728x1117", skipped: "not ready after 15s (fonts)" },
    { screen: "title", viewport: "desktop-1280x800", skipped: "boot failed" }] });
  assert.deepEqual(m2.cells.map((c) => c.skipped), ["watchdog: page closed (page did not answer in 10s after a watchdog expiry) (boot failed)",
    "not ready after 15s (fonts)", "boot failed"]);
});

// ---- run 50954606673, job 157304517790 (Shoot desktop b1): the retry's layout-audit killed at the job deadline ------
// Its log: the first pass skipped three heavy cells (watchdog, no answer in 120s); the retry shot garage, then the job
// deadline cut garagelivery-quick and closed the page on garagelivery-marks, and the watchdog killed layout-audit
// before it wrote manifest.json. Every retried cell became "not in manifest" and "carry-forward: not carrying
// (3 skip(s) are not watchdog cuts)" failed the batch.
const B1_FIRST = "watchdog: readiness reveal + present_scene (awaitPresent) (no answer in 120s)";
const B1_RETRY_LOG = [
  "archive hook: watchdog: garage 1280x800 still in readiness reveal + present_scene (awaitPresent) (60s of 600s)",
  "garage        desktop-1280x800             shot shots/garage__desktop-1280x800.png  dom dom/garage__desktop-1280x800.dom.json",
  "archive hook: watchdog: readiness reveal + present_scene (awaitPresent) (job deadline): garagelivery-quick 1280x800 after 72s",
  "garagelivery-quick desktop-1280x800             SKIPPED: watchdog: readiness reveal + present_scene (awaitPresent) (job deadline)",
  "archive hook: watchdog: page did not answer in 10s after a watchdog expiry: closing it",
  "garagelivery-marks desktop-1280x800             SKIPPED: watchdog: page closed (page did not answer in 10s after a watchdog expiry)",
];
const B1_SCREENS = ["garage", "garagelivery-quick", "garagelivery-marks"];

test("run 50954606673: a retry killed at the job deadline before its manifest leaves watchdog cuts, not 'not in manifest'", () => {
  const cells = CELLS.filter((c) => c.viewport === "desktop-1280x800");
  const first = { shots: [], skipped: B1_SCREENS.map((screen) => ({ screen, profile: "default", form: "desktop", reason: B1_FIRST })) };
  const retry = (killed) => {
    const w = bootWatch();
    for (const l of B1_RETRY_LOG) w.line(l);
    if (killed) w.kill();
    return mergeRetry(first, normalise({ cells: [] }, cells, B1_SCREENS, w.missing));
  };
  const fixed = retry(true);
  assert.deepEqual(fixed.skipped.map((s) => [s.screen, s.reason]), [
    ["garage", KILLED_REASON],
    ["garagelivery-quick", "watchdog: readiness reveal + present_scene (awaitPresent) (job deadline)"],
    ["garagelivery-marks", "watchdog: page closed (page did not answer in 10s after a watchdog expiry)"],
  ]);
  const r = splitCarry(fixed.skipped, CC);
  assert.equal(r.why, null);
  assert.equal(r.stale.length, 3);
  // as the run had it (no kill recorded): "not in manifest", not carried
  const old = retry(false);
  assert.deepEqual(old.skipped.map((s) => s.reason), ["not in manifest", "not in manifest", "not in manifest"]);
  assert.equal(splitCarry(old.skipped, CC).why, "3 skip(s) are not watchdog cuts or timeouts");
  // a killed run's boot cut by the watchdog relabels too; a non-watchdog boot error falls back to the kill reason
  const w = bootWatch();
  w.line("desktop-1280x800: BOOT FAILED — watchdog: waitForFunction(() => window.__apex && window.__apex.race) (job deadline)");
  w.line("title         desktop-1280x800             SKIPPED: boot failed");
  w.kill();
  assert.match(w.missing("title", "desktop-1280x800"), /^watchdog: waitForFunction.*\(boot failed\)$/);
  assert.equal(w.missing("settings", "desktop-1280x800"), KILLED_REASON);
});

test("runNode: onKill fires only when the job-deadline backstop kills the child", async () => {
  let killed = 0;
  const code = await runNode(process.cwd(), ["-e", "setTimeout(() => {}, 30000)"], process.env, () => {}, { killAt: Date.now() + 200, onKill: () => killed++, log: () => {} });
  assert.notEqual(code, 0);
  assert.equal(killed, 1);
  let quiet = 0;
  assert.equal(await runNode(process.cwd(), ["-e", "0"], process.env, () => {}, { killAt: Date.now() + 5000, onKill: () => quiet++, log: () => {} }), 0);
  assert.equal(quiet, 0);
});

// ---- run 50955881798, job 157323050954 (Publish snapshot): a cut cell of a screen new at this SHA ------------------
// "merged 46 part(s): 1225 shots, 1225 images, 0 skipped, 13 stale", then "stale cell garagelivery-body__desktop
// (bryce): previous snapshot 2026-12-21-7180b78159 has no image; not publishing": one new screen's cut cell blocked
// the whole snapshot. Now it is published as declared not_captured (loud, counted against the cap).
test("publish.py: a watchdog-cut cell with no previous image is published as not_captured, not a blocked snapshot",
  { skip: !havePillow() && "needs Pillow + numpy" }, () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "carry-new-"));
    const f1 = path.join(dir, "f1");
    fs.mkdirSync(f1);
    const g = (...a) => spawnSync("git", ["-C", f1, ...a], { encoding: "utf8" });
    const commit = (m) => { g("-c", "user.email=a@b", "-c", "user.name=a", "commit", "-q", "--allow-empty", "-m", m); return g("rev-parse", "HEAD").stdout.trim(); };
    g("init", "-q");
    const site = path.join(dir, "site"), state = path.join(dir, "state/last-capture.json");
    fs.mkdirSync(path.dirname(state), { recursive: true });
    const capture = (name, sha, screens, { omit = [], stale = [] } = {}) => {
      const cap = path.join(dir, name);
      for (const s of screens) for (const p of ["default", "bryce"]) {
        if (omit.includes(`${s}/${p}`)) continue;
        const d = path.join(cap, "images", p, "landscape");
        fs.mkdirSync(d, { recursive: true });
        const col = `(${60 + (p === "bryce" ? 40 : 0)},${20 + screens.indexOf(s) * 50},30)`;
        spawnSync("python3", ["-c", `from PIL import Image; Image.new("RGB",(120,60),${col}).save("${path.join(d, s + ".png")}")`]);
      }
      fs.writeFileSync(path.join(cap, "ui-flow-map.json"), JSON.stringify({ nodes: screens.map((id) => ({ id, label: id, category: "Main Menus" })), edges: [] }));
      fs.writeFileSync(path.join(cap, "capture.json"), JSON.stringify({ sha, shots: screens.length * 2 - omit.length, cells: CELLS.filter((c) => c.form === "landscape"),
        seconds: 1, layout_audit_exit: 0, skipped: [], stale, screens, catalog: screens, started_at: new Date().toISOString() }));
      return cap;
    };
    const publish = (cap) => py([path.join(ROOT, "scripts/publish/publish.py"), cap, "--f1-game", f1, "--site", site, "--state", state]);
    const many = Array.from({ length: 50 }, (_, i) => `s${i}`);   // 2 % of ~100 cells: a cap of 2
    const r1 = publish(capture("cap1", commit("one"), many));
    assert.equal(r1.status, 0, r1.stderr);
    const sid1 = r1.stdout.trim();

    const cut = { screen: "garagelivery-body", profile: "bryce", form: "landscape", reason: "watchdog: readiness reveal + present_scene (awaitPresent) (job deadline)" };
    const staleCut = { screen: "s1", profile: "bryce", form: "landscape", reason: "watchdog: readiness reveal + present_scene (awaitPresent) (no answer in 120s)" };
    const screens2 = [...many, "garagelivery-body"];
    // over the cap, the new cell counts: 3 cut cells > cap 2, refused
    const sha2 = commit("two");
    const over = publish(capture("cap2", sha2, screens2, { omit: ["garagelivery-body/bryce", "s1/bryce", "s2/bryce"],
      stale: [cut, staleCut, { ...staleCut, screen: "s2" }] }));
    assert.notEqual(over.status, 0);
    assert.match(over.stderr, /3 stale \(cut or timed-out\) cell\(s\), over the carry-forward cap 2/);

    const r2 = publish(capture("cap3", sha2, screens2, { omit: ["garagelivery-body/bryce", "s1/bryce"], stale: [cut, staleCut] }));
    assert.equal(r2.status, 0, r2.stderr);
    assert.doesNotMatch(r2.stderr, /has no image; not publishing/);
    assert.match(r2.stderr, /::warning title=Cell not captured \(no previous image\)::garagelivery-body bryce\/landscape/);
    const sid2 = r2.stdout.trim();
    const meta = JSON.parse(fs.readFileSync(path.join(site, "snapshots", sid2, "meta.json"), "utf8"));
    assert.deepEqual(meta.capture.not_captured, [{ ...cut, why: `cut by the watchdog; previous snapshot ${sid1} has no image to carry` }]);
    assert.equal(meta.stats.not_captured_cells, 1);
    assert.equal(meta.stats.stale_cells, 1, "s1 is still carried as stale");
    assert.deepEqual(meta.capture.stale.map((c) => c.screen), ["s1"]);
    const idx = JSON.parse(fs.readFileSync(path.join(site, "latest/index.json"), "utf8"));
    const nc = idx.not_captured.find((x) => x.id === "garagelivery-body");
    assert.ok(nc && nc.cells.includes("bryce/landscape"), JSON.stringify(idx.not_captured));
    assert.equal(nc.reason, cut.reason);
    assert.deepEqual(idx.degraded.cells.map((c) => [c.id, c.state]), [["s1", "carried"], ["garagelivery-body", "missing"]]);
    assert.equal(idx.degraded.limit, 2, "carried and missing share one cap");
    assert.ok(!idx.stale.some((x) => x.id === "garagelivery-body"), "not stale: nothing was carried");
    // the closing comment says so
    const d2 = readData(fs.readFileSync(path.join(site, "snapshots", sid2, "compare/index.html"), "utf8"));
    const comment = captureDoneComment({ sid: sid2, prevSid: sid1, pagesBase: "https://x/", runUrl: "", prevPairs: null, newPairs: d2.pairs, notCaptured: meta.capture.not_captured });
    assert.match(comment, /1 cell\(s\) not captured\*\*.*`garagelivery-body` bryce\/landscape/);
    // the next capture re-shoots it (no previous pair)
    const next = selectScreens({ catalog: screens2, plan: { mode: "some", screens: [] }, prev: { sid: sid2, compareDir: path.join(site, "snapshots", sid2, "compare"), data: d2 }, forms: ["landscape"] });
    assert.ok(next.shoot.includes("garagelivery-body") && next.shoot.includes("s1"), JSON.stringify(next.shoot));
  });
