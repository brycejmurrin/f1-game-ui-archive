// node --test tests/  — the in-race HUD screens (#74): a fixed, frozen pose before the race frame,
// one real race frame, and a lit-frame check (scripts/capture/hud.mjs prepareRaceHud, wired in hook.mjs). No browser.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { raceHudConfig, raceHudFor, poseRaceHud, unposeRaceHud, renderRaceScene, frameLit, prepareRaceHud, raceFrameStats, screenId, keepsRaceState } from "../scripts/capture/hud.mjs";
import { gatePossible, holdRender, patchPage } from "../scripts/capture/hook.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const CFG = JSON.parse(fs.readFileSync(path.join(ROOT, "config/capture.json"), "utf8"));

test("config: in-race HUD screens are posed and stay unstable; the hud-mock record stays in change detection", () => {
  const o = raceHudConfig(CFG.hud.in_race);
  assert.ok(o, "hud.in_race is on");
  assert.deepEqual(o.roots.sort(), ["#campicker", "#hud", "#pausemenu", "#retired-card"]);
  assert.ok(o.frac >= 0 && o.frac < 1 && o.speed > 0, "a real on-track pose");
  for (const s of ["hudtouch", "hudbuttons", "hudmanual", "pause", "racehud-campicker", "racehud-retired"]) assert.ok(s in CFG.unstable, `${s}: a SwiftShader race frame is noisy, so it must be in 'unstable'`);
  for (const set of CFG.hud.sets) for (const cam of CFG.hud.cams) assert.ok(!(screenId(set, cam) in CFG.unstable));
  assert.match(CFG.hud._doc, /no race/i, "the mock is labelled as not in a race");
});

test("raceHudConfig: defaults, overrides, off", () => {
  assert.deepEqual(raceHudConfig({}), { roots: ["#hud", "#pausemenu"], frac: 0.2, speed: 45, lateral: 0, keepState: [], presentTimeoutMs: 15000, minMean: 24, maxDark: 0.7, waitMs: 20000 });
  assert.equal(raceHudConfig({ frac: 0.5, lit: { wait_ms: 5 } }).frac, 0.5);
  assert.equal(raceHudConfig({ lit: { wait_ms: 5 } }).waitMs, 5);
  assert.equal(raceHudConfig({ enabled: false }), null);
  assert.equal(raceHudConfig(undefined), null);
});

test("frameLit: black, a blank clear and a missing canvas are not a race frame", () => {
  const o = raceHudConfig({});
  assert.equal(frameLit({ mean: 80, dark: 0.2 }, o), true);
  assert.equal(frameLit({ mean: 3, dark: 1 }, o), false, "black");
  assert.equal(frameLit({ mean: 30, dark: 0.9 }, o), false, "mostly black (HUD chrome only)");
  assert.equal(frameLit(null, o), false);
});

// a fake __apex: just what poseRaceHud / unposeRaceHud call
function withApex(state, fn) {
  const calls = [];
  let frozen = false;
  const saved = { a: globalThis.__apex, u: globalThis.__archiveHudUndo };
  globalThis.__apex = {
    info: () => ({ track: state.track, state: state.state }),
    freeze: (v) => { if (v !== undefined) { frozen = !!v; calls.push(["freeze", frozen]); } return frozen; },
    jump: (...a) => { calls.push(["jump", ...a]); return { s: 1 }; },
    snapCam: () => calls.push(["snapCam"]),
    refreshHud: () => calls.push(["refreshHud"]),
  };
  delete globalThis.__archiveHudUndo;
  try { return fn(calls, () => frozen); } finally {
    globalThis.__apex = saved.a; if (saved.u === undefined) delete globalThis.__archiveHudUndo; else globalThis.__archiveHudUndo = saved.u;
  }
}

