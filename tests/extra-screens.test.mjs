// node --test tests/  — scripts/capture/extra-screens.mjs (archive recipe screens, #75). No browser.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import * as x from "../scripts/capture/extra-screens.mjs";
import { loadExtraScreens, extraEdges } from "../scripts/capture/capture.mjs";
import { mergeSummaries } from "../scripts/publish/merge.mjs";
import { extraPlanScreens } from "../scripts/capture/plan.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const DOC = JSON.parse(fs.readFileSync(path.join(ROOT, "config/extra-screens.json"), "utf8"));
const CFG = JSON.parse(fs.readFileSync(path.join(ROOT, "config/capture.json"), "utf8"));
const recipe = (o = {}) => ({ id: "daily", title: "Daily", area: "Play", from: "title", steps: [{ click: "#mb-daily" }], ready: { selector: "#select:not([hidden])" }, ...o });

/** A minimal f1-game checkout: index.html ids plus a js/ file that builds one id at run time. */
function fakeF1(ids = ["mb-daily", "select", "pm-photo", "photo-studio"], jsIds = ["pm-message-history"]) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "extra-f1-"));
  fs.writeFileSync(path.join(dir, "index.html"), ids.map((i) => `<div id="${i}"></div>`).join("\n"));
  fs.mkdirSync(path.join(dir, "js/ui"), { recursive: true });
  fs.writeFileSync(path.join(dir, "js/ui/built.js"), jsIds.map((i) => `el.id = "${i}";`).join("\n"));
  return dir;
}

test("config/extra-screens.json is valid and covers the doors review #75 lists", () => {
  assert.deepEqual(x.validateConfig(DOC), []);
  const ids = DOC.screens.map((r) => r.id);
  for (const id of ["daily", "evening", "weekly", "timetrial", "practice", "watch", "learn", "steerphone", "phonepad", "titlecontinue",
    "pausephoto", "pausehowto", "pauserestart", "pausequit", "pausecheckpoints", "pausemessages", "pauseinputs",
    "selectseason", "selectclassics", "selectcar", "careergarage", "careergo", "hudlive"]) assert.ok(ids.includes(id), id);
  // Flow map v2 (#80) drops a title door's ghost node once an edge's trigger names that door.
  const triggers = new Set(x.flowEdges(DOC.screens, DOC.edges).map((e) => e.trigger));
  for (const door of ["daily", "evening", "weekly", "tt", "practice", "watch", "learn", "standings", "phonepad", "steerphone", "continue"])
    assert.ok(triggers.has(`#mb-${door}`), `no edge names #mb-${door}`);
  assert.ok("hudlive" in CFG.unstable, "the live race HUD is a real race: keep it out of pixel change detection");
});

test("validateConfig rejects malformed recipes", () => {
  const bad = (r) => x.validateConfig({ screens: [r] });
  assert.match(bad(recipe({ id: "Bad Id" })).join(), /id must match/);
  assert.match(bad(recipe({ steps: [] })).join(), /steps\[\] is required/);
  assert.match(bad(recipe({ steps: [{ click: "#a", select: "#b" }] })).join(), /exactly one of/);
  assert.match(bad(recipe({ steps: [{ select: "#a" }] })).join(), /select needs a value/);
  assert.match(bad(recipe({ steps: [{ pause: 60000 }] })).join(), /bad pause/);
  assert.match(bad(recipe({ ready: {} })).join(), /ready needs/);
  assert.match(bad(recipe({ ready: { js: "1" } })).join(), /unknown ready key js/);
  assert.match(bad(recipe({ only: "mouse" })).join(), /only must be/);
  assert.match(bad(recipe({ area: "" })).join(), /area is required/);
  assert.match(x.validateConfig({ screens: [recipe(), recipe()] }).join(), /duplicate id/);
  assert.match(x.validateConfig({ screens: [], edges: [{ from: "a" }] }).join(), /edges\[0\]/);
  assert.deepEqual(x.validateConfig({ screens: [recipe()] }), []);
});

