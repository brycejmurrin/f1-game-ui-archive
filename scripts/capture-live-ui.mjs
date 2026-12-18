#!/usr/bin/env node
// Exhaustive live Apex UI capture: Default vs Bryce's settings x portrait/landscape/desktop.
// Targets live deployed https://brycejmurrin.github.io/f1-game/ (or --url=...).
// Atomically acquires /workspace/apex-ui-shots/capture.lock and always releases it on exit.

import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import sharp from "/home/box/mcp/apex-f1-tip/node_modules/sharp/dist/index.mjs";

const ROOT = "/home/box/mcp/apex-f1-tip";
const LOCK = "/workspace/apex-ui-shots/capture.lock";
const BRYCE_BACKUP = "/workspace/apex-ui-shots/2026-12-17-bryce-export/bryce-backup-2026-12-17.json";

const { launchChromium } = await import(ROOT + "/tools/lib/harness.mjs");
const ms = await import(ROOT + "/tools/ui/menu-screens.mjs");
const { resetToTitleState } = await import(ROOT + "/tools/ui/ui-reset.mjs");
const { themeInitScript, THEME_KEY } = await import(ROOT + "/tools/ui/theme-axis.mjs");
const bp = await import(ROOT + "/tools/lib/bryce-phone.mjs");

const args = Object.fromEntries(
  process.argv.slice(2).map((a) => {
    const [k, ...rest] = a.replace(/^--/, "").split("=");
    return [k, rest.length ? rest.join("=") : "1"];
  })
);

const LIVE_URL = (args.url || "https://brycejmurrin.github.io/f1-game/").replace(/\/?$/, "/");
const OUT = args.out || "/workspace/apex-ui-shots/2026-12-18-exhaustive";
const TAG = args.tag || "exhaustive";
const onlyCells = args.cells ? args.cells.split(",") : null;
const onlyScreens = args.screens ? args.screens.split(",") : null;
const SKIP_STANDALONE = args["skip-standalone"] === "1";

fs.mkdirSync(path.join(OUT, "logs"), { recursive: true });
fs.mkdirSync(path.join(OUT, "images"), { recursive: true });

// ── Atomic lock acquisition & guaranteed cleanup ────────────────────────────
let lockHeld = false;
function isPidAlive(pid) {
  if (!pid || !Number.isFinite(pid)) return false;
  try { process.kill(pid, 0); return true; } catch { return false; }
}
function acquireLock() {
  const payload = () =>
    "owner=Mcp Tester pid=" + process.pid +
    " expires=" + new Date(Date.now() + 30 * 60000).toISOString().replace(/\.\d+Z$/, "Z") + "\n";
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const fd = fs.openSync(LOCK, "wx");
      fs.writeSync(fd, payload());
      fs.closeSync(fd);
      lockHeld = true;
      return;
    } catch (e) {
      if (e.code !== "EEXIST") throw e;
      const cur = fs.readFileSync(LOCK, "utf8").trim();
      const pidM = cur.match(/pid=(\d+)/);
      const expM = cur.match(/expires=(\S+)/);
      const pid = pidM ? Number(pidM[1]) : 0;
      const expired = expM ? Date.now() > Date.parse(expM[1]) : false;
      if (expired && !isPidAlive(pid)) {
        try { fs.unlinkSync(LOCK); } catch {}
        continue;
      }
      throw new Error("Capture lock held: " + cur);
    }
  }
  throw new Error("Could not acquire capture lock");
}
function renewLock() {
  if (!lockHeld) return;
  try {
    if (fs.existsSync(LOCK) && fs.readFileSync(LOCK, "utf8").includes("pid=" + process.pid)) {
      fs.writeFileSync(
        LOCK,
        "owner=Mcp Tester pid=" + process.pid +
          " expires=" + new Date(Date.now() + 30 * 60000).toISOString().replace(/\.\d+Z$/, "Z") + "\n"
      );
    }
  } catch {}
}
function releaseLock() {
  if (!lockHeld) return;
  try {
    if (fs.existsSync(LOCK) && fs.readFileSync(LOCK, "utf8").includes("pid=" + process.pid)) {
      fs.unlinkSync(LOCK);
    }
  } catch {}
  lockHeld = false;
}

acquireLock();
const renewTimer = setInterval(renewLock, 60000);
renewTimer.unref();

let browser = null;
async function cleanupAndExit(code) {
  clearInterval(renewTimer);
  try { if (browser) await browser.close(); } catch {}
  releaseLock();
  process.exit(code);
}
process.on("SIGINT", () => { cleanupAndExit(130); });
process.on("SIGTERM", () => { cleanupAndExit(143); });

// ── Bryce settings seed (identical to 03d0825dd1 pass) ──────────────────────
const backup = JSON.parse(fs.readFileSync(BRYCE_BACKUP, "utf8"));
const owner = bp.ownerStore({ exportJson: backup });
const seed = bp.storeEntries(owner.store);
for (const [k, v] of Object.entries(backup.sections.garage.data)) {
  seed["apex26." + k] = typeof v === "string" ? v : JSON.stringify(v);
}

const vp = (n) => ms.VIEWPORTS.find((v) => v[0] === n);
const CELLS = [
  { setup: "default", vpk: "portrait", vp: "ios-iphone-portrait" },
  { setup: "default", vpk: "landscape", vp: "ios-iphone-landscape" },
  { setup: "default", vpk: "desktop", vp: "desktop-1280x800" },
  { setup: "bryce", vpk: "portrait", vp: "ios-iphone-portrait" },
  { setup: "bryce", vpk: "landscape", vp: "ios-iphone-landscape" },
  { setup: "bryce", vpk: "desktop", vp: "desktop-1280x800" },
];

const LAYERS = [
  "overlay","select","carsetup","career","career-guide","career-history","career-offers",
  "teampicker","race-settings","duel-picker","quali","results","customize","season-setup",
  "howtoplay","advanced","pmsettings","bench","pausemenu","datahub","learn","trackdesigner",
  "track-detail","vsfriend","audioset","lighting","camtune","flyby","freecam","photo-controls",
  "photo-studio","photo-frame-editor","loading","garrival","tl-editor","hud-arrange-bar",
  "dock-edit-bar","screen-arranger","thumb-trainer","drill-brief","drill-card","bridge-link",
  "standings","spotifypanel","ceremony-cooldown","ceremony-parc","ceremony-podium",
  "rotate-device","hud","practice-brief","share-card-preview"
];

const SNAP = (LAYERS) => {
  const vis = (e) => {
    if (!e) return false;
    const cs = getComputedStyle(e);
    if (cs.display === "none" || cs.visibility === "hidden") return false;
    const r = e.getBoundingClientRect();
    return r.width > 0 && r.height > 0;
  };
  const layers = [];
  for (const id of LAYERS) {
    const e = document.getElementById(id);
    if (!e) continue;
    if (id === "rotate-device") {
      if (vis(e) && getComputedStyle(e).opacity !== "0" && document.body.classList.contains("in-race")) layers.push(id);
      continue;
    }
    if (e.tagName === "DIALOG" ? e.open : (!e.hidden && vis(e))) layers.push(id);
  }
  const dialogs = [...document.querySelectorAll("dialog[open]")].map((d) => d.id || d.className);
  const tabs = [...document.querySelectorAll('[role="tab"][aria-selected="true"]')].filter(vis).map((e) => e.id || (e.innerText || "").trim().slice(0, 20));
  const panels = [...document.querySelectorAll('[id^="pm-panel-"]')].filter((e) => !e.hidden && vis(e)).map((e) => e.id);
  const heads = [...document.querySelectorAll("h1,h2,h3,legend")].filter(vis).map((e) => (e.innerText || "").replace(/\s+/g, " ").trim().slice(0, 40)).filter(Boolean).slice(0, 5);
  return { layers, dialogs, tabs, panels, heads, url: location.pathname + location.search };
};

const LEARN_PAGES = [
  "aero","brake-blend","braking","buttons","chassis","deployment","hybrid",
  "pit-duel","racing-line","rain","stint","suspension","telemetry","tyre-heat","vsc"
];

