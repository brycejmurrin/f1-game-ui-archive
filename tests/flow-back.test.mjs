// node --test tests/*.test.mjs — flow-map back edges from f1-game's close/escape wiring
// (scripts/capture/flow-back.mjs, #129 W8) and dead ends in build-flow-map.py. No browser, no checkout.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { elementSlice, layerWiring, jsDoors, jsDoorTexts, backEdges, withBackEdges, recipeRoots } from "../scripts/capture/flow-back.mjs";
import { validateOverrides } from "../scripts/capture/flow-edges.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

const HTML = `
<main id="overlay"><button id="mb-race">RACE</button><button id="mb-settings">SETTINGS</button></main>
<div id="select" data-esc-close="sel-back"><div class="x"><div><button id="sel-go">GO</button></div></div><button id="sel-back">BACK</button></div>
<dialog id="race-settings" data-esc-close="rs-cancel"><button id="rs-cancel">BACK</button></dialog>
<div id="carsetup" data-esc-close="cs-back"><button id="cs-back">BACK</button><button id="cs-done">DONE</button></div>
<dialog id="pmsettings" data-esc-close="pm-settings-close"><button id="pm-settings-close">BACK</button></dialog>
<dialog id="pausemenu" data-esc-close="pm-resume"><button id="pm-resume">RESUME</button><button id="pm-quit">QUIT</button></dialog>
<dialog id="results" data-esc="none"><button id="res-menu">MENU</button></dialog>
<div id="loading" data-esc="none"></div>
<div id="hud"><button id="pausebtn">II</button></div>
<div id="howtoplay"><button id="htp-close">CLOSE</button></div>
<div id="photo-studio"></div>`;

const JS = [
  `function build(G) { const root = G.$("photo-studio"); const done = button("DONE", () => close(true), "ps-close");\n root.setAttribute("data-esc-close", "ps-close"); }`,
  `function ttGarageDoor(on) { if (on) els.results.setAttribute("data-esc-close", "res-garage"); }`,
  `const r = el("div", { id: "thumb-trainer", role: "region", "data-esc-close": "tt-back" });`,
];

test("elementSlice follows nesting of the same tag; layerWiring reads the door, the gate and close buttons", () => {
  assert.match(elementSlice(HTML, "select"), /sel-back">BACK<\/button><\/div>$/);
  assert.equal(elementSlice(HTML, "nope"), "");
  assert.deepEqual(layerWiring(HTML, "select"), { door: "sel-back", escNone: false, closeButtons: ["sel-back"] });
  assert.deepEqual(layerWiring(HTML, "results"), { door: null, escNone: true, closeButtons: [] });
  assert.deepEqual(layerWiring(HTML, "howtoplay"), { door: null, escNone: false, closeButtons: ["htp-close"] });
  assert.equal(layerWiring(HTML, "missing"), null);
});

test("jsDoors binds setAttribute to the variable's element; unknown bindings (els.results) are skipped", () => {
  assert.deepEqual(jsDoors(JS, ["photo-studio", "results", "thumb-trainer"]), { "photo-studio": "ps-close", "thumb-trainer": "tt-back" });
  assert.deepEqual(jsDoorTexts(JS, ["ps-close", "nope"]), { "ps-close": "DONE" });
});

test("backEdges: door -> where the layer was opened from; same-layer states inherit; stacks; overrides win", () => {
  const edges = [
    { from: "title", to: "select", kind: "nav" },
    { from: "select", to: "selectseason", kind: "nav" },          // same layer #select: inherits
    { from: "select", to: "racesettings", kind: "nav" },
    { from: "title", to: "garage", kind: "nav" },
    { from: "garage", to: "garageteam", kind: "tab" },            // same layer: inherits
    { from: "select", to: "selectcar", kind: "nav" },             // garage opened from select
    { from: "title", to: "settings", kind: "nav" },
    { from: "settings", to: "settingscontrols", kind: "nav" },    // stack layer: back to settings
    { from: "racesettings", to: "loading", kind: "nav" },
    { from: "loading", to: "hud", kind: "nav", entry: "synthetic" },
    { from: "hud", to: "pause", kind: "nav" },
    { from: "pause", to: "pausequit", kind: "nav" },              // same layer, not a stack: inherits
    { from: "hud", to: "results", kind: "nav", entry: "synthetic" },
    { from: "pause", to: "howtoplay", kind: "nav" },
    { from: "title", to: "photostudio", kind: "nav" },
    { from: "pause", to: "title", kind: "back", trigger: "#pm-quit", derived: "override" },
    { from: "pause", to: "hud", kind: "back", trigger: "#pm-resume", derived: "override" },
  ];
  const roots = { title: "#overlay", select: "#select", selectseason: "#select", racesettings: "#race-settings", garage: "#carsetup", garageteam: "#carsetup",
    selectcar: "#carsetup", settings: "#pmsettings", settingscontrols: "#pmsettings", loading: "#loading", hud: "#hud", pause: "#pausemenu",
    pausequit: "#pausemenu", results: "#results", howtoplay: "#howtoplay", photostudio: "#photo-studio" };
  const r = backEdges({ edges, roots, html: HTML, js: JS, stacks: ["#pmsettings"] });
  const got = r.edges.map((e) => `${e.from}>${e.to} ${e.trigger} ${e.derived}`).sort();
  assert.deepEqual(got, [
    "garage>title #cs-back esc-close",
    "howtoplay>pause #htp-close close-button",
    "photostudio>title #ps-close esc-close",
    "racesettings>select #rs-cancel esc-close",
    "select>title #sel-back esc-close",
    "selectcar>select #cs-back esc-close",
    "settings>title #pm-settings-close esc-close",
    "settingscontrols>settings #pm-settings-close esc-close",
  ]);
  assert.equal(r.edges.find((e) => e.from === "howtoplay").escape, false, "a close button is not an Escape door");
  assert.equal(r.exits.garageteam.via, "garage");
  assert.equal(r.exits.pausequit.via, "pause");
  assert.equal(r.exits.results.escape, "swallowed", "data-esc=none wins over a door JS sets later (TT garage)");
  assert.equal(r.exits.loading.escape, "swallowed");
  assert.equal(r.exits.hud.escape, "none");
  assert.equal(r.exits.photostudio.door, "#ps-close");
});

test("withBackEdges on an f1-game checkout dir; recipeRoots skips screens on other pages", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "f1g-back-"));
  fs.writeFileSync(path.join(dir, "index.html"), HTML);
  fs.mkdirSync(path.join(dir, "js/ui"), { recursive: true });
  fs.writeFileSync(path.join(dir, "js/ui/ps.js"), JS[0]);
  const flow = { nodes: [{ id: "title" }, { id: "photostudio" }, { id: "phonepad" }],
    edges: [{ from: "title", to: "photostudio", kind: "nav" }, { from: "title", to: "phonepad", kind: "nav" }] };
  const roots = { title: "#overlay", photostudio: "#photo-studio", ...recipeRoots([{ id: "phonepad", root: "#pair", ready: { path: "controller.html" } }]) };
  assert.equal(roots.phonepad, undefined);
  const out = withBackEdges(flow, { f1Game: dir, roots });
  const back = out.edges.filter((e) => e.kind === "back");
  assert.deepEqual(back.map((e) => [e.from, e.to, e.triggerText]), [["photostudio", "title", "DONE"]]);
  assert.equal(out.nodes.find((n) => n.id === "photostudio").exit.door, "#ps-close");
  assert.equal(out.nodes.find((n) => n.id === "phonepad").exit, undefined);
});

