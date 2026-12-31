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
// the form's median; a form with no records yet, e.g. the iPad forms, is seeded from config `batch.seed_forms`: its
// nearest form's seconds x scale until its first capture measures it). The forms differ ~2x on 3D screens (run 50506895747: desktop hudlive 142 s,
// landscape 32 s), so one shared split left desktop b5 at 10 min while landscape batches took 2-3.
// How many batches each form gets: config `batch.max_jobs` shoot jobs in all (HUD jobs included;
// default: as many as ceil(n / `batch.screens`) per form), handed out one at a time to the form whose
// estimated slowest job (`batch.overhead_seconds` + its fullest batch) is the longest, until that is at
// most `batch.target_seconds`, or no form can get faster (its slowest screen alone fills a job), or the
// budget is spent. Without any recorded times: the same consecutive chunks of near-equal count for
// every form. The race HUD ("hudmock") is one job per form x HUD profile
// (`hud-default`, `hud-bryce`: each is its own hud-mock boot; a form with no HUD cells gets none).
// Heavy lane (heavy.mjs, config `heavy`): a heavy screen (3D reveal / freeze, garage, photo studio) is planned per
// CELL, one item per profile costed at its isolated seconds (state/shot-times.json forms.<form>.iso; until measured,
// its concurrent seconds x heavy.unmeasured_scale; never measured on the form at all: config heavy.unseen, seedUnseen)
// plus heavy.setup_seconds per heavy viewport run in a job, so its two
// cells can go to different jobs; the job lists them as `heavy` ("screen@profile,...") and capture.mjs shoots them
// alone after its parallel light screens. Lane profiles (config profiles `lane: true`, the light theme, #129 W12): each
// screen a lane profile shoots is one more per-cell item (its "<id>@<profile>" isolated seconds, else the pair's x the
// profile's seed scale), listed as the job's `lane` ("screen@profile,..."; "none" when the job has none).
// Solo cells (config batch.solo_heavy, bryce/desktop): no job gets two heavy cells of such a profile, so one that hangs
// until the job deadline cannot take another slow cell with it (#88).
// Matrix entries: { form, batch, screens, heavy?, lane? }.
// Each batch runs `capture.mjs --plan plan.json --forms <form> --screens <screens> [--heavy <cells>]`;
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
import { secondsOf, formSecondsOf, isoFormSecondsOf, seedForms, BOOT_S } from "./shot-times.mjs";
import { heavyRule } from "./heavy.mjs";
import { formLaneProfiles, laneKey } from "./profiles.mjs";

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

/** How many of `items` need a job without another solo item (config batch.solo_heavy). */
const soloCount = (items) => items.filter((x) => x.solo).length;

/**
 * `items` ({ id, c, g?, i, solo? }) in `n` bins of near-equal total time: LPT (longest processing time first) —
 * slowest first, each into the bin it leaves least loaded (ties: the lower bin, so the result is
 * deterministic). `g`: a heavy cell's viewport group (heavy.mjs): the first item of a group in a bin
 * costs `setup` more (one more layout-audit page boot). Each bin keeps the input order (`i`).
 * `solo`: at most one such item per bin (config batch.solo_heavy), so there are at least as many bins as solo items;
 * they are placed first, one a bin, and the rest fills up around them.
 * Returns { bins: [[items]], est: [seconds per bin] } (empty bins dropped).
 */
export function lpt(items, n, setup = 0) {
  n = Math.max(1, soloCount(items), Math.min(n, items.length));
  const sorted = [...items].sort((a, b) => !!b.solo - !!a.solo || b.c - a.c || a.i - b.i);
  const bins = Array.from({ length: n }, () => ({ load: 0, items: [], groups: new Set(), solo: false }));
  for (const x of sorted) {
    const add = (b) => x.c + (x.g && !b.groups.has(x.g) ? setup : 0);
    const open = x.solo ? bins.filter((b) => !b.solo) : bins;
    let best = open[0];
    for (const b of open) if (b.load + add(b) < best.load + add(best)) best = b;
    if (x.solo) best.solo = true;
    best.load += add(best);
    best.items.push(x);
    if (x.g) best.groups.add(x.g);
  }
  const used = bins.filter((b) => b.items.length);
  return { bins: used.map((b) => b.items.sort((p, q) => p.i - q.i)), est: used.map((b) => Math.round(b.load)) };
}

/**
 * `ids` in `n` batches of near-equal total time (lpt over the screens' recorded seconds; a screen
 * without a record costs the median of the recorded ones). Each batch keeps the input (catalog) order.
 * No records at all: equal counts (chunk). Returns { batches: [[ids]], est: [seconds per batch] | null, balance }.
 */
