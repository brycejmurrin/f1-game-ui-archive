// node --test tests/  — pure-function tests for scripts/capture (no browser, no f1-game checkout).
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { parseArgs, checkContract, parseScreenList, normalise, areaFor, checkManifest, selectCells, hookConfig, runFailure, runnerImage, selectScreens, previousSnapshot, pairForms, readCompareData, selectHud, hudScreenIds, retryPlan, mergeRetry } from "../scripts/capture/capture.mjs";
import { pageDeterminism, patchPlaywright, patchPage, wrapContextOptions, callLogNote, settleAfterReset, fontsSettled } from "../scripts/capture/hook.mjs";
import vm from "node:vm";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

test("parseArgs takes both --k v and --k=v", () => {
  const o = parseArgs(["--f1-game", "/x", "--out=/y", "--screens", "title,settings", "--jobs=3"]);
  assert.equal(o.f1Game, "/x");
  assert.equal(o.out, "/y");
  assert.equal(o.screens, "title,settings");
  assert.equal(o.jobs, 3);
  assert.throws(() => parseArgs(["--nope"]), /unknown flag/);
});

test("parseScreenList reads layout-audit --list", () => {
  const txt = "\nscreens: title, select, garage\n\nviewports:\n  a  b\n";
  assert.deepEqual(parseScreenList(txt), ["title", "select", "garage"]);
  assert.deepEqual(parseScreenList("nothing"), []);
});

test("checkContract reports missing files, flags and exports", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "contract-"));
  fs.mkdirSync(path.join(dir, "tools/ui"), { recursive: true });
  fs.writeFileSync(path.join(dir, "tools/ui/menu-screens.mjs"), "export const SCREENS = [];\nexport async function seedOwnerProfile() {}\n");
  const contract = {
    files: ["tools/ui/menu-screens.mjs", "tools/ui/layout-audit.mjs"],
    flags: ["--gallery", "--out="],
    exports: { "tools/ui/menu-screens.mjs": ["SCREENS", "VIEWPORTS", "seedOwnerProfile"] },
  };
  const bad = checkContract(dir, contract, "  --gallery   fast PNG\n");
  assert.deepEqual(bad.sort(), [
    "layout-audit --help no longer lists --out=",
    "missing file tools/ui/layout-audit.mjs",
    "tools/ui/menu-screens.mjs no longer exports VIEWPORTS",
  ]);
  assert.deepEqual(checkContract(dir, { files: ["tools/ui/menu-screens.mjs"] }, ""), []);
});

test("f1-game #15708 A6: bryce/desktop is his own computer's window, big enough that the game picks UI SIZE 115%", () => {
  const cfg = JSON.parse(fs.readFileSync(new URL("../config/capture.json", import.meta.url), "utf8"));
  const cell = cfg.cells.filter((c) => c.profile === "bryce" && c.form === "desktop");
  assert.equal(cell.length, 1, "the size is replaced, no cell is added");
  const { context } = cfg.extra_viewports.find((v) => v.name === cell[0].viewport);
  assert.deepEqual(context.viewport, { width: 1728, height: 1117 });
  assert.equal(context.deviceScaleFactor, 1);
  assert.ok(!context.hasTouch && !context.isMobile, "a mouse window: f1-game css/tokens.css raises --ui-scale only for pointer: fine");
});

test("normalise maps viewports to archive slots and keeps skips", () => {
  const cells = [
    { profile: "default", form: "landscape", viewport: "ios-iphone-landscape" },
    { profile: "bryce", form: "desktop", viewport: "archive-bryce-desktop-1728x1117" },
  ];
  const manifest = { cells: [
    { screen: "title", viewport: "ios-iphone-landscape", shot: "shots/a.png", skipped: null },
    { screen: "garage", viewport: "archive-bryce-desktop-1728x1117", shot: null, skipped: "Timeout" },
    { screen: "title", viewport: "not-ours", shot: "shots/b.png", skipped: null },
  ] };
  const { shots, skipped } = normalise(manifest, cells);
  assert.deepEqual(shots, [{ screen: "title", profile: "default", form: "landscape", src: "shots/a.png" }]);
  assert.deepEqual(skipped, [{ screen: "garage", profile: "bryce", form: "desktop", reason: "Timeout" }]);
});

test("areaFor buckets screen ids along the title's destination groups (issue #75 section 3)", () => {
  const cases = {
    title: "Main Menus", settingsdisplay: "Settings & Utilities", garagelivery: "Garage", hudtouch: "In-Race / Post-Race",
    vsfriend: "Play", select: "Play", "season-setup": "Play", trackdetail: "Play", quali: "Play", racesettings: "Play", duelpicker: "Play",
    loading: "In-Race / Post-Race", customize: "Garage", teampicker: "Garage", lightingtuner: "Create", cameratuner: "Create",
    flybyeditor: "Create", lightingtunerfly: "Create", photocontrols: "Create", photostudio: "Create", trackdesigner: "Create",
    datalive: "Watch & Explore", careerhub: "Career", spotify: "Settings & Utilities", bench: "Settings & Utilities",
    howtoplay: "Settings & Utilities", standings: "In-Race / Post-Race", "hudmock-shipped-tv": "In-Race / Post-Race",
  };
  for (const [id, area] of Object.entries(cases)) assert.equal(areaFor(id), area, id);
});

