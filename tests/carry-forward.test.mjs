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
import { carryConfig, carryable, splitCarry } from "../scripts/capture/carry.mjs";
import { parseArgs, selectScreens } from "../scripts/capture/capture.mjs";
import { mergeSummaries } from "../scripts/publish/merge.mjs";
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
  assert.match(f, new RegExp(`${RUN_SKIPS.length} watchdog-cut cell\\(s\\) were to be carried forward`));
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
    assert.match(over.stderr, /2 stale \(watchdog-cut\) cell\(s\), over the carry-forward cap 1/);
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
    assert.deepEqual(garage.stale, { from: sid1, cells: ["bryce"], reasons: { bryce: cut("garage", "bryce").reason } });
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
    // the compare page shows it (badge) and the next plan re-shoots it
    assert.match(fs.readFileSync(path.join(site, "snapshots", sid3, "compare/index.html"), "utf8"), /badge stale/);
    const prev = { sid: sid3, compareDir: path.join(site, "snapshots", sid3, "compare"), data: d3 };
    const next = selectScreens({ catalog: screens, plan: { mode: "some", screens: [] }, prev, forms: ["landscape"] });
    assert.deepEqual(next.shoot, ["garage"]);
    assert.deepEqual(next.reuse, ["title"]);
  });
