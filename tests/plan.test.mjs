import test from "node:test";
import assert from "node:assert/strict";
import { plan, readChanged } from "../scripts/capture/plan.mjs";

const SCREENS = [
  { id: "title", root: "#overlay" },
  { id: "settings", root: "#pmsettings" },
  { id: "settingsdisplay", root: "#pmsettings" },
  { id: "garage", root: "#carsetup" },
  { id: "hud", root: "#hud" },
  { id: "hudtouch", root: "#hud" },
  { id: "results", root: "a Grand Prix classification" },
];
const BASE = {
  owners: {
    overlay: ["js/ui/title.js", "js/ui/layers.js"],
    pmsettings: ["js/ui/settings-panel.js", "js/ui/layers.js"],
    carsetup: ["js/garage/setup.js"],
    hud: ["js/ui/hud.js"],
  },
  hudSelectors: { "css/touch-controls.css": 28 },
};

test("an owned js file re-shoots only its container's screens (plus unmapped ones)", () => {
  const r = plan(["js/garage/setup.js"], SCREENS, BASE);
  assert.equal(r.mode, "some");
  assert.deepEqual(r.screens, ["garage", "results"]);
  assert.match(r.reasons["js/garage/setup.js"], /carsetup -> garage/);
});

test("a file owned by two containers re-shoots both", () => {
  assert.deepEqual(plan(["js/ui/layers.js"], SCREENS, BASE).screens, ["title", "settings", "settingsdisplay", "results"]);
});

test("a HUD sheet re-shoots the HUD screens", () => {
  assert.deepEqual(plan(["css/hud.css"], SCREENS, BASE).screens, ["hud", "hudtouch", "results"]);
});

test("shared files re-shoot everything", () => {
  for (const f of ["index.html", "css/tokens.css", "js/ui/unowned.js", "locales/en.json"]) {
    const r = plan(["js/ui/hud.js", f], SCREENS, BASE);
    assert.equal(r.mode, "all", f);
    assert.equal(r.screens.length, SCREENS.length);
    assert.match(r.reasons[f], /shared/);
  }
});

test("--full and empty input", () => {
  assert.equal(plan(["js/ui/hud.js"], SCREENS, BASE, { full: true }).mode, "all");
  assert.deepEqual(plan([], SCREENS, BASE), { mode: "none", screens: [], reasons: {} });
});

test("readChanged takes an array or the detector result", () => {
  assert.deepEqual(readChanged('["a.js"]'), ["a.js"]);
  assert.deepEqual(readChanged('{"matched_files":[{"filename":"b.css","status":"modified"}]}'), ["b.css"]);
  assert.throws(() => readChanged("{}"), /expected/);
});
