// Shot state (#74): the archive shoots the real screen, not the portrait rotate gate or a
// loading spinner (scripts/capture/hook.mjs header 4).
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { passRotateGate, undoShotState, prepareShot, patchPage, tagScreenOpens, withTimeoutFloor, withClickFloor, twoPhaseClick, stopRendering } from "../scripts/capture/hook.mjs";
import { revealScene } from "../scripts/capture/readiness.mjs";
import { shotStateConfig, shotStatePath, collectShotState, readySummary, retryEnv } from "../scripts/capture/capture.mjs";
import { lintCell, RULES } from "../scripts/capture/lint.mjs";

// ---- a tiny DOM: just what the in-page helpers read ----------------------------------
function el(id, { display = "block", box = [0, 0, 100, 40], cls = "", attrs = {}, text = "", onClick } = {}) {
  const e = {
    id, tagName: "DIV", className: cls, style: {}, disabled: false, _display: display, _box: box, attrs,
    textContent: text,
    getBoundingClientRect() { const [left, top, width, height] = this._box; return { left, top, width, height }; },
    checkVisibility() { return this._display !== "none"; },
    click() { onClick?.(this); },
  };
  return e;
}
function withDom(dom, fn) {
  const saved = {};
  for (const k of ["document", "getComputedStyle", "requestAnimationFrame", "localStorage", "__apex", "__archiveShotUndo", "__archiveBusyIndicators"]) saved[k] = globalThis[k];
  Object.assign(globalThis, dom);
  delete globalThis.__archiveShotUndo;
  globalThis.getComputedStyle = (e) => ({ display: e._display });
  globalThis.requestAnimationFrame = (cb) => setTimeout(cb, 0);
  return Promise.resolve().then(fn).finally(() => { for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete globalThis[k]; else globalThis[k] = v; } });
}
function storage(init = {}) {
  const m = new Map(Object.entries(init));
  return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k), m };
}
function body(classes = []) {
  const set = new Set(classes);
  return { classList: { contains: (c) => set.has(c), add: (c) => set.add(c), remove: (c) => set.delete(c), toggle: (c, on) => (on ? set.add(c) : set.delete(c)) }, set };
}

test("passRotateGate: no gate, nothing done", () => withDom({
  document: { getElementById: (id) => (id === "rotate-device" ? el(id, { display: "none" }) : null), body: body() },
}, async () => {
  assert.equal(await passRotateGate(), null);
  assert.equal(globalThis.__archiveShotUndo, undefined);
}));

test("passRotateGate: presses RACE IN PORTRAIT, records the undo, and undoShotState puts it back", () => {
  const b = body(["in-race"]);
  const ls = storage();
  const gate = el("rotate-device", { display: "flex" });
  // game.js racePortrait: body.rotate-ok + apex26.portraitOk = 1 (the CSS gate is body.in-race:not(.rotate-ok)).
  const btn = el("rotate-race", { onClick: () => { b.classList.add("rotate-ok"); ls.setItem("apex26.portraitOk", "1"); gate._display = "none"; } });
  const game = el("game");
  const byId = { "rotate-device": gate, "rotate-race": btn, game };
  return withDom({ document: { getElementById: (id) => byId[id] || null, body: b }, localStorage: ls }, async () => {
    assert.deepEqual(await passRotateGate(), { gate: true, passed: true, via: "#rotate-race" });
    assert.ok(b.set.has("rotate-ok"));
    assert.equal(ls.getItem("apex26.portraitOk"), "1");
    assert.equal(undoShotState(), true);
    assert.ok(!b.set.has("rotate-ok"), "rotate-ok removed: the next screen meets the gate again");
    assert.equal(ls.getItem("apex26.portraitOk"), null, "the player setting is back to unset");
    assert.equal(undoShotState(), false, "nothing left to undo");
  });
});

test("passRotateGate: a gate it cannot pass is reported, not hidden", () => withDom({
  document: { getElementById: (id) => (id === "rotate-device" ? el(id, { display: "flex" }) : null), body: body(["in-race"]) },
  localStorage: storage(),
}, async () => {
  const r = await passRotateGate();
  assert.equal(r.passed, false);
  assert.match(r.why, /RACE IN PORTRAIT/);
}));

