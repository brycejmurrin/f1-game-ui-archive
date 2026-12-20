#!/usr/bin/env node
// merge.mjs — join the shoot jobs' capture.mjs outputs into one capture dir for publish.py (#40, #57).
//
//   node scripts/capture/merge.mjs --out capture [--expect landscape-b1,...] parts/capture-part-*
//   node scripts/capture/merge.mjs --out capture --allow-partial parts/*   (failure report)
//
// The capture workflow shoots form x screen batch (batches.mjs) in jobs of their own with
// `capture.mjs --plan plan.json --forms <form> --screens <batch>`. Each part is a capture.mjs
// --out dir named capture-part-<form>-<batch>: capture.json, ui-flow-map.json,
// images/<profile>/<form>/*.png, dom/<profile>/<form>/*.json (dom.mjs outlines), lint.json, and optionally steps.json (the job's toJSON(steps), for the
// failure comment). Writes <out>/capture.json, <out>/ui-flow-map.json, <out>/images/** and
// <out>/steps.json, plus <out>/shot-times.json: --shot-times (default state/shot-times.json)
// updated with this run's per-screen seconds (shot-times.mjs), which publish.py commits as the
// next run's batch balance (batches.mjs). Exits 2 when a part is missing (or one of --expect is), the parts disagree
// on the SHA or the selection, or a form's parts did not shoot the whole selection, unless
// --allow-partial.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { mergeExtra } from "./extra-screens.mjs";
import { mergeParts, formParts, updateState } from "./shot-times.mjs";
import { hudProfiles } from "./batches.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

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
    extra_screens: mergeExtra(parts.map((p) => p.extra_screens ?? null)),
    // Per screen: the slowest form's seconds (shot-times.mjs), for time-balanced batches.
    screen_seconds: mergeParts(parts.map((p) => p.screen_seconds)),
    // Per form (the forms' costs differ ~2x on 3D screens): what batches.mjs balances each form's jobs on.
    form_seconds: formParts(parts),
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
/** What the selection wanted but no part shot, as "<form>/<screen>" (HUD: "<form>/hudmock(<profile>)"; a cell the
 *  heavy lane left to another part that never shot it: "<form>/<screen>(<profile>)", judged when every part of
 *  the form records `covered`, capture.mjs).
 *  hudProfiles ({ form: [profile] }, batches.mjs hudProfiles): the HUD is split per profile (#77), so each
 *  of a form's HUD profiles must have run in some part of that form; without it any HUD run in the form counts. */
