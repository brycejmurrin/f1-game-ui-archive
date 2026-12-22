// DOM / a11y outline (#76, #77): scripts/capture/dom.mjs extraction, size budget and the shot-time hook;
// capture.mjs fileDom, merge.mjs, publish.py publish_dom (content-addressed assets + dom/index.json), and
// retention: prune_snapshots.py and --pack-site keep DOM assets of kept snapshots and collect the rest.
// The extraction test runs a real Chromium when playwright resolves (preinstalled in cloud sessions;
// the capture self-test covers it in CI on f1-game itself), and skips otherwise.
import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";
import { fileURLToPath } from "node:url";
import { domOutline, fitBudget, patchPageForDom, gallerySidecar, DOM_MAX_BYTES, GALLERY_DOM_DIR } from "../scripts/capture/dom.mjs";
import { fileDom } from "../scripts/capture/capture.mjs";
import { hudSidecars } from "../scripts/capture/hud.mjs";
import { mergeDom, mergeLint } from "../scripts/publish/merge.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const tmp = (p) => fs.mkdtempSync(path.join(os.tmpdir(), p));
let chromium = null;
try { ({ chromium } = createRequire(import.meta.url)("playwright")); } catch { /* not installed */ }

const FIXTURE = `<!doctype html><html><head><title>Fixture</title><style>
  :root { --sat: 0px; --sar: 47px; --sab: 21px; --sal: 47px; }
  body { margin: 0; font: 16px sans-serif; }
  #panel { position: absolute; left: 10px; top: 10px; width: 300px; height: 120px; overflow: hidden; }
  #wide { width: 400px; height: 40px; }
  #list { height: 60px; overflow: auto; }
  #list li { height: 30px; }
  .gone { display: none; }
  #ghost { opacity: 0; }
  #footer { position: fixed; bottom: 0; left: 0; width: 100px; height: 30px; z-index: 5; }
</style></head><body>
  <main id="screen">
    <h1>Settings</h1>
    <div id="panel"><button id="wide" aria-pressed="true">Driving aids</button></div>
    <button id="icon" aria-label="Close"><svg width="10" height="10"><path d="M0 0L10 10"/></svg></button>
    <label for="vol">Volume</label><input id="vol" type="range" value="40">
    <label><input id="cb" type="checkbox" checked> Haptics</label>
    <a href="#x" id="lnk">Credits</a>
    <span id="lbl">Gap</span><div role="timer" aria-labelledby="lbl" id="gap">+1.2s</div>
    <ul id="list"><li>One</li><li>Two</li><li>Three</li><li>Four</li></ul>
    <div class="gone"><button id="hidden-btn">Hidden</button></div>
    <button id="ghost">Ghost</button>
    <div aria-hidden="true"><span id="deco">decor</span></div>
    <div id="inert" inert><button id="behind">Behind</button></div>
    <div><div><div>plain wrapper</div></div></div>
    <canvas id="minimap" width="40" height="40"></canvas>
    <img id="logo" alt="Apex" src="data:image/gif;base64,R0lGODlhAQABAAAAACw=" width="20" height="20">
    <button id="dis" disabled>Disabled</button>
    <details id="more"><summary>More</summary><p>inside</p></details>
  </main>
  <footer id="footer">BACK</footer>
</body></html>`;