test("pageDeterminism fixes the clock and seeds Math.random", () => {
  const saved = { Date: globalThis.Date, random: Math.random };
  try {
    delete globalThis.__archiveDeterminism;
    pageDeterminism({ t0: Date.UTC(2026, 11, 18), seed: 26, freeze: false });
    assert.ok(Math.abs(Date.now() - Date.UTC(2026, 11, 18)) < 5000);
    assert.equal(new Date(0).getTime(), 0, "explicit dates are untouched");
    const a = [Math.random(), Math.random()];
    delete globalThis.__archiveDeterminism;
    pageDeterminism({ seed: 26, freeze: false });
    assert.deepEqual([Math.random(), Math.random()], a);
  } finally {
    globalThis.Date = saved.Date;
    Math.random = saved.random;
    delete globalThis.__archiveDeterminism;
  }
});

// A Page stub: records evaluate()d function names and screenshot options.
function fakePage(seen = {}) {
  seen.calls ??= [];
  return {
    async evaluate(fn) { seen.calls.push(typeof fn === "function" ? fn.name || "anon" : String(fn)); },
    async screenshot(o) { seen.calls.push(["screenshot", o]); },
    async close() {},
  };
}

// A Playwright BrowserType stub: records what reaches each Browser/Context. No browser starts.
function fakePlaywright() {
  const seen = { initScripts: 0, contextOpts: [] };
  const browser = () => ({
    async newContext(opts) {
      seen.contextOpts.push(opts);
      return { async addInitScript() { seen.initScripts++; }, async newPage() { return fakePage(seen); }, async close() {} };
    },
    async newPage(opts) { return (await this.newContext(opts)).newPage(); },
    async close() {},
  });
  const type = {
    async launch() { return browser(); },
    async launchPersistentContext() { return (await browser().newContext({})); },
    async launchServer() { return { wsEndpoint: () => "ws://127.0.0.1:1/x", async close() {} }; },
    async connect() { return browser(); },
  };
  return { pw: { chromium: type }, seen };
}

test("patchPlaywright applies determinism on f1-game's launchServer + connect path (harness.mjs launchChromium)", async () => {
  const { pw, seen } = fakePlaywright();
  patchPlaywright(pw, { reducedMotion: true, fixedTimeMs: 1, seed: 26, freezeAnimations: true });
  const owner = await pw.chromium.launchServer({ host: "127.0.0.1" });
  const browser = await pw.chromium.connect(owner.wsEndpoint(), { timeout: 30000 });
  await browser.newContext({ viewport: { width: 852, height: 393 } });
  await browser.newPage();
  assert.equal(seen.initScripts, 2, "every context made through a connected browser gets the init script");
  assert.deepEqual(seen.contextOpts.map((o) => o.reducedMotion), ["reduce", "reduce"]);
  assert.deepEqual(seen.contextOpts[0].viewport, { width: 852, height: 393 }, "caller options survive");
});

test("patchPlaywright still covers launch()", async () => {
  const { pw, seen } = fakePlaywright();
  patchPlaywright(pw, { reducedMotion: false, seed: 1 });
  await (await pw.chromium.launch()).newContext();
  assert.equal(seen.initScripts, 1);
  assert.equal(seen.contextOpts[0].reducedMotion, undefined);
});

// A stand-in f1-game checkout whose layout-audit writes a manifest and then exits as told.
// opts: help/list = replacement source for that branch; cells = manifest cells override (JS expr).
function fakeF1Game(exitCode, opts = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "fake-f1-"));
  fs.mkdirSync(path.join(dir, "tools/ui"), { recursive: true });
  for (const f of ["menu-screens.mjs", "menu-readiness.mjs"])  // flow-map edges come from the catalog
    fs.copyFileSync(path.join(ROOT, "tests/fixtures/flow-catalog/tools/ui", f), path.join(dir, "tools/ui", f));
  fs.writeFileSync(path.join(dir, "tools/ui/layout-audit.mjs"), `
import fs from "node:fs"; import path from "node:path";
const a = process.argv.slice(2);
${opts.top || ""}
if (a.includes("--help")) { ${opts.help || 'console.log("--gallery --screens= --viewports= --jobs= --out= --list"); process.exit(0);'} }
if (a.includes("--list")) { ${opts.list || 'console.log("screens: title, garage"); process.exit(0);'} }
fs.writeFileSync(path.join(path.dirname(new URL(import.meta.url).pathname), "ran-gallery"), a.join(" "));
const out = a.find((x) => x.startsWith("--out=")).slice(6);
fs.mkdirSync(path.join(out, "shots"), { recursive: true });
fs.writeFileSync(path.join(out, "shots/t.png"), "png");
fs.writeFileSync(path.join(out, "manifest.json"), JSON.stringify({ build: "b", screens: [{ id: "title", name: "Title" }], cells: ${opts.cells || `[
  { screen: "title", viewport: "vp", shot: "shots/t.png", skipped: null },
  ${exitCode} ? { screen: "garage", viewport: "vp", shot: null, skipped: "Timeout" } : { screen: "garage", viewport: "vp", shot: "shots/t.png", skipped: null },
]`} }));
process.exit(${exitCode});
`);
  const cfg = path.join(dir, "capture-config.json");
  fs.writeFileSync(cfg, JSON.stringify({ cells: [{ profile: "default", form: "landscape", viewport: "vp" }], screens: "all",
    tool_contract: { files: ["tools/ui/layout-audit.mjs"], flags: ["--gallery"] } }));
  return { dir, cfg };
}

