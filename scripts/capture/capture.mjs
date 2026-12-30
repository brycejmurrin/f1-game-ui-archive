#!/usr/bin/env node
// capture.mjs — shoot the f1-game UI for the archive from an f1-game checkout (issue #5).
//
//   node scripts/capture/capture.mjs --f1-game ../f1-game --out capture/
//   node scripts/capture/capture.mjs --f1-game ../f1-game --out capture/ --screens title,settings
//   node scripts/capture/capture.mjs --f1-game ../f1-game --out capture/ --plan plan.json
//   node scripts/capture/capture.mjs --f1-game ../f1-game --contract-only
//
// f1-game's own tools/ui/layout-audit.mjs --gallery does the shooting (its screen
// catalog and open() routes are right for that SHA by definition); scripts/capture/hook.mjs
// is preloaded into it for determinism and the archive's extra viewports. This script:
//   1. checks the checkout still offers the tool contract in config/capture.json, and derives
//      the flow-map edges from its screen catalog's open() routes (flow-edges.mjs);
//   2. runs the gallery for the configured cells (profile x form -> viewport);
//   3. writes <out>/images/<profile>/<form>/<screen>.png, <out>/ui-flow-map.json (screen
//      labels/areas for build-compare-site.py) and <out>/capture.json (what ran, what skipped);
//   4. writes <out>/lint.json (per screen x cell UI lint, lint.mjs) unless config lint.enabled is false
//      or the checkout no longer offers tool_contract.lint (then lint is skipped, the capture is not);
//   5. writes <out>/dom/<profile>/<form>/<screen>.json, the trimmed DOM / a11y outline of each shot
//      (dom.mjs), unless config dom.enabled is false.
//
// Flags: --f1-game DIR (required)  --out DIR  --screens a,b|all  --config FILE
//   --sha SHA (default: checkout HEAD)  --jobs N  --forms landscape,desktop  --profiles default,bryce
//   --retry-skipped N (default 1): re-shoot skipped cells (and failed HUD runs) up to N passes, each cell alone
//   --heavy a@bryce,b (the planner's heavy cells; heavy.mjs): shot one viewport at a time (--jobs=1) after the
//     parallel gallery; a screen it names is shot only in the cells it names. Screens it does not name are heavy
//     by config `heavy` (all their cells in the lane) or light.  --no-heavy-lane: everything in the parallel gallery.
//   --lane a@light,b@light|none (the planner's lane-profile cells, config profiles `lane: true`, #129 W12): which screens
//     each lane profile (light) shoots in this job, each cell alone after the gallery like a heavy cell. Without --lane:
//     the job's screens that the profile's `screens` list names.
//   --contract-only (check and exit)  --no-hook (capture without determinism; for noise baselines)
//   --deadline EPOCH_S (or env CAPTURE_DEADLINE): the job's wall-clock limit (watchdog.mjs). No cell, heavy
//     viewport, retry pass or HUD retry starts after it, a gallery still running past it is killed, and the
//     capture ends as partial (exit 6) with capture.json written, instead of the job being cancelled.
//   --no-retry (= --retry-skipped 0; a cell still skipped after the retries fails the capture as partial)
//   --carry-forward (the capture workflow's shoot jobs; carry.mjs): when every cell still skipped after the retries
//     is a watchdog cut (config carry_forward), they move to capture.json `stale` and the capture exits 0;
//     publish.py carries them from the previous snapshot, marked stale, within the run-wide cap.
//   --plan FILE (plan.mjs output: shoot only its screens unless it is full; every other screen is
//     reused from the previous snapshot's site/assets/ images, or re-shot when they are missing)
//     with --screens: shoot only those of the plan's shots (one batch; "hudmock" = the race HUD)
//   --site DIR (default site/)  --state FILE (default state/last-capture.json): where the previous snapshot is
//   The race HUD (config "hud", scripts/capture/hud.mjs) runs with screens=all or the pseudo-screen "hudmock".
//   --extra FILE (default config/extra-screens.json) | --no-extra: archive recipe screens (extra-screens.mjs)
//     join the catalog; their skips are reported in capture.json extra_screens, never fatal.
//   An empty --screens captures nothing (exit 0, no output); everything is --screens all.
// Exit codes: 1 error  2 bad arguments (unknown --forms/--profiles, --sha != checkout HEAD)
//   3 f1-game tool contract changed (flags, exports, manifest keys)  4 no manifest
//   5 no shots  6 partial capture  7 layout-audit could not run (crash, missing deps, old Node)
import { spawnSync, spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { PREFIX as HUD, planHud, checkHudContract, runHud, screenId, raceHudConfig } from "./hud.mjs";
import { loadCatalog, restrictEdges, flowGraph, loadOverrides } from "./flow-edges.mjs";
import { apiFixturesConfig, fixtureScreens } from "./api-fixtures.mjs";
import { withBackEdges, recipeRoots } from "./flow-back.mjs";
import { buildLint, checkLintContract } from "./lint.mjs";
import * as extras from "./extra-screens.mjs";
import { shotClock } from "./shot-times.mjs";
import { heavyRule, parseHeavy, splitLane } from "./heavy.mjs";
import readline from "node:readline";
import { GALLERY_DOM_DIR, gallerySidecar } from "./dom.mjs";
import { childEnv } from "./child-env.mjs";
import { splitCells, laneScreens, formLaneProfiles } from "./profiles.mjs";
import { watchdogConfig } from "./watchdog.mjs";
import { readCatalog } from "./f1-catalog.mjs";
import { bootWatch, carryConfig, splitCarryAll } from "./carry.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "../..");

export function parseArgs(argv) {
  const o = { config: path.join(ROOT, "config/capture.json"), screens: null, hook: true, retrySkipped: 1, extra: extras.DEFAULT_CONFIG };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const val = () => { const v = a.includes("=") ? a.slice(a.indexOf("=") + 1) : argv[++i]; if (v == null) throw new Error(`${a} needs a value`); return v; };
    const key = a.replace(/^--/, "").split("=")[0];
    switch (key) {
      case "f1-game": o.f1Game = path.resolve(val()); break;
      case "out": o.out = path.resolve(val()); break;
      case "screens": o.screens = val().trim(); break;
      case "plan": o.plan = path.resolve(val()); break;
      case "site": o.site = path.resolve(val()); break;
      case "state": o.state = path.resolve(val()); break;
      case "config": o.config = path.resolve(val()); break;
      case "sha": o.sha = val(); break;
      case "jobs": o.jobs = Number(val()); break;
      case "retry-skipped": o.retrySkipped = Number(val()); break;
      case "no-retry": o.retrySkipped = 0; break;
      case "heavy": o.heavy = val(); break;
      case "lane": o.lane = val(); break;
      case "no-heavy-lane": o.heavyLane = false; break;
      case "forms": o.forms = val().split(","); break;
      case "profiles": o.profiles = val().split(","); break;
      case "contract-only": o.contractOnly = true; break;
      case "no-hook": o.hook = false; break;
      case "extra": o.extra = path.resolve(val()); break;
      case "no-extra": o.extra = null; break;
      case "deadline": o.deadline = Number(val()); break;
      case "carry-forward": o.carryForward = true; break;
      case "help": o.help = true; break;
      default: throw new Error(`unknown flag ${a}`);
    }
  }
  if (o.deadline == null && process.env.CAPTURE_DEADLINE) o.deadline = Number(process.env.CAPTURE_DEADLINE);
  if (o.deadline != null && !(o.deadline > 0)) throw Object.assign(new Error(`--deadline must be epoch seconds, got ${o.deadline}`), { exitCode: 2 });
  return o;
}

/** The job deadline (watchdog.mjs): { at: epoch ms, left(): ms to go, passed(): bool, hit: what it stopped }; without one, never passed. */
export function jobDeadline(epochS, now = Date.now) {
  if (!(epochS > 0)) return { at: null, left: () => Infinity, passed: () => false, hit: [] };
  const at = Math.round(epochS * 1000), hit = [];
  return { at, hit, left: () => at - now(), passed: () => now() >= at };
}

