#!/usr/bin/env node
// hud.mjs — the deterministic race-HUD shots for the archive (issue #5 sections 1 and 3).
//
//   node scripts/capture/hud.mjs --f1-game ../f1-game --out capture/
//   node scripts/capture/hud.mjs --f1-game ../f1-game --contract-only
//
// f1-game's own tools/shot/hud-mock.mjs does the shooting: it boots one race per pointer type,
// hides the 3D canvases (black background), HOLDS the requestAnimationFrame loop and paints mocked
// widgets, so a shot is DOM only and the same on every run (no software-GL frame in it). The archive
// shoots its `shipped` and `all-on` sets on the main cameras for every cell in config/capture.json
// `hud.cells` (profile x form -> hud-mock device). hud-mock has no profile flag, so the `bryce` run
// preloads scripts/capture/hook.mjs with `ownerWindow` (his live settings export seeded into every
// context). hud-mock's applyCell then sets the cell's own knobs (HUD style, layout, scales, elements,
// camera) on top, so the bryce HUD differs from default only where his settings reach outside them.
//
// A cell may carry `viewport` { width, height }: its device is then shot at that window size (hook.mjs hudViewportSwaps).
// bryce/desktop uses it: his computer's 1728x1117 is not in hud-mock's device table.
//
// Output, merged into the same tree as capture.mjs:
//   <out>/images/<profile>/<form>/hudmock-<set>-<cam>.png
//   <out>/raw-hud/<profile>/{dom,lint}/<cell>.json (with the hook's dom / hudLint: capture.mjs files them)
// hud-mock shoots at DPR 1 (CSS-pixel geometry), so the landscape HUD is 852x393, not @3x.
//
// Flags: --f1-game DIR (required)  --out DIR  --config FILE  --profiles a,b  --forms a,b
//   --contract-only  --no-hook (no determinism; noise baselines)
import { spawn, spawnSync } from "node:child_process";
import os from "node:os";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { childEnv } from "./child-env.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const TOOL = "tools/shot/hud-mock.mjs";
export const PREFIX = "hudmock";

/** Archive screen id of one hud-mock set x camera. */
export const screenId = (set, cam) => `${PREFIX}-${set}-${cam}`;

/** hud-mock's cell id for (device, cam, set) when no scale/preset knob is given (planCells). */
export const mockCellId = (device, cam, set) => `${device}-${cam}-${set}`;

/** The archive's HUD plan: one hud-mock run per profile (owner seeding is per process). */
export function planHud(hud, { profiles = null, forms = null } = {}) {
  const cells = (hud.cells || []).filter((c) => (!profiles || profiles.includes(c.profile)) && (!forms || forms.includes(c.form)));
  const runs = [];
  for (const c of cells) {
    let r = runs.find((x) => x.profile === c.profile);
    if (!r) runs.push(r = { profile: c.profile, ownerWindow: hud.owner_profiles?.[c.profile] ?? null, cells: [] });
    if (r.cells.some((x) => x.device === c.device)) throw new Error(`hud.cells: ${c.profile} has device ${c.device} twice`);
    r.cells.push(c);
  }
  for (const r of runs) {
    const sized = r.cells.filter((c) => c.viewport);   // cells shot at a window f1-game's device table has not got
    if (sized.length) r.viewports = Object.fromEntries(sized.map((c) => [c.device, c.viewport]));
    r.expect = [];
    for (const c of r.cells) for (const cam of hud.cams) for (const set of hud.sets)
      r.expect.push({ id: mockCellId(c.device, cam, set), screen: screenId(set, cam), profile: c.profile, form: c.form });
  }
  return runs;
}

/** hud-mock argv for one run (relative --out: hud-mock refuses one outside artifacts/ or scratch/). */
export function hudArgs(hud, run, outRel) {
  return [TOOL, `--devices=${run.cells.map((c) => c.device).join(",")}`, `--cams=${hud.cams.join(",")}`,
    `--sets=${hud.sets.join(",")}`, "--no-boxes", "--no-cache", "--format=png", "--json", `--out=${outRel}`];
}