function runCapture(f1, cfg, out, ...extra) {
  return spawnSync(process.execPath, [path.join(ROOT, "scripts/capture/capture.mjs"), "--f1-game", f1, "--out", out,
    "--config", cfg, "--no-hook", "--sha", "a".repeat(40), ...extra], { encoding: "utf8" });
}
const ranGallery = (dir) => fs.existsSync(path.join(dir, "tools/ui/ran-gallery"));

test("capture fails closed when layout-audit reports a partial gallery (and still records what ran)", () => {
  const { dir, cfg } = fakeF1Game(1);
  const out = path.join(dir, "out");
  const r = runCapture(dir, cfg, out);
  assert.notEqual(r.status, 0, `a partial capture must not exit 0:\n${r.stderr}`);
  const cap = JSON.parse(fs.readFileSync(path.join(out, "capture.json"), "utf8"));
  assert.equal(cap.layout_audit_exit, 1);
  assert.equal(cap.skipped.length, 1);
});

test("capture exits 0 on a complete gallery", () => {
  const { dir, cfg } = fakeF1Game(0);
  const r = runCapture(dir, cfg, path.join(dir, "out"));
  assert.equal(r.status, 0, r.stderr);
  const flow = JSON.parse(fs.readFileSync(path.join(dir, "out/ui-flow-map.json"), "utf8"));
  assert.deepEqual(flow.edges.map((e) => [e.from, e.to, e.kind]), [["title", "garage", "nav"]], "edges from the catalog's open() routes");
});

test("capture fails loudly when the checkout has no screen catalog to derive edges from", () => {
  const { dir, cfg } = fakeF1Game(0);
  fs.rmSync(path.join(dir, "tools/ui/menu-screens.mjs"));
  const r = runCapture(dir, cfg, path.join(dir, "out"));
  assert.equal(r.status, 3);
  assert.match(r.stderr, /tool contract changed:[\s\S]*flow-map edges/);
});

// ---- selective re-capture (#5 §5) ----
const H = (c) => c.repeat(64);
const SRC = (c) => ({ default: `../../../assets/${H(c)}.webp`, bryce: `../../../assets/${H(c)}.webp`,
  defaultThumb: `../../../assets/${H(c)}.webp`, bryceThumb: `../../../assets/${H(c)}.webp` });
/** A site/ with one previous snapshot whose compare page holds pairs for `screens` x `forms`. */
function fakeSite(screens, forms, { missing = [], src = SRC } = {}) {
  const site = fs.mkdtempSync(path.join(os.tmpdir(), "sel-site-"));
  const sid = "2026-12-18-aaaaaaaaaa";
  const comp = path.join(site, "snapshots", sid, "compare");
  fs.mkdirSync(comp, { recursive: true });
  fs.mkdirSync(path.join(site, "assets"));
  const pairs = [];
  screens.forEach((s, i) => {
    const c = "0123456789abcdef"[i % 16];
    if (!missing.includes(s)) fs.writeFileSync(path.join(site, "assets", `${H(c)}.webp`), "x");
    for (const f of forms) pairs.push({ id: `${s}__${f}`, screen: s, viewport: f, src: src(c) });
  });
  fs.writeFileSync(path.join(comp, "index.html"), `<html><script id="apex-data" type="application/json">${JSON.stringify({ pairs, singles: [] })}</script></html>`);
  const state = path.join(site, "last-capture.json");
  fs.writeFileSync(state, JSON.stringify({ snapshot_id: sid }));
  return { site, state, sid };
}
const CAT = ["title", "settings", "garage", "hud"];
const FORMS = ["landscape", "desktop"];

test("pairForms keeps forms with both profiles; readCompareData parses the page", () => {
  assert.deepEqual(pairForms([{ profile: "default", form: "landscape" }, { profile: "bryce", form: "landscape" }, { profile: "default", form: "portrait" }]), ["landscape"]);
  assert.equal(readCompareData("<html></html>"), null);
});

test("selective plan: shoots the plan's screens, reuses the rest from the previous snapshot's assets", () => {
  const f = fakeSite(CAT, FORMS);
  const prev = previousSnapshot(f.site, f.state);
  assert.equal(prev.sid, f.sid);
  const r = selectScreens({ catalog: CAT, plan: { mode: "some", screens: ["garage"] }, prev, forms: FORMS });
  assert.equal(r.mode, "selective");
  assert.deepEqual(r.shoot, ["garage"]);
  assert.deepEqual(r.reuse, ["title", "settings", "hud"]);
  assert.deepEqual(r.fallback, {});
  // mode none (no screen owns the change): nothing to shoot, everything reused
  const n = selectScreens({ catalog: CAT, plan: { mode: "none", screens: [] }, prev, forms: FORMS });
  assert.deepEqual([n.mode, n.shoot, n.reuse.length], ["selective", [], 4]);
});

