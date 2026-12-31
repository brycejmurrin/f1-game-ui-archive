// hook.mjs — preloaded into f1-game's capture tools with `node --import` (see capture.mjs).
//
// f1-game's layout-audit.mjs owns WHAT to shoot and HOW to reach each screen; this
// archive only adds what f1-game has no flag for, without editing the checkout:
//   1. determinism: every browser context gets reducedMotion, a pinned timezone and
//      locale, a fixed clock, a seeded Math.random and (optionally) zero-length CSS
//      animations/transitions. The gallery shoots every screen of a viewport in ONE page,
//      so the seed and clock are reset at the start of EACH screen (when the tool runs
//      ui-reset's resetOverlays), not only per page load: a screen then renders the same
//      whether it is shot alone or after other screens (#38). Every page.screenshot waits
//      for the loading web font faces (fontsSettled, capped; not document.fonts.ready, which
//      long SwiftShader frames hold back), finishes Web Animations and hides the caret. A click/wait that
//      times out prints Playwright's call log (layout-audit keeps only its first line);
//   2. extra viewports: cells the archive needs that f1-game's VIEWPORTS catalog
//      lacks (Bryce's settings on desktop) are appended to that same array;
//   3. owner seed (hud.mjs only): tools/shot/hud-mock.mjs has no profile flag, so for the
//      archive's `bryce` HUD run every context is seeded with his live settings export
//      (f1-game tools/lib/bryce-phone.mjs, the same store layout-audit's bryce-* cells boot on).
//   4. the shot shows the real screen (#74, cfg.shotState): the portrait race gate is passed
//      through the player's own RACE IN PORTRAIT door as soon as the race puts it up, and right
//      before layout-audit measures a screen (its collectDomInfo) the screen must be READY
//      (readiness.mjs, config readiness: no spinner, fonts, images, network idle, the
//      screen's own f1-game signal, stable non-blank frames for 3D screens), or the cell is
//      skipped as "not ready after Ns" rather than shot mid-load. While a screen is open, its recipe's own
//      Playwright timeouts get the screen's readiness `open_timeout_ms` floor (withTimeoutFloor), a pick f1-game
//      dropped while the recipe waits is made again (readiness `repick`, withRepick), and a recipe call that still
//      times out prints the screen's `open_why` page state. What was done, or a screen
//      still loading at the deadline, is recorded per cell in <gallery>/state/<cell>.json; every
//      change is undone at the next screen start, so a screen shot alone matches a full run;
//   5. lint (cfg.lint): right before each gallery screenshot, layout-audit's own PROBE plus the
//      archive checks in lint.mjs run in the page and land in <gallery>/lint/<cell>.json.
//      Read-only and best effort: a lint failure is recorded, never fails the shot.
//   6. DOM outline (cfg.dom) and hud-mock lint (cfg.hudLint, cfg.sideDir): dom.mjs patchPageForDom, one
//      call per page at shot time, after 4's readiness gate (wirePageForDom below); see dom.mjs for the format.
//   7. extra screens (cfg.extraScreens): config/extra-screens.json recipes appended to SCREENS
//      (extra-screens.mjs injectScreens), so the gallery shoots them like catalog screens.
//   8. Data Hub APIs (cfg.apiFixtures): OpenF1 / Jolpica requests answered from committed fixtures
//      (api-fixtures.mjs), so data* and watch never wait on a rate-limited live feed; a miss goes live.
//   9. watchdog (cfg.watchdog, cfg.deadlineAt; watchdog.mjs): every cell has a hard budget and every page call
//      the hook makes or wraps races it, so no cell (and no in-page promise) can hold the job; an expired
//      cell is skipped as "watchdog: <step> (...)", and no cell starts after the job deadline.
//  10. theme (config profiles.light, #129 W12): an extra viewport whose context has archiveTheme gets that
//      colorScheme and the game's own uiTheme seeded before its first script (wrapContextOptions, seedTheme).
//
// Config arrives as JSON in ARCHIVE_CAPTURE_HOOK:
//   { f1Game, fixedTimeMs, seed, reducedMotion, freezeAnimations, timezoneId, locale,
//     extraViewports[], ownerWindow?, hudViewports?, lint, shotState?, dom?, hudLint?, sideDir?, apiFixtures?, watchdog?, deadlineAt? }
import { createRequire } from "node:module";
import fs from "node:fs";
import path from "node:path";
import { archiveProbe, extractProbe, probeDescs } from "./lint.mjs";
import { prepareRaceHud, raceHudFor, unposeRaceHud } from "./hud.mjs";
import { patchPageForDom } from "./dom.mjs";
import { pathToFileURL } from "node:url";
import { networkTracker, readinessFor, waitReady } from "./readiness.mjs";
import { applyPreShot, preShotSteps, preShotWhy } from "./pre-shot.mjs";
import { cellBudgetMs, createWatchdog, isWatchdog, stepLabel, stepSlackMs, watchdogConfig, withTimeout } from "./watchdog.mjs";
import { routeApiFixtures } from "./api-fixtures.mjs";

const cfg = JSON.parse(process.env.ARCHIVE_CAPTURE_HOOK || "null");

/** Runs in the page before any game script. Keep it self-contained.
 *  Exposes globalThis.__archiveReseed(): seed and clock back to their start values. */