/** Match hud-mock's report rows to the planned archive slots. */
export function normaliseHud(report, run) {
  const rows = new Map((report?.cells || []).map((r) => [r.id, r]));
  const shots = [], skipped = [], errors = [];
  for (const e of run.expect) {
    const row = rows.get(e.id);
    if (!row || !row.shot) { skipped.push({ screen: e.screen, profile: e.profile, form: e.form, reason: row ? "no shot" : `hud-mock has no cell ${e.id}` }); continue; }
    shots.push({ screen: e.screen, profile: e.profile, form: e.form, src: row.shot, cell: e.id });
    const errs = [...(row.applyErrors || []), ...(row.pageErrors || [])];
    if (errs.length) errors.push({ screen: e.screen, profile: e.profile, form: e.form, errors: errs });
  }
  return { shots, skipped, errors };
}

/** Sidecar files of one hud-mock shot (dom.mjs hudSidecars writes them): null where that sidecar is off. */
export function hudSidecars(side, cell, hookCfg = {}) {
  return { dom: hookCfg.dom ? path.join(side, "dom", `${cell}.json`) : null,
    lint: hookCfg.hudLint ? path.join(side, "lint", `${cell}.json`) : null,
    // dom.mjs hudMirrorState at the shot (diagnostic; capture.json shot_state[].hud_mock)
    state: path.join(side, "state", `${cell}.json`) };
}

/** Does `hud-mock --list` still plan exactly the cells the archive expects? Problems, empty = ok. */
export function checkList(listText, runs) {
  const got = new Set(listText.split("\n").map((l) => l.trim()).filter((l) => l && !l.startsWith("[")));
  const bad = [];
  for (const r of runs) for (const e of r.expect) if (!got.has(e.id)) bad.push(`hud-mock --list no longer plans ${e.id}`);
  return bad;
}

/** Tool contract for hud-mock (files, --help flags, exports, and a --list dry run of every run). */
export function checkHudContract(f1Game, hud, runs, checkContract) {
  const help = spawnSync(process.execPath, [TOOL, "--help"], { cwd: f1Game, env: childEnv(), encoding: "utf8" });
  const bad = checkContract(f1Game, hud.tool_contract || {}, (help.stdout || "") + (help.stderr || ""))
    .map((m) => m.replace("layout-audit --help", "hud-mock --help"));
  if (bad.length) return bad;   // a missing tool cannot answer --list
  for (const r of runs) {
    const l = spawnSync(process.execPath, hudArgs(hud, r, "artifacts/archive-hud/list").concat("--list"), { cwd: f1Game, env: childEnv(), encoding: "utf8" });
    if (l.status !== 0) { bad.push(`hud-mock --list failed for ${r.profile}: ${(l.stderr || l.stdout).trim().split("\n").pop()}`); continue; }
    bad.push(...checkList(l.stdout, [r]));
  }
  return bad;
}

// ── the in-race HUD screens of the gallery (hudtouch, hudbuttons, hudmanual, pause; #74) ──────────
// hud-mock above is the deterministic record: no race, by construction. The gallery's live-race
// screens are the "HUD in race" record, but f1-game's gallery boots every page with render() off
// (__apex.headless(true)) and #game hidden (tools/ui/menu-capture.mjs bootPage), so they were shot
// over black, or over a stale garage frame. For a screen whose layout-audit root is in
// config hud.in_race.roots and that runs over a live race, hook.mjs calls prepareRaceHud right
// before layout-audit measures it:
//   1. poseRaceHud: sim frozen with the player at a fixed lap fraction, speed and lateral, game
//      camera snapped, so the frame and the HUD readouts do not depend on runner speed;
//   2. renderRaceScene: one real frame of the track behind the HUD (the same steps as f1-game's own
//      HUD survey, tools/shot/hud-survey.mjs: render on, two frames, the soft-GL present, render off);
//   3. raceFrameStats: the frame is the track, not black; re-rendered until lit or lit.wait_ms. On a page
//      with no soft-present overlay (three.js TLX on WebGL: no #game-soft) #game is sampled inside the
//      present instead (renderRaceScene), since read back later it is a cleared buffer, black.
// unposeRaceHud puts the sim, render() and #game back at the next screen start.

