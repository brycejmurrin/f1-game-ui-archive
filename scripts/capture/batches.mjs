#!/usr/bin/env node
// batches.mjs — split a capture plan into shoot jobs: form x screen batch (#57).
//
//   node scripts/capture/batches.mjs --plan plan.json [--config config/capture.json]
//        [--site site] [--state state/last-capture.json] [--shot-times state/shot-times.json]
//
// Prints { matrix: { include: [{ form, batch, screens }] }, parts: ["<form>-<batch>", ...],
//          shoot: [screen ids], hud: bool, batches: N (gallery jobs, all forms), per_form: { form: N },
//          balance: "time"|"count", est_seconds: { form: [per batch] } | null,
//          est_makespan: seconds | null, fallback: null | reason } on stdout.
//
// The screens to shoot come from capture.mjs's own selection (selectScreens/selectHud over the
// plan's catalog and main's previous snapshot), so a screen re-shot for lack of previous images
// gets a batch too. Each form gets its own batches (#77), balanced by time: LPT bin-packing on that
// form's per-screen seconds recorded in state/shot-times.json (shot-times.mjs: the median of the last
// captures, page boot taken out; a screen with no record on the form costs its slowest-form value, else
// the form's median). The forms differ ~2x on 3D screens (run 50506895747: desktop hudlive 142 s,
// landscape 32 s), so one shared split left desktop b5 at 10 min while landscape batches took 2-3.
// How many batches each form gets: config `batch.max_jobs` shoot jobs in all (HUD jobs included;
// default: as many as ceil(n / `batch.screens`) per form), handed out one at a time to the form whose
// estimated slowest job (`batch.overhead_seconds` + its fullest batch) is the longest, until that is at
// most `batch.target_seconds`, or no form can get faster (its slowest screen alone fills a job), or the
// budget is spent. Without any recorded times: the same consecutive chunks of near-equal count for
// every form. The race HUD ("hudmock") is one job per form x HUD profile
// (`hud-default`, `hud-bryce`: each is its own hud-mock boot; a form with no HUD cells gets none).
// Each batch runs `capture.mjs --plan plan.json --forms <form> --screens <screens>`;
// merge.mjs then checks that each form's parts together shot the whole selection.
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
import { secondsOf, formSecondsOf } from "./shot-times.mjs";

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
 * Per-screen cost for `ids`: `seconds[id]`, else `fallback[id]`, else the median of the known ones.
 * null when nothing at all is known (balance by count).
 */
export function costs(ids, seconds = {}, fallback = {}) {
  const known = (m) => ids.map((id) => m[id]).filter((s) => Number.isFinite(s));
  const pool = known(seconds).length ? known(seconds) : known(fallback);
  if (!pool.length) return null;
  const fill = median(pool);
  return Object.fromEntries(ids.map((id) => [id, Number.isFinite(seconds[id]) ? seconds[id] : Number.isFinite(fallback[id]) ? fallback[id] : fill]));
}

/**
 * `ids` in `n` batches of near-equal total time: LPT (longest processing time first) — screens by
 * recorded seconds, slowest first, each into the batch with the least time so far (ties: the
 * lower batch, so the result is deterministic). A screen without a record costs the median of the
 * recorded ones. Each batch keeps the input (catalog) order. No records at all: equal counts
 * (chunk). Returns { batches: [[ids]], est: [seconds per batch] | null, balance }.
 */
