// node --test tests/*.test.mjs — flow-map edge derivation (scripts/capture/flow-edges.mjs) on a fixture
// catalog, and build-flow-map.py drawing those edges. No browser, no f1-game checkout.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { stripNoise, helperNames, helperBodies, openSteps, deriveEdges, restrictEdges, loadCatalog, checkEdges, isHook, triggerOf,
  validateOverrides, applyOverrides, edgeWarnings, buttonTexts, titleDoors, ghostDoors, stepText, labelEdges, flowGraph } from "../scripts/capture/flow-edges.mjs";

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
  assert.deepEqual(steps, ["#mb-settings", "openGarageTab(team)", "#cs-team-card", "#rs-quali-sel=quali", "apex.race", "show:#pausemenu",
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
  assert.deepEqual([by.hudtouch.from, by.hudtouch.derived, by.hudtouch.entry], ["title", "root", "hook"]);
  assert.deepEqual([by.orphan.from, by.orphan.derived, by.orphan.trigger, by.orphan.entry], ["title", "root", "y", "hook"], "trigger = last UI step");
  assert.deepEqual([by.advanced.entry, by.advanced.path], ["ui", ["#pm-advanced"]]);
  // every node reaches title by following parents
  const parent = new Map(e.map((x) => [x.to, x.from]));
  for (const { id } of cat) { let n = id, hops = 0; while (n !== "title") { n = parent.get(n); assert.ok(n && ++hops < cat.length, `${id} reaches title`); } }
});

test("deriveEdges reads a long route a few times, not once per prefix (#88: a minute of every shoot job)", () => {
  let reads = 0;
  const counted = (steps) => new Proxy(steps, { get: (t, k, self) => { if (typeof k === "string" && /^\d+$/.test(k)) reads++; return Reflect.get(t, k, self); } });
  const N = 1000, hook = Array.from({ length: N }, (_, i) => `apex.step${i}`);
  const cat = [["title", []], ["long", ["#mb-race", ...hook]], ["longer", ["#mb-race", ...hook, "#sel-go"]], ["fork", ["#mb-race", ...hook.slice(0, -2), "#other", "#end"]]]
    .map(([id, steps]) => ({ id, steps: counted(steps) }));
  assert.deepEqual(deriveEdges(cat).map((e) => [e.from, e.to, e.derived]), [["title", "long", "root"], ["long", "longer", "prefix"], ["title", "fork", "root"]]);
  assert.ok(reads < 50 * N, `${reads} step reads for three routes of ${N} steps`);
});

test("openSteps expands a helper once per set of arguments, however many routes and helpers reach it", () => {
  const bodies = helperBodies(`function a(p) { b(p); b(p); }\nfunction b(p) { c(p, "x"); c(p, "x"); c(p, "y"); }\nfunction c(p, tab) { p.click(menuDoor("settings").firstClick); p.click(\`#t-\${tab}\`); }`);
  let doors = 0;
  const opts = { door: () => { doors++; return "#mb-settings"; }, helpers: new Set(["a", "b", "c"]), bodies, memo: new Map() };
  const b = ["x", "x", "y"].flatMap((t) => ["#mb-settings", `#t-${t}`]);
  for (let i = 0; i < 3; i++) assert.deepEqual(openSteps("async (p) => { a(p); }", opts), [...b, ...b]);
  assert.equal(doors, 2, "one expansion for c(x), one for c(y)");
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
  assert.deepEqual(cat.find((s) => s.id === "select").steps, ["#mb-race", "#c-{circuit}"], "a declared helper is expanded from its body");
  assert.deepEqual(cat.find((s) => s.id === "garageteam").steps, ["#mb-garage", "#cs-tab-team"], "template argument bound to the helper's parameter");
  assert.deepEqual(cat.find((s) => s.id === "pause").steps, ["apex.race", "show:#pausemenu"]);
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
  const r = spawnSync("python3", [path.join(ROOT, "scripts/site/build-flow-map.py"), "--base", path.join(dir, "in.json"), "--out", path.join(dir, "out"), "--forms", "landscape"],
    { encoding: "utf8", env: { ...process.env, PYTHONDONTWRITEBYTECODE: "1" } });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, new RegExp(`${cat.length} nodes, ${edges.length} edges`));
  const out = (ext) => fs.readFileSync(path.join(dir, "out", `ui-flow-map.${ext}`), "utf8");
  const json = JSON.parse(out("json"));
  assert.equal(json.edges.length, edges.length);
  assert.equal(json.stats.edges, edges.length);
  assert.equal((out("svg").match(/<path /g) || []).length, edges.length, "one drawn path per edge");
  assert.match(out("svg"), new RegExp(`${cat.length} nodes, ${edges.length} edges`));
  assert.equal((out("mmd").match(/(--|-\.-)>/g) || []).length, edges.length);
  assert.match(out("mmd"), /title -\.->\|"show:#pausemenu"\| pause/, "a hook route is a dashed arrow");
  assert.match(out("mmd"), /settingscontrols -->\|"#pm-advanced"\| advanced/);
  assert.match(out("html"), /"from": "garageteam", "to": "teampicker"/);
});

