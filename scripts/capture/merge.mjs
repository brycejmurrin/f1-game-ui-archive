#!/usr/bin/env node
// merge.mjs — join per-form capture.mjs outputs into one capture dir for publish.py (#40).
//
//   node scripts/capture/merge.mjs --out capture parts/landscape parts/desktop parts/portrait
//   node scripts/capture/merge.mjs --out capture --allow-partial parts/*   (failure report)
//
// The capture workflow shoots each form (landscape, desktop, portrait) in its own job with
// `capture.mjs --forms <form>`, so each job fits well inside its timeout. Each part is a
// capture.mjs --out dir: capture.json, ui-flow-map.json, images/<profile>/<form>/*.png, and
// optionally steps.json (the job's toJSON(steps), for the failure comment).
// Writes <out>/capture.json, <out>/ui-flow-map.json, <out>/images/** and <out>/steps.json.
// Exits 2 when a part is missing or the parts disagree on the SHA, unless --allow-partial.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

/** One capture.json from several. Throws when the parts are not one capture of one SHA. */
export function mergeSummaries(parts) {
  if (!parts.length) throw new Error("no parts to merge");
  const shas = [...new Set(parts.map((p) => p.sha))];
  if (shas.length !== 1) throw new Error(`parts disagree on the SHA: ${shas.join(", ")}`);
  const [first] = parts;
  const screens = [...new Set(parts.flatMap((p) => p.screens || []))];
  const exits = parts.map((p) => p.layout_audit_exit ?? 0);
  const huds = parts.map((p) => p.hud).filter(Boolean);
  return {
    ...first,
    screens,
    cells: parts.flatMap((p) => p.cells || []),
    shots: parts.reduce((n, p) => n + (p.shots || 0), 0),
    skipped: parts.flatMap((p) => p.skipped || []),
    // Non-zero wins: any failed part makes the whole capture partial.
    layout_audit_exit: exits.find((c) => c !== 0) ?? 0,
    // Parts run in parallel, so the wall time is the slowest part.
    seconds: Math.max(...parts.map((p) => p.seconds || 0)),
    hud: huds.length ? {
      exits: Object.assign({}, ...huds.map((h) => prefixKeys(h.exits || {}, h._form))),
      seconds: Math.max(...huds.map((h) => h.seconds || 0)),
      shots: huds.reduce((n, h) => n + (h.shots || 0), 0),
      page_errors: huds.flatMap((h) => h.page_errors || []),
    } : null,
    catalog: [...new Set(parts.flatMap((p) => p.catalog || []))],
    started_at: parts.map((p) => p.started_at).filter(Boolean).sort()[0] ?? first.started_at,
    selection: mergeSelection(parts.map((p) => p.selection ?? null)),
    parts: Object.fromEntries(parts.map((p, i) => [p._form || String(i), { seconds: p.seconds || 0, hud_seconds: p.hud?.seconds ?? null, shots: p.shots || 0 }])),
  };
}

/**
 * One capture.mjs --plan selection from several parts. capture.mjs judges reuse over every
 * configured form, so the parts of one run agree on mode, reuse source and reused screens; they
 * differ only in what each shot. Throws when they disagree: publish.py would carry a reused
 * screen's pairs over a form that shot it fresh.
 */
export function mergeSelection(sels) {
  if (sels.every((s) => !s)) return null;
  if (sels.some((s) => !s)) throw new Error("some parts ran with --plan and some without");
  const key = (s) => JSON.stringify([s.mode, s.pt_day, s.plan_mode, s.reuse_from, [...(s.reused || [])].sort()]);
  const keys = new Set(sels.map(key));
  if (keys.size !== 1) throw new Error(`parts disagree on the re-capture selection: ${[...keys].join(" vs ")}`);
  return {
    ...sels[0],
    shot: [...new Set(sels.flatMap((s) => s.shot || []))],
    fallback: Object.assign({}, ...sels.map((s) => s.fallback || {})),
  };
}

// hud.exits is keyed by profile; two forms both run profile `default`, so key by form too.
function prefixKeys(obj, form) {
  return form ? Object.fromEntries(Object.entries(obj).map(([k, v]) => [`${form}/${k}`, v])) : obj;
}

