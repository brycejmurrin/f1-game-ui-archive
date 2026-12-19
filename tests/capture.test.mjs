// node --test tests/  — pure-function tests for scripts/capture (no browser, no f1-game checkout).
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { parseArgs, checkContract, parseScreenList, normalise, areaFor, selectScreens, previousSnapshot, pairForms, readCompareData, selectHud, hudScreenIds } from "../scripts/capture/capture.mjs";
import { pageDeterminism, patchPlaywright } from "../scripts/capture/hook.mjs";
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

test("normalise maps viewports to archive slots and keeps skips", () => {
  const cells = [
    { profile: "default", form: "landscape", viewport: "ios-iphone-landscape" },
    { profile: "bryce", form: "desktop", viewport: "archive-bryce-desktop-1280x800" },
  ];
  const manifest = { cells: [
    { screen: "title", viewport: "ios-iphone-landscape", shot: "shots/a.png", skipped: null },
    { screen: "garage", viewport: "archive-bryce-desktop-1280x800", shot: null, skipped: "Timeout" },
    { screen: "title", viewport: "not-ours", shot: "shots/b.png", skipped: null },
  ] };
  const { shots, skipped } = normalise(manifest, cells);
  assert.deepEqual(shots, [{ screen: "title", profile: "default", form: "landscape", src: "shots/a.png" }]);
  assert.deepEqual(skipped, [{ screen: "garage", profile: "bryce", form: "desktop", reason: "Timeout" }]);
});

test("areaFor buckets screen ids", () => {
  assert.equal(areaFor("title"), "Main Menus");
  assert.equal(areaFor("settingsdisplay"), "Settings");
  assert.equal(areaFor("garagelivery"), "Garage & Studio");
  assert.equal(areaFor("hudtouch"), "In-Race / Post-Race");
  assert.equal(areaFor("vsfriend"), "Mode Flows");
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

// A Playwright BrowserType stub: records what reaches each Browser/Context. No browser starts.
function fakePlaywright() {
  const seen = { initScripts: 0, contextOpts: [] };
  const browser = () => ({
    async newContext(opts) {
      seen.contextOpts.push(opts);
      return { async addInitScript() { seen.initScripts++; }, async newPage() { return { async close() {} }; }, async close() {} };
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
function fakeF1Game(exitCode) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "fake-f1-"));
  fs.mkdirSync(path.join(dir, "tools/ui"), { recursive: true });
  for (const f of ["menu-screens.mjs", "menu-readiness.mjs"])  // flow-map edges come from the catalog
    fs.copyFileSync(path.join(ROOT, "tests/fixtures/flow-catalog/tools/ui", f), path.join(dir, "tools/ui", f));
  fs.writeFileSync(path.join(dir, "tools/ui/layout-audit.mjs"), `
import fs from "node:fs"; import path from "node:path";
const a = process.argv.slice(2);
if (a.includes("--help")) { console.log("--gallery --screens= --viewports= --jobs= --out= --list"); process.exit(0); }
if (a.includes("--list")) { console.log("screens: title, garage"); process.exit(0); }
const out = a.find((x) => x.startsWith("--out=")).slice(6);
fs.mkdirSync(path.join(out, "shots"), { recursive: true });
fs.writeFileSync(path.join(out, "shots/t.png"), "png");
fs.writeFileSync(path.join(out, "manifest.json"), JSON.stringify({ build: "b", screens: [{ id: "title", name: "Title" }], cells: [
  { screen: "title", viewport: "vp", shot: "shots/t.png", skipped: null },
  ...(${exitCode} ? [{ screen: "garage", viewport: "vp", shot: null, skipped: "Timeout" }] : []),
] }));
process.exit(${exitCode});
`);
  const cfg = path.join(dir, "capture-config.json");
  fs.writeFileSync(cfg, JSON.stringify({ cells: [{ profile: "default", form: "landscape", viewport: "vp" }], screens: "all",
    tool_contract: { files: ["tools/ui/layout-audit.mjs"], flags: ["--gallery"] } }));
  return { dir, cfg };
}

function runCapture(f1, cfg, out) {
  return spawnSync(process.execPath, [path.join(ROOT, "scripts/capture/capture.mjs"), "--f1-game", f1, "--out", out,
    "--config", cfg, "--no-hook", "--sha", "a".repeat(40)], { encoding: "utf8" });
}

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
