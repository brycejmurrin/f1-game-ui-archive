// hook.mjs — preloaded into f1-game's capture tools with `node --import` (see capture.mjs).
//
// f1-game's layout-audit.mjs owns WHAT to shoot and HOW to reach each screen; this
// archive only adds what f1-game has no flag for, without editing the checkout:
//   1. determinism: every browser context gets reducedMotion, a fixed clock, a
//      seeded Math.random and (optionally) zero-length CSS animations/transitions;
//   2. extra viewports: cells the archive needs that f1-game's VIEWPORTS catalog
//      lacks (Bryce's settings on desktop) are appended to that same array;
//   3. owner seed (hud.mjs only): tools/shot/hud-mock.mjs has no profile flag, so for the
//      archive's `bryce` HUD run every context is seeded with his live settings export
//      (f1-game tools/lib/bryce-phone.mjs, the same store layout-audit's bryce-* cells boot on);
//   4. race-start settle: before any page.evaluate that calls `__apex.race(`, wait until the
//      menu's deferred return has landed and the race-start inputs stopped moving (see
//      settleRaceStart). Archive issue: hudmanual "Race start settings changed".
//
// Config arrives as JSON in ARCHIVE_CAPTURE_HOOK:
//   { f1Game, fixedTimeMs, seed, reducedMotion, freezeAnimations, extraViewports[], ownerWindow? }
import { createRequire } from "node:module";
import path from "node:path";
import { pathToFileURL } from "node:url";

const cfg = JSON.parse(process.env.ARCHIVE_CAPTURE_HOOK || "null");