test("poseRaceHud: jumps with the sim unfrozen, then freezes and snaps; unposeRaceHud puts the sim back", () => {
  withApex({ track: "monza", state: "race" }, (calls, frozen) => {
    const r = poseRaceHud({ frac: 0.2, speed: 45, lateral: 0 });
    assert.deepEqual(r, { frac: 0.2, speed: 45, lateral: 0, frozen: true, jumped: true });
    assert.deepEqual(calls.map((c) => c[0]), ["freeze", "jump", "freeze", "snapCam", "refreshHud"]);
    assert.deepEqual(calls[1], ["jump", 0.2, 45, 0]);
    assert.equal(frozen(), true);
    poseRaceHud({ frac: 0.2, speed: 45, lateral: 0 });   // a second pose keeps the first undo record
    assert.equal(unposeRaceHud(), true);
    assert.equal(frozen(), false, "the next screen's recipe drives a live race again");
    assert.equal(unposeRaceHud(), false, "idempotent");
  });
});

test("poseRaceHud: nothing on the title, a SurveyHud fake (no track) or the results sheet", () => {
  for (const st of [{ track: null, state: "menu" }, { track: "monza", state: "results" }, { track: null, state: "race" }]) {
    withApex(st, (calls) => {
      assert.equal(poseRaceHud({ frac: 0.2, speed: 45, lateral: 0 }), null);
      assert.deepEqual(calls, []);
    });
  }
});

test("renderRaceScene: shows #game and renders one presented frame; unposeRaceHud hides it and turns render() off again", async () => {
  const saved = { d: globalThis.document, a: globalThis.__apex, r: globalThis.requestAnimationFrame, u: globalThis.__archiveHudUndo };
  const game = { style: { visibility: "hidden" } };
  let headless = true, inRace = true;
  globalThis.requestAnimationFrame = (cb) => setTimeout(cb, 0);
  globalThis.document = { body: { classList: { contains: (c) => c === "in-race" && inRace } }, getElementById: (id) => (id === "game" ? game : null) };
  globalThis.__apex = { info: () => ({ track: "monza", state: "race" }), headless: (v) => (v === undefined ? headless : (headless = !!v)), awaitPresent: async () => 3 };
  delete globalThis.__archiveHudUndo;
  try {
    assert.deepEqual(await renderRaceScene({ timeoutMs: 10 }), { track: "monza", state: "race", presented: 3 });
    assert.equal(game.style.visibility, "", "#game shown");
    assert.equal(headless, true, "render() off again after the frame");
    assert.equal(unposeRaceHud(), true);
    assert.equal(game.style.visibility, "hidden", "back to how the gallery booted it");
    inRace = false;
    assert.equal(await renderRaceScene({}), null, "not in a race: nothing");
  } finally {
    for (const [k, v] of [["document", saved.d], ["__apex", saved.a], ["requestAnimationFrame", saved.r], ["__archiveHudUndo", saved.u]]) { if (v === undefined) delete globalThis[k]; else globalThis[k] = v; }
  }
});

test("raceFrameStats: samples the drawn game canvas, null without one", () => {
  const saved = { d: globalThis.document, g: globalThis.getComputedStyle };
  const px = (v) => ({ data: new Uint8ClampedArray(32 * 20 * 4).fill(v) });
  const canvases = {
    game: { id: "game", width: 1280, height: 800, _vis: "visible" },
    "game-soft": { id: "game-soft", width: 300, height: 150, _vis: "hidden" },
  };
  globalThis.getComputedStyle = (e) => ({ visibility: e._vis, display: "block" });
  globalThis.document = {
    getElementById: (id) => canvases[id] || null,
    createElement: () => ({ getContext: () => ({ drawImage() {}, getImageData: () => px(100) }) }),
  };
  try {
    assert.deepEqual(raceFrameStats(), { canvas: "game", mean: 100, dark: 0 });
    canvases.game._vis = "hidden";
    assert.equal(raceFrameStats(), null);
  } finally { globalThis.document = saved.d; globalThis.getComputedStyle = saved.g; }
});

