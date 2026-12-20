// scripts/capture/catalog-diff.mjs + the detector/plan wiring: a screen-catalog edit re-shoots only
// the recipes it touches (#77), and anything shared still means a full capture.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { catalogDiff, parseCatalog } from "../scripts/capture/catalog-diff.mjs";
import { catalogInputDiff, detect, setIo } from "../scripts/capture/detect-ui-changes.mjs";
import { plan, catalogScreens } from "../scripts/capture/plan.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const CATALOG = JSON.parse(fs.readFileSync(path.join(ROOT, "config/ui-paths.json"), "utf8")).catalog;

// The shape of f1-game's tools/ui/menu-screens.mjs (abridged): imports, private and exported
// helpers, VIEWPORTS, literal-id recipes, a generated entry, template literals and regexes.
const BASE = `#!/usr/bin/env node
// menu-screens.mjs — canonical screen routes.
import { createRequire } from "node:module";
import { menuDoor } from "./menu-readiness.mjs";
const require = createRequire(import.meta.url);
const { devices } = require("playwright");

// Two animation frames.
export const settle = (p) => p.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));

export async function enterMonza(p, timeout = 40000) {
  await p.evaluate(() => window.__apex.go());
}

export const VIEWPORTS = [
  ["desktop-1280x800", { viewport: { width: 1280, height: 800 } }, "desktop"],
];

async function openTab(p, tab) {
  await p.click(\`#cs-tab-\${tab}\`); // a template with \${tab}
  await p.waitForSelector("#carsetup:not([hidden])", { timeout: 15000 });
}

async function openGarage(p, tab) {
  await settle(p);
  await openTab(p, tab);
}

export function openPhoto(p) {
  return p.evaluate(() => /photo\\/studio/.test(location.hash) || PhotoStudio.open("home"));
}

export const SCREENS = [
  { id: "title", name: "Title", root: "#overlay", open: async () => {} },
  // The garage, engine tab.
  { id: "garage", name: "Garage", root: "#carsetup", open: async (p) => { await openGarage(p, "engine"); } },
  { id: "wheels", name: "Garage — wheels", root: "#carsetup", open: async (p) => { await openTab(p, "wheels"); } },
  { id: "photo", name: "Photo, { tricky }", root: "#photo-studio", open: (p) => openPhoto(p) },
  { id: "settings", name: "Settings", root: menuDoor("settings").root, open: async (p) => { await p.click("#mb-settings"); } },
  ...[["touch", "touch steering"]].map(([mode, label]) => ({
    id: "hud" + mode, race: "live", name: "HUD — " + label, root: "#hud", open: async (p) => { await enterMonza(p); } })),
  { id: "hudmanual", race: "live", name: "HUD manual", root: "#hud", open: async (p) => { await enterMonza(p); } },
];

export function getScreen(id) {
  return SCREENS.find((s) => s.id === id) || null;
}
`;
// What the shooter (layout-audit / menu-capture / ui-reset) names from the catalog.
const SHOOTERS = [`import { SCREENS, VIEWPORTS, settle, getScreen } from "./menu-screens.mjs";`];
const edit = (from, to) => { assert.ok(BASE.includes(from), from); return BASE.replace(from, to); };
const diff = (src, shooters = SHOOTERS) => catalogDiff(BASE, src, { shooters });

test("parse: helpers by name (exported or not), literal-id recipes, generated entries apart", () => {
  const p = parseCatalog(BASE);
  assert.equal(p.error, undefined);
  assert.deepEqual([...p.screens.keys()], ["title", "garage", "wheels", "photo", "settings", "hudmanual"]);
  assert.equal(p.dynamic.length, 1);
  const named = Object.fromEntries(p.statements.filter((s) => s.name).map((s) => [s.name, s.exported]));
  assert.deepEqual(named, { require: false, settle: true, enterMonza: true, VIEWPORTS: true, openTab: false, openGarage: false,
    openPhoto: true, SCREENS: true, getScreen: true });
  assert.deepEqual(diff(BASE), { full: null, screens: [], added: [], removed: [], edited: [], helpers: {} });
});

