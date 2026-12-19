// Readiness `repick` (hook.mjs withRepick) and `open_why`: photostudiocircuit's SUBJECT pick gets 20 s from f1-game
// (js/ui/experience.js photoSubject); past it the studio reopens on the garage (source "home") and the recipe's wait
// for "home-track" could never hold, whatever its timeout (CI run 50526332090 landscape b5).
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { withRepick, patchPage } from "../scripts/capture/hook.mjs";
import { readinessFor } from "../scripts/capture/readiness.mjs";

const R = { fell_back: "FELL", select: "#ps-subject", value: "circuit", tries: 3, poll_ms: 1 };
const fast = { sleep: () => new Promise((r) => setImmediate(r)) };

/** A fake studio: the pick falls back `fallbacks` times, then lands on "home-track". */
function studio(fallbacks) {
  const st = { source: "home", picks: 0, logs: [] };
  const page = {
    __archiveScreen: "photostudiocircuit",
    selectOption: async (sel, v) => { assert.equal(sel, R.select); assert.equal(v, "circuit"); st.picks++; st.source = st.picks > fallbacks ? "home-track" : "home"; },
  };
  const evaluate = async (src) => { assert.match(src, /FELL/); return st.source === "home"; };
  const wait = async () => { for (let i = 0; i < 2000; i++) { if (st.source === "home-track") return "ready"; await new Promise((r) => setImmediate(r)); } throw new Error("page.waitForFunction: Timeout 180000ms exceeded."); };
  return { st, page, evaluate, wait };
}

test("withRepick: a dropped SUBJECT pick (studio back on 'home') is made again, and the recipe's own wait then holds", async () => {
  const s = studio(0);   // the recipe's pick fell back; the first re-pick lands
  s.st.picks = 1;        // the recipe already picked once
  const out = await withRepick(s.wait, s.evaluate, s.page, R, { ...fast, log: (m) => s.st.logs.push(m) });
  assert.equal(out, "ready");
  assert.equal(s.page.__archiveRepicks, 1);
  assert.match(s.st.logs[0], /photostudiocircuit pick fell back; #ps-subject = circuit again \(1\/3\)/);
});

test("withRepick: at most `tries` re-picks; still falling back, the recipe's timeout stands", async () => {
  const s = studio(1e9);
  await assert.rejects(withRepick(s.wait, s.evaluate, s.page, R, { ...fast, log: () => {} }), /Timeout 180000ms/);
  assert.equal(s.st.picks, 3);
});

test("withRepick: one fallback poll is not enough (two in a row), and a wait that holds re-picks nothing", async () => {
  let n = 0;
  const page = { selectOption: async () => { throw new Error("must not pick"); } };
  const evaluate = async () => (++n % 2 === 1);   // true, false, true, false: never twice running
  let ticks = 0;
  const wait = async () => { while (ticks++ < 50) await new Promise((r) => setImmediate(r)); return "ok"; };
  assert.equal(await withRepick(wait, evaluate, page, R, { ...fast, log: () => {} }), "ok");
  assert.equal(page.__archiveRepicks, 0);
  const quick = { selectOption: async () => { throw new Error("must not pick"); } };
  assert.equal(await withRepick(async () => "now", async () => true, quick, R, fast), "now");
});

test("patchPage: the open screen's repick runs around the recipe's waitForFunction only", async () => {
  const st = { source: "home", picks: 0 }, logs = [];
  const page = {
    evaluate: async (fn) => (typeof fn === "string" ? st.source === "home" : undefined),
    screenshot: async () => {},
    selectOption: async () => { st.picks++; st.source = "home-track"; },
    waitForFunction: async () => { for (let i = 0; i < 5000; i++) { if (st.source === "home-track") return "held"; await new Promise((r) => setTimeout(r, 1)); } throw new Error("Timeout 1ms exceeded"); },
  };
  patchPage({ readiness: { screens: { photostudiocircuit: { repick: { ...R, poll_ms: 2 } } } } }, page);
  page.__archiveScreen = "photostudiocircuit";
  const orig = console.error; console.error = (m) => logs.push(String(m));
  try { assert.equal(await page.waitForFunction(() => true, null, { timeout: 10 }), "held"); } finally { console.error = orig; }
  assert.equal(st.picks, 1);
  assert.match(logs.join("\n"), /pick fell back/);
});

test("patchPage: a timed-out recipe call prints the open screen's open_why page state (what the studio waited on)", async () => {
  const page = {
    evaluate: async (fn) => (typeof fn === "string" ? (fn.includes("STATE") ? '{"source":"home"}' : null) : undefined),
    screenshot: async () => {},
    waitForFunction: async () => { throw new Error("page.waitForFunction: Timeout 180000ms exceeded.\nCall log:\n  - waiting"); },
  };
  const readiness = { screens: { "photostudio*": { open_why: "'STATE' && JSON.stringify({ source: 'home' })", open_timeout_ms: 1000 } } };
  patchPage({ readiness }, page);
  page.__archiveScreen = "photostudio";
  const errs = [], orig = console.error;
  console.error = (m) => errs.push(String(m));
  try { await assert.rejects(page.waitForFunction(() => false, null, { timeout: 90000 }), /Timeout 180000ms/); } finally { console.error = orig; }
  assert.match(errs.join("\n"), /archive hook: waitForFunction\(fn anonymous\) timed out/);
  assert.match(errs.join("\n"), /photostudio page state: \{"source":"home"\}/);
});

test("config: photostudiocircuit = photostudio*'s studio signals + repick of SUBJECT circuit; dataresults waits like datalive", () => {
  const cfg = JSON.parse(fs.readFileSync(new URL("../config/capture.json", import.meta.url), "utf8")).readiness;
  const pc = readinessFor(cfg, "photostudiocircuit"), ps = readinessFor(cfg, "photostudio");
  for (const k of ["ready", "stable", "scene", "reveal_scene", "freeze_scene", "open_timeout_ms", "open_why"]) assert.deepEqual(pc[k], ps[k], k);
  // the circuit subject draws the track world, not the bay: no garage-exterior wait, default scene thresholds
  assert.equal(pc.settle, null); assert.equal(pc.scene_min_luma, 12); assert.equal(pc.scene_black_max_pct, 80); assert.equal(pc.blank_max_pct, 60);
  assert.equal(ps.repick, null, "the garage studio picks nothing");
  assert.equal(pc.repick.value, "circuit");
  assert.match(pc.repick.select, /#ps-subject$/);
  assert.match(pc.repick.fell_back, /source === 'home'/);
  assert.ok(pc.repick.tries >= 1 && pc.repick.tries <= 3);
  const dr = readinessFor(cfg, "dataresults"), dl = readinessFor(cfg, "datalive");
  assert.equal(dr.max_ms, dl.max_ms);
  assert.equal(dr.ready_selector, '#dh-panel:not([aria-busy="true"])');
  assert.equal(readinessFor(cfg, "datastandings").max_ms, 30000, "other data tabs keep data*'s budget");
});