test("prepareRaceHud: only the configured roots and a live race; re-renders a black frame until lit, gives up at the budget", async () => {
  const o = { ...raceHudConfig({}), waitMs: 300 };
  const frames = [{ mean: 2, dark: 1 }, { mean: 5, dark: 1 }, { canvas: "game", mean: 80, dark: 0.2 }];
  const seen = [];
  const ev = async (fn) => {
    seen.push(fn.name);
    if (fn.name === "raceFrameStats") return frames.shift();
    if (fn.name === "renderRaceScene") return { track: "monza", state: "race", presented: 2 };
    return { frac: 0.2, frozen: true, jumped: true };
  };
  const r = await prepareRaceHud(ev, "#hud", o);
  assert.deepEqual(seen, ["poseRaceHud", "renderRaceScene", "raceFrameStats", "renderRaceScene", "raceFrameStats", "renderRaceScene", "raceFrameStats"]);
  assert.equal(r.frame.lit, true);
  assert.equal(r.frame.renders, 3);
  assert.deepEqual(r.scene, { track: "monza", state: "race", presented: 2 });
  assert.equal(r.pose.frozen, true);

  const dark = await prepareRaceHud(async (fn) => (fn.name === "raceFrameStats" ? { mean: 1, dark: 1 } : fn.name === "renderRaceScene" ? new Promise((res) => setTimeout(() => res({}), 20)) : { frozen: true }),
    "#hud", { ...o, waitMs: 50 });
  assert.equal(dark.frame.lit, false, "a frame still black at the deadline is recorded, not passed off");

  assert.equal(await prepareRaceHud(async () => { throw new Error("must not run"); }, "#datahub", o), null, "other roots untouched");
  const noRace = [];
  assert.equal(await prepareRaceHud(async (fn) => { noRace.push(fn.name); return null; }, "#hud", o), null, "no live race (SurveyHud hud/hudpause): no record");
  assert.deepEqual(noRace, ["poseRaceHud"], "and no render");
  assert.match((await prepareRaceHud(async () => { throw new Error("boom"); }, "#hud", o)).error, /pose: boom/);
  assert.equal(await prepareRaceHud(async () => null, "#hud", null), null, "off");
});

test("hook: the pose runs before the race frame is rendered, the check after it, the undo at the next screen", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "hudrace-"));
  const seen = [];
  const results = {
    poseRaceHud: { frac: 0.2, speed: 45, lateral: 0, frozen: true, jumped: true },
    renderRaceScene: { track: "monza", state: "race", presented: 2 },
    raceFrameStats: { canvas: "game-soft", mean: 80, dark: 0.2 },
    waitNotBusy: { left: [], waitedMs: 0 },
  };
  const page = patchPage({ shotState: { rotateGate: false, busyWaitMs: 1000 }, raceHud: raceHudConfig({}) }, {
    async evaluate(fn) { const n = typeof fn === "function" ? fn.name || "anon" : "string"; seen.push(n); return results[n]; },
    async screenshot() {},
  });
  await page.evaluate(function resetOverlays() {});
  await page.evaluate(function collectDomInfo() {}, { root: "#hud" });
  const at = (n) => seen.indexOf(n);
  assert.ok(at("poseRaceHud") < at("renderRaceScene") && at("renderRaceScene") < at("raceFrameStats") && at("raceFrameStats") < at("collectDomInfo"), seen.join(" "));
  const shot = path.join(dir, "shots", "hudtouch__desktop-1280x800.png");
  await page.screenshot({ path: shot });
  const st = JSON.parse(fs.readFileSync(path.join(dir, "state", "hudtouch__desktop-1280x800.json"), "utf8"));
  assert.equal(st.race_hud.frame.lit, true);
  assert.equal(st.race_hud.pose.frozen, true);
  assert.equal(st.race_hud.scene.presented, 2);
  seen.length = 0;
  await page.evaluate(function closeRaceLayers() {});
  assert.ok(seen.includes("unposeRaceHud"), "a reused live race starts unfrozen");
  seen.length = 0;
  await page.evaluate(function collectDomInfo() {}, { root: "#settings" });
  assert.ok(!seen.includes("poseRaceHud"), "other screens are untouched");
});