/** Hook options for the in-race HUD (config hud.in_race), or null when off. */
export function raceHudConfig(h) {
  if (!h || h.enabled === false) return null;
  const n = (v, d) => (typeof v === "number" && Number.isFinite(v) ? v : d);
  return { roots: Array.isArray(h.roots) ? h.roots : ["#hud", "#pausemenu"], frac: n(h.frac, 0.2), speed: n(h.speed, 45), lateral: n(h.lateral, 0),
    keepState: Array.isArray(h.keep_state) ? h.keep_state : [],
    presentTimeoutMs: n(h.present_timeout_ms, 15000), minMean: n(h.lit?.min_mean, 24), maxDark: n(h.lit?.max_dark, 0.7), waitMs: n(h.lit?.wait_ms, 20000),
    ...(h.lit?.screens ? { litScreens: h.lit.screens } : {}) };
}

/** The options for one screen: its own lit thresholds (config hud.in_race.lit.screens.<id>) over the common ones. */
export function raceHudFor(o, screen) {
  const s = o?.litScreens?.[screen];
  return s ? { ...o, minMean: s.min_mean ?? o.minMean, maxDark: s.max_dark ?? o.maxDark } : o;
}

/** Does this screen set its own race moment (config hud.in_race.keep_state: exact id or 'prefix*')? */
export const keepsRaceState = (screen, pats = []) => !!screen
  && pats.some((p) => (p.endsWith("*") ? screen.startsWith(p.slice(0, -1)) : p === screen));

/** In-page: hold the live race at one pose for the shot. The gallery's recipes jump the car and
 *  then wait wall-clock time with the sim running, so speed, gaps and the view depended on runner
 *  speed. null when no race is live (title, SurveyHud fakes, results). keep: the screen's own recipe put the
 *  car where the picture needs it (a pit box, a red-flag grid): freeze it there, no jump. */
export function poseRaceHud({ frac, speed, lateral, keep = false }) {
  const a = globalThis.__apex;
  let info = null;
  try { info = a?.info?.(); } catch { /* old tree */ }
  if (!a?.jump || !info?.track || !(info.state === "race" || info.state === "count")) return null;
  const undo = (globalThis.__archiveHudUndo ||= {});
  if (!("frozen" in undo)) undo.frozen = !!a.freeze?.();
  if (keep) { a.freeze?.(true); return { kept: true, frozen: true }; }
  a.freeze?.(false);
  const j = a.jump(frac, speed, lateral);
  a.freeze?.(true);
  try { a.snapCam?.(); } catch { /* no player */ }
  try { a.refreshHud?.(true); } catch { /* old tree */ }
  return { frac, speed, lateral, frozen: true, jumped: !!j };
}

/** In-page: one real frame of the track behind the screen (render on, two frames, the soft-GL
 *  present, render off again so later waits do not keep painting). null off-race. */