test("domOutline on a fixture page: roles, names, boxes, clipping, state, and what is left out", { skip: !chromium && "needs playwright (preinstalled in Claude Code cloud sessions)", timeout: 120000 }, async () => {
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({ viewport: { width: 852, height: 393 } });
    await page.setContent(FIXTURE);
    const d = await page.evaluate(domOutline, { root: "#screen" });
    const by = Object.fromEntries(d.nodes.filter((n) => n.id).map((n) => [n.id, n]));
    assert.equal(d.v, 1);
    assert.deepEqual([d.root, d.vw, d.vh, d.title], ["#screen", 852, 393, "Fixture"]);
    assert.deepEqual(d.safe, { t: 0, r: 47, b: 21, l: 47 }, "safe-area insets from --sa* (what layout-audit and hud-mock set)");
    assert.equal(d.n, d.nodes.length);
    // roles + accessible names
    assert.deepEqual([by.wide.role, by.wide.name, by.wide.state], ["button", "Driving aids", { pressed: true }]);
    assert.deepEqual([by.icon.role, by.icon.name], ["button", "Close"], "aria-label wins over (empty) text");
    assert.deepEqual([by.vol.role, by.vol.name, by.vol.state.value], ["slider", "Volume", "40"], "<label for>");
    assert.deepEqual([by.cb.role, by.cb.name, by.cb.state.checked], ["checkbox", "Haptics", true], "wrapping <label>");
    assert.deepEqual([by.lnk.role, by.lnk.name, by.lnk.focus], ["link", "Credits", true]);
    assert.deepEqual([by.gap.role, by.gap.name, by.gap.text], ["timer", "Gap", "+1.2s"], "aria-labelledby");
    assert.deepEqual([by.logo.role, by.logo.name], ["img", "Apex"]);
    assert.equal(by.minimap.tag, "canvas");
    assert.deepEqual(by.dis.state, { disabled: true });
    assert.equal(by.dis.focus, undefined, "a disabled button is not focusable");
    assert.equal(by.more.state.expanded, false);
    // geometry: raw box vs the part that shows
    assert.deepEqual(by.wide.box, [10, 10, 400, 40]);
    assert.deepEqual(by.wide.vis, [10, 10, 300, 40], "cut by #panel's overflow: hidden");
    assert.deepEqual(by.list.scroll, [60, 120], "scroll container: [clientH, scrollH]");
    assert.equal(by.footer.fixed, "fixed");
    assert.equal(by.footer.z, 5);
    assert.equal(by.deco.hidden, true, "inside aria-hidden");
    assert.equal(by.behind.inert, true);
    // tree: p points at the nearest kept ancestor
    assert.equal(d.nodes[by.wide.p].id, "panel");
    assert.equal(d.nodes[by.panel.p].id, "screen");
    // left out: display:none, opacity 0, svg internals, plain wrappers
    for (const id of ["hidden-btn", "ghost"]) assert.equal(by[id], undefined, id);
    assert.ok(!d.nodes.some((n) => n.tag === "path"), "svg descendants dropped");
    assert.ok(!d.nodes.some((n) => n.tag === "div" && !n.id && !n.role && !n.text), "wrappers without text, role or id dropped");
    assert.ok(d.nodes.some((n) => n.text === "plain wrapper"), "a div with its own text is kept");

    // Size: a busy menu (300 controls) stays inside the budget and gzips small.
    await page.setContent(`<body>${Array.from({ length: 300 }, (_, i) => `<div class="row"><button id="opt-${i}" class="opt btn" aria-pressed="false">Option ${i} · Gears, assists</button><span class="sum">Value ${i}</span></div>`).join("")}</body>`);
    const big = await page.evaluate(domOutline, { root: "body" });
    const s = fitBudget(big);
    assert.ok(s.length <= DOM_MAX_BYTES, `${s.length} bytes`);
    const gz = zlib.gzipSync(s).length;
    assert.ok(gz < 16 * 1024, `${gz} bytes gzipped for ${JSON.parse(s).n} nodes`);
    // And the node cap holds on a page with more than it.
    const capped = await page.evaluate(domOutline, { root: "body", maxNodes: 100 });
    assert.equal(capped.nodes.length, 100);
    assert.equal(capped.truncated, 500);
  } finally {
    await browser.close();
  }
});

test("fitBudget: under budget unchanged; over budget drops nodes from the end and counts them", () => {
  const doc = { v: 1, n: 500, truncated: 3, nodes: Array.from({ length: 500 }, (_, i) => ({ i, p: -1, tag: "button", text: "x".repeat(60) })) };
  assert.equal(fitBudget(doc, 1e9), JSON.stringify(doc));
  const s = fitBudget(doc, 8000);
  const d = JSON.parse(s);
  assert.ok(s.length <= 8000);
  assert.equal(d.n, d.nodes.length);
  assert.equal(d.truncated, 3 + 500 - d.nodes.length);
  assert.deepEqual(d.nodes[0], doc.nodes[0], "keeps document order from the top");
  assert.equal(doc.nodes.length, 500, "input not mutated");
});