// ---- issue #75: hook steps, trigger = last UI step, helper expansion, overrides, ghosts, reach ----

// The shapes of f1-game's real route helpers (tools/ui/menu-screens.mjs at 821d4d3bd2), cut down.
const HELPERS_SRC = `
async function openVisualTuner(p, tunerId, timeout = 15000) {
  await p.evaluate(() => document.getElementById("pm-open-visual")?.click());
  await p.waitForFunction(() => !document.getElementById("pm-panel-visual").hidden, null, { polling: 100, timeout });
  await p.evaluate(() => { if (!document.getElementById("pm-visual-tuners")?.open) document.querySelector("#pm-visual-tuners > summary")?.click(); });
  await p.evaluate((id) => document.getElementById(id)?.click(), tunerId);
}
export async function enterMonza(p, timeout = 40000) {
  const live = await p.evaluate(monzaLive);
  if (!live) await p.evaluate(async () => { await window.__apex.race("monza"); });
}
async function openFieldFold(p) {
  const shut = await p.evaluate(() => true);
  if (shut) { await p.click("#rs-fold-field-sum"); }
}
export async function openGarageTab(p, tab) {
  await p.click("#mb-garage");
  await p.waitForSelector('#carsetup:not([hidden])', { timeout: 60000 });
  const chooser = p.locator("#cs-category");
  if (await chooser.count() && await chooser.isVisible()) await chooser.selectOption(tab);
  else await p.evaluate(id => document.getElementById(id).click(), \`cs-tab-\${tab}\`);
}
async function openPhotoStudio(p, source) {
  const was = await p.evaluate(() => window.__apex.headless());
  try {
    await p.evaluate(() => { window.__apex.headless(false); document.getElementById("mb-photo").click(); });
    if (source === "home-track") {
      await p.selectOption("#photo-studio:not([hidden]) #ps-subject", "circuit", { timeout: 90000 });
    }
    await p.evaluate(() => window.__apex.awaitPresent(30000));
  } finally { await p.evaluate((h) => window.__apex.headless(h), was); }
}`;
const H = { helpers: helperNames(HELPERS_SRC), bodies: helperBodies(HELPERS_SRC) };
const steps = (src) => openSteps(src, H);

test("isHook separates test entry points from taps", () => {
  for (const t of ["enterMonza", "apex.go", "show:#pausemenu", "SurveyHud.apply", "LoadingScreen.create", "SettingsNav.showDirect(practice)", "prepareCareerOffers", "clickCareerOffersGo"])
    assert.ok(isHook(t), t);
  for (const t of ["#mb-race", "#rs-quali-sel=quali", "text:SEASON BY SEASON", "pickCircuit", "#pm-visual-tuners > summary"]) assert.ok(!isHook(t), t);
  assert.equal(triggerOf(["#rs-fold-field-sum", "#rs-quali-sel=quali", "#rs-go"]), "#rs-go");
  assert.equal(triggerOf(["enterMonza", "apex.go"]), "apex.go", "no UI step: the last step");
});

