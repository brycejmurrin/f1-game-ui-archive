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
// Output, merged into the same tree as capture.mjs:
//   <out>/images/<profile>/<form>/hudmock-<set>-<cam>.png
//   <out>/raw-hud/<profile>/{dom,lint}/<cell>.json (with the hook's dom / hudLint: capture.mjs files them)
// hud-mock shoots at DPR 1 (CSS-pixel geometry), so the landscape HUD is 852x393, not @3x.
//
// Flags: --f1-game DIR (required)  --out DIR  --config FILE  --profiles a,b  --forms a,b
//   --contract-only  --no-hook (no determinism; noise baselines)
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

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
    lint: hookCfg.hudLint ? path.join(side, "lint", `${cell}.json`) : null };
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
  const help = spawnSync(process.execPath, [TOOL, "--help"], { cwd: f1Game, encoding: "utf8" });
  const bad = checkContract(f1Game, hud.tool_contract || {}, (help.stdout || "") + (help.stderr || ""))
    .map((m) => m.replace("layout-audit --help", "hud-mock --help"));
  if (bad.length) return bad;   // a missing tool cannot answer --list
  for (const r of runs) {
    const l = spawnSync(process.execPath, hudArgs(hud, r, "artifacts/archive-hud/list").concat("--list"), { cwd: f1Game, encoding: "utf8" });
    if (l.status !== 0) { bad.push(`hud-mock --list failed for ${r.profile}: ${(l.stderr || l.stdout).trim().split("\n").pop()}`); continue; }
    bad.push(...checkList(l.stdout, [r]));
  }
  return bad;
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
  const all = { shots: [], skipped: [], errors: [], exits: {} };
  for (const run of runs) {
    const rel = path.join("artifacts", "archive-hud", run.profile);
    const abs = path.join(f1Game, rel);
    fs.rmSync(abs, { recursive: true, force: true });
    // Shot-time sidecars (hook.mjs -> dom.mjs): <out>/raw-hud/<profile>/{dom,lint}/<hud-mock cell id>.json.
    const side = path.join(out, "raw-hud", run.profile);
    fs.rmSync(side, { recursive: true, force: true });
    const env = { ...process.env };
    if (hookCfg) {
      env.ARCHIVE_CAPTURE_HOOK = JSON.stringify({ ...hookCfg, extraViewports: [], ownerWindow: run.ownerWindow, sideDir: side });
      env.NODE_OPTIONS = `${env.NODE_OPTIONS || ""} --import=${pathToFileURL(path.join(HERE, "hook.mjs")).href}`.trim();
    } else if (run.ownerWindow) {
      console.error(`hud: --no-hook shoots ${run.profile} without the owner seed (looks like default)`);
    }
    console.error(`hud: ${run.profile} (${run.cells.map((c) => c.device).join(", ")}): ${run.expect.length} shots`);
    const code = await runNode(f1Game, hudArgs(hud, run, rel), env);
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
    nodes.push({ id: screenId(set, cam), label: `Race HUD (mock) — ${set}, ${cam} camera`, category: "In-Race / Post-Race", bryceShaped: false });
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
