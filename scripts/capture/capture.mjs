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
//      or the checkout no longer offers tool_contract.lint (then lint is skipped, the capture is not).
//
// Flags: --f1-game DIR (required)  --out DIR  --screens a,b|all  --config FILE
//   --sha SHA (default: checkout HEAD)  --jobs N  --forms landscape,desktop  --profiles default,bryce
//   --retry-skipped N (default 1): re-shoot skipped screen x cell pairs (and failed HUD runs) up to N times, fresh browser
//   --contract-only (check and exit)  --no-hook (capture without determinism; for noise baselines)
//   --plan FILE (plan.mjs output: shoot only its screens unless it is full; every other screen is
//     reused from the previous snapshot's site/assets/ images, or re-shot when they are missing)
//     with --screens: shoot only those of the plan's shots (one batch; "hudmock" = the race HUD)
//   --site DIR (default site/)  --state FILE (default state/last-capture.json): where the previous snapshot is
//   The race HUD (config "hud", scripts/capture/hud.mjs) runs with screens=all or the pseudo-screen "hudmock".
import { spawnSync, spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { PREFIX as HUD, planHud, checkHudContract, runHud, screenId } from "./hud.mjs";
import { loadCatalog, deriveEdges, restrictEdges, checkEdges } from "./flow-edges.mjs";
import { buildLint, checkLintContract } from "./lint.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "../..");

export function parseArgs(argv) {
  const o = { config: path.join(ROOT, "config/capture.json"), screens: null, hook: true, retrySkipped: 1 };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const val = () => { const v = a.includes("=") ? a.slice(a.indexOf("=") + 1) : argv[++i]; if (v == null) throw new Error(`${a} needs a value`); return v; };
    const key = a.replace(/^--/, "").split("=")[0];
    switch (key) {
      case "f1-game": o.f1Game = path.resolve(val()); break;
      case "out": o.out = path.resolve(val()); break;
      case "screens": o.screens = val(); break;
      case "plan": o.plan = path.resolve(val()); break;
      case "site": o.site = path.resolve(val()); break;
      case "state": o.state = path.resolve(val()); break;
      case "config": o.config = path.resolve(val()); break;
      case "sha": o.sha = val(); break;
      case "jobs": o.jobs = Number(val()); break;
      case "retry-skipped": o.retrySkipped = Number(val()); break;
      case "forms": o.forms = val().split(","); break;
      case "profiles": o.profiles = val().split(","); break;
      case "contract-only": o.contractOnly = true; break;
      case "no-hook": o.hook = false; break;
      case "help": o.help = true; break;
      default: throw new Error(`unknown flag ${a}`);
    }
  }
  return o;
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

/** "screens: a, b, c" line of `layout-audit --list`. */
export function parseScreenList(listText) {
  const line = listText.split("\n").find((l) => l.startsWith("screens:"));
  if (!line) return [];
  return line.slice("screens:".length).split(",").map((s) => s.trim()).filter(Boolean);
}

/** Compare-site area for a screen id (labels come from f1-game's catalog; areas are archive-side). */
export function areaFor(id) {
  if (/^(title|select|season-setup|loading)$/.test(id)) return "Main Menus";
  if (/^career/.test(id)) return "Career";
  if (/^(settings|advanced|audioset|customize|spotify)/.test(id)) return "Settings";
  if (/^(garage|photo|livery|lightingtuner|cameratuner|flybyeditor)/.test(id)) return "Garage & Studio";
  if (/^(data|howtoplay|learn|trackdesigner|bench)/.test(id)) return "Data, Learn & Extras";
  if (/^(hud|pause|results|quali|standings|trackdetail)/.test(id)) return "In-Race / Post-Race";
  return "Mode Flows";
}

/** Map layout-audit gallery manifest cells to archive slots. */
export function normalise(manifest, cells) {
  const byVp = new Map(cells.map((c) => [c.viewport, c]));
  const shots = [], skipped = [];
  for (const c of manifest.cells || []) {
    const slot = byVp.get(c.viewport);
    if (!slot) continue;
    if (c.shot && !c.skipped) shots.push({ screen: c.screen, profile: slot.profile, form: slot.form, src: c.shot });
    else skipped.push({ screen: c.screen, profile: slot.profile, form: slot.form, reason: String(c.skipped || "no shot") });
  }
  return { shots, skipped };
}

/**
 * Fold a re-shoot into the skip list (#57): pairs (screen x profile x form) that were skipped and
 * are now shot move to `recovered`; the rest stay skipped (with the re-shoot's reason when it has one).
 * Shots of pairs that were not skipped are ignored, so a re-shoot never replaces a good image.
 */
export function foldRetry(skipped, again) {
  const key = (x) => `${x.screen}|${x.profile}|${x.form}`;
  const got = new Map(again.shots.map((s) => [key(s), s]));
  const why = new Map(again.skipped.map((s) => [key(s), s]));
  const recovered = [], still = [];
  for (const s of skipped) {
    if (got.has(key(s))) recovered.push(got.get(key(s)));
    else still.push(why.get(key(s)) || s);
  }
  return { recovered, skipped: still };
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
 * snapshot has its pair in every form with all images in the asset store, else it is re-shot.
 * @returns {{mode:"full"|"selective", shoot:string[], reuse:string[], fallback:Record<string,string>}}
 */
export function selectScreens({ catalog, plan, prev, forms, exists = fs.existsSync }) {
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
      const src = e.src || e.img || {};
      for (const k of ["default", "bryce", "defaultThumb", "bryceThumb"]) {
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

function git(dir, ...args) {
  const r = spawnSync("git", ["-C", dir, ...args], { encoding: "utf8" });
  return r.status === 0 ? r.stdout.trim() : null;
}

function runNode(cwd, args, env) {
  return new Promise((resolve) => {
    const p = spawn(process.execPath, args, { cwd, env, stdio: ["ignore", "inherit", "inherit"] });
    p.on("exit", (code) => resolve(code ?? 1));
  });
}

async function main() {
  const o = parseArgs(process.argv.slice(2));
  if (o.help || !o.f1Game) {
    console.log(fs.readFileSync(fileURLToPath(import.meta.url), "utf8").split("\n").slice(1, 20).map((l) => l.replace(/^\/\/ ?/, "")).join("\n"));
    process.exit(o.help ? 0 : 2);
  }
  const cfg = JSON.parse(fs.readFileSync(o.config, "utf8"));
  const audit = path.join(o.f1Game, "tools/ui/layout-audit.mjs");
  const help = spawnSync(process.execPath, [audit, "--help"], { cwd: o.f1Game, encoding: "utf8" });
  const bad = checkContract(o.f1Game, cfg.tool_contract || {}, (help.stdout || "") + (help.stderr || ""));
  const hudRuns = cfg.hud ? planHud(cfg.hud, { profiles: o.profiles, forms: o.forms }) : [];
  if (cfg.hud) bad.push(...checkHudContract(o.f1Game, cfg.hud, hudRuns, checkContract));
  // Flow-map edges come from the catalog's own open() routes (scripts/capture/flow-edges.mjs).
  let flowEdges;
  try {
    const catalog = await loadCatalog(o.f1Game, fs);
    flowEdges = deriveEdges(catalog);
    bad.push(...checkEdges(flowEdges, catalog.length, cfg.tool_contract?.flow_edges));
  } catch (e) { bad.push(`flow-map edges: ${e.message}`); }
  if (bad.length) {
    console.error(`f1-game tool contract changed:\n  - ${bad.join("\n  - ")}`);
    process.exit(3);
  }
  console.error(`tool contract ok (${flowEdges.length} flow-map edges)`);
  if (o.contractOnly) return;
  if (!o.out) throw new Error("--out is required");

  const sha = o.sha || git(o.f1Game, "rev-parse", "HEAD");
  const commitTime = Number(git(o.f1Game, "log", "-1", "--format=%ct")) * 1000 || null;
  const cells = cfg.cells.filter((c) => (!o.forms || o.forms.includes(c.form)) && (!o.profiles || o.profiles.includes(c.profile)));
  const list = spawnSync(process.execPath, [audit, "--list"], { cwd: o.f1Game, encoding: "utf8" });
  const catalog = parseScreenList(list.stdout || "");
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
  let selection = null, screens = universe;
  const hudIds = wantHud ? hudScreenIds(cfg.hud) : [];
  if (o.plan) {
    let planDoc = null;
    try { planDoc = JSON.parse(fs.readFileSync(o.plan, "utf8")); } catch (e) { console.error(`unreadable plan ${o.plan} (${e.message}): full capture`); }
    const prev = previousSnapshot(o.site || path.join(ROOT, "site"), o.state || path.join(ROOT, "state/last-capture.json"));
    // Reuse is judged over every configured form, not just --forms: publish.py carries a reused
    // screen's pairs in all forms, and the per-form jobs of capture-snapshot.yml (#40) must all
    // reach the same decision so their parts merge into one consistent selection.
    const sel = selectScreens({ catalog: universe, plan: planDoc, prev, forms: pairForms(cfg.cells) });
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
    if (batch) { screens = screens.filter((s) => batch.has(s)); if (!batch.has(HUD)) wantHud = false; }
  }

  const raw = path.join(o.out, "raw");
  fs.mkdirSync(raw, { recursive: true });
  const det = cfg.determinism || {};
  const hookCfg = {
    f1Game: o.f1Game,
    fixedTimeMs: det.fixed_time === "commit" ? commitTime : (typeof det.fixed_time === "number" ? det.fixed_time : null),
    seed: det.seed ?? null,
    reducedMotion: !!det.reduced_motion,
    freezeAnimations: !!det.freeze_animations,
    extraViewports: cfg.extra_viewports || [],
  };
  const lintCfg = cfg.lint || {};
  const lintBad = o.hook && lintCfg.enabled !== false ? checkLintContract(o.f1Game, cfg.tool_contract?.lint || {}) : ["lint disabled"];
  if (lintBad.length) console.error(`lint off: ${lintBad.join("; ")}`);
  hookCfg.lint = !lintBad.length;
  const env = { ...process.env };
  if (o.hook) {
    env.ARCHIVE_CAPTURE_HOOK = JSON.stringify(hookCfg);
    env.NODE_OPTIONS = `${env.NODE_OPTIONS || ""} --import=${pathToFileURL(path.join(HERE, "hook.mjs")).href}`.trim();
  } else {
    // Without the hook, archive-only viewports do not exist in the catalog.
    const extra = new Set((cfg.extra_viewports || []).map((v) => v.name));
    cells.splice(0, cells.length, ...cells.filter((c) => !extra.has(c.viewport)));
  }
  const t0 = Date.now();
  const gallery = (list, vps, dir) => runNode(o.f1Game, [audit, "--gallery", "--force", `--screens=${list.join(",")}`,
    `--viewports=${vps.join(",")}`, `--jobs=${o.jobs || cfg.jobs || 2}`, `--out=${dir}`], env);
  const keep = (list, dir) => {
    for (const s of list) {
      const dst = path.join(o.out, "images", s.profile, s.form, `${s.screen}.png`);
      fs.mkdirSync(path.dirname(dst), { recursive: true });
      fs.copyFileSync(path.join(dir, s.src), dst);
    }
  };
  let code = !screens.length ? 0 : await gallery(screens, cells.map((c) => c.viewport), raw);
  const mpath = path.join(raw, "manifest.json");
  if (!screens.length) fs.writeFileSync(mpath, JSON.stringify({ cells: [] }));
  if (!fs.existsSync(mpath)) { console.error(`layout-audit exited ${code} without a manifest`); process.exit(4); }
  const manifest = JSON.parse(fs.readFileSync(mpath, "utf8"));
  let { shots, skipped } = normalise(manifest, cells);
  keep(shots, raw);
  // #57: a flaky cell (page.click timeout, a race-start toast) should not sink the whole capture.
  // Re-shoot only the skipped pairs, in a fresh layout-audit process (fresh browser).
  const retried = [];
  for (let n = 1; n <= o.retrySkipped && skipped.length; n++) {
    const again = [...new Set(skipped.map((s) => s.screen))];
    const vps = cells.filter((c) => skipped.some((s) => s.profile === c.profile && s.form === c.form)).map((c) => c.viewport);
    const dir = path.join(o.out, `raw-retry${n}`);
    fs.mkdirSync(dir, { recursive: true });
    console.error(`retry ${n}: re-shooting ${skipped.length} skipped cell(s): ${skipped.map((s) => `${s.screen}@${s.profile}/${s.form}`).join(", ")}`);
    const rcode = await gallery(again, vps, dir);
    const rpath = path.join(dir, "manifest.json");
    const r = fs.existsSync(rpath) ? normalise(JSON.parse(fs.readFileSync(rpath, "utf8")), cells) : { shots: [], skipped: [] };
    const f = foldRetry(skipped, r);
    keep(f.recovered, dir);
    shots.push(...f.recovered);
    retried.push({ pass: n, cells: skipped.length, recovered: f.recovered.length, exit: rcode });
    skipped = f.skipped;
    // The folded outcome decides: a flake on a pair the re-run's cross-product added (fine on
    // the first pass) is not ours to count.
    if (!skipped.length) code = 0;
    console.error(`retry ${n}: recovered ${f.recovered.length}, still skipped ${skipped.length} (layout-audit exit ${rcode})`);
  }
  const seconds = Math.round((Date.now() - t0) / 1000);
  let hud = wantHud ? await runHud({ f1Game: o.f1Game, out: o.out, hud: cfg.hud, runs: hudRuns, hookCfg: o.hook ? { ...hookCfg, lint: false } : null }) : null;
  for (let n = 1; hud && n <= o.retrySkipped; n++) {
    const bad = hudRuns.filter((r) => hud.exits[r.profile] !== 0 || hud.skipped.some((s) => s.profile === r.profile));
    if (!bad.length) break;
    console.error(`hud retry ${n}: re-running ${bad.map((r) => r.profile).join(", ")}`);
    const r = await runHud({ f1Game: o.f1Game, out: o.out, hud: cfg.hud, runs: bad, hookCfg: o.hook ? { ...hookCfg, lint: false } : null });
    const redo = new Set(bad.map((b) => b.profile)), other = (x) => !redo.has(x.profile);
    hud = { ...hud, shots: [...hud.shots.filter(other), ...r.shots], skipped: [...hud.skipped.filter(other), ...r.skipped],
      errors: [...hud.errors.filter(other), ...r.errors], exits: { ...hud.exits, ...r.exits }, seconds: hud.seconds + r.seconds };
    retried.push({ pass: n, hud: [...redo], exits: r.exits });
  }
  if (hud) { shots.push(...hud.shots); skipped.push(...hud.skipped); }
  const names = new Map((manifest.screens || []).map((s) => [s.id, s.name]));
  const flow = {
    build: manifest.build ?? null,
    backend: "three WebGL2 (headless Chromium, software GL)",
    settingsSource: "f1-game tools/lib/bryce-phone.mjs (newest tests/data/settings-live-export-*.json)",
    nodes: screens.map((id) => ({ id, label: names.get(id) || id, category: areaFor(id), bryceShaped: false })).concat(hud?.nodes || []),
    // Every catalog screen of this snapshot: publish.py adds the reused ones back as nodes.
    edges: restrictEdges(flowEdges, universe),
  };
  fs.writeFileSync(path.join(o.out, "ui-flow-map.json"), JSON.stringify(flow, null, 1));
  const summary = {
    sha, commit_time_ms: commitTime, f1_game_build: manifest.build ?? null, screens, catalog: [...universe, ...hudIds], cells,
    started_at: startedAt.toISOString(), selection,
    shots: shots.length, skipped, retried, unstable: cfg.unstable || {}, layout_audit_exit: code, seconds,
    hud: hud && { exits: hud.exits, seconds: hud.seconds, shots: hud.shots.length, page_errors: hud.errors },
    determinism: o.hook ? hookCfg && { ...hookCfg, f1Game: undefined } : null,
  };
  if (hookCfg.lint) {
    const readRaw = (rel) => { try { return JSON.parse(fs.readFileSync(path.join(raw, rel), "utf8")); } catch { return null; } };
    const lint = buildLint({ manifest, cells, readRaw, sha, maxPerRule: lintCfg.max_per_rule });
    fs.writeFileSync(path.join(o.out, "lint.json"), JSON.stringify(lint));
    summary.lint = { ...lint.counts, cells: lint.cells.length, cells_without_lint: lint.cells_without_lint };
    console.error(`lint: ${lint.counts.error} error, ${lint.counts.warn} warn, ${lint.counts.info} info over ${lint.cells.length} cells`);
  } else summary.lint = { off: lintBad };
  fs.writeFileSync(path.join(o.out, "capture.json"), JSON.stringify(summary, null, 1));
  console.error(`captured ${shots.length} shots (${skipped.length} skipped) in ${seconds}s -> ${o.out}`);
  if (!shots.length && screens.length) process.exit(5);
  // A partial gallery is not a snapshot: fail so the workflow neither publishes it, advances
  // state/last-capture.json nor closes the issue (the next run retries the whole SHA).
  const hudExit = hud ? Object.values(hud.exits).find((c) => c !== 0) ?? 0 : 0;
  if (code !== 0 || hudExit !== 0 || skipped.length) {
    console.error(`partial capture (layout-audit exit ${code}, hud-mock exit ${hudExit}, ${skipped.length} cell(s) skipped): not publishing`);
    process.exit(6);
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((e) => { console.error(e.stack || String(e)); process.exit(1); });
}