test("helpers expand from their own bodies with bound arguments; hooks inside a helper are dropped", () => {
  assert.deepEqual(steps(`async (p) => { await enterMonza(p); await p.evaluate(() => { document.getElementById("pausemenu").hidden = false; });
    await p.click("#pm-settings"); await openVisualTuner(p, "pm-lighting"); }`),
  ["enterMonza", "show:#pausemenu", "#pm-settings", "#pm-open-visual", "#pm-visual-tuners > summary", "#pm-lighting"], "openVisualTuner: 3 hops, enterMonza stays a hook");
  assert.deepEqual(steps(`async (p) => { await openGarageTab(p, "team"); }`), ["#mb-garage", "#cs-tab-team"]);
  assert.deepEqual(steps(`(p) => openPhotoStudio(p, "home")`), ["#mb-photo"], "branch for another source pruned, __apex setup dropped");
  assert.deepEqual(steps(`(p) => openPhotoStudio(p, "home-track")`), ["#mb-photo", "#photo-studio:not([hidden]) #ps-subject=circuit"]);
  assert.deepEqual(steps(`async (p) => { await p.click("#mb-race"); await openFieldFold(p); await p.click("#rs-duel-open"); }`), ["#mb-race", "#rs-fold-field-sum", "#rs-duel-open"]);
});

// The catalog of issue #75's spot-checks, as flow-edges reads f1-game 821d4d3bd2.
const RACE = ["enterMonza", "apex.go", "apex.jump"];
const CAT75 = [
  { id: "title", steps: [] },
  { id: "select", steps: ["#mb-race", "pickCircuit"] },
  { id: "season-setup", steps: ["#mb-season", "#sel-customise"] },
  { id: "racesettings", steps: ["#mb-race", "#sel-go"] },
  { id: "duelpicker", steps: ["#mb-race", "#sel-go", "#rs-fold-field-sum", "#rs-duel-open"] },
  { id: "quali", steps: ["#mb-race", "#sel-go", "#rs-fold-field-sum", "#rs-quali-sel=quali", "#rs-go"] },
  { id: "hud", steps: ["SurveyHud.apply"] },
  { id: "pause", steps: [...RACE, "show:#pausemenu"] },
  { id: "standings", steps: [...RACE, "show:#pausemenu", "#pm-standings"] },
  { id: "lightingtuner", steps: [...RACE, "show:#pausemenu", "#pm-settings", "#pm-open-visual", "#pm-visual-tuners > summary", "#pm-lighting"] },
  { id: "cameratuner", steps: [...RACE, "show:#pausemenu", "#pm-settings", "#pm-open-visual", "#pm-visual-tuners > summary", "#pm-camtune"] },
  { id: "photocontrols", steps: [...RACE, "show:#pausemenu", "#pm-settings", "#pm-open-visual", "#pm-visual-tuners > summary", "#pm-lighting", "#pc-toggle"] },
  { id: "hudtouch", steps: [...RACE, "apex.snapCam"] },
  { id: "hudbuttons", steps: [...RACE, "apex.snapCam"] },
  { id: "careerhub", steps: ["apex.career"] },
  { id: "careerhistory", steps: ["apex.career", "text:SEASON BY SEASON"] },
];

test("pause -> HUD direction: a hook-only shared prefix never picks a parent (rule 1b)", () => {
  const by = Object.fromEntries(deriveEdges(CAT75).map((e) => [e.to, e]));
  assert.notEqual(by.hudtouch.from, "pause", "the HUD is not a child of pause");
  assert.deepEqual([by.hudtouch.from, by.hudtouch.entry, by.hudtouch.derived], ["title", "hook", "root"]);
  assert.deepEqual([by.pause.from, by.pause.entry], ["title", "hook"]);
  assert.deepEqual([by.standings.from, by.standings.entry, by.standings.trigger], ["pause", "ui", "#pm-standings"], "a UI step past a hook prefix still links");
  assert.deepEqual([by.careerhistory.from, by.careerhistory.entry], ["careerhub", "ui"]);
  // with the overrides the HUD becomes pause's parent and the steering screens its variants
  const ov = { parents: { pause: { from: "hud", trigger: "#pausebtn" } }, variants: { hud: [{ group: "steering", of: ["hudtouch", "hudbuttons"], entry: "ui" }] } };
  const { edges, nodes } = applyOverrides(deriveEdges(CAT75), ov, CAT75.map((s) => s.id));
  const o = Object.fromEntries(edges.map((e) => [e.to, e]));
  assert.deepEqual([o.pause.from, o.pause.trigger, o.pause.entry, o.pause.derived], ["hud", "#pausebtn", "ui", "override"]);
  assert.deepEqual(o.pause.testRoute, [...RACE, "show:#pausemenu"], "the hook route is kept for reference");
  assert.deepEqual([o.hudtouch.from, o.hudtouch.kind, o.hudbuttons.from, o.hudbuttons.kind], ["hud", "variant", "hud", "variant"]);
  assert.deepEqual(nodes.hudtouch, { kind: "variant", variantOf: "hud", variantGroup: "steering" });
  assert.equal(edges.filter((e) => e.to === "pause").length, 1, "the override replaces the derived edge");
});