export function unshot(parts, hudProfiles = null) {
  const sel = mergeSelection(parts.map((p) => p.selection ?? null));
  if (!sel) return [];
  const byForm = new Map();
  for (const p of parts) {
    const f = byForm.get(p._form) || { screens: new Set(), hud: false, hudRan: new Set(), cells: new Set(), profiles: new Set(), percell: true };
    for (const s of p.screens || []) f.screens.add(s);
    // heavy lane (heavy.mjs): a part may shoot a screen in only some of its cells; `covered` says which
    for (const c of p.cells || []) f.profiles.add(c.profile);
    if (p.covered) { for (const [s, profs] of Object.entries(p.covered)) for (const pr of profs) f.cells.add(`${s}\0${pr}`); }
    else f.percell = false;
    if (p.hud) { f.hud = true; for (const k of Object.keys(p.hud.exits || {})) f.hudRan.add(k); }
    byForm.set(p._form, f);
  }
  const out = [];
  for (const [form, f] of byForm) {
    for (const s of sel.shot || []) {
      if (!isHud(s)) {
        if (!f.screens.has(s)) out.push(`${form}/${s}`);
        else if (f.percell) for (const pr of f.profiles) if (!f.cells.has(`${s}\0${pr}`)) out.push(`${form}/${s}(${pr})`);
        continue;
      }
      if (!hudProfiles) { if (!f.hud) out.push(`${form}/${s}`); continue; }
      for (const prof of hudProfiles[form] || []) if (!f.hudRan.has(prof)) out.push(`${form}/${s}(${prof})`);
    }
  }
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

/**
 * One lint.json (capture.mjs, lint.mjs buildLint) from the parts' lint.json files: cells concatenated,
 * counts summed. unlinted: parts that shot cells but wrote no lint.json ({ part, shots, reason }); their
 * shots count as cells without lint, so the total is never silently short (#76).
 */
export function mergeLint(docs, unlinted = []) {
  const ds = docs.filter(Boolean);
  if (!ds.length) return null;
  const counts = { error: 0, warn: 0, info: 0 };
  for (const d of ds) for (const k of Object.keys(counts)) counts[k] += d.counts?.[k] || 0;
  const sum = (k) => ds.reduce((n, d) => n + (d[k] || 0), 0);
  const lost = unlinted.reduce((n, u) => n + (u.shots || 0), 0);
  return { ...ds[0], counts, shots: sum("shots") + lost, cells_without_lint: sum("cells_without_lint") + lost,
    not_linted: [...ds.flatMap((d) => d.not_linted || []), ...unlinted.filter((u) => u.shots).map((u) => ({ part: u.part, cells: u.shots, reason: u.reason }))],
    below_house_floor: sum("below_house_floor"), cells: ds.flatMap((d) => d.cells || []) };
}

/** One capture.json `dom` block from the parts' (fileDom in capture.mjs). null when no part has one. */
export function mergeDom(blocks) {
  const bs = blocks.filter(Boolean);
  if (!bs.length) return null;
  return { version: bs[0].version, cells: bs.reduce((n, b) => n + (b.cells || 0), 0), bytes: bs.reduce((n, b) => n + (b.bytes || 0), 0),
    missing: bs.flatMap((b) => b.missing || []) };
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

/** Runs whose recorded parts state/shot-times.json remembers (newest last): enough to cover a run's re-runs. */
export const RECORDED_RUNS = 8;

/** The parts of `parts` not yet recorded for `runId` in `prev` (state/shot-times.json `runs`). A failed run's parts
 *  are recorded by the publish job's times-only mode; a later "Re-run failed jobs" that publishes merges those same
 *  parts again (their artifacts stay), and must not add their seconds to the history a second time. */
export function unrecordedParts(prev, parts, runId) {
  const seen = new Set(runId != null ? ((prev && prev.runs) || {})[String(runId)] || [] : []);
  return parts.filter((p) => !seen.has(p._part));
}

/** The next `runs` map: `runId`'s recorded parts plus `parts`, the newest RECORDED_RUNS runs kept. */
export function recordRuns(prevRuns, runId, parts) {
  if (runId == null) return prevRuns || {};
  const id = String(runId);
  const out = Object.entries(prevRuns || {}).filter(([k]) => k !== id);
  out.push([id, [...new Set([...((prevRuns || {})[id] || []), ...parts])].sort()]);
  return Object.fromEntries(out.slice(-RECORDED_RUNS));
}

/** The next state/shot-times.json: the recorded per-screen seconds updated with this run's. `form_seconds` must come
 *  from parts not yet recorded for `runId` (unrecordedParts); `recorded` names those parts. */
export function shotTimesDoc(prev, summary, { runId = null, recorded = [] } = {}) {
  return {
    _doc: "Per-screen shoot seconds (slowest viewport) from the latest captures that shot each screen; batches.mjs balances "
      + "each form's shoot jobs on them (LPT). forms.<form>.h: the last measurements on that form, page boot taken out "
      + "(shot-times.mjs BOOT_S); forms.<form>.s: their median; s: the slowest form. A legacy { s, boot } record has no "
      + "per-form data yet. runs: the parts recorded per capture run (never counted twice). Written by scripts/capture/merge.mjs, "
      + "committed by publish.py, or alone by the publish job's TIMES_ONLY mode after a failed run.",
    sha: summary.sha ?? (prev && prev.sha) ?? null,
    runs: recordRuns(prev && prev.runs, runId, recorded),
    screens: updateState(prev && prev.screens, summary.form_seconds || {}),
  };
}

/** state/shot-times.json text: one line per screen, so each capture's commit diffs screen by screen. */
export function formatShotTimes(doc) {
  const screens = Object.entries(doc.screens || {}).map(([id, v]) => `  ${JSON.stringify(id)}: ${JSON.stringify(v)}`);
  const runs = doc.runs && Object.keys(doc.runs).length ? ` "runs": ${JSON.stringify(doc.runs)},\n` : "";
  return `{\n "_doc": ${JSON.stringify(doc._doc)},\n "sha": ${JSON.stringify(doc.sha)},\n${runs} "screens": {\n${screens.join(",\n")}\n }\n}\n`;
}

/**
 * Times-only (publish job, shoot failed): the per-screen seconds of whatever parts a failed or partial run uploaded go
 * into state/shot-times.json (`timesState`, rewritten in place) and nothing else is written. The same median of the
 * last HISTORY measurements as a published capture (shot-times.mjs updateState), so one slow runner moves an
 * estimate at most halfway; a part without capture.json (cancelled before it wrote one) adds nothing, and a part
 * already recorded for this run (`runs`) is not added again. Returns 0 also when there is nothing to record.
 */
export function recordTimesOnly(dirs, { runId, timesState, log = console.error } = {}) {
  if (runId == null || !dirs.length) { log("usage: merge.mjs --times-only --run-id ID [--shot-times FILE] PART..."); return 2; }
  const prev = readJson(timesState);
  const parts = [];
  for (const d of dirs) {
    const { part, form } = partName(d);
    const cap = readJson(path.join(d, "capture.json"));
    if (cap && cap.screen_seconds && Object.keys(cap.screen_seconds).length) parts.push({ ...cap, _form: form, _part: part });
  }
  const shas = [...new Set(parts.map((p) => p.sha))];
  if (shas.length > 1) { log(`merge: parts disagree on the SHA: ${shas.join(", ")}; nothing recorded`); return 2; }
  const fresh = unrecordedParts(prev, parts, runId);
  if (!fresh.length) { log(`merge: times-only: no new part to record (${parts.length} with seconds, all recorded for run ${runId})`); return 0; }
  const doc = shotTimesDoc(prev, { sha: (prev && prev.sha) ?? null, form_seconds: formParts(fresh) }, { runId, recorded: fresh.map((p) => p._part) });
  fs.writeFileSync(timesState, formatShotTimes(doc));
  const n = fresh.reduce((k, p) => k + Object.keys(p.screen_seconds).length, 0);
  log(`merge: times-only: recorded ${n} screen time(s) from ${fresh.length} part(s) of run ${runId}: ${fresh.map((p) => p._part).join(", ")}`);
  return 0;
}

function main(argv) {
  let out = null, allowPartial = false, timesOnly = false, runId = null, timeout = null, expect = null, timesState = path.join(ROOT, "state/shot-times.json"), configPath = path.join(ROOT, "config/capture.json");
  const dirs = [];
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--out") out = argv[++i];
    else if (argv[i] === "--allow-partial") allowPartial = true;
    else if (argv[i] === "--times-only") timesOnly = true;
    else if (argv[i] === "--run-id") runId = argv[++i];
    else if (argv[i] === "--timeout-minutes") timeout = Number(argv[++i]);
    else if (argv[i] === "--shot-times") timesState = argv[++i];
    else if (argv[i] === "--config") configPath = argv[++i];
    else if (argv[i] === "--expect") expect = argv[++i].split(",").filter(Boolean);
    else dirs.push(argv[i]);
  }
  if (timesOnly) return recordTimesOnly(dirs, { runId, timesState });
  if (!out || !dirs.length) { console.error("usage: merge.mjs --out DIR [--allow-partial] [--timeout-minutes N] [--run-id ID] PART...\n"
    + "       merge.mjs --times-only --run-id ID [--shot-times FILE] PART..."); return 2; }
  const parts = [], flows = [], steps = [], lints = [], missing = [], unlinted = [];
  const have = new Set(dirs.map((d) => partName(d).part));
  for (const p of expect || []) if (!have.has(p)) missing.push(`capture-part-${p}`);
  for (const d of dirs) {
    const { part, form } = partName(d);
    steps.push(readJson(path.join(d, "steps.json")));
    const cap = readJson(path.join(d, "capture.json"));
    if (!cap) { missing.push(d); continue; }
    parts.push({ ...cap, _form: form, _part: part, hud: cap.hud && { ...cap.hud, _form: form } });
    const lint = readJson(path.join(d, "lint.json"));
    lints.push(lint);
    if (!lint && cap.shots) unlinted.push({ part, shots: cap.shots, reason: cap.lint?.off ? `lint off: ${[].concat(cap.lint.off).join("; ")}` : "no lint.json" });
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
  let hudProf = null;
  try { const cfg = JSON.parse(fs.readFileSync(configPath, "utf8")); if (cfg.hud) hudProf = hudProfiles(cfg); } catch { /* old behaviour */ }
  const gaps = unshot(parts, hudProf);
  if (gaps.length && !allowPartial) { console.error(`merge: the parts did not shoot ${gaps.join(", ")} (a batch is missing)`); return 2; }
  delete summary._form;
  delete summary._part;
  let images = 0;
  for (const d of dirs) images += copyTree(path.join(d, "images"), path.join(out, "images"));
  // DOM outlines (dom/<profile>/<form>/<screen>.json): same tree shape as images, one writer per file.
  for (const d of dirs) copyTree(path.join(d, "dom"), path.join(out, "dom"));
  const dom = mergeDom(parts.map((p) => p.dom));
  if (dom) summary.dom = dom; else delete summary.dom;
  fs.writeFileSync(path.join(out, "capture.json"), JSON.stringify(summary, null, 1));
  fs.writeFileSync(path.join(out, "ui-flow-map.json"), JSON.stringify(mergeFlows(flows), null, 1));
  if (!allowPartial && Object.keys(summary.screen_seconds).length) {
    const prev = readJson(timesState);
    // parts a times-only pass of this run already recorded (an earlier failed attempt) are not counted twice
    const fresh = unrecordedParts(prev, parts, runId);
    fs.writeFileSync(path.join(out, "shot-times.json"), formatShotTimes(shotTimesDoc(prev, { sha: summary.sha, form_seconds: formParts(fresh) },
      { runId, recorded: fresh.map((p) => p._part) })));
  }
  const lint = mergeLint(lints, unlinted);
  if (lint) fs.writeFileSync(path.join(out, "lint.json"), JSON.stringify(lint));
  console.error(`merged ${parts.length} part(s): ${summary.shots} shots, ${images} images, ${summary.skipped.length} skipped, slowest part ${summary.seconds}s`);
  if (timeout) for (const w of overBudget(summary, timeout)) console.log(`::warning title=Capture near its timeout::${w} (over 70%; split further or raise the timeout)`);
  return 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exit(main(process.argv.slice(2)));
}
