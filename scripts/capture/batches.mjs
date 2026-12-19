#!/usr/bin/env node
// batches.mjs — split a capture plan into shoot jobs: form x screen batch (#57).
//
//   node scripts/capture/batches.mjs --plan plan.json [--config config/capture.json]
//        [--site site] [--state state/last-capture.json]
//
// Prints { matrix: { include: [{ form, batch, screens }] }, parts: ["<form>-<batch>", ...],
//          shoot: [screen ids], hud: bool, batches: N } on stdout.
//
// The screens to shoot come from capture.mjs's own selection (selectScreens/selectHud over the
// plan's catalog and main's previous snapshot), so a screen re-shot for lack of previous images
// gets a batch too. They are chunked into batches of at most config `batch.screens` (default 12)
// of near-equal size; the race HUD ("hudmock") is a batch of its own. Every form gets the same
// batches. Each batch runs `capture.mjs --plan plan.json --forms <form> --screens <screens>`;
// merge.mjs then checks that the parts together shot the whole selection.
// When nothing is to be shot (everything reused), one "none" batch still runs so the parts carry
// the selection publish.py needs. Archive code only: nothing from f1-game is executed.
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
  try { plan = JSON.parse(fs.readFileSync(o.plan, "utf8")); } catch (e) { console.error(`unreadable plan ${o.plan} (${e.message})`); return 2; }
  const prev = previousSnapshot(o.site, o.state);
  const sel = selection({ cfg, plan, prev });
  const out = buildMatrix({ ...sel, forms: forms(cfg), size: cfg.batch?.screens ?? DEFAULT_BATCH });
  console.error(`batches: ${out.shoot.length} screen(s)${out.hud ? " + race HUD" : ""} -> ${out.batches} batch(es) x ${forms(cfg).length} form(s) = ${out.parts.length} shoot job(s)`);
  console.log(JSON.stringify(out));
  return 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exit(main(process.argv.slice(2)));
}
