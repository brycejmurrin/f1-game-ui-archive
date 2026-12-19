// Capture hook: race starts wait for the menu to settle (archive issue: hudmanual
// "Race start settings changed", self-test run 50423873696).
import test from "node:test";
import assert from "node:assert/strict";
import { patchPage, settleRaceStart, RACE_START } from "../scripts/capture/hook.mjs";

function fakePage(calls, { fail } = {}) {
  return {
    evaluate: async (fn) => {
      calls.push(fn === settleRaceStart ? "settle" : "fn");
      if (fn !== settleRaceStart && fail) throw new Error(fail);
      return true;
    },
  };
}

test("an evaluate that starts a race settles first; others do not", async () => {
  const calls = [];
  const page = patchPage(fakePage(calls), () => {});
  await page.evaluate(() => { window.__apex.go(); });
  assert.deepEqual(calls, ["fn"]);
  await page.evaluate(async () => { await window.__apex.race("monza", null, null, { grid: "tier" }); });
  assert.deepEqual(calls, ["fn", "settle", "fn"]);
  assert.ok(RACE_START.test("window.__apex.race(\"monza\")"));
});

test("a cancelled start is not retried or hidden", async () => {
  const calls = [];
  const page = patchPage(fakePage(calls, { fail: "page.evaluate: Error: Race start settings changed" }), () => {});
  await assert.rejects(page.evaluate(() => window.__apex.race("monza")), /settings changed/);
  assert.deepEqual(calls, ["settle", "fn"]);
});

function withDom(state, fn) {
  const saved = {};
  for (const k of ["document", "requestAnimationFrame", "__apex"]) saved[k] = globalThis[k];
  globalThis.requestAnimationFrame = (cb) => setTimeout(cb, 0);
  globalThis.document = {
    getElementById: (id) => state.nodes.find((n) => n.id === id) || null,
    querySelectorAll: () => state.nodes.filter((n) => n.screen),
  };
  globalThis.__apex = { info: () => ({ state: state.game, flow: "free", raceGrid: "tier", lapsTarget: 5 }) };
  return fn().finally(() => { for (const k of Object.keys(saved)) globalThis[k] = saved[k]; });
}

test("settle waits for the menu's deferred return to land", async () => {
  const garage = { id: "carsetup", screen: true, hidden: true };
  const overlay = { id: "overlay", hidden: true };
  const loading = { id: "loading", screen: true, hidden: false };
  const state = { game: "menu", nodes: [garage, overlay, loading] };
  await withDom(state, async () => {
    // Only #loading is up: not landed, so it times out.
    assert.equal(await settleRaceStart({ quiet: 2, timeoutMs: 60 }), false);
    // The deferred return shows the title a few cycles later: settled.
    setTimeout(() => { loading.hidden = true; overlay.hidden = false; }, 20);
    assert.equal(await settleRaceStart({ quiet: 2, timeoutMs: 2000 }), true);
  });
});