test("trigger labels name the player's action (last UI step) and path keeps every residual step", () => {
  const by = Object.fromEntries(deriveEdges(CAT75).map((e) => [e.to, e]));
  assert.deepEqual([by.quali.from, by.quali.trigger, by.quali.path], ["racesettings", "#rs-go", ["#rs-fold-field-sum", "#rs-quali-sel=quali", "#rs-go"]]);
  assert.deepEqual([by.duelpicker.from, by.duelpicker.trigger], ["racesettings", "#rs-duel-open"]);
  assert.notEqual(by.quali.trigger, by.duelpicker.trigger, "no longer both openFieldFold");
  assert.deepEqual([by["season-setup"].from, by["season-setup"].trigger, by["season-setup"].path, by["season-setup"].derived],
    ["title", "#sel-customise", ["#mb-season", "#sel-customise"], "path"]);
  assert.deepEqual([by.lightingtuner.from, by.lightingtuner.trigger, by.lightingtuner.path],
    ["pause", "#pm-lighting", ["#pm-settings", "#pm-open-visual", "#pm-visual-tuners > summary", "#pm-lighting"]], "helper hops are in the path");
  assert.equal(by.cameratuner.from, "pause", "a sibling tuner under Visual Studio, not a tab of lighting");
  assert.equal(by.cameratuner.kind, "nav");
  const texts = { "pm-lighting": "LIGHTING TUNER…", "pm-settings": "SETTINGS…", "rs-go": "START RACE", "rs-quali-sel=quali": "Qualifying" };
  const l = Object.fromEntries(labelEdges(deriveEdges(CAT75), texts).map((e) => [e.to, e]));
  assert.equal(l.lightingtuner.triggerText, "LIGHTING TUNER…");
  assert.deepEqual(l.lightingtuner.pathText, ["SETTINGS…", null, "▸ fold", "LIGHTING TUNER…"]);
  assert.deepEqual(l.quali.pathText, [null, "Qualifying", "START RACE"]);
  assert.equal(l.pause.triggerText, null, "a hook has no button text");
});

test("validateOverrides fails loudly on unknown ids, keys, kinds and entries", () => {
  const ids = CAT75.map((s) => s.id).concat(["hudmock-shipped-tv"]);
  const ok = { parents: { pause: { from: "hud", trigger: "#pausebtn" } }, edges: [{ from: "title", to: "select", trigger: "#mb-race" }],
    back: [{ from: "pause", to: "title", trigger: "#pm-quit" }], variants: { hud: [{ of: ["hudmock-*", "hudtouch"] }] }, labels: { quali: "Q" } };
  assert.deepEqual(validateOverrides(ok, ids).errors, []);
  const bad = validateOverrides({
    parents: { gone: { from: "hud", trigger: "#x" }, pause: { from: "nope", trigger: "#x", entry: "magic" }, quali: { from: "title" } },
    edges: [{ from: "title", to: "ghost", trigger: "#t", kind: "weird" }], back: [{ from: "pause", to: "zzz", trigger: "#b" }],
    variants: { hud: [{ of: ["hudmock-none-*"] }] }, labels: { renamed: "X" }, extra: 1,
  }, ids).errors.join("\n");
  for (const re of [/unknown key "extra"/, /parents\[gone\]: unknown screen id "gone"/, /unknown screen id "nope"/, /entry "magic"/, /parents\[quali\]: no trigger/,
    /edges\[0\]: unknown screen id "ghost"/, /kind "weird"/, /back\[0\]: unknown screen id "zzz"/, /"hudmock-none-\*" matches no screen id/, /labels\[renamed\]/])
    assert.match(bad, re);
  const w = validateOverrides(ok, ids, { selectors: new Set(["pausebtn", "mb-race"]) }).warnings;
  assert.deepEqual(w, ["flow-overrides back[0]: trigger #pm-quit is not an id in index.html (built at runtime?)"]);
});