test("renderRaceScene: no soft overlay (TLX on WebGL) samples #game inside the present fence, not after it", async () => {
  const saved = { d: globalThis.document, a: globalThis.__apex, r: globalThis.requestAnimationFrame, u: globalThis.__archiveHudUndo, x: globalThis.GLX };
  const game = { id: "game", width: 834, height: 1194, style: { visibility: "hidden" } };
  let drawn = false, fenceArg = null, apexAwait = 0;
  globalThis.requestAnimationFrame = (cb) => setTimeout(cb, 0);
  globalThis.document = {
    body: { classList: { contains: (c) => c === "in-race" } }, getElementById: (id) => (id === "game" ? game : null),
    // the buffer holds the frame only while the fence's continuation runs
    createElement: () => ({ getContext: () => ({ drawImage() {}, getImageData: () => ({ data: new Uint8ClampedArray(32 * 20 * 4).fill(drawn ? 90 : 0) }) }) }),
  };
  globalThis.__apex = { info: () => ({ track: "monza", state: "race" }), headless: () => true, awaitPresent: async () => { apexAwait++; return 0; } };
  globalThis.GLX = { softPresent: () => false, awaitSoftPresent: (ms, kind) => { fenceArg = kind; drawn = true; return Promise.resolve("frame").finally(() => setTimeout(() => { drawn = false; }, 0)); } };
  delete globalThis.__archiveHudUndo;
  try {
    const r = await renderRaceScene({ timeoutMs: 10 });
    assert.equal(fenceArg, "frame");
    assert.equal(apexAwait, 0, "the soft-overlay wait is not used");
    assert.deepEqual(r, { track: "monza", state: "race", presented: "frame", soft: false, frame: { canvas: "game", mean: 90, dark: 0, at: "present" } });
    globalThis.GLX = { softPresent: () => true, awaitSoftPresent: () => { throw new Error("soft on: __apex.awaitPresent"); } };
    delete globalThis.__archiveHudUndo;
    assert.deepEqual(await renderRaceScene({ timeoutMs: 10 }), { track: "monza", state: "race", presented: 0 });
    assert.equal(apexAwait, 1);
  } finally {
    for (const [k, v] of [["document", saved.d], ["__apex", saved.a], ["requestAnimationFrame", saved.r], ["__archiveHudUndo", saved.u], ["GLX", saved.x]]) { if (v === undefined) delete globalThis[k]; else globalThis[k] = v; }
  }
});

test("prepareRaceHud: a frame sampled inside the present is used, not a later read-back of a cleared buffer", async () => {
  const o = { ...raceHudConfig({}), waitMs: 300 };
  const seen = [];
  const r = await prepareRaceHud(async (fn) => {
    seen.push(fn.name);
    if (fn.name === "raceFrameStats") return { canvas: "game", mean: 0, dark: 1 };
    if (fn.name === "renderRaceScene") return { track: "monza", state: "race", presented: "frame", soft: false, frame: { canvas: "game", mean: 88, dark: 0.2, at: "present" } };
    return { frac: 0.2, frozen: true, jumped: true };
  }, "#hud", o);
  assert.deepEqual(seen, ["poseRaceHud", "renderRaceScene"]);
  assert.equal(r.frame.lit, true);
  assert.equal(r.frame.mean, 88);
  assert.equal(r.frame.at, undefined);
});

test("keep_state (#199): a screen with its own race moment is frozen where its recipe left it, never jumped", async () => {
  const pats = ["racehud-redflag", "racehud-pit-*"];
  assert.equal(keepsRaceState("racehud-pit-box", pats), true);
  assert.equal(keepsRaceState("racehud-redflag", pats), true);
  assert.equal(keepsRaceState("racehud-night", pats), false);
  assert.equal(keepsRaceState(null, pats), false);
  const calls = [], prev = globalThis.__apex;
  globalThis.__apex = { info: () => ({ track: "monza", state: "race" }), jump: () => calls.push("jump"), snapCam: () => calls.push("snap"),
    freeze: (v) => { if (v === undefined) return false; calls.push(`freeze ${v}`); return v; } };
  try {
    assert.deepEqual(poseRaceHud({ frac: 0.2, speed: 45, lateral: 0, keep: true }), { kept: true, frozen: true });
    assert.deepEqual(calls, ["freeze true"]);
    unposeRaceHud();
    assert.deepEqual(calls, ["freeze true", "freeze false"], "the sim runs again at the next screen");
  } finally { globalThis.__apex = prev; delete globalThis.__archiveHudUndo; }
  const o = raceHudConfig({ keep_state: pats }), seen = [];
  await prepareRaceHud(async (fn, a) => { if (fn.name === "poseRaceHud") seen.push(a.keep); return null; }, "#hud", o, "racehud-pit-box");
  await prepareRaceHud(async (fn, a) => { if (fn.name === "poseRaceHud") seen.push(a.keep); return null; }, "#hud", o, "hudtouch");
  assert.deepEqual(seen, [true, false]);
});

