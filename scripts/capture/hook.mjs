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
//      (f1-game tools/lib/bryce-phone.mjs, the same store layout-audit's bryce-* cells boot on).
//   4. lint (cfg.lint): right before each gallery screenshot, layout-audit's own PROBE plus the
//      archive checks in lint.mjs run in the page and land in <gallery>/lint/<cell>.json.
//      Read-only and best effort: a lint failure is recorded, never fails the shot.
//
// Config arrives as JSON in ARCHIVE_CAPTURE_HOOK:
//   { f1Game, fixedTimeMs, seed, reducedMotion, freezeAnimations, extraViewports[], ownerWindow?, lint }
import { createRequire } from "node:module";
import fs from "node:fs";
import path from "node:path";
import { archiveProbe, extractProbe, probeDescs } from "./lint.mjs";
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

function wrapContextOptions(c, opts = {}) {
  return c.reducedMotion ? { reducedMotion: "reduce", ...opts } : opts;
}

async function prepContext(c, ctx) {
  await ctx.addInitScript(pageDeterminism, { t0: c.fixedTimeMs ?? null, seed: c.seed ?? null, freeze: !!c.freezeAnimations });
  if (c.ownerSeed) await ctx.addInitScript(c.ownerSeed.fn, c.ownerSeed.entries);
  if (c.lint && !ctx.__archiveLint) {
    ctx.__archiveLint = true;
    const newPage = ctx.newPage.bind(ctx);
    ctx.newPage = async (...a) => patchPageForLint(c, await newPage(...a));
  }
  return ctx;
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
