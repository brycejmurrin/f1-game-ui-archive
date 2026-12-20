// pre_shot (#117): a screen's state re-asserted right before it is measured and shot
// (scripts/capture/pre-shot.mjs), plus the other per-screen readiness knobs #117 added in hook.mjs:
// hold_clock (trackdesigner) and motion_sensor (hudmanual).
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import vm from "node:vm";
import { preShotSteps, preShotInPage, applyPreShot, preShotWhy } from "../scripts/capture/pre-shot.mjs";
import { patchPage, pageDeterminism, tagScreenOpens, startMotionSensor, undoShotState } from "../scripts/capture/hook.mjs";
import { readinessFor } from "../scripts/capture/readiness.mjs";
import { shotStatePath } from "../scripts/capture/capture.mjs";

const CONFIG = JSON.parse(fs.readFileSync(new URL("../config/capture.json", import.meta.url), "utf8"));

// ---- a tiny DOM: elements with classes, matches() for "#id", ".cls", "#id.cls" and "[open]" ----------
function node(id, { cls = [], open, scrollTop = 0, onClick } = {}) {
  const set = new Set(cls);
  const e = {
    id, open, scrollTop, clicks: 0,
    classList: { contains: (c) => set.has(c), add: (c) => set.add(c), remove: (c) => set.delete(c) },
    matches(sel) {
      return sel.split(",").map((x) => x.trim()).some((one) => {
        const m = one.match(/^(?:#([\w-]+))?((?:\.[\w-]+)*)(\[open\])?$/);
        if (!m) throw new Error(`fake matches: ${one}`);
        if (m[1] && m[1] !== this.id) return false;
        if (m[2] && !m[2].split(".").filter(Boolean).every((c) => set.has(c))) return false;
        if (m[3] && this.open !== true) return false;
        return true;
      });
    },
    click() { this.clicks++; onClick?.(this); },
  };
  return e;
}
function withDocument(els, fn) {
  const saved = globalThis.document;
  const pick = (sel) => sel.split(",").map((s) => s.trim()).flatMap((s) => els[s] ? [].concat(els[s]) : []);
  globalThis.document = { querySelector: (sel) => pick(sel)[0] || null, querySelectorAll: (sel) => pick(sel) };
  return Promise.resolve().then(fn).finally(() => { if (saved === undefined) delete globalThis.document; else globalThis.document = saved; });
}
// The page side of page.evaluate: functions run here against the fake DOM; string expressions are page JS.
const evaluateHere = (scope = {}) => async (fn, arg) => (typeof fn === "function" ? fn(arg) : vm.runInNewContext(fn, { ...scope }));

// f1-game js/ui/pause-opts.js onPauseClick, the two branches that matter for a script's el.click():
// unarmed -> arm (a first press), armed -> the confirming press (the restart itself).
function pauseButton(id, log) {
  return node(id, { onClick: (e) => { if (e.classList.contains("armed")) { e.classList.remove("armed"); log.push(`confirm ${id}`); } else { e.classList.add("armed"); log.push(`arm ${id}`); } } });
}

test("preShotSteps: none, one step or a list; a click without unless (it would click every time) is refused", () => {
  assert.deepEqual(preShotSteps({}), []);
  assert.deepEqual(preShotSteps(null), []);
  assert.deepEqual(preShotSteps({ pre_shot: { selector: "#a", action: "open" } }), [{ selector: "#a", action: "open" }]);
  assert.deepEqual(preShotSteps({ pre_shot: [{ selector: "#b", action: "click", unless: ".armed", guard: "true", _why: "x" }] }),
    [{ selector: "#b", action: "click", unless: ".armed", guard: "true" }], "only the known keys are kept");
  assert.throws(() => preShotSteps({ pre_shot: [{ selector: "#b", action: "click" }] }), /click needs "unless"/);
  assert.throws(() => preShotSteps({ pre_shot: [{ selector: "#b", action: "hover" }] }), /action must be one of/);
  assert.throws(() => preShotSteps({ pre_shot: [{ action: "open" }] }), /selector missing/);
  assert.throws(() => preShotSteps({ pre_shot: [{ selector: "#b", action: "open", guard: 1 }] }), /guard must be a string/);
});

test("preShotInPage: an expired arm is re-armed; an armed button is never clicked (that would confirm)", () => {
  const log = [];
  const btn = pauseButton("pm-restart", log);
  return withDocument({ "#pm-restart": btn }, () => {
    const step = { selector: "#pm-restart", action: "click", unless: ".armed" };
    assert.deepEqual(preShotInPage([step]), [{ selector: "#pm-restart", action: "click", did: true, ok: true }]);
    assert.deepEqual(log, ["arm pm-restart"]);
    assert.deepEqual(preShotInPage([step]), [{ selector: "#pm-restart", action: "click", did: false, ok: true }], "already armed: no click");
    assert.deepEqual(log, ["arm pm-restart"], "never a second (confirming) press");
  });
});

test("preShotInPage: a false guard means no click, and the step is not ok", () => {
  const log = [];
  return withDocument({ "#pm-quit": pauseButton("pm-quit", log) }, () => {
    const [r] = preShotInPage([{ selector: "#pm-quit", action: "click", unless: ".armed", guardOk: false, guardWhy: "guard false" }]);
    assert.equal(r.did, false);
    assert.equal(r.ok, false);
    assert.equal(r.why, "guard false");
    assert.deepEqual(log, []);
  });
});

test("preShotInPage: open re-opens a fold; scroll_top puts every match back at 0 and records how far down it was", () => {
  const fold = node("review", { cls: ["input-review"], open: false });
  const a = node("rs-body", { scrollTop: 351.4 }), b = node("sheet", { scrollTop: 0 });
  return withDocument({ "#pausemenu details.input-review": fold, "#race-settings .sheet": b, "#rs-body": a }, () => {
    const [o, s] = preShotInPage([{ selector: "#pausemenu details.input-review", action: "open" }, { selector: "#race-settings .sheet, #rs-body", action: "scroll_top" }]);
    assert.equal(fold.open, true);
    assert.deepEqual(o, { selector: "#pausemenu details.input-review", action: "open", did: true, ok: true });
    assert.equal(a.scrollTop, 0);
    assert.deepEqual(s, { selector: "#race-settings .sheet, #rs-body", action: "scroll_top", did: true, from: 351, ok: true });
    const [again] = preShotInPage([{ selector: "#pausemenu details.input-review", action: "open" }]);
    assert.equal(again.did, false, "already open: nothing to do");
  });
});

test("preShotInPage: a missing element, or an expect that does not hold, is not ok", () => withDocument({ "#x": node("x") }, () => {
  assert.deepEqual(preShotInPage([{ selector: "#gone", action: "open" }]), [{ selector: "#gone", action: "open", did: false, ok: false, why: "no element" }]);
  const [r] = preShotInPage([{ selector: "#x", action: "click", unless: ".armed", expect: ".armed" }]);
  assert.equal(r.did, true);
  assert.equal(r.ok, false, "the click did not reach the state");
  assert.equal(r.why, "not .armed");
}));

test("applyPreShot: guards are page expressions, evaluated before the one in-page pass; preShotWhy names the first bad step", async () => {
  const log = [];
  const btn = pauseButton("pm-restart", log);
  await withDocument({ "#pm-restart": btn }, async () => {
    const steps = [{ selector: "#pm-restart", action: "click", unless: ".armed", guard: "mode === 'on'" }];
    const off = await applyPreShot(evaluateHere({ mode: "off" }), steps, "measure");
    assert.equal(off.ok, false);
    assert.equal(off.stage, "measure");
    assert.deepEqual(log, [], "CONFIRM QUIT off: a first press would restart, so no click");
    assert.equal(preShotWhy(off), "pre_shot: click #pm-restart: guard false");
    const thrown = await applyPreShot(evaluateHere({}), steps, "measure");
    assert.equal(thrown.ok, false, "a guard that throws (no such global) is false");
    const on = await applyPreShot(evaluateHere({ mode: "on" }), steps, "shot");
    assert.equal(on.ok, true);
    assert.deepEqual(log, ["arm pm-restart"]);
    assert.equal(preShotWhy(on), "");
  });
  assert.equal(await applyPreShot(evaluateHere(), [], "measure"), null, "no steps: nothing runs");
  const broken = await applyPreShot(async () => { throw new Error("Execution context was destroyed\nmore"); }, [{ selector: "#a", action: "open" }], "shot");
  assert.deepEqual(broken, { stage: "shot", ok: false, error: "Execution context was destroyed", steps: [] });
});

// ---- on a Page (hook.mjs patchPage) -----------------------------------------------------------------
function fakePage(seen, { preOk = true } = {}) {
  return {
    async evaluate(fn, arg) {
      const name = typeof fn === "function" ? fn.name || "anon" : "string";
      seen.push(name);
      if (name === "preShotInPage") return arg.map((s) => ({ selector: s.selector, action: s.action, did: true, ok: preOk }));
      if (name === "string") return true;   // guards
      return undefined;
    },
    async screenshot(o) { seen.push(["screenshot", o.path]); },
  };
}
const READINESS = { enforce: true, default: { max_ms: 50, poll_ms: 5, network_idle_ms: 0 },
  screens: { pauserestart: { pre_shot: [{ selector: "#pm-restart", action: "click", unless: ".armed", guard: "true" }] } } };

test("patchPage: pre_shot runs after readiness, before collectDomInfo, and again right before the pixels; both land in the cell state", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "preshot-"));
  const seen = [];
  const page = patchPage({ shotState: { rotateGate: false }, readiness: { ...READINESS, enabled: false } }, fakePage(seen));
  page.__archiveScreen = "pauserestart";
  await page.evaluate(function collectDomInfo() {}, { root: "#pausemenu" });
  const names = seen.filter((x) => typeof x === "string");
  assert.deepEqual(names, ["string", "preShotInPage", "collectDomInfo"], "guard, then the re-arm, then the measure");
  seen.length = 0;
  const shot = path.join(dir, "shots", "pauserestart__ios-iphone-landscape.png");
  await page.screenshot({ path: shot });
  const order = seen.map((x) => (typeof x === "string" ? x : x[0]));
  assert.deepEqual(order, ["fontsSettled", "string", "preShotInPage", "screenshot"], "re-armed last, after the font wait");
  const st = JSON.parse(fs.readFileSync(shotStatePath(shot), "utf8"));
  assert.deepEqual(st.pre_shot.map((p) => [p.stage, p.ok]), [["measure", true], ["shot", true]]);
});

