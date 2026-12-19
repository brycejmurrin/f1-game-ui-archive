import test from "node:test";
import assert from "node:assert/strict";
import { plan, readChanged, ptDate, lastCaptureDate, lastFullDate, dailyFullReason } from "../scripts/capture/plan.mjs";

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

// Daily safety net (#5 §5 item 5): first capture after 00:00 Pacific each day is full.
const at = (label) => ({ captured_at_pt: label });   // publish.py's state shape
const due = (state, iso) => dailyFullReason(state, Date.parse(iso));

test("ptDate is the Pacific calendar date on both sides of midnight", () => {
  // PST (UTC-8): midnight Dec 19 PT = 08:00Z
  assert.equal(ptDate(Date.parse("2026-12-19T07:59:59Z")), "2026-12-18");
  assert.equal(ptDate(Date.parse("2026-12-19T08:00:00Z")), "2026-12-19");
  // PDT (UTC-7): midnight Jul 4 PT = 07:00Z
  assert.equal(ptDate(Date.parse("2026-07-04T06:59:59Z")), "2026-07-03");
  assert.equal(ptDate(Date.parse("2026-07-04T07:00:00Z")), "2026-07-04");
});

test("the first capture after PT midnight is full; later ones that day are not", () => {
  const s = at("2026-12-18 11:58 PM PT");
  assert.equal(due(s, "2026-12-19T07:59:00Z"), null);                   // 11:59 PM PT Dec 18
  assert.match(due(s, "2026-12-19T08:00:00Z"), /first capture of 2026-12-19 PT \(last full capture 2026-12-18 PT\)/);
  assert.equal(due(at("2026-12-19 12:00 AM PT"), "2026-12-19T08:01:00Z"), null);
  assert.equal(due(at("2026-12-19 12:01 AM PT"), "2026-12-20T07:59:00Z"), null); // 11:59 PM PT same day
  // the UTC date flips at 16:00 PT, which must not count as a new day
  assert.equal(due(at("2026-12-18 03:00 PM PT"), "2026-12-19T01:00:00Z"), null);  // 5 PM PT Dec 18
  // several days without a capture
  assert.match(due(at("2026-12-10 09:00 AM PT"), "2026-12-18T20:00:00Z"), /first capture of 2026-12-18/);
});

test("DST: spring forward (2026-03-08) and fall back (2026-11-01) midnights", () => {
  // Spring forward: Mar 8 midnight is still PST (08:00Z); Mar 9 midnight is PDT (07:00Z).
  assert.equal(due(at("2026-03-07 11:00 PM PT"), "2026-03-08T07:59:00Z"), null);
  assert.match(due(at("2026-03-07 11:00 PM PT"), "2026-03-08T08:00:00Z"), /2026-03-08/);
  assert.equal(due(at("2026-03-08 03:30 AM PT"), "2026-03-09T06:59:00Z"), null);   // 11:59 PM PDT Mar 8
  assert.match(due(at("2026-03-08 03:30 AM PT"), "2026-03-09T07:00:00Z"), /2026-03-09/);
  // Fall back: Nov 1 midnight is PDT (07:00Z); the repeated 1 AM hour is one day; Nov 2 midnight is PST (08:00Z).
  assert.equal(due(at("2026-10-31 11:30 PM PT"), "2026-11-01T06:59:00Z"), null);
  assert.match(due(at("2026-10-31 11:30 PM PT"), "2026-11-01T07:00:00Z"), /2026-11-01/);
  assert.equal(due(at("2026-11-01 01:30 AM PT"), "2026-11-01T09:30:00Z"), null);   // second 1:30 AM (PST)
  assert.equal(due(at("2026-11-01 01:30 AM PT"), "2026-11-02T07:59:00Z"), null);   // 11:59 PM PST Nov 1
  assert.match(due(at("2026-11-01 01:30 AM PT"), "2026-11-02T08:00:00Z"), /2026-11-02/);
});