test("config/flow-overrides.json is valid against the fixture's shape and names only real kinds", () => {
  const ov = JSON.parse(fs.readFileSync(path.join(ROOT, "config/flow-overrides.json"), "utf8"));
  const named = new Set([...Object.keys(ov.parents), ...Object.values(ov.parents).map((p) => p.from), ...ov.edges.flatMap((e) => [e.from, e.to]),
    ...ov.back.flatMap((e) => [e.from, e.to]), ...Object.keys(ov.variants), ...Object.values(ov.variants).flat().flatMap((v) => v.of.filter((x) => !x.includes("*"))),
    ...Object.keys(ov.labels)].filter((x) => !x.startsWith("_")));
  // every id it names, as the catalog would know them: validation passes; drop one and it fails
  const ids = [...named, "hudmock-shipped-tv"];
  assert.deepEqual(validateOverrides(ov, ids).errors, []);
  assert.match(validateOverrides(ov, ids.filter((x) => x !== "careerhub")).errors.join("\n"), /unknown screen id "careerhub"/);
});

test("flow-overrides: photocontrols hangs off the lighting tuner's FREE CAMERA, not #pm-photo (that opens Photo Studio)", () => {
  const ov = JSON.parse(fs.readFileSync(path.join(ROOT, "config/flow-overrides.json"), "utf8"));
  assert.deepEqual([ov.parents.photocontrols.from, ov.parents.photocontrols.trigger], ["lightingtuner", "#pc-toggle"]);
  assert.ok(!Object.values(ov.parents).some((p) => p.trigger === "#pm-photo"), "#pm-photo is the in-race Photo Studio door (archive recipe pausephoto)");
  const ex = JSON.parse(fs.readFileSync(path.join(ROOT, "config/extra-screens.json"), "utf8"));
  assert.equal(ex.screens.find((r) => r.id === "pausephoto").root, "#photo-studio");
  assert.ok(ex.edges.some((e) => e.from === "pausephoto" && e.to === "photocontrols"));
});

test("applyOverrides: shortcut and back edges are extra, restrictEdges keeps them only between captured screens", () => {
  const ov = { edges: [{ from: "title", to: "standings", trigger: "#mb-standings" }], back: [{ from: "standings", to: "pause", trigger: "#st-close" }] };
  const { edges } = applyOverrides(deriveEdges(CAT75), ov, CAT75.map((s) => s.id));
  const extra = edges.filter((e) => e.kind === "shortcut" || e.kind === "back");
  assert.deepEqual(extra.map((e) => [e.from, e.to, e.kind, e.entry]), [["title", "standings", "shortcut", "ui"], ["standings", "pause", "back", "ui"]]);
  assert.equal(edges.filter((e) => e.kind !== "shortcut" && e.kind !== "back").length, CAT75.length - 1, "still a spanning tree underneath");
  const r = restrictEdges(edges, ["title", "standings"]);
  assert.deepEqual(r.filter((e) => e.to === "standings").map((e) => [e.from, e.kind]).sort(), [["title", "nav"], ["title", "shortcut"]],
    "tree edge climbs to the captured ancestor; the back edge to uncaptured pause is dropped");
});

test("edgeWarnings: screens reachable only through hooks, identical step lists, cycles", () => {
  const w = edgeWarnings(deriveEdges(CAT75), CAT75, { max_hook_only: 2 }).join("\n");
  assert.match(w, /screens are reachable only through test hooks \(max 2\): .*pause.*standings/);
  assert.match(w, /identical open\(\) routes: hudtouch, hudbuttons/);
  assert.deepEqual(edgeWarnings([{ from: "a", to: "b" }, { from: "b", to: "a" }], [{ id: "a", steps: ["x"] }, { id: "b", steps: ["y"] }]).filter((x) => /cycle/.test(x)).length, 2);
  const fixed = applyOverrides(deriveEdges(CAT75), { parents: { hud: { from: "title", trigger: "#x" }, pause: { from: "hud", trigger: "#pausebtn" },
    careerhub: { from: "title", trigger: "#c" } }, variants: { hud: [{ of: ["hudtouch", "hudbuttons"], entry: "hook" }] } }, CAT75.map((s) => s.id)).edges;
  assert.doesNotMatch(edgeWarnings(fixed, CAT75).join("\n"), /only through test hooks/, "variants and overridden parents clear the warning");
});

