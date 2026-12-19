#!/usr/bin/env node
// batches.mjs — split a capture plan into shoot jobs: form x screen batch (#57).
//
//   node scripts/capture/batches.mjs --plan plan.json [--config config/capture.json]
//        [--site site] [--state state/last-capture.json] [--shot-times state/shot-times.json]
//
// Prints { matrix: { include: [{ form, batch, screens }] }, parts: ["<form>-<batch>", ...],
//          shoot: [screen ids], hud: bool, batches: N, balance: "time"|"count",
//          est_seconds: [per batch], fallback: null | reason } on stdout.
//
// The screens to shoot come from capture.mjs's own selection (selectScreens/selectHud over the
// plan's catalog and main's previous snapshot), so a screen re-shot for lack of previous images
// gets a batch too. They go into ceil(n / config `batch.screens` (default 12)) batches, balanced
// by time (#77): LPT bin-packing on the per-screen seconds the previous captures recorded in
// state/shot-times.json (shot-times.mjs; a screen with no record costs the median), so one slow
// screen (photostudiocircuit, ~2 min) no longer makes its batch the critical path. Without any
// recorded times: consecutive chunks of near-equal count. The race HUD ("hudmock") is one job per form x HUD profile
// (`hud-default`, `hud-bryce`: each is its own hud-mock boot; a form with no HUD cells gets none). Every form gets the same
// batches. Each batch runs `capture.mjs --plan plan.json --forms <form> --screens <screens>`;
// merge.mjs then checks that the parts together shot the whole selection.
// When nothing is to be shot (everything reused), one "none" batch still runs so the parts carry
// the selection publish.py needs. Archive code only: nothing from f1-game is executed.
//
// A plan failure never blocks a capture: when plan.json is empty, unreadable or has no catalog
// (e.g. plan.mjs could not import f1-game's menu-screens.mjs, run 50467779997), it prints a
// ::warning::, takes the catalog from main's previous snapshot and rewrites plan.json as a full
// plan, so the shoot jobs and publish capture everything. Exits 2 only when there is no
// previous snapshot either.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { selectScreens, selectHud, previousSnapshot, pairForms } from "./capture.mjs";
import { PREFIX as HUD, planHud } from "./hud.mjs";
import { secondsOf } from "./shot-times.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
export const DEFAULT_BATCH = 12;

/** `ids` in `n` consecutive chunks whose sizes differ by at most one. */
export function split(ids, n) {
  const out = [];
  for (let i = 0, at = 0; i < n; i++) {
    const len = Math.floor(ids.length / n) + (i < ids.length % n ? 1 : 0);
    out.push(ids.slice(at, at + len));
    at += len;
  }
  return out;
}

/** `ids` in ceil(n/size) consecutive chunks whose sizes differ by at most one. */
export function chunk(ids, size) {
  if (!(size >= 1)) throw new Error(`batch size must be >= 1, got ${size}`);
  return split(ids, Math.ceil(ids.length / size));
}

const median = (xs) => { const v = [...xs].sort((a, b) => a - b); const m = v.length >> 1; return v.length % 2 ? v[m] : (v[m - 1] + v[m]) / 2; };

/**
 * `ids` in `n` batches of near-equal total time: LPT (longest processing time first) — screens by
 * recorded seconds, slowest first, each into the batch with the least time so far (ties: the
 * lower batch, so the result is deterministic). A screen without a record costs the median of the
 * recorded ones. Each batch keeps the input (catalog) order. No records at all: equal counts
 * (chunk). Returns { batches: [[ids]], est: [seconds per batch] | null, balance }.
 */
export function balance(ids, n, seconds = {}) {
  n = Math.max(1, Math.min(n, ids.length));
  const known = ids.map((id) => seconds[id]).filter((s) => Number.isFinite(s));
  if (!ids.length) return { batches: [], est: null, balance: "count" };
  if (!known.length) return { batches: split(ids, n), est: null, balance: "count" };
  const fill = median(known);
  const cost = (id) => (Number.isFinite(seconds[id]) ? seconds[id] : fill);
  const items = ids.map((id, i) => ({ id, i, c: cost(id) })).sort((a, b) => b.c - a.c || a.i - b.i);
  const bins = Array.from({ length: n }, () => ({ load: 0, items: [] }));
  for (const x of items) {
    let best = bins[0];
    for (const b of bins) if (b.load < best.load) best = b;
    best.items.push(x);
    best.load += x.c;
  }
  const used = bins.filter((b) => b.items.length);
  return {
    batches: used.map((b) => b.items.sort((p, q) => p.i - q.i).map((x) => x.id)),
    est: used.map((b) => Math.round(b.load)),
    balance: "time",
  };
}

/** HUD profiles per form ({ form: [profile] }): one hud-mock run (and boot) each; a form with no HUD cells gets none. */
export function hudProfiles(cfg) {
  return Object.fromEntries(forms(cfg).map((f) => [f, cfg.hud ? planHud(cfg.hud, { forms: [f] }).map((r) => r.profile) : []]));
}

/**
 * The matrix for a selection: { shoot: [ids], hud: bool } x forms. Pure. `seconds`: recorded per-screen seconds.
 * `hudProfiles` ({ form: [profile] }, hudProfiles()): the race HUD is split into one job per form x profile
 * (`hud-<profile>`, captured with --profiles), since each profile is its own hud-mock boot (#77: the desktop
 * HUD was a 6 min job running default then bryce). Without it: one `hud` job per form, both profiles.
 */
