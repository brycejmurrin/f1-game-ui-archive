// capture.mjs --retry-skipped (#57; one retry path with #53's per-viewport retryPlan/mergeRetry):
// a flaky cell is re-shot alone in a fresh layout-audit process instead of sinking the capture.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { mergeRetry, parseArgs } from "../scripts/capture/capture.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

test("mergeRetry: skipped pairs shot on the re-shoot are recovered; a shot of a pair that was not skipped is ignored", () => {
  const skipped = [
    { screen: "garage", profile: "bryce", form: "landscape", reason: "page.click: Timeout" },
    { screen: "hudmanual", profile: "default", form: "landscape", reason: "Race start settings changed" },
  ];
  const again = {
    shots: [
      { screen: "garage", profile: "bryce", form: "landscape", src: "shots/g.png" },
      { screen: "garage", profile: "default", form: "landscape", src: "shots/g2.png" },  // was fine: ignored
    ],
    skipped: [{ screen: "hudmanual", profile: "default", form: "landscape", reason: "again" }],
  };
  const f = mergeRetry({ shots: [], skipped }, again);
  assert.deepEqual(f.shots, [again.shots[0]]);
  assert.deepEqual(f.skipped, [{ ...skipped[1], reason: "again", first_reason: "Race start settings changed" }]);
});

test("--retry-skipped defaults to 1 and takes a number; --no-retry is 0", () => {
  assert.equal(parseArgs([]).retrySkipped, 1);
  assert.equal(parseArgs(["--retry-skipped", "0"]).retrySkipped, 0);
  assert.equal(parseArgs(["--retry-skipped", "2"]).retrySkipped, 2);
  assert.equal(parseArgs(["--no-retry"]).retrySkipped, 0);
});

// layout-audit stand-in: the first run skips `garage` (exit 1), later runs shoot everything asked.
function flakyF1Game() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "flaky-f1-"));
  fs.mkdirSync(path.join(dir, "tools/ui"), { recursive: true });
  for (const f of ["menu-screens.mjs", "menu-readiness.mjs"])
    fs.copyFileSync(path.join(ROOT, "tests/fixtures/flow-catalog/tools/ui", f), path.join(dir, "tools/ui", f));
  fs.writeFileSync(path.join(dir, "tools/ui/layout-audit.mjs"), `
import fs from "node:fs"; import path from "node:path";
const a = process.argv.slice(2);
if (a.includes("--help")) { console.log("--gallery --screens= --viewports= --jobs= --out= --list"); process.exit(0); }
if (a.includes("--list")) { console.log("screens: title, garage"); process.exit(0); }
const n = path.join(${JSON.stringify(dir)}, "runs");
const run = (fs.existsSync(n) ? Number(fs.readFileSync(n, "utf8")) : 0) + 1;
fs.writeFileSync(n, String(run));
const out = a.find((x) => x.startsWith("--out=")).slice(6);
const screens = a.find((x) => x.startsWith("--screens=")).slice(10).split(",");
fs.mkdirSync(path.join(out, "shots"), { recursive: true });
const cells = screens.map((s) => {
  if (s === "garage" && run === 1) return { screen: s, viewport: "vp", shot: null, skipped: "page.click: Timeout 12000ms exceeded." };
  fs.writeFileSync(path.join(out, "shots", s + ".png"), s + run);
  return { screen: s, viewport: "vp", shot: "shots/" + s + ".png", skipped: null };
});
fs.writeFileSync(path.join(out, "manifest.json"), JSON.stringify({ build: "b", screens: [], cells }));
process.exit(cells.some((c) => c.skipped) ? 1 : 0);
`);
  const cfg = path.join(dir, "capture-config.json");
  fs.writeFileSync(cfg, JSON.stringify({ cells: [{ profile: "default", form: "landscape", viewport: "vp" }], screens: "all",
    tool_contract: { files: ["tools/ui/layout-audit.mjs"], flags: ["--gallery"] } }));
  return { dir, cfg };
}

const capture = (dir, cfg, ...extra) => spawnSync(process.execPath, [path.join(ROOT, "scripts/capture/capture.mjs"), "--f1-game", dir,
  "--out", path.join(dir, "out"), "--config", cfg, "--no-hook", "--sha", "a".repeat(40), ...extra], { encoding: "utf8" });