test("button text, title doors and ghost nodes from index.html", () => {
  const page = `<div id="menu-buttons">
    <button id="mb-race" class="bigbtn" aria-label="Race — Pick a circuit"><svg><path d="M0"/></svg>RACE<span>x</span></button>
    <button id="mb-tt" class="bigbtn"><svg viewBox="0"><path/></svg><span class="t">TIME TRIAL</span><span class="sub">You vs the clock</span></button>
    <button id="mb-settings">SETTINGS</button><button id="pm-open-visual"><b>VISUAL STUDIO&hellip;</b><small>Camera tuning</small></button>
    <select id="rs-quali-sel"><option value="off">Off</option><option value="quali">Qualifying</option></select></div>`;
  const texts = buttonTexts(page);
  assert.equal(texts["mb-race"], "Race", "aria-label up to its gloss");
  assert.equal(texts["mb-tt"], "TIME TRIAL", "first text run, subtitle left out");
  assert.equal(texts["pm-open-visual"], "VISUAL STUDIO…");
  assert.equal(texts["rs-quali-sel=quali"], "Qualifying");
  assert.equal(stepText("#rs-quali-sel=quali", texts), "Qualifying");
  assert.equal(stepText("#gear-sel=manual", texts), "MANUAL");
  assert.equal(stepText("#dh-tab-live", texts), "LIVE");
  assert.equal(stepText("text:HOW (CAREER|MY TEAM) WORKS", texts), "HOW CAREER WORKS");
  assert.equal(stepText("apex.go", texts), null);
  const doors = titleDoors(page, `const DESTINATION_GROUPS = [["menu-primary", "Play", ["mb-race", "mb-tt"]], ["menu-secondary", "Utilities", ["mb-settings"]]];`);
  assert.deepEqual(doors.map((d) => [d.id, d.text, d.group]), [["mb-race", "Race", "Play"], ["mb-tt", "TIME TRIAL", "Play"], ["mb-settings", "SETTINGS", "Utilities"]]);
  const edges = [{ from: "title", to: "select", trigger: "pickCircuit", path: ["#mb-race", "pickCircuit"] }, { from: "title", to: "settings", trigger: "#mb-settings" }];
  assert.deepEqual(ghostDoors(doors, edges), [{ id: "ghost:mb-tt", door: "#mb-tt", label: "TIME TRIAL", group: "Play", from: "title" }]);
  assert.deepEqual(ghostDoors(doors, edges, { exclude: ["mb-tt"] }), []);
});

test("flowGraph on the fixture checkout: overrides applied, ghosts found, a stale override fails", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "f1g-"));
  fs.cpSync(FIXTURE, dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "index.html"), `<button id="mb-race">RACE</button><button id="mb-settings">SETTINGS</button><button id="mb-data">DATA</button><button id="mb-garage">GARAGE</button><button id="mb-watch">WATCH</button><button id="pm-standings">STANDINGS</button>`);
  const catalog = await loadCatalog(dir, fs);
  const ov = { parents: { pause: { from: "racesettings", trigger: "#rs-go", entry: "synthetic" } } };
  const g = flowGraph({ catalog, f1Game: dir, fs, overrides: ov, rule: { min_prefix_ratio: 0.6 } });
  assert.deepEqual(g.errors, []);
  assert.deepEqual(g.ghosts.map((x) => x.id), ["ghost:mb-watch"]);
  const pause = g.edges.find((e) => e.to === "pause");
  assert.deepEqual([pause.from, pause.entry, pause.testRoute], ["racesettings", "synthetic", ["apex.race", "show:#pausemenu"]]);
  assert.equal(g.edges.find((e) => e.to === "standings").triggerText, "STANDINGS");
  const stale = flowGraph({ catalog, f1Game: dir, fs, overrides: { parents: { renamedscreen: { from: "title", trigger: "#x" } } } });
  assert.match(stale.errors.join("\n"), /unknown screen id "renamedscreen"/);
});

