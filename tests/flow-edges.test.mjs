// node --test tests/*.test.mjs — flow-map edge derivation (scripts/capture/flow-edges.mjs) on a fixture
// catalog, and build-flow-map.py drawing those edges. No browser, no f1-game checkout.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { stripNoise, helperNames, openSteps, deriveEdges, restrictEdges, loadCatalog, checkEdges } from "../scripts/capture/flow-edges.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const FIXTURE = path.join(ROOT, "tests/fixtures/flow-catalog");
const pairs = (edges) => edges.map((e) => `${e.from}>${e.to}`).sort();

test("stripNoise drops comment lines and waitFor calls with nested parens and strings", () => {
  const s = stripNoise(`a();\n  // p.click("#x")\n  await p.waitForFunction(() => f(")"), null, { t: 1 }); b();`);
  assert.doesNotMatch(s, /#x|waitFor/);
  assert.match(s, /a\(\);[\s\S]*b\(\);/);
});

test("helperNames finds declared and imported functions", () => {
  const n = helperNames(`import { pickCircuit } from "./c.mjs";\nimport { a as openThing, b } from "x";\nasync function openFieldFold(p) {}\nexport async function openGarageTab(p, tab) {}`);
  for (const h of ["pickCircuit", "openThing", "b", "openFieldFold", "openGarageTab"]) assert.ok(n.has(h), h);
});

test("openSteps reads clicks, doors, helpers, __apex calls, shown panels and text finds in source order", () => {
  const src = `async (p) => {
    await p.click(menuDoor("settings").firstClick); await p.waitForSelector("#pmsettings:not([hidden])");
    await openGarageTab(p, "team");
    await p.evaluate(() => document.getElementById("cs-team-card")?.click());
    await p.selectOption("#rs-quali-sel", "quali");
    await p.evaluate(() => { window.__apex.race("monza"); document.getElementById("pausemenu").hidden = false; });
    await p.evaluate(() => SettingsNav.showDirect("practice", true));
    await p.evaluate(() => [...document.querySelectorAll("b")].find((e) => /SEASON BY SEASON/i.test(e.textContent))?.click());
    await p.evaluate((t) => document.getElementById("dh-tab-" + t)?.click(), tab);
  }`;
  const steps = openSteps(src, { door: (id) => (id === "settings" ? "#mb-settings" : null), helpers: new Set(["openGarageTab"]), view: '#dh-panel[aria-labelledby="dh-tab-export"]' });
  assert.deepEqual(steps, ["#mb-settings", "openGarageTab(team)", "#cs-team-card", "#rs-quali-sel=quali", "apex.race", "#pausemenu",
    "SettingsNav.showDirect(practice)", "text:SEASON BY SEASON", "#dh-tab-export"]);
});

test("deriveEdges: prefix parents, sibling tabs, branch points, root fallback; a tree with no cycles", () => {
  const cat = [
    { id: "title", steps: [] },
    { id: "select", steps: ["#mb-race", "pick"] },
    { id: "racesettings", steps: ["#mb-race", "#sel-go"] },
    { id: "settings", steps: ["#mb-settings"] },
    { id: "controls", steps: ["#mb-settings", "#pm-open-controls"] },
    { id: "advanced", steps: ["#mb-settings", "#pm-open-controls", "#pm-advanced"] },
    { id: "garage", steps: ["openGarageTab(engine)"] },
    { id: "garageteam", steps: ["openGarageTab(team)"] },
    { id: "datahub", steps: ["#mb-data"] },
    { id: "datalive", steps: ["#mb-data", "#dh-tab-live"] },
    { id: "hudtouch", steps: ["apex.race", "apex.snapCam"] },
    { id: "hudbuttons", steps: ["apex.race", "apex.snapCam"] },
    { id: "orphan", steps: ["apex.career", "x", "y"] },
  ];
  const e = deriveEdges(cat);
  const by = Object.fromEntries(e.map((x) => [x.to, x]));
  assert.equal(e.length, cat.length - 1, "one route per screen: a spanning tree");
  assert.deepEqual([by.advanced.from, by.advanced.trigger, by.advanced.derived], ["controls", "#pm-advanced", "prefix"]);
  assert.deepEqual([by.racesettings.from, by.racesettings.derived], ["select", "branch"]);
  assert.equal(by.select.from, "title");
  assert.deepEqual([by.garageteam.from, by.garageteam.kind, by.garageteam.derived], ["garage", "tab", "sibling"]);
  assert.deepEqual([by.datalive.from, by.datalive.kind], ["datahub", "tab"]);
  assert.deepEqual([by.hudbuttons.from, by.hudbuttons.derived], ["hudtouch", "sibling"]);
  assert.deepEqual([by.orphan.from, by.orphan.derived, by.orphan.trigger], ["title", "root", "apex.career"]);
  // every node reaches title by following parents
  const parent = new Map(e.map((x) => [x.to, x.from]));
  for (const { id } of cat) { let n = id, hops = 0; while (n !== "title") { n = parent.get(n); assert.ok(n && ++hops < cat.length, `${id} reaches title`); } }
});

test("restrictEdges keeps captured screens connected through uncaptured parents", () => {
  const e = [{ from: "title", to: "settings" }, { from: "settings", to: "controls" }, { from: "controls", to: "advanced" }, { from: "title", to: "garage" }];
  assert.deepEqual(pairs(restrictEdges(e, ["title", "advanced", "settings"])), ["settings>advanced", "title>settings"]);
  assert.deepEqual(restrictEdges(e, ["advanced"]), []);
});

test("loadCatalog + deriveEdges on a fixture f1-game catalog", async () => {
  const cat = await loadCatalog(FIXTURE, fs);
  assert.equal(cat.length, 13);
  assert.deepEqual(cat.find((s) => s.id === "settingscontrols").steps, ["#mb-settings", "#pm-open-controls"], "comments and waits are not steps");
  assert.deepEqual(cat.find((s) => s.id === "select").steps, ["#mb-race", "pickCircuit"]);
  const e = deriveEdges(cat);
  assert.deepEqual(pairs(e), [
    "datastandings>datalive", "garage>garageteam", "garageteam>teampicker", "pause>standings", "select>racesettings",
    "settings>settingscontrols", "settingscontrols>advanced", "title>datastandings", "title>garage", "title>pause",
    "title>select", "title>settings",
  ].sort());
  assert.equal(e.find((x) => x.to === "datalive").trigger, "#dh-tab-live", "concatenated tab id resolved from view");
  assert.deepEqual(checkEdges(e, cat.length, { min_prefix_ratio: 0.6 }), []);
});

test("checkEdges fails loudly when routes stop being readable", () => {
  const e = Array.from({ length: 10 }, (_, i) => ({ from: "title", to: `s${i}`, derived: i < 3 ? "prefix" : "root" }));
  assert.match(checkEdges(e, 11, { min_prefix_ratio: 0.6 })[0], /only 3 of 10 .* open\(\) recipes changed shape/);
  assert.deepEqual(checkEdges(e, 11, {}), []);
});

test("loadCatalog throws when the catalog module is missing (contract break)", async () => {
  await assert.rejects(loadCatalog(fs.mkdtempSync(path.join(os.tmpdir(), "nocat-")), fs));
});

test("build-flow-map.py draws the derived edges (svg paths, mermaid arrows, counts)", async () => {
  const cat = await loadCatalog(FIXTURE, fs);
  const edges = deriveEdges(cat);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "flowmap-"));
  const base = { build: "fixture", nodes: cat.map((s) => ({ id: s.id, label: s.name, category: "Main Menus" })), edges };
  fs.writeFileSync(path.join(dir, "in.json"), JSON.stringify(base));
  const r = spawnSync("python3", [path.join(ROOT, "scripts/build-flow-map.py"), "--base", path.join(dir, "in.json"), "--out", path.join(dir, "out"), "--forms", "landscape"],
    { encoding: "utf8", env: { ...process.env, PYTHONDONTWRITEBYTECODE: "1" } });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, new RegExp(`${cat.length} nodes, ${edges.length} edges`));
  const out = (ext) => fs.readFileSync(path.join(dir, "out", `ui-flow-map.${ext}`), "utf8");
  const json = JSON.parse(out("json"));
  assert.equal(json.edges.length, edges.length);
  assert.equal(json.stats.edges, edges.length);
  assert.equal((out("svg").match(/<path /g) || []).length, edges.length, "one drawn path per edge");
  assert.match(out("svg"), new RegExp(`${cat.length} nodes, ${edges.length} edges`));
  assert.equal((out("mmd").match(/-->/g) || []).length, edges.length);
  assert.match(out("mmd"), /settingscontrols -->\|"#pm-advanced"\| advanced/);
  assert.match(out("html"), /"from": "garageteam", "to": "teampicker"/);
});