test("a cell skipped once is re-shot in a fresh layout-audit run and the capture completes", () => {
  const { dir, cfg } = flakyF1Game();
  const r = capture(dir, cfg);
  assert.equal(r.status, 0, r.stderr);
  const cap = JSON.parse(fs.readFileSync(path.join(dir, "out/capture.json"), "utf8"));
  assert.deepEqual(cap.skipped, []);
  assert.equal(cap.layout_audit_exit, 0);
  assert.equal(cap.shots, 2);
  assert.deepEqual(cap.retried, [{ pass: 1, screen: "garage", profile: "default", form: "landscape", first: "page.click: Timeout 12000ms exceeded.", outcome: "shot" }]);
  assert.equal(fs.readFileSync(path.join(dir, "runs"), "utf8"), "2", "one re-run only");
  assert.equal(fs.readFileSync(path.join(dir, "out/images/default/landscape/garage.png"), "utf8"), "garage2");
  assert.equal(fs.readFileSync(path.join(dir, "out/images/default/landscape/title.png"), "utf8"), "title1", "a good image is never replaced");
});

test("--retry-skipped 0 keeps the old fail-closed behaviour", () => {
  const { dir, cfg } = flakyF1Game();
  const r = capture(dir, cfg, "--retry-skipped", "0");
  assert.equal(r.status, 6, r.stderr);
  assert.equal(JSON.parse(fs.readFileSync(path.join(dir, "out/capture.json"), "utf8")).skipped.length, 1);
});

// Two cells: the first pass skips garage@vp1 and title@vp2. The retry shoots each viewport alone with
// only its own skipped screens, so garage@vp2 (fine on the first pass) is never re-shot.
test("the retry re-shoots only the skipped pairs, per viewport, and never replaces a good image", () => {
  const { dir, cfg } = flakyF1Game();
  fs.writeFileSync(path.join(dir, "tools/ui/layout-audit.mjs"), `
import fs from "node:fs"; import path from "node:path";
const a = process.argv.slice(2);
if (a.includes("--help")) { console.log("--gallery --screens= --viewports= --jobs= --out= --list"); process.exit(0); }
if (a.includes("--list")) { console.log("screens: title, garage"); process.exit(0); }
const n = path.join(${JSON.stringify("DIR")}, "runs");
const run = (fs.existsSync(n) ? Number(fs.readFileSync(n, "utf8")) : 0) + 1;
fs.writeFileSync(n, String(run));
const out = a.find((x) => x.startsWith("--out=")).slice(6);
const screens = a.find((x) => x.startsWith("--screens=")).slice(10).split(",");
const vps = a.find((x) => x.startsWith("--viewports=")).slice(12).split(",");
const bad = run === 1 ? ["garage@vp1", "title@vp2"] : ["garage@vp2"];
fs.mkdirSync(path.join(out, "shots"), { recursive: true });
const cells = screens.flatMap((s) => vps.map((v) => {
  if (bad.includes(s + "@" + v)) return { screen: s, viewport: v, shot: null, skipped: "flake" };
  fs.writeFileSync(path.join(out, "shots", s + v + ".png"), s + v + run);
  return { screen: s, viewport: v, shot: "shots/" + s + v + ".png", skipped: null };
}));
fs.writeFileSync(path.join(out, "manifest.json"), JSON.stringify({ build: "b", screens: [], cells }));
process.exit(cells.some((c) => c.skipped) ? 1 : 0);
`.replace('"DIR"', JSON.stringify(dir)));
  fs.writeFileSync(cfg, JSON.stringify({ cells: [{ profile: "default", form: "landscape", viewport: "vp1" }, { profile: "bryce", form: "landscape", viewport: "vp2" }],
    screens: "all", tool_contract: { files: ["tools/ui/layout-audit.mjs"], flags: ["--gallery"] } }));
  const r = capture(dir, cfg);
  assert.equal(r.status, 0, r.stderr);
  const cap = JSON.parse(fs.readFileSync(path.join(dir, "out/capture.json"), "utf8"));
  assert.deepEqual(cap.skipped, []);
  assert.equal(cap.layout_audit_exit, 0);
  assert.equal(cap.shots, 4);
  assert.deepEqual(cap.retried.map((r) => [r.screen, r.profile, r.outcome]).sort(), [["garage", "default", "shot"], ["title", "bryce", "shot"]]);
  assert.equal(fs.readFileSync(path.join(dir, "out/images/bryce/landscape/garage.png"), "utf8"), "garagevp21", "the first pass's good image stays");
  assert.equal(fs.readFileSync(path.join(dir, "runs"), "utf8"), "3", "first pass + one run per viewport with skips");
});