/** A Playwright-shaped fake page: evaluate runs the function; screenshot and CDP record calls. */
function fakePage(outline = { v: 1, nodes: [{ i: 0 }] }) {
  const calls = [];
  const ctx = {
    newCDPSession: async () => ({ send: async (m) => { calls.push(["cdp", m]); return { data: "" }; } }),
  };
  const page = {
    context: () => ctx,
    evaluate: async (fn, arg) => { calls.push(["eval", fn.name || "anon", arg]); return fn.name === "domOutline" ? { ...outline, root: arg.root } : null; },
    screenshot: async (o) => { calls.push(["shot", o.path]); return Buffer.alloc(0); },
  };
  return { page, ctx, calls };
}

test("patchPageForDom: a gallery shot writes <dir>/archive-dom/<cell>.json, rooted at collectDomInfo's root, before the shot", async () => {
  const dir = tmp("dom-gal-");
  const { page, calls } = fakePage();
  patchPageForDom({ dom: true }, page);
  assert.equal(patchPageForDom({ dom: true }, page), page, "idempotent");
  await page.evaluate(function collectDomInfo() {}, { root: "#pm-settings" });
  const png = path.join(dir, "shots", "settings__ios-iphone-landscape.png");
  await page.screenshot({ path: png });
  const side = gallerySidecar(png, GALLERY_DOM_DIR);
  assert.equal(side, path.join(dir, "archive-dom", "settings__ios-iphone-landscape.json"));
  assert.deepEqual(JSON.parse(fs.readFileSync(side, "utf8")), { v: 1, nodes: [{ i: 0 }], root: "#pm-settings" });
  assert.deepEqual(calls.map((c) => c[0] === "eval" ? c[1] : c[0]), ["collectDomInfo", "domOutline", "shot"], "outline taken before the shot");
  // Not a gallery cell (no shots/ dir) and dom off: no sidecar.
  await page.screenshot({ path: path.join(dir, "other.png") });
  const off = fakePage();
  patchPageForDom({ dom: false }, off.page);
  await off.page.screenshot({ path: path.join(dir, "x", "shots", "a.png") });
  assert.ok(!fs.existsSync(path.join(dir, "x", GALLERY_DOM_DIR)));
});

test("patchPageForDom: hud-mock's CDP shot writes dom + lint sidecars named by the applyCell id", async () => {
  const side = tmp("dom-hud-");
  const { page, calls } = fakePage();
  const linted = [];
  const lintPage = async (c, p, root) => { linted.push(root); return { root, probe: {}, archive: {} }; };
  patchPageForDom({ dom: true, hudLint: true, sideDir: side }, page, { lintPage });
  const s0 = await page.context().newCDPSession(page);
  await s0.send("Page.captureScreenshot", {});   // before any cell: nothing to name it by
  assert.deepEqual(fs.readdirSync(side), []);
  await page.evaluate(function applyCell() {}, { id: "desktop-1280x800-chase-shipped", frac: 0.18 });
  const s = await page.context().newCDPSession(page);
  await s.send("Runtime.evaluate", {});
  await s.send("Page.captureScreenshot", { format: "png" });
  const want = hudSidecars(side, "desktop-1280x800-chase-shipped", { dom: true, hudLint: true });
  assert.equal(JSON.parse(fs.readFileSync(want.dom, "utf8")).root, "#hud");
  assert.deepEqual(JSON.parse(fs.readFileSync(want.lint, "utf8")), { root: "#hud", probe: {}, archive: {} });
  assert.deepEqual(linted, ["#hud"]);
  assert.equal(calls.filter((c) => c[0] === "cdp").length, 3, "every CDP call still goes through");
  assert.ok(fs.existsSync(want.state), "the mirror / fit state at the shot (diagnostic) is written too");
  assert.deepEqual(hudSidecars(side, "x", {}), { dom: null, lint: null, state: path.join(side, "state", "x.json") },
    "no dom / lint flags: only the state sidecar (always written by a hooked hud-mock shot)");
});

