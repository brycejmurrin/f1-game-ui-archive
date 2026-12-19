#!/usr/bin/env node
// merge.mjs — join the shoot jobs' capture.mjs outputs into one capture dir for publish.py (#40, #57).
//
//   node scripts/capture/merge.mjs --out capture [--expect landscape-b1,...] parts/capture-part-*
//   node scripts/capture/merge.mjs --out capture --allow-partial parts/*   (failure report)
//   node scripts/capture/merge.mjs --retry-list PART          (screens a shoot job re-shoots once)
//   node scripts/capture/merge.mjs --retry-into PART RETRY    (fold that re-shoot into PART)
//
// The capture workflow shoots form x screen batch (batches.mjs) in jobs of their own with
// `capture.mjs --plan plan.json --forms <form> --screens <batch>`. Each part is a capture.mjs
// --out dir named capture-part-<form>-<batch>: capture.json, ui-flow-map.json,
// images/<profile>/<form>/*.png, and optionally steps.json (the job's toJSON(steps), for the
// failure comment). Writes <out>/capture.json, <out>/ui-flow-map.json, <out>/images/** and
// <out>/steps.json. Exits 2 when a part is missing (or one of --expect is), the parts disagree
// on the SHA or the selection, or a form's parts did not shoot the whole selection, unless
// --allow-partial.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HUD = "hudmock";
const isHud = (screen) => screen === HUD || String(screen).startsWith(`${HUD}-`);
/** capture-part-<form>-<batch> -> { form, part: "<form>-<batch>" }. */
export function partName(dir) {
  const part = path.basename(dir).replace(/^capture-part-/, "");
  return { part, form: part.split("-")[0] };
}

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
    // Every batch of a form lists that form's cells: one entry per cell.
    cells: [...new Map(parts.flatMap((p) => p.cells || []).map((c) => [JSON.stringify(c), c])).values()],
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
    parts: Object.fromEntries(parts.map((p, i) => [p._part || p._form || String(i), { seconds: p.seconds || 0, hud_seconds: p.hud?.seconds ?? null, shots: p.shots || 0 }])),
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

/**
 * Screens of the selection that some form's parts did not shoot (batches.mjs must give every
 * planned screen a batch in every form). [] when complete or without a plan.
 */
export function unshot(parts) {
  const sel = mergeSelection(parts.map((p) => p.selection ?? null));
  if (!sel) return [];
  const byForm = new Map();
  for (const p of parts) {
    const f = byForm.get(p._form) || { screens: new Set(), hud: false };
    for (const s of p.screens || []) f.screens.add(s);
    if (p.hud) f.hud = true;
    byForm.set(p._form, f);
  }
  const out = [];
  for (const [form, f] of byForm) {
    for (const s of sel.shot || []) if (isHud(s) ? !f.hud : !f.screens.has(s)) out.push(`${form}/${s}`);
  }
  return out;
}

/**
 * Which screens a shoot job re-shoots once (#57): the gallery screens with a skipped cell (all of
 * the part's screens when layout-audit failed without naming one) plus the HUD when any HUD cell
 * was skipped or hud-mock exited non-zero. [] when the part is complete.
 */
export function retryScreens(cap) {
  const gallery = new Set(), skipped = cap.skipped || [];
  let hud = Object.values(cap.hud?.exits || {}).some((c) => c !== 0);
  for (const s of skipped) { if (isHud(s.screen)) hud = true; else if (s.screen) gallery.add(s.screen); }
  if ((cap.layout_audit_exit ?? 0) !== 0 && !gallery.size) for (const s of cap.screens || []) gallery.add(s);
  return [...gallery, ...(hud ? [HUD] : [])];
}

/** `base` with the re-shoot `retry` folded in: retried screens' results replace the base's. */
export function applyRetry(base, retry) {
  const again = new Set(retry.screens || []);
  const hudAgain = !!retry.hud;
  const retried = (s) => (isHud(s.screen) ? hudAgain : again.has(s.screen));
  const cells = (base.cells || []).length;
  const baseSkippedAgain = (base.skipped || []).filter((s) => !isHud(s.screen) && again.has(s.screen)).length;
  const baseShotsAgain = cells * again.size - baseSkippedAgain + (hudAgain ? base.hud?.shots ?? 0 : 0);
  const gallerySkippedLeft = (base.skipped || []).some((s) => !isHud(s.screen) && !again.has(s.screen) && s.screen);
  return {
    ...base,
    shots: (base.shots || 0) - baseShotsAgain + (retry.shots || 0),
    skipped: [...(base.skipped || []).filter((s) => !retried(s)), ...(retry.skipped || [])],
    // The re-shoot covers every screen layout-audit failed on, unless gallery skips remain unretried.
    layout_audit_exit: again.size && !gallerySkippedLeft ? retry.layout_audit_exit ?? 0 : base.layout_audit_exit ?? 0,
    hud: hudAgain ? retry.hud : base.hud,
    seconds: (base.seconds || 0) + (retry.seconds || 0),
    retried: [...again, ...(hudAgain ? [HUD] : [])],
  };
}