test("full plan (shared file / daily safety net), no plan or no previous snapshot shoots everything", () => {
  const f = fakeSite(CAT, FORMS);
  const prev = previousSnapshot(f.site, f.state);
  for (const plan of [{ mode: "all", screens: CAT, full: true }, { mode: "all", screens: CAT }, null]) {
    const r = selectScreens({ catalog: CAT, plan, prev, forms: FORMS });
    assert.deepEqual([r.mode, r.shoot, r.reuse], ["full", CAT, []], JSON.stringify(plan));
  }
  const r = selectScreens({ catalog: CAT, plan: { mode: "some", screens: ["hud"] }, prev: null, forms: FORMS });
  assert.equal(r.mode, "full");
  assert.match(r.fallback.title, /no previous snapshot/);
  assert.equal(previousSnapshot(f.site, path.join(f.site, "nope.json")), null);
});

test("a missing previous asset, form or non-store image falls back to a re-shoot", () => {
  const f = fakeSite(CAT, FORMS, { missing: ["settings"] });
  const prev = previousSnapshot(f.site, f.state);
  const r = selectScreens({ catalog: [...CAT, "newscreen"], plan: { mode: "some", screens: ["garage"] }, prev, forms: FORMS });
  assert.deepEqual(r.shoot, ["settings", "garage", "newscreen"]);
  assert.deepEqual(r.reuse, ["title", "hud"]);
  assert.match(r.fallback.settings, /asset .* missing/);
  assert.match(r.fallback.newscreen, /no landscape pair/);
  // portrait added to the cells since the previous snapshot: no portrait pair to reuse
  const p = selectScreens({ catalog: CAT, plan: { mode: "some", screens: [] }, prev, forms: [...FORMS, "portrait"] });
  assert.equal(p.mode, "full");
  assert.match(p.fallback.title, /no portrait pair/);
  // a manual snapshot's compare/web/ image cannot be carried into a new snapshot dir
  const w = fakeSite(CAT, FORMS, { src: () => ({ default: "web/default/landscape/x.webp" }) });
  const rw = selectScreens({ catalog: CAT, plan: { mode: "some", screens: [] }, prev: previousSnapshot(w.site, w.state), forms: FORMS });
  assert.match(rw.fallback.title, /not in the asset store/);
});

test("parseArgs takes --plan/--site/--state", () => {
  const o = parseArgs(["--f1-game", "/x", "--plan", "/p.json", "--site=/s", "--state", "/st.json"]);
  assert.deepEqual([o.plan, o.site, o.state], ["/p.json", "/s", "/st.json"]);
});

test("race HUD under a plan: reused as a whole, re-shot as a whole", () => {
  const hud = { sets: ["shipped"], cams: ["cockpit", "tv"] };
  const ids = hudScreenIds(hud);
  assert.deepEqual(ids, ["hudmock-shipped-cockpit", "hudmock-shipped-tv"]);
  const f = fakeSite(ids, FORMS);
  const prev = previousSnapshot(f.site, f.state);
  assert.deepEqual(selectHud({ hud, plan: { mode: "some", screens: ["garage"] }, prev, forms: FORMS }), { shoot: [], reuse: ids, fallback: {} });
  for (const plan of [{ mode: "some", screens: ["hudtouch"] }, { mode: "all", full: true, screens: [] }, null]) {
    assert.deepEqual(selectHud({ hud, plan, prev, forms: FORMS }).shoot, ids, JSON.stringify(plan));
  }
  const g = fakeSite(ids, FORMS, { missing: ["hudmock-shipped-tv"] });
  const r = selectHud({ hud, plan: { mode: "some", screens: [] }, prev: previousSnapshot(g.site, g.state), forms: FORMS });
  assert.deepEqual([r.shoot, r.reuse], [ids, []]);
  assert.match(r.fallback["hudmock-shipped-tv"], /missing/);
});

// ---- #34: a crashed layout-audit is "could not run", not "contract changed" / "not in catalog"

test("capture: layout-audit --help crashing is exit 7 with the stack, not a contract change", () => {
  const { dir, cfg } = fakeF1Game(0, { top: 'throw new Error("boom: Cannot find package playwright");' });
  const r = spawnSync(process.execPath, [path.join(ROOT, "scripts/capture/capture.mjs"), "--f1-game", dir, "--config", cfg, "--contract-only"], { encoding: "utf8" });
  assert.equal(r.status, 7, r.stderr);
  assert.match(r.stderr, /boom: Cannot find package playwright/);
  assert.match(r.stderr, /could not run/);
  assert.doesNotMatch(r.stderr, /no longer lists|contract changed/);
});