const log = [];
const T_START = Date.now();
let detectedSha = null;
let detectedBackend = null;
let detectedBackendDetail = null;

browser = await launchChromium({
  args: ["--use-angle=swiftshader", "--hide-scrollbars", "--enable-unsafe-swiftshader"],
});
fs.writeFileSync(path.join(OUT, "logs", "pids-" + TAG + ".json"), JSON.stringify({ capturePid: process.pid }));

const slug = (s) => String(s || "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 28);

async function runCell(cell) {
  const key = cell.setup + ":" + cell.vpk;
  const entry = vp(cell.vp);
  const ctx = await browser.newContext({ ...entry[1], colorScheme: "dark", reducedMotion: "reduce" });
  await ctx.addInitScript(themeInitScript, { key: THEME_KEY, theme: "dark" });
  if (cell.setup === "bryce") await ctx.addInitScript(bp.seedStoreInPage, seed);
  const insets = entry[3] || null;
  const page = await ctx.newPage();
  page.setDefaultTimeout(12000);
  const errors = [];
  page.on("pageerror", (e) => errors.push(String(e.message).slice(0, 200)));
  let cdp = null;
  const isPortrait = cell.vpk === "portrait";

  const applyInsets = async (p, cdpSession) => {
    if (!insets) return;
    if (cdpSession) {
      await cdpSession.send("Emulation.setSafeAreaInsetsOverride", {
        insets: { top: insets.t, right: insets.r, bottom: insets.b, left: insets.l },
      }).catch(() => {});
    }
    await p.evaluate((i) => {
      const d = document.documentElement.style;
      d.setProperty("--sat", i.t + "px");
      d.setProperty("--sar", i.r + "px");
      d.setProperty("--sab", i.b + "px");
      d.setProperty("--sal", i.l + "px");
      if (window.SheetShape) SheetShape.reclassify();
    }, insets).catch(() => {});
  };

  const boot = async () => {
    await page.goto(LIVE_URL, { waitUntil: "domcontentloaded", timeout: 90000 });
    await page.waitForFunction(() => window.__apex && window.__apex.race, null, { polling: 100, timeout: 60000 });
    await page.evaluate(() => window.__apex.headless(true));
    if (insets) {
      if (!cdp) cdp = await ctx.newCDPSession(page);
      await applyInsets(page, cdp);
    }
    if (!detectedSha) {
      const info = await page.evaluate(() => {
        const metaSha = document.querySelector('meta[name="apex-sha"]')?.content || null;
        const diag = window.__apex?.diag?.() || {};
        const inf = window.__apex?.info?.() || {};
        const rawBackend = diag.backend || inf.backend || window.G?.backend || "";
        const backend = /webgpu/i.test(rawBackend) ? "three WebGPU" : "three WebGL2";
        const canvas = document.querySelector("canvas");
        let glInfo = null;
        try {
          const gl = canvas?.getContext?.("webgl2") || canvas?.getContext?.("webgl");
          if (gl) glInfo = gl.getParameter(gl.VERSION) + " / " + gl.getParameter(gl.RENDERER);
        } catch {}
        return { metaSha, backend, glInfo };
      }).catch(() => ({}));
      if (info.metaSha) detectedSha = info.metaSha;
      if (info.backend) detectedBackend = String(info.backend);
      if (info.glInfo) detectedBackendDetail = (detectedBackend || "three WebGL2") + " (" + info.glInfo + ")";
    }
    await page.waitForTimeout(300);
  };
  await boot();

  const click = async (sel) => {
    await page.evaluate((s) => {
      const e = document.querySelector(s);
      if (!e) throw new Error("missing " + s);
      e.click();
    }, sel);
  };
  const clickText = async (root, re) =>
    page.evaluate(([root, src]) => {
      const rx = new RegExp(src, "i");
      const els = [...document.querySelectorAll(root + " button, " + root + " [role=tab], " + root + " summary, " + root + " a")].filter((e) => {
        const r = e.getBoundingClientRect();
        return r.width > 0 && r.height > 0;
      });
      const e = els.find((e) => rx.test((e.innerText || e.getAttribute("aria-label") || "").replace(/\s+/g, " ").trim()));
      if (!e) throw new Error("no text " + src + " in " + root);
      e.click();
      return e.id || (e.innerText || "").slice(0, 30);
    }, [root, re]);
  const waitFor = async (sel, t = 15000) => page.waitForSelector(sel, { state: "attached", timeout: t });
  const raf2 = (p = page) => p.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r()))));
  const shown = (id, p = page) =>
    p.evaluate((id) => {
      const e = document.getElementById(id);
      if (!e) return false;
      if (e.tagName === "DIALOG") return e.open;
      const cs = getComputedStyle(e);
      return !e.hidden && cs.display !== "none" && e.getBoundingClientRect().width > 0;
    }, id);

  const reset = async () => {
    if (!page.url().startsWith(LIVE_URL.split("?")[0]) || !(await page.evaluate(() => !!window.__apex).catch(() => false))) {
      await boot();
    }
    await page.evaluate(() => {
      window.__apex?.headless?.(true);
      // Close any transient dialogs/overlays left open
      for (const id of ["bridge-link", "photo-frame-editor", "screen-arranger", "dock-edit-bar", "thumb-trainer", "drill-brief", "drill-card", "share-card-preview", "spotifypanel", "standings", "career-history", "career-offers"]) {
        const el = document.getElementById(id);
        if (!el) continue;
        if (el.tagName === "DIALOG" && el.open) try { el.close(); } catch {}
        else el.hidden = true;
      }
    }).catch(() => {});
    await resetToTitleState(page, { tag: cell.vpk, log: () => {} });
    await page.evaluate(() => window.__apex.headless(true)).catch(() => {});
    const usable = await page.evaluate(() => {
      const b = document.getElementById("mb-race");
      if (!b) return false;
      const r = b.getBoundingClientRect();
      return r.width > 0 && r.height > 0 && !document.getElementById("overlay")?.hidden;
    }).catch(() => false);
    if (!usable) await boot();
  };

  const mode = async (mb) => {
    await click("#" + mb);
    await waitFor("#select:not([hidden]), #practice-brief:not([hidden]), #select[open]");
    await raf2();
  };

  const settingsIndex = async () => {
    if (!(await shown("pmsettings"))) {
      await click("#mb-settings");
      await waitFor("#pmsettings[open], #pmsettings:not([hidden])");
    }
    // Ensure we're on the index page (not inside a sub-panel)
    const idxVisible = await page.evaluate(() => {
      const e = document.getElementById("pm-open-controls");
      return !!e && e.getBoundingClientRect().width > 0;
    });
    if (!idxVisible) {
      await page.evaluate(() => {
        const s = document.getElementById("pmsettings");
        if (!s) return;
        const c = [...s.querySelectorAll("button")].filter((e) => e.getBoundingClientRect().width > 0);
        const b = c.find((e) => /back|‹|◀|←/i.test((e.innerText || "") + " " + (e.getAttribute("aria-label") || "")) || /back/.test(e.id) || /back/.test(e.className));
        if (b) b.click();
      });
      await raf2();
    }
  };

  const settingsPanel = async (btn, panel) => {
    await settingsIndex();
    await click("#" + btn);
    if (panel) {
      await page.waitForFunction((p) => {
        const e = document.getElementById(p);
        return e && (e.tagName === "DIALOG" ? e.open : !e.hidden);
      }, panel, { timeout: 15000 });
    }
    await raf2();
  };

  const garageOpen = async () => { await ms.openGarageTab(page, "team"); };
  const garageTab = async (tab) => {
    if (!(await shown("carsetup"))) await garageOpen();
    await page.evaluate((t) => {
      const btn = document.getElementById("cs-tab-" + t);
      if (btn) { btn.click(); return; }
      const sel = document.getElementById("cs-category");
      if (sel) { sel.value = t; sel.dispatchEvent(new Event("change", { bubbles: true })); }
    }, tab);
    await page.waitForSelector("#cs-tab-" + tab + '[aria-selected="true"]', { state: "attached", timeout: 10000 }).catch(() => {});
    await page.waitForTimeout(180);
    await raf2();
  };

  const datahubOpen = async () => {
    if (!(await shown("datahub"))) {
      await click("#mb-data");
      await waitFor("#datahub[open], #datahub:not([hidden])");
      await raf2();
    }
  };

  const waitDatahubLoaded = async () => {
    await page.waitForFunction(() => {
      const dh = document.getElementById("datahub");
      if (!dh) return true;
      const txt = (dh.innerText || "").toUpperCase();
      return !/\bLOADING\b/.test(txt) && !dh.querySelector(".loading, .spinner, [aria-busy='true']");
    }, null, { timeout: 12000 }).catch(() => {});
    await page.waitForTimeout(350);
  };

  const portraitRaceOn = async () => {
    if (isPortrait && (await shown("rotate-device"))) {
      await click("#rotate-race");
      await page.waitForTimeout(500);
    }
  };

  const race = async ({ portrait = false } = {}) => {
    await page.evaluate(async () => {
      await window.__apex.race("monza", null, null, { grid: window.__mmGrid || "tier" });
    });
    await page.waitForFunction(() => window.__apex.info().track === "monza", null, { timeout: 45000 });
    await page.evaluate(() => {
      window.__apex.go();
      window.__apex.jump(0.2, 40);
    });
    await page.waitForTimeout(700);
    if (portrait) await portraitRaceOn();
  };

  const pauseMenu = async () => {
    if (!(await shown("pausemenu"))) {
      await page.evaluate(() => {
        const pm = document.getElementById("pausemenu");
        if (pm) {
          if (pm.tagName === "DIALOG" && !pm.open) try { pm.showModal(); } catch { pm.hidden = false; }
          else pm.hidden = false;
        }
      });
      await page.waitForTimeout(250);
    }
    for (let i = 0; i < 3; i++) {
      const sub = await page.evaluate(() =>
        ["pmsettings", "howtoplay", "photo-studio", "lighting", "camtune", "flyby", "freecam", "standings"].some((id) => {
          const e = document.getElementById(id);
          return e && (e.tagName === "DIALOG" ? e.open : !e.hidden) && e.getBoundingClientRect().width > 0;
        })
      );
      if (!sub) break;
      await page.keyboard.press("Escape");
      await page.waitForTimeout(250);
    }
    if (!(await shown("pausemenu"))) {
      await page.evaluate(() => {
        const pm = document.getElementById("pausemenu");
        if (pm) pm.hidden = false;
      });
      await page.waitForTimeout(250);
    }
  };

  const openTuner = async (id) => {
    await pauseMenu();
    await click("#pm-settings");
    await page.waitForTimeout(300);
    await click("#pm-open-visual");
    await page.waitForTimeout(300);
    await page.evaluate(() => {
      if (!document.getElementById("pm-visual-tuners")?.open) {
        document.querySelector("#pm-visual-tuners > summary")?.click();
      }
    });
    await page.waitForTimeout(200);
    await click("#" + id);
    await page.waitForTimeout(350);
  };

  const canvasStats = async (buf) => {
    const { data, info } = await sharp(buf).resize(160, null, { fit: "inside" }).removeAlpha().raw().toBuffer({ resolveWithObject: true });
    let dark = 0, sum = 0, sum2 = 0;
    const n = info.width * info.height;
    for (let i = 0; i < n; i++) {
      const r = data[i * 3], g = data[i * 3 + 1], b = data[i * 3 + 2];
      const l = 0.2126 * r + 0.7152 * g + 0.0722 * b;
      sum += l; sum2 += l * l;
      if (r < 8 && g < 8 && b < 8) dark++;
    }
    const mean = sum / n, sd = Math.sqrt(Math.max(0, sum2 / n - mean * mean));
    return { darkFrac: +(dark / n).toFixed(3), mean: +mean.toFixed(1), sd: +sd.toFixed(1) };
  };

  const dir = (s) => {
    const d = path.join(OUT, "images", s, cell.vpk);
    fs.mkdirSync(d, { recursive: true });
    return d;
  };

  const shotRaw = async (p, id, spec, rec) => {
    await applyInsets(p, p === page ? cdp : null);
    await raf2(p);
    let buf, stats, tries = 0;
    if (spec.d3 && p === page) {
      for (tries = 0; tries < 2; tries++) {
        await p.evaluate(() => window.__apex?.headless?.(false));
        await p.waitForTimeout(tries === 0 ? 280 : 500);
        await raf2(p);
        buf = await p.screenshot({ type: "png", animations: "disabled", timeout: 90000 });
        stats = await canvasStats(buf);
        await p.evaluate(() => window.__apex?.headless?.(true));
        if (stats.darkFrac < 0.85 && stats.sd > 6) break;
      }
      rec.d3tries = tries + 1;
    } else {
      buf = await p.screenshot({ type: "png", animations: "disabled", timeout: 90000 });
      stats = await canvasStats(buf);
    }
    const hash = crypto.createHash("sha1").update(buf).digest("hex").slice(0, 12);
    rec.stats = stats;
    rec.hash = hash;
    const meta = await sharp(buf).metadata();
    rec.w = meta.width;
    rec.h = meta.height;
    const f = path.join(dir(cell.setup), id + ".webp");
    await sharp(buf).webp({ quality: 84 }).toFile(f);
    rec.file = path.relative(OUT, f);
    return hash;
  };

  // Find primary scrollable container in the active UI
  const findScrollable = async (p, rootSel) =>
    p.evaluate((sel) => {
      const vis = (e) => {
        if (!e) return false;
        const cs = getComputedStyle(e);
        if (cs.display === "none" || cs.visibility === "hidden") return false;
        const r = e.getBoundingClientRect();
        return r.width > 100 && r.height > 100;
      };
      const roots = sel
        ? [...document.querySelectorAll(sel)].filter(vis)
        : [
            ...[...document.querySelectorAll("dialog[open]")].filter(vis),
            ...[...document.querySelectorAll("#pmsettings, #carsetup, #career, #select, #race-settings, #season-setup, #track-detail, #datahub, #learn, #howtoplay, #trackdesigner, #audioset, #lighting, #camtune, #photo-studio, #results, #quali, #customize, #advanced, #bench, #garrival, #flyby, #pausemenu, #overlay")].filter(vis),
          ];
      const candidates = [];
      const check = (el) => {
        if (!el || !vis(el)) return;
        const cs = getComputedStyle(el);
        const oy = cs.overflowY;
        if ((oy === "auto" || oy === "scroll" || oy === "overlay" || el === document.scrollingElement) && el.scrollHeight > el.clientHeight + 120) {
          candidates.push({ el, excess: el.scrollHeight - el.clientHeight, h: el.clientHeight, sh: el.scrollHeight });
        }
      };
      for (const r of roots) {
        check(r);
        for (const c of r.querySelectorAll(".pane, .panel-scroll, .scroll-y, .dh-content, .sheet, .body, .content, main, section, [role='tabpanel'], ul, ol, div")) {
          check(c);
        }
      }
      if (!candidates.length && document.scrollingElement && document.scrollingElement.scrollHeight > document.scrollingElement.clientHeight + 120) {
        const se = document.scrollingElement;
        candidates.push({ el: se, excess: se.scrollHeight - se.clientHeight, h: se.clientHeight, sh: se.scrollHeight });
      }
      if (!candidates.length) return null;
      candidates.sort((a, b) => b.excess - a.excess);
      const best = candidates[0];
      // Tag element so we can address it reliably
      best.el.setAttribute("data-cap-scroll", "1");
      return { sh: best.sh, h: best.h, excess: best.excess };
    }, rootSel || null);

  const captureScrollFrames = async (p, baseId, spec, baseHash) => {
    const info = await findScrollable(p, spec.scrollSel);
    if (!info) return;
    let lastHash = baseHash;
    let lastTop = 0;
    const maxTop = Math.max(0, info.sh - info.h);
    const stops = [];
    if (info.sh > info.h * 1.85) stops.push(["mid", Math.round(maxTop * 0.5)]);
    stops.push(["bottom", maxTop]);

    for (const [suffix, target] of stops) {
      const moved = await p.evaluate((t) => {
        const el = document.querySelector('[data-cap-scroll="1"]');
        if (!el) return -1;
        el.scrollTop = t;
        return el.scrollTop;
      }, target);
      if (moved < 0 || Math.abs(moved - lastTop) < 60) continue;
      lastTop = moved;
      const subId = baseId + "--" + suffix;
      const subRec = { key, setup: cell.setup, vpk: cell.vpk, screen: subId, parent: baseId, kind: "scroll", scrollTop: moved, d3: !!spec.d3, at: new Date().toISOString() };
      const h = await shotRaw(p, subId, spec, subRec);
      if (h === lastHash) {
        // Identical frame — remove file & skip
        try { fs.unlinkSync(path.join(OUT, subRec.file)); } catch {}
        continue;
      }
      lastHash = h;
      log.push(subRec);
    }
    await p.evaluate(() => {
      const el = document.querySelector('[data-cap-scroll="1"]');
      if (el) { el.scrollTop = 0; el.removeAttribute("data-cap-scroll"); }
    }).catch(() => {});
  };

  const expandAndCapture = async (p, baseId, spec, baseHash) => {
    const opened = await p.evaluate((sel) => {
      const vis = (e) => {
        if (!e) return false;
        const cs = getComputedStyle(e);
        if (cs.display === "none" || cs.visibility === "hidden") return false;
        const r = e.getBoundingClientRect();
        return r.width > 0 && r.height > 0;
      };
      const root = sel ? document.querySelector(sel) : (
        [...document.querySelectorAll("dialog[open]")].filter(vis).pop() ||
        [...document.querySelectorAll("#pmsettings, #carsetup, #career, #race-settings, #howtoplay, #audioset, #customize, #results, #datahub, #photo-studio, #pausemenu")].filter(vis).pop() ||
        document.body
      );
      if (!root) return 0;
      let count = 0;
      for (const d of root.querySelectorAll("details:not([open])")) {
        if (!vis(d)) continue;
        d.open = true;
        count++;
        if (count >= 12) break;
      }
      for (const btn of root.querySelectorAll('button[aria-expanded="false"]')) {
        if (!vis(btn)) continue;
        if (/close|cancel|quit|delete|reset/i.test((btn.innerText || "") + " " + (btn.id || ""))) continue;
        try { btn.click(); count++; } catch {}
        if (count >= 14) break;
      }
      return count;
    }, spec.expandSel || null);

    if (opened > 0) {
      await p.waitForTimeout(200);
      const expId = baseId + "--expanded";
      const expRec = { key, setup: cell.setup, vpk: cell.vpk, screen: expId, parent: baseId, kind: "expanded", openedCount: opened, d3: !!spec.d3, at: new Date().toISOString() };
      const h = await shotRaw(p, expId, spec, expRec);
      if (h !== baseHash) {
        log.push(expRec);
        if (spec.scrollExpanded) {
          await captureScrollFrames(p, expId, spec, h);
        }
      } else {
        try { fs.unlinkSync(path.join(OUT, expRec.file)); } catch {}
      }
    }
  };

  // Capture dynamic sub-tabs inside a container
  const captureTabs = async (basePrefix, containerSel, { skipFirst = true, maxTabs = 20, d3 = false, scroll = false } = {}) => {
    const tabs = await page.evaluate((sel) => {
      const root = document.querySelector(sel);
      if (!root) return [];
      const vis = (e) => {
        const cs = getComputedStyle(e);
        if (cs.display === "none" || cs.visibility === "hidden") return false;
        const r = e.getBoundingClientRect();
        return r.width > 0 && r.height > 0;
      };
      return [...root.querySelectorAll('[role="tab"]')].filter(vis).map((e, i) => ({
        idx: i,
        id: e.id || "",
        text: (e.innerText || e.getAttribute("aria-label") || "").replace(/\s+/g, " ").trim(),
        selected: e.getAttribute("aria-selected") === "true",
      }));
    }, containerSel);

    const start = skipFirst ? 1 : 0;
    let count = 0;
    for (let i = start; i < tabs.length && count < maxTabs; i++) {
      const t = tabs[i];
      const name = basePrefix + "-" + (slug(t.text) || slug(t.id) || ("tab" + i));
      try {
        await page.evaluate(([sel, idx]) => {
          const root = document.querySelector(sel);
          const vis = (e) => {
            const cs = getComputedStyle(e);
            if (cs.display === "none" || cs.visibility === "hidden") return false;
            const r = e.getBoundingClientRect();
            return r.width > 0 && r.height > 0;
          };
          const el = [...root.querySelectorAll('[role="tab"]')].filter(vis)[idx];
          if (el) el.click();
        }, [containerSel, t.idx]);
        await page.waitForTimeout(180);
        const rec = { key, setup: cell.setup, vpk: cell.vpk, screen: name, kind: "tab", tabLabel: t.text, d3, at: new Date().toISOString() };
        const h = await shotRaw(page, name, { d3 }, rec);
        log.push(rec);
        if (scroll) await captureScrollFrames(page, name, { d3, scrollSel: containerSel }, h);
        count++;
      } catch (e) {
        log.push({ key, setup: cell.setup, vpk: cell.vpk, screen: name, kind: "tab", error: e.message.slice(0, 160) });
      }
    }
  };


  const captureNamedButtons = async (basePrefix, containerSel, items, { d3 = false, scroll = false } = {}) => {
    for (const [suf, rx] of items) {
      const name = basePrefix + "-" + suf;
      try {
        await clickText(containerSel, rx);
        await page.waitForTimeout(220);
        const rec = { key, setup: cell.setup, vpk: cell.vpk, screen: name, kind: "subtab", d3, at: new Date().toISOString() };
        const h = await shotRaw(page, name, { d3 }, rec);
        log.push(rec);
        if (scroll) await captureScrollFrames(page, name, { d3, scrollSel: containerSel }, h);
      } catch (e) {
        log.push({ key, setup: cell.setup, vpk: cell.vpk, screen: name, kind: "subtab", error: e.message.slice(0, 160) });
      }
    }
  };

  // ── Screen registry ───────────────────────────────────────────────────────
  const S = [];
  const add = (id, shell, fn, o = {}) => S.push({ id, shell, fn, ...o });

  // 1. Main Menu / Title
  add("title", "title", async () => {}, { d3: true, scroll: true });

  // 2. Career (modes, new, my-team, guides, hub + 5 sections, history, offers)
  add("career-modes", "career", async () => {
    await click("#mb-career");
    await waitFor("#career:not([hidden])");
    await raf2();
  }, { scroll: true });

  add("career-new", "career", async () => {
    await clickText("#career", "^SLOT 1|NEW CAREER|START");
    await raf2();
  }, { keep: true, scroll: true });

  add("career-my-team", "career", async () => {
    await reset();
    await click("#mb-career");
    await waitFor("#career:not([hidden])");
    await raf2();
    // Click MY TEAM mode card/button (works across portrait/landscape/desktop)
    await page.evaluate(() => {
      const root = document.getElementById("career");
      const btns = [...root.querySelectorAll("button, [role=tab]")].filter((e) => e.getBoundingClientRect().width > 0);
      const b = btns.find((e) => /\bMY\s*TEAM\b/i.test(e.innerText || "")) || document.getElementById("cr-guide-myteam");
      if (!b) throw new Error("no MY TEAM button in #career");
      b.click();
    });
    await raf2();
  }, { scroll: true });

  add("career-guide", "career", async () => {
    await reset();
    await click("#mb-career");
    await waitFor("#career:not([hidden])");
    await click("#cr-guide-driver");
    await waitFor("#career-guide[open], #career-guide:not([hidden])");
  }, { expand: true, scroll: true });

  add("career-guide-myteam", "career", async () => {
    await reset();
    await click("#mb-career");
    await waitFor("#career:not([hidden])");
    await page.evaluate(() => {
      const b = document.getElementById("cr-guide-myteam");
      if (b) { b.click(); return; }
      const btns = [...document.querySelectorAll("#career button")].filter((e) => /\bMY\s*TEAM\b/i.test(e.innerText || ""));
      if (btns[0]) btns[0].click();
    });
    await page.waitForTimeout(200);
    await page.evaluate(() => document.getElementById("cr-guide-myteam")?.click());
    await waitFor("#career-guide[open], #career-guide:not([hidden])");
  }, { optional: true, scroll: true });

  add("career-hub", "career-hub", async () => {
    await reset();
    await page.evaluate(() => window.__apex.career({ teamId: "haas", seat: 1, seed: 42 }));
    await waitFor("#career:not([hidden])");
    await page.waitForTimeout(300);
  }, { expand: true, scroll: true, post: async () => {
    // Capture remaining Career hub nav sections (Calendar, Development, Team & contract, Career record)
    await captureNamedButtons("career-hub", "#career", [
      ["calendar", "^Calendar$"],
      ["development", "^Development$"],
      ["team-contract", "^Team & contract$"],
      ["record", "^Career record$"],
    ], { scroll: true });
  }});

  add("career-history", "career-hub", async () => {
    await page.evaluate(async () => {
      if (window.CareerUI?.openHistory) { await window.CareerUI.openHistory(); return; }
      if (window.Screens?.go) { window.Screens.go("career-history"); return; }
      throw new Error("CareerUI.openHistory unavailable");
    });
    await waitFor("#career-history[open], #career-history:not([hidden])", 8000);
    await raf2();
  }, { keep: true, optional: true, scroll: true });

  add("career-offers", "career-hub", async () => {
    await page.evaluate(async () => {
      if (window.CareerUI?.openOffers) { await window.CareerUI.openOffers(); return; }
      if (window.Screens?.go) { window.Screens.go("career-offers"); return; }
      throw new Error("CareerUI.openOffers unavailable");
    });
    await waitFor("#career-offers[open], #career-offers:not([hidden])", 8000);
    await raf2();
  }, { keep: true, optional: true, scroll: true });

  // 3. Mode Flows
  for (const [n, b] of [
    ["select-gp", "mb-race"],
    ["select-tt", "mb-tt"],
    ["select-daily", "mb-daily"],
    ["select-weekly", "mb-weekly"],
    ["select-evening", "mb-evening"],
    ["select-season", "mb-season"],
  ]) {
    add(n, "modes", async () => { await reset(); await mode(b); }, { scroll: n === "select-gp" || n === "select-season" });
  }

  add("select-filters", "modes", async () => {
    await reset();
    await mode("mb-race");
    await clickText("#select", "CLASSICS|FAVOURITES");
    await raf2();
  }, { optional: true });

  add("season-setup", "season-setup", async () => {
    await reset();
    await mode("mb-season");
    await click("#sel-customise");
    await waitFor("#season-setup:not([hidden]), #season-setup[open]");
  }, { scroll: true, post: async () => {
    await captureNamedButtons("season-setup", "#season-setup", [["rules", "WEEKEND RULES"]], { scroll: true });
  }});

  add("practice-brief", "modes", async () => { await reset(); await mode("mb-practice"); }, { scroll: true });

  add("track-detail", "modes", async () => {
    await reset();
    await mode("mb-race");
    await click("#sel-preview-map");
    await waitFor("#track-detail[open], #track-detail:not([hidden])");
  }, { scroll: true });

  add("race-settings-gp", "rs-gp", async () => {
    await reset();
    await mode("mb-race");
    await click("#sel-go");
    await waitFor("#race-settings:not([hidden]), #race-settings[open]");
  }, { expand: true, scroll: true, scrollExpanded: true });

  add("duel-picker", "rs-gp", async () => {
    await click("#rs-duel-open");
    await waitFor("#duel-picker[open]");
  }, { keep: true, scroll: true });

  add("race-settings-season", "modes", async () => {
    await reset();
    await mode("mb-season");
    await click("#sel-go");
    await waitFor("#race-settings:not([hidden]), #race-settings[open]");
  }, { scroll: true });

  add("quali", "modes", async () => {
    if (cell.setup === "bryce") {
      await reset();
      await mode("mb-season");
      await click("#sel-go");
      await waitFor("#race-settings:not([hidden]), #race-settings[open]");
      await click("#rs-go");
    } else {
      await reset();
      await ms.getScreen("quali").open(page);
    }
    await waitFor("#quali:not([hidden]), #quali[open]", 60000);
  }, { scroll: true });

  // Fixed vs-host (same shell "vs" + explicit verification that #vsfriend stays open!)
  add("vs-friend", "vs", async () => {
    await reset();
    await click("#mb-vs");
    await waitFor("#vsfriend[open], #vsfriend:not([hidden])");
    await raf2();
  });
  add("vs-host", "vs", async () => {
    if (!(await shown("vsfriend"))) {
      await click("#mb-vs");
      await waitFor("#vsfriend[open], #vsfriend:not([hidden])");
    }
    await click("#vs-host");
    await page.waitForTimeout(500);
    if (!(await shown("vsfriend"))) throw new Error("vsfriend closed after clicking #vs-host");
  }, { keep: true, expand: true });
  add("vs-join", "vs", async () => {
    await reset();
    await click("#mb-vs");
    await waitFor("#vsfriend[open], #vsfriend:not([hidden])");
    await click("#vs-join");
    await page.waitForTimeout(400);
  }, { expand: true });

  // 4. Settings (index + search + all panels + sub-tabs + Claude Link + Screen Arranger + Dock Edit Bar + Spotify)
  add("settings", "settings", async () => { await settingsIndex(); }, { scroll: true });

  add("settings-search", "settings", async () => {
    await settingsIndex();
    await page.evaluate(() => {
      const inp = document.querySelector('#pmsettings input[type="search"], #pmsettings input[placeholder*="Find" i], #pmsettings input[placeholder*="Search" i]');
      if (!inp) throw new Error("no settings search input");
      inp.focus();
      inp.value = "shift";
      inp.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await page.waitForTimeout(300);
  }, { keep: true, optional: true });

  // Clear search before panels
  const clearSearch = async () => {
    await page.evaluate(() => {
      const inp = document.querySelector('#pmsettings input[type="search"], #pmsettings input[placeholder*="Find" i], #pmsettings input[placeholder*="Search" i]');
      if (inp && inp.value) { inp.value = ""; inp.dispatchEvent(new Event("input", { bubbles: true })); }
    }).catch(() => {});
  };

  for (const [n, b, p, opts] of [
    ["controls", "pm-open-controls", "pm-panel-controls", { expand: true, scroll: true }],
    ["driving", "pm-open-driving", "pm-panel-driving", { expand: true, scroll: true }],
    ["display", "pm-open-display", "pm-panel-display", { expand: true, scroll: true }],
    ["appearance", "pm-open-appearance", "pm-panel-appearance", { expand: true, scroll: true, post: async () => {
      await captureNamedButtons("settings-appearance", "#pm-panel-appearance", [
      ["layouts", "^Screen layouts$"],
      ["profiles", "^Profiles$"],
    ], { scroll: true });
    }}],
    ["a11y", "pm-open-a11y", "pm-panel-a11y", { scroll: true }],
    ["graphics", "pm-open-graphics", "pm-panel-graphics", { expand: true, scroll: true }],
    ["visual", "pm-open-visual", "pm-panel-visual", { scroll: true }],
    ["progress", "pm-open-progress", "pm-panel-progress", { scroll: true }],
    ["files", "pm-open-files", "pm-panel-files", { expand: true, scroll: true, post: async () => {
      await captureNamedButtons("settings-files", "#pm-panel-files", [
      ["restore", "^Restore$"],
      ["import", "^Import share code$"],
    ], { scroll: true });
    }}],
    ["credits", "pm-open-credits", "pm-panel-credits", { expand: true, scroll: true }],
    ["audio", "pm-audio", "audioset", { expand: true, scroll: true, scrollExpanded: true }],
  ]) {
    add("settings-" + n, "settings", async () => {
      await clearSearch();
      await settingsPanel(b, p);
    }, { keep: true, ...opts });
  }

  add("settings-advanced", "settings", async () => {
    await settingsPanel("pm-open-controls", "pm-panel-controls");
    await click("#pm-advanced");
    await waitFor("#advanced:not([hidden]), #advanced[open]");
  }, { keep: true, expand: true, scroll: true });

  add("claude-link", "settings", async () => {
    await reset();
    await settingsIndex();
    await page.evaluate(() => {
      const b = document.getElementById("pm-claude-link");
      if (!b) throw new Error("missing #pm-claude-link");
      b.click();
    });
    await waitFor("#bridge-link[open], #bridge-link:not([hidden])", 8000);
  }, { optional: true });

  add("spotify", "settings", async () => {
    await reset();
    await page.evaluate(async () => {
      if (window.SpotifyMusic?.openPanel) { await window.SpotifyMusic.openPanel(); return; }
      if (window.Screens?.go) { window.Screens.go("spotifypanel"); return; }
      throw new Error("Spotify panel unavailable");
    });
    await waitFor("#spotifypanel[open], #spotifypanel:not([hidden])", 8000);
    await raf2();
  }, { optional: true });

  add("bench", "settings", async () => {
    await reset();
    await settingsPanel("pm-open-graphics", "pm-panel-graphics");
    await click("#pm-bench-open");
    await waitFor("#bench:not([hidden]), #bench[open]");
  }, { scroll: true });

  add("hud-arrange", "settings", async () => {
    await reset();
    await settingsIndex();
    await click("#pm-arrange-layout");
    await page.waitForTimeout(350);
  }, { optional: true });

  add("screen-arranger", "settings", async () => {
    await reset();
    await settingsPanel("pm-open-appearance", "pm-panel-appearance");
    await page.evaluate(async () => {
      // Switch to Screen layouts tab if present
      const tabs = [...document.querySelectorAll('#pm-panel-appearance [role="tab"]')];
      const layoutTab = tabs.find((t) => /layout/i.test(t.innerText || ""));
      if (layoutTab) layoutTab.click();
    });
    await page.waitForTimeout(300);
    await page.evaluate(() => {
      if (window.ScreenArranger?.open) {
        window.ScreenArranger.open("overlay");
        return;
      }
      const btn = [...document.querySelectorAll("#pm-panel-appearance button")].find((b) => /arrange|edit layout/i.test(b.innerText || ""));
      if (!btn) throw new Error("no ScreenArranger trigger");
      btn.click();
    });
    await waitFor("#screen-arranger[open], #screen-arranger:not([hidden])", 8000);
  }, { optional: true });

  add("title-layout-editor", "settings", async () => {
    await reset();
    await settingsPanel("pm-open-appearance", "pm-panel-appearance");
    await click("#pm-tl-edit");
    await page.waitForTimeout(300);
  }, { optional: true });

  // 5. Garage & Studio (+ Livery Design Editor 10 tabs, Garage cam/factory finishes, Garage arrival moments, Photo Studio album & frame editor)
  const GARAGE_TABS = ["team","setup","tyres","livery","helmet","aero","chassis","wheels","halo","nose","exhaust","wing","mirrors","steering","detail"];
  for (const t of GARAGE_TABS) {
    add("garage-" + t, "garage", async () => { await garageTab(t); }, {
      d3: ["team", "livery", "helmet", "aero", "wheels"].includes(t),
      keep: t !== "team",
      scroll: t === "team" || t === "setup" || t === "livery" || t === "aero",
      expand: t === "livery",
    });
  }

  add("garage-cam-panel", "garage", async () => {
    await garageTab("team");
    await click("#cs-cam");
    await page.waitForTimeout(300);
  }, { d3: true, keep: true, optional: true });

  // Real Livery Design Editor (distinct from MY TEAM #customize!)
  add("livery-design-editor", "lde", async () => {
    await reset();
    await garageTab("livery");
    await page.evaluate(() => {
      const btn = document.querySelector(".cs-liv-create");
      if (!btn) throw new Error("missing .cs-liv-create");
      btn.click();
    });
    await page.waitForTimeout(450);
  }, { d3: true, optional: true, post: async () => {
    await captureTabs("livery-design", "#carsetup", { skipFirst: true, maxTabs: 10, d3: false });
  }});

  add("team-picker", "garage-sub", async () => {
    await reset();
    await garageTab("team");
    await click("#cs-team-card");
    await page.waitForTimeout(400);
  }, { d3: true, scroll: true });

  add("my-team-customize", "garage-sub", async () => {
    await reset();
    await garageTab("team");
    await click("#cs-customize");
    await waitFor("#customize:not([hidden]), #customize[open]");
  }, { d3: true, expand: true, scroll: true });

  add("garage-arrival", "garrival", async () => {
    await reset();
    await settingsPanel("pm-open-visual", "pm-panel-visual");
    await page.evaluate(() => {
      if (!document.getElementById("pm-visual-tuners")?.open) document.querySelector("#pm-visual-tuners > summary")?.click();
    });
    await page.waitForTimeout(200);
    await click("#pm-garrival");
    await waitFor("#garrival:not([hidden])", 15000);
    await page.waitForTimeout(400);
  }, { d3: true, optional: true, post: async () => {
    for (const [val, suf] of [["pitIn", "pit-entry"], ["pitOut", "pit-exit"], ["afterRace", "race-end"]]) {
      try {
        await page.locator("#ga-edit-moment").selectOption(val);
        await page.waitForTimeout(300);
        const id = "garage-arrival-" + suf;
        const rec = { key, setup: cell.setup, vpk: cell.vpk, screen: id, kind: "moment", d3: true, at: new Date().toISOString() };
        await shotRaw(page, id, { d3: true }, rec);
        log.push(rec);
      } catch {}
    }
  }});

  add("photo-studio-garage", "studio", async () => {
    await reset();
    await garageTab("team");
    await click("#cs-photo");
    await waitFor("#photo-studio:not([hidden]), #photo-studio[open]");
  }, { d3: true, scroll: true, expand: true });

  add("photo-studio", "studio", async () => {
    await reset();
    await ms.getScreen("photostudio").open(page);
    await page.waitForTimeout(350);
  }, { d3: true, scroll: true });

  add("photo-frame-editor", "studio", async () => {
    await page.evaluate(async () => {
      if (window.PhotoFrameEditor?.open) { window.PhotoFrameEditor.open(); return; }
      const btn = [...document.querySelectorAll("#photo-studio button")].find((b) => /frame|border|stamp/i.test(b.innerText || b.id || ""));
      if (!btn) throw new Error("no photo frame editor trigger");
      btn.click();
    });
    await waitFor("#photo-frame-editor[open], #photo-frame-editor:not([hidden])", 6000);
  }, { d3: true, keep: true, optional: true });

  add("photo-studio-circuit", "studio", async () => {
    await reset();
    await ms.getScreen("photostudiocircuit").open(page);
    await page.waitForTimeout(350);
  }, { d3: true });

  // 6. Data Hub, Learn, How to Play, Track Designer
  add("datahub", "data", async () => { await datahubOpen(); await waitDatahubLoaded(); }, { scroll: true });
  for (const t of ["schedule","standings","results","live","telemetry","race"]) {
    add("datahub-" + t, "data", async () => {
      await datahubOpen();
      await click("#dh-tab-" + t);
      await waitDatahubLoaded();
    }, { keep: true, scroll: t === "schedule" || t === "results" || t === "telemetry", expand: t === "results" });
  }

  add("datahub-dev-menu", "data", async () => {
    await datahubOpen();
    await page.evaluate(() => {
      const btn = [...document.querySelectorAll("#datahub button")].find((b) => /[⋯…]|more|menu/i.test((b.innerText || "") + " " + (b.getAttribute("aria-label") || "")));
      if (!btn) throw new Error("no datahub ⋯ button");
      btn.click();
    });
    await page.waitForTimeout(250);
  }, { keep: true, optional: true });

  add("learn", "learn", async () => {
    await reset();
    await click("#mb-learn");
    await waitFor("#learn[open], #learn:not([hidden])");
    await raf2();
  }, { scroll: true });

  add("learn-lab", "learn", async () => {
    await click("#learn-open-aero");
    await page.waitForTimeout(600);
  }, { keep: true, optional: true });

  add("thumb-trainer", "learn-extra", async () => {
    await reset();
    await click("#mb-learn");
    await waitFor("#learn[open], #learn:not([hidden])");
    await page.evaluate(() => {
      const btn = document.getElementById("learn-open-thumbs") ||
        [...document.querySelectorAll("#learn button")].find((b) => /thumb trainer/i.test(b.innerText || ""));
      if (!btn) throw new Error("no thumb trainer button");
      btn.click();
    });
    await waitFor("#thumb-trainer:not([hidden])", 8000);
    await page.waitForTimeout(350);
  }, { optional: true });

  add("drill-brief", "learn-extra", async () => {
    await reset();
    await click("#mb-learn");
    await waitFor("#learn[open], #learn:not([hidden])");
    await page.evaluate(() => {
      const btn = document.getElementById("learn-open-thumbs-drive") ||
        [...document.querySelectorAll("#learn button")].find((b) => /thumb drill|drive drill|in-car drill/i.test(b.innerText || ""));
      if (!btn) throw new Error("no drill brief trigger");
      btn.click();
    });
    await waitFor("#drill-brief:not([hidden]), #drill-card:not([hidden])", 10000);
    await page.waitForTimeout(350);
  }, { d3: true, optional: true });

  add("how-to-play", "extras", async () => {
    await reset();
    await click("#mb-help");
    await waitFor("#howtoplay:not([hidden]), #howtoplay[open]");
  }, { expand: true, scroll: true, scrollExpanded: true });

  add("track-designer", "td", async () => {
    await reset();
    await click("#mb-designer");
    await waitFor("#trackdesigner[open], #trackdesigner:not([hidden])");
    await page.waitForTimeout(350);
  }, { scroll: true, post: async () => {
    // Capture Track Designer mode buttons (EDIT, ELEVATION, SCENERY, TEST) and workspace tabs (MY CIRCUITS, HOW TO)
    const actions = [
      ["track-designer-edit", "2\\s*EDIT|^EDIT$"],
      ["track-designer-elevation", "ELEVATION"],
      ["track-designer-scenery", "SCENERY"],
      ["track-designer-test", "5\\s*TEST|^TEST$"],
    ];
    for (const [id, rx] of actions) {
      try {
        await clickText("#trackdesigner", rx);
        await page.waitForTimeout(250);
        const rec = { key, setup: cell.setup, vpk: cell.vpk, screen: id, kind: "td-mode", at: new Date().toISOString() };
        await shotRaw(page, id, {}, rec);
        log.push(rec);
      } catch {}
    }
    // Workspace select: MY CIRCUITS, HOW TO
    for (const [val, suf] of [["circuits", "my-circuits"], ["howto", "how-to"], ["saved", "my-circuits"], ["help", "how-to"]]) {
      try {
        const changed = await page.evaluate((v) => {
          const sel = [...document.querySelectorAll("#trackdesigner select")].find((s) =>
            [...s.options].some((o) => o.value === v || new RegExp(v, "i").test(o.text))
          );
          if (!sel) return false;
          const opt = [...sel.options].find((o) => o.value === v || new RegExp(v, "i").test(o.text));
          sel.value = opt.value;
          sel.dispatchEvent(new Event("change", { bubbles: true }));
          return true;
        }, val);
        if (changed) {
          await page.waitForTimeout(250);
          const id = "track-designer-" + suf;
          if (!log.some((l) => l.key === key && l.screen === id)) {
            const rec = { key, setup: cell.setup, vpk: cell.vpk, screen: id, kind: "td-ws", at: new Date().toISOString() };
            await shotRaw(page, id, {}, rec);
            log.push(rec);
          }
        }
      } catch {}
    }
  }});

  // 7. In-Race / Post-Race (fixed loading, rotate-gate, rotate-controls, race-hud, portrait-race, pause + subpanels + standings + tuners + freecam + results + share-card)
  add("loading", "race-load", async () => {
    await reset();
    // Show the real #loading pre-race card cleanly
    await page.evaluate(() => {
      const ld = document.getElementById("loading");
      if (!ld) throw new Error("missing #loading");
      if (window.Screens?.go) { try { window.Screens.go("loading"); } catch {} }
      ld.hidden = false;
      ld.style.display = "";
      ld.style.opacity = "1";
    });
    await page.waitForTimeout(250);
    if (!(await shown("loading"))) throw new Error("#loading not visible");
  }, { d3: true });

  add("rotate-gate", "race", async () => {
    await reset();
    await page.evaluate(async () => {
      await window.__apex.race("monza", null, null, { grid: window.__mmGrid || "tier" });
    });
    await page.waitForFunction(() => window.__apex.info().track === "monza", null, { timeout: 45000 });
    await page.evaluate(() => { window.__apex.go(); });
    await page.waitForTimeout(800);
    if (!(await shown("rotate-device"))) throw new Error("rotate gate not shown");
  }, { d3: true, optional: true, only: "portrait" });

  add("rotate-controls", "race", async () => {
    if (!(await shown("rotate-device"))) throw new Error("rotate gate not open");
    await click("#rotate-controls");
    await page.waitForTimeout(350);
  }, { keep: true, optional: true, only: "portrait" });

  add("race-hud", "race-live", async () => {
    await reset();
    await race({ portrait: false });
  }, { d3: true });

  add("portrait-race", "race-live", async () => {
    await reset();
    await race({ portrait: true });
  }, { d3: true, only: "portrait" });

  add("pause", "pause", async () => {
    await reset();
    await race({ portrait: true });
    await pauseMenu();
  }, { d3: true, expand: true, scroll: true });

  for (const [n, b, opts] of [
    ["pause-settings", "pm-settings", {}],
    ["pause-strategy", "pm-strategy", { expand: true }],
    ["pause-review", "pm-review", { expand: true }],
    ["pause-practice", "pm-practice", { expand: true }],
    ["pause-howto", "pm-howto", {}],
  ]) {
    add(n, "pause", async () => {
      await pauseMenu();
      await click("#" + b);
      await page.waitForTimeout(300);
    }, { d3: false, keep: true, ...opts });
  }

  add("standings", "pause", async () => {
    await pauseMenu();
    await page.evaluate(() => {
      if (window.Screens?.go) { window.Screens.go("standings"); return; }
      const b = document.getElementById("pm-standings");
      if (b) { b.hidden = false; b.click(); return; }
      throw new Error("standings unavailable");
    });
    await waitFor("#standings[open], #standings:not([hidden])", 6000);
    await raf2();
  }, { d3: false, keep: true, optional: true, scroll: true });

  add("pause-visual", "pause", async () => {
    await pauseMenu();
    await click("#pm-settings");
    await page.waitForTimeout(300);
    await click("#pm-open-visual");
    await page.waitForTimeout(250);
  }, { d3: false, keep: true });

  add("photo-studio-race", "pause", async () => {
    await pauseMenu();
    await click("#pm-photo");
    await page.waitForTimeout(500);
  }, { d3: true, keep: true });

  add("flyby-editor", "pause", async () => {
    await openTuner("pm-flyby");
  }, { d3: true, keep: true, optional: true });

  add("freecam", "pause", async () => {
    await page.evaluate(() => {
      const b = document.getElementById("fb-freecam");
      if (!b) throw new Error("missing #fb-freecam");
      b.click();
    });
    await waitFor("#freecam:not([hidden])", 6000);
    await page.waitForTimeout(300);
  }, { d3: true, keep: true, optional: true });

  add("lighting-tuner", "pause", async () => {
    await page.keyboard.press("Escape");
    await page.waitForTimeout(200);
    await openTuner("pm-lighting");
  }, { d3: true, keep: true, optional: true, scroll: true, post: async () => {
    await captureTabs("lighting", "#lighting", { skipFirst: true, maxTabs: 12, d3: false });
  }});

  add("camera-tuner", "pause", async () => {
    await page.keyboard.press("Escape");
    await page.waitForTimeout(200);
    await openTuner("pm-camtune");
  }, { d3: true, keep: true, optional: true, scroll: true, post: async () => {
    await captureTabs("camtune", "#camtune", { skipFirst: true, maxTabs: 20, d3: false });
  }});

  add("pause-restart-confirm", "pause", async () => {
    await page.keyboard.press("Escape");
    await page.waitForTimeout(200);
    await pauseMenu();
    await click("#pm-restart");
    await page.waitForTimeout(300);
  }, { d3: false, keep: true, optional: true });

  add("pause-quit-confirm", "pause", async () => {
    await pauseMenu();
    await click("#pm-quit");
    await page.waitForTimeout(300);
  }, { d3: false, keep: true });

  add("results", "results", async () => {
    await reset();
    await race({ portrait: true });
    await page.evaluate(() => {
      window.__apex.setLap(3);
      window.__apex.finishRace();
    });
    await waitFor("#results[open], #results:not([hidden])", 30000);
    await page.waitForTimeout(450);
  }, { d3: false, expand: true, scroll: true });

  add("share-card", "results", async () => {
    await click("#res-race-card");
    await page.waitForTimeout(400);
  }, { d3: false, keep: true, optional: true });

  // ── Run main app screen list ──────────────────────────────────────────────
  let prevShell = null;
  for (const spec of S) {
    if (onlyScreens && !onlyScreens.includes(spec.id)) continue;
    if (spec.only && spec.only !== cell.vpk) {
      log.push({ key, setup: cell.setup, vpk: cell.vpk, screen: spec.id, skipped: "only " + spec.only });
      continue;
    }
    renewLock();
    const t0 = Date.now();
    const rec = { key, setup: cell.setup, vpk: cell.vpk, screen: spec.id, d3: !!spec.d3, at: new Date().toISOString() };
    try {
      if (!(spec.keep && prevShell === spec.shell)) await reset();
      await spec.fn();
      const baseHash = await shotRaw(page, spec.id, spec, rec);
      rec.snap = await page.evaluate(SNAP, LAYERS).catch(() => null);
      if (spec.scroll) await captureScrollFrames(page, spec.id, spec, baseHash);
      if (spec.expand) await expandAndCapture(page, spec.id, spec, baseHash);
      if (spec.post) await spec.post();
      prevShell = spec.shell;
    } catch (e) {
      rec.error = e.message.split("\n")[0].slice(0, 220);
      rec.snap = await page.evaluate(SNAP, LAYERS).catch(() => null);
      prevShell = null;
      if (!spec.optional) { try { await boot(); } catch {} }
      else { try { if (!(await page.evaluate(() => !!window.__apex))) await boot(); } catch {} }
    }
    rec.ms = Date.now() - t0;
    log.push(rec);
    console.log(JSON.stringify({ key, s: spec.id, ms: rec.ms, err: rec.error, skipped: rec.skipped, layers: rec.snap?.layers }));
  }

  // ── Standalone HTML pages (in a secondary tab so main Three.js stays warm) ─
  if (!SKIP_STANDALONE && !onlyScreens) {
    const sp = await ctx.newPage();
    sp.setDefaultTimeout(15000);
    let spCdp = null;
    if (insets) {
      spCdp = await ctx.newCDPSession(sp);
      await applyInsets(sp, spCdp);
    }

    const snapStandalone = async (id, relUrl, { waitMs = 500, scroll = false, after = null } = {}) => {
      renewLock();
      const t0 = Date.now();
      const rec = { key, setup: cell.setup, vpk: cell.vpk, screen: id, kind: "standalone", at: new Date().toISOString() };
      try {
        await sp.goto(LIVE_URL + relUrl, { waitUntil: "domcontentloaded", timeout: 30000 });
        await sp.waitForTimeout(waitMs);
        await applyInsets(sp, spCdp);
        const h = await shotRaw(sp, id, {}, rec);
        if (scroll) await captureScrollFrames(sp, id, {}, h);
        if (after) await after(sp, h);
      } catch (e) {
        rec.error = e.message.split("\n")[0].slice(0, 220);
      }
      rec.ms = Date.now() - t0;
      log.push(rec);
      console.log(JSON.stringify({ key, s: id, ms: rec.ms, err: rec.error, standalone: true }));
    };

    await snapStandalone("overlay-page", "overlay.html", { waitMs: 600 });
    await snapStandalone("cockpit-view-page", "cockpit-view.html", { waitMs: 800 });
    await snapStandalone("phone-controller", "controller.html", {
      waitMs: 600,
      after: async (p) => {
        // Open #layout-sheet + expand #pedal-responses
        try {
          await p.evaluate(() => {
            const dlg = document.getElementById("layout-sheet");
            if (dlg) {
              dlg.hidden = false;
              if (dlg.tagName === "DIALOG" && !dlg.open) dlg.showModal();
              const det = document.getElementById("pedal-responses");
              if (det) det.open = true;
            }
          });
          await p.waitForTimeout(250);
          const rec = { key, setup: cell.setup, vpk: cell.vpk, screen: "phone-controller-layout", kind: "standalone", at: new Date().toISOString() };
          await shotRaw(p, "phone-controller-layout", {}, rec);
          log.push(rec);
          await p.evaluate(() => {
            const dlg = document.getElementById("layout-sheet");
            if (dlg?.open) dlg.close();
          });
        } catch {}
        // Show #arrange-bar
        try {
          await p.evaluate(() => {
            const bar = document.getElementById("arrange-bar");
            if (bar) bar.hidden = false;
          });
          await p.waitForTimeout(200);
          const rec = { key, setup: cell.setup, vpk: cell.vpk, screen: "phone-controller-arrange", kind: "standalone", at: new Date().toISOString() };
          await shotRaw(p, "phone-controller-arrange", {}, rec);
          log.push(rec);
        } catch {}
      },
    });

    for (const lesson of LEARN_PAGES) {
      await snapStandalone("learn-" + lesson, "learn/" + lesson + "/index.html", { waitMs: 500, scroll: true });
    }

    await sp.close();
  }

  log.push({ key, pageerrors: [...new Set(errors)].slice(0, 20) });
  await ctx.close();
}

let fatalErr = null;
try {
  for (const cell of CELLS) {
    if (onlyCells && !onlyCells.includes(cell.setup + ":" + cell.vpk)) continue;
    await runCell(cell);
  }
} catch (e) {
  fatalErr = e;
  console.error("FATAL", e);
} finally {
  const summary = {
    liveUrl: LIVE_URL,
    sha: detectedSha,
    shortSha: detectedSha ? detectedSha.slice(0, 10) : null,
    backend: detectedBackend || "three WebGL2",
    backendDetail: detectedBackendDetail || "three WebGL2 (headless Chromium, SwiftShader)",
    startedAt: new Date(T_START).toISOString(),
    finishedAt: new Date().toISOString(),
    wallMs: Date.now() - T_START,
    totalEntries: log.length,
    capturedImages: log.filter((r) => r.file).length,
    expandedImages: log.filter((r) => r.kind === "expanded" && r.file).length,
    scrolledImages: log.filter((r) => r.kind === "scroll" && r.file).length,
    errors: log.filter((r) => r.error).map((r) => ({ key: r.key, screen: r.screen, error: r.error })),
  };
  fs.writeFileSync(path.join(OUT, "capture-summary.json"), JSON.stringify(summary, null, 2));
  fs.writeFileSync(path.join(OUT, "logs", "capture-log-" + TAG + "-" + Date.now() + ".json"), JSON.stringify({ summary, log }, null, 1));
  await cleanupAndExit(fatalErr ? 1 : 0);
}