test("patchPage: a pre_shot that cannot reach the state skips the cell at the measure (enforce), or only records (enforce:false)", async () => {
  const seen = [];
  const page = patchPage({ shotState: { rotateGate: false }, readiness: { ...READINESS, enabled: false } }, fakePage(seen, { preOk: false }));
  page.__archiveScreen = "pauserestart";
  await assert.rejects(page.evaluate(function collectDomInfo() {}, { root: "#pausemenu" }), /not ready \(pre_shot: click #pm-restart/);
  assert.ok(!seen.includes("collectDomInfo"), "never measured");
  const rec = patchPage({ shotState: { rotateGate: false }, readiness: { ...READINESS, enabled: false, enforce: false } }, fakePage([], { preOk: false }));
  rec.__archiveScreen = "pauserestart";
  await rec.evaluate(function collectDomInfo() {}, { root: "#pausemenu" });
  assert.equal(rec.__archiveShotState.pre_shot[0].ok, false);
});

test("patchPage: screens without pre_shot (and hud-mock / --no-hook pages) run no extra evaluate", async () => {
  const seen = [];
  const page = patchPage({ shotState: { rotateGate: false }, readiness: { ...READINESS, enabled: false } }, fakePage(seen));
  page.__archiveScreen = "title";
  await page.evaluate(function collectDomInfo() {}, { root: "#overlay" });
  await page.screenshot({ path: path.join(os.tmpdir(), "shots", "title__x.png") });
  assert.deepEqual(seen.filter((x) => typeof x === "string"), ["collectDomInfo", "fontsSettled"]);
});

test("archive config: the #117 pre_shot steps are valid, and the armed doors only click to ENTER the armed state", () => {
  for (const id of ["pauserestart", "pausequit", "pauseinputs", "careergo", "settingspractice"]) {
    const steps = preShotSteps(readinessFor(CONFIG.readiness, id));
    assert.ok(steps.length, `${id} has pre_shot`);
  }
  for (const id of ["pauserestart", "pausequit"]) {
    const [s] = preShotSteps(readinessFor(CONFIG.readiness, id));
    assert.equal(s.action, "click");
    assert.equal(s.unless, ".armed");
    assert.match(s.guard, /PauseOpts\.confirmMode\(\) === 'on'/, "CONFIRM QUIT off would let a first press restart/quit");
    assert.match(s.guard, /pausemenu'\)\.hidden/);
  }
  assert.equal(readinessFor(CONFIG.readiness, "trackdesigner").hold_clock, true);
  assert.ok(readinessFor(CONFIG.readiness, "hudmanual").motion_sensor);
  const cg = readinessFor(CONFIG.readiness, "careergarage").ready;
  assert.match(cg, /firstFrame\.from === 'career'/, "this visit's first frame, not the page's last garage visit");
  assert.match(cg, /GarageScene\.debug\(\)\.key/);
  assert.match(cg, /room\.startsWith\(cs\.team \+ '\|'\)/, "the bay built for the career team");
  assert.equal(preShotSteps(readinessFor(CONFIG.readiness, "garage")).length, 0, "garage* untouched");
});

test("archive config: the clock is after the last session the Data Hub reads (2026 Abu Dhabi race ended 2026-12-06 15:00 UTC)", () => {
  const t = CONFIG.determinism.fixed_time;
  assert.equal(typeof t, "number");
  assert.ok(t > Date.parse("2026-12-06T15:00:00Z") + 30 * 60 * 1000, "past OpenF1's live window: COMPLETED, not UPCOMING");
  assert.equal(new Date(t).toISOString(), "2026-12-15T20:00:00.000Z");
});

// ---- hold_clock: trackdesigner seeds a RANDOMISE from Date.now() at open --------------------------------
test("pageDeterminism: __archiveClockHold stands the clock at t0, and it runs on from t0 when released", async () => {
  const ctx = vm.createContext({ Math: Object.create(Math), Date });
  ctx.globalThis = ctx;
  vm.runInContext(`(${pageDeterminism})({ seed: 26, t0: 1797364800000, freeze: false })`, ctx);
  await new Promise((r) => setTimeout(r, 30));
  assert.ok(vm.runInContext("Date.now()", ctx) >= 1797364800000 + 25, "unheld: the clock runs in real time");
  assert.equal(vm.runInContext("__archiveClockHold(true)", ctx), true);
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(vm.runInContext("Date.now()", ctx), 1797364800000, "held: exactly t0, however long open() takes");
  assert.equal(vm.runInContext("new Date().getTime()", ctx), 1797364800000);
  assert.equal(vm.runInContext("new Date(5).getTime()", ctx), 5, "explicit dates untouched");
  assert.equal(vm.runInContext("__archiveClockHold(false)", ctx), false);
  const after = vm.runInContext("Date.now()", ctx);
  assert.ok(after >= 1797364800000 && after < 1797364800000 + 20, "released: runs on from t0, no jump");
  vm.runInContext("__archiveClockHold(true); __archiveReseed()", ctx);
  await new Promise((r) => setTimeout(r, 15));
  assert.ok(vm.runInContext("Date.now()", ctx) > 1797364800000, "a screen start (reseed) drops a hold");
});

test("pageDeterminism: __archiveClockStep runs the clock in whole steps from t0 until the next reseed (#129 W4, datalive)", async () => {
  const ctx = vm.createContext({ Math: Object.create(Math), Date });
  ctx.globalThis = ctx;
  const t0 = 1797364800000;
  vm.runInContext(`(${pageDeterminism})({ seed: 26, t0: ${t0}, freeze: false })`, ctx);
  assert.equal(vm.runInContext("__archiveClockStep(60000)", ctx), 60000);
  await new Promise((r) => setTimeout(r, 25));
  assert.equal(vm.runInContext("Date.now()", ctx), t0, "inside the first step: t0, however many ms ran");
  assert.equal(vm.runInContext("new Date().getTime()", ctx), t0);
  vm.runInContext("__archiveClockStep(10)", ctx);
  await new Promise((r) => setTimeout(r, 25));
  const t = vm.runInContext("Date.now()", ctx);
  assert.ok(t >= t0 + 20 && (t - t0) % 10 === 0, `still runs, in steps: ${t - t0}`);
  vm.runInContext("__archiveReseed()", ctx);
  await new Promise((r) => setTimeout(r, 15));
  const free = vm.runInContext("Date.now()", ctx);
  assert.ok(free > t0 && free < t0 + 1000, "a screen start (reseed) drops the step: real time again");
});

test("tagScreenOpens: the page's open hooks run around the OUTERMOST open only (hold_clock, motion_sensor)", async () => {
  const calls = [];
  const p = { __archiveOnOpen: async (id) => calls.push(`on ${id}`), __archiveOnOpened: async (id) => calls.push(`off ${id}`) };
  const parent = { id: "careerhub", open: async (page) => { calls.push("careerhub open"); } };
  const screens = [parent, { id: "careergo", open: async (page) => { await parent.open(page); calls.push("careergo click"); } }];
  tagScreenOpens(screens);
  await screens[1].open(p);
  assert.deepEqual(calls, ["on careergo", "careerhub open", "careergo click", "off careergo"]);
  calls.length = 0;
  const failing = [{ id: "trackdesigner", open: async () => { calls.push("open"); throw new Error("timeout"); } }];
  tagScreenOpens(failing);
  await assert.rejects(failing[0].open(p), /timeout/);
  assert.deepEqual(calls, ["on trackdesigner", "open", "off trackdesigner"], "a failed open still releases the clock");
  assert.equal(p.__archiveOpening, 0);
});

test("patchPage: hold_clock holds the page clock only while that screen's open() runs", async () => {
  const seen = [];
  const page = patchPage({ shotState: {}, readiness: { screens: { trackdesigner: { hold_clock: true } } } }, fakePage(seen));
  const screens = tagScreenOpens([{ id: "trackdesigner", open: async (pg) => { seen.push("designer open"); } }, { id: "title", open: async (pg) => { seen.push("title open"); } }]);
  await screens[0].open(page);
  assert.deepEqual(seen, ["anon", "designer open", "anon"], "hold, open, release");
  seen.length = 0;
  await screens[1].open(page);
  assert.deepEqual(seen, ["title open"], "other screens: no extra evaluate");
});

// ---- motion_sensor: hudmanual's TILT pick needs a phone's readings ---------------------------------------
test("startMotionSensor: touch cells get a steady reading until the next screen start; mouse cells none", async () => {
  const saved = {};
  for (const k of ["DeviceOrientationEvent", "matchMedia", "window", "__archiveShotUndo"]) saved[k] = globalThis[k];
  const got = [];
  try {
    globalThis.DeviceOrientationEvent = class { constructor(type, init) { Object.assign(this, { type }, init); } };
    globalThis.window = { dispatchEvent: (e) => got.push([e.type, e.beta, e.gamma]) };
    globalThis.matchMedia = () => ({ matches: false });
    delete globalThis.__archiveShotUndo;
    assert.equal(startMotionSensor({}), null, "a fine pointer (desktop) has no sensor to emulate");
    globalThis.matchMedia = () => ({ matches: true });
    assert.deepEqual(startMotionSensor({ beta: 30, gamma: 0, every_ms: 5 }), { beta: 30, gamma: 0, every_ms: 5 });
    assert.deepEqual(got[0], ["deviceorientation", 30, 0], "a first reading at once");
    await new Promise((r) => setTimeout(r, 30));
    const n = got.length;
    assert.ok(n >= 3, "then a stream");
    assert.equal(startMotionSensor({ every_ms: 5 }).already, true, "one stream per screen");
    assert.equal(undoShotState(), true);
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(got.length, n, "stopped at the next screen start");
  } finally {
    for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete globalThis[k]; else globalThis[k] = v; }
  }
});