test("holdRender: headless(false) and awaitPresent do nothing while a recipe opens, then the game's own are back (#198)", async () => {
  let on = true; const presents = [];
  const api = { headless(v) { if (v !== undefined) on = !!v; return on; }, async awaitPresent(ms) { presents.push(ms); return 1; } };
  const own = { ...api };
  globalThis.__apex = api;
  try {
    assert.equal(holdRender({ headless: true, presents: 0 }), true);
    assert.equal(holdRender({ headless: true }), false, "held once");
    api.headless(false);
    assert.equal(api.headless(), true, "still off");
    assert.equal(await api.awaitPresent(60000), null);
    assert.deepEqual(presents, []);
    assert.equal(holdRender(null), true);
    assert.equal(api.headless, own.headless); assert.equal(api.awaitPresent, own.awaitPresent);
    assert.equal(holdRender(null), false, "nothing held");
    // presents: rendering is the recipe's, only the first present is skipped
    assert.equal(holdRender({ headless: false, presents: 1 }), true);
    api.headless(false);
    assert.equal(on, false);
    assert.equal(await api.awaitPresent(30000), null);
    assert.equal(await api.awaitPresent(60000), 1);
    assert.deepEqual(presents, [60000]);
    holdRender(null);
    assert.equal(holdRender({ headless: true }), false, "a page already rendering is left alone");
  } finally { delete globalThis.__apex; delete globalThis.__archiveRenderHold; }
});

test("raceHudFor: a night scene has its own lit thresholds, a black frame still fails them (#198)", () => {
  const o = raceHudConfig(CFG.hud.in_race), night = raceHudFor(o, "racehud-night");
  assert.equal(raceHudFor(o, "hudtouch"), o);
  assert.equal(raceHudFor(null, "racehud-night"), null);
  assert.equal(night.waitMs, o.waitMs);
  const phone = { mean: 19, dark: 0.69 };   // measured: ios-iphone-landscape, a drawn night frame
  assert.equal(frameLit(phone, o), false); assert.equal(frameLit(phone, night), true);
  assert.equal(frameLit({ mean: 0, dark: 1 }, night), false);
});

test("the render hold is released after open(), and at the next reset when a cut open() could not (#198)", async () => {
  const calls = []; let fail = false;
  const page = patchPage({ raceHud: raceHudConfig({}), readiness: { screens: { "racehud-night": { open_headless: true } } }, watchdog: { enabled: false } }, {
    evaluate: async (fn, a) => { if (fn.name === "holdRender") { calls.push(a ? "hold" : "release"); if (!a && fail) throw new Error("cut"); return true; } return null; },
    screenshot: async () => {}, viewportSize: () => ({ width: 1280, height: 800 }),
  });
  await page.__archiveOnOpen("racehud-night"); await page.__archiveOnOpened();
  assert.deepEqual(calls, ["hold", "release"]);
  await page.__archiveOnOpen("title"); await page.__archiveOnOpened();
  assert.equal(calls.length, 2, "other screens are not held");
  fail = true;
  await page.__archiveOnOpen("racehud-night"); await page.__archiveOnOpened();
  fail = false;
  await page.evaluate(function resetOverlays() {});
  assert.deepEqual(calls.slice(2), ["hold", "release", "release"]);
});

test("gatePossible: only a held portrait phone is asked for the rotate gate (#198)", () => {
  const at = (width, height) => gatePossible({ viewportSize: () => ({ width, height }) });
  assert.equal(at(393, 852), true); assert.equal(at(743, 956), true);
  for (const [w, h] of [[852, 393], [1280, 800], [834, 1194], [1194, 834]]) assert.equal(at(w, h), false, `${w}x${h}`);
  assert.equal(gatePossible({ viewportSize: () => null }), true); assert.equal(gatePossible({}), true);
});