export function balance(ids, n, seconds = {}) {
  n = Math.max(1, Math.min(n, ids.length));
  if (!ids.length) return { batches: [], est: null, balance: "count" };
  const cost = costs(ids, seconds);
  if (!cost) return { batches: split(ids, n), est: null, balance: "count" };
  const r = lpt(ids.map((id, i) => ({ id, i, c: cost[id] })), n);
  return { batches: r.bins.map((b) => b.map((x) => x.id)), est: r.est, balance: "time" };
}

/**
 * One form's plan items: a light screen is one item (both viewports in parallel: its recorded seconds);
 * a heavy screen (heavy.mjs) is one item per profile (`p`), each shot alone: its isolated per-cell
 * seconds (`iso[id]`), else its recorded concurrent seconds x `isoScale` (config heavy.unmeasured_scale: what
 * one cell alone takes of the pair's slowest, until the heavy lane has measured it), grouped by profile (`g`:
 * one viewport run). `solo` ([profile]): heavy cells of these profiles never share a job with each other (lpt).
 */
export function formItems(ids, cost, { heavy = () => false, profiles = [], iso = {}, isoScale = 1, lanes = [], solo = [] } = {}) {
  const out = [];
  ids.forEach((id, i) => {
    // lane profiles (config profiles `lane: true`, light): one cell item per screen they shoot, shot alone like a heavy
    // cell; its recorded isolated seconds ("<id>@<profile>"), else the pair's seconds x the profile's seed scale
    for (const l of lanes) {
      if (heavy(id) || !l.wants(id)) continue;
      const k = laneKey(id, l.profile);
      const c = Number.isFinite(iso[k]) ? iso[k] : Math.round(cost[id] * (l.seed?.scale ?? 1) * 10) / 10;
      out.push({ id, i, p: l.profile, g: l.profile, c, lane: true });
    }
    if (!heavy(id) || !profiles.length) { out.push({ id, i, c: cost[id] }); return; }
    const c = Number.isFinite(iso[id]) ? iso[id] : Math.round(cost[id] * isoScale * 10) / 10;
    for (const p of profiles) out.push({ id, i, p, g: p, c, ...(solo.includes(p) ? { solo: true } : {}) });
  });
  return out;
}

/**
 * Batches per form under a job budget. `cost`: { form: { id: seconds } } (every id of `ids` priced), or
 * `items`: { form: formItems() } (the heavy lane's cells). Greedy: every form starts with one batch (or one per solo cell); each
 * further batch goes to the form whose slowest job (overhead + its LPT makespan) is the longest, while
 * that is above max(target, the floor no form can beat: overhead + its slowest single item) and the
 * budget lasts. Ties: the earlier form. `ceiling` (seconds; batch.max_timeout_share x SHOOT_TIMEOUT): past the
 * budget, a form whose slowest multi-item job is still above `ceiling` keeps getting batches (at most `extra` more
 * jobs in all, config batch.max_extra_jobs; default `budget`): an irreducible singleton cannot mask overloaded
 * jobs in its own or another form. An extra job only queues behind the account's
 * concurrency, an over-long one is cancelled.
 * Returns { form: n }.
 */
export function allocate({ ids, forms, cost, items = null, budget, target = 0, overhead = 0, setup = 0, ceiling = Infinity, extra = null }) {
  const its = items || Object.fromEntries(forms.map((f) => [f, ids.map((id, i) => ({ id, i, c: cost[f][id] }))]));
  const n = Object.fromEntries(forms.map((f) => [f, Math.max(1, soloCount(its[f]))]));
  if (!forms.some((f) => its[f].length)) return n;
  const span = (f, k) => overhead + Math.max(0, ...lpt(its[f], k, setup).est);
  const floor = Math.max(...forms.map((f) => overhead + Math.max(0, ...its[f].map((x) => x.c + (x.g ? setup : 0)))));
  const goal = Math.max(target, floor);
  const cur = Object.fromEntries(forms.map((f) => [f, span(f, n[f])]));
  const most = budget + (Number.isFinite(extra) && extra >= 0 ? extra : budget);
  let used = forms.reduce((a, f) => a + n[f], 0);
  for (; used < budget; used++) {
    const open = forms.filter((f) => n[f] < its[f].length && cur[f] > goal + 0.5);
    if (!open.length) break;
    const f = open.reduce((a, b) => (cur[b] > cur[a] ? b : a));
    n[f] += 1;
    cur[f] = span(f, n[f]);
  }
  // A pathological single cell may exceed even the hard job deadline (wet HUD in run
  // 52734607011). The global floor is appropriate for minimizing overall makespan,
  // but cannot be a safety ceiling: it let unrelated multi-cell jobs build to that
  // floor, so they also timed out. Only consider jobs still capable of being split.
  // Run this phase even when the first phase stopped before spending its budget.
  const reducibleSpan = (f) => {
    const r = lpt(its[f], n[f], setup);
    return overhead + Math.max(0, ...r.est.filter((_, i) => r.bins[i].length > 1));
  };
  const reducible = Object.fromEntries(forms.map((f) => [f, reducibleSpan(f)]));
  for (; used < most; used++) {
    const open = forms.filter((f) => n[f] < its[f].length && reducible[f] > ceiling + 0.5);
    if (!open.length) break;
    const f = open.reduce((a, b) => (reducible[b] > reducible[a] ? b : a));
    n[f] += 1;
    reducible[f] = reducibleSpan(f);
  }
  return n;
}
const globMatch = (pattern, id) => (pattern.endsWith("*") ? id.startsWith(pattern.slice(0, -1)) : pattern === id);