export async function renderRaceScene({ timeoutMs = 15000 } = {}) {
  const a = globalThis.__apex;
  let info = null;
  try { info = a?.info?.(); } catch { /* old tree */ }
  if (!a || !info?.track || !document.body.classList.contains("in-race")) return null;
  const g = document.getElementById("game");
  const undo = (globalThis.__archiveHudUndo ||= {});
  const soft = document.getElementById("game-soft");
  if (!("scene" in undo)) undo.scene = { hidden: !!g && g.style.visibility === "hidden", softHidden: !!soft && soft.style.visibility === "hidden", headless: !!a.headless?.() };
  if (g) g.style.visibility = "";
  if (soft) soft.style.visibility = "";   // hook.mjs resetBackdrop hid it at the screen start (#129 W3)
  a.headless?.(false);
  for (let i = 0; i < 2; i++) await new Promise((r) => requestAnimationFrame(() => setTimeout(r, 0)));
  let presented = null, frame = null;
  // No soft-present overlay on this page (three.js TLX on its WebGL leg: f1-game turns the 2D blit off there,
  // so there is no #game-soft): #game composites for real, but its drawing buffer is cleared after the
  // present, so a later drawImage (raceFrameStats) reads black although the shot shows the track. Sample #game
  // inside f1-game's own present fence instead: awaitSoftPresent(ms, "frame") resolves from inside present(),
  // and this continuation runs before the compositor clears it (GLX/TLX SAVE SCREENSHOT contract).
  const gfx = typeof GLX !== "undefined" ? GLX : null;   // f1-game's bare lexical global; the bound backend's descriptors
  const softOff = !!gfx && typeof gfx.softPresent === "function" && !gfx.softPresent() && typeof gfx.awaitSoftPresent === "function";
  try {
    if (softOff) {
      presented = await gfx.awaitSoftPresent(timeoutMs, "frame");
      if (presented === "frame" && g) frame = { ...sampleCanvas(g), at: "present" };
    } else presented = await a.awaitPresent?.(timeoutMs);
  } catch (e) { presented = `error: ${String(e?.message || e).slice(0, 80)}`; }
  if (undo.scene.headless) a.headless?.(true);
  return { track: info.track, state: info.state ?? null, presented: presented ?? null, ...(softOff ? { soft: false } : {}), ...(frame ? { frame } : {}) };
  /** 32x20 sample of a canvas: mean of max(r,g,b) and the share of near-black cells (as raceFrameStats). */
  function sampleCanvas(cv) {
    const c = document.createElement("canvas"); c.width = 32; c.height = 20;
    const x = c.getContext("2d");
    x.drawImage(cv, 0, 0, 32, 20);
    const d = x.getImageData(0, 0, 32, 20).data;
    let sum = 0, dark = 0;
    for (let i = 0; i < d.length; i += 4) { const l = Math.max(d[i], d[i + 1], d[i + 2]); sum += l; if (l < 20) dark++; }
    return { canvas: cv.id, mean: Math.round(sum / (d.length / 4)), dark: Math.round((dark / (d.length / 4)) * 100) / 100 };
  }
}

/** In-page, at the next screen start: the sim runs again (the next recipe reuses the live race),
 *  and render() / #game are back to how the gallery booted them. */
export function unposeRaceHud() {
  const u = globalThis.__archiveHudUndo;
  if (!u) return false;
  delete globalThis.__archiveHudUndo;
  const a = globalThis.__apex;
  if ("frozen" in u) a?.freeze?.(!!u.frozen);
  if (u.scene) {
    const g = document.getElementById("game");
    if (g && u.scene.hidden) g.style.visibility = "hidden";
    const soft = document.getElementById("game-soft");
    if (soft && u.scene.softHidden) soft.style.visibility = "hidden";
    if (u.scene.headless) a?.headless?.(true);
  }
  return true;
}

/** In-page: is the 3D canvas showing the track? A 32x20 sample of #game-soft (the soft-GL present
 *  overlay) and #game: mean of max(r,g,b) and the share of near-black cells, for the brighter one.
 *  null when there is no visible game canvas. */
export function raceFrameStats() {
  const pick = ["game-soft", "game"].map((id) => document.getElementById(id))
    .filter((c) => c && c.width > 1 && c.height > 1 && getComputedStyle(c).visibility !== "hidden" && getComputedStyle(c).display !== "none");
  let best = null;
  for (const g of pick) {
    const c = document.createElement("canvas"); c.width = 32; c.height = 20;
    const x = c.getContext("2d");
    try { x.drawImage(g, 0, 0, 32, 20); } catch { continue; }
    const d = x.getImageData(0, 0, 32, 20).data;
    let sum = 0, dark = 0;
    for (let i = 0; i < d.length; i += 4) { const l = Math.max(d[i], d[i + 1], d[i + 2]); sum += l; if (l < 20) dark++; }
    const s = { canvas: g.id, mean: Math.round(sum / (d.length / 4)), dark: Math.round((dark / (d.length / 4)) * 100) / 100 };
    if (!best || s.mean > best.mean) best = s;
  }
  return best;
}

/** Is a frame sample the track (not black, not a blank clear)? */
export const frameLit = (s, o) => !!s && s.mean >= o.minMean && s.dark <= o.maxDark;