// ---- the hook on a Page: when each step runs ----------------------------------------
function fakePage(results = {}, seen = []) {
  return {
    async evaluate(fn, arg) {
      const name = typeof fn === "function" ? fn.name || "anon" : "string";
      seen.push(name);
      const r = results[name];
      return typeof r === "function" ? r(arg) : r;
    },
    async screenshot(o) { seen.push(["screenshot", o.path]); },
  };
}

test("prepareShot: records the gate and the ready time; a screen not ready in its budget throws (the cell is skipped)", async () => {
  const facts = (o) => ({ busy: [], images: [], fonts: true, inflight: 0, idleMs: 9999, custom: null, ...o });
  let f = facts();
  const ev = async (fn) => (typeof fn === "function" && fn.name === "passRotateGate" ? { gate: true, passed: true, via: "#rotate-race" } : f);
  const readiness = { default: { max_ms: 300, poll_ms: 10 } };
  const st = await prepareShot(ev, "#datahub", {}, { screen: "datalive", openAt: Date.now() - 1000, readiness });
  assert.deepEqual(st.rotate_gate, { gate: true, passed: true, via: "#rotate-race" });
  assert.equal(st.ready.ok, true);
  assert.ok(st.ready.ready_ms >= 1000, "measured from open()");
  f = facts({ busy: ["div.dh-loading"] });
  await assert.rejects(prepareShot(ev, "#datahub", { rotateGate: false }, { screen: "datalive", readiness }), /not ready after \d+s \(loading: div\.dh-loading\)/);
  const rec = await prepareShot(ev, "#datahub", { rotateGate: false }, { screen: "datalive", readiness: { ...readiness, enforce: false } });
  assert.equal(rec.ready.ok, false, "enforce:false only records");
  assert.deepEqual(await prepareShot(ev, "#x", { rotateGate: false }, {}), {}, "no readiness config: nothing waits");
});

test("patchPage: gate passed right after the race starts (inside open()), state written next to the shot, undone at the next screen", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "shotstate-"));
  const seen = [];
  let gateUp = false;
  const page = patchPage({ shotState: { rotateGate: true } }, fakePage({
    startRace: () => { gateUp = true; },
    passRotateGate: () => (gateUp ? (gateUp = false, { gate: true, passed: true, via: "#rotate-race" }) : null),
  }, seen));
  await page.evaluate(function resetOverlays() {});
  await page.evaluate(function startRace() {});
  assert.deepEqual(seen.slice(-2), ["startRace", "passRotateGate"], "the gate is passed before the screen opens anything on top");
  await page.evaluate(function openTuner() {});
  await page.evaluate(function collectDomInfo() {}, { root: "#lighting" });
  const shot = path.join(dir, "shots", "lightingtuner__ios-iphone-portrait.png");
  await page.screenshot({ path: shot });
  const st = JSON.parse(fs.readFileSync(shotStatePath(shot), "utf8"));
  assert.deepEqual(st, { rotate_gate: { gate: true, passed: true, via: "#rotate-race" } });

  seen.length = 0;
  await page.evaluate(function closeRaceLayers() {});
  assert.equal(seen[0], "undoShotState", "a reused live race is a new screen too");
  seen.length = 0;
  await page.evaluate(function resetOverlays() {});
  assert.equal(seen[0], "undoShotState");
});

test("stopRendering: a screen that left 3D rendering on (instant replay) is put back to headless", () => {
  const saved = globalThis.__apex;
  let on = false;
  try {
    globalThis.__apex = { headless(v) { if (v !== undefined) on = v; return on; } };
    assert.equal(stopRendering(), true);
    assert.equal(on, true, "rendering is off again");
    assert.equal(stopRendering(), false, "already off: nothing to do");
    globalThis.__apex = undefined;
    assert.equal(stopRendering(), false, "no __apex: no throw");
  } finally { globalThis.__apex = saved; }
});

test("patchPage: rendering goes off AFTER each reset (closing the replay dock paints, which turns it on again), never inside a recipe", async () => {
  const seen = [];
  const page = patchPage({ shotState: {} }, fakePage({}, seen));
  for (const reset of [function closeRaceLayers() {}, function resetOverlays() {}]) {
    seen.length = 0;
    await page.evaluate(reset);
    const names = seen.filter((x) => typeof x === "string");
    assert.ok(names.indexOf("stopRendering") > names.indexOf(reset.name) && names.includes(reset.name), names.join(" "));
  }
  seen.length = 0;
  await page.evaluate(function startRace() {});
  assert.ok(!seen.includes("stopRendering"));
});