test("capture: layout-audit --list failing is exit 7, not 'not in this SHA's catalog'", () => {
  const { dir, cfg } = fakeF1Game(0, { list: 'console.error("list exploded"); process.exit(1);' });
  const r = runCapture(dir, cfg, path.join(dir, "out"));
  assert.equal(r.status, 7, r.stderr);
  assert.match(r.stderr, /list exploded/);
  assert.doesNotMatch(r.stderr, /not in this SHA's catalog/);
  const r2 = runCapture(...Object.values(fakeF1Game(0, { list: 'console.log("weird"); process.exit(0);' })), "/tmp/unused-out");
  assert.equal(r2.status, 7, r2.stderr);
  assert.match(r2.stderr, /no "screens:" line/);
});

test("runFailure: ok runs are null; failures carry status and output tail", () => {
  assert.equal(runFailure("x", { status: 0, stdout: "", stderr: "" }), null);
  const m = runFailure("x", { status: 1, stdout: "", stderr: Array.from({ length: 30 }, (_, i) => `l${i}`).join("\n") });
  assert.match(m, /exited 1/);
  assert.match(m, /l29/);
  assert.doesNotMatch(m, /\bl5\b/, "only the tail");
  assert.match(runFailure("x", { error: new Error("ENOENT"), status: null }), /failed to start: ENOENT/);
});

// ---- #36: timezone, locale and a constant clock

test("hookConfig pins timezone, locale and a constant instant (commit time only when asked)", () => {
  const det = { fixed_time: 1767297600000, seed: 26, reduced_motion: true, freeze_animations: true, timezone_id: "America/Los_Angeles", locale: "en-US" };
  const h = hookConfig(det, { f1Game: "/f", commitTime: 5 });
  assert.equal(h.fixedTimeMs, 1767297600000, "commit time is ignored for a constant fixed_time");
  assert.equal(h.timezoneId, "America/Los_Angeles");
  assert.equal(h.locale, "en-US");
  assert.equal(hookConfig({ fixed_time: "commit" }, { commitTime: 5 }).fixedTimeMs, 5);
  const cfg = JSON.parse(fs.readFileSync(path.join(ROOT, "config/capture.json"), "utf8"));
  assert.equal(typeof cfg.determinism.fixed_time, "number", "archive config uses a constant instant");
  assert.ok(cfg.determinism.timezone_id && cfg.determinism.locale);
});

test("patchPlaywright: every context gets the configured timezoneId and locale", async () => {
  const { pw, seen } = fakePlaywright();
  patchPlaywright(pw, { reducedMotion: true, timezoneId: "America/Los_Angeles", locale: "en-US" });
  const b = await pw.chromium.launch();
  await b.newContext({ viewport: { width: 1, height: 1 }, locale: "de-DE" });
  await b.newPage();
  for (const o of seen.contextOpts) {
    assert.equal(o.timezoneId, "America/Los_Angeles");
    assert.equal(o.locale, "en-US", "the archive's locale wins over a caller's");
  }
  assert.deepEqual(wrapContextOptions({}, { a: 1 }), { a: 1 }, "nothing pinned when unconfigured");
});

test("runnerImage records ImageOS/ImageVersion when present", () => {
  assert.equal(runnerImage({}), null);
  assert.deepEqual(runnerImage({ ImageOS: "ubuntu24", ImageVersion: "20261215.1" }), { os: "ubuntu24", version: "20261215.1" });
});

// ---- #38: per-screen reseed, fonts.ready, WAAPI frozen

test("pageDeterminism: __archiveReseed restarts Math.random and the clock", () => {
  const ctx = vm.createContext({ Math: Object.create(Math), Date });
  ctx.globalThis = ctx;
  vm.runInContext(`(${pageDeterminism})({ seed: 26, t0: 1767297600000, freeze: false })`, ctx);
  const first = vm.runInContext("[Math.random(), Math.random(), Math.random(), Math.random(), Math.random()]", ctx);
  vm.runInContext("for (let i = 0; i < 17; i++) Math.random()", ctx);
  assert.equal(vm.runInContext("__archiveReseed()", ctx), 2);
  assert.deepEqual(vm.runInContext("[Math.random(), Math.random(), Math.random(), Math.random(), Math.random()]", ctx), first);
  assert.ok(Math.abs(vm.runInContext("Date.now()", ctx) - 1767297600000) < 1000, "clock back at t0");
});

test("patchPage: resetOverlays (screen start) reseeds first; screenshots settle and disable animations", async () => {
  const seen = {};
  const page = patchPage({ freezeAnimations: true }, fakePage(seen));
  await page.evaluate(function resetOverlays() {});
  await page.evaluate(function other() {});
  await page.screenshot({ path: "x.png", timeout: 5 });
  assert.equal(seen.calls[1], "resetOverlays");
  assert.notEqual(seen.calls[0], "resetOverlays", "a reseed evaluate runs before resetOverlays");
  assert.equal(seen.calls[2], "other", "other evaluates are not reseeded");
  assert.equal(seen.calls[3], "fontsSettled");
  assert.equal(seen.calls[4], "settleForShot");
  assert.deepEqual(seen.calls[5], ["screenshot", { animations: "disabled", caret: "hide", path: "x.png", timeout: 5 }]);
  assert.equal(patchPage({}, page), page, "idempotent");
});

test("patchPlaywright: pages from a patched context are patched", async () => {
  const { pw, seen } = fakePlaywright();
  patchPlaywright(pw, { freezeAnimations: true, seed: 1 });
  const ctx = await (await pw.chromium.launch()).newContext({});
  const page = await ctx.newPage();
  await page.evaluate(function resetOverlays() {});
  assert.equal(seen.calls.length, 2, "reseed + resetOverlays");
});

test("config contract names ui-reset's resetOverlays, the hook's per-screen anchor", () => {
  const cfg = JSON.parse(fs.readFileSync(path.join(ROOT, "config/capture.json"), "utf8"));
  assert.deepEqual(cfg.tool_contract.exports["tools/ui/ui-reset.mjs"], ["resetOverlays"]);
});

// ---- #41: small fixes

test("capture: empty --screens captures nothing and never spawns the gallery", () => {
  const { dir, cfg } = fakeF1Game(0);
  for (const flag of [["--screens="], ["--screens", ""], ["--screens", " "]]) {
    const out = path.join(dir, "out-empty");
    const r = runCapture(dir, cfg, out, ...flag);
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stderr, /nothing to capture/);
    assert.ok(!ranGallery(dir), `gallery ran for ${JSON.stringify(flag)}`);
    assert.ok(!fs.existsSync(path.join(out, "capture.json")));
  }
  assert.equal(parseArgs(["--screens="]).screens, "");
});