/** Cells a phase never started for the job deadline: one skip per screen x cell. */
export function deadlineSkips(screens, cells, what) {
  const reason = `watchdog: job deadline (${what} not started)`;
  return screens.flatMap((screen) => cells.map((c) => ({ screen, profile: c.profile, form: c.form, reason })));
}

/** Does the checkout still offer what this adapter uses? Returns a list of problems (empty = ok). */
export function checkContract(f1Game, contract, helpText) {
  const bad = [];
  for (const f of contract.files || []) if (!fs.existsSync(path.join(f1Game, f))) bad.push(`missing file ${f}`);
  for (const flag of contract.flags || []) if (!helpText.includes(flag)) bad.push(`layout-audit --help no longer lists ${flag}`);
  for (const [file, names] of Object.entries(contract.exports || {})) {
    const p = path.join(f1Game, file);
    if (!fs.existsSync(p)) continue;
    const src = fs.readFileSync(p, "utf8");
    for (const n of names) if (!new RegExp(`export\\s+(const|let|async\\s+function|function)\\s+${n}\\b`).test(src)) bad.push(`${file} no longer exports ${n}`);
  }
  return bad;
}

/** A spawnSync result that did not exit 0: the command, how it ended and the tail of its output. */
export function runFailure(label, r, tail = 20) {
  if (!r.error && r.status === 0) return null;
  const how = r.error ? `failed to start: ${r.error.message}` : r.signal ? `killed by ${r.signal}` : `exited ${r.status}`;
  const out = `${r.stderr || ""}\n${r.stdout || ""}`.trim().split("\n").slice(-tail).join("\n  ");
  return `${label} ${how}\n  ${out || "(no output)"}`;
}

/** Keys the archive reads from layout-audit's gallery manifest (config tool_contract.manifest_keys /
 *  manifest_cell_keys). Returns problems; a renamed key is a contract change, not N skipped cells. */
export function checkManifest(manifest, contract = {}) {
  const bad = [];
  for (const k of contract.manifest_keys || []) if (!(k in (manifest || {}))) bad.push(`layout-audit manifest no longer has ${k}`);
  const missing = new Set();
  for (const c of manifest?.cells || []) for (const k of contract.manifest_cell_keys || []) if (!(k in c)) missing.add(k);
  for (const k of missing) bad.push(`layout-audit manifest cells no longer have ${k}`);
  return bad;
}

/** Config cells for --forms/--profiles. Throws (exit 2) when a filter matches nothing, so a typo
 *  never reaches layout-audit as an empty --viewports= (which it reads as "its defaults"). */
export function selectCells(cfgCells, { forms, profiles } = {}) {
  const cells = cfgCells.filter((c) => (!forms || forms.includes(c.form)) && (!profiles || profiles.includes(c.profile)));
  if (!cells.length) {
    const e = new Error(`no cells match --forms ${forms?.join(",") ?? "(any)"} / --profiles ${profiles?.join(",") ?? "(any)"}; `
      + `config has ${cfgCells.map((c) => `${c.profile}/${c.form}`).join(", ")}`);
    e.exitCode = 2;
    throw e;
  }
  return cells;
}

/** Pinned page environment handed to hook.mjs (also used by hud.mjs), from config "determinism". */
export function hookConfig(det = {}, { f1Game, commitTime } = {}) {
  return {
    f1Game,
    fixedTimeMs: det.fixed_time === "commit" ? commitTime ?? null : (typeof det.fixed_time === "number" ? det.fixed_time : null),
    seed: det.seed ?? null,
    reducedMotion: !!det.reduced_motion,
    freezeAnimations: !!det.freeze_animations,
    timezoneId: det.timezone_id || null,
    locale: det.locale || null,
  };
}

/** Shot-state options handed to hook.mjs (config "shot_state", #74); null when disabled. */
export function shotStateConfig(ss) {
  if (!ss || ss.enabled === false) return null;
  return { rotateGate: ss.rotate_gate !== false, resetBackdrop: ss.reset_backdrop !== false, parkPointer: ss.park_pointer !== false,
    clickDispatchMs: ss.click_dispatch_ms ?? 0 };
}

/** hook.mjs writes <gallery>/state/<cell>.json next to <gallery>/shots/<cell>.png: what it did to
 *  show the real screen (rotate gate passed) or what was still loading. */
export function shotStatePath(shotAbs) {
  return path.join(path.dirname(path.dirname(shotAbs)), "state", path.basename(shotAbs).replace(/\.png$/, ".json"));
}

/** Per-cell shot state for capture.json: `state` lists the cells the hook changed or flagged
 *  (rotate gate, errors, a recorded not-ready); `ready` is every cell's ready time,
 *  { <screen>: { "<profile>/<form>": { ms, wait_ms, first } } } (batch balancing, slow-down watch). */
export function collectShotState(shots, resolve, read) {
  const state = [], ready = {};
  for (const s of shots) {
    const st = read(shotStatePath(resolve(s.src)));
    if (!st) continue;
    const { ready: r, ...rest } = st;
    if (r) (ready[s.screen] ||= {})[`${s.profile}/${s.form}`] = { ms: r.ready_ms, wait_ms: r.wait_ms, first: r.first, ...(r.stable ? { stable: r.stable } : {}), ...(r.scene !== undefined ? { scene: r.scene } : {}), ...(r.reveal ? { reveal: r.reveal } : {}), ...(r.ok ? {} : { not_ready: r.why }) };
    if (Object.keys(rest).length || (r && !r.ok)) state.push({ screen: s.screen, profile: s.profile, form: s.form, ...rest, ...(r && !r.ok ? { not_ready: r.why } : {}) });
  }
  return { state, ready };
}

/** Slowest ready time per screen (ms), slowest first: the capture log line and batch hints. */
/** Exit 5 ("nothing shot"): screens were asked for and not one cell was shot. Not when the cells it did not shoot
 *  were carried forward as stale (carry.mjs): a job whose only cell the watchdog cut has 0 shots and 1 stale, and
 *  carry-forward already decided that part is publishable. Runs 52730274157 and 52734607011: the planner had put
 *  racehud-wet desktop (729 s measured alone) in a job of its own, both profiles; each job logged "1 watchdog-cut
 *  cell(s) will be carried", then "captured 0 shots (0 skipped, 1 stale)" and exit 5, so the run never published.
 *  Cells still skipped (nothing carried) keep exit 5. */
export function emptyCapture({ shots, screens, stale = 0 }) {
  return !shots && screens > 0 && !stale;
}

export function readySummary(ready) {
  return Object.entries(ready).map(([screen, cells]) => [screen, Math.max(...Object.values(cells).map((c) => c.ms ?? 0))])
    .sort((a, b) => b[1] - a[1]);
}

/** The retry pass's hook env: every readiness budget scaled by readiness.retry_scale (default 2). */
export function retryEnv(env, hookCfg, readiness) {
  if (!env.ARCHIVE_CAPTURE_HOOK || !hookCfg.readiness) return env;
  return { ...env, ARCHIVE_CAPTURE_HOOK: JSON.stringify({ ...hookCfg, waitScale: readiness?.retry_scale ?? 2 }) };
}

/** "screens: a, b, c" line of `layout-audit --list`. */
export function parseScreenList(listText) {
  const line = listText.split("\n").find((l) => l.startsWith("screens:"));
  if (!line) return [];
  return line.slice("screens:".length).split(",").map((s) => s.trim()).filter(Boolean);
}

/** Compare-site / flow-map area for a screen id: config/flow-areas.json rules, first match wins
 *  (aligned with f1-game's title DESTINATION_GROUPS; build-flow-map.py reads the same file). */