test("patchPage: without shotState nothing extra runs (hud-mock, --no-hook baselines)", async () => {
  const seen = [];
  const page = patchPage({}, fakePage({}, seen));
  await page.evaluate(function startRace() {});
  await page.evaluate(function collectDomInfo() {}, { root: "#hud" });
  await page.screenshot({ path: path.join(os.tmpdir(), "shots", "x.png") });
  assert.deepEqual(seen.filter((x) => typeof x === "string"), ["startRace", "collectDomInfo", "fontsSettled"]);
});

// ---- capture.mjs / lint.mjs ------------------------------------------------------------
test("shotStateConfig: defaults on, each step switchable, whole thing off", () => {
  assert.deepEqual(shotStateConfig({}), { rotateGate: true, resetBackdrop: true, parkPointer: true, clickDispatchMs: 0 });
  assert.deepEqual(shotStateConfig({ rotate_gate: false }), { rotateGate: false, resetBackdrop: true, parkPointer: true, clickDispatchMs: 0 });
  assert.deepEqual(shotStateConfig({ reset_backdrop: false, park_pointer: false }), { rotateGate: true, resetBackdrop: false, parkPointer: false, clickDispatchMs: 0 });
  assert.equal(shotStateConfig({ click_dispatch_ms: 60000 }).clickDispatchMs, 60000);
  assert.equal(shotStateConfig({ enabled: false }), null);
  assert.equal(shotStateConfig(undefined), null);
});

test("collectShotState: ready times for every cell, notable state per cell, from first-pass and retry galleries", () => {
  const files = {
    [path.join("/raw", "state", "a__v.json")]: { rotate_gate: { passed: true }, ready: { ok: true, ready_ms: 1200, wait_ms: 30, first: { busy: 900 } } },
    [path.join("/retry", "state", "b__v.json")]: { ready: { ok: false, ready_ms: null, wait_ms: 20000, first: {}, why: "loading: div.dh-loading" } },
    [path.join("/raw", "state", "c__v.json")]: { ready: { ok: true, ready_ms: 400, wait_ms: 0, first: {} } },
  };
  const shots = [
    { screen: "a", profile: "default", form: "portrait", src: "shots/a__v.png" },
    { screen: "b", profile: "bryce", form: "landscape", src: "/retry/shots/b__v.png" },
    { screen: "c", profile: "default", form: "desktop", src: "shots/c__v.png" },
    { screen: "d", profile: "default", form: "desktop", src: "shots/d__v.png" },
  ];
  const { state, ready } = collectShotState(shots, (s) => path.resolve("/raw", s), (p) => files[p] ?? null);
  assert.deepEqual(state, [
    { screen: "a", profile: "default", form: "portrait", rotate_gate: { passed: true } },
    { screen: "b", profile: "bryce", form: "landscape", not_ready: "loading: div.dh-loading" },
  ]);
  assert.deepEqual(ready, {
    a: { "default/portrait": { ms: 1200, wait_ms: 30, first: { busy: 900 } } },
    b: { "bryce/landscape": { ms: null, wait_ms: 20000, first: {}, not_ready: "loading: div.dh-loading" } },
    c: { "default/desktop": { ms: 400, wait_ms: 0, first: {} } },
  });
  assert.deepEqual(readySummary(ready), [["a", 1200], ["c", 400], ["b", 0]]);
});

test("retryEnv: the retry pass gets every readiness budget x retry_scale", () => {
  const env = { ARCHIVE_CAPTURE_HOOK: "{}", PATH: "x" };
  const hookCfg = { seed: 1, readiness: { default: {} } };
  assert.equal(JSON.parse(retryEnv(env, hookCfg, { retry_scale: 3 }).ARCHIVE_CAPTURE_HOOK).waitScale, 3);
  assert.equal(JSON.parse(retryEnv(env, hookCfg, {}).ARCHIVE_CAPTURE_HOOK).waitScale, 2);
  assert.equal(retryEnv(env, { seed: 1 }, {}), env, "no readiness: unchanged");
  assert.equal(retryEnv({ PATH: "x" }, hookCfg, {}).ARCHIVE_CAPTURE_HOOK, undefined, "--no-hook: unchanged");
});