test("selectCells: a --forms/--profiles typo throws before anything runs", () => {
  const cells = [{ profile: "default", form: "landscape" }, { profile: "bryce", form: "desktop" }];
  assert.equal(selectCells(cells, { forms: ["desktop"] }).length, 1);
  assert.throws(() => selectCells(cells, { forms: ["lanscape"] }), /no cells match --forms lanscape.*default\/landscape/);
  const { dir, cfg } = fakeF1Game(0);
  const r = runCapture(dir, cfg, path.join(dir, "out"), "--forms", "lanscape");
  assert.equal(r.status, 2, r.stderr);
  assert.ok(!ranGallery(dir));
});

test("capture: --sha that is not the checkout HEAD is refused (both SHAs named)", () => {
  const { dir, cfg } = fakeF1Game(0);
  const g = (...a) => spawnSync("git", ["-C", dir, ...a], { encoding: "utf8" });
  g("init", "-q"); g("-c", "user.email=t@t", "-c", "user.name=t", "commit", "-q", "--allow-empty", "-m", "x");
  const head = g("rev-parse", "HEAD").stdout.trim();
  const r = spawnSync(process.execPath, [path.join(ROOT, "scripts/capture/capture.mjs"), "--f1-game", dir, "--config", cfg, "--contract-only", "--sha", "deadbeef"], { encoding: "utf8" });
  assert.equal(r.status, 2, r.stderr);
  assert.match(r.stderr, /deadbeef/);
  assert.ok(r.stderr.includes(head));
  const ok = spawnSync(process.execPath, [path.join(ROOT, "scripts/capture/capture.mjs"), "--f1-game", dir, "--config", cfg, "--contract-only", "--sha", head.slice(0, 10)], { encoding: "utf8" });
  assert.equal(ok.status, 0, ok.stderr);
});

test("config contract lists --force (capture passes it) and the manifest keys normalise reads", () => {
  const cfg = JSON.parse(fs.readFileSync(path.join(ROOT, "config/capture.json"), "utf8"));
  assert.ok(cfg.tool_contract.flags.includes("--force"));
  assert.deepEqual(cfg.tool_contract.manifest_cell_keys.sort(), ["screen", "shot", "skipped", "viewport"]);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "contract-"));
  assert.deepEqual(checkContract(dir, { flags: ["--force"] }, "--gallery"), ["layout-audit --help no longer lists --force"]);
});

test("checkManifest: renamed manifest keys are contract errors", () => {
  const contract = { manifest_keys: ["cells", "screens"], manifest_cell_keys: ["screen", "viewport", "shot", "skipped"] };
  assert.deepEqual(checkManifest({ screens: [], cells: [{ screen: "a", viewport: "v", shot: "s", skipped: null }] }, contract), []);
  assert.deepEqual(checkManifest({ screens: [], cells: [{ screen: "a", viewport: "v", png: "s", skipped: null }] }, contract),
    ["layout-audit manifest cells no longer have shot"]);
  assert.deepEqual(checkManifest({ rows: [] }, contract), ["layout-audit manifest no longer has cells", "layout-audit manifest no longer has screens"]);
});

test("capture: a manifest with renamed cell keys exits 3, not N skips", () => {
  const { dir, cfg } = fakeF1Game(0, { cells: '[{ screen: "title", viewport: "vp", png: "shots/t.png", skipped: null }]' });
  const c = JSON.parse(fs.readFileSync(cfg, "utf8"));
  c.tool_contract.manifest_cell_keys = ["screen", "viewport", "shot", "skipped"];
  fs.writeFileSync(cfg, JSON.stringify(c));
  const r = runCapture(dir, cfg, path.join(dir, "out"), "--screens", "title");
  assert.equal(r.status, 3, r.stderr);
  assert.match(r.stderr, /no longer have shot/);
});

