// Shot state (#74): the archive shoots the real screen, not the portrait rotate gate, a hidden
// race scene or a loading spinner (scripts/capture/hook.mjs header 4).
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { passRotateGate, renderRaceScene, busyIndicators, waitNotBusy, undoShotState, prepareShot, patchPage } from "../scripts/capture/hook.mjs";
import { shotStateConfig, shotStatePath, collectShotState } from "../scripts/capture/capture.mjs";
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

test("renderRaceScene: off-race screens are left alone", () => withDom({
  document: { getElementById: () => el("game"), body: body() },
  __apex: { info: () => ({ track: null, state: "menu" }), headless: () => true },
}, async () => {
  assert.equal(await renderRaceScene(), null);
}));

test("renderRaceScene: shows #game, renders and presents one frame, then render off again; undo re-hides", () => {
  const calls = [];
  let headless = true;
  const game = el("game"); game.style.visibility = "hidden";
  const apex = {
    info: () => ({ track: "monza", state: "race" }),
    headless: (on) => { if (on !== undefined) { calls.push(`headless(${on})`); headless = on; } return headless; },
    awaitPresent: async (ms) => { calls.push(`awaitPresent(${ms})`); return 3; },
  };
  return withDom({ document: { getElementById: (id) => (id === "game" ? game : null), body: body(["in-race"]) }, __apex: apex }, async () => {
    const r = await renderRaceScene({ timeoutMs: 1234 });
    assert.deepEqual(r, { track: "monza", state: "race", presented: 3 });
    assert.deepEqual(calls, ["headless(false)", "awaitPresent(1234)", "headless(true)"]);
    assert.equal(game.style.visibility, "", "the race canvas is visible for the shot");
    undoShotState();
    assert.equal(game.style.visibility, "hidden", "and hidden again for the next screen");
  });
});

test("busyIndicators / waitNotBusy: Data Hub spinner and a 'loading…' select hold the shot until they clear", () => {
  const spinner = el("", { cls: "dh-loading" });
  const sel = el("dh-gp"); sel.tagName = "SELECT"; sel.selectedOptions = [{ textContent: "loading…" }];
  const hidden = el("", { cls: "dh-loading", display: "none" });
  let busy = [spinner, hidden], selects = [sel];
  const root = { querySelectorAll: (q) => (q === "select" ? selects : busy) };
  return withDom({ document: { querySelector: () => root, body: root } }, async () => {
    assert.deepEqual(busyIndicators("#datahub"), ["div.dh-loading", '#dh-gp "loading…"']);
    setTimeout(() => { busy = [hidden]; sel.selectedOptions = [{ textContent: "Abu Dhabi Grand Prix" }]; }, 30);
    globalThis.__archiveBusyIndicators = busyIndicators;
    const w = await waitNotBusy({ root: "#datahub", ms: 2000, poll: 10 });
    assert.deepEqual(w.left, []);
    assert.ok(w.waitedMs >= 20);
  });
});

test("waitNotBusy: still loading at the deadline is returned, never treated as ready", () => {
  const root = { querySelectorAll: (q) => (q === "select" ? [] : [el("", { cls: "dh-loading" })]) };
  return withDom({ document: { querySelector: () => root, body: root } }, async () => {
    globalThis.__archiveBusyIndicators = busyIndicators;
    const w = await waitNotBusy({ root: "#datahub", ms: 30, poll: 5 });
    assert.deepEqual(w.left, ["div.dh-loading"]);
  });
});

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

test("prepareShot: records the gate, the scene and a slow load; disabled steps do not run", async () => {
  const seen = [];
  const ev = fakePage({ passRotateGate: { gate: true, passed: true, via: "#rotate-race" }, renderRaceScene: { track: "monza", presented: 2 },
    waitNotBusy: { left: ["div.dh-loading"], waitedMs: 20000 } }, seen).evaluate;
  const st = await prepareShot(ev, "#datahub", {});
  assert.deepEqual(st, { rotate_gate: { gate: true, passed: true, via: "#rotate-race" }, race_scene: { track: "monza", presented: 2 }, busy_wait_ms: 20000, loading: ["div.dh-loading"] });
  seen.length = 0;
  assert.deepEqual(await prepareShot(ev, "#x", { rotateGate: false, raceScene: false, busyWaitMs: 0 }), {});
  assert.deepEqual(seen, []);
});