test("tagScreenOpens: open() stamps the screen id and start time on the page, once", async () => {
  const p = {};
  const screens = [{ id: "garage", open: async (page, x) => `opened ${x}` }, { id: "noop" }];
  tagScreenOpens(screens); tagScreenOpens(screens);
  const t = Date.now();
  assert.equal(await screens[0].open(p, 1), "opened 1");
  assert.equal(p.__archiveScreen, "garage");
  assert.ok(p.__archiveOpenAt >= t);
  assert.equal(screens[1].open, undefined);
});

test("lint: a cell recorded not ready, or on the rotate gate, is flagged", () => {
  const { findings } = lintCell({ state: { ready: { ok: false, wait_ms: 20000, why: "loading: div.dh-loading", screen: "datalive" }, rotate_gate: { gate: true, passed: false, why: "no RACE IN PORTRAIT button" } } });
  assert.deepEqual(findings.map((f) => [f.rule, f.sev, f.el]), [["capturedLoading", "warn", "datalive"], ["rotateGate", "warn", "#rotate-device"]]);
  assert.match(findings[0].detail, /not ready after 20s: loading/);
  assert.ok(RULES.capturedLoading && RULES.rotateGate);
  assert.deepEqual(lintCell({ state: { rotate_gate: { passed: true }, ready: { ok: true } } }).findings, [], "ready and a passed gate are not findings");
});

test("revealScene's undo: the between-cell undoShotState hides #game again (#74 row 4)", () => {
  const game = { style: { visibility: "hidden" } };
  const heads = [];
  return withDom({ document: { getElementById: (id) => (id === "game" ? game : null), body: body() }, __apex: { headless: (v) => heads.push(v) } }, async () => {
    const r = await revealScene({ frames: 2 });
    assert.equal(r.revealed, true);
    assert.equal(game.style.visibility, "visible");
    assert.deepEqual(heads, [false, true]);
    assert.equal(undoShotState(), true);
    assert.equal(game.style.visibility, "hidden", "the next cell gets the gallery's hidden #game back");
    assert.equal(undoShotState(), false);
  });
});

test("undoShotState: a frozen reveal (freeze_scene) runs the race again as it was", () => withDom({
  document: { getElementById: (id) => (id === "game" ? { style: { visibility: "visible" } } : null), body: body() },
}, async () => {
  const seen = [];
  globalThis.__apex = { freeze: (v) => seen.push(v) };
  globalThis.__archiveShotUndo = { scene: { vis: "hidden", frozen: false } };
  assert.equal(undoShotState(), true);
  assert.deepEqual(seen, [false]);
  globalThis.__archiveShotUndo = { scene: { vis: "hidden" } };   // no freeze recorded: freeze untouched
  undoShotState();
  assert.deepEqual(seen, [false]);
}));

test("withClickFloor: a recipe click without a timeout gets the open screen's floor (photostudiocircuit's #ps-group-car)", async () => {
  // f1-game openStudioCarGroup: p.click("#ps-group-car > summary"), no options, so layout-audit's 12 s default applied
  assert.deepEqual(withClickFloor("click", ["#ps-group-car > summary"], 180000), ["#ps-group-car > summary", { timeout: 180000 }]);
  assert.deepEqual(withClickFloor("click", ["#x", { force: true }], 180000), ["#x", { force: true, timeout: 180000 }]);
  assert.deepEqual(withClickFloor("click", ["#x", undefined], 90000), ["#x", { timeout: 90000 }]);
  const none = ["#x"];
  assert.equal(withClickFloor("click", none, 0), none, "a screen without a floor keeps Playwright's default");
  const own = ["#x", { timeout: 15000 }];
  assert.equal(withClickFloor("click", own, 180000), own, "an explicit timeout is withTimeoutFloor's to raise");
  assert.equal(withClickFloor("click", ["#x", { timeout: 0 }], 180000)[1].timeout, 0, "no limit stays no limit");
  const trial = ["#x", { trial: true }];
  assert.equal(withClickFloor("click", trial, 180000), trial);
  const wait = ["#x"];
  assert.equal(withClickFloor("waitForSelector", wait, 180000), wait, "only click");
  assert.equal(withClickFloor("click", [{ not: "a selector" }], 180000).length, 1);
  // through the two-phase click the hook uses while a screen opens: the actionability (trial) phase is the one that
  // gave up after 12 s in run 52734607011, and it now waits for the floor
  const calls = [];
  await twoPhaseClick(async (sel, o) => { calls.push(o); }, withClickFloor("click", ["#ps-group-car > summary"], 180000), 60000, { log: () => {} });
  assert.deepEqual(calls, [{ timeout: 180000, trial: true }, { timeout: 180000 }]);
});