test("build-flow-map.py: reach per node, ghosts, variant/label meta, edge styles, outline, thumbnails, reach.md", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "flowmap2-"));
  const nodes = ["title", "select", "racesettings", "hud", "pause", "standings", "hudtouch", "customize"].map((id) => ({ id, label: id, category: "Play" }));
  const edges = [
    { from: "title", to: "select", kind: "nav", trigger: "pickCircuit", path: ["#mb-race", "pickCircuit"], pathText: ["RACE", null], entry: "ui" },
    { from: "select", to: "racesettings", kind: "nav", trigger: "#sel-go", path: ["#sel-go"], pathText: ["RACE SETUP"], triggerText: "RACE SETUP", entry: "ui" },
    { from: "racesettings", to: "hud", kind: "nav", trigger: "lights out", triggerText: "Race starts", path: ["lights out"], entry: "synthetic" },
    { from: "hud", to: "pause", kind: "nav", trigger: "#pausebtn", triggerText: "Pause", path: ["#pausebtn"], entry: "ui" },
    { from: "pause", to: "standings", kind: "nav", trigger: "#pm-standings", path: ["#pm-standings"], pathText: ["STANDINGS"], entry: "ui" },
    { from: "hud", to: "hudtouch", kind: "variant", trigger: "#pm-steer-sel=touch", path: ["#pm-steer-sel=touch"], entry: "ui" },
    { from: "title", to: "customize", kind: "nav", trigger: "apex.x", path: ["apex.x"], entry: "hook" },
    { from: "pause", to: "title", kind: "back", trigger: "#pm-quit", path: ["#pm-quit"], entry: "ui" },
    { from: "title", to: "pause", kind: "shortcut", trigger: "#x", path: ["#x"], entry: "ui" },
  ];
  const base = { build: "b", nodes, edges, ghosts: [{ id: "ghost:mb-tt", door: "#mb-tt", label: "Time Trial", group: "Play", from: "title" }],
    nodeMeta: { hudtouch: { kind: "variant", variantOf: "hud" }, customize: { label: "My Team identity" } } };
  fs.writeFileSync(path.join(dir, "in.json"), JSON.stringify(base));
  // a compare page beside the flow map: thumbnails from its data (landscape first)
  fs.mkdirSync(path.join(dir, "compare"));
  const cmp = { pairs: [{ id: "select__portrait", screen: "select", viewport: "portrait", img: { defaultThumb: "../../../assets/p.webp" } },
    { id: "select__landscape", screen: "select", viewport: "landscape", img: { defaultThumb: "../../../assets/l.webp" } }],
    singles: [{ id: "hud__landscape", screen: "hud", viewport: "landscape", single: "bryce", img: { bryceThumb: "web/bryce/landscape/hud.thumb.webp" } }] };
  fs.writeFileSync(path.join(dir, "compare/index.html"), `<script id="apex-data" type="application/json">${JSON.stringify(cmp)}</script>`);
  const r = spawnSync("python3", [path.join(ROOT, "scripts/site/build-flow-map.py"), "--base", path.join(dir, "in.json"), "--out", path.join(dir, "out"),
    "--compare", path.join(dir, "compare/index.html"), "--png"], { encoding: "utf8", env: { ...process.env, PYTHONDONTWRITEBYTECODE: "1" } });
  assert.equal(r.status, 0, r.stderr);
  const out = (ext) => fs.readFileSync(path.join(dir, "out", `ui-flow-map.${ext}`), "utf8");
  const json = JSON.parse(out("json"));
  const n = Object.fromEntries(json.nodes.map((x) => [x.id, x]));
  assert.deepEqual([n.standings.reach.depth, n.standings.reach.taps, n.standings.reach.hookOnly], [5, 5, false], "the synthetic hop counts toward depth, not taps");
  assert.equal(n.standings.reach.breadcrumb, "RACE › pickCircuit › RACE SETUP › (Race starts) › Pause › STANDINGS");
  assert.deepEqual(n.standings.reach.steps.map((s) => s.to), ["select", "racesettings", "hud", "pause", "standings"], "back/shortcut edges never form the route");
  assert.equal(n.customize.reach.hookOnly, true);
  assert.match(n.customize.reach.breadcrumb, /⟨test hook: apex\.x⟩/);
  assert.equal(n.customize.label, "My Team identity", "nodeMeta label applied");
  assert.deepEqual([n.hudtouch.kind, n.hudtouch.variantOf], ["variant", "hud"]);
  assert.equal(n.title.reach.depth, 0);
  assert.deepEqual([n.select.thumb, n.select.compare], ["../../../assets/l.webp", "../compare/#pair=select__landscape"]);
  assert.equal(n.hud.thumb, "../compare/web/bryce/landscape/hud.thumb.webp", "linked-mode paths rebased onto compare/");
  assert.deepEqual([json.stats.ghosts, json.stats.hookOnlyNodes, json.stats.maxDepth, json.stats.edgesByKind.back, json.stats.edgesByEntry.synthetic], [1, 1, 5, 1, 1]);
  assert.equal(json.ghosts.length, 1, "ghosts kept as their own list, not nodes");
  assert.equal(json.stats.nodes, nodes.length);
  const svg = out("svg");
  assert.equal((svg.match(/<path /g) || []).length, edges.length + 1, "one path per edge plus the ghost door");
  assert.match(svg, /<path d="[^"]+" stroke="#9ca3af" stroke-dasharray="6 4" data-kind="nav" data-entry="hook">/, "hook route dashed");
  assert.match(svg, /stroke="#f87171" stroke-dasharray="5 4" data-kind="back"/);
  assert.match(svg, /Time Trial[\s\S]*#mb-tt · not captured/);
  const html = out("html");
  assert.match(html, /id="tOutline" class="on"/);
  assert.match(html, /Tap path:/);
  const js = html.slice(html.lastIndexOf("<script>") + 8, html.lastIndexOf("</script>"));
  assert.doesNotThrow(() => new Function(js));
  assert.match(out("reach.md"), /\*\*standings\*\* \(`standings`\), depth 5, 5 taps: RACE › pickCircuit › RACE SETUP › \(Race starts\) › Pause › STANDINGS/);
  assert.match(out("reach.md"), /Time Trial \(`#mb-tt`, Play\)/);
  assert.match(out("mmd"), /pause -\.->\|"back: #pm-quit"\| title/);
  if (fs.existsSync(path.join(dir, "out", "ui-flow-map.png"))) assert.ok(fs.statSync(path.join(dir, "out", "ui-flow-map.png")).size > 1000, "png drawn with dashed edges");
});