/** Runs in the page before any game script. Keep it self-contained. */
export function pageDeterminism({ t0, seed, freeze }) {
  if (globalThis.__archiveDeterminism) return;
  globalThis.__archiveDeterminism = true;
  if (typeof t0 === "number") {
    const RealDate = Date;
    const off = t0 - RealDate.now();
    class FixedDate extends RealDate {
      constructor(...a) { if (a.length === 0) super(RealDate.now() + off); else super(...a); }
      static now() { return RealDate.now() + off; }
    }
    globalThis.Date = FixedDate;
  }
  if (typeof seed === "number") {
    let s = seed >>> 0;
    Math.random = () => {
      s = (s + 0x6d2b79f5) >>> 0;
      let t = s;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }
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

/**
 * Runs in the page. Waits until a race start would not be cancelled by a menu write that is
 * still queued. f1-game's startRace snapshots entrySettings() (track, laps, weather, time of
 * day, grid, ...) and cancels with "settings changed" if it differs once the circuit is built.
 * On the software renderer, leaving a menu defers its return (MenuTeardown.deferUi: a frame,
 * then a task), and that return (buildSelect -> preparePickerTrack) re-stages the solo-GP
 * draft. When the previous cell's reset leaves that write queued, it lands inside the next
 * cell's __apex.race() and cancels it. f1-game's own tests wait for the same thing
 * (tests/helpers/shared-page.js peelLanded). Settled = the game is not in the menu, or it is
 * and a screen other than #loading is showing, and nothing visible to the page changed for
 * `quiet` consecutive frame+task cycles (each one flushes a deferUi).
 */
export async function settleRaceStart({ quiet = 4, timeoutMs = 8000 } = {}) {
  const cycle = () => new Promise((r) => {
    if (typeof requestAnimationFrame === "function") requestAnimationFrame(() => setTimeout(r, 0));
    else setTimeout(r, 0);
  });
  const showing = (n) => !!n && !n.hidden;
  const stamp = () => {
    const a = globalThis.__apex;
    const info = a && typeof a.info === "function" ? a.info() : null;
    const screens = [...document.querySelectorAll(".screen")].filter(showing).map((n) => n.id);
    const landed = !info || info.state !== "menu" || showing(document.getElementById("overlay"))
      || screens.some((id) => id !== "loading");
    return { landed, key: JSON.stringify([info && info.state, info && info.flow, info && info.raceGrid,
      info && info.lapsTarget, showing(document.getElementById("overlay")), screens]) };
  };
  const end = Date.now() + timeoutMs;
  let last = null, still = 0;
  while (Date.now() < end) {
    await cycle();
    const s = stamp();
    still = s.landed && s.key === last ? still + 1 : 0;
    last = s.key;
    if (still >= quiet) return true;
  }
  return false;
}

export const RACE_START = /__apex\.race\(/;
/**
 * Wraps page.evaluate: an evaluate whose function starts a race first waits for settleRaceStart.
 * Nothing is retried or excused: if the game still cancels the start, the error reaches
 * layout-audit unchanged and the cell fails as before.
 */
export function patchPage(page, log = (m) => process.stderr.write(m + "\n")) {
  if (!page || page.__archiveRaceSettle || typeof page.evaluate !== "function") return page;
  page.__archiveRaceSettle = true;
  const evaluate = page.evaluate.bind(page);
  page.evaluate = async (fn, ...rest) => {
    const src = typeof fn === "function" ? fn.toString() : String(fn);
    if (RACE_START.test(src) && !(await evaluate(settleRaceStart).catch(() => true)))
      log("[archive-hook] race start: menu did not settle in 8 s; starting anyway");
    return evaluate(fn, ...rest);
  };
  return page;
}

function patchContext(ctx) {
  if (ctx.__archiveRaceSettle || typeof ctx.newPage !== "function") return ctx;
  ctx.__archiveRaceSettle = true;
  const newPage = ctx.newPage.bind(ctx);
  ctx.newPage = async (...a) => patchPage(await newPage(...a));
  if (typeof ctx.pages === "function") for (const p of ctx.pages()) patchPage(p);
  return ctx;
}

function wrapContextOptions(c, opts = {}) {
  return c.reducedMotion ? { reducedMotion: "reduce", ...opts } : opts;
}

async function prepContext(c, ctx) {
  await ctx.addInitScript(pageDeterminism, { t0: c.fixedTimeMs ?? null, seed: c.seed ?? null, freeze: !!c.freezeAnimations });
  if (c.ownerSeed) await ctx.addInitScript(c.ownerSeed.fn, c.ownerSeed.entries);
  return patchContext(ctx);
}

/** { fn, entries } for the owner's localStorage seed, from the checkout's own bryce-phone.mjs. */
export async function loadOwnerSeed(f1Game, window) {
  const bp = await import(pathToFileURL(path.join(f1Game, "tools/lib/bryce-phone.mjs")).href);
  const preset = bp.brycePhone({ window });
  if (!preset.profile) throw new Error(`bryce-phone: window ${window} has no owner profile`);
  return { fn: bp.seedStoreInPage, entries: preset.localStorage, profile: preset.profile };
}

function patchBrowser(c, browser) {
  if (browser.__archivePatched) return browser;
  browser.__archivePatched = true;
  const newContext = browser.newContext.bind(browser);
  browser.newContext = async (opts) => prepContext(c, await newContext(wrapContextOptions(c, opts)));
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
      type.launchPersistentContext = async (dir, o) => prepContext(c, await persistent(dir, wrapContextOptions(c, o)));
    }
  }
}

if (cfg) {
  const req = createRequire(path.join(cfg.f1Game, "package.json"));
  if (cfg.ownerWindow) cfg.ownerSeed = await loadOwnerSeed(cfg.f1Game, cfg.ownerWindow);
  patchPlaywright(req("playwright"));
  if (cfg.extraViewports?.length) {
    const ms = await import(pathToFileURL(path.join(cfg.f1Game, "tools/ui/menu-screens.mjs")).href);
    for (const v of cfg.extraViewports) {
      if (ms.VIEWPORTS.some(([n]) => n === v.name)) continue;
      ms.VIEWPORTS.push([v.name, v.context, v.why, v.insets, v.mark]);
    }
  }
}