test("withTimeoutFloor: the open screen's recipe timeouts are raised to its floor, never lowered", () => {
  const fn = () => true;
  assert.deepEqual(withTimeoutFloor("waitForFunction", [fn, "home-track", { polling: 250, timeout: 90000 }], 180000)[2], { polling: 250, timeout: 180000 });
  assert.deepEqual(withTimeoutFloor("selectOption", ["#ps-subject", "circuit", { timeout: 90000 }], 180000)[2], { timeout: 180000 });
  assert.deepEqual(withTimeoutFloor("waitForSelector", ["#x", { timeout: 15000 }], 180000)[1], { timeout: 180000 });
  const keep = [fn, null, { timeout: 200000 }];
  assert.equal(withTimeoutFloor("waitForFunction", keep, 180000), keep, "already longer");
  const none = ["#x"];
  assert.equal(withTimeoutFloor("click", none, 180000), none, "no options: Playwright's default stays");
  const inf = ["#x", { timeout: 0 }];
  assert.equal(withTimeoutFloor("waitForSelector", inf, 180000), inf, "timeout 0 (no limit) stays");
  const a = [fn, null, { timeout: 1000 }];
  assert.equal(withTimeoutFloor("waitForFunction", a, 0), a, "no floor configured");
  assert.equal(withTimeoutFloor("evaluate", a, 180000), a);
  assert.equal(a[2].timeout, 1000, "the caller's options object is not mutated");
});

test("patchPage: only the open screen with a floor gets it (photostudiocircuit), others keep the recipe's timeout", async () => {
  const got = [];
  const page = { evaluate: async () => null, screenshot: async () => Buffer.alloc(0),
    waitForFunction: async (f, arg, o) => { got.push(o?.timeout); return true; }, click: async () => {}, selectOption: async () => {}, waitForSelector: async () => {} };
  const readiness = { screens: { "photostudio*": { open_timeout_ms: 180000 } } };
  patchPage({ shotState: {}, readiness }, page);
  page.__archiveScreen = "photostudiocircuit";
  await page.waitForFunction(() => true, null, { timeout: 90000 });
  page.__archiveScreen = "title";
  await page.waitForFunction(() => true, null, { timeout: 15000 });
  const retry = { evaluate: async () => null, screenshot: async () => Buffer.alloc(0), waitForFunction: async (f, arg, o) => { got.push(o?.timeout); } };
  patchPage({ shotState: {}, readiness, waitScale: 2 }, retry);
  retry.__archiveScreen = "photostudiocircuit";
  await retry.waitForFunction(() => true, null, { timeout: 90000 });
  assert.deepEqual(got, [180000, 15000, 360000]);
});

test("tagScreenOpens: an archive recipe screen keeps its own id while it runs its parent's open() (watch read as title, run 50502125592)", async () => {
  const parent = { id: "title", open: async () => {} };
  const recipe = { id: "watch", open: async (p) => { await parent.open(p); p.inner = p.__archiveScreen; } };
  const screens = tagScreenOpens([parent, recipe]);
  const p = {};
  await screens[1].open(p);
  assert.equal(p.inner, "watch", "the parent's open inside the recipe does not relabel the page");
  assert.equal(p.__archiveScreen, "watch"); assert.equal(p.__archiveOpening, 0);
  await screens[0].open(p);
  assert.equal(p.__archiveScreen, "title", "the next screen's own open labels it again");
  const bad = tagScreenOpens([{ id: "x", open: async () => { throw new Error("route broke"); } }]);
  await assert.rejects(bad[0].open(p), /route broke/);
  assert.equal(p.__archiveOpening, 0, "a failed open does not leave the page marked as opening");
  await screens[0].open(p);
  assert.equal(p.__archiveScreen, "title");
});