/** One ui-flow-map.json from several: nodes unioned by id (first wins), edges unioned. */
export function mergeFlows(flows) {
  const nodes = new Map(), edges = new Map();
  for (const f of flows) {
    for (const n of f.nodes || []) if (!nodes.has(n.id)) nodes.set(n.id, n);
    for (const e of f.edges || []) edges.set(JSON.stringify(e), e);
  }
  return { ...(flows[0] || {}), nodes: [...nodes.values()], edges: [...edges.values()] };
}

/** toJSON(steps) of several jobs -> one map: a step failed if it failed in any part. */
export function mergeSteps(list) {
  const rank = { failure: 3, cancelled: 2, success: 1, skipped: 0 };
  const out = {};
  for (const steps of list) {
    for (const [id, s] of Object.entries(steps || {})) {
      if (!out[id] || (rank[s.outcome] ?? 0) > (rank[out[id].outcome] ?? 0)) out[id] = { outcome: s.outcome, conclusion: s.conclusion };
    }
  }
  return out;
}

/** Budget guard (#40): parts whose capture took more than `ratio` of the job timeout. */
export function overBudget(summary, timeoutMinutes, ratio = 0.7) {
  return Object.entries(summary.parts || {})
    .filter(([, p]) => p.seconds + (p.hud_seconds || 0) > ratio * timeoutMinutes * 60)
    .map(([form, p]) => `${form}: ${p.seconds + (p.hud_seconds || 0)}s of a ${timeoutMinutes}-min job`);
}

function readJson(file) {
  try { return JSON.parse(fs.readFileSync(file, "utf8")); } catch { return null; }
}

function copyTree(src, dst) {
  if (!fs.existsSync(src)) return 0;
  let n = 0;
  for (const e of fs.readdirSync(src, { withFileTypes: true })) {
    const s = path.join(src, e.name), d = path.join(dst, e.name);
    if (e.isDirectory()) n += copyTree(s, d);
    else {
      if (fs.existsSync(d)) throw new Error(`two parts wrote ${d}`);
      fs.mkdirSync(dst, { recursive: true });
      fs.copyFileSync(s, d);
      n++;
    }
  }
  return n;
}

function main(argv) {
  let out = null, allowPartial = false, timeout = null;
  const dirs = [];
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--out") out = argv[++i];
    else if (argv[i] === "--allow-partial") allowPartial = true;
    else if (argv[i] === "--timeout-minutes") timeout = Number(argv[++i]);
    else dirs.push(argv[i]);
  }
  if (!out || !dirs.length) { console.error("usage: merge.mjs --out DIR [--allow-partial] [--timeout-minutes N] PART..."); return 2; }
  const parts = [], flows = [], steps = [], missing = [];
  for (const d of dirs) {
    const form = path.basename(d).replace(/^capture-part-/, "");
    steps.push(readJson(path.join(d, "steps.json")));
    const cap = readJson(path.join(d, "capture.json"));
    if (!cap) { missing.push(d); continue; }
    parts.push({ ...cap, _form: form, hud: cap.hud && { ...cap.hud, _form: form } });
    const flow = readJson(path.join(d, "ui-flow-map.json"));
    if (flow) flows.push(flow);
  }
  if (missing.length && !allowPartial) { console.error(`merge: no capture.json in ${missing.join(", ")}`); return 2; }
  fs.mkdirSync(out, { recursive: true });
  fs.writeFileSync(path.join(out, "steps.json"), JSON.stringify(mergeSteps(steps), null, 1));
  if (!parts.length) { console.error("merge: no part has a capture.json"); return allowPartial ? 0 : 2; }
  let summary;
  try { summary = mergeSummaries(parts); } catch (e) { console.error(`merge: ${e.message}`); return 2; }
  if (missing.length) summary.skipped.push(...missing.map((d) => ({ part: path.basename(d), reason: "no capture.json (job failed early)" })));
  delete summary._form;
  let images = 0;
  for (const d of dirs) images += copyTree(path.join(d, "images"), path.join(out, "images"));
  fs.writeFileSync(path.join(out, "capture.json"), JSON.stringify(summary, null, 1));
  fs.writeFileSync(path.join(out, "ui-flow-map.json"), JSON.stringify(mergeFlows(flows), null, 1));
  console.error(`merged ${parts.length} part(s): ${summary.shots} shots, ${images} images, ${summary.skipped.length} skipped, slowest part ${summary.seconds}s`);
  if (timeout) for (const w of overBudget(summary, timeout)) console.log(`::warning title=Capture near its timeout::${w} (over 70%; split further or raise the timeout)`);
  return 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exit(main(process.argv.slice(2)));
}