test("an edited, added or removed recipe re-shoots only itself", () => {
  const r = diff(edit(`{ await p.click("#mb-settings"); }`, `{ await p.click("#mb-settings"); await settle(p); }`));
  assert.deepEqual([r.full, r.screens, r.edited], [null, ["settings"], ["settings"]]);
  const add = diff(edit(`  { id: "hudmanual"`, `  { id: "bench", name: "Bench", root: "#bench", open: async () => {} },\n  { id: "hudmanual"`));
  assert.deepEqual([add.screens, add.added], [["bench"], ["bench"]]);
  const rm = diff(edit(`  { id: "title", name: "Title", root: "#overlay", open: async () => {} },\n`, ""));
  assert.deepEqual([rm.full, rm.screens, rm.removed], [null, [], ["title"]]);
  const comment = diff(edit("// The garage, engine tab.", "// The garage, engine tab (first)."));
  assert.deepEqual(comment.screens, ["garage"], "a recipe's own comment counts as its text");
  const header = diff(edit("// menu-screens.mjs — canonical screen routes.", "// menu-screens.mjs — the screen routes."));
  assert.deepEqual([header.full, header.screens], [null, []], "a comment-only block changes nothing");
});

test("a private helper re-shoots the recipes that use it, also through another helper", () => {
  const r = diff(edit("timeout: 15000 });\n}\n\nasync function openGarage", "timeout: 20000 });\n}\n\nasync function openGarage"));
  assert.equal(r.full, null);
  assert.deepEqual(r.screens, ["garage", "wheels"]);
  assert.deepEqual(r.helpers, { openGarage: ["garage"], openTab: ["wheels"] });
});

test("an exported helper is a recipe helper unless the shooter names it", () => {
  const photo = edit(`PhotoStudio.open("home")`, `PhotoStudio.open("home-track")`);
  assert.deepEqual(diff(photo).screens, ["photo"]);
  assert.match(diff(photo, null).full, /shared catalog code changed \(openPhoto\)/, "no shooter texts: every export is shared");
  assert.match(diff(photo, ["import * as MS from './menu-screens.mjs';"]).full, /openPhoto/, "a namespace import names everything");
  const r = diff(edit("requestAnimationFrame(r))));", "requestAnimationFrame(() => requestAnimationFrame(r)))));"));
  assert.match(r.full, /shared catalog code changed \(.*settle.*\)/, "settle: the shooter uses it");
  assert.match(diff(edit(`"desktop"],`, `"desktop-wide"],`)).full, /VIEWPORTS/);
});

