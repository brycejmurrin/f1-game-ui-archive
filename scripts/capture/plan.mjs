#!/usr/bin/env node
// plan.mjs — which screens need re-capture for a set of changed f1-game files (issue #5 §5,
// f1-game #13732 ledger row 4).
//
//   node scripts/capture/plan.mjs --f1-game ../f1-game --changed changed.json [--full]
//        [--state state/last-capture.json] [--now ISO-TIME]
//
// --changed: a JSON array of repo paths, or the detector's result JSON ({ matched_files: [{ filename }] }).
// Prints { mode: "all" | "some" | "none", screens: [...], reasons: { file: why },
//          full: mode === "all", pt_day: Pacific date of --now, catalog: [every screen id] }.
// capture.mjs --plan shoots only `screens` (unless full) and reuses the rest from the previous
// snapshot; publish.py records full/selective + pt_day in state/last-capture.json.
//
// Rules (conservative: when in doubt, shoot everything):
//   - a js/ file listed under a container in tests/data/dom-ownership-baseline.json `owners`
//     re-shoots the screens whose SCREENS root is that container;
//   - a css/ sheet that only carries HUD rules (css/hud.css, or a `hudSelectors` sheet whose
//     name says hud) re-shoots the HUD screens;
//   - anything else (index.html, other css, a js/ file no container lists, locales, fonts,
//     icons, ...) re-shoots everything: it is shared.
//   - a screen whose root is not a known container is always re-shot.
//   - archive recipe screens (config/extra-screens.json, extra-screens.mjs) are in the catalog and
//     planned the same way, by their root (--no-extra leaves them out).
//   - the detector's catalog_diff (only the screen catalog tools/ui/menu-screens.mjs changed, #77):
//     its added / edited recipes are re-shot, the rest of the catalog is reused.
//   - safety net (#5 §5 item 5): the first capture after 00:00 Pacific each day is a full
//     capture whatever changed, so a DOM-ownership mapping gap cannot hide a change for more
//     than a day. "First" = the last FULL capture in --state (default state/last-capture.json,
//     field last_full_pt_day: the PT day its plan was made) is on an earlier Pacific calendar
//     date than --now (default: the current time). A selective run, even one that finishes
//     after midnight, never counts. A missing or unreadable state also means full.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import * as extras from "./extra-screens.mjs";
import { readCatalog } from "./f1-catalog.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
export const PT_ZONE = "America/Los_Angeles";
const PT_DAY = new Intl.DateTimeFormat("en-CA", { timeZone: PT_ZONE, year: "numeric", month: "2-digit", day: "2-digit" });

/** Pacific calendar date (YYYY-MM-DD) of an instant (ms or Date); DST is the zone database's job. */
export function ptDate(t) {
  return PT_DAY.format(t);
}

/**
 * Pacific calendar date of the last capture recorded in state/last-capture.json, or null.
 * Takes an ISO `captured_at` instant when present, else the date in publish.py's
 * `captured_at_pt` label ("2026-12-18 12:48 PM PT", already Pacific wall-clock time).
 */
export function lastCaptureDate(state) {
  if (!state || typeof state !== "object") return null;
  const iso = Date.parse(state.captured_at ?? "");
  if (Number.isFinite(iso)) return ptDate(iso);
  const m = /^(\d{4}-\d{2}-\d{2})\b.*\bPT$/.exec(String(state.captured_at_pt ?? "").trim());
  return m ? m[1] : null;
}

/**
 * Pacific day of the last FULL capture, or null. publish.py writes `last_full_pt_day` (the PT day
 * the full run's plan was made). Older states without it were all full captures, so their
 * capture time stands in -- unless the state records a selective plan, which never counts.
 */
export function lastFullDate(state) {
  if (!state || typeof state !== "object") return null;
  if (/^\d{4}-\d{2}-\d{2}$/.test(String(state.last_full_pt_day ?? ""))) return state.last_full_pt_day;
  if (state.plan && state.plan.mode !== "full") return null;
  return lastCaptureDate(state);
}