/**
 * Isolated-cost seeds for heavy screens no capture has measured on a form (config heavy.unseen, a list of
 * { match: "id" | "prefix*", seconds: N } or { match, from: "screen" }; the first rule that prices the screen wins).
 * Without it such a cell costs the form's MEDIAN screen x heavy.unmeasured_scale (~3.6 s), while the new race-HUD
 * moments, garagelivery-* and lightingtuner-* take 20-270 s alone (run 50975506966): 31 unseen heavy screens were
 * planned at ~4 s a cell and 6 jobs ran out of time. And a failed run cannot measure them: merge.mjs --times-only
 * records only screens state/shot-times.json already knows. Only a screen with NO record on the form (no isolated
 * and no concurrent seconds) is seeded; a measurement always wins. `from`: that screen's isolated seconds on the
 * form, else its concurrent seconds x `isoScale` (a family member costs what its parent costs). Pure.
 * Returns a new { form: { id: seconds } } isolated map.
 */
export function seedUnseen({ ids, forms, heavy = () => false, isoSeconds = {}, formSeconds = {}, rules = [], isoScale = 1 }) {
  const out = Object.fromEntries(Object.entries(isoSeconds || {}).map(([f, m]) => [f, { ...m }]));
  if (!Array.isArray(rules) || !rules.length) return out;
  for (const f of forms) {
    const iso = (isoSeconds || {})[f] || {}, conc = (formSeconds || {})[f] || {};
    for (const id of ids) {
      if (!heavy(id) || Number.isFinite(iso[id]) || Number.isFinite(conc[id])) continue;
      for (const r of rules) {
        if (!r || typeof r.match !== "string" || !globMatch(r.match, id)) continue;
        const s = Number.isFinite(r.seconds) ? r.seconds
          : typeof r.from === "string" ? (Number.isFinite(iso[r.from]) ? iso[r.from] : Number.isFinite(conc[r.from]) ? Math.round(conc[r.from] * isoScale * 10) / 10 : NaN)
          : NaN;
        if (Number.isFinite(s) && s >= 0) { (out[f] ||= {})[id] = s; break; }
      }
    }
  }
  return out;
}

/** The planned job ceiling in seconds: config batch.max_timeout_share (default 0.5) of SHOOT_TIMEOUT minutes
 *  (default 15). Estimates run low: run 50592754504 planned every desktop job at ~506 s and they took 294-916+ s
 *  (desktop b5 cancelled at 15 min), so a job planned at half the timeout still fits when it runs ~1.8x its estimate. */
