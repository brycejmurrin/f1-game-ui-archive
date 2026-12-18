// hook.mjs — preloaded into f1-game's capture tools with `node --import` (see capture.mjs).
//
// f1-game's layout-audit.mjs owns WHAT to shoot and HOW to reach each screen; this
// archive only adds what f1-game has no flag for, without editing the checkout:
//   1. determinism: every browser context gets reducedMotion, a fixed clock, a
//      seeded Math.random and (optionally) zero-length CSS animations/transitions;
//   2. extra viewports: cells the archive needs that f1-game's VIEWPORTS catalog
//      lacks (Bryce's settings on desktop) are appended to that same array.
//
// Config arrives as JSON in ARCHIVE_CAPTURE_HOOK:
//   { f1Game, fixedTimeMs, seed, reducedMotion, freezeAnimations, extraViewports[] }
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

function wrapContextOptions(opts = {}) {
  return cfg.reducedMotion ? { reducedMotion: "reduce", ...opts } : opts;
}

async function prepContext(ctx) {
  await ctx.addInitScript(pageDeterminism, { t0: cfg.fixedTimeMs ?? null, seed: cfg.seed ?? null, freeze: !!cfg.freezeAnimations });
  return ctx;
}

function patchBrowser(browser) {
  if (browser.__archivePatched) return browser;
  browser.__archivePatched = true;
  const newContext = browser.newContext.bind(browser);
  browser.newContext = async (opts) => prepContext(await newContext(wrapContextOptions(opts)));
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

export function patchPlaywright(pw) {
  for (const type of [pw.chromium, pw.firefox, pw.webkit]) {
    if (!type || type.__archivePatched) continue;
    type.__archivePatched = true;
    const launch = type.launch.bind(type);
    type.launch = async (o) => patchBrowser(await launch(o));
    const persistent = type.launchPersistentContext.bind(type);
    type.launchPersistentContext = async (dir, o) => prepContext(await persistent(dir, wrapContextOptions(o)));
  }
}

if (cfg) {
  const req = createRequire(path.join(cfg.f1Game, "package.json"));
  patchPlaywright(req("playwright"));
  if (cfg.extraViewports?.length) {
    const ms = await import(pathToFileURL(path.join(cfg.f1Game, "tools/ui/menu-screens.mjs")).href);
    for (const v of cfg.extraViewports) {
      if (ms.VIEWPORTS.some(([n]) => n === v.name)) continue;
      ms.VIEWPORTS.push([v.name, v.context, v.why, v.insets, v.mark]);
    }
  }
}