export const AREAS = JSON.parse(fs.readFileSync(path.join(ROOT, "config/flow-areas.json"), "utf8"));
export function areaFor(id) {
  for (const [re, area] of AREAS.rules) if (new RegExp(re).test(id)) return area;
  return AREAS.default;
}

/** Map layout-audit gallery manifest cells to archive slots. With `screens`, every
 *  (screen, cell) pair the manifest does not mention is a skip ("not in manifest"), so
 *  shots + skipped always covers screens x cells. */
export function normalise(manifest, cells, screens = null, missing = () => "not in manifest") {
  const byVp = new Map(cells.map((c) => [c.viewport, c]));
  const shots = [], skipped = [];
  for (const c of manifest.cells || []) {
    const slot = byVp.get(c.viewport);
    if (!slot) continue;
    if (c.shot && !c.skipped) shots.push({ screen: c.screen, profile: slot.profile, form: slot.form, src: c.shot });
    else skipped.push({ screen: c.screen, profile: slot.profile, form: slot.form, reason: String(c.skipped || "no shot") });
  }
  if (screens) {
    const seen = new Set([...shots, ...skipped].map((x) => `${x.screen}\0${x.profile}\0${x.form}`));
    for (const screen of screens) for (const c of cells) {
      if (!seen.has(`${screen}\0${c.profile}\0${c.form}`)) skipped.push({ screen, profile: c.profile, form: c.form, reason: missing(screen, c.viewport) });
    }
  }
  return { shots, skipped };
}

/** Second pass for skipped cells (bounded retry): one layout-audit run per viewport with only
 *  that viewport's skipped screens, so each cell is shot alone on an otherwise idle runner. */
export function retryPlan(skipped, cells) {
  const vpOf = new Map(cells.map((c) => [`${c.profile}\0${c.form}`, c.viewport]));
  const by = new Map();
  for (const s of skipped) {
    const vp = vpOf.get(`${s.profile}\0${s.form}`);
    if (!vp) continue;
    if (!by.has(vp)) by.set(vp, []);
    if (!by.get(vp).includes(s.screen)) by.get(vp).push(s.screen);
  }
  return [...by].map(([viewport, screens]) => ({ viewport, screens }));
}

/** Fold a retry pass into the first pass: a retried cell that shot replaces its skip; one still
 *  skipped keeps the retry's reason (and its first one). Returns shots, skipped and a per-cell record. */
export function mergeRetry(first, retry) {
  const key = (x) => `${x.screen}\0${x.profile}\0${x.form}`;
  const got = new Map(retry.shots.map((s) => [key(s), s]));
  const again = new Map(retry.skipped.map((s) => [key(s), s]));
  const record = [], skipped = [], shots = [...first.shots];
  for (const s of first.skipped) {
    const k = key(s), shot = got.get(k);
    if (shot) {
      shots.push(shot);
      record.push({ screen: s.screen, profile: s.profile, form: s.form, first: s.reason, outcome: "shot" });
    } else {
      const r = again.get(k)?.reason || "not retried";
      skipped.push({ ...s, reason: r, first_reason: s.reason });
      record.push({ screen: s.screen, profile: s.profile, form: s.form, first: s.reason, outcome: `skipped: ${r}` });
    }
  }
  return { shots, skipped, retried: record };
}

/**
 * Copy each shot's DOM outline (dom.mjs) to <out>/dom/<profile>/<form>/<screen>.json, stamped with its cell.
 * Returns capture.json's `dom` block: { version, cells, bytes, missing: [{ screen, profile, form, reason }] }.
 */
export function fileDom(shots, out, read = (f) => fs.readFileSync(f, "utf8")) {
  const res = { version: 1, cells: 0, bytes: 0, missing: [] };
  for (const s of shots) {
    const id = { screen: s.screen, profile: s.profile, form: s.form };
    let doc = null, why = s.dom ? null : "shot without the DOM hook";
    if (s.dom) {
      try { doc = JSON.parse(read(s.dom)); } catch { why = "no outline written"; }
      if (doc && doc.error) { why = `outline failed: ${doc.error}`; doc = null; }
    }
    if (!doc) { res.missing.push({ ...id, reason: why }); continue; }
    const text = JSON.stringify({ ...doc, ...id, viewport: s.viewport ?? null });
    const dst = path.join(out, "dom", s.profile, s.form, `${s.screen}.json`);
    fs.mkdirSync(path.dirname(dst), { recursive: true });
    fs.writeFileSync(dst, text);
    res.cells++;
    res.bytes += text.length;
  }
  return res;
}

/** The raw lint file hook.mjs writes for a gallery shot <dir>/shots/<cell>.png: <dir>/lint/<cell>.json. */
export function lintSidecar(png) {
  return path.join(path.dirname(path.dirname(png)), "lint", path.basename(png).replace(/\.png$/, ".json"));
}

/** GitHub runner image (ImageOS/ImageVersion), so a pixel diff across runs can be traced to it. */
export function runnerImage(env = process.env) {
  return env.ImageOS || env.ImageVersion ? { os: env.ImageOS || null, version: env.ImageVersion || null } : null;
}

// ---- selective re-capture (#5 §5) -------------------------------------------------------

const PT_DAY = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Los_Angeles", year: "numeric", month: "2-digit", day: "2-digit" });
/** Only content-addressed images can be carried into a new snapshot (same depth, same store). */
export const ASSET_SRC_RE = /^\.\.\/\.\.\/\.\.\/assets\/[0-9a-f]{64}\.webp$/;

/** The apex-data JSON embedded in a compare/index.html, or null. */
export function readCompareData(html) {
  const m = /<script id="apex-data" type="application\/json">([\s\S]*?)<\/script>/.exec(html);
  if (!m) return null;
  try { return JSON.parse(m[1]); } catch { return null; }
}

/** The snapshot state/last-capture.json points at: { sid, compareDir, data } or null. */
export function previousSnapshot(site, statePath) {
  let state;
  try { state = JSON.parse(fs.readFileSync(statePath, "utf8")); } catch { return null; }
  const sid = state && state.snapshot_id;
  if (!sid || !/^[\w.-]+$/.test(sid)) return null;
  const compareDir = path.join(site, "snapshots", sid, "compare");
  let html;
  try { html = fs.readFileSync(path.join(compareDir, "index.html"), "utf8"); } catch { return null; }
  const data = readCompareData(html);
  return data ? { sid, compareDir, data } : null;
}

/** Forms with both a default and a bryce cell: each needs a pair per screen. */
export function pairForms(cells) {
  const by = new Map();
  for (const c of cells) by.set(c.form, (by.get(c.form) || new Set()).add(c.profile));
  return [...by].filter(([, p]) => p.has("default") && p.has("bryce")).map(([f]) => f);
}

/**
 * Which screens to shoot. Full (shoot all of `catalog`) without a plan or when the plan is full.
 * Otherwise shoot the plan's screens; every other catalog screen is reused when the previous
 * snapshot has its pair in every form with all images in the asset store and none marked stale
 * (carry.mjs), else it is re-shot.
 * @returns {{mode:"full"|"selective", shoot:string[], reuse:string[], fallback:Record<string,string>}}
 */
