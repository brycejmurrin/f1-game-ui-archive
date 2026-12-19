#!/usr/bin/env node
// batches.mjs — split a capture plan into shoot jobs: form x screen batch (#57).
//
//   node scripts/capture/batches.mjs --plan plan.json [--config config/capture.json]
//        [--site site] [--state state/last-capture.json]
//
// Prints { matrix: { include: [{ form, batch, screens }] }, parts: ["<form>-<batch>", ...],
//          shoot: [screen ids], hud: bool, batches: N, fallback: null | reason } on stdout.
//
// The screens to shoot come from capture.mjs's own selection (selectScreens/selectHud over the
// plan's catalog and main's previous snapshot), so a screen re-shot for lack of previous images
// gets a batch too. They are chunked into batches of at most config `batch.screens` (default 12)
// of near-equal size; the race HUD ("hudmock") is a batch of its own. Every form gets the same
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

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
export const DEFAULT_BATCH = 12;

/** `ids` in ceil(n/size) consecutive chunks whose sizes differ by at most one. */
export function chunk(ids, size) {
  if (!(size >= 1)) throw new Error(`batch size must be >= 1, got ${size}`);
  const n = Math.ceil(ids.length / size);
  const out = [];
  for (let i = 0, at = 0; i < n; i++) {
    const len = Math.floor(ids.length / n) + (i < ids.length % n ? 1 : 0);
    out.push(ids.slice(at, at + len));
    at += len;
  }
  return out;
}

/** The matrix for a selection: { shoot: [ids], hud: bool } x forms. Pure. */
export function buildMatrix({ shoot, hud, forms, size = DEFAULT_BATCH }) {
  const batches = chunk(shoot, size).map((screens, i) => ({ batch: `b${i + 1}`, screens }));
  if (hud) batches.push({ batch: "hud", screens: [HUD] });
  if (!batches.length) batches.push({ batch: "none", screens: ["none"] });
  const include = forms.flatMap((form) => batches.map((b) => ({ form, batch: b.batch, screens: b.screens.join(",") })));
  return { matrix: { include }, parts: include.map((j) => `${j.form}-${j.batch}`), shoot, hud, batches: batches.length };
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
  const o = { config: path.join(ROOT, "config/capture.json"), site: path.join(ROOT, "site"), state: path.join(ROOT, "state/last-capture.json") };
  for (let i = 0; i < argv.length; i++) {
    const k = argv[i].replace(/^--/, "");
    if (["plan", "config", "site", "state"].includes(k)) o[k] = argv[++i];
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
  const out = { ...buildMatrix({ ...sel, forms: forms(cfg), size: cfg.batch?.screens ?? DEFAULT_BATCH }), fallback: used.fallback };
  console.error(`batches: ${out.shoot.length} screen(s)${out.hud ? " + race HUD" : ""} -> ${out.batches} batch(es) x ${forms(cfg).length} form(s) = ${out.parts.length} shoot job(s)`);
  process.stdout.write(JSON.stringify(out) + "\n");
  return 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exit(main(process.argv.slice(2)));
}