test("normalise: every screen x cell missing from the manifest is a skip (shots + skipped == screens x cells)", () => {
  const cells = [{ profile: "default", form: "landscape", viewport: "a" }, { profile: "bryce", form: "desktop", viewport: "b" }];
  const manifest = { cells: [{ screen: "title", viewport: "a", shot: "t.png", skipped: null }] };
  const { shots, skipped } = normalise(manifest, cells, ["title", "garage"]);
  assert.equal(shots.length + skipped.length, 4);
  assert.ok(skipped.every((s) => s.reason === "not in manifest"));
});

test("capture: a manifest missing a cell fails as partial (exit 6)", () => {
  const { dir, cfg } = fakeF1Game(0, { cells: '[{ screen: "title", viewport: "vp", shot: "shots/t.png", skipped: null }]' });
  const r = runCapture(dir, cfg, path.join(dir, "out"), "--screens", "title,garage");
  assert.equal(r.status, 6, r.stderr);
  const cap = JSON.parse(fs.readFileSync(path.join(dir, "out/capture.json"), "utf8"));
  assert.deepEqual(cap.skipped, [{ screen: "garage", profile: "default", form: "landscape", reason: "not in manifest", first_reason: "not in manifest" }]);
  assert.deepEqual(cap.retried, [{ pass: 1, screen: "garage", profile: "default", form: "landscape", first: "not in manifest", outcome: "skipped: not in manifest" }]);
});

// layout-audit that skips garage on its first gallery run only (a slow-runner timeout), exiting 1 as it does on a skip.
const FLAKY_ONCE = `(() => {
  const f = path.join(path.dirname(new URL(import.meta.url).pathname), "gallery-runs");
  const n = fs.existsSync(f) ? Number(fs.readFileSync(f, "utf8")) : 0;
  fs.writeFileSync(f, String(n + 1));
  globalThis.__code = n ? 0 : 1;
  const title = { screen: "title", viewport: "vp", shot: "shots/t.png", skipped: null };
  const garage = n ? { screen: "garage", viewport: "vp", shot: "shots/t.png", skipped: null } : { screen: "garage", viewport: "vp", shot: null, skipped: "page.click: Timeout 12000ms exceeded." };
  return a.some((x) => x === "--screens=garage") ? [garage] : [title, garage];
})()`;

test("capture: a skipped cell is retried once, alone, and a shot on retry completes the capture", () => {
  const { dir, cfg } = fakeF1Game("globalThis.__code", { cells: FLAKY_ONCE });
  const out = path.join(dir, "out");
  const r = runCapture(dir, cfg, out);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stderr, /retry 1: re-shooting 1 skipped cell\(s\) alone, one viewport at a time: vp \[garage\]/);
  assert.match(fs.readFileSync(path.join(dir, "tools/ui/ran-gallery"), "utf8"), /--screens=garage --viewports=vp --jobs=1/, "retry shoots only the skipped cell, serially");
  const cap = JSON.parse(fs.readFileSync(path.join(out, "capture.json"), "utf8"));
  assert.equal(cap.shots, 2);
  assert.deepEqual(cap.skipped, []);
  assert.equal(cap.layout_audit_exit, 0, "publish.py gates on this: the retry recovered every skip");
  assert.equal(cap.layout_audit_first_exit, 1);
  assert.deepEqual(cap.retried, [{ pass: 1, screen: "garage", profile: "default", form: "landscape", first: "page.click: Timeout 12000ms exceeded.", outcome: "shot" }]);
  assert.ok(fs.existsSync(path.join(out, "images/default/landscape/garage.png")));
});

test("capture --no-retry leaves a skipped cell skipped (exit 6)", () => {
  const { dir, cfg } = fakeF1Game("globalThis.__code", { cells: FLAKY_ONCE });
  const r = runCapture(dir, cfg, path.join(dir, "out"), "--no-retry");
  assert.equal(r.status, 6, r.stderr);
  assert.doesNotMatch(r.stderr, /retry 1/);
});

test("retryPlan groups skipped cells by viewport; mergeRetry swaps shots in and keeps both reasons", () => {
  const cells = [{ profile: "default", form: "desktop", viewport: "d" }, { profile: "bryce", form: "desktop", viewport: "b" }];
  const sk = (screen, profile, reason = "Timeout") => ({ screen, profile, form: "desktop", reason });
  const skipped = [sk("a", "default"), sk("b", "default"), sk("a", "bryce"), sk("a", "default")];
  assert.deepEqual(retryPlan(skipped, cells), [{ viewport: "d", screens: ["a", "b"] }, { viewport: "b", screens: ["a"] }]);
  assert.deepEqual(retryPlan([sk("a", "nobody")], cells), [], "a skip outside the selected cells is not retried");
  const first = { shots: [{ screen: "t", profile: "default", form: "desktop", src: "shots/t.png" }], skipped: [sk("a", "default"), sk("a", "bryce")] };
  const m = mergeRetry(first, { shots: [{ screen: "a", profile: "default", form: "desktop", src: "/r/shots/a.png" }], skipped: [sk("a", "bryce", "boom")] });
  assert.deepEqual(m.shots.map((s) => s.src), ["shots/t.png", "/r/shots/a.png"]);
  assert.deepEqual(m.skipped, [{ ...sk("a", "bryce", "boom"), first_reason: "Timeout" }]);
  assert.deepEqual(m.retried.map((r) => r.outcome), ["shot", "skipped: boom"]);
  assert.equal(first.shots.length, 1, "first pass not mutated");
});