/** Why this capture must be full under the daily safety net, or null when it need not be. */
export function dailyFullReason(state, now = Date.now()) {
  const today = ptDate(now);
  const last = lastFullDate(state);
  if (!last) return `daily safety net: no readable last full capture day in state, full capture (${today} PT)`;
  if (last < today) return `daily safety net: first capture of ${today} PT (last full capture ${last} PT), full capture`;
  return null;
}

export function readChanged(text) {
  const j = JSON.parse(text);
  const names = (a) => a.map((f) => (typeof f === "string" ? f : f.filename)).filter(Boolean);
  if (Array.isArray(j)) return names(j);
  // the detector's result JSON: matched_files is [{ filename, status }]
  for (const k of ["matched_files", "ui_files", "files"]) if (Array.isArray(j[k])) return names(j[k]);
  throw new Error("--changed: expected a JSON array or the detector result (matched_files)");
}

/** The detector's full-capture request (capture inputs changed, last SHA unreachable, no diff), or null. */
export function detectorFullReason(text) {
  const j = JSON.parse(text);
  return j && !Array.isArray(j) && j.full_capture === true ? "detector: " + (j.reason || "full capture") : null;
}

/** The detector's catalog_diff ({ file, screens: [ids] }) as { screens, reason }, or null. */
export function catalogScreens(text) {
  const j = JSON.parse(text);
  const c = j && !Array.isArray(j) ? j.catalog_diff : null;
  if (!c || !Array.isArray(c.screens)) return null;
  const parts = [];
  if (c.added?.length) parts.push(`added ${c.added.join(", ")}`);
  if (c.edited?.length) parts.push(`edited ${c.edited.join(", ")}`);
  const via = Object.entries(c.helpers || {}).filter(([, ids]) => ids.length).map(([h, ids]) => `${h} -> ${ids.join(", ")}`);
  if (via.length) parts.push(`helper ${via.join("; ")}`);
  if (c.removed?.length) parts.push(`removed ${c.removed.join(", ")}`);
  return { screens: c.screens, reason: `screen recipes changed (${parts.join("; ") || "none"})`, file: c.file || "tools/ui/menu-screens.mjs" };
}

/**
 * @param {string[]} changed repo paths
 * @param {{id:string, root:string}[]} screens f1-game SCREENS (root as a CSS selector)
 * @param {{owners: Record<string,string[]>, hudSelectors?: Record<string,number>}} baseline
 * @param {{full?: boolean|string, daily?: string|null, catalog?: {screens: string[], reason: string, file: string}|null}} opts
 *   full: true or a reason; daily: dailyFullReason() (forces a full capture); catalog: catalogScreens()
 */