test("--retry-skipped 2: a cell skipped twice is shot on the second pass; records carry the pass", () => {
  const { dir, cfg } = flakyF1Game();
  const src = fs.readFileSync(path.join(dir, "tools/ui/layout-audit.mjs"), "utf8").replace('s === "garage" && run === 1', 's === "garage" && run <= 2');
  fs.writeFileSync(path.join(dir, "tools/ui/layout-audit.mjs"), src);
  const r = capture(dir, cfg, "--retry-skipped", "2");
  assert.equal(r.status, 0, r.stderr);
  const cap = JSON.parse(fs.readFileSync(path.join(dir, "out/capture.json"), "utf8"));
  assert.deepEqual(cap.retried.map((x) => [x.pass, x.outcome]), [[1, "skipped: page.click: Timeout 12000ms exceeded."], [2, "shot"]]);
  assert.equal(cap.layout_audit_exit, 0);
  const once = flakyF1Game();
  fs.writeFileSync(path.join(once.dir, "tools/ui/layout-audit.mjs"), fs.readFileSync(path.join(once.dir, "tools/ui/layout-audit.mjs"), "utf8").replace('s === "garage" && run === 1', 's === "garage" && run <= 2'));
  assert.equal(capture(once.dir, once.cfg).status, 6, "default is one retry pass: still skipped fails as partial");
});

// Nothing shot (exit 5) against every cell carried: `cut` maps a screen to the reason every pass skips it with.
function cutF1Game(cut) {
  const { dir, cfg } = flakyF1Game();
  const file = path.join(dir, "tools/ui/layout-audit.mjs"), src = fs.readFileSync(file, "utf8");
  const line = 'if (s === "garage" && run === 1) return { screen: s, viewport: "vp", shot: null, skipped: "page.click: Timeout 12000ms exceeded." };';
  assert.ok(src.includes(line));
  fs.writeFileSync(file, src.replace(line, `const cut = ${JSON.stringify(cut)}; if (cut[s]) return { screen: s, viewport: "vp", shot: null, skipped: cut[s] };`));
  const c = JSON.parse(fs.readFileSync(cfg, "utf8"));
  fs.writeFileSync(cfg, JSON.stringify({ ...c, carry_forward: { enabled: true, reasons: ["^watchdog: "], max_cells: 20, max_pct: 2 } }));
  return { dir, cfg };
}
const CUT = "watchdog: readiness reveal + freeze_scene (awaitPresent) (job deadline)";
const readCap = (dir) => JSON.parse(fs.readFileSync(path.join(dir, "out/capture.json"), "utf8"));

test("a part whose every cell was carried exits 0 (run 52734607011, desktop b1 and b2), and merge.mjs takes it", () => {
  const { dir, cfg } = cutF1Game({ title: CUT, garage: CUT });
  const r = capture(dir, cfg, "--carry-forward");
  assert.equal(r.status, 0, r.stderr);
  const cap = readCap(dir);
  assert.deepEqual([cap.shots, cap.skipped, cap.layout_audit_exit], [0, [], 0]);
  assert.deepEqual(cap.stale.map((s) => s.screen).sort(), ["garage", "title"]);
  // beside a part that shot: its cells stay stale, none is dropped; publish.py applies the cap to the sum
  const parts = path.join(dir, "parts"), a = path.join(parts, "capture-part-landscape-b1"), b = path.join(parts, "capture-part-landscape-b2");
  fs.cpSync(path.join(dir, "out"), a, { recursive: true });
  fs.mkdirSync(path.join(b, "images/default/landscape"), { recursive: true });
  fs.writeFileSync(path.join(b, "images/default/landscape/hub.png"), "png");
  fs.writeFileSync(path.join(b, "capture.json"), JSON.stringify({ ...cap, shots: 1, screens: ["hub"], stale: [], covered: { hub: ["default"] } }));
  const m = spawnSync(process.execPath, [path.join(ROOT, "scripts/publish/merge.mjs"), "--out", path.join(dir, "merged"), a, b], { encoding: "utf8" });
  assert.equal(m.status, 0, m.stderr);
  assert.doesNotMatch(m.stdout, /neither shot, stale nor declared/);
  const merged = JSON.parse(fs.readFileSync(path.join(dir, "merged/capture.json"), "utf8"));
  assert.deepEqual([merged.shots, merged.stale.length, merged.skipped, merged.layout_audit_exit], [1, 2, [], 0]);
});

test("nothing shot still exits 5 when a cell was not carried: another skip, too many cells, or no --carry-forward", () => {
  const mixed = cutF1Game({ title: CUT, garage: "recipe broken: no such button" });
  assert.equal(capture(mixed.dir, mixed.cfg, "--carry-forward").status, 5);
  assert.deepEqual([readCap(mixed.dir).stale, readCap(mixed.dir).skipped.length], [[], 2], "all or nothing");
  const all = cutF1Game({ title: CUT, garage: CUT });
  assert.equal(capture(all.dir, all.cfg).status, 5);
  const c = JSON.parse(fs.readFileSync(all.cfg, "utf8"));
  c.carry_forward.max_cells = 1;
  fs.writeFileSync(all.cfg, JSON.stringify(c));
  assert.equal(capture(all.dir, all.cfg, "--carry-forward").status, 5, "over the cap");
});