test("patchPage: gate passed right after the race starts (inside open()), state written next to the shot, undone at the next screen", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "shotstate-"));
  const seen = [];
  let gateUp = false;
  const page = patchPage({ shotState: { rotateGate: true, raceScene: true, busyWaitMs: 1000 } }, fakePage({
    startRace: () => { gateUp = true; },
    passRotateGate: () => (gateUp ? (gateUp = false, { gate: true, passed: true, via: "#rotate-race" }) : null),
    renderRaceScene: { track: "monza", state: "race", presented: 1 },
    waitNotBusy: { left: [], waitedMs: 0 },
  }, seen));
  await page.evaluate(function resetOverlays() {});
  await page.evaluate(function startRace() {});
  assert.deepEqual(seen.slice(-2), ["startRace", "passRotateGate"], "the gate is passed before the screen opens anything on top");
  await page.evaluate(function openTuner() {});
  await page.evaluate(function collectDomInfo() {}, { root: "#lighting" });
  const shot = path.join(dir, "shots", "lightingtuner__ios-iphone-portrait.png");
  await page.screenshot({ path: shot });
  const st = JSON.parse(fs.readFileSync(shotStatePath(shot), "utf8"));
  assert.deepEqual(st, { rotate_gate: { gate: true, passed: true, via: "#rotate-race" }, race_scene: { track: "monza", state: "race", presented: 1 } });
  const i = seen.indexOf("collectDomInfo");
  assert.ok(seen.indexOf("renderRaceScene") < i && seen.indexOf("waitNotBusy") < i, "scene and busy wait run before layout-audit measures");
  seen.length = 0;
  await page.evaluate(function closeRaceLayers() {});
  assert.equal(seen[0], "undoShotState", "a reused live race is a new screen too");
  seen.length = 0;
  await page.evaluate(function resetOverlays() {});
  assert.equal(seen[0], "undoShotState");
});

test("patchPage: without shotState nothing extra runs (hud-mock, --no-hook baselines)", async () => {
  const seen = [];
  const page = patchPage({}, fakePage({}, seen));
  await page.evaluate(function startRace() {});
  await page.evaluate(function collectDomInfo() {}, { root: "#hud" });
  await page.screenshot({ path: path.join(os.tmpdir(), "shots", "x.png") });
  assert.deepEqual(seen.filter((x) => typeof x === "string"), ["startRace", "collectDomInfo", "anon"]);
});

// ---- capture.mjs / lint.mjs ------------------------------------------------------------
test("shotStateConfig: defaults on, each step switchable, whole thing off", () => {
  assert.deepEqual(shotStateConfig({}), { rotateGate: true, raceScene: true, busyWaitMs: 20000, presentTimeoutMs: 15000 });
  assert.deepEqual(shotStateConfig({ rotate_gate: false, busy_wait_ms: 0 }), { rotateGate: false, raceScene: true, busyWaitMs: 0, presentTimeoutMs: 15000 });
  assert.equal(shotStateConfig({ enabled: false }), null);
  assert.equal(shotStateConfig(undefined), null);
});

test("collectShotState: per-cell records from first-pass and retry galleries, empty states dropped", () => {
  const files = {
    [path.join("/raw", "state", "a__v.json")]: { rotate_gate: { passed: true } },
    [path.join("/retry", "state", "b__v.json")]: { loading: ["div.dh-loading"], busy_wait_ms: 20000 },
    [path.join("/raw", "state", "c__v.json")]: {},
  };
  const shots = [
    { screen: "a", profile: "default", form: "portrait", src: "shots/a__v.png" },
    { screen: "b", profile: "bryce", form: "landscape", src: "/retry/shots/b__v.png" },
    { screen: "c", profile: "default", form: "desktop", src: "shots/c__v.png" },
    { screen: "d", profile: "default", form: "desktop", src: "shots/d__v.png" },
  ];
  const got = collectShotState(shots, (s) => path.resolve("/raw", s), (p) => files[p] ?? null);
  assert.deepEqual(got, [
    { screen: "a", profile: "default", form: "portrait", rotate_gate: { passed: true } },
    { screen: "b", profile: "bryce", form: "landscape", loading: ["div.dh-loading"], busy_wait_ms: 20000 },
  ]);
});

test("lint: a cell shot while loading, or on the rotate gate, is flagged", () => {
  const { findings } = lintCell({ state: { loading: ["div.dh-loading", '#dh-gp "loading…"'], busy_wait_ms: 20000, rotate_gate: { gate: true, passed: false, why: "no RACE IN PORTRAIT button" } } });
  assert.deepEqual(findings.map((f) => [f.rule, f.sev, f.el]), [
    ["capturedLoading", "warn", "div.dh-loading"], ["capturedLoading", "warn", '#dh-gp "loading…"'], ["rotateGate", "warn", "#rotate-device"]]);
  assert.match(findings[0].detail, /20000 ms/);
  assert.ok(RULES.capturedLoading && RULES.rotateGate);
  assert.deepEqual(lintCell({ state: { rotate_gate: { passed: true }, race_scene: {} } }).findings, [], "a passed gate is not a finding");
});