export function plan(changed, screens, baseline, { full = false, daily = null, catalog = null } = {}) {
  const all = screens.map((s) => s.id);
  if (full) return { mode: "all", screens: all, reasons: { "*": typeof full === "string" ? full : "full capture requested" } };
  if (daily) return { mode: "all", screens: all, reasons: { "*": daily } };
  if (!changed.length && !catalog) return { mode: "none", screens: [], reasons: {} };
  const owners = baseline.owners || {};
  const containerOf = (s) => {
    const m = /^#([\w-]+)$/.exec(String(s.root || "").trim());
    return m && owners[m[1]] ? m[1] : null;
  };
  const isHud = (s) => containerOf(s) === "hud" || /^hud/.test(s.id);
  const byFile = new Map();
  for (const [container, files] of Object.entries(owners)) {
    for (const f of files) {
      if (!byFile.has(f)) byFile.set(f, new Set());
      byFile.get(f).add(container);
    }
  }
  const pick = new Set(screens.filter((s) => !containerOf(s)).map((s) => s.id));
  const reasons = {};
  if (catalog) {
    const known = catalog.screens.filter((id) => all.includes(id));
    known.forEach((id) => pick.add(id));
    reasons[catalog.file] = `${catalog.reason} -> ${known.length ? known.join(", ") : "no catalog screen"}`;
  }
  for (const f of changed) {
    if (byFile.has(f)) {
      const cs = byFile.get(f);
      const hit = screens.filter((s) => cs.has(containerOf(s))).map((s) => s.id);
      hit.forEach((id) => pick.add(id));
      reasons[f] = `owns ${[...cs].join(", ")} -> ${hit.length ? hit.join(", ") : "no catalog screen"}`;
      continue;
    }
    if (/^css\/.*hud[^/]*\.css$/.test(f)) {
      const hit = screens.filter(isHud).map((s) => s.id);
      hit.forEach((id) => pick.add(id));
      reasons[f] = `HUD sheet -> ${hit.join(", ")}`;
      continue;
    }
    return { mode: "all", screens: all, reasons: { ...reasons, [f]: "shared file: no single owner" } };
  }
  const list = all.filter((id) => pick.has(id));
  return { mode: list.length === all.length ? "all" : (list.length ? "some" : "none"), screens: list, reasons };
}

/** {id, root} of the recipe screens this checkout can run (extra-screens.mjs checkRecipes). */
export function extraPlanScreens(f1, screens, file = extras.DEFAULT_CONFIG) {
  let doc;
  try { doc = extras.loadExtras(file); } catch { return []; }
  if (extras.validateConfig(doc).length) return [];
  const { ok } = extras.checkRecipes(doc.screens, { catalog: screens.map((s) => s.id), ids: extras.knownIds(f1) });
  return extras.planScreens(ok, screens);
}

async function main() {
  const argv = process.argv.slice(2);
  const get = (k) => { const i = argv.findIndex((a) => a === k || a.startsWith(k + "=")); if (i < 0) return null; return argv[i].includes("=") ? argv[i].split("=").slice(1).join("=") : argv[i + 1]; };
  const f1 = get("--f1-game");
  const changedPath = get("--changed");
  if (!f1) { console.error("usage: plan.mjs --f1-game DIR [--changed FILE] [--full] [--state FILE] [--now ISO]"); process.exit(2); }
  const now = get("--now") ? Date.parse(get("--now")) : Date.now();
  if (!Number.isFinite(now)) { console.error(`--now: not a time: ${get("--now")}`); process.exit(2); }
  let state = null;
  try { state = JSON.parse(fs.readFileSync(get("--state") || path.join(ROOT, "state/last-capture.json"), "utf8")); } catch { /* -> full */ }
  const ms = { SCREENS: readCatalog(f1).screens };   // child process: f1-game code never runs here (#37)
  const baseline = JSON.parse(fs.readFileSync(path.resolve(f1, "tests/data/dom-ownership-baseline.json"), "utf8"));
  const changedText = changedPath ? fs.readFileSync(changedPath, "utf8") : null;
  const changed = changedText ? readChanged(changedText) : [];
  const fullReason = argv.includes("--full") || !changedPath || (changedText && detectorFullReason(changedText));
  const screens = ms.SCREENS.map((s) => ({ id: s.id, root: s.root }));
  // Archive recipe screens (config/extra-screens.json) are planned like catalog screens, by root.
  if (!argv.includes("--no-extra")) screens.push(...extraPlanScreens(f1, screens));
  const catalog = changedText ? catalogScreens(changedText) : null;
  const out = plan(changed, screens, baseline, { full: fullReason || false, daily: dailyFullReason(state, now), catalog });
  const doc = { ...out, full: out.mode === "all", pt_day: ptDate(now), catalog: screens.map((s) => s.id) };
  process.stdout.write(JSON.stringify(doc, null, 1) + "\n");
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((e) => { console.error(e.stack || String(e)); process.exit(1); });
}
