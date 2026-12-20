#!/usr/bin/env node
// capture-candidate.mjs — capture an UNSHIPPED f1-game UI (a working tree, branch, PR or SHA) the same
// way the scheduled snapshots do, so an agent can compare its design idea with the archived baseline.
//
//   node scripts/capture/capture-candidate.mjs --f1-game ../f1-game                # your working tree (dirty is fine)
//   node scripts/capture/capture-candidate.mjs --ref 13801                         # an f1-game PR number
//   node scripts/capture/capture-candidate.mjs --ref my-branch --screens title,settings --cells default/landscape
//
// What it does (no second capture path):
//   1. picks screens: --screens ids | all | changed (default: changed vs the baseline snapshot's f1-game
//      SHA, via the detector's UI path rules + scripts/capture/plan.mjs);
//   2. runs scripts/capture/capture.mjs (layout-audit --gallery, which serves the tree itself) with
//      config/capture.json narrowed to --cells;
//   3. runs scripts/publish/publish.py --candidate: candidates/<id>/{meta.json, compare/, flow-map/,
//      assets/, capture/} — the snapshot meta.json shape plus `candidate: {ref, sha, dirty, base_snapshot}`;
//   4. runs whatever review tools exist (review-compare.py, lint, diff) and prints the next commands.
//
// Local only (candidates/ is gitignored) unless --publish: then the product goes to site/candidates/<id>/
// (images in its own assets/, which --pack-site's GC never sees), outside site/snapshots, the landing pages and state/last-capture.json.
//
// Flags: --f1-game DIR | --ref REF   --screens ids|all|changed   --cells profile/form,form,profile,viewport
//   --base SNAPSHOT_ID (default: state/last-capture.json)   --id ID   --jobs N   --publish   --dry-run
//   --no-review   --src DIR (clone for --ref; default .candidate-src/f1-game)   --raw-out DIR (CI capture job, #37: write
//   only the capture DATA + candidate.json + entry.json there; scripts/publish/publish-candidate.mjs builds the pages)
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { readCatalog } from "./f1-catalog.mjs";
import { exportRaw, hardenTree } from "./candidate-safety.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "../..");
const REPO_URL = "https://github.com/brycejmurrin/f1-game";

export function parseArgs(argv) {
  const o = { screens: "changed", cells: null, publish: false, dryRun: false, review: true, jobs: null };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const val = () => { const v = a.includes("=") ? a.slice(a.indexOf("=") + 1) : argv[++i]; if (v == null || v === "") throw new Error(`${a} needs a value`); return v; };
    const key = a.replace(/^--/, "").split("=")[0];
    switch (key) {
      case "f1-game": o.f1Game = path.resolve(val()); break;
      case "ref": o.ref = val(); break;
      case "screens": o.screens = val(); break;
      case "cells": o.cells = val().split(",").map((s) => s.trim()).filter(Boolean); break;
      case "base": o.base = val(); break;
      case "id": o.id = val(); break;
      case "jobs": o.jobs = Number(val()); break;
      case "src": o.src = path.resolve(val()); break;
      case "out-root": o.outRoot = path.resolve(val()); break;
      case "publish": o.publish = true; break;
      case "raw-out": o.rawOut = path.resolve(val()); break;
      case "dry-run": o.dryRun = true; break;
      case "no-review": o.review = false; break;
      case "help": case "h": o.help = true; break;
      default: throw new Error(`unknown flag ${a}`);
    }
  }
  if (o.help) return o;
  if (!!o.f1Game === !!o.ref) throw new Error("give exactly one of --f1-game DIR or --ref REF");
  if (o.screens === "changed-vs-baseline") o.screens = "changed";
  if (o.rawOut && o.publish) throw new Error("--raw-out and --publish are exclusive (the publish job builds the pages from --raw-out data)");
  if (o.id && !/^[\w.-]+$/.test(o.id)) throw new Error(`--id: only letters, digits, '.', '_' and '-' (${o.id})`);
  if (o.jobs != null && !(o.jobs > 0)) throw new Error("--jobs needs a positive number");
  return o;
}