export function selectScreens({ catalog, plan, prev, forms, variants = {}, heavy = () => false, exists = fs.existsSync }) {
  const full = (why) => ({ mode: "full", shoot: [...catalog], reuse: [], fallback: {}, why });
  if (!plan) return full("no plan");
  if (plan.full || plan.mode === "all") return full("plan is full");
  const changed = new Set(plan.screens || []);
  const entries = new Map();
  for (const e of (prev && prev.data && prev.data.pairs) || []) entries.set(e.id, e);
  const shoot = [], reuse = [], fallback = {};
  for (const s of catalog) {
    if (changed.has(s)) { shoot.push(s); continue; }
    let why = prev ? null : "no previous snapshot";
    for (const f of forms) {
      if (why) break;
      const e = entries.get(`${s}__${f}`);
      if (!e) { why = `previous snapshot ${prev.sid} has no ${f} pair`; break; }
      // a cell the previous run carried forward (carry.mjs) is never reused again: it is re-shot
      if (e.stale) { why = `previous snapshot ${prev.sid} carried its ${f} pair forward (stale)`; break; }
      const src = e.src || e.img || {};
      // lane profiles (config profiles, light): the entry must also carry their images where they shoot the screen
      const vk = (variants[f] || []).filter((v) => v.wants(s) && !heavy(s)).flatMap((v) => [v.profile, `${v.profile}Thumb`]);
      for (const k of ["default", "bryce", "defaultThumb", "bryceThumb", ...vk]) {
        if (!ASSET_SRC_RE.test(String(src[k] ?? ""))) { why = `${f} ${k} image is not in the asset store`; break; }
        if (!exists(path.resolve(prev.compareDir, src[k]))) { why = `${f} ${k} asset ${path.basename(src[k])} missing`; break; }
      }
    }
    if (why) { shoot.push(s); fallback[s] = why; } else reuse.push(s);
  }
  if (!reuse.length) return { ...full("nothing reusable"), fallback };
  return { mode: "selective", shoot, reuse, fallback };
}

/** Archive screen ids of the race HUD (hud.mjs screenId), set-major like hud-mock's cells. */
export const hudScreenIds = (hud) => hud.sets.flatMap((set) => hud.cams.map((cam) => screenId(set, cam)));

/**
 * The race HUD under a plan: one hud-mock run shoots every set x cam, so it is reused only as a
 * whole. Re-shot when the plan is full, picks any HUD screen (id hud*), or any previous
 * hudmock-* pair or image is missing.
 */
export function selectHud({ hud, plan, prev, forms, exists = fs.existsSync }) {
  const ids = hudScreenIds(hud);
  const touched = !!plan && (plan.screens || []).some((s) => /^hud/.test(s));
  const r = selectScreens({ catalog: ids, plan: plan && (touched ? { ...plan, screens: ids } : plan), prev, forms, exists });
  if (!r.reuse.length || r.shoot.length) return { shoot: ids, reuse: [], fallback: r.fallback };
  return { shoot: [], reuse: ids, fallback: {} };
}

/** config/extra-screens.json for this checkout: { doc, ok: runnable recipes, broken: [{screen, reason}] }.
 *  A malformed config is the archive's own bug: exit 2. */
export function loadExtraScreens(o, catalog, f1fs = fs) {
  if (!o.extra) return { doc: null, ok: [], broken: [] };
  let doc;
  try { doc = extras.loadExtras(o.extra); } catch (e) { throw Object.assign(new Error(`${o.extra}: ${e.message}`), { exitCode: 2 }); }
  const bad = extras.validateConfig(doc);
  if (bad.length) throw Object.assign(new Error(`${o.extra} is invalid:\n  - ${bad.join("\n  - ")}`), { exitCode: 2 });
  const r = extras.checkRecipes(doc.screens, { catalog, ids: extras.knownIds(o.f1Game, f1fs) });
  for (const b of r.broken) console.error(`extra screen ${b.screen}: ${b.reason}`);
  return { doc, ...r };
}

/** Flow-map edges of the recipe screens and config edges[] whose ends are in this capture's universe. */
export function extraEdges(ex, universe) {
  if (!ex.doc) return [];
  const keep = new Set(universe);
  return extras.flowEdges(ex.ok, ex.doc.edges || []).filter((e) => keep.has(e.from) && keep.has(e.to));
}

function git(dir, ...args) {
  const r = spawnSync("git", ["-C", dir, ...args], { encoding: "utf8" });
  return r.status === 0 ? r.stdout.trim() : null;
}

/** Run node in `cwd`; with `onLine`, its stdout is passed through line by line and each line also goes to onLine.
 *  killAt (epoch ms): the child gets SIGTERM then, SIGKILL 10 s later (the job deadline's backstop, watchdog.mjs). */
export function runNode(cwd, args, env, onLine = null, { killAt = null, onKill = null, log = console.error, node = process.execPath } = {}) {
  return new Promise((resolve) => {
    const p = spawn(node, args, { cwd, env, stdio: ["ignore", onLine ? "pipe" : "inherit", "inherit"] });
    let term = null, kill = null;
    if (killAt != null) {
      term = setTimeout(() => {
        log(`watchdog: ${path.basename(args[0] || "node")} still running past the job deadline: killing it`);
        try { onKill?.(); } catch {}
        p.kill("SIGTERM");
        kill = setTimeout(() => p.kill("SIGKILL"), 10000);
        kill.unref?.();
      }, Math.max(0, killAt - Date.now()));
      term.unref?.();
    }
    p.on("exit", () => { clearTimeout(term); clearTimeout(kill); });
    let closed = !onLine, code = null;
    const done = () => { if (closed && code !== null) resolve(code); };
    if (onLine) {
      const rl = readline.createInterface({ input: p.stdout, crlfDelay: Infinity });
      rl.on("line", (l) => { process.stdout.write(l + "\n"); try { onLine(l); } catch {} });
      rl.on("close", () => { closed = true; done(); });
    }
    p.on("exit", (c) => { code = c ?? 1; done(); });
  });
}