test("fileDom: outlines land at dom/<profile>/<form>/<screen>.json stamped with the cell; failures are listed", () => {
  const out = tmp("dom-file-");
  const files = { "/r/a.json": JSON.stringify({ v: 1, nodes: [{ i: 0 }] }), "/r/err.json": JSON.stringify({ v: 1, error: "boom" }) };
  const read = (f) => { if (!(f in files)) throw new Error("ENOENT"); return files[f]; };
  const shots = [
    { screen: "title", profile: "default", form: "landscape", viewport: "ios-iphone-landscape", dom: "/r/a.json" },
    { screen: "settings", profile: "bryce", form: "desktop", dom: "/r/err.json" },
    { screen: "garage", profile: "bryce", form: "desktop", dom: "/r/none.json" },
    { screen: "hudmock-shipped-tv", profile: "default", form: "desktop", dom: null },
  ];
  const r = fileDom(shots, out, read);
  assert.equal(r.cells, 1);
  const doc = JSON.parse(fs.readFileSync(path.join(out, "dom/default/landscape/title.json"), "utf8"));
  assert.deepEqual([doc.screen, doc.profile, doc.form, doc.viewport, doc.nodes.length], ["title", "default", "landscape", "ios-iphone-landscape", 1]);
  assert.equal(r.bytes, fs.statSync(path.join(out, "dom/default/landscape/title.json")).size);
  assert.deepEqual(r.missing.map((m) => [m.screen, m.reason]), [
    ["settings", "outline failed: boom"], ["garage", "no outline written"], ["hudmock-shipped-tv", "shot without the DOM hook"]]);
});

test("merge: dom blocks sum; a part that shot without lint counts its cells as cells_without_lint", () => {
  assert.equal(mergeDom([null, undefined]), null);
  assert.deepEqual(mergeDom([{ version: 1, cells: 2, bytes: 10, missing: [] }, null, { version: 1, cells: 3, bytes: 5, missing: [{ screen: "x" }] }]),
    { version: 1, cells: 5, bytes: 15, missing: [{ screen: "x" }] });
  const doc = (n, missing) => ({ version: 2, counts: { error: n, warn: 0, info: 0 }, shots: 3, cells_without_lint: missing, not_linted: [], below_house_floor: 4, cells: [{ screen: "s", findings: [] }] });
  const m = mergeLint([doc(1, 0), null, doc(2, 1)], [{ part: "desktop-b2", shots: 7, reason: "lint off: x" }, { part: "landscape-b9", shots: 0, reason: "no lint.json" }]);
  assert.equal(m.shots, 13);
  assert.equal(m.cells_without_lint, 8);
  assert.deepEqual(m.not_linted, [{ part: "desktop-b2", cells: 7, reason: "lint off: x" }]);
  assert.equal(m.below_house_floor, 8);
  assert.equal(m.counts.error, 3);
});