test("selectorIds reads #ids, not attribute values", () => {
  assert.deepEqual(x.selectorIds("#pausemenu details.input-review > summary"), ["pausemenu"]);
  assert.deepEqual(x.selectorIds('#select [data-filter="#nope"].active'), ["select"]);
  assert.deepEqual(x.selectorIds("#carsetup:not([hidden]):not([aria-busy=\"true\"])"), ["carsetup"]);
  assert.deepEqual(x.selectorIds("#pm-checkpoint > summary, #pm-quit.armed"), ["pm-checkpoint", "pm-quit"]);
});

test("checkRecipes: an unknown selector or start screen breaks only that recipe, with a reason", () => {
  const f1 = fakeF1();
  const ids = x.knownIds(f1);
  assert.ok(ids.has("mb-daily") && ids.has("pm-message-history"), "index.html ids and js/ strings");
  const r = x.checkRecipes([
    recipe(),
    recipe({ id: "gone", steps: [{ click: "#mb-gone" }] }),
    recipe({ id: "built", from: "pause", steps: [{ click: "#pm-message-history > summary" }], ready: { selector: "#pm-message-history[open]" } }),
    recipe({ id: "orphan", from: "nosuch" }),
    recipe({ id: "title" }),
  ], { catalog: ["title", "pause"], ids });
  assert.deepEqual(r.ok.map((o) => o.id), ["daily", "built"]);
  const why = Object.fromEntries(r.broken.map((b) => [b.screen, b.reason]));
  assert.match(why.gone, /^recipe broken: #mb-gone not in index.html or js\//);
  assert.match(why.orphan, /^recipe broken: start screen nosuch is not in this SHA's catalog/);
  assert.match(why.title, /catalog now has a screen title/);
});

/** A fake Playwright page that records calls and fails on selectors in `fail`. */
function fakePage({ fail = [], coarse = false, closedDetails = [], hidden = [], media = null } = {}) {
  const calls = [];
  const open = new Set();
  const chk = (sel) => { if (fail.includes(sel)) throw new Error(`page.x: Timeout 15000ms exceeded.\nCall log:\n  - waiting for ${sel}`); };
  return {
    calls,
    click: async (sel) => { calls.push(["click", sel]); chk(sel); const d = closedDetails.find((c) => sel === `${c} > summary`); if (d) open.add(d); },
    selectOption: async (sel, v) => { calls.push(["select", sel, v]); chk(sel); },
    waitForSelector: async (sel, o) => { calls.push(["wait", sel, o?.state]); chk(sel); },
    waitForTimeout: async (ms) => { calls.push(["pause", ms]); },
    isVisible: async (sel) => !hidden.includes(sel),
    waitForFunction: async (fn, arg) => { calls.push(["fn", arg]); if (typeof arg === "string" && closedDetails.includes(arg) && !open.has(arg)) throw new Error("not open"); },
    evaluate: async (fn, arg) => {
      if (fn === x.pointerIs) return media ? media(arg) : arg === x.ONLY_MEDIA.touch ? coarse : !coarse;
      if (typeof arg === "string" && closedDetails.includes(arg)) return open.has(arg);
      return true;
    },
  };
}

test("buildScreen: parent route, then the clicks, then readiness; failures name the recipe step", async () => {
  const parent = { id: "pause", root: "#pausemenu", race: "live", open: async (p) => { p.calls.push(["parent"]); } };
  const r = recipe({ id: "pausephoto", from: "pause", steps: [{ click: "#pm-photo" }], ready: { selector: "#photo-studio:not([hidden])", timeout: 30000 }, root: "#photo-studio" });
  const s = x.buildScreen(r, parent);
  assert.equal(s.id, "pausephoto");
  assert.equal(s.root, "#photo-studio");
  assert.equal(s.race, "live", "inherits the parent's race kind, so it reuses the live race");
  const ok = fakePage();
  await s.open(ok);
  assert.deepEqual(ok.calls, [["parent"], ["click", "#pm-photo"], ["wait", "#photo-studio:not([hidden])", "visible"]]);

  await assert.rejects(s.open(fakePage({ fail: ["#pm-photo"] })), /^Error: recipe broken: pausephoto step 1 \(click #pm-photo\): page.x: Timeout/);
  await assert.rejects(s.open(fakePage({ fail: ["#photo-studio:not([hidden])"] })), /recipe broken: pausephoto ready:/);
  const badParent = x.buildScreen(r, { ...parent, open: async () => { throw new Error("enterMonza timed out\nmore"); } });
  await assert.rejects(badParent.open(fakePage()), (e) => /^parent pause failed for pausephoto: enterMonza timed out$/.test(e.message) && x.skipKind(e.message) === "error");
  assert.equal(x.buildScreen(recipe({ sweep: "last" }), { id: "title", root: "#overlay", open: async () => {} }).race, "tail");
});

test("buildScreen: only touch|fine is n/a on the other pointer; open opens a closed fold once", async () => {
  const title = { id: "title", root: "#overlay", open: async () => {} };
  const s = x.buildScreen(recipe({ id: "phonepad", only: "touch", steps: [{ click: "#mb-phonepad" }] }), title);
  await assert.rejects(s.open(fakePage({ coarse: false })), (e) => x.skipKind(e.message) === "na" && /needs a touch pointer/.test(e.message));
  await s.open(fakePage({ coarse: true }));
  const fold = x.buildScreen(recipe({ steps: [{ open: "#rs-fold-field" }, { select: "#rs-quali-sel", value: "tier" }, { click: "#rs-go" }] }), title);
  const shut = fakePage({ closedDetails: ["#rs-fold-field"] });
  await fold.open(shut);
  assert.deepEqual(shut.calls.filter((c) => c[0] === "click").map((c) => c[1]), ["#rs-fold-field > summary", "#rs-go"]);
  const already = fakePage();
  await fold.open(already);
  assert.deepEqual(already.calls.filter((c) => c[0] === "click").map((c) => c[1]), ["#rs-go"], "an open fold is not clicked shut");
  // A step with `only` runs in matching cells and is passed over elsewhere (the real pause in landscape).
  const pausing = x.buildScreen(recipe({ steps: [{ click: "#pausebtn", only: "fine" }, { click: "#pm-howto" }] }), title);
  const desk = fakePage({ coarse: false }), phone = fakePage({ coarse: true });
  await pausing.open(desk);
  await pausing.open(phone);
  assert.deepEqual(desk.calls.filter((c) => c[0] === "click").map((c) => c[1]), ["#pausebtn", "#pm-howto"]);
  assert.deepEqual(phone.calls.filter((c) => c[0] === "click").map((c) => c[1]), ["#pm-howto"]);
  assert.match(x.validateConfig({ screens: [recipe({ steps: [{ click: "#a", only: "tablet" }] })] }).join(), /step 1: only must be/);
  // ifVisible: a gate someone else already passed is not clicked (no timeout, no broken recipe).
  const gate = x.buildScreen(recipe({ steps: [{ click: "#rotate-race", ifVisible: true }, { click: "#go" }] }), title);
  const gone = fakePage({ hidden: ["#rotate-race"], fail: ["#rotate-race"] }), up = fakePage();
  await gate.open(gone);
  await gate.open(up);
  assert.deepEqual(gone.calls.filter((c) => c[0] === "click").map((c) => c[1]), ["#go"]);
  assert.deepEqual(up.calls.filter((c) => c[0] === "click").map((c) => c[1]), ["#rotate-race", "#go"]);
});

test("injectScreens appends to SCREENS on the parent's route and skips unknown parents and taken ids", () => {
  const SCREENS = [{ id: "title", root: "#overlay", open: async () => {} }, { id: "learn", root: "#learn", open: async () => {} }];
  const added = x.injectScreens(SCREENS, [recipe(), recipe({ id: "learn" }), recipe({ id: "orphan", from: "nosuch" })]);
  assert.deepEqual(added, ["daily"]);
  assert.deepEqual(SCREENS.map((s) => s.id), ["title", "learn", "daily"]);
  assert.equal(SCREENS[2].archiveRecipe, true);
});

test("splitSkips: recipe screens' skips leave the fatal list, sorted into broken / n/a / error", () => {
  const skipped = [
    { screen: "title", profile: "default", form: "landscape", reason: "boot failed" },
    { screen: "daily", profile: "default", form: "landscape", reason: "recipe broken: daily step 1 (click #mb-daily): Timeout" },
    { screen: "phonepad", profile: "default", form: "desktop", reason: "n/a: phonepad needs a touch pointer" },
    { screen: "pausephoto", profile: "bryce", form: "desktop", reason: "parent pause failed for pausephoto: x" },
  ];
  const r = x.splitSkips(skipped, ["daily", "phonepad", "pausephoto"]);
  assert.deepEqual(r.skipped.map((s) => s.screen), ["title"]);
  assert.deepEqual([r.extra.broken.length, r.extra.na.length, r.extra.error.length], [1, 1, 1]);
  const sum = x.summarise({ config: "config/extra-screens.json", attempted: ["daily", "phonepad", "pausephoto"],
    staticBroken: [{ screen: "gone", reason: "recipe broken: #mb-gone not in index.html or js/" }], split: r.extra,
    shots: [{ screen: "daily", profile: "bryce", form: "landscape" }, { screen: "title", profile: "default", form: "landscape" }] });
  assert.equal(sum.recipes, 4);
  assert.deepEqual(sum.shot, ["daily"]);
  assert.equal(sum.shot_cells, 1);
  assert.deepEqual(sum.broken.map((b) => b.screen), ["gone", "daily"]);
  assert.equal(sum.broken[0].cells, "all");
});

test("flowEdges: parent -> screen with the door as trigger and the click path; config edges appended", () => {
  const [e] = x.flowEdges([recipe({ id: "hudlive", from: "racesettings", door: "#rs-go", steps: [{ open: "#rs-fold-field" }, { select: "#rs-quali-sel", value: "tier" }, { click: "#rs-go" }] })]);
  assert.deepEqual(e, { from: "racesettings", to: "hudlive", kind: "nav", trigger: "#rs-go", derived: "recipe", entry: "ui", path: ["#rs-fold-field", "#rs-quali-sel=tier", "#rs-go"] });
  assert.equal(x.flowEdges([recipe()])[0].trigger, "#mb-daily", "default door: the first click");
  const ex = { doc: DOC, ok: DOC.screens.filter((r) => r.id !== "titlecontinue") };
  const edges = extraEdges(ex, ["title", "standings", "careerhub", ...ex.ok.map((r) => r.id)]);
  assert.ok(edges.some((e2) => e2.from === "title" && e2.to === "standings" && e2.trigger === "#mb-standings" && e2.kind === "shortcut"),
    "a door to a screen that already has a parent is a shortcut, not a second tree parent");
  assert.ok(!edges.some((e2) => e2.from === "titlecontinue"), "an edge whose end is not captured is dropped");
});

test("merge: parts' extra_screens are unioned", () => {
  const part = (form, xs) => ({ sha: "a".repeat(40), screens: ["daily"], cells: [], shots: 1, skipped: [], seconds: 1, _form: form, extra_screens: xs });
  const m = mergeSummaries([
    part("landscape", { config: "c", recipes: 3, attempted: ["daily"], shot: ["daily"], shot_cells: 2, broken: [{ screen: "gone", reason: "r", cells: "all" }], not_applicable: [], errors: [] }),
    part("desktop", { config: "c", recipes: 3, attempted: ["daily", "weekly"], shot: ["weekly"], shot_cells: 1, broken: [{ screen: "gone", reason: "r", cells: "all" }], not_applicable: [{ screen: "phonepad" }], errors: [] }),
  ]);
  assert.deepEqual(m.extra_screens.shot, ["daily", "weekly"]);
  assert.equal(m.extra_screens.shot_cells, 3);
  assert.equal(m.extra_screens.broken.length, 1, "the same static break from two parts is one entry");
  assert.equal(m.extra_screens.not_applicable.length, 1);
  assert.equal(mergeSummaries([part("landscape", undefined)]).extra_screens, null);
});

test("plan.mjs and capture.mjs load the recipes against a checkout", () => {
  const f1 = fakeF1(["mb-daily", "select"]);
  const cfgFile = path.join(f1, "extra.json");
  fs.writeFileSync(cfgFile, JSON.stringify({ screens: [recipe(), recipe({ id: "gone", steps: [{ click: "#mb-gone" }] })] }));
  assert.deepEqual(extraPlanScreens(f1, [{ id: "title", root: "#overlay" }], cfgFile), [{ id: "daily", root: "#overlay" }]);
  const ex = loadExtraScreens({ extra: cfgFile, f1Game: f1 }, ["title"]);
  assert.deepEqual(ex.ok.map((r) => r.id), ["daily"]);
  assert.deepEqual(ex.broken.map((b) => b.screen), ["gone"]);
  assert.deepEqual(loadExtraScreens({ extra: null, f1Game: f1 }, ["title"]).ok, []);
  fs.writeFileSync(cfgFile, JSON.stringify({ screens: [recipe({ steps: [] })] }));
  assert.throws(() => loadExtraScreens({ extra: cfgFile, f1Game: f1 }, ["title"]), (e) => e.exitCode === 2 && /invalid/.test(e.message));
});

test("catalogSuggestion: paste-ready f1-game SCREENS entries for every recipe, valid JS", () => {
  const src = x.catalogSuggestion(DOC);
  const lines = src.split("\n");
  const helper = lines.find((l) => l.startsWith("const openFrom"));
  const entries = lines.filter((l) => !l.startsWith("//") && l !== helper).join("\n");
  const list = new Function("SCREENS", `${helper}\nreturn [\n${entries}\n];`)([]);
  assert.deepEqual(list.map((s) => s.id), DOC.screens.map((r) => r.id));
  assert.ok(list.every((s) => typeof s.open === "function" && s.root && s.name));
  assert.equal(list.find((s) => s.id === "pausephoto").race, "live");
  assert.equal(list.find((s) => s.id === "hudlive").race, "tail");
  assert.match(src, /await openFrom\(p, "pause"\);\n\s+await p\.click\("#pm-resume"\);/);
});

/** A tiny matchMedia over one emulated cell: (orientation), (pointer) and max-width / max-height features joined by `and`. */
function cellMedia({ w, h, coarse }) {
  return (q) => q.split(/\s+and\s+/).every((f) => {
    const m = /^\(\s*([a-z-]+)\s*:\s*([a-z0-9]+)\s*\)$/.exec(f.trim());
    if (!m) throw new Error(`unparsed media feature ${f}`);
    const [, k, v] = m;
    if (k === "orientation") return v === (h > w ? "portrait" : "landscape");
    if (k === "pointer") return v === (coarse ? "coarse" : "fine");
    if (k === "max-width") return w <= parseInt(v, 10);
    if (k === "max-height") return h <= parseInt(v, 10);
    throw new Error(`unknown feature ${k}`);
  });
}

test("only rotategate: the race gate's phone-portrait cells wait for RACE IN PORTRAIT; iPad portrait has no gate and skips it", async () => {
  const doc = JSON.parse(fs.readFileSync(new URL("../config/extra-screens.json", import.meta.url), "utf8"));
  const hudlive = doc.screens.find((r) => r.id === "hudlive");
  assert.ok(hudlive.steps.filter((s) => /rotate-race/.test(s.wait || s.click || "")).every((s) => s.only === "rotategate"),
    "hudlive's rotate-gate steps run only where f1-game shows the gate (an iPad portrait would time out waiting)");
  const s = x.buildScreen(recipe({ id: "hudlive", steps: [{ click: "#rs-go" }, { wait: "#rotate-race", only: "rotategate" }, { click: "#rotate-race", only: "rotategate", ifVisible: true }] }),
    { id: "racesettings", root: "#race-settings", open: async () => {} });
  const cells = {
    "iphone portrait": { w: 393, h: 852, coarse: true, gate: true },
    "iphone landscape": { w: 852, h: 393, coarse: true, gate: false },
    "ipad portrait": { w: 834, h: 1194, coarse: true, gate: false },
    "ipad landscape": { w: 1194, h: 834, coarse: true, gate: false },
    "desktop": { w: 1280, h: 800, coarse: false, gate: false },
  };
  for (const [name, c] of Object.entries(cells)) {
    const p = fakePage({ media: cellMedia(c) });
    await s.open(p);
    const gated = p.calls.some((k) => k[0] === "wait" && k[1] === "#rotate-race");
    assert.equal(gated, c.gate, `${name}: waits for the gate = ${c.gate}`);
  }
  assert.deepEqual(x.validateConfig({ screens: [recipe({ only: "rotategate" })] }), []);
});