test("callLogNote keeps the first line and the tail of Playwright's call log", () => {
  const e = new Error("page.click: Timeout 12000ms exceeded.\nCall log:\n  - waiting for locator('#mb-settings')\n  - <div id=\"photo-studio\"> intercepts pointer events\n");
  const n = callLogNote("click", "#mb-settings", e);
  assert.match(n, /^archive hook: click\(#mb-settings\) timed out\n  page\.click: Timeout 12000ms exceeded\./);
  assert.match(n, /photo-studio.*intercepts pointer events/);
});

test("patchPage logs the call log of a timed-out click and rethrows; other calls pass through", async () => {
  const errs = [];
  const orig = console.error;
  console.error = (m) => errs.push(String(m));
  try {
    const page = patchPage({}, {
      async evaluate() {}, async screenshot() {},
      async click(sel) { if (sel === "#slow") throw new Error("page.click: Timeout 12000ms exceeded.\nCall log:\n  - element is not stable"); return "clicked"; },
    });
    assert.equal(await page.click("#ok"), "clicked");
    await assert.rejects(page.click("#slow"), /Timeout 12000ms/);
  } finally { console.error = orig; }
  assert.equal(errs.length, 1);
  assert.match(errs[0], /click\(#slow\) timed out[\s\S]*element is not stable/);
});

test("settleAfterReset waits for f1-game's quit tail (MenuTeardown.quitRenderHold) before the margin", async () => {
  let hold = 3;
  const ctx = vm.createContext({
    performance, setTimeout, requestAnimationFrame: (f) => setTimeout(f, 0),
    __apex: { info: () => ({ state: "menu" }) },
  });
  vm.runInContext("var MenuTeardown = { quitRenderHold: () => globalThis.__hold() > 0 };", ctx);
  ctx.__hold = () => hold--;
  const fn = vm.runInContext(`(${settleAfterReset.toString()})`, ctx);
  await fn(0);
  assert.ok(hold < 0, "polled until the hold released");
});

test("patchPage: a race start cancelled by a late settings write is retried once (selftest hudmanual flake)", async () => {
  let n = 0;
  const calls = [];
  const page = patchPage({ retrySettleMs: 1 }, {
    async evaluate(fn) {
      calls.push(fn.name || "anon");
      if (fn.name === "startRace" && n++ === 0) throw new Error("page.evaluate: Error: Race start settings changed");
      return "ok";
    },
    async screenshot() {},
  });
  assert.equal(await page.evaluate(function startRace() {}), "ok");
  assert.deepEqual(calls, ["startRace", "anon", "startRace"], "reseed between the two attempts");
  n = -10; // fail every time from here: only one retry, then the error surfaces
  const always = patchPage({ retrySettleMs: 1 }, { async evaluate(fn) { if (fn.name === "startRace") throw new Error("Race start settings changed"); }, async screenshot() {} });
  await assert.rejects(always.evaluate(function startRace() {}), /Race start settings changed/);
  const other = patchPage({ retrySettleMs: 1 }, { async evaluate() { throw new Error("Timeout 5000ms"); }, async screenshot() {} });
  await assert.rejects(other.evaluate(function x() {}), /Timeout/, "other errors are not retried");
});

test("patchPage: a screen start that closed something waits for deferred writes; a clean one does not", async () => {
  const run = async (result) => {
    const calls = [];
    const page = patchPage({}, { async evaluate(fn) { calls.push(fn.name || "anon"); return fn.name === "resetOverlays" ? result : undefined; }, async screenshot() {} });
    await page.evaluate(function resetOverlays() {});
    return calls;
  };
  assert.deepEqual(await run({ closed: [{ id: "pausemenu" }], fallbackIds: [] }), ["anon", "resetOverlays", "settleAfterReset"]);
  assert.deepEqual(await run({ closed: [], fallbackIds: [] }), ["anon", "resetOverlays"]);
});

test("fontsSettled: waits for the loading faces, not document.fonts.ready, and never past its cap", async () => {
  const saved = globalThis.document;
  let resolve;
  const loading = { status: "loading", loaded: new Promise((r) => { resolve = r; }) };
  const never = new Promise(() => {});
  try {
    globalThis.document = { fonts: Object.assign([{ status: "loaded", loaded: Promise.resolve() }, loading], { status: "loading", ready: never }) };
    let done = false;
    const p = fontsSettled(5000).then(() => { done = true; });
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(done, false, "a face still loading is waited for");
    resolve();
    await p;
    assert.equal(done, true, "resolved by the face although document.fonts.ready never resolves");
    loading.loaded = never;
    const t0 = Date.now();
    await fontsSettled(50);
    assert.ok(Date.now() - t0 < 1000, "capped");
    globalThis.document = {};
    await fontsSettled(50);
  } finally { globalThis.document = saved; }
});