export function buildMatrix({ shoot, hud, forms, size = DEFAULT_BATCH, seconds = {}, hudProfiles = null }) {
  if (!(size >= 1)) throw new Error(`batch size must be >= 1, got ${size}`);
  const bal = balance(shoot, Math.ceil(shoot.length / size), seconds);
  const batches = bal.batches.map((screens, i) => ({ batch: `b${i + 1}`, screens }));
  if (hud && !hudProfiles) batches.push({ batch: "hud", screens: [HUD] });
  const hudJobs = (form) => (hud && hudProfiles ? (hudProfiles[form] || []).map((p) => ({ form, batch: `hud-${p}`, screens: HUD, profiles: p })) : []);
  if (!batches.length && !forms.some((f) => hudJobs(f).length)) batches.push({ batch: "none", screens: ["none"] });
  const include = forms.flatMap((form) => {
    const jobs = [...batches.map((b) => ({ form, batch: b.batch, screens: b.screens.join(",") })), ...hudJobs(form)];
    return jobs.length ? jobs : [{ form, batch: "none", screens: "none" }];
  });
  return { matrix: { include }, parts: include.map((j) => `${j.form}-${j.batch}`), shoot, hud, batches: batches.length,
    balance: bal.balance, est_seconds: bal.est };
}

/** What capture.mjs --plan would shoot, judged exactly as capture.mjs judges it. */
export function selection({ cfg, plan, prev, exists = fs.existsSync }) {
  const catalog = cfg.screens === "all" ? (plan?.catalog || []) : cfg.screens.filter((s) => s !== HUD);
  if (!catalog.length) throw new Error("no catalog: plan.json has no `catalog` (unreadable plan?)");
  const sel = selectScreens({ catalog, plan, prev, forms: pairForms(cfg.cells), exists });
  const wantHud = !!cfg.hud && (cfg.screens === "all" || cfg.screens.includes(HUD));
  const hudSel = wantHud ? selectHud({ hud: cfg.hud, plan, prev, forms: pairForms(planHud(cfg.hud, {}).flatMap((r) => r.cells)), exists }) : null;
  return { shoot: sel.shoot, hud: !!hudSel && !hudSel.reuse.length };
}

export function forms(cfg) {
  return [...new Set(cfg.cells.map((c) => c.form))];
}

const PT_DAY = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Los_Angeles", year: "numeric", month: "2-digit", day: "2-digit" });

/** Screen ids of a previous snapshot's compare pairs (HUD excluded), in page order. */
export function prevCatalog(prev) {
  const ids = ((prev && prev.data && prev.data.pairs) || []).map((p) => p.screen || String(p.id || "").split("__")[0]);
  return [...new Set(ids.filter((id) => id && !id.startsWith(HUD)))];
}

/**
 * The plan to batch: `plan` when it is usable, else a full plan over the previous snapshot's
 * catalog ({ plan, fallback: reason }). Throws when neither exists.
 */
export function usablePlan(plan, prev, now = new Date()) {
  if (plan && Array.isArray(plan.catalog) && plan.catalog.length) return { plan, fallback: null };
  const catalog = prevCatalog(prev);
  if (!catalog.length) throw new Error("plan.json is unusable and there is no previous snapshot to take the catalog from");
  const why = !plan ? "plan.json is empty or unreadable" : "plan.json has no catalog";
  return {
    plan: { mode: "all", full: true, screens: catalog, catalog, pt_day: PT_DAY.format(now),
      reasons: { "(batches.mjs)": `${why}: full capture over ${prev.sid}'s ${catalog.length} screens` } },
    fallback: why,
  };
}

function main(argv) {
  const o = { config: path.join(ROOT, "config/capture.json"), site: path.join(ROOT, "site"), state: path.join(ROOT, "state/last-capture.json"),
    "shot-times": path.join(ROOT, "state/shot-times.json") };
  for (let i = 0; i < argv.length; i++) {
    const k = argv[i].replace(/^--/, "");
    if (["plan", "config", "site", "state", "shot-times"].includes(k)) o[k] = argv[++i];
    else { console.error(`unknown flag ${argv[i]}`); return 2; }
  }
  if (!o.plan) { console.error("usage: batches.mjs --plan plan.json [--config F] [--site D] [--state F]"); return 2; }
  const cfg = JSON.parse(fs.readFileSync(o.config, "utf8"));
  let plan = null;
  try { plan = JSON.parse(fs.readFileSync(o.plan, "utf8")); } catch (e) { console.error(`unreadable plan ${o.plan} (${e.message})`); }
  const prev = previousSnapshot(o.site, o.state);
  let used;
  try { used = usablePlan(plan, prev); } catch (e) { console.error(`batches: ${e.message}`); return 2; }
  if (used.fallback) {
    plan = used.plan;
    fs.writeFileSync(o.plan, JSON.stringify(plan, null, 1) + "\n");
    console.error(`batches: ${used.fallback}; full capture over ${plan.catalog.length} screens from ${prev.sid} (plan.json rewritten)`);
  }
  const sel = selection({ cfg, plan, prev });
  let seconds = {};
  try { seconds = secondsOf(JSON.parse(fs.readFileSync(o["shot-times"], "utf8"))); } catch (e) { console.error(`batches: no shot times (${e.code || e.message}); balancing by count`); }
  const out = { ...buildMatrix({ ...sel, forms: forms(cfg), size: cfg.batch?.screens ?? DEFAULT_BATCH, seconds, hudProfiles: hudProfiles(cfg) }), fallback: used.fallback };
  console.error(`batches: ${out.shoot.length} screen(s)${out.hud ? " + race HUD" : ""} -> ${out.batches} batch(es) x ${forms(cfg).length} form(s) = ${out.parts.length} shoot job(s)` +
    `, balanced by ${out.balance}${out.est_seconds ? ` (est. ${out.est_seconds.join("/")} s)` : ""}`);
  process.stdout.write(JSON.stringify(out) + "\n");
  return 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exit(main(process.argv.slice(2)));
}