export function jobCeiling(batch = {}, shootTimeoutMin = null) {
  const min = Number(shootTimeoutMin) > 0 ? Number(shootTimeoutMin) : 15;
  const share = batch.max_timeout_share ?? 0.5;
  return share > 0 ? share * min * 60 : Infinity;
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
 * form, both profiles. `heavy` ((id) => bool, heavy.mjs heavyRule), `profiles` ({ form: [profile] }), `isoSeconds`
 * ({ form: { id: isolated seconds } }, shot-times.mjs isoFormSecondsOf), `setup` (seconds per heavy viewport run in a
 * job): a heavy screen is planned per cell (heavy lane) and its cells go out as the job's `heavy` ("id@profile,...").
 */
export function buildMatrix({ shoot, hud, forms, size = DEFAULT_BATCH, seconds = {}, formSeconds = {}, hudProfiles = null,
  budget = null, target = 0, overhead = 0, heavy = null, profiles = {}, isoSeconds = {}, isoScale = 1, setup = 0, ceiling = Infinity, lanes = {}, extra = null, solo = {} }) {
  if (!(size >= 1)) throw new Error(`batch size must be >= 1, got ${size}`);
  const hudJobs = (form) => (hud && hudProfiles ? (hudProfiles[form] || []).map((p) => ({ form, batch: `hud-${p}`, screens: HUD, profiles: p })) : []);
  const per = Math.ceil(shoot.length / size);
  const nHud = forms.reduce((a, f) => a + (hud ? (hudProfiles ? hudJobs(f).length : 1) : 0), 0);
  const cost = Object.fromEntries(forms.map((f) => [f, costs(shoot, (formSeconds || {})[f] || {}, seconds)]));
  const timed = shoot.length && forms.length && forms.every((f) => cost[f]);
  const jobs = Math.max(forms.length, (budget ?? per * forms.length + nHud) - nHud);
  // Heavy lane (heavy.mjs): with times, a heavy screen's cells are items of their own (planned per cell);
  // without, batches stay screen lists and capture.mjs puts a heavy screen's every cell in its lane.
  const items = timed ? Object.fromEntries(forms.map((f) => [f, formItems(shoot, cost[f], { heavy: heavy || (() => false), profiles: profiles[f] || [], iso: (isoSeconds || {})[f] || {}, isoScale, lanes: lanes[f] || [], solo: solo[f] || [] })])) : null;
  // without times: a batch's lane cells are its screens the lane profile wants (capture.mjs's own default, made explicit)
  const countLane = (f, ids) => (lanes[f] || []).flatMap((l) => ids.filter((id) => !(heavy && heavy(id)) && l.wants(id)).map((id) => laneKey(id, l.profile)));
  const count = timed ? allocate({ ids: shoot, forms, items, budget: jobs, target, overhead, setup, ceiling, extra }) : Object.fromEntries(forms.map((f) => [f, per]));
  const plan = Object.fromEntries(forms.map((f) => {
    if (!timed) { const b = balance(shoot, per, {}); return [f, { ...b, heavy: [], lane: b.batches.map((ids) => countLane(f, ids)) }]; }
    const r = lpt(items[f], count[f], setup);
    return [f, { batches: r.bins.map((b) => [...new Set(b.filter((x) => !x.lane).map((x) => x.id))]),
      heavy: r.bins.map((b) => b.filter((x) => x.p && !x.lane).map((x) => `${x.id}@${x.p}`)),
      lane: r.bins.map((b) => b.filter((x) => x.lane).map((x) => laneKey(x.id, x.p))), est: r.est }];
  }));
  const include = forms.flatMap((form) => {
    // `lane` is always set on a form with lane profiles ("none": this job shoots no lane cell), so capture.mjs never
    // falls back to its own default; `screens` "none": a job of lane cells only
    const batches = plan[form].batches.map((screens, i) => ({ form, batch: `b${i + 1}`, screens: screens.join(",") || "none",
      ...(plan[form].heavy[i]?.length ? { heavy: plan[form].heavy[i].join(",") } : {}),
      ...((lanes[form] || []).length ? { lane: plan[form].lane[i]?.join(",") || "none" } : {}) }));
    if (hud && !hudProfiles) batches.push({ form, batch: "hud", screens: HUD });
    const out = [...batches, ...hudJobs(form)];
    return out.length ? out : [{ form, batch: "none", screens: "none" }];
  });
  const est = timed ? Object.fromEntries(forms.map((f) => [f, plan[f].est])) : null;
  return { matrix: { include }, parts: include.map((j) => `${j.form}-${j.batch}`), shoot, hud,
    batches: forms.reduce((a, f) => a + plan[f].batches.length, 0),
    per_form: Object.fromEntries(forms.map((f) => [f, plan[f].batches.length])),
    heavy_cells: timed ? Object.fromEntries(forms.map((f) => [f, items[f].filter((x) => x.p && !x.lane).length])) : null,
    lane_cells: Object.fromEntries(forms.map((f) => [f, plan[f].lane.reduce((n, l) => n + l.length, 0)])),
    balance: timed ? "time" : "count", est_seconds: est,
    est_makespan: est ? Math.round(overhead + Math.max(...Object.values(est).flat())) : null };
}

/** Profiles per form ({ form: [profile] }) in config cell order: a heavy screen's cells (lane profiles never shoot one). */
export function formProfiles(cfg) {
  const lane = new Set(Object.values(formLaneProfiles(cfg)).flat().map((l) => l.profile));
  const out = {};
  for (const c of cfg.cells) if (!lane.has(c.profile)) (out[c.form] ||= []).includes(c.profile) || out[c.form].push(c.profile);
  return out;
}

/** config batch.solo_heavy (["bryce/desktop", ...]: profile/form) as { form: [profile] }. */
export function soloProfiles(batch = {}) {
  const out = {};
  for (const cell of batch.solo_heavy || []) {
    const [profile, form] = String(cell).split("/");
    if (profile && form) (out[form] ||= []).push(profile);
  }
  return out;
}

/** What capture.mjs --plan would shoot, judged exactly as capture.mjs judges it. */
export function selection({ cfg, plan, prev, exists = fs.existsSync }) {
  const catalog = cfg.screens === "all" ? (plan?.catalog || []) : cfg.screens.filter((s) => s !== HUD);
  if (!catalog.length) throw new Error("no catalog: plan.json has no `catalog` (unreadable plan?)");
  const sel = selectScreens({ catalog, plan, prev, forms: pairForms(cfg.cells), variants: formLaneProfiles(cfg), heavy: heavyRule(cfg), exists });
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
  let seconds = {}, formSeconds = {}, isoSeconds = {};
  try {
    const doc = JSON.parse(fs.readFileSync(o["shot-times"], "utf8"));
    seconds = secondsOf(doc);
    // config batch.seed_forms: a form not measured yet (the iPad forms) costs its nearest form's seconds x scale
    formSeconds = seedForms(formSecondsOf(doc), cfg.batch?.seed_forms);
    isoSeconds = seedForms(isoFormSecondsOf(doc), cfg.batch?.seed_forms);
    // config heavy.unseen: a heavy screen no capture has measured on a form costs a realistic seed, not the median
    isoSeconds = seedUnseen({ ids: sel.shoot, forms: forms(cfg), heavy: heavyRule(cfg), isoSeconds, formSeconds,
      rules: cfg.heavy?.unseen, isoScale: cfg.heavy?.unmeasured_scale ?? 1 });
  } catch (e) { console.error(`batches: no shot times (${e.code || e.message}); balancing by count`); }
  const b = cfg.batch || {};
  const out = { ...buildMatrix({ ...sel, forms: forms(cfg), size: b.screens ?? DEFAULT_BATCH, seconds, formSeconds, hudProfiles: hudProfiles(cfg),
    budget: b.max_jobs ?? null, target: b.target_seconds ?? 0, overhead: b.overhead_seconds ?? 0,
    heavy: heavyRule(cfg), profiles: formProfiles(cfg), isoSeconds, isoScale: cfg.heavy?.unmeasured_scale ?? 1,
    setup: cfg.heavy?.setup_seconds ?? BOOT_S, ceiling: jobCeiling(b, process.env.SHOOT_TIMEOUT), lanes: formLaneProfiles(cfg), extra: b.max_extra_jobs ?? null, solo: soloProfiles(b) }), fallback: used.fallback };
  console.error(`batches: ${out.shoot.length} screen(s)${out.hud ? " + race HUD" : ""} -> ` +
    `${Object.entries(out.per_form).map(([f, n]) => `${f} ${n}`).join(", ")} batch(es) = ${out.parts.length} shoot job(s), balanced by ${out.balance}` +
    (out.heavy_cells ? `; heavy lane cells ${Object.entries(out.heavy_cells).map(([f, n]) => `${f} ${n}`).join(", ")}` : "") +
    (Object.values(out.lane_cells).some(Boolean) ? `; lane-profile cells ${Object.entries(out.lane_cells).filter(([, n]) => n).map(([f, n]) => `${f} ${n}`).join(", ")}` : "") +
    (out.est_seconds ? ` (est. ${Object.entries(out.est_seconds).map(([f, e]) => `${f} ${e.join("/")}`).join("; ")} s; slowest job ~${out.est_makespan} s)` : ""));
  const ceiling = jobCeiling(b, process.env.SHOOT_TIMEOUT);
  if (out.est_makespan != null && out.est_makespan > ceiling) {
    console.error(`::warning title=Shoot job over its planned share::slowest job est. ~${out.est_makespan} s > ${Math.round(ceiling)} s `
      + `(batch.max_timeout_share of SHOOT_TIMEOUT); one item alone fills it, or the job cap was reached`);
  }
  process.stdout.write(JSON.stringify(out) + "\n");
  return 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exit(main(process.argv.slice(2)));
}