/**
 * Node side, from hook.mjs right before layout-audit measures a screen (its collectDomInfo):
 * pose, render, check. Returns the shot-state record { pose, scene, frame: { lit, mean, dark,
 * waited_ms, renders } }, or null for a screen it does not touch. Never throws.
 */
export async function prepareRaceHud(evaluate, root, o, screen = null) {
  if (!o || !o.roots.includes(root)) return null;
  const msg = (e) => String(e?.message || e).split("\n")[0].slice(0, 120);
  let pose;
  try { pose = await evaluate(poseRaceHud, { frac: o.frac, speed: o.speed, lateral: o.lateral, keep: keepsRaceState(screen, o.keepState) }); } catch (e) { return { error: `pose: ${msg(e)}` }; }
  if (!pose) return null;   // no live race behind this screen
  const t0 = Date.now();
  let scene = null, renders = 0, s = null;
  const render = async (ms) => {
    try { scene = await evaluate(renderRaceScene, { timeoutMs: ms }); } catch (e) { scene = { error: msg(e) }; }
    renders++;
  };
  // The frame: sampled inside the present when the page has no soft overlay (renderRaceScene), else read
  // back afterwards from #game-soft / #game (raceFrameStats).
  const stats = async () => (scene?.frame ? (({ at, ...f }) => f)(scene.frame) : await evaluate(raceFrameStats).catch(() => null));
  await render(o.presentTimeoutMs);
  const tLit = Date.now();
  s = await stats();
  while (!frameLit(s, o) && Date.now() - tLit < o.waitMs) {
    await render(Math.max(1000, Math.min(o.presentTimeoutMs, o.waitMs - (Date.now() - tLit))));
    s = await stats();
  }
  return { pose, scene, frame: { lit: frameLit(s, o), ...(s || { canvas: null }), render_ms: tLit - t0, waited_ms: Date.now() - tLit, renders } };
}

/** How many Chromium processes are running (ps), or null where ps is not available. Diagnostic only. */
export function chromiumProcs(ps = () => spawnSync("ps", ["-e", "-o", "comm="], { encoding: "utf8" })) {
  try {
    const r = ps();
    if (r.status !== 0 || typeof r.stdout !== "string") return null;
    return r.stdout.split("\n").filter((l) => /chrom|headless_shell/i.test(l)).length;
  } catch { return null; }
}

function runNode(cwd, args, env) {
  return new Promise((resolve) => {
    const p = spawn(process.execPath, args, { cwd, env, stdio: ["ignore", "ignore", "inherit"] });
    p.on("exit", (code) => resolve(code ?? 1));
  });
}

/**
 * Shoot every planned run into <out>/images. Returns { shots, skipped, errors, exits, seconds, nodes }.
 * hookCfg: capture.mjs's ARCHIVE_CAPTURE_HOOK object (determinism), or null for --no-hook.
 */
