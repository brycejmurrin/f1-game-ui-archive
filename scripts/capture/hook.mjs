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
//      for document.fonts.ready, finishes Web Animations and hides the caret. A click/wait that
//      times out prints Playwright's call log (layout-audit keeps only its first line);
//   2. extra viewports: cells the archive needs that f1-game's VIEWPORTS catalog
//      lacks (Bryce's settings on desktop) are appended to that same array;
//   3. owner seed (hud.mjs only): tools/shot/hud-mock.mjs has no profile flag, so for the
//      archive's `bryce` HUD run every context is seeded with his live settings export
//      (f1-game tools/lib/bryce-phone.mjs, the same store layout-audit's bryce-* cells boot on).
//   4. lint (cfg.lint): right before each gallery screenshot, layout-audit's own PROBE plus the
//      archive checks in lint.mjs run in the page and land in <gallery>/lint/<cell>.json.
//      Read-only and best effort: a lint failure is recorded, never fails the shot.
//   5. DOM outline (cfg.dom) and hud-mock lint (cfg.hudLint, cfg.sideDir): dom.mjs patchPageForDom, one
//      call per page at shot time (wirePageForDom below); see dom.mjs for the format and where it lands.
//
// Config arrives as JSON in ARCHIVE_CAPTURE_HOOK:
//   { f1Game, fixedTimeMs, seed, reducedMotion, freezeAnimations, timezoneId, locale,
//     extraViewports[], ownerWindow?, lint, dom?, hudLint?, sideDir? }
import { createRequire } from "node:module";
import fs from "node:fs";
import path from "node:path";
import { archiveProbe, extractProbe, probeDescs } from "./lint.mjs";
import { patchPageForDom } from "./dom.mjs";
import { pathToFileURL } from "node:url";

const cfg = JSON.parse(process.env.ARCHIVE_CAPTURE_HOOK || "null");

/** Runs in the page before any game script. Keep it self-contained.
 *  Exposes globalThis.__archiveReseed(): seed and clock back to their start values. */
export function pageDeterminism({ t0, seed, freeze }) {
  if (globalThis.__archiveDeterminism) return;
  globalThis.__archiveDeterminism = true;
  const resets = [];
  if (typeof t0 === "number") {
    const RealDate = Date;
    let off = 0;
    resets.push(() => { off = t0 - RealDate.now(); });
    class FixedDate extends RealDate {
      constructor(...a) { if (a.length === 0) super(RealDate.now() + off); else super(...a); }
      static now() { return RealDate.now() + off; }
    }
    globalThis.Date = FixedDate;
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

/** In-page, right before a screenshot: web fonts loaded, finite Web Animations at their end state
 *  (CSS !important does not reach element.animate(); infinite ones are left to Playwright's
 *  animations: "disabled"). */
export async function settleForShot() {
  if (document.fonts?.ready) await document.fonts.ready;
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

/** Per-screen reseed + screenshot settle (+ one retry of a cancelled race start), on one Page. Idempotent. */
export function patchPage(c, page) {
  if (!page || page.__archivePatched) return page;
  page.__archivePatched = true;
  const evaluate = page.evaluate.bind(page);
  page.evaluate = async (fn, ...a) => {
    const screenStart = typeof fn === "function" && fn.name === SCREEN_START_FN;
    if (screenStart) await evaluate(() => globalThis.__archiveReseed?.());
    try {
      const r = await evaluate(fn, ...a);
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
  for (const m of ["click", "selectOption", "waitForSelector", "waitForFunction"]) {
    const orig = page[m]?.bind(page);
    if (!orig) continue;
    page[m] = async (...a) => {
      try { return await orig(...a); } catch (e) {
        if (/Timeout \d+ms exceeded/.test(String(e?.message))) console.error(callLogNote(m, a[0], e));
        throw e;
      }
    };
  }
  const screenshot = page.screenshot.bind(page);
  page.screenshot = async (o = {}) => {
    if (c.freezeAnimations) await evaluate(settleForShot).catch(() => {});
    else await evaluate(() => document.fonts?.ready).catch(() => {});
    return screenshot(c.freezeAnimations ? { animations: "disabled", caret: "hide", ...o } : o);
  };
  return page;
}

/** Context options the archive pins (#36): caller options win, except that timezone and locale
 *  are the archive's when set, since day-derived UI and i18n follow them. */
export function wrapContextOptions(c, opts = {}) {
  const o = { ...(c.reducedMotion ? { reducedMotion: "reduce" } : {}), ...opts };
  if (c.timezoneId) o.timezoneId = c.timezoneId;
  if (c.locale) o.locale = c.locale;
  return o;
}

async function prepContext(c, ctx) {
  await ctx.addInitScript(pageDeterminism, { t0: c.fixedTimeMs ?? null, seed: c.seed ?? null, freeze: !!c.freezeAnimations });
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
  wirePageForDom(c, ctx);
  return ctx;
}

/** Shot-time DOM outline (+ hud-mock lint): kept apart from the patches above (dom.mjs). */
function wirePageForDom(c, ctx) {
  if (!(c.dom || c.hudLint) || ctx.__archiveDomWired) return;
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