test("an ISO captured_at wins over the label; no readable time means full", () => {
  assert.equal(lastCaptureDate({ captured_at: "2026-12-19T07:30:00Z", captured_at_pt: "junk" }), "2026-12-18");
  assert.equal(lastCaptureDate(at("2026-12-18 12:48 PM PT")), "2026-12-18");
  for (const s of [null, {}, at("Dec 18, 2026"), at("2026-12-18 12:48 PM UTC")]) {
    assert.match(due(s, "2026-12-18T20:00:00Z"), /no readable last full capture day/, JSON.stringify(s));
  }
});

test("plan: the daily safety net forces a full capture over the selective rules", () => {
  const daily = due(at("2026-12-17 10:00 PM PT"), "2026-12-18T09:00:00Z");
  const r = plan(["js/garage/setup.js"], SCREENS, BASE, { daily });
  assert.equal(r.mode, "all");
  assert.equal(r.screens.length, SCREENS.length);
  assert.match(r.reasons["*"], /daily safety net/);
  assert.equal(plan(["js/garage/setup.js"], SCREENS, BASE, { daily: null }).mode, "some");
});

// Selective re-capture (#5 §5): publish.py records { plan: { mode, pt_day }, last_full_pt_day }.
test("only a full run counts as the day's full capture: a selective run past midnight does not", () => {
  // full run planned 11:50 PM Dec 18, selective run published 00:10 AM Dec 19 (captured_at says Dec 19)
  const s = { captured_at_pt: "2026-12-19 12:10 AM PT", plan: { mode: "selective", pt_day: "2026-12-19" }, last_full_pt_day: "2026-12-18" };
  assert.equal(lastFullDate(s), "2026-12-18");
  assert.match(due(s, "2026-12-19T08:20:00Z"), /first capture of 2026-12-19 PT \(last full capture 2026-12-18 PT\)/);
  // a full run whose plan was made at 11:50 PM Dec 18 but finished after midnight is still Dec 18's
  const f = { captured_at_pt: "2026-12-19 12:05 AM PT", plan: { mode: "full", pt_day: "2026-12-18" }, last_full_pt_day: "2026-12-18" };
  assert.match(due(f, "2026-12-19T08:10:00Z"), /first capture of 2026-12-19/);
  assert.equal(due({ ...f, last_full_pt_day: "2026-12-19" }, "2026-12-19T09:00:00Z"), null);
});

test("lastFullDate: legacy states (no plan) were full; a selective plan without the field is not", () => {
  assert.equal(lastFullDate(at("2026-12-18 03:46 PM PT")), "2026-12-18");
  assert.equal(lastFullDate({ ...at("2026-12-18 03:46 PM PT"), plan: { mode: "selective", pt_day: "2026-12-18" } }), null);
  assert.equal(lastFullDate({ ...at("2026-12-18 03:46 PM PT"), plan: { mode: "full", pt_day: "2026-12-18" } }), "2026-12-18");
  assert.equal(lastFullDate({ last_full_pt_day: "junk", ...at("2026-12-17 01:00 PM PT") }), "2026-12-17");
});

test("DST day boundary via last_full_pt_day (fall back 2026-11-01, spring forward 2026-03-08)", () => {
  const sel = (day) => ({ captured_at_pt: "x", plan: { mode: "selective", pt_day: day }, last_full_pt_day: day });
  assert.equal(due(sel("2026-11-01"), "2026-11-02T07:59:00Z"), null);          // 11:59 PM PST Nov 1
  assert.match(due(sel("2026-11-01"), "2026-11-02T08:00:00Z"), /2026-11-02/);
  assert.equal(due(sel("2026-03-08"), "2026-03-09T06:59:00Z"), null);          // 11:59 PM PDT Mar 8
  assert.match(due(sel("2026-03-08"), "2026-03-09T07:00:00Z"), /2026-03-09/);
});