export async function runHud({ f1Game, out, hud, runs, hookCfg }) {
  const t0 = Date.now();
  const all = { shots: [], skipped: [], errors: [], exits: {}, boot: [] };
  for (const run of runs) {
    const rel = path.join("artifacts", "archive-hud", run.profile);
    const abs = path.join(f1Game, rel);
    fs.rmSync(abs, { recursive: true, force: true });
    // Shot-time sidecars (hook.mjs -> dom.mjs): <out>/raw-hud/<profile>/{dom,lint}/<hud-mock cell id>.json.
    const side = path.join(out, "raw-hud", run.profile);
    fs.rmSync(side, { recursive: true, force: true });
    const env = childEnv();   // allow-listed: f1-game code never sees a token (#37)
    if (hookCfg) {
      env.ARCHIVE_CAPTURE_HOOK = JSON.stringify({ ...hookCfg, extraViewports: [], ownerWindow: run.ownerWindow, hudViewports: run.viewports ?? null, sideDir: side, hudQuietMs: hud.quiet_ms ?? 0, hudCalmRadio: !!hud.calm_radio });
      env.NODE_OPTIONS = `${env.NODE_OPTIONS || ""} --import=${pathToFileURL(path.join(HERE, "hook.mjs")).href}`.trim();
    } else if (run.ownerWindow) {
      console.error(`hud: --no-hook shoots ${run.profile} without the owner seed (looks like default)`);
    }
    console.error(`hud: ${run.profile} (${run.cells.map((c) => c.device).join(", ")}): ${run.expect.length} shots`);
    // the runner around each hud-mock run (diagnostic, capture.json hud.boot): browser processes left before / after it,
    // load and its length (#178's third red self-test: one profile's desktop hud-mock booted in 6 s vs 76 s)
    const before = { chromium: chromiumProcs(), load1: Math.round(os.loadavg()[0] * 100) / 100 }, tr = Date.now();
    const code = await runNode(f1Game, hudArgs(hud, run, rel), env);
    all.boot.push({ profile: run.profile, seconds: Math.round((Date.now() - tr) / 1000), cores: os.cpus().length, before,
      after: { chromium: chromiumProcs(), load1: Math.round(os.loadavg()[0] * 100) / 100 } });
    all.exits[run.profile] = code;
    const rpath = path.join(abs, "report.json");
    const report = fs.existsSync(rpath) ? JSON.parse(fs.readFileSync(rpath, "utf8")) : null;
    const n = normaliseHud(report, run);
    if (hookCfg) for (const s of n.shots) Object.assign(s, hudSidecars(side, s.cell, hookCfg));
    for (const s of n.shots) {
      const dst = path.join(out, "images", s.profile, s.form, `${s.screen}.png`);
      fs.mkdirSync(path.dirname(dst), { recursive: true });
      fs.copyFileSync(path.join(f1Game, s.src), dst);
    }
    all.shots.push(...n.shots); all.skipped.push(...n.skipped); all.errors.push(...n.errors);
  }
  const nodes = [];
  for (const set of hud.sets) for (const cam of hud.cams)
    nodes.push({ id: screenId(set, cam), label: `Race HUD mock (no race, on black) — ${set}, ${cam} camera`, category: "In-Race / Post-Race", bryceShaped: false });
  return { ...all, seconds: Math.round((Date.now() - t0) / 1000), nodes };
}

async function main() {
  const { parseArgs, checkContract, hookConfig } = await import("./capture.mjs");
  const argv = process.argv.slice(2);
  const o = parseArgs(argv);
  if (o.help || !o.f1Game) { console.log(fs.readFileSync(fileURLToPath(import.meta.url), "utf8").split("\n").slice(1, 21).map((l) => l.replace(/^\/\/ ?/, "")).join("\n")); process.exit(o.help ? 0 : 2); }
  const cfg = JSON.parse(fs.readFileSync(o.config, "utf8"));
  if (!cfg.hud) throw new Error(`${o.config} has no "hud" block`);
  const runs = planHud(cfg.hud, { profiles: o.profiles, forms: o.forms });
  const bad = checkHudContract(o.f1Game, cfg.hud, runs, checkContract);
  if (bad.length) { console.error(`f1-game tool contract changed:\n  - ${bad.join("\n  - ")}`); process.exit(3); }
  console.error("hud-mock contract ok");
  if (o.contractOnly) return;
  if (!o.out) throw new Error("--out is required");
  const det = cfg.determinism || {};
  const ct = Number(spawnSync("git", ["-C", o.f1Game, "log", "-1", "--format=%ct"], { encoding: "utf8" }).stdout) * 1000 || null;
  const hookCfg = o.hook ? hookConfig(det, { f1Game: o.f1Game, commitTime: ct }) : null;
  const r = await runHud({ f1Game: o.f1Game, out: o.out, hud: cfg.hud, runs, hookCfg });
  fs.mkdirSync(o.out, { recursive: true });
  fs.writeFileSync(path.join(o.out, "hud.json"), JSON.stringify({ ...r, nodes: undefined }, null, 1));
  console.error(`hud: ${r.shots.length} shots (${r.skipped.length} skipped, ${r.errors.length} with page errors) in ${r.seconds}s`);
  if (r.skipped.length || Object.values(r.exits).some((c) => c !== 0)) process.exit(6);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((e) => { console.error(e.stack || String(e)); process.exit(1); });
}