/** git fetch refspec + label for --ref: a PR number, a full/short SHA or a branch/tag name. */
export function refSpec(ref) {
  if (/^#?\d{1,6}$/.test(ref)) return { fetch: `pull/${ref.replace("#", "")}/head`, label: `PR #${ref.replace("#", "")}` };
  if (/^[0-9a-f]{7,40}$/i.test(ref)) return { fetch: ref, label: ref };
  return { fetch: ref, label: ref };
}

/**
 * Narrow config/capture.json cells. Each token matches a cell's "profile/form", its form, its profile or
 * its viewport name. Unknown tokens are an error (an agent typo must not silently shoot nothing/everything).
 */
export function selectCells(cells, tokens) {
  if (!tokens || !tokens.length || tokens.includes("all")) return cells;
  const hit = (c, t) => t === `${c.profile}/${c.form}` || t === c.form || t === c.profile || t === c.viewport;
  const unknown = tokens.filter((t) => !cells.some((c) => hit(c, t)));
  if (unknown.length) throw new Error(`--cells: no cell matches ${unknown.join(", ")} (cells: ${cells.map((c) => `${c.profile}/${c.form}`).join(", ")})`);
  return cells.filter((c) => tokens.some((t) => hit(c, t)));
}

/**
 * Screens to shoot. mode "changed": UI-affecting files (isUi) changed vs the baseline go through planFn
 * (plan.mjs); without a planner or a baseline diff, every screen (conservative, like the scheduled run).
 */
export function selectScreens({ screens: spec, catalog, changed, isUi, planFn, screenRoots, ownership }) {
  if (spec === "all") return { mode: "all", screens: catalog, reasons: { "*": "--screens all" } };
  if (spec !== "changed") {
    const want = spec.split(",").map((s) => s.trim()).filter(Boolean);
    const unknown = want.filter((s) => !catalog.includes(s));
    if (unknown.length) throw new Error(`--screens: not in this tree's catalog: ${unknown.join(", ")}`);
    return { mode: "some", screens: want, reasons: { "*": "--screens list" } };
  }
  if (changed == null) return { mode: "all", screens: catalog, reasons: { "*": "no baseline diff available: all screens" } };
  const ui = isUi ? changed.filter(isUi) : changed;
  if (!ui.length) return { mode: "none", screens: [], reasons: { "*": `${changed.length} changed file(s), none UI-affecting` } };
  if (!planFn || !screenRoots || !ownership) return { mode: "all", screens: catalog, reasons: { "*": "no screen planner (plan.mjs / ownership baseline): all screens" } };
  const p = planFn(ui, screenRoots, ownership, {});
  return { ...p, screens: p.screens.filter((s) => catalog.includes(s)) };
}

export function candidateId({ sha, dirty, ref, now = new Date() }) {
  const t = now.toISOString().replace(/[-:]/g, "").slice(0, 13).replace("T", "-");
  const tag = ref && !/^[0-9a-f]{7,40}$/i.test(ref) ? "-" + ref.replace(/^#/, "pr").replace(/[^\w.-]+/g, "_").slice(0, 40) : "";
  return `${t}-${sha.slice(0, 10)}${dirty ? "-dirty" : ""}${tag}`;
}

/** Review tools on main (ui-lint, snapshot diff, review-compare + digest); run the ones present. */
export function reviewCommands(root, { baseSnapshot, candidateDir }) {
  const rel = path.relative(root, candidateDir) || ".";
  const tools = [
    { file: "scripts/agent/ui-lint.py", cmd: ["python3", "scripts/agent/ui-lint.py", "--baseline", baseSnapshot, "--candidate", rel] },
    { file: "scripts/site/build-snapshot-diff.py", cmd: ["python3", "scripts/site/build-snapshot-diff.py", "--candidate", rel, "--baseline", baseSnapshot] },
    { file: "scripts/agent/review-compare.py", cmd: ["python3", "scripts/agent/review-compare.py", baseSnapshot, rel, "--out", path.join(rel, "review"), "--digest"] },
  ];
  return tools.map((t) => ({ ...t, present: fs.existsSync(path.join(root, t.file)) }));
}

function sh(cmd, args, opts = {}) {
  const r = spawnSync(cmd, args, { encoding: "utf8", ...opts });
  return { code: r.status ?? 1, out: (r.stdout || "").trim(), err: (r.stderr || "").trim() };
}
const git = (dir, ...a) => sh("git", ["-C", dir, ...a]);
const log = (...a) => console.error("[candidate]", ...a);

function readBase(o) {
  if (o.base) {
    const m = path.join(ROOT, "site/snapshots", o.base, "meta.json");
    if (!fs.existsSync(m)) throw new Error(`--base: no ${path.relative(ROOT, m)}`);
    const j = JSON.parse(fs.readFileSync(m, "utf8"));
    return { id: j.snapshot_id, sha: j.sha };
  }
  const s = JSON.parse(fs.readFileSync(path.join(ROOT, "state/last-capture.json"), "utf8"));
  return { id: s.snapshot_id, sha: s.last_captured_sha };
}

function prepareRef(o) {
  const dir = o.src || path.join(ROOT, ".candidate-src/f1-game");
  if (!fs.existsSync(path.join(dir, ".git"))) {
    log(`cloning ${REPO_URL} (read-only, blobless) -> ${path.relative(ROOT, dir)}`);
    fs.mkdirSync(path.dirname(dir), { recursive: true });
    const r = sh("git", ["clone", "-q", "--filter=blob:none", "--no-checkout", REPO_URL, dir], { stdio: ["ignore", "inherit", "inherit"] });
    if (r.code) throw new Error("clone failed");
  }
  const spec = refSpec(o.ref);
  let r = git(dir, "fetch", "-q", "origin", spec.fetch);
  if (r.code && spec.fetch === o.ref) r = git(dir, "fetch", "-q", "origin", `refs/heads/${o.ref}`);
  if (r.code) throw new Error(`cannot fetch ${spec.label}: ${r.err}`);
  r = git(dir, "checkout", "-q", "--detach", "--force", "FETCH_HEAD");
  if (r.code) throw new Error(`checkout failed: ${r.err}`);
  return { dir, label: spec.label };
}

function ensureDeps(dir) {
  if (fs.existsSync(path.join(dir, "node_modules/playwright"))) return;
  log("installing f1-game dependencies (npm ci --ignore-scripts)");
  const r = spawnSync("npm", ["ci", "--ignore-scripts", "--no-audit", "--no-fund"], { cwd: dir, stdio: ["ignore", "inherit", "inherit"] });
  if (r.status) throw new Error("npm ci failed in the f1-game tree");
}

/** Files changed in the tree vs baseSha (committed + uncommitted + untracked), or null when the diff is impossible. */
function changedVsBase(dir, baseSha) {
  if (git(dir, "cat-file", "-e", `${baseSha}^{commit}`).code) git(dir, "fetch", "-q", "origin", baseSha);
  const d = git(dir, "diff", "--name-only", baseSha);
  if (d.code) { log(`no diff against baseline ${baseSha.slice(0, 10)}: ${d.err}`); return null; }
  const u = git(dir, "ls-files", "--others", "--exclude-standard");
  return [...new Set([...d.out.split("\n"), ...u.out.split("\n")].filter(Boolean))];
}

/** An optional ARCHIVE module (string-literal path: never f1-game code, tests/f1-isolation.test.mjs). */
async function tryImport(load, rel) {
  try { return fs.existsSync(path.join(ROOT, rel)) ? await load() : null; } catch (e) { log(`cannot load ${rel}: ${e.message}`); return null; }
}

/** Prepend a candidate's entry to site/candidates/index.json. */
export function addIndexEntry(idx, entry) {
  const list = fs.existsSync(idx) ? JSON.parse(fs.readFileSync(idx, "utf8")) : [];
  if (!Array.isArray(list)) throw new Error(`${idx} is not a list`);
  list.unshift(entry);
  fs.mkdirSync(path.dirname(idx), { recursive: true });
  fs.writeFileSync(idx, JSON.stringify(list, null, 1) + "\n");
}

/**
 * Build a candidate's pages from capture data with ARCHIVE code only: publish.py --candidate (compare page,
 * flow map, lint, DOM), then the review tools present. Commit subject/date come from the f1-game tree
 * (local runs) or from `commit` {subject, time} (the CI publish job, which has no f1-game tree, #37).
 * harden: candidate-safety.mjs hardenTree (allowed file types, CSP on every page), for anything going to Pages.
 */
export function buildCandidate({ capDir, candFile, out, f1Game = null, commit = null, baseSnapshot, review = true, harden = true, site = path.join(ROOT, "site") }) {
  const assets = path.join(out, "assets");   // own store: deploy-pages' --pack-site GCs site/assets by snapshot refs
  const src = f1Game ? ["--f1-game", f1Game] : ["--commit-subject", String(commit.subject), "--commit-time", String(commit.time)];
  const pub = sh("python3", [path.join(HERE, "..", "publish", "publish.py"), capDir, ...src, "--candidate", candFile,
    "--site", site, "--out", out, "--asset-store", assets, "--asset-url", path.relative(path.join(out, "compare"), assets) + "/"], { stdio: ["ignore", "pipe", "inherit"] });
  if (pub.code) throw new Error(`publish.py --candidate failed (${pub.code})`);
  const tools = reviewCommands(ROOT, { baseSnapshot, candidateDir: out });
  const verdicts = [];
  for (const t of tools.filter((x) => x.present)) {
    if (!review) break;
    log(`$ ${t.cmd.join(" ")}`);
    const r = spawnSync(t.cmd[0], t.cmd.slice(1), { cwd: ROOT, stdio: ["ignore", "inherit", "inherit"] });
    verdicts.push({ tool: t.file, exit: r.status });
  }
  if (harden) log(`hardened ${hardenTree(out).pages} page(s): Content-Security-Policy, archive scripts only`);
  return { tools, verdicts };
}

async function main() {
  const o = parseArgs(process.argv.slice(2));
  if (o.help) {
    console.log(fs.readFileSync(fileURLToPath(import.meta.url), "utf8").split("\n").slice(1).filter((l, i, a) => a.slice(0, i + 1).every((x) => x.startsWith("//"))).map((l) => l.replace(/^\/\/ ?/, "")).join("\n"));
    return;
  }
  const base = readBase(o);
  let tree = o.f1Game, label = "working tree";
  if (o.ref) ({ dir: tree, label } = prepareRef(o));
  if (!fs.existsSync(path.join(tree, "tools/ui/layout-audit.mjs"))) throw new Error(`${tree} is not an f1-game tree`);
  const sha = git(tree, "rev-parse", "HEAD").out;
  const dirty = !o.ref && git(tree, "status", "--porcelain").out.length > 0;
  const ref = o.ref ? label : `${git(tree, "rev-parse", "--abbrev-ref", "HEAD").out || "HEAD"} (${path.relative(ROOT, tree) || tree})`;
  ensureDeps(tree);

  const cfg = JSON.parse(fs.readFileSync(path.join(ROOT, "config/capture.json"), "utf8"));
  const cells = selectCells(cfg.cells, o.cells);
  // In a sandboxed child (f1-catalog.mjs): the ref may be an unreviewed PR, so its code never runs in this process (#37).
  let ms = null;
  try { ms = { SCREENS: readCatalog(tree).screens }; } catch (e) { log(`cannot read the catalog: ${e.message}`); }
  const catalog = (ms?.SCREENS || []).map((s) => s.id);
  if (!catalog.length) throw new Error("cannot read the tree's SCREENS catalog (tools/ui/menu-screens.mjs)");
  const changed = o.screens === "changed" ? changedVsBase(tree, base.sha) : null;
  const detector = await tryImport(() => import("./detect-ui-changes.mjs"), "scripts/capture/detect-ui-changes.mjs");
  const planner = await tryImport(() => import("./plan.mjs"), "scripts/capture/plan.mjs");
  const ownFile = path.join(tree, "tests/data/dom-ownership-baseline.json");
  const sel = selectScreens({
    screens: o.screens, catalog, changed, isUi: detector?.isUiPath, planFn: planner?.plan,
    screenRoots: ms.SCREENS.map((s) => ({ id: s.id, root: s.root })),
    ownership: fs.existsSync(ownFile) ? JSON.parse(fs.readFileSync(ownFile, "utf8")) : null,
  });
  log(`baseline ${base.id} (${base.sha.slice(0, 10)}); candidate ${ref} @ ${sha.slice(0, 10)}${dirty ? " +dirty" : ""}`);
  log(`screens (${sel.mode}): ${sel.screens.join(", ") || "none"}`);
  for (const [f, why] of Object.entries(sel.reasons || {})) log(`  ${f}: ${why}`);
  log(`cells: ${cells.map((c) => `${c.profile}/${c.form}`).join(", ")}`);
  if (!sel.screens.length) { log("nothing UI-affecting changed vs the baseline; pass --screens to shoot anyway"); return; }
  if (o.dryRun) return;

  const id = o.id || candidateId({ sha, dirty, ref: o.ref });
  const local = path.join(o.outRoot || path.join(ROOT, "candidates"), id);
  if (fs.existsSync(local)) throw new Error(`${path.relative(ROOT, local)} already exists (pass another --id)`);
  const capDir = path.join(local, "capture");
  fs.mkdirSync(capDir, { recursive: true });
  const cfgFile = path.join(local, "capture-config.json");
  fs.writeFileSync(cfgFile, JSON.stringify({ ...cfg, cells }, null, 1));
  const capArgs = [path.join(HERE, "capture.mjs"), "--f1-game", tree, "--out", capDir, "--config", cfgFile,
    "--screens", sel.screens.join(","), "--sha", sha, ...(o.jobs ? ["--jobs", String(o.jobs)] : [])];
  const cap = spawnSync(process.execPath, capArgs, { stdio: ["ignore", "inherit", "inherit"] });
  if (!fs.existsSync(path.join(capDir, "capture.json"))) throw new Error(`capture.mjs exited ${cap.status} without capture.json`);
  if (cap.status) log(`capture.mjs exited ${cap.status} (partial capture): recorded in meta.json, continuing`);

  const candDoc = { id, ref, sha, dirty, base_snapshot: base.id, base_sha: base.sha,
    changed_files: changed, screen_selection: { spec: o.screens, mode: sel.mode, screens: sel.screens, reasons: sel.reasons } };
  const entry = { id, ref, sha, dirty, base_snapshot: base.id, screens: sel.screens.length, path: `${id}/` };
  if (o.rawOut) {
    // CI capture job (#37): this job ran unreviewed f1-game code, so it hands over DATA only (screenshots +
    // JSON, candidate-safety.mjs checkRaw); the publish job rebuilds every page from it with archive code.
    const dst = path.join(o.rawOut, id);
    exportRaw(capDir, path.join(dst, "capture"));
    const commit = { subject: git(tree, "log", "-1", "--format=%s").out, time: Number(git(tree, "log", "-1", "--format=%ct").out) };
    fs.writeFileSync(path.join(dst, "candidate.json"), JSON.stringify({ ...candDoc, commit }, null, 1));
    fs.writeFileSync(path.join(o.rawOut, "entry.json"), JSON.stringify(entry, null, 1));
    log(`candidate ${id} -> raw ${path.relative(ROOT, dst) || dst}/ (capture data only; the publish job builds the pages)`);
    if (cap.status) process.exitCode = 6;
    return;
  }
  const candFile = path.join(local, "candidate.json");
  fs.writeFileSync(candFile, JSON.stringify(candDoc, null, 1));
  const out = o.publish ? path.join(ROOT, "site/candidates", id) : local;
  const { tools, verdicts } = buildCandidate({ capDir, candFile, out, f1Game: tree, baseSnapshot: base.id, review: o.review, harden: o.publish });
  if (o.publish) {
    fs.copyFileSync(path.join(out, "meta.json"), path.join(local, "meta.json"));
    addIndexEntry(path.join(ROOT, "site/candidates/index.json"), entry);
  }
  log(`candidate ${id} -> ${path.relative(ROOT, out)}/ (meta.json, compare/index.html, flow-map/)`);
  console.log(`\ncandidate: ${path.relative(ROOT, out)}/meta.json   baseline: site/snapshots/${base.id}/meta.json`);
  console.log(`open: ${path.relative(ROOT, out)}/compare/index.html`);
  for (const v of verdicts) console.log(`ran ${v.tool}: exit ${v.exit}`);
  const missing = tools.filter((t) => !t.present);
  if (missing.length) console.log(`not in this checkout yet (skipped): ${missing.map((t) => t.file).join(", ")}`);
  if (!o.publish) console.log(`local only; to publish: node scripts/capture/capture-candidate.mjs ${o.ref ? `--ref ${o.ref}` : `--f1-game ${path.relative(ROOT, tree)}`} --screens ${sel.screens.join(",")} --publish`);
  if (cap.status) process.exitCode = 6;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((e) => { console.error(`capture-candidate: ${e.message}`); process.exit(1); });
}