export function balance(ids, n, seconds = {}) {
  n = Math.max(1, Math.min(n, ids.length));
  if (!ids.length) return { batches: [], est: null, balance: "count" };
  const cost = costs(ids, seconds);
  if (!cost) return { batches: split(ids, n), est: null, balance: "count" };
  const items = ids.map((id, i) => ({ id, i, c: cost[id] })).sort((a, b) => b.c - a.c || a.i - b.i);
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

/**
 * Batches per form under a job budget. `cost`: { form: { id: seconds } } (every id of `ids` priced).
 * Greedy: every form starts with one batch; each further batch goes to the form whose slowest job
 * (overhead + its LPT makespan) is the longest, while that is above max(target, the floor no form can
 * beat: overhead + its slowest single screen) and the budget lasts. Ties: the earlier form.
 * Returns { form: n }.
 */
export function allocate({ ids, forms, cost, budget, target = 0, overhead = 0 }) {
  const n = Object.fromEntries(forms.map((f) => [f, 1]));
  if (!ids.length) return n;
  const span = (f, k) => overhead + Math.max(...balance(ids, k, cost[f]).est);
  const floor = Math.max(...forms.map((f) => overhead + Math.max(...ids.map((id) => cost[f][id]))));
  const goal = Math.max(target, floor);
  const cur = Object.fromEntries(forms.map((f) => [f, span(f, 1)]));
  for (let used = forms.length; used < budget; used++) {
    const open = forms.filter((f) => n[f] < ids.length && cur[f] > goal + 0.5); // est is rounded to the second
    if (!open.length) break;
    const f = open.reduce((a, b) => (cur[b] > cur[a] ? b : a));
    n[f] += 1;
    cur[f] = span(f, n[f]);
  }
  return n;
}
/** HUD profiles per form ({ form: [profile] }): one hud-mock run (and boot) each; a form with no HUD cells gets none. */
export function hudProfiles(cfg) {
  return Object.fromEntries(forms(cfg).map((f) => [f, cfg.hud ? planHud(cfg.hud, { forms: [f] }).map((r) => r.profile) : []]));
}

/**
 * The matrix for a selection: { shoot: [ids], hud: bool } x forms. Pure. `seconds`: recorded per-screen seconds
 * (slowest form); `formSeconds`: { form: { id: seconds } } (shot-times.mjs formSecondsOf), each form balanced on
 * its own. `budget`: shoot jobs in all, HUD jobs included (default: ceil(n / size) gallery batches per form);
 * `target`/`overhead`: seconds (allocate()). `hudProfiles` ({ form: [profile] }, hudProfiles()): the race HUD is
 * split into one job per form x profile (`hud-<profile>`, captured with --profiles), since each profile is its own
 * hud-mock boot (#77: the desktop HUD was a 6 min job running default then bryce). Without it: one `hud` job per
 * form, both profiles.
 */
export function buildMatrix({ shoot, hud, forms, size = DEFAULT_BATCH, seconds = {}, formSeconds = {}, hudProfiles = null,
  budget = null, target = 0, overhead = 0 }) {
  if (!(size >= 1)) throw new Error(`batch size must be >= 1, got ${size}`);
  const hudJobs = (form) => (hud && hudProfiles ? (hudProfiles[form] || []).map((p) => ({ form, batch: `hud-${p}`, screens: HUD, profiles: p })) : []);
  const per = Math.ceil(shoot.length / size);
  const nHud = forms.reduce((a, f) => a + (hud ? (hudProfiles ? hudJobs(f).length : 1) : 0), 0);
  const cost = Object.fromEntries(forms.map((f) => [f, costs(shoot, (formSeconds || {})[f] || {}, seconds)]));
  const timed = shoot.length && forms.length && forms.every((f) => cost[f]);
  const jobs = Math.max(forms.length, (budget ?? per * forms.length + nHud) - nHud);
  const count = timed ? allocate({ ids: shoot, forms, cost, budget: jobs, target, overhead }) : Object.fromEntries(forms.map((f) => [f, per]));
  const plan = Object.fromEntries(forms.map((f) => [f, timed ? balance(shoot, count[f], cost[f]) : balance(shoot, per, {})]));
  const include = forms.flatMap((form) => {
    const batches = plan[form].batches.map((screens, i) => ({ form, batch: `b${i + 1}`, screens: screens.join(",") }));
    if (hud && !hudProfiles) batches.push({ form, batch: "hud", screens: HUD });
    const out = [...batches, ...hudJobs(form)];
    return out.length ? out : [{ form, batch: "none", screens: "none" }];
  });
  const est = timed ? Object.fromEntries(forms.map((f) => [f, plan[f].est])) : null;
  return { matrix: { include }, parts: include.map((j) => `${j.form}-${j.batch}`), shoot, hud,
    batches: forms.reduce((a, f) => a + plan[f].batches.length, 0),
    per_form: Object.fromEntries(forms.map((f) => [f, plan[f].batches.length])),
    balance: timed ? "time" : "count", est_seconds: est,
    est_makespan: est ? Math.round(overhead + Math.max(...Object.values(est).flat())) : null };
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
  let seconds = {}, formSeconds = {};
  try {
    const doc = JSON.parse(fs.readFileSync(o["shot-times"], "utf8"));
    seconds = secondsOf(doc);
    formSeconds = formSecondsOf(doc);
  } catch (e) { console.error(`batches: no shot times (${e.code || e.message}); balancing by count`); }
  const b = cfg.batch || {};
  const out = { ...buildMatrix({ ...sel, forms: forms(cfg), size: b.screens ?? DEFAULT_BATCH, seconds, formSeconds, hudProfiles: hudProfiles(cfg),
    budget: b.max_jobs ?? null, target: b.target_seconds ?? 0, overhead: b.overhead_seconds ?? 0 }), fallback: used.fallback };
  console.error(`batches: ${out.shoot.length} screen(s)${out.hud ? " + race HUD" : ""} -> ` +
    `${Object.entries(out.per_form).map(([f, n]) => `${f} ${n}`).join(", ")} batch(es) = ${out.parts.length} shoot job(s), balanced by ${out.balance}` +
    (out.est_seconds ? ` (est. ${Object.entries(out.est_seconds).map(([f, e]) => `${f} ${e.join("/")}`).join("; ")} s; slowest job ~${out.est_makespan} s)` : ""));
  process.stdout.write(JSON.stringify(out) + "\n");
  return 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exit(main(process.argv.slice(2)));
}
