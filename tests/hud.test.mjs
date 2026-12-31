// node --test tests/  — scripts/capture/hud.mjs (hud-mock adapter) and the hook's owner seed. No browser.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { planHud, hudArgs, normaliseHud, checkList, checkHudContract, screenId } from "../scripts/capture/hud.mjs";
import { checkContract } from "../scripts/capture/capture.mjs";
import { patchPlaywright, hudViewportSwaps, swapWindow, wrapContextOptions } from "../scripts/capture/hook.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const CFG = JSON.parse(fs.readFileSync(path.join(ROOT, "config/capture.json"), "utf8"));

test("config: the HUD covers shipped + all-on, both profiles, landscape, desktop and both iPad forms", () => {
  const h = CFG.hud;
  assert.deepEqual([...h.sets].sort(), ["all-on", "shipped"]);
  const slots = h.cells.map((c) => `${c.profile}/${c.form}`).sort();
  assert.deepEqual(slots, ["bryce/desktop", "bryce/ipadlandscape", "bryce/ipadportrait", "bryce/landscape",
    "default/desktop", "default/ipadlandscape", "default/ipadportrait", "default/landscape"]);
  assert.ok(h.owner_profiles.bryce, "the bryce HUD run seeds his settings");
  assert.ok(!h.owner_profiles.default, "the default HUD run boots fresh");
  for (const set of h.sets) for (const cam of h.cams)
    assert.ok(!(screenId(set, cam) in CFG.unstable), `${screenId(set, cam)} must stay in change detection`);
});

test("planHud makes one run per profile with every set x cam per device", () => {
  const runs = planHud(CFG.hud);
  assert.deepEqual(runs.map((r) => r.profile), ["default", "bryce"]);
  const n = CFG.hud.sets.length * CFG.hud.cams.length;
  for (const r of runs) assert.equal(r.expect.length, n * 4, "landscape, desktop, iPad portrait, iPad landscape");
  const bryce = runs.find((r) => r.profile === "bryce");
  assert.equal(bryce.ownerWindow, "standalone");
  assert.ok(bryce.expect.some((e) => e.id === "bryce-852x393-cockpit-shipped" && e.screen === "hudmock-shipped-cockpit" && e.form === "landscape"));
  assert.deepEqual(planHud(CFG.hud, { forms: ["desktop"], profiles: ["default"] }).map((r) => r.cells.map((c) => c.device)), [["desktop-1280x800"]]);
  assert.throws(() => planHud({ ...CFG.hud, cells: [CFG.hud.cells[0], CFG.hud.cells[0]] }), /twice/);
});

test("f1-game #15708 A6: bryce's desktop HUD cell is shot at his window; every other cell keeps its device's size", async () => {
  const [def, bryce] = planHud(CFG.hud, { profiles: ["default", "bryce"] });
  assert.equal(def.viewports, undefined);
  assert.deepEqual(bryce.viewports, { "desktop-1280x800": { width: 1728, height: 1117 } });
  const devices = { "desktop-1280x800": { w: 1280, h: 800 }, "ios-ipad-landscape": { w: 1194, h: 834 } };
  const swaps = hudViewportSwaps(bryce.viewports, devices);
  assert.throws(() => hudViewportSwaps({ gone: { width: 1, height: 1 } }, devices), /gone is not an f1-game HUD device/);
  const same = { vp: { width: 1194, height: 834 } };
  assert.equal(swapWindow(swaps, same, ["vp"]), same);

  const sizes = [], opts = [];
  const page = () => ({ evaluate: async () => {}, screenshot: async () => {}, goto: async () => {}, waitForFunction: async () => {}, setViewportSize: async (v) => { sizes.push(v); }, addInitScript: async () => {}, on() {} });
  const ctx = () => ({ addInitScript: async () => {}, newPage: async () => page() });
  const pw = { chromium: { launch: async () => ({ newContext: async (o) => { opts.push(o); return ctx(); } }) } };
  patchPlaywright(pw, { hudSwaps: swaps });
  const b = await pw.chromium.launch();
  const p = await (await b.newContext({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1 })).newPage();
  await p.setViewportSize({ width: 1280, height: 800 });
  await p.setViewportSize({ width: 1194, height: 834 });
  assert.deepEqual(opts[0].viewport, { width: 1728, height: 1117 });
  assert.equal(opts[0].deviceScaleFactor, 1);
  assert.deepEqual(sizes, [{ width: 1728, height: 1117 }, { width: 1194, height: 834 }]);
  assert.deepEqual(wrapContextOptions({}, { viewport: { width: 1280, height: 800 } }).viewport, { width: 1280, height: 800 });
});

test("hudArgs asks hud-mock for clean, uncached PNGs under artifacts/", () => {
  const [run] = planHud(CFG.hud, { profiles: ["default"] });
  const a = hudArgs(CFG.hud, run, "artifacts/archive-hud/default");
  assert.equal(a[0], "tools/shot/hud-mock.mjs");
  for (const f of ["--no-boxes", "--no-cache", "--format=png", "--json", "--out=artifacts/archive-hud/default"]) assert.ok(a.includes(f), f);
  assert.ok(a.includes("--devices=ios-iphone-landscape,desktop-1280x800,ios-ipad-landscape,ios-ipad-portrait"));
  // every flag the adapter passes is one the contract pins
  for (const f of a.slice(1)) assert.ok(CFG.hud.tool_contract.flags.includes(f.split("=")[0]), `${f} not in hud.tool_contract.flags`);
});