/** Problems that make a part unpublishable (exit codes, skips, a gallery shot count that does not add up). */
export function partProblems(cap) {
  const out = [];
  if ((cap.layout_audit_exit ?? 0) !== 0) out.push(`layout-audit exit ${cap.layout_audit_exit}`);
  for (const [k, c] of Object.entries(cap.hud?.exits || {})) if (c !== 0) out.push(`hud-mock ${k} exit ${c}`);
  if ((cap.skipped || []).length) out.push(`${cap.skipped.length} cell(s) skipped: ${cap.skipped.map((s) => `${s.screen}@${s.profile}/${s.form}`).join(", ")}`);
  const gallery = (cap.shots || 0) - (cap.hud?.shots ?? 0);
  const want = (cap.cells || []).length * (cap.screens || []).length - (cap.skipped || []).filter((s) => !isHud(s.screen)).length;
  if (gallery !== want) out.push(`${gallery} gallery shots, expected ${want}`);
  return out;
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

function copyOver(src, dst) {
  if (!fs.existsSync(src)) return;
  for (const e of fs.readdirSync(src, { withFileTypes: true })) {
    const s = path.join(src, e.name), d = path.join(dst, e.name);
    if (e.isDirectory()) copyOver(s, d);
    else { fs.mkdirSync(dst, { recursive: true }); fs.copyFileSync(s, d); }
  }
}

function main(argv) {
  if (argv[0] === "--retry-list") {
    const cap = readJson(path.join(argv[1], "capture.json"));
    console.log(cap ? retryScreens(cap).join(",") : "");
    return 0;
  }
  if (argv[0] === "--retry-into") {
    const [, dir, rdir] = argv;
    const base = readJson(path.join(dir, "capture.json")), retry = readJson(path.join(rdir, "capture.json"));
    if (!base || !retry) { console.error(`merge: no capture.json in ${!base ? dir : rdir}`); return 2; }
    if (retry.sha !== base.sha) { console.error("merge: retry is for another SHA"); return 2; }
    copyOver(path.join(rdir, "images"), path.join(dir, "images"));
    const merged = applyRetry(base, retry);
    fs.writeFileSync(path.join(dir, "capture.json"), JSON.stringify(merged, null, 1));
    const bad = partProblems(merged);
    console.error(`retry of ${merged.retried.join(", ")}: ${bad.length ? `still partial: ${bad.join("; ")}` : "complete"}`);
    return bad.length ? 6 : 0;
  }
  let out = null, allowPartial = false, timeout = null, expect = null;
  const dirs = [];
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--out") out = argv[++i];
    else if (argv[i] === "--allow-partial") allowPartial = true;
    else if (argv[i] === "--timeout-minutes") timeout = Number(argv[++i]);
    else if (argv[i] === "--expect") expect = argv[++i].split(",").filter(Boolean);
    else dirs.push(argv[i]);
  }
  if (!out || !dirs.length) { console.error("usage: merge.mjs --out DIR [--allow-partial] [--timeout-minutes N] PART..."); return 2; }
  const parts = [], flows = [], steps = [], missing = [];
  const have = new Set(dirs.map((d) => partName(d).part));
  for (const p of expect || []) if (!have.has(p)) missing.push(`capture-part-${p}`);
  for (const d of dirs) {
    const { part, form } = partName(d);
    steps.push(readJson(path.join(d, "steps.json")));
    const cap = readJson(path.join(d, "capture.json"));
    if (!cap) { missing.push(d); continue; }
    parts.push({ ...cap, _form: form, _part: part, hud: cap.hud && { ...cap.hud, _form: form } });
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
  const gaps = unshot(parts);
  if (gaps.length && !allowPartial) { console.error(`merge: the parts did not shoot ${gaps.join(", ")} (a batch is missing)`); return 2; }
  delete summary._form;
  delete summary._part;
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