async function main() {
  const o = parseArgs(process.argv.slice(2));
  if (o.help || !o.f1Game) {
    console.log(fs.readFileSync(fileURLToPath(import.meta.url), "utf8").split("\n").slice(1, 20).map((l) => l.replace(/^\/\/ ?/, "")).join("\n"));
    process.exit(o.help ? 0 : 2);
  }
  const cfg = JSON.parse(fs.readFileSync(o.config, "utf8"));
  const head = git(o.f1Game, "rev-parse", "HEAD");
  if (o.sha && head && !head.startsWith(o.sha.toLowerCase())) {
    console.error(`--sha ${o.sha} but the f1-game checkout is at ${head}: refusing to label one commit with another`);
    process.exit(2);
  }
  if (o.screens === "") { console.error("--screens is empty: nothing to capture (use --screens all for everything)"); return; }
  const cells = selectCells(cfg.cells, o);
  const audit = path.join(o.f1Game, "tools/ui/layout-audit.mjs");
  const engines = () => { try { return JSON.parse(fs.readFileSync(path.join(o.f1Game, "package.json"), "utf8")).engines?.node; } catch { return null; } };
  const cannotRun = (msg) => {
    console.error(`layout-audit could not run (not a contract change):\n  ${msg}\n  node ${process.version}; f1-game engines.node ${engines() ?? "?"}`);
    process.exit(7);
  };
  const help = spawnSync(process.execPath, [audit, "--help"], { cwd: o.f1Game, env: childEnv(), encoding: "utf8" });
  const helpFail = runFailure(`node ${path.relative(o.f1Game, audit)} --help`, help);
  if (helpFail && fs.existsSync(audit)) cannotRun(helpFail);
  const bad = checkContract(o.f1Game, cfg.tool_contract || {}, (help.stdout || "") + (help.stderr || ""));
  const hudRuns = cfg.hud ? planHud(cfg.hud, { profiles: o.profiles, forms: o.forms }) : [];
  if (cfg.hud) bad.push(...checkHudContract(o.f1Game, cfg.hud, hudRuns, checkContract));
  // Flow-map edges come from the catalog's own open() routes (scripts/capture/flow-edges.mjs).
  // config/flow-overrides.json fixes hook-reached parents and adds shortcut/back/variant edges;
  // it is checked against this SHA's catalog here, so a stale override fails the capture.
  let graph;
  try {
    const catalog = await loadCatalog(o.f1Game, fs);
    const rule = cfg.tool_contract?.flow_edges || {};
    const overrides = rule.overrides ? loadOverrides(path.resolve(ROOT, rule.overrides), fs) : null;
    graph = flowGraph({ catalog, f1Game: o.f1Game, fs, overrides, extraIds: cfg.hud ? hudScreenIds(cfg.hud) : [], rule });
    bad.push(...graph.errors);
    for (const w of graph.warnings) console.error(`warning: ${w}`);
  } catch (e) { bad.push(`flow-map edges: ${e.message}`); }
  if (bad.length) {
    console.error(`f1-game tool contract changed:\n  - ${bad.join("\n  - ")}`);
    process.exit(3);
  }
  console.error(`tool contract ok (${graph.edges.length} flow-map edges, ${graph.ghosts.length} title doors outside the catalog, before archive recipes)`);
  if (o.contractOnly) return;
  if (!o.out) throw new Error("--out is required");

  const sha = o.sha || head;
  const commitTime = Number(git(o.f1Game, "log", "-1", "--format=%ct")) * 1000 || null;
  const list = spawnSync(process.execPath, [audit, "--list"], { cwd: o.f1Game, env: childEnv(), encoding: "utf8" });
  const listFail = runFailure(`node ${path.relative(o.f1Game, audit)} --list`, list);
  if (listFail) cannotRun(listFail);
  const catalog = parseScreenList(list.stdout || "");
  if (!catalog.length) cannotRun(`--list printed no "screens:" line, so the catalog is unknown:\n  ${(list.stdout || "").trim().split("\n").slice(-20).join("\n  ")}`);
  // Archive recipe screens (config/extra-screens.json): the ones this checkout can run join the
  // catalog; the rest are reported as "recipe broken" (capture.json extra_screens), never fatal.
  const ex = loadExtraScreens(o, catalog);
  catalog.push(...ex.ok.map((r) => r.id));
  // --plan with --screens: one shoot batch of capture-snapshot.yml. The selection is judged over
  // the whole catalog, as in every other batch, then only this batch's screens are shot.
  const batch = o.plan && o.screens ? new Set(o.screens.split(",")) : null;
  if (batch) o.screens = null;
  let want = !o.screens || o.screens === "all" ? (cfg.screens === "all" ? catalog : cfg.screens) : o.screens.split(",");
  let wantHud = !!cfg.hud && (!o.screens || o.screens === "all" ? cfg.screens === "all" : want.includes(HUD));
  want = want.filter((s) => s !== HUD);
  const unknown = want.filter((s) => !catalog.includes(s));
  if (unknown.length) console.error(`not in this SHA's catalog, skipped: ${unknown.join(", ")}`);
  const universe = want.filter((s) => catalog.includes(s));
  if (!universe.length && !wantHud) throw new Error("no screens to capture");
  const startedAt = new Date();
  let selection = null, screens = universe, shootable = universe;
  const hudIds = wantHud ? hudScreenIds(cfg.hud) : [];
  if (o.plan) {
    let planDoc = null;
    try { planDoc = JSON.parse(fs.readFileSync(o.plan, "utf8")); } catch (e) { console.error(`unreadable plan ${o.plan} (${e.message}): full capture`); }
    const prev = previousSnapshot(o.site || path.join(ROOT, "site"), o.state || path.join(ROOT, "state/last-capture.json"));
    // Reuse is judged over every configured form, not just --forms: publish.py carries a reused
    // screen's pairs in all forms, and the per-form jobs of capture-snapshot.yml (#40) must all
    // reach the same decision so their parts merge into one consistent selection.
    const sel = selectScreens({ catalog: universe, plan: planDoc, prev, forms: pairForms(cfg.cells), variants: formLaneProfiles(cfg), heavy: heavyRule(cfg) });
    // The race HUD is one hud-mock run for every set x cam: reused as a whole, or shot as a whole.
    const hudSel = wantHud ? selectHud({ hud: cfg.hud, plan: planDoc, prev, forms: pairForms(planHud(cfg.hud, {}).flatMap((r) => r.cells)) }) : null;
    if (hudSel && hudSel.reuse.length) wantHud = false;
    const reuse = [...sel.reuse, ...(hudSel ? hudSel.reuse : [])];
    const fallback = { ...sel.fallback, ...(hudSel ? hudSel.fallback : {}) };
    const mode = sel.mode === "full" && (!hudSel || !hudSel.reuse.length) ? "full" : "selective";
    const fb = Object.entries(fallback);
    selection = {
      mode, pt_day: (planDoc && /^\d{4}-\d{2}-\d{2}$/.test(planDoc.pt_day || "")) ? planDoc.pt_day : PT_DAY.format(startedAt),
      plan_mode: planDoc ? planDoc.mode ?? null : null, reuse_from: reuse.length ? prev.sid : null,
      shot: [...sel.shoot, ...(wantHud ? [HUD] : [])], reused: reuse, fallback,
    };
    console.error(`plan: ${mode} (${sel.why || "selective"}); shoot ${sel.shoot.length}${wantHud ? " + race HUD" : ""}, reuse ${reuse.length}` +
      (selection.reuse_from ? ` from ${selection.reuse_from}` : "") + (fb.length ? `; re-shoot for lack of previous images: ${fb.map(([k]) => k).join(", ")}` : ""));
    screens = sel.shoot;
    shootable = sel.shoot;
    if (batch) { screens = screens.filter((s) => batch.has(s)); if (!batch.has(HUD)) wantHud = false; }
  }

  // Lane profiles (config profiles `lane: true`, the light theme, #129 W12): their cells never join the parallel
  // gallery; each shoots its screens alone after it, like a heavy cell (profiles.mjs laneScreens).
  const cellSplit = splitCells(cfg, cells);
  const laneTok = o.lane === undefined ? null : parseHeavy(o.lane === "none" ? "" : o.lane);
  const laneRuns = o.hook ? laneScreens(cfg, cellSplit.lane, { screens, tokens: laneTok, heavy: heavyRule(cfg), allowed: new Set(shootable) }) : [];
  const pairScreens = cellSplit.gallery.length ? screens : [];
  screens = [...new Set([...screens, ...laneRuns.flatMap((r) => r.screens)])];
  if (laneRuns.length) console.error(`lane profiles: ${laneRuns.map((r) => `${r.profile}/${r.viewport} [${r.screens.join(",")}]`).join("; ")}`);

  const raw = path.join(o.out, "raw");
  fs.mkdirSync(raw, { recursive: true });
  const hookCfg = { ...hookConfig(cfg.determinism, { f1Game: o.f1Game, commitTime }), extraViewports: cfg.extra_viewports || [] };
  const extraIds = new Set(ex.ok.map((r) => r.id));
  if (!o.hook && screens.some((s) => extraIds.has(s))) {
    // Recipe screens exist only through the hook (it appends them to SCREENS).
    console.error(`--no-hook: recipe screens not shot: ${screens.filter((s) => extraIds.has(s)).join(", ")}`);
    screens = screens.filter((s) => !extraIds.has(s));
  }
  const extraRun = ex.ok.filter((r) => screens.includes(r.id));
  const lintCfg = cfg.lint || {};
  const lintBad = o.hook && lintCfg.enabled !== false ? checkLintContract(o.f1Game, cfg.tool_contract?.lint || {}) : ["lint disabled"];
  if (lintBad.length) console.error(`lint off: ${lintBad.join("; ")}`);
  hookCfg.lint = !lintBad.length;
  hookCfg.shotState = shotStateConfig(cfg.shot_state);
  hookCfg.raceHud = hookCfg.shotState ? raceHudConfig(cfg.hud?.in_race) : null;   // in-race HUD (hud.mjs); gallery only
  hookCfg.readiness = hookCfg.shotState ? cfg.readiness || null : null;
  hookCfg.dom = o.hook && cfg.dom?.enabled !== false;
  // the cell watchdog and the job deadline (watchdog.mjs): no cell outlives its budget, none starts after the deadline
  const wdCfg = watchdogConfig(cfg.watchdog);
  hookCfg.watchdog = wdCfg;
  const deadline = jobDeadline(o.deadline);
  if (deadline.at) console.error(`job deadline ${new Date(deadline.at).toISOString()} (${Math.round(deadline.left() / 1000)}s from now)`);
  const killAt = deadline.at && wdCfg.enabled !== false ? deadline.at + wdCfg.kill_grace_ms : null;
  // Data Hub APIs from fixtures/ (api-fixtures.mjs), only for a run that shoots a screen reading them
  hookCfg.apiFixtures = o.hook ? apiFixturesConfig(cfg.api_fixtures, ROOT) : null;
  if (hookCfg.apiFixtures) {
    const rootOf = Object.fromEntries(ex.ok.filter((r) => r.root).map((r) => [r.id, r.root]));
    try {
      const SCREENS = readCatalog(o.f1Game).screens;   // child process (#37)
      for (const sc of SCREENS) if (typeof sc.root === "string") rootOf[sc.id] = sc.root;
    } catch (e) { console.error(`api fixtures: catalog roots unreadable (${e.message.split("\n")[0]}); routing every run`); }
    const hub = fixtureScreens(screens, rootOf, cfg.api_fixtures.roots);
    if (!hub.length && Object.keys(rootOf).length > ex.ok.length) hookCfg.apiFixtures = null;
    else console.error(`api fixtures (${hookCfg.apiFixtures.mode}): ${hub.join(", ") || "all screens"}`);
  }
  const env = childEnv();   // allow-listed: f1-game code never sees a token (#37)
  if (o.hook) {
    env.ARCHIVE_CAPTURE_HOOK = JSON.stringify({ ...hookCfg, extraScreens: extraRun, deadlineAt: deadline.at });
    env.NODE_OPTIONS = `${env.NODE_OPTIONS || ""} --import=${pathToFileURL(path.join(HERE, "hook.mjs")).href}`.trim();
  } else {
    // Without the hook, archive-only viewports do not exist in the catalog.
    const extra = new Set((cfg.extra_viewports || []).map((v) => v.name));
    cells.splice(0, cells.length, ...cells.filter((c) => !extra.has(c.viewport)));
    if (!cells.length && screens.length) throw Object.assign(new Error("--no-hook leaves no cells (all selected cells are archive-only viewports)"), { exitCode: 2 });
  }
  const t0 = Date.now();
  // Per-screen seconds from the gallery's per-cell lines (shot-times.mjs), for time-balanced batches.
  const clock = shotClock();
  // boots (carry.mjs bootWatch): a viewport whose boot the watchdog cut gets its "boot failed" cells labelled as watchdog cuts
  const watchLines = (onClock, boots) => (l) => { boots.line(l); return onClock(l); };
  const gallery = (list, vps, dir, { jobs = o.jobs || cfg.jobs || 2, iso = false, suffix = null, runEnv = env, boots = bootWatch() } = {}) => runNode(o.f1Game, [audit, "--gallery", "--force",
    `--screens=${list.join(",")}`, `--viewports=${vps.join(",")}`, `--jobs=${jobs}`, `--out=${dir}`], runEnv, watchLines(clock.run(Date.now(), { iso, suffix }), boots), { killAt, onKill: boots.kill });
  // Heavy lane (heavy.mjs): the job's heavy cells never share the runner with another page. The light
  // screens go through the parallel gallery (one worker per viewport); then each viewport's heavy
  // screens run alone (--jobs=1), one viewport after the other, with the normal readiness budgets.
  const gcells = cellSplit.gallery;
  const lane = o.heavyLane === false ? { light: pairScreens, lane: [], covered: Object.fromEntries(pairScreens.map((s) => [s, gcells.map((c) => c.profile)])) }
    : splitLane(pairScreens, gcells, parseHeavy(o.heavy), heavyRule(cfg));
  for (const r of laneRuns) {
    lane.lane.push({ viewport: r.viewport, screens: r.screens, profile: r.profile });
    for (const id of r.screens) (lane.covered[id] ||= []).push(r.profile);
  }
  if (lane.lane.length) console.error(`heavy lane: ${lane.lane.map((l) => `${l.viewport} [${l.screens.join(",")}]`).join("; ")} alone, after ${lane.light.length} light screen(s)`);
  const lightBoots = bootWatch();
  let code = !lane.light.length ? 0 : await gallery(lane.light, gcells.map((c) => c.viewport), raw, { boots: lightBoots });
  const mpath = path.join(raw, "manifest.json");
  if (!lane.light.length) fs.writeFileSync(mpath, JSON.stringify({ cells: [] }));
  if (!fs.existsSync(mpath)) { console.error(`layout-audit exited ${code} without a manifest`); process.exit(4); }
  let manifest = lightBoots.label(JSON.parse(fs.readFileSync(mpath, "utf8")));
  const badManifest = lane.light.length ? checkManifest(manifest, cfg.tool_contract) : [];
  if (badManifest.length) { console.error(`f1-game tool contract changed:\n  - ${badManifest.join("\n  - ")}`); process.exit(3); }
  let { shots, skipped } = normalise(manifest, gcells, lane.light);
  let heavySeconds = 0;
  const tl = Date.now();
  for (const [i, l] of lane.lane.entries()) {
    if (deadline.passed()) {
      console.error(`watchdog: job deadline passed: heavy lane ${l.viewport} [${l.screens.join(",")}] not started`);
      skipped.push(...deadlineSkips(l.screens, cells.filter((c) => c.viewport === l.viewport), "heavy lane"));
      deadline.hit.push(`heavy lane ${l.viewport}`);
      continue;
    }
    const hdir = path.join(o.out, `raw-heavy-${i}`);
    fs.mkdirSync(hdir, { recursive: true });
    const hboots = bootWatch();
    const hcode = await gallery(l.screens, [l.viewport], hdir, { jobs: 1, iso: true, suffix: l.profile || null, boots: hboots });
    const hpath = path.join(hdir, "manifest.json");
    if (!fs.existsSync(hpath)) { console.error(`heavy lane: layout-audit exited ${hcode} without a manifest (${l.viewport})`); code ||= hcode || 4; }
    const hman = hboots.label(fs.existsSync(hpath) ? JSON.parse(fs.readFileSync(hpath, "utf8")) : { cells: [] });
    const hbad = hman.cells?.length ? checkManifest(hman, cfg.tool_contract) : [];
    if (hbad.length) { console.error(`f1-game tool contract changed:\n  - ${hbad.join("\n  - ")}`); process.exit(3); }
    // the build and screen names come from whichever run had them (a heavy-only job has no light manifest)
    if (!lane.light.length && hman.cells?.length) manifest = { ...hman, screens: [...(manifest.screens || []), ...(hman.screens || [])] };
    else manifest = { ...manifest, screens: [...(manifest.screens || []), ...(hman.screens || [])] };
    const r = normalise(hman, cells.filter((c) => c.viewport === l.viewport), l.screens, hboots.missing);
    shots.push(...r.shots.map((x) => ({ ...x, src: path.join(hdir, x.src) })));
    skipped.push(...r.skipped);
    if (hcode !== 0) code ||= hcode;
  }
  if (lane.lane.length) {
    heavySeconds = Math.round((Date.now() - tl) / 1000);
    console.error(`heavy lane: ${lane.lane.reduce((n, l) => n + l.screens.length, 0)} cell(s) in ${heavySeconds}s`);
  }
  const firstSkips = skipped.length;
  // A recipe screen's "n/a" cells (door not shown on that pointer type) are final: no re-shoot.
  const na = extras.splitSkips(skipped.filter((s) => extras.skipKind(s.reason) === "na"), [...extraIds]).extra.na;
  skipped = skipped.filter((s) => !(extraIds.has(s.screen) && extras.skipKind(s.reason) === "na"));
  // Bounded retry: a cell skipped in the parallel sweep is shot again alone (one layout-audit per
  // viewport, --jobs=1, fresh browser). On a loaded runner a click or a SwiftShader-heavy screen
  // (photostudiocircuit) can outrun f1-game's timeouts while the other worker renders; the screen
  // itself is fine. --retry-skipped N passes (default 1; --no-retry = 0), each over the cells still
  // skipped; retried[] has one record per cell per pass. A cell still skipped fails the capture.
  let retried = [], retrySeconds = 0;
  const laneOf = new Map(cellSplit.lane.map((c) => [c.viewport, c.profile]));
  for (let pass = 1; pass <= o.retrySkipped && skipped.length; pass++) {
    if (deadline.passed()) {
      console.error(`watchdog: job deadline passed: retry ${pass} not started (${skipped.length} cell(s) stay skipped)`);
      deadline.hit.push(`retry ${pass}`);
      break;
    }
    const plan = retryPlan(skipped, cells);
    if (!plan.length) break;
    console.error(`retry ${pass}: re-shooting ${skipped.length} skipped cell(s) alone, one viewport at a time: `
      + plan.map((p) => `${p.viewport} [${p.screens.join(",")}]`).join("; "));
    const t1 = Date.now();
    const rshots = [], rskipped = [];
    for (const [i, p] of plan.entries()) {
      const rdir = path.join(o.out, `raw-retry${pass}-${i}`);
      fs.mkdirSync(rdir, { recursive: true });
      const rboots = bootWatch();
      const rcode = await runNode(o.f1Game, [audit, "--gallery", "--force", `--screens=${p.screens.join(",")}`,
        `--viewports=${p.viewport}`, "--jobs=1", `--out=${rdir}`], retryEnv(env, { ...hookCfg, extraScreens: extraRun, deadlineAt: deadline.at }, cfg.readiness),
        watchLines(laneOf.has(p.viewport) ? clock.run(Date.now(), { iso: true, suffix: laneOf.get(p.viewport) }) : clock.run(), rboots), { killAt, onKill: rboots.kill });
      const rcells = cells.filter((c) => c.viewport === p.viewport);
      const rpath = path.join(rdir, "manifest.json");
      const rman = rboots.label(fs.existsSync(rpath) ? JSON.parse(fs.readFileSync(rpath, "utf8")) : { cells: [] });
      const r = normalise(rman, rcells, p.screens, rboots.missing);
      if (rcode !== 0 && !r.skipped.length && !r.shots.length) console.error(`retry layout-audit exited ${rcode} without cells`);
      rshots.push(...r.shots.map((x) => ({ ...x, src: path.join(rdir, x.src) })));
      rskipped.push(...r.skipped);
    }
    // First-pass shots are relative to raw/; retry shots are absolute (path.resolve below takes both).
    const merged = mergeRetry({ shots, skipped }, { shots: rshots, skipped: rskipped });
    ({ shots, skipped } = merged);
    retried.push(...merged.retried.map((r) => ({ pass, ...r })));
    retrySeconds += Math.round((Date.now() - t1) / 1000);
    console.error(`retry ${pass}: ${merged.retried.filter((r) => r.outcome === "shot").length}/${merged.retried.length} cell(s) shot in ${retrySeconds}s`
      + (skipped.length ? `; still skipped: ${skipped.map((s) => `${s.screen} ${s.profile}/${s.form} (${s.reason})`).join(", ")}` : ""));
  }
  const { state: shotState, ready: readyTimes } = collectShotState(shots, (src) => path.resolve(raw, src),
    (p) => { try { return JSON.parse(fs.readFileSync(p, "utf8")); } catch { return null; } });
  for (const s of shots) {
    const dst = path.join(o.out, "images", s.profile, s.form, `${s.screen}.png`);
    fs.mkdirSync(path.dirname(dst), { recursive: true });
    fs.copyFileSync(path.resolve(raw, s.src), dst);
  }
  // layout-audit exits non-zero when it skipped a cell. When the retries shot every first-pass skip,
  // that exit does not count against the run (judged on the skip list, not on retried[]'s shape).
  // Recipe screens' skips never count: they are reported in extra_screens.
  const auditFailed = code !== 0 && !(firstSkips > 0 && !skipped.some((s) => !extraIds.has(s.screen)));
  const seconds = Math.round((Date.now() - t0) / 1000) - retrySeconds;
  const hudRetried = [];
  // hud-mock never calls collectDomInfo (the gallery lint's cue): its lint runs at the CDP shot instead (hudLint).
  const hudHook = o.hook ? { ...hookCfg, lint: false, shotState: null, raceHud: null, hudLint: hookCfg.lint, deadlineAt: deadline.at } : null;
  if (wantHud && deadline.passed()) {
    console.error("watchdog: job deadline passed: race HUD not started");
    deadline.hit.push("race HUD");
    skipped.push(...hudRuns.flatMap((r) => r.expect.map((e) => ({ screen: e.screen, profile: e.profile, form: e.form, reason: "watchdog: job deadline (race HUD not started)" }))));
  }
  let hud = wantHud && !deadline.passed() ? await runHud({ f1Game: o.f1Game, out: o.out, hud: cfg.hud, runs: hudRuns, hookCfg: hudHook }) : null;
  for (let n = 1; hud && n <= o.retrySkipped; n++) {
    const bad = hudRuns.filter((r) => hud.exits[r.profile] !== 0 || hud.skipped.some((s) => s.profile === r.profile));
    if (!bad.length) break;
    if (deadline.passed()) { console.error(`watchdog: job deadline passed: hud retry ${n} not started`); deadline.hit.push(`hud retry ${n}`); break; }
    console.error(`hud retry ${n}: re-running ${bad.map((r) => r.profile).join(", ")}`);
    const r = await runHud({ f1Game: o.f1Game, out: o.out, hud: cfg.hud, runs: bad, hookCfg: hudHook });
    const redo = new Set(bad.map((b) => b.profile)), other = (x) => !redo.has(x.profile);
    hud = { ...hud, shots: [...hud.shots.filter(other), ...r.shots], skipped: [...hud.skipped.filter(other), ...r.skipped],
      errors: [...hud.errors.filter(other), ...r.errors], exits: { ...hud.exits, ...r.exits }, seconds: hud.seconds + r.seconds,
      boot: [...(hud.boot || []), ...(r.boot || []).map((b) => ({ ...b, retry: n }))] };
    hudRetried.push({ pass: n, profiles: [...redo], exits: r.exits });
  }
  // Gallery shots (first pass: src relative to raw/; retries: absolute) carry their sidecars next to shots/.
  for (const s of shots) {
    const png = path.resolve(raw, s.src);
    s.lint = hookCfg.lint ? lintSidecar(png) : null;
    s.dom = hookCfg.dom ? gallerySidecar(png, GALLERY_DOM_DIR) : null;
  }
  if (hud) {
    shots.push(...hud.shots); skipped.push(...hud.skipped);
    // hud-mock cells: the mirror / HUD fit at the shot (dom.mjs hudMirrorState; diagnostic, never fails a shot)
    for (const s of hud.shots) {
      let st = null;
      try { st = s.state ? JSON.parse(fs.readFileSync(s.state, "utf8")) : null; } catch { st = null; }
      if (st) shotState.push({ screen: s.screen, profile: s.profile, form: s.form, hud_mock: st });
    }
  }
  const vpOf = new Map(cells.map((c) => [`${c.profile}\0${c.form}`, c.viewport]));
  for (const s of shots) s.viewport ??= vpOf.get(`${s.profile}\0${s.form}`) ?? null;
  // Recipe screens never fail the capture: their remaining skips go to extra_screens.
  const split = extras.splitSkips(skipped, [...extraIds]);
  split.extra.na.push(...na);
  skipped = split.skipped;
  // Carry-forward (carry.mjs): watchdog cuts only, all or nothing; publish.py carries them from the previous snapshot.
  // Recipe screens' watchdog cuts (split.extra.error) count too: left there they were dropped silently (run 50730289410).
  const hudExit = hud ? Object.values(hud.exits).find((c) => c !== 0) ?? 0 : 0;
  const carry = o.carryForward ? splitCarryAll(skipped, split.extra.error, carryConfig(cfg), { hudExit }) : { stale: [], skipped, why: null };
  const stale = carry.stale;
  if (stale.length) {
    skipped = carry.skipped;
    split.extra.error = carry.recipeErrors;
    console.error(`carry-forward: ${stale.length} watchdog-cut cell(s) will be carried from the previous snapshot, marked stale: `
      + stale.map((s) => `${s.screen} ${s.profile}/${s.form} (${s.reason})`).join(", "));
  } else if (o.carryForward && carry.why && (skipped.length || carry.recipeErrors?.length)) console.error(`carry-forward: not carrying (${carry.why})`);
  const extraSummary = ex.doc ? extras.summarise({ config: path.relative(ROOT, o.extra), recipes: ex.doc.screens.length, attempted: extraRun.map((r) => r.id), staticBroken: ex.broken, split: split.extra, shots }) : null;
  if (extraSummary) {
    console.error(`extra screens: ${extraSummary.shot.length}/${extraSummary.recipes} shot (${extraSummary.shot_cells} cells); `
      + `${extraSummary.broken.length} broken, ${extraSummary.not_applicable.length} n/a, ${extraSummary.errors.length} error cell(s)`);
    for (const b of [...extraSummary.broken, ...extraSummary.errors]) console.error(`  ${b.screen}${b.form ? ` ${b.profile}/${b.form}` : ""}: ${b.reason}`);
  }
  const recipeOf = new Map(ex.ok.map((r) => [r.id, r]));
  const shotSet = new Set(shots.map((s) => s.screen));
  // Recipe screens hang off their start screen (trigger = the door they click); a door a recipe
  // edge names is no longer an uncaptured ghost (flow map v2 ghosts are matched by door).
  const recipeEdges = extraEdges(ex, universe);
  const dom = hookCfg.dom ? fileDom(shots, o.out) : null;
  const names = new Map((manifest.screens || []).map((s) => [s.id, s.name]));
  const flow = {
    build: manifest.build ?? null,
    backend: "three WebGL2 (headless Chromium, software GL)",
    settingsSource: "f1-game tools/lib/bryce-phone.mjs (newest tests/data/settings-live-export-*.json)",
    nodes: screens.map((id) => (recipeOf.has(id)
      ? { ...extras.nodeFor(recipeOf.get(id)), ...(shotSet.has(id) || stale.some((c) => c.screen === id) ? {} : { recipeBroken: split.extra.broken.find((b) => b.screen === id)?.reason || "no cell shot" }) }
      : { id, label: names.get(id) || id, category: areaFor(id), bryceShaped: false })).concat(hud?.nodes || [])
      .map((n) => ({ ...n, ...(graph.nodes[n.id] || {}) })),
    // Every catalog screen of this snapshot: publish.py adds the reused ones back as nodes.
    edges: [...restrictEdges(graph.edges, [...universe, ...hudIds]), ...recipeEdges],
    // Title doors with no catalog screen (drawn as "not captured"; not nodes, so node counts keep meaning shots).
    ghosts: extras.dropGhosts(graph.ghosts, recipeEdges),
    nodeMeta: graph.nodes,
  };
  // Back edges from f1-game's close/escape wiring (flow-back.mjs, #129 W8); dead ends: build-flow-map.py.
  const flowOut = withBackEdges(flow, { f1Game: o.f1Game, roots: { ...graph.roots, ...recipeRoots(ex.ok) }, stacks: graph.backStacks });
  fs.writeFileSync(path.join(o.out, "ui-flow-map.json"), JSON.stringify(flowOut, null, 1));
  const summary = {
    sha, commit_time_ms: commitTime, f1_game_build: manifest.build ?? null, screens, catalog: [...universe, ...hudIds], cells,
    extra_screens: extraSummary,
    started_at: startedAt.toISOString(), selection,
    shots: shots.length, skipped, stale, retried, shot_state: shotState, ready: readyTimes, retry_seconds: retrySeconds, hud_retried: hudRetried, unstable: cfg.unstable || {},
    // publish.py refuses a non-zero layout_audit_exit: a first pass whose every skip the retry shot counts as 0.
    // Stale cells (carry.mjs) are the skips that made layout-audit exit non-zero, as a retry's shots would be.
    layout_audit_exit: auditFailed && !(firstSkips > 0 && stale.length && !skipped.length) ? code : 0, layout_audit_first_exit: code, seconds, screen_seconds: clock.screens(),
    // the heavy lane (heavy.mjs) and which profiles this part shot each screen in (merge.mjs: per-cell completeness)
    heavy_lane: { cells: lane.lane.flatMap((l) => l.screens.map((id) => ({ screen: id, viewport: l.viewport }))), seconds: heavySeconds },
    covered: lane.covered,
    hud: hud && { exits: hud.exits, seconds: hud.seconds, shots: hud.shots.length, page_errors: hud.errors, boot: hud.boot || [] },
    determinism: o.hook ? { ...hookCfg, f1Game: undefined, watchdog: undefined, runner_image: runnerImage() } : null,
    // watchdog.mjs: the cell budgets in force, the job deadline and what it stopped; cells it cut are skipped "watchdog: ..."
    watchdog: { ...wdCfg, deadline_at: deadline.at ? new Date(deadline.at).toISOString() : null, deadline_hit: deadline.hit,
      cells: [...skipped, ...stale].filter((s) => /^watchdog: /.test(String(s.reason))).length },
  };
  if (dom) summary.dom = dom;
  if (hookCfg.lint) {
    const readRaw = (file) => { try { return JSON.parse(fs.readFileSync(file, "utf8")); } catch { return null; } };
    const lint = buildLint({ shots, readRaw, sha, maxPerRule: lintCfg.max_per_rule });
    fs.writeFileSync(path.join(o.out, "lint.json"), JSON.stringify(lint));
    summary.lint = { ...lint.counts, cells: lint.cells.length, cells_without_lint: lint.cells_without_lint };
    if (lint.cells_without_lint) console.error(`lint: ${lint.cells_without_lint} shot cell(s) without lint, e.g. ${lint.not_linted.slice(0, 4).map((x) => `${x.screen} ${x.profile}/${x.form} (${x.reason})`).join(", ")}`);
    console.error(`lint: ${lint.counts.error} error, ${lint.counts.warn} warn, ${lint.counts.info} info over ${lint.cells.length} cells`);
  } else summary.lint = { off: lintBad };
  const slow = readySummary(readyTimes).slice(0, 8);
  if (slow.length) console.error(`ready times (slowest cell per screen): ${slow.map(([k, v]) => `${k} ${(v / 1000).toFixed(1)}s`).join(", ")}`);
  fs.writeFileSync(path.join(o.out, "capture.json"), JSON.stringify(summary, null, 1));
  console.error(`captured ${shots.length} shots (${skipped.length} skipped${stale.length ? `, ${stale.length} stale` : ""}) in ${seconds}s -> ${o.out}`);
  if (emptyCapture({ shots: shots.length, screens: screens.length, stale: stale.length })) process.exit(5);
  // A partial gallery is not a snapshot: fail so the workflow neither publishes it, advances
  // state/last-capture.json nor closes the issue (the next run retries the whole SHA).
  if (summary.layout_audit_exit !== 0 || hudExit !== 0 || skipped.length) {
    console.error(`partial capture (layout-audit exit ${code}, hud-mock exit ${hudExit}, ${skipped.length} cell(s) skipped): not publishing`);
    process.exit(6);
  }
  if (stale.length) console.log(`::warning title=Cells carried forward (stale)::${stale.length} watchdog-cut cell(s) in this part will show the previous snapshot's image, marked stale: ${stale.map((s) => `${s.screen} ${s.profile}/${s.form}`).join(", ")}`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((e) => { console.error(e.exitCode ? e.message : e.stack || String(e)); process.exit(e.exitCode || 1); });
}