test("normaliseHud maps report rows to slots and keeps misses and page errors", () => {
  const hud = { sets: ["shipped"], cams: ["chase", "tv"], cells: [{ profile: "default", form: "desktop", device: "d" }] };
  const [run] = planHud(hud);
  const report = { cells: [
    { id: "d-chase-shipped", shot: "artifacts/x/d-chase-shipped.png", applyErrors: [], pageErrors: ["boom"] },
    { id: "other", shot: "artifacts/x/other.png" },
  ] };
  const n = normaliseHud(report, run);
  assert.deepEqual(n.shots, [{ screen: "hudmock-shipped-chase", profile: "default", form: "desktop", src: "artifacts/x/d-chase-shipped.png", cell: "d-chase-shipped" }]);
  assert.deepEqual(n.skipped.map((s) => s.screen), ["hudmock-shipped-tv"]);
  assert.deepEqual(n.errors, [{ screen: "hudmock-shipped-chase", profile: "default", form: "desktop", errors: ["boom"] }]);
  assert.equal(normaliseHud(null, run).skipped.length, 2, "no report = every cell skipped");
});

test("checkList fails loudly when hud-mock stops planning a cell", () => {
  const runs = planHud({ sets: ["shipped"], cams: ["chase"], cells: [{ profile: "default", form: "desktop", device: "d" }] });
  assert.deepEqual(checkList("d-chase-shipped\n[hud-mock] 1 cells\n", runs), []);
  assert.deepEqual(checkList("d-chase-all-on\n", runs), ["hud-mock --list no longer plans d-chase-shipped"]);
});

// A stand-in checkout: hud-mock.mjs whose --help lists `flags` and whose --list prints `list`.
function fakeCheckout(flags, list) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "fake-hud-"));
  fs.mkdirSync(path.join(dir, "tools/shot"), { recursive: true });
  fs.writeFileSync(path.join(dir, "tools/shot/hud-mock.mjs"), `const a = process.argv.slice(2);
if (a.includes("--help")) { console.log(${JSON.stringify(flags)}); process.exit(0); }
if (a.includes("--list")) { console.log(${JSON.stringify(list)}); process.exit(0); }
process.exit(9);
`);
  return dir;
}

test("checkHudContract: hud-mock flag drift and catalog drift both fail", () => {
  const hud = { sets: ["shipped"], cams: ["chase"], cells: [{ profile: "default", form: "desktop", device: "d" }],
    tool_contract: { files: ["tools/shot/hud-mock.mjs"], flags: ["--devices", "--no-boxes"] } };
  const runs = planHud(hud);
  assert.deepEqual(checkHudContract(fakeCheckout("--devices --no-boxes", "d-chase-shipped"), hud, runs, checkContract), []);
  assert.deepEqual(checkHudContract(fakeCheckout("--devices --boxes", "d-chase-shipped"), hud, runs, checkContract),
    ["hud-mock --help no longer lists --no-boxes"]);
  assert.deepEqual(checkHudContract(fakeCheckout("--devices --no-boxes", "d-chase-all-on"), hud, runs, checkContract),
    ["hud-mock --list no longer plans d-chase-shipped"]);
  const gone = fs.mkdtempSync(path.join(os.tmpdir(), "no-hud-"));
  assert.equal(checkHudContract(gone, hud, runs, checkContract)[0], "missing file tools/shot/hud-mock.mjs");
});

test("hook: an owner seed reaches every context after the determinism script", async () => {
  const scripts = [];
  const browser = { async newContext() { return { async addInitScript(fn, arg) { scripts.push([fn.name, arg]); }, async newPage() { return {}; } }; } };
  const pw = { chromium: { async launch() { return browser; } } };
  const seed = { fn: function seedStoreInPage() {}, entries: { "apex26.uiScale": "70" } };
  patchPlaywright(pw, { seed: 1, ownerSeed: seed });
  await (await pw.chromium.launch()).newContext({});
  assert.deepEqual(scripts.map(([n]) => n), ["pageDeterminism", "seedStoreInPage"]);
  assert.deepEqual(scripts[1][1], { "apex26.uiScale": "70" });
});

test("stability.py fails an empty compare and names unstable screens that held still", { skip: spawnSync("python3", ["-c", "import PIL, numpy"]).status !== 0 && "needs Pillow + numpy" }, () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "stab-"));
  const stab = path.join(ROOT, "scripts/capture/stability.py");
  const empty = spawnSync("python3", [stab, path.join(dir, "a"), path.join(dir, "b")], { encoding: "utf8" });
  assert.equal(empty.status, 1, empty.stdout);
  assert.match(empty.stdout, /nothing compared/);
  const mk = `import os, sys
from PIL import Image
for run in "ab":
    for screen, px in (("steady", 0), ("wobbly", 0 if run == "a" else 255)):
        d = os.path.join(sys.argv[1], run, "images", "default", "desktop"); os.makedirs(d, exist_ok=True)
        Image.new("RGB", (4, 4), (px, px, px)).save(os.path.join(d, screen + ".png"))
`;
  assert.equal(spawnSync("python3", ["-c", mk, dir]).status, 0);
  const cfg = path.join(dir, "cfg.json");
  fs.writeFileSync(cfg, JSON.stringify({ unstable: { steady: "x", wobbly: "x" } }));
  const r = spawnSync("python3", [stab, path.join(dir, "a"), path.join(dir, "b"), "--config", cfg, "--json", path.join(dir, "r.json")], { encoding: "utf8" });
  assert.equal(r.status, 0, r.stdout);
  const rep = JSON.parse(fs.readFileSync(path.join(dir, "r.json"), "utf8"));
  assert.deepEqual(rep.unstable_but_stable, ["steady"]);
  assert.equal(rep.screens.wobbly.stable, false);
});