test("build-flow-map.py: a shot screen missing from the flow map gets an area from config/flow-areas.json, no guessed parent", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "flowmap3-"));
  fs.mkdirSync(path.join(dir, "cap/images/default/landscape"), { recursive: true });
  for (const id of ["title", "lightingtuner", "garagecam"]) fs.writeFileSync(path.join(dir, "cap/images/default/landscape", `${id}.png`), "x");
  fs.writeFileSync(path.join(dir, "in.json"), JSON.stringify({ build: "b", nodes: [{ id: "title", label: "Title", category: "Main Menus" }], edges: [] }));
  const r = spawnSync("python3", [path.join(ROOT, "scripts/site/build-flow-map.py"), "--base", path.join(dir, "in.json"), "--gallery", path.join(dir, "cap"), "--out", path.join(dir, "out")],
    { encoding: "utf8", env: { ...process.env, PYTHONDONTWRITEBYTECODE: "1" } });
  assert.equal(r.status, 0, r.stderr);
  const json = JSON.parse(fs.readFileSync(path.join(dir, "out/ui-flow-map.json"), "utf8"));
  const cat = Object.fromEntries(json.nodes.map((x) => [x.id, x.category]));
  assert.deepEqual(cat, { title: "Main Menus", garagecam: "Garage", lightingtuner: "Create" });
  assert.equal(json.edges.length, 0);
  assert.equal(json.nodes.find((x) => x.id === "garagecam").reach, null);
  assert.match(r.stderr, /garagecam was shot but is not in the flow map/);
});