export function pageDeterminism({ t0, seed, freeze }) {
  if (globalThis.__archiveDeterminism) return;
  globalThis.__archiveDeterminism = true;
  const resets = [];
  if (typeof t0 === "number") {
    const RealDate = Date;
    let off = 0, held = null, step = 0;
    // step (readiness clock_step_ms, __archiveClockStep): the clock still runs, in whole steps from t0, so a time
    // the screen stamps a few seconds after open ("updated 12:00:15 PM", datalive) reads the same in every run
    const run = () => { const t = RealDate.now() + off; return step > 0 ? t0 + Math.floor((t - t0) / step) * step : t; };
    const now = () => (held ?? run());
    resets.push(() => { off = t0 - RealDate.now(); held = null; step = 0; });
    class FixedDate extends RealDate {
      constructor(...a) { if (a.length === 0) super(now()); else super(...a); }
      static now() { return now(); }
    }
    globalThis.Date = FixedDate;
    // readiness hold_clock (hook.mjs holdClockFor): the clock stands at t0 while a screen's open() runs, so a
    // screen that seeds from Date.now() on open (trackdesigner's blank RANDOMISE) gets the same seed in every
    // cell; on release it runs on from t0.
    globalThis.__archiveClockHold = (on) => {
      if (on) held = t0;
      else if (held != null) { off = held - RealDate.now(); held = null; }
      return held != null;
    };
    globalThis.__archiveClockStep = (ms) => { step = ms > 0 ? ms : 0; return step; };
  }
  if (typeof seed === "number") {
    let s = 0;
    resets.push(() => { s = seed >>> 0; });
    Math.random = () => {
      s = (s + 0x6d2b79f5) >>> 0;
      let t = s;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }
  globalThis.__archiveReseed = () => { for (const r of resets) r(); return resets.length; };
  globalThis.__archiveReseed();
  if (freeze) {
    const add = () => {
      if (document.getElementById("archive-freeze")) return;
      const st = document.createElement("style");
      st.id = "archive-freeze";
      // 0s (not `none`): animations still fire their end events, so flows that
      // wait for animationend/transitionend do not stall.
      st.textContent = "*,*::before,*::after{animation-duration:0s!important;animation-delay:0s!important;"
        + "transition-duration:0s!important;transition-delay:0s!important;caret-color:transparent!important}";
      (document.head || document.documentElement).appendChild(st);
    };
    if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", add, { once: true });
    else add();
  }
}

/** In-page: every web font face that is loading has loaded (or failed), at most `cap` ms. The faces'
 *  own promises, not document.fonts.ready: the set resolves only after a layout following the last
 *  load, which long SwiftShader frames hold back (readiness.mjs header, fonts). Self-contained. */
export async function fontsSettled(cap = 10000) {
  const fs = document.fonts;
  if (!fs) return;
  const faces = typeof fs[Symbol.iterator] === "function" ? [...fs].filter((f) => f.status === "loading") : null;
  const wait = faces ? Promise.all(faces.map((f) => f.loaded.catch(() => {}))) : fs.ready;
  if (!wait) return;
  await Promise.race([wait, new Promise((r) => setTimeout(r, cap))]);
}

/** In-page, right before a screenshot (after fontsSettled): finite Web Animations at their end state
 *  (CSS !important does not reach element.animate(); infinite ones are left to Playwright's
 *  animations: "disabled"). */
export async function settleForShot() {
  for (const a of document.getAnimations?.() || []) {
    try { a.finish(); } catch { /* infinite: animations:"disabled" handles it */ }
  }
}

/** In-page, after resetOverlays closed something: menu state reached, then two frames and a task
 *  (where f1-game's deferred teardown writes run), then a fixed margin. */
export async function settleAfterReset(ms) {
  const t0 = performance.now();
  // MenuTeardown is a top-level const in f1-game (global lexical scope, not a window property).
  // quitRenderHold() stays true from quitToMenu's beginQuit until its deferred tail (MenuQuitTail
  // .afterOverlay: flow, session, season reload — all read by entrySettings) has run and endQuit
  // cleared it. A race started before that is cancelled as "Race start settings changed".
  // eslint-disable-next-line no-undef
  const mt = () => { try { return typeof MenuTeardown !== "undefined" ? MenuTeardown : null; } catch { return null; } };
  const busy = () => (globalThis.__apex?.info && globalThis.__apex.info().state !== "menu")
    || !!mt()?.quitRenderHold?.();
  while (busy() && performance.now() - t0 < 10000) {
    await new Promise((r) => setTimeout(r, 50));
  }
  for (let i = 0; i < 2; i++) {
    await new Promise((r) => requestAnimationFrame(() => setTimeout(r, 0)));
  }
  await new Promise((r) => setTimeout(r, ms));
}

/** In-page: the portrait race gate (f1-game #rotate-device, CSS-gated on body.in-race on a
 *  held portrait phone) covers the screen. Pass it the way a player does, through its own
 *  RACE IN PORTRAIT button (game.js racePortrait: body.rotate-ok + apex26.portraitOk), and
 *  remember what to put back. null when no gate is up. */
export async function passRotateGate() {
  const gate = document.getElementById("rotate-device");
  const up = () => !!gate && getComputedStyle(gate).display !== "none";
  if (!up()) return null;
  const btn = document.getElementById("rotate-race");
  if (!btn || btn.disabled) return { gate: true, passed: false, why: "no RACE IN PORTRAIT button" };
  const undo = (globalThis.__archiveShotUndo ||= {});
  if (!undo.portrait) {
    let ls = null;
    try { ls = localStorage.getItem("apex26.portraitOk"); } catch { /* private */ }
    undo.portrait = { cls: document.body.classList.contains("rotate-ok"), ls };
  }
  btn.click();
  for (let i = 0; i < 2; i++) await new Promise((r) => requestAnimationFrame(() => setTimeout(r, 0)));
  return { gate: true, passed: !up(), via: "#rotate-race" };
}

/** In-page: a phone's motion sensor at rest (readiness motion_sensor), on touch cells only: a deviceorientation
 *  reading every `every_ms` until the next screen start (undoShotState). The emulated phones have no sensor, so
 *  f1-game's enableTilt() (js/game.js) switched TILT back to BUTTONS after 1.5 s without a reading once the archive
 *  turned headless off for the race frame, and BUTTONS forces automatic gears (hudmanual in portrait, #117).
 *  A real phone reports; calibrate() levels whatever angle it holds. null when not started. */
export function startMotionSensor({ beta = 30, gamma = 0, every_ms = 50 } = {}) {
  if (typeof DeviceOrientationEvent === "undefined" || !matchMedia("(pointer: coarse)").matches) return null;
  const undo = (globalThis.__archiveShotUndo ||= {});
  if (undo.motion) return { beta, gamma, every_ms, already: true };
  const fire = () => window.dispatchEvent(new DeviceOrientationEvent("deviceorientation", { alpha: 0, beta, gamma, absolute: false }));
  fire();
  undo.motion = setInterval(fire, every_ms);
  return { beta, gamma, every_ms };
}

/** In-page, at the next screen start: put back what passRotateGate changed. */
export function undoShotState() {
  const u = globalThis.__archiveShotUndo;
  if (!u) return false;
  delete globalThis.__archiveShotUndo;
  if (u.motion) clearInterval(u.motion);   // startMotionSensor
  if (u.portrait) {
    document.body.classList.toggle("rotate-ok", u.portrait.cls);
    try {
      if (u.portrait.ls == null) localStorage.removeItem("apex26.portraitOk");
      else localStorage.setItem("apex26.portraitOk", u.portrait.ls);
    } catch { /* private */ }
  }
  if (u.scene) {   // readiness revealScene (reveal_scene screens): hide #game again (headless is already back on)
    const g = document.getElementById("game");
    if (g) g.style.visibility = u.scene.vis;
    const soft = document.getElementById("game-soft");
    if (soft && "soft" in u.scene) soft.style.visibility = u.scene.soft;
    // freeze_scene: the sim runs again as before (the next recipe reuses the live race)
    if ("frozen" in u.scene) { try { globalThis.__apex?.freeze?.(!!u.scene.frozen); } catch { /* race gone */ } }
  }
  return true;
}

/** In-page, at every screen start (after undoShotState / unposeRaceHud): the 3D view back to how the gallery boots
 *  it, hidden (menu-capture bootPage hideGame), BOTH canvases. f1-game's curtain (js/ui/loading-screen.js) writes
 *  #game and #game-soft together, and #game-soft (the soft-GL present overlay, an opaque 2D canvas) keeps the last
 *  frame the page presented: after any 3D screen (a garage, a photo studio, a race) the next 2D sheet was shot over
 *  that frame, after a 2D-only run over the plain menu gradient, so the backdrop of ~20 screens flipped with the
 *  batch order (#129 W3: 'menu backdrop toggles'). A screen that shows the 3D view reveals it itself (readiness
 *  reveal_scene, hud.mjs renderRaceScene). Returns which canvases it hid. */
export function resetBackdrop() {
  const hid = [];
  for (const id of ["game", "game-soft"]) {
    const el = document.getElementById(id);
    if (el && el.style.visibility !== "hidden") { el.style.visibility = "hidden"; hid.push(id); }
  }
  return hid;
}

/** In-page, right AFTER every between-screen reset: rendering back off, as the gallery boots it (menu-capture
 *  bootPage __apex.headless(true)). Nothing in f1-game's reset does it, and its instant replay turns rendering on:
 *  each paused seek, and BACK TO PAUSE in the reset itself, runs snapGameCam(paint), which clears headless mode
 *  (js/camera/replay-buf.js snapCamera). The next live-race screen on that page then drew every race frame in
 *  SwiftShader: run 52734607011 took 206-210 s over ceremony-parc after pause-replay (2-12 s without it) and lost it,
 *  and the other viewport's pause-replay, starved by that page, missed its 60 s wait for 100 ticks. A screen that
 *  needs frames turns them on itself (its recipe, readiness reveal_scene, hud.mjs). Returns true when it was on. */
export function stopRendering() {
  const a = globalThis.__apex;
  if (typeof a?.headless !== "function" || a.headless()) return false;
  a.headless(true);
  return true;
}

/** In-page, around a screen's open(): frames of the recipe that no shot shows are not drawn or waited for (#198).
 *  headless (readiness open_headless): rendering stays off although the recipe turns it on, and awaitPresent() does
 *  not wait for a frame nobody draws. presents (readiness open_skip_presents): only the first N awaitPresent() calls
 *  return at once; rendering is the recipe's. racehud-night's recipe draws 5 live frames and
 *  presents them (148 s of a 1280x800 cell in SwiftShader), then hud.mjs prepareRaceHud re-poses the car and draws the
 *  frame that is shot, so none of them is ever seen. The race still ticks headless, so the recipe's own waits
 *  (info().liveTicks) hold as before. on false: the game's own functions back. False when there is nothing to hold. */
export function holdRender(o) {
  const a = globalThis.__apex, held = globalThis.__archiveRenderHold;
  if (!o) {
    if (!held) return false;
    delete globalThis.__archiveRenderHold;
    Object.assign(held.api, held.own);
    return true;
  }
  if (held || typeof a?.headless !== "function" || typeof a.awaitPresent !== "function" || !a.headless()) return false;
  const own = { headless: a.headless, awaitPresent: a.awaitPresent };
  let skip = o.headless ? Infinity : o.presents || 0;
  if (o.headless) a.headless = (v) => (v === undefined ? own.headless.call(a) : own.headless.call(a, true));
  a.awaitPresent = async (ms) => (skip-- > 0 ? null : own.awaitPresent.call(a, ms));
  globalThis.__archiveRenderHold = { api: a, own };
  return true;
}

/** Shot state for the open screen (cfg.shotState; see header 4): the rotate gate, then readiness
 *  (readiness.mjs). ctx: { screen, openAt, shoot, readiness, scale }. Throws "not ready after Ns
 *  (...)" when the screen is not ready in its budget, so layout-audit skips the cell instead of
 *  shooting a mid-load frame (unless readiness.enforce is false: then it is only recorded). */
export async function prepareShot(evaluate, root, o = {}, ctx = {}) {
  const st = {};
  const msg = (e) => String(e?.message || e).split("\n")[0].slice(0, 160);
  if (o.rotateGate !== false) {
    try { const g = await evaluate(passRotateGate); if (g) st.rotate_gate = g; } catch (e) { if (isWatchdog(e)) throw e; st.error = `rotate gate: ${msg(e)}`; }
  }
  const rc = ctx.readiness;
  if (rc && rc.enabled !== false) {
    const spec = readinessFor(rc, ctx.screen ?? null, ctx.scale ?? 1);
    // ctx.guard (patchPage): each readiness step named and raced against the cell watchdog, on the raw evaluate
    const r = await waitReady({ evaluate: ctx.rawEvaluate ?? evaluate, shoot: ctx.shoot, root, spec, openAt: ctx.openAt ?? null,
      ...(ctx.guard ? { guard: ctx.guard } : {}) });
    st.ready = { ...r, screen: ctx.screen ?? null, max_ms: spec.max_ms, ...(spec.pattern ? { pattern: spec.pattern } : {}) };
    if (!r.ok && rc.enforce !== false) {
      const e = new Error(`not ready after ${Math.round(r.wait_ms / 1000)}s (${r.why})`);
      e.shotState = st;
      throw e;
    }
  }
  return st;
}

/** Where a Playwright page method takes its options object, by argument index. */
export const OPTION_ARG = { click: 1, waitForSelector: 1, selectOption: 2, waitForFunction: 2 };

/** Arguments for one recipe call with the open screen's timeout floor (readiness open_timeout_ms):
 *  an explicit `timeout` below `floorMs` is raised to it; no timeout (Playwright's default) or
 *  floorMs 0 leaves the call as it is. Returns the same array when nothing changes. */
export function withTimeoutFloor(method, args, floorMs) {
  const i = OPTION_ARG[method];
  if (!floorMs || i == null) return args;
  const o = args[i];
  if (!o || typeof o !== "object" || typeof o.timeout !== "number" || o.timeout === 0 || o.timeout >= floorMs) return args;
  const out = args.slice();
  out[i] = { ...o, timeout: floorMs };
  return out;
}

/** The hook's own in-page functions (no gate check after them). */
const OWN_FNS = new Set(["passRotateGate", "undoShotState", "resetBackdrop", "stopRendering", "startMotionSensor", "settleForShot", "settleAfterReset", "collectDomInfo",
  "poseRaceHud", "renderRaceScene", "raceFrameStats", "unposeRaceHud"]);   // the last four: hud.mjs, in-race HUD

/** Wrap each catalog screen's open() so the page knows which screen is opening, and when
 *  (readiness: per-screen budgets, ready time measured from open()). Idempotent. The OUTERMOST
 *  open wins: an archive recipe screen (extra-screens.mjs) runs its parent's open() inside its
 *  own, and that inner call used to relabel the page as the parent (watch read as title, so it
 *  got title's 15 s budget: run 50502125592). */
export function tagScreenOpens(screens) {
  for (const s of screens) {
    if (!s || s.__archiveTagged || typeof s.open !== "function") continue;
    const orig = s.open;
    s.__archiveTagged = true;
    s.open = function (p, ...r) {
      if (!p || typeof p !== "object") return orig.call(this, p, ...r);
      const outer = !p.__archiveOpening;
      if (outer) { p.__archiveScreen = s.id; p.__archiveOpenAt = Date.now(); p.__archiveWatch?.screen?.(s.id); }
      p.__archiveOpening = (p.__archiveOpening || 0) + 1;
      const done = () => { p.__archiveOpening = Math.max(0, (p.__archiveOpening || 1) - 1); };
      // patchPage's open hooks (readiness hold_clock): around the OUTERMOST open only
      if (outer && typeof p.__archiveOnOpen === "function") {
        const after = () => (typeof p.__archiveOnOpened === "function" ? p.__archiveOnOpened(s.id) : null);
        return Promise.resolve(p.__archiveOnOpen(s.id))
          .then(() => orig.call(this, p, ...r))
          .then(async (v) => { done(); await after(); return v; }, async (e) => { done(); await after(); throw e; });
      }
      let out;
      try { out = orig.call(this, p, ...r); } catch (e) { done(); throw e; }
      if (out && typeof out.then === "function") return out.then((v) => { done(); return v; }, (e) => { done(); throw e; });
      done();
      return out;
    };
  }
  return screens;
}

/** Functions after which the next screen starts (ui-reset, or menu-capture's live-race reuse). */
export const SCREEN_RESET_FNS = new Set(["resetOverlays", "closeRaceLayers"]);

/** The f1-game function every layout tool evaluates once at the start of each screen
 *  (tools/ui/ui-reset.mjs; also in config tool_contract.exports so a rename fails the contract). */
export const SCREEN_START_FN = "resetOverlays";

/** f1-game js/race/session-entry.js: a start whose settings changed mid-start is cancelled. */
export const RACE_START_CANCELLED = /Race start settings changed/;

/** One stderr note for a timed-out page call: method, target and the tail of Playwright's call log. */
export function callLogNote(method, target, e, tail = 8) {
  const lines = String(e?.message || e).split("\n").map((l) => l.trimEnd()).filter(Boolean);
  const what = typeof target === "string" ? target : typeof target === "function" ? `fn ${target.name || "anonymous"}` : "";
  return `archive hook: ${method}(${what}) timed out\n  ${[lines[0], ...lines.slice(1).slice(-tail)].join("\n  ")}`;
}

/** Run `wait` (the recipe's waitForFunction) while watching for a dropped pick (readiness `repick`): when the page
 *  expression `fell_back` holds on two polls in a row, `select` is set to `value` again (page.selectOption, the
 *  player's own control), at most `tries` times. photostudiocircuit: f1-game gives the SUBJECT pick 20 s to build and
 *  draw the circuit (js/ui/experience.js photoSubject); past that it reopens the studio on the garage (source
 *  "home") and the recipe's wait for "home-track" could never hold (run 50526332090). A second pick finds the
 *  downloads, bundles and (once its build finished) the world already there. Resolves/rejects as `wait` does;
 *  the picks made are on page.__archiveRepicks. */
export async function withRepick(wait, evaluate, page, r, { log = console.error, sleep = (ms) => new Promise((res) => setTimeout(res, ms)) } = {}) {
  let done = false, seen = 0;
  page.__archiveRepicks = 0;
  const run = Promise.resolve().then(wait).finally(() => { done = true; });
  const watch = (async () => {
    while (!done && page.__archiveRepicks < (r.tries ?? 3)) {
      await sleep(r.poll_ms ?? 1000);
      if (done) return;
      const fell = await evaluate(`(() => { try { return !!(${r.fell_back}); } catch (e) { return false; } })()`).catch(() => false);
      seen = fell === true ? seen + 1 : 0;
      if (seen < 2 || done) continue;
      seen = 0;
      page.__archiveRepicks++;
      log(`archive hook: ${page.__archiveScreen} pick fell back; ${r.select} = ${r.value} again (${page.__archiveRepicks}/${r.tries ?? 3})`);
      await page.selectOption(r.select, r.value, { timeout: r.select_timeout_ms ?? 30000 }).catch((e) => log(`  re-pick failed: ${String(e?.message || e).split("\n")[0]}`));
    }
  })();
  try { return await run; } finally { done = true; await watch.catch(() => {}); }
}

/** A recipe click in two phases (cfg.shotState.clickDispatchMs). Run 50581170512 skipped customize/teampicker on
 *  archive-bryce-desktop with "page.click: Timeout 12000ms exceeded" after "performing click action": #mb-garage
 *  was visible, enabled and stable within milliseconds, but its click handler (game.js openGarage) builds the
 *  garage synchronously when it is cold, and a headless title never prebuilds it (GaragePrebuild blockers:
 *  ["headless"]): one 5.7-9.6 s long task, 11.6-12.0 s with the other cell of the job on the CPU, and Playwright's
 *  click waits for the renderer to acknowledge the input. So: (1) a trial click (actionability only, nothing
 *  dispatched) on the recipe's own deadline, so a missing, covered or disabled control still fails as before;
 *  (2) the real click with `dispatchMs`, the time the page may spend running the click's own handler (the
 *  recipes' next step already allows 60 s for that screen to open). A slow handler is logged. */
export async function twoPhaseClick(click, args, dispatchMs, { log = console.error, slowMs = 5000 } = {}) {
  const [sel, o] = args;
  if (!dispatchMs || typeof sel !== "string" || o?.trial || o?.timeout === 0) return click(...args);
  await click(sel, { ...(o || {}), trial: true });
  const t0 = Date.now();
  const r = await click(sel, { ...(o || {}), timeout: Math.max(dispatchMs, typeof o?.timeout === "number" ? o.timeout : 0) });
  const took = Date.now() - t0;
  if (took >= slowMs) log(`archive hook: click(${sel}) took ${(took / 1000).toFixed(1)} s to dispatch (the page was running its handler)`);
  return r;
}

/** The mouse off the page (#129 W3): a desktop cell's pointer stayed wherever the previous screen's recipe last
 *  clicked, so a row under it took :hover (careeroffers D/Dt: Williams, none, then Haas across three snapshots).
 *  A move to a point outside the viewport ends every hover; touch cells have no hover to end, so nothing changes
 *  there. Never throws. */
export async function parkPointer(page) {
  try { await page.mouse.move(-1, -1); return true; } catch { return false; }
}

/** Can this page show f1-game's rotate gate at all (css/overlays.css: portrait, at most 743x956)? Asking the page
 *  after every recipe step costs a drawn frame while a recipe renders: 6-7 s each on a 1280x800 Photo Studio (#198).
 *  No known viewport: ask, as before. */
export function gatePossible(page) {
  let v = null;
  try { v = page.viewportSize?.(); } catch { /* closed */ }
  return !v || (v.height >= v.width && v.width <= 743 && v.height <= 956);
}

/** Per-screen reseed + screenshot settle (+ one retry of a cancelled race start), on one Page. Idempotent. */
export function patchPage(c, page) {
  if (!page || page.__archivePatched) return page;
  page.__archivePatched = true;
  const rawEvaluate = page.evaluate.bind(page);
  const rawShot = page.screenshot.bind(page);
  const specOf = (id) => (c.readiness && id ? readinessFor(c.readiness, id, c.waitScale ?? 1) : null);
  // the cell watchdog (header 8, watchdog.mjs): every page call below races the open cell's deadline
  const wd = watchdogFor(c, page, specOf, rawEvaluate);
  page.__archiveWatch = wd;
  const evaluate = (fn, ...a) => wd.run(stepLabel("evaluate", fn), () => rawEvaluate(fn, ...a));
  // readiness steps (readiness.mjs waitReady guard): named, and bounded by what is left of max_ms plus a slack
  // the screen's readiness step_slack_ms override, capped by watchdog.max_step_slack_ms (watchdog.mjs stepSlackMs)
  const guard = (step, fn, ms) => wd.run(step, () => withTimeout(step, ms + stepSlackMs(wd.cfg, specOf(page.__archiveScreen), c.waitScale ?? 1), fn()));
  // readiness hold_clock: the page clock stands at t0 while this screen's open() runs (tagScreenOpens calls these)
  if (c.readiness) {
    page.__archiveOnOpen = async (id) => {
      const spec = specOf(id);
      page.__archiveClockHeld = !!spec?.hold_clock;
      if (page.__archiveClockHeld) await evaluate(() => globalThis.__archiveClockHold?.(true)).catch(() => {});
      // readiness clock_step_ms: until the next screen start (its reseed clears the step)
      if (spec?.clock_step_ms > 0) await evaluate((ms) => globalThis.__archiveClockStep?.(ms), spec.clock_step_ms).catch(() => {});
      // readiness motion_sensor: before open(), so the recipe's TILT pick sees readings from its first frame
      page.__archiveMotion = spec?.motion_sensor && c.shotState
        ? await evaluate(startMotionSensor, spec.motion_sensor === true ? {} : spec.motion_sensor).catch((e) => ({ error: String(e?.message || e).split("\n")[0] }))
        : null;
      // open_headless only where prepareRaceHud draws the shot's frame itself
      const hold = { headless: !!spec?.open_headless && !!c.raceHud, presents: spec?.open_skip_presents || 0 };
      if (hold.headless || hold.presents > 0) page.__archiveRenderHeld = await evaluate(holdRender, hold).catch(() => false);
    };
    const letRender = async () => {
      if (!page.__archiveRenderHeld) return;
      if (await evaluate(holdRender, null).then(() => true, () => false)) page.__archiveRenderHeld = false;
    };
    page.__archiveLetRender = letRender;   // again at the next reset: a cell cut in its open() could not release it
    page.__archiveOnOpened = async () => {
      await letRender();
      if (!page.__archiveClockHeld) return;
      page.__archiveClockHeld = false;
      await evaluate(() => globalThis.__archiveClockHold?.(false)).catch(() => {});
    };
  }
  // readiness pre_shot (pre-shot.mjs): the screen's state re-asserted after readiness and again right before the shot
  const preShotFor = (id) => { try { return preShotSteps(specOf(id)); } catch (e) { console.error(`archive hook: ${id}: ${e.message}`); return []; } };
  page.evaluate = async (fn, ...a) => {
    const screenStart = typeof fn === "function" && fn.name === SCREEN_START_FN;
    // a cell starts at its screen reset (not one a recipe makes inside its own open())
    if (typeof fn === "function" && SCREEN_RESET_FNS.has(fn.name) && !page.__archiveOpening) await wd.start();
    if (typeof fn === "function" && SCREEN_RESET_FNS.has(fn.name) && !page.__archiveOpening) await page.__archiveLetRender?.();
    if (c.shotState && typeof fn === "function" && SCREEN_RESET_FNS.has(fn.name)) await evaluate(undoShotState).catch(() => {});
    if (c.raceHud && typeof fn === "function" && SCREEN_RESET_FNS.has(fn.name)) await evaluate(unposeRaceHud).catch(() => {});
    if (c.shotState && typeof fn === "function" && SCREEN_RESET_FNS.has(fn.name)) {
      // the previous screen's 3D frame and hover must not show through the next one (#129 W3)
      if (c.shotState.resetBackdrop) await evaluate(resetBackdrop).catch(() => {});
      if (c.shotState.parkPointer) await parkPointer(page);
    }
    if (screenStart) await evaluate(() => globalThis.__archiveReseed?.());
    // layout-audit measures the screen (menu-capture writeMenuCapture) right before its shot.
    if (c.shotState && typeof fn === "function" && SCREEN_RESET_FNS.has(fn.name)) page.__archiveGate = null;
    if (c.shotState && typeof fn === "function" && fn.name === "collectDomInfo" && typeof a[0]?.root === "string") {
      // The recipe's last click left the mouse on whatever is under it now: a hovered option no player chose (#199).
      if (c.shotState.parkPointer) await parkPointer(page);
      // In-race HUD screens (hud.mjs, config hud.in_race): fixed pose, one real race frame, lit check,
      // before readiness, so its waits and frame checks see the rendered race.
      const rh = c.raceHud ? await prepareRaceHud(evaluate, a[0].root, raceHudFor(c.raceHud, page.__archiveScreen), page.__archiveScreen ?? null) : null;
      const shoot = (timeout) => rawShot({ scale: "css", animations: "disabled", caret: "hide", ...(timeout ? { timeout } : {}) });
      const st = await prepareShot(evaluate, a[0].root, c.shotState,
        { screen: page.__archiveScreen ?? null, openAt: page.__archiveOpenAt ?? null, shoot, readiness: c.readiness, scale: c.waitScale ?? 1,
          rawEvaluate, guard });
      if (rh) st.race_hud = rh;
      if (page.__archiveMotion) st.motion_sensor = page.__archiveMotion;
      if (page.__archiveGate && !st.rotate_gate) st.rotate_gate = page.__archiveGate;
      page.__archiveGate = null;
      const pre = await applyPreShot(evaluate, preShotFor(page.__archiveScreen), "measure");
      if (pre) {
        st.pre_shot = [pre];
        if (!pre.ok && c.readiness?.enforce !== false) {
          const e = new Error(`not ready (${preShotWhy(pre)})`);
          e.shotState = st;
          page.__archiveShotState = null;
          throw e;
        }
      }
      page.__archiveShotState = st;
    }
    try {
      const r = await evaluate(fn, ...a);
      if (c.shotState && typeof fn === "function" && SCREEN_RESET_FNS.has(fn.name)
        && await evaluate(stopRendering).catch(() => false) === true) {
        console.error(`archive hook: ${page.__archiveScreen ?? "the previous screen"} left 3D rendering on; turned off before the next screen`);
      }
      // The gate comes up when the race starts, inside the screen's open(). A player passes it
      // there, before opening anything on top: passed at shot time instead, RACE IN PORTRAIT
      // resumes the race and closes the pause -> SETTINGS -> tuner stack the screen opened.
      if (c.shotState?.rotateGate && gatePossible(page) && !screenStart && typeof fn === "function" && !OWN_FNS.has(fn.name)) {
        const g = await evaluate(passRotateGate).catch(() => null);
        if (g) page.__archiveGate = g;
      }
      // Leaving a screen (e.g. quitting hudpause's race) queues deferred menu writes ("a frame,
      // then a task" on software GL). Let them land now, the same way for every screen, so the
      // next screen's __apex.race() is not cancelled by them and nothing depends on runner speed.
      if (screenStart && (r?.closed?.length || r?.fallbackIds?.length)) await evaluate(settleAfterReset, c.resetSettleMs ?? 400).catch(() => {});
      return r;
    } catch (e) {
      // f1-game cancels a race start when a deferred menu write (e.g. the draft restaged after
      // quitting the previous race screen) lands inside __apex.race(); its own test helper waits
      // that write out (tests/helpers/shared-page.js toMenu). The gallery does not, so a race
      // screen after hudpause flakes. The cancel quits to the menu: settle, reseed, retry once.
      if (!RACE_START_CANCELLED.test(String(e?.message))) throw e;
      console.error(`archive hook: race start cancelled by a late settings write; retrying once (${String(e.message).split("\n")[0]})`);
      await new Promise((r) => setTimeout(r, c.retrySettleMs ?? 750));
      await evaluate(() => globalThis.__archiveReseed?.()).catch(() => {});
      return evaluate(fn, ...a);
    }
  };
  // layout-audit keeps only the first line of a cell's error ("page.click: Timeout 12000ms
  // exceeded."). Playwright's call log under it says WHY (not visible, not stable, another element
  // intercepts pointer events): print it so a skipped cell's cause is in the job log.
  for (const m of ["click", "selectOption", "waitForSelector", "waitForFunction", "goto"]) {
    const orig = page[m]?.bind(page);
    if (!orig) continue;
    page[m] = async (...a) => {
      // the open screen's recipe timeouts get the screen's floor (readiness open_timeout_ms; retry pass scaled)
      const floor = c.readiness && page.__archiveScreen ? readinessFor(c.readiness, page.__archiveScreen, c.waitScale ?? 1).open_timeout_ms : 0;
      a = withTimeoutFloor(m, a, floor);
      const spec = c.readiness && page.__archiveScreen ? readinessFor(c.readiness, page.__archiveScreen, c.waitScale ?? 1) : null;
      try {
        // readiness `repick` (photostudiocircuit): while the recipe waits, a pick that f1-game dropped is made again
        const step = stepLabel(m, a[0]);
        if (m === "waitForFunction" && spec?.repick) return await wd.run(step, () => withRepick(() => orig(...a), evaluate, page, spec.repick));
        // a recipe's click: actionability on its own deadline, then the page's handler gets the open budget
        // (click_dispatch_ms); both phases race the cell watchdog, so the dispatch never outlives the cell
        if (m === "click" && page.__archiveOpening && c.shotState?.clickDispatchMs) return await wd.run(step, () => twoPhaseClick(orig, a, c.shotState.clickDispatchMs));
        return await wd.run(step, () => orig(...a));
      } catch (e) {
        if (/Timeout \d+ms exceeded/.test(String(e?.message))) {
          console.error(callLogNote(m, a[0], e));
          // what the page was doing when the recipe gave up (readiness open_why, e.g. the studio's source)
          if (spec?.open_why) console.error(`  ${page.__archiveScreen} page state: ${await evaluate(`(() => { try { return String(${spec.open_why}); } catch (e) { return "open_why threw: " + e.message; } })()`).catch((x) => "unavailable: " + String(x?.message || x).split("\n")[0])}`);
        }
        throw e;
      }
    };
  }
  const screenshot = page.screenshot.bind(page);
  page.screenshot = async (o = {}) => {
    const st = page.__archiveShotState;
    page.__archiveShotState = null;
    const sp = o && o.path;
    const gallery = sp && path.basename(path.dirname(sp)) === "shots" && sp.endsWith(".png");
    await evaluate(fontsSettled).catch(() => {});
    if (c.freezeAnimations) await evaluate(settleForShot).catch(() => {});
    // pre_shot again, last thing before the pixels: lint and the DOM outline ran since the measuring pass
    if (c.shotState && gallery) {
      const pre = await applyPreShot(evaluate, preShotFor(page.__archiveScreen), "shot");
      if (pre && st) (st.pre_shot ||= []).push(pre);
      if (pre && !pre.ok) console.error(`archive hook: ${page.__archiveScreen} at the shot: ${preShotWhy(pre)}`);
    }
    if (st && Object.keys(st).length && gallery) {
      const dst = path.join(path.dirname(path.dirname(sp)), "state", path.basename(sp).replace(/\.png$/, ".json"));
      try { fs.mkdirSync(path.dirname(dst), { recursive: true }); fs.writeFileSync(dst, JSON.stringify(st)); } catch {}
    }
    const out = await wd.run("screenshot", () => screenshot(c.freezeAnimations ? { animations: "disabled", caret: "hide", ...o } : o));
    if (gallery) wd.finish();   // the cell's shot is on disk: nothing left to watch
    return out;
  };
  page.on?.("close", () => wd.closed());
  return page;
}

/** The page's cell watchdog (watchdog.mjs): budgets from the screen's readiness spec, the job deadline from
 *  capture.mjs, a responsiveness probe after an expiry, and page.close() as the backstop. Disabled
 *  (cfg.watchdog.enabled false): a pass-through with the same API. */
export function watchdogFor(c, page, specOf, rawEvaluate) {
  const wcfg = watchdogConfig(c.watchdog);
  const scale = c.waitScale ?? 1;
  if (wcfg.enabled === false) {
    const run = (step, fn) => fn();
    return { cfg: wcfg, run, start: async () => {}, screen() {}, finish() {}, closed() {}, deadline: () => Infinity };
  }
  const wd = createWatchdog({
    cfg: wcfg,
    deadlineAt: typeof c.deadlineAt === "number" ? c.deadlineAt : null,
    budgetFor: (id) => cellBudgetMs(wcfg, specOf(id), scale),
    label: () => { try { const v = page.viewportSize?.(); return v ? `${v.width}x${v.height}` : ""; } catch { return ""; } },
    probe: (ms) => withTimeout("probe", ms, rawEvaluate(() => 1)).then(() => true, () => false),
    close: () => withTimeout("page close", 15000, page.close({ runBeforeUnload: false })),
  });
  return Object.assign(wd, { cfg: wcfg });
}

/** Context options the archive pins (#36): caller options win, except that timezone and locale
 *  are the archive's when set, since day-derived UI and i18n follow them. */
export function wrapContextOptions(c, opts = {}) {
  opts = swapWindow(c.hudSwaps, opts, ["viewport", "screen"]);
  const o = { ...(c.reducedMotion ? { reducedMotion: "reduce" } : {}), ...opts };
  if (c.timezoneId) o.timezoneId = c.timezoneId;
  if (c.locale) o.locale = c.locale;
  // 10. theme (archive `light` profile, #129 W12): an archive viewport's context.archiveTheme is not a Playwright
  //    option. It sets colorScheme over the gallery's hard-coded "dark"; prepContext seeds the game's own setting.
  const theme = contextTheme(opts);
  delete o.archiveTheme;
  if (theme) o.colorScheme = theme === "light" ? "light" : "dark";
  return o;
}

/**
 * HUD mock cells shot at a window f1-game's device table has not got (config hud.cells[].viewport, by device name):
 * { "<w>x<h>": { width, height } } from the size hud-mock asks for to the size the archive wants. Throws when the device
 * is not in f1-game's table.
 */
export function hudViewportSwaps(want, devices) {
  const out = {};
  for (const [name, v] of Object.entries(want || {})) {
    const d = devices?.[name];
    if (!d) throw new Error(`hud.cells: ${name} is not an f1-game HUD device`);
    if (!(v?.width > 0 && v?.height > 0)) throw new Error(`hud.cells: ${name} needs a viewport { width, height }`);
    out[`${d.w}x${d.h}`] = { width: v.width, height: v.height };
  }
  return out;
}

/** `o` with each size under `keys` replaced by its swap (hudViewportSwaps); `o` itself when nothing is swapped. */
export function swapWindow(swaps, o, keys) {
  const hit = keys.filter((k) => swaps && o?.[k] && swaps[`${o[k].width}x${o[k].height}`]);
  return hit.length ? { ...o, ...Object.fromEntries(hit.map((k) => [k, { ...swaps[`${o[k].width}x${o[k].height}`] }])) } : o;
}

/** hud-mock sizes its one page per cell with setViewportSize: apply the swaps there too. */
function patchPageForHudSize(swaps, page) {
  const size = page.setViewportSize.bind(page);
  page.setViewportSize = (vp) => size(swapWindow(swaps, { vp }, ["vp"]).vp);
  return page;
}

/** The game theme an archive viewport asks for (context.archiveTheme), or null. */
export function contextTheme(opts) {
  const t = opts && opts.archiveTheme;
  return typeof t === "string" && /^[a-z]+$/.test(t) ? t : null;
}

/** Init script: the game's own uiTheme (GameStore key apex26.uiTheme, JSON-encoded; f1-game tools/ui/theme-axis.mjs
 *  themeInitScript), before any game script reads it. Self-contained. */
export function seedTheme(arg) {
  try { localStorage.setItem(arg.key, JSON.stringify(arg.theme)); } catch (_) { /* storage blocked: colorScheme still applies */ }
}
export const THEME_KEY = "apex26.uiTheme";

async function prepContext(c, ctx, theme = null) {
  await ctx.addInitScript(pageDeterminism, { t0: c.fixedTimeMs ?? null, seed: c.seed ?? null, freeze: !!c.freezeAnimations });
  if (theme) await ctx.addInitScript(seedTheme, { key: THEME_KEY, theme });
  if (c.apiFixtures) await routeApiFixtures(ctx, c.apiFixtures);   // 8. Data Hub APIs from fixtures/ (api-fixtures.mjs)
  if (c.shotState && c.readiness && c.readiness.enabled !== false) await ctx.addInitScript(networkTracker);
  if (c.ownerSeed) await ctx.addInitScript(c.ownerSeed.fn, c.ownerSeed.entries);
  if (!ctx.__archivePatched) {
    ctx.__archivePatched = true;
    for (const p of ctx.pages?.() || []) patchPage(c, p);
    const newPage = ctx.newPage.bind(ctx);
    ctx.newPage = async (...a) => patchPage(c, await newPage(...a));
  }
  if (c.lint && !ctx.__archiveLint) {
    ctx.__archiveLint = true;
    const newPage = ctx.newPage.bind(ctx);
    ctx.newPage = async (...a) => patchPageForLint(c, await newPage(...a));
  }
  if (c.hudSwaps && !ctx.__archiveHudSize) {
    ctx.__archiveHudSize = true;
    const newPage = ctx.newPage.bind(ctx);
    ctx.newPage = async (...a) => patchPageForHudSize(c.hudSwaps, await newPage(...a));
  }
  wirePageForDom(c, ctx);
  return ctx;
}

/** Shot-time DOM outline (+ hud-mock lint): kept apart from the patches above (dom.mjs). */
function wirePageForDom(c, ctx) {
  if (!(c.dom || c.hudLint || c.hudQuietMs || c.hudCalmRadio) || ctx.__archiveDomWired) return;
  ctx.__archiveDomWired = true;
  for (const p of ctx.pages?.() || []) patchPageForDom(c, p, { lintPage });
  const newPage = ctx.newPage.bind(ctx);
  ctx.newPage = async (...a) => patchPageForDom(c, await newPage(...a), { lintPage });
}

/** { fn, entries } for the owner's localStorage seed, from the checkout's own bryce-phone.mjs. */
export async function loadOwnerSeed(f1Game, window) {
  const bp = await import(pathToFileURL(path.join(f1Game, "tools/lib/bryce-phone.mjs")).href);
  const preset = bp.brycePhone({ window });
  if (!preset.profile) throw new Error(`bryce-phone: window ${window} has no owner profile`);
  return { fn: bp.seedStoreInPage, entries: preset.localStorage, profile: preset.profile };
}

let lintTools = null;
async function loadLintTools(c) {
  if (lintTools) return lintTools;
  const src = fs.readFileSync(path.join(c.f1Game, "tools/ui/layout-audit.mjs"), "utf8");
  const tf = await import(pathToFileURL(path.join(c.f1Game, "tools/ui/tap-floor.mjs")).href);
  lintTools = { probe: extractProbe(src), ensureTapFloor: tf.ensureTapFloor };
  return lintTools;
}

/** Lint facts for the open screen; never throws. */
export async function lintPage(c, page, root) {
  const raw = { root, probe: null, archive: null };
  const msg = (e) => String(e?.message || e).split("\n")[0].slice(0, 200);
  try {
    const t = await loadLintTools(c);
    if (!t.probe) throw new Error("layout-audit PROBE not found (tool_contract.lint)");
    await t.ensureTapFloor(page);
    raw.probe = await page.evaluate(`(${t.probe})(${JSON.stringify(root)})`);
  } catch (e) { raw.error = `probe: ${msg(e)}`; }
  try {
    raw.archive = await page.evaluate(archiveProbe, { root, descs: probeDescs(raw.probe) });
  } catch (e) { raw.error = `${raw.error ? raw.error + "; " : ""}archive: ${msg(e)}`; }
  return raw;
}

// menu-capture.mjs writeMenuCapture: page.evaluate(collectDomInfo, { root }) then
// page.screenshot({ path: <out>/shots/<cell>.png }). The first names the screen root; the
// second is where the cell's lint goes (<out>/lint/<cell>.json), measured before the shot.
function patchPageForLint(c, page) {
  if (page.__archiveLint) return page;
  page.__archiveLint = true;
  let root = null;
  const evaluate = page.evaluate.bind(page);
  page.evaluate = (fn, arg) => {
    if (typeof fn === "function" && fn.name === "collectDomInfo" && arg && typeof arg.root === "string") root = arg.root;
    return evaluate(fn, arg);
  };
  const screenshot = page.screenshot.bind(page);
  page.screenshot = async (o = {}) => {
    const p = o && o.path;
    if (root && p && path.basename(path.dirname(p)) === "shots" && p.endsWith(".png")) {
      const raw = await lintPage(c, page, root);
      if (page.__archiveShotState && Object.keys(page.__archiveShotState).length) raw.state = page.__archiveShotState;
      const dst = path.join(path.dirname(path.dirname(p)), "lint", path.basename(p).replace(/\.png$/, ".json"));
      try { fs.mkdirSync(path.dirname(dst), { recursive: true }); fs.writeFileSync(dst, JSON.stringify(raw)); } catch {}
      root = null;
    }
    return screenshot(o);
  };
  return page;
}

function patchBrowser(c, browser) {
  if (browser.__archivePatched) return browser;
  browser.__archivePatched = true;
  const newContext = browser.newContext.bind(browser);
  browser.newContext = async (opts) => prepContext(c, await newContext(wrapContextOptions(c, opts)), contextTheme(opts));
  // browser.newPage() makes its own context; route it through newContext.
  browser.newPage = async (opts) => {
    const ctx = await browser.newContext(opts);
    const page = await ctx.newPage();
    const close = page.close.bind(page);
    page.close = async (o) => { await close(o); await ctx.close().catch(() => {}); };
    return page;
  };
  return browser;
}

/**
 * The VIEWPORTS entry ([name, context, why, insets, mark]) for one config extra_viewports item. `like`: the
 * name of an f1-game viewport whose context and insets the archive cell copies (the bryce iPad cells take
 * ios-ipad-* as-is, so they match what the game's own layout-audit tests), with `context` merged on top.
 * Throws when `like` names no viewport: a renamed f1-game viewport must not silently become a bare one.
 */
export function extraViewportEntry(v, viewports = []) {
  if (!v.like) return [v.name, v.context, v.why, v.insets, v.mark];
  const base = viewports.find(([n]) => n === v.like);
  if (!base) throw new Error(`extra viewport ${v.name}: like ${v.like} is not an f1-game viewport`);
  return [v.name, { ...base[1], ...(v.context || {}) }, v.why, v.insets ?? base[3], v.mark];
}

// f1-game's harness (tools/lib/harness.mjs launchChromium) does launchServer() + connect(), not
// launch(): every way to get a Browser is wrapped, so the hook applies whichever path the tool takes.
export function patchPlaywright(pw, c = cfg) {
  for (const type of [pw.chromium, pw.firefox, pw.webkit]) {
    if (!type || type.__archivePatched) continue;
    type.__archivePatched = true;
    for (const m of ["launch", "connect", "connectOverCDP"]) {
      if (typeof type[m] !== "function") continue;
      const orig = type[m].bind(type);
      type[m] = async (...a) => patchBrowser(c, await orig(...a));
    }
    if (typeof type.launchPersistentContext === "function") {
      const persistent = type.launchPersistentContext.bind(type);
      type.launchPersistentContext = async (dir, o) => prepContext(c, await persistent(dir, wrapContextOptions(c, o)), contextTheme(o));
    }
  }
}

if (cfg) {
  const req = createRequire(path.join(cfg.f1Game, "package.json"));
  if (cfg.ownerWindow) cfg.ownerSeed = await loadOwnerSeed(cfg.f1Game, cfg.ownerWindow);
  if (cfg.hudViewports) {
    const { DEVICES } = await import(pathToFileURL(path.join(cfg.f1Game, "tools/lib/hud-survey-matrix.mjs")).href);
    cfg.hudSwaps = hudViewportSwaps(cfg.hudViewports, DEVICES);
  }
  patchPlaywright(req("playwright"));
  const ms = cfg.extraViewports?.length || cfg.shotState
    ? await import(pathToFileURL(path.join(cfg.f1Game, "tools/ui/menu-screens.mjs")).href) : null;
  // The same module instance layout-audit imports: its screens now say which screen is opening.
  if (cfg.shotState && Array.isArray(ms?.SCREENS)) tagScreenOpens(ms.SCREENS);
  if (cfg.extraViewports?.length) {
    for (const v of cfg.extraViewports) {
      if (ms.VIEWPORTS.some(([n]) => n === v.name)) continue;
      ms.VIEWPORTS.push(extraViewportEntry(v, ms.VIEWPORTS));
    }
  }
  // 7. archive recipe screens (config/extra-screens.json, extra-screens.mjs): appended to SCREENS
  //    the same way, each on its catalog parent's open() route plus UI clicks.
  if (cfg.extraScreens?.length) {
    const ms = await import(pathToFileURL(path.join(cfg.f1Game, "tools/ui/menu-screens.mjs")).href);
    const { injectScreens } = await import("./extra-screens.mjs");
    injectScreens(ms.SCREENS, cfg.extraScreens);
    if (cfg.shotState) tagScreenOpens(ms.SCREENS);   // the recipes too (tagged above before they existed)
  }
}