test("imports are compared per binding; other shared code, generated entries and bad input mean full", () => {
  const imp = diff(edit(`import { menuDoor } from "./menu-readiness.mjs";`, `import { menuDoor } from "./menu-readiness.mjs";\nimport { pickCircuit } from "./circuit-axis.mjs";`));
  assert.deepEqual([imp.full, imp.screens], [null, []], "a new, unused import re-shoots nothing");
  const moved = diff(edit(`import { menuDoor } from "./menu-readiness.mjs";`, `import { menuDoor } from "./menu-doors.mjs";`));
  assert.deepEqual(moved.screens, ["settings"], "a rebound import re-shoots its users");
  const des = diff(edit(`const { devices } = require("playwright");`, `const { devices } = require("playwright-core");`));
  assert.deepEqual([des.full, des.screens, des.helpers], [null, [], { devices: [] }], "destructured bindings are helpers too");
  assert.match(diff(edit(`await enterMonza(p); } })),`, `await enterMonza(p); await settle(p); } })),`)).full, /generated SCREENS entry/);
  assert.match(diff(edit(`window.__apex.go());\n}`, `window.__apex.go(1));\n}`)).full, /enterMonza.*generated|generated.*enterMonza/);
  assert.match(diff(edit(`{ id: "wheels"`, `{ id: "garage"`)).full, /duplicate screen id garage/);
  assert.match(diff(edit("export const SCREENS = [", "export const SCREENS = [[")).full, /not understood/);
  assert.match(diff(BASE.replace(/export const SCREENS[\s\S]*?\n\];\n/, "")).full, /no `export const SCREENS/);
});

test("regex literals with brackets and slashes do not confuse the bracket depth", () => {
  const src = BASE.replace("export function getScreen", "const re = /[\\]\\/]+/g; // a regex with brackets\nexport function getScreen");
  assert.equal(parseCatalog(src).error, undefined);
  const r = diff(src);
  assert.deepEqual([r.full, r.screens, r.helpers], [null, [], { re: [] }], "a new, unused private helper re-shoots nothing");
});

// ---- detector + plan wiring ----

const A = "a".repeat(40), B = "b".repeat(40);
const httpErr = (status) => Object.assign(new Error("GitHub API " + status), { status });
const tree = (files) => ({ truncated: false, tree: Object.entries(files).map(([p, sha]) => ({ path: p, type: "blob", sha })) });
const b64 = (t) => ({ type: "file", encoding: "base64", content: Buffer.from(t).toString("base64") });
function stub(routes) {
  return async (url) => { for (const [re, v] of routes) if (re.test(url)) { if (v instanceof Error) throw v; return v; } throw httpErr(500); };
}
async function atSha(sha, fn) {
  const saved = process.env.DETECT_DEPLOYED_SHA;
  process.env.DETECT_DEPLOYED_SHA = sha;
  try { return await fn(); } finally { if (saved === undefined) delete process.env.DETECT_DEPLOYED_SHA; else process.env.DETECT_DEPLOYED_SHA = saved; }
}
const ST = { last_captured_sha: A, snapshot_id: "2026-12-18-aaaaaaaaaa" };
const NEW = BASE.replace(`{ await p.click("#mb-settings"); }`, `{ await p.click("#mb-settings"); await settle(p); }`);
const shooterRoutes = CATALOG.shooters.map((f) => [new RegExp(f.replace(/\//g, "%2F|/").replace(/\./g, "\\.") + ".*ref=" + B), b64(SHOOTERS[0])]);

test("config: the catalog rule names a capture input", () => {
  assert.equal(CATALOG.file, "tools/ui/menu-screens.mjs");
  assert.ok(CATALOG.shooters.includes("tools/ui/menu-capture.mjs"));
});

test("detector: only the catalog changed -> catalog_diff with the screens to re-shoot, no full_capture", async () => {
  setIo({ gh: stub([[/\/compare\//, { status: "ahead", ahead_by: 1 }],
    [new RegExp("trees/" + A), tree({ "tools/ui/menu-screens.mjs": "1", "README.md": "1" })],
    [new RegExp("trees/" + B), tree({ "tools/ui/menu-screens.mjs": "2", "README.md": "2" })],
    [new RegExp("menu-screens\\.mjs\\?ref=" + A), b64(BASE)], [new RegExp("menu-screens\\.mjs\\?ref=" + B), b64(NEW)], ...shooterRoutes]) });
  const r = await atSha(B, () => detect(ST));
  assert.equal(r.ui_changed, true);
  assert.equal(r.full_capture, undefined);
  assert.deepEqual(r.catalog_diff.screens, ["settings"]);
  assert.match(r.reason, /screen catalog changed: re-shoot settings/);
  const cat = catalogScreens(JSON.stringify(r));
  const screens = ["title", "garage", "settings"].map((id) => ({ id, root: "#" + id }));
  const owners = { title: ["js/a.js"], garage: ["js/b.js"], settings: ["js/c.js"] };
  const p = plan([], screens, { owners }, { catalog: cat });
  assert.deepEqual([p.mode, p.screens], ["some", ["settings"]]);
  assert.match(p.reasons["tools/ui/menu-screens.mjs"], /edited settings\) -> settings/);
});

test("detector: a catalog it cannot read, or another capture input alongside, stays a full capture", async () => {
  setIo({ gh: stub([[/\/compare\//, { status: "ahead", ahead_by: 1 }],
    [new RegExp("trees/" + A), tree({ "tools/ui/menu-screens.mjs": "1" })], [new RegExp("trees/" + B), tree({ "tools/ui/menu-screens.mjs": "2" })]]) });
  const r = await atSha(B, () => detect(ST));
  assert.equal(r.full_capture, true);
  assert.match(r.reason, /could not read tools\/ui\/menu-screens\.mjs.*full capture/);
  assert.equal(await catalogInputDiff([{ filename: "tools/ui/menu-screens.mjs", status: "modified" }, { filename: "tools/shot/hud-mock.mjs", status: "modified" }], A, B), null);
  assert.equal(await catalogInputDiff([{ filename: "tools/ui/menu-screens.mjs", status: "added" }], A, B), null);
  // a comment-only catalog change needs no capture at all
  setIo({ gh: stub([[/\/compare\//, { status: "ahead", ahead_by: 1 }],
    [new RegExp("trees/" + A), tree({ "tools/ui/menu-screens.mjs": "1" })], [new RegExp("trees/" + B), tree({ "tools/ui/menu-screens.mjs": "2" })],
    [new RegExp("menu-screens\\.mjs\\?ref=" + A), b64(BASE)], [new RegExp("menu-screens\\.mjs\\?ref=" + B), b64(BASE.replace("// menu-screens.mjs — canonical screen routes.", "// menu-screens.mjs — screen routes."))], ...shooterRoutes]) });
  const quiet = await atSha(B, () => detect(ST));
  assert.equal(quiet.ui_changed, false);
  assert.deepEqual(quiet.catalog_diff.screens, []);
});