test("merge.mjs CLI copies every part's dom/ tree and writes the summed dom block", () => {
  const dir = tmp("dom-merge-");
  const part = (name, screen, form) => {
    const p = path.join(dir, `capture-part-${name}`);
    fs.mkdirSync(path.join(p, "images/default", form), { recursive: true });
    fs.mkdirSync(path.join(p, "dom/default", form), { recursive: true });
    fs.writeFileSync(path.join(p, "images/default", form, `${screen}.png`), "png");
    fs.writeFileSync(path.join(p, "dom/default", form, `${screen}.json`), `{"v":1,"nodes":[]}`);
    fs.writeFileSync(path.join(p, "capture.json"), JSON.stringify({ sha: "a".repeat(40), screens: [screen], cells: [], shots: 1, skipped: [], seconds: 1,
      dom: { version: 1, cells: 1, bytes: 18, missing: [] } }));
    return p;
  };
  const parts = [part("landscape-b1", "title", "landscape"), part("desktop-b1", "title", "desktop")];
  const r = spawnSync(process.execPath, [path.join(ROOT, "scripts/publish/merge.mjs"), "--out", path.join(dir, "out"), ...parts], { encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
  assert.ok(fs.existsSync(path.join(dir, "out/dom/default/landscape/title.json")));
  assert.ok(fs.existsSync(path.join(dir, "out/dom/default/desktop/title.json")));
  const cap = JSON.parse(fs.readFileSync(path.join(dir, "out/capture.json"), "utf8"));
  assert.deepEqual(cap.dom, { version: 1, cells: 2, bytes: 36, missing: [] });
});

// ---- publish.py publish_dom + retention ---------------------------------------------------------

function py(code, args = []) {
  const prelude = `
import importlib.util, json, os, sys
def load(path, name):
    spec = importlib.util.spec_from_file_location(name, path)
    m = importlib.util.module_from_spec(spec); spec.loader.exec_module(m); return m
`;
  const r = spawnSync("python3", ["-c", prelude + code, ...args], { encoding: "utf8", env: { ...process.env, PYTHONDONTWRITEBYTECODE: "1" } });
  assert.equal(r.status, 0, r.stderr);
  return JSON.parse(r.stdout.trim().split("\n").pop());
}

const sha256 = (s) => crypto.createHash("sha256").update(s).digest("hex");

test("publish_dom: outlines stored once by content hash, indexed per screen x cell; reused screens carry their entries", () => {
  const site = tmp("dom-site-");
  const cap = path.join(site, "..", path.basename(site) + "-cap");
  const put = (rel, doc) => { fs.mkdirSync(path.dirname(path.join(cap, rel)), { recursive: true }); fs.writeFileSync(path.join(cap, rel), JSON.stringify(doc)); return JSON.stringify(doc); };
  const a = put("dom/default/landscape/title.json", { v: 1, screen: "title", nodes: [{ i: 0 }, { i: 1 }] });
  const b = put("dom/bryce/desktop/title.json", { v: 1, screen: "title", nodes: [], truncated: 4 });
  // previous snapshot: a reused screen whose asset exists, one whose asset is gone
  const prevDoc = `{"v":1,"screen":"garage"}`;
  fs.mkdirSync(path.join(site, "assets"), { recursive: true });
  fs.writeFileSync(path.join(site, "assets", sha256(prevDoc) + ".json"), prevDoc);
  fs.mkdirSync(path.join(site, "snapshots/old/dom"), { recursive: true });
  fs.writeFileSync(path.join(site, "snapshots/old/dom/index.json"), JSON.stringify({ version: 1, screens: {
    garage: { cells: { "default/landscape": { sha256: sha256(prevDoc), path: `assets/${sha256(prevDoc)}.json`, bytes: prevDoc.length, nodes: 0 } } },
    photo: { cells: { "default/landscape": { sha256: "f".repeat(64), path: `assets/${"f".repeat(64)}.json`, bytes: 1, nodes: 0 } } },
    title: { cells: { "default/landscape": { sha256: "e".repeat(64) } } } } }));
  const r = py(`
m = load(${JSON.stringify(path.join(ROOT, "scripts/publish/publish.py"))}, "publish")
site, cap = sys.argv[1], sys.argv[2]
snap = os.path.join(site, "snapshots", "new")
idx = m.publish_dom(cap, snap, os.path.join(site, "assets"), site, ["garage", "photo"], "old")
print(json.dumps({"idx": idx, "file": json.load(open(os.path.join(snap, "dom", "index.json"))), "none": m.publish_dom(cap + "-x", snap, os.path.join(site, "assets"), site)}))
`, [site, cap]);
  const t = r.idx.screens.title.cells;
  assert.deepEqual(Object.keys(r.idx.screens).sort(), ["garage", "title"], "photo's asset is gone: not carried");
  assert.deepEqual(t["default/landscape"], { sha256: sha256(a), path: `assets/${sha256(a)}.json`, bytes: a.length, nodes: 2 });
  assert.equal(t["bryce/desktop"].truncated, 4);
  assert.equal(fs.readFileSync(path.join(site, "assets", sha256(a) + ".json"), "utf8"), a, "stored byte for byte");
  assert.ok(fs.existsSync(path.join(site, "assets", sha256(b) + ".json")));
  assert.equal(r.idx.screens.garage.cells["default/landscape"].sha256, sha256(prevDoc));
  assert.deepEqual([r.idx.cells, r.idx.carried], [3, 1]);
  assert.deepEqual(r.file, r.idx);
  assert.equal(r.none, null, "no dom/ in the capture: no index");
});

test("retention: prune_snapshots and --pack-site keep the DOM assets a kept snapshot indexes and collect the rest", () => {
  const site = tmp("dom-prune-");
  const asset = (s) => { const n = sha256(s) + ".json"; fs.mkdirSync(path.join(site, "assets"), { recursive: true }); fs.writeFileSync(path.join(site, "assets", n), s); return n; };
  const keep = asset(`{"v":1,"keep":1}`), old = asset(`{"v":1,"old":1}`), stray = asset(`{"v":1,"stray":1}`);
  const snap = (sid, when, dom) => {
    const d = path.join(site, "snapshots", sid);
    fs.mkdirSync(path.join(d, "dom"), { recursive: true });
    fs.writeFileSync(path.join(d, "meta.json"), JSON.stringify({ snapshot_id: sid, captured_at_utc: when, dom: { path: "dom/index.json" } }));
    fs.writeFileSync(path.join(d, "dom/index.json"), JSON.stringify({ version: 1, screens: { title: { cells: { "default/landscape": { path: `assets/${dom}` } } } } }));
  };
  snap("2026-12-19-bbbbbbbbbb", "2026-12-19T12:00:00.000000Z", keep);
  snap("2026-12-18-aaaaaaaaaa", "2026-12-18T12:00:00.000000Z", old);
  const plan = spawnSync("python3", [path.join(ROOT, "scripts/ops/prune_snapshots.py"), "--site", site, "--keep", "1"], { encoding: "utf8" });
  assert.equal(plan.status, 0, plan.stderr);
  const p = JSON.parse(plan.stdout);
  assert.deepEqual(p.dropped, ["2026-12-18-aaaaaaaaaa"]);
  assert.equal(p.orphanAssets, 2, "the dropped snapshot's DOM asset and the stray one");
  const ap = spawnSync("python3", [path.join(ROOT, "scripts/ops/prune_snapshots.py"), "--site", site, "--keep", "1", "--apply"], { encoding: "utf8" });
  assert.equal(ap.status, 0, ap.stderr);
  assert.deepEqual(fs.readdirSync(path.join(site, "assets")), [keep]);
  // --pack-site's own GC (deploy-pages.yml) must not drop what dom/index.json references.
  asset(`{"v":1,"stray":2}`);
  const pack = spawnSync("python3", [path.join(ROOT, "scripts/site/build-compare-site.py"), "--pack-site", site, "--keep", "40"], { encoding: "utf8" });
  assert.equal(pack.status, 0, pack.stderr);
  assert.deepEqual(fs.readdirSync(path.join(site, "assets")), [keep], "kept snapshot's DOM asset survives; the stray is collected");
  assert.ok(!fs.existsSync(path.join(site, "assets", old)) && !fs.existsSync(path.join(site, "assets", stray)));
});

test("workflows: shoot jobs upload dom/; the self-test checks DOM and lint coverage", () => {
  const cap = fs.readFileSync(path.join(ROOT, ".github/workflows/capture-snapshot.yml"), "utf8");
  assert.match(cap, /\$\{\{ env\.PART \}\}\/dom\//);
  const t = fs.readFileSync(path.join(ROOT, ".github/workflows/test.yml"), "utf8");
  assert.match(t, /run-a\/dom/);
  assert.match(t, /cells_without_lint/);
});

test("hudMockStep: names hud-mock's cell-start release and its rAF-held fit passes, nothing else (#139)", async () => {
  const { hudMockStep } = await import("../scripts/capture/dom.mjs");
  // Shapes copied from f1-game tools/shot/hud-mock.mjs (b3bb255).
  assert.equal(hudMockStep(() => { window.__uiMock.release(); const st = document.getElementById("hm-css"); if (st) st.remove(); }), "release");
  assert.equal(hudMockStep(async (frac) => {
    const a = window.__apex; a.headless(true); window.__uiMock.hold = true;
    for (let pass = 0; pass < 3; pass++) { try { GameHud.invalidateFit(); } catch { /* */ } a.freeze(false); a.jump(frac, 60, 0); a.freeze(true); }
  }), "fit");
  assert.equal(hudMockStep(function mockWidgets() { GameHud.invalidateFit(); }), null);
  assert.equal(hudMockStep(function applyCell() {}), "knobs");
  assert.equal(hudMockStep(function probeHudElements() {}), null);
});

test("patchPageForDom: with hudQuietMs, hud-mock's release, knobs and fit steps wait for the HUD's deferred work", async () => {
  const { page, calls } = fakePage();
  patchPageForDom({ sideDir: tmp("dom-q-"), hudQuietMs: 500 }, page);
  await page.evaluate(() => { window.__uiMock.release(); });   // hud-mock passes no argument
  await page.evaluate(function applyCell() {}, { id: "x" });
  await page.evaluate(function probeHudElements() {}, { targets: [] });
  const names = calls.filter((c) => c[0] === "eval").map((c) => c[1]);
  assert.deepEqual(names, ["anon", "hudQuiet", "applyCell", "hudQuiet", "probeHudElements"]);
  assert.deepEqual(calls.find((c) => c[1] === "hudQuiet")[2], { ms: 500 });
  const off = fakePage();
  patchPageForDom({ sideDir: tmp("dom-q-") }, off.page);
  await off.page.evaluate(() => { window.__uiMock.release(); });
  assert.ok(!off.calls.some((c) => c[1] === "hudQuiet"), "off without hudQuietMs");
});

test("patchPageForDom: with hudCalmRadio, the radio card is calmed right BEFORE hud-mock's fit step only (#139)", async () => {
  const { page, calls } = fakePage();
  patchPageForDom({ sideDir: tmp("dom-r-"), hudQuietMs: 500, hudCalmRadio: true }, page);
  await page.evaluate(() => { window.__uiMock.release(); });
  await page.evaluate(function applyCell() {}, { id: "x" });
  await page.evaluate(async function fit() { window.__uiMock.hold = true; GameHud.invalidateFit(); }, 0.18);
  await page.evaluate(function mockWidgets() { GameHud.invalidateFit(); }, { mock: true });
  const names = calls.filter((c) => c[0] === "eval").map((c) => c[1]);
  assert.deepEqual(names, ["anon", "hudQuiet", "applyCell", "hudQuiet", "hudCalmRadio", "fit", "hudQuiet", "mockWidgets"]);
  const off = fakePage();
  patchPageForDom({ sideDir: tmp("dom-r-"), hudQuietMs: 500 }, off.page);
  await off.page.evaluate(async function fit() { window.__uiMock.hold = true; GameHud.invalidateFit(); }, 0.18);
  assert.ok(!off.calls.some((c) => c[1] === "hudCalmRadio"), "off without hudCalmRadio");
});

test("hudCalmRadio: leaves #announce as the banner does on expiry and holds rAF", async () => {
  const { hudCalmRadio } = await import("../scripts/capture/dom.mjs");
  const ann = { hidden: false, className: "ann-coach", dataset: { kind: "coach" } };
  const g = globalThis;
  const saved = { document: g.document, __uiMock: g.__uiMock };
  g.document = { getElementById: (id) => (id === "announce" ? ann : null) };
  g.__uiMock = { hold: false };
  try {
    assert.deepEqual(hudCalmRadio(), { was: "coach" });
    assert.deepEqual(ann, { hidden: true, className: "", dataset: {} });
    assert.equal(g.__uiMock.hold, true);
    assert.deepEqual(hudCalmRadio(), { was: null }, "idempotent");
    g.document = { getElementById: () => null };
    assert.equal(hudCalmRadio(), null, "old tree without the card");
  } finally { Object.assign(g, saved); }
});

// PR #178's self-test (both attempts) and main 2026-12-20 13:19Z: bryce/ipadportrait/hudmock-shipped-cockpit differed
// 0.71 % between two same-SHA runs (the mirror centred top in one, beside the tower in the other). Diagnostic only:
// every hud-mock cell records the mirror and the HUD fit at its shot, so the next occurrence names what differed.
test("hudMirrorState: the mirror / fit state of a hud-mock shot, self-contained and never throwing", async () => {
  const { hudMirrorState } = await import("../scripts/capture/dom.mjs");
  const { hudSidecars: hudPaths } = await import("../scripts/capture/hud.mjs");
  assert.equal(hudPaths("/s", "ios-ipad-portrait-cockpit-shipped", {}).state, path.join("/s", "state", "ios-ipad-portrait-cockpit-shipped.json"));
  const el = { hidden: false, getBoundingClientRect: () => ({ x: 341.94, y: 60.89, width: 150.11, height: 42.89 }), getAttribute: (k) => (k === "data-hl-set" ? "cockpit" : null) };
  const saved = { window: globalThis.window, document: globalThis.document, getComputedStyle: globalThis.getComputedStyle, __uiMock: globalThis.__uiMock,
    localStorage: globalThis.localStorage, performance: globalThis.performance };
  const navSaved = Object.getOwnPropertyDescriptor(globalThis, "navigator");
  try {
    globalThis.window = { __apex: { mirror: () => ({ mode: "auto", shown: false, collapsed: false, cam: "cockpit", rect: null, extra: 1 }), hudFitSettled: () => ({ ok: true, settled: true }) } };
    globalThis.document = { getElementById: (id) => (id === "hud-mirror" ? el : id === "hud" ? {} : null), body: { classList: { contains: (k) => k === "hud-mirror-on" } } };
    globalThis.getComputedStyle = () => ({ display: "block", getPropertyValue: () => " 12 " });
    globalThis.__uiMock = { hold: true };
    globalThis.localStorage = { "apex26.hudMirror": "\"on\"", "apex26.uiScale": "109", getItem(k) { return this[k]; } };
    Object.defineProperty(globalThis.localStorage, "getItem", { enumerable: false });
    globalThis.performance = { now: () => 6012.4 };
    Object.defineProperty(globalThis, "navigator", { value: { hardwareConcurrency: 4 }, configurable: true, writable: true });
    globalThis.document.createElement = () => ({ getContext: () => null });
    globalThis.document.fonts = { status: "loaded" };
    const st = new Function(`return (${hudMirrorState.toString()})()`)();   // in-page: no closure over the module
    const { page, ...rest } = st;
    assert.equal(page.age_ms, 6012);
    assert.equal(page.storage_keys, 2);
    assert.match(page.storage_hash, /^[0-9a-f]+$/);
    assert.equal(page.cores, 4);
    assert.equal(page.fonts, "loaded");
    assert.equal(page.seeded, false);
    assert.deepEqual(rest, { mirror: { mode: "auto", shown: false, collapsed: false, cam: "cockpit", rect: null },
      el: { hidden: false, display: "block", box: [341.9, 60.9, 150.1, 42.9], placed: "cockpit", edge: null },
      body_mirror_on: true, body_mirror_side: false, fit: { ok: true, settled: true }, fit_stamp: "12", raf_held: true });
    globalThis.window = { __apex: { mirror: () => { throw new Error("old tree"); } } };   // an old tree: nulls, no throw
    assert.equal(new Function(`return (${hudMirrorState.toString()})()`)().mirror, null);
  } finally {
    Object.assign(globalThis, saved);
    if (navSaved) Object.defineProperty(globalThis, "navigator", navSaved);
  }
  // the runner around a hud-mock run: browser processes (ps), null where ps fails
  const { chromiumProcs } = await import("../scripts/capture/hud.mjs");
  assert.equal(chromiumProcs(() => ({ status: 0, stdout: "bash\nchrome\nchrome_crashpad\nheadless_shell\nnode\n" })), 3);
  assert.equal(chromiumProcs(() => ({ status: 1, stdout: "" })), null);
  assert.equal(chromiumProcs(() => { throw new Error("no ps"); }), null);
});