test("validateOverrides: backStacks must be layer ids", () => {
  assert.deepEqual(validateOverrides({ backStacks: ["#pmsettings"] }, ["title"]).errors, []);
  assert.match(validateOverrides({ backStacks: "pmsettings" }, ["title"]).errors.join(), /backStacks/);
});

test("build-flow-map.py: dead ends (no way back), escape swallowed, layer mates share exits", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "flowback-"));
  const nodes = [
    { id: "title", label: "Title", category: "Main Menus", exit: { layer: "#overlay", escape: "none" } },
    { id: "hud", label: "HUD", category: "In-Race / Post-Race", exit: { layer: "#hud", escape: "none" } },
    { id: "hudlive", label: "HUD live", category: "In-Race / Post-Race", exit: { layer: "#hud", escape: "none" } },
    { id: "pause", label: "Pause", category: "In-Race / Post-Race", exit: { layer: "#pausemenu", door: "#pm-resume", escape: "door" } },
    { id: "results", label: "Results", category: "In-Race / Post-Race", exit: { layer: "#results", escape: "swallowed" } },
    { id: "phonepad", label: "Use as controller", category: "Settings & Utilities" },
  ];
  const edges = [
    { from: "title", to: "hud", kind: "nav", trigger: "lights out", entry: "synthetic" },
    { from: "title", to: "hudlive", kind: "nav", trigger: "#rs-go", entry: "ui" },
    { from: "hud", to: "pause", kind: "nav", trigger: "#pausebtn", entry: "ui" },
    { from: "pause", to: "title", kind: "back", trigger: "#pm-quit", entry: "ui" },
    { from: "hud", to: "results", kind: "nav", trigger: "flag", entry: "synthetic" },
    { from: "results", to: "title", kind: "back", trigger: "#res-menu", entry: "ui" },
    { from: "title", to: "phonepad", kind: "nav", trigger: "#mb-phonepad", entry: "ui" },
  ];
  fs.writeFileSync(path.join(dir, "in.json"), JSON.stringify({ build: "b", nodes, edges }));
  const r = spawnSync("python3", [path.join(ROOT, "scripts/site/build-flow-map.py"), "--base", path.join(dir, "in.json"), "--out", path.join(dir, "out"), "--forms", "landscape"], { encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
  const out = JSON.parse(fs.readFileSync(path.join(dir, "out/ui-flow-map.json"), "utf8"));
  assert.deepEqual(out.stats.deadEnds, ["phonepad"], "hudlive shares #hud with hud, whose pause button leads back");
  assert.deepEqual(out.stats.escapeSwallowed, ["results"]);
  assert.deepEqual(out.nodes.find((n) => n.id === "results").backTo, ["title"]);
  const svg = fs.readFileSync(path.join(dir, "out/ui-flow-map.svg"), "utf8");
  assert.match(svg, /phonepad · 1vp · d1 · DEAD END/);
  assert.match(svg, /stroke="#ff2d55" stroke-width="3"/);
  assert.match(fs.readFileSync(path.join(dir, "out/ui-flow-map.mmd"), "utf8"), /class phonepad deadend/);
  assert.match(fs.readFileSync(path.join(dir, "out/ui-flow-map.reach.md"), "utf8"), /## Dead ends[\s\S]*`phonepad`[\s\S]*## Escape swallowed[\s\S]*`results`\): tap back to title/);
  assert.match(fs.readFileSync(path.join(dir, "out/ui-flow-map.html"), "utf8"), /dead end: no way back/);
});
