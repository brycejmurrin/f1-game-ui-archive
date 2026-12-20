#!/usr/bin/env node
// record-api-fixtures.mjs — refresh fixtures/data-api/ (config/capture.json api_fixtures) from the live APIs.
//
//   node scripts/capture/record-api-fixtures.mjs --f1-game ../f1-game [--screens a,b] [--forms portrait,desktop] [--prune]
//
// 1. record: capture.mjs shoots the Data Hub screens (default: every catalog/recipe screen whose
//    root is #datahub, i.e. datahub, data*, watch) with ARCHIVE_API_FIXTURES=record, so each OpenF1 /
//    Jolpica request goes live once and its 200 answer is written (a 429 is served but not stored);
// 2. check: the same screens again with ARCHIVE_API_FIXTURES=replay; any "api fixture miss" line
//    (a URL the Data Hub asked that has no fixture) fails the refresh (exit 1).
// --prune deletes fixture files this refresh did not write (URLs the Data Hub no longer asks).
// Commit the changed files under fixtures/data-api/. Run it when determinism.fixed_time moves or the
// Data Hub's requests change (the capture log then shows "api fixture miss (live)" lines).
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { apiFixturesConfig } from "./api-fixtures.mjs";
import { readCatalog } from "./f1-catalog.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url)), ROOT = path.resolve(HERE, "../..");
const MISS = /archive hook: api fixture miss \(live\): (\S+)/;

/** Data Hub screen ids from the catalog roots and config/extra-screens.json recipes. */
export async function dataHubScreens(f1Game) {
  const SCREENS = readCatalog(f1Game).screens;   // child process (#37)
  const recipes = JSON.parse(fs.readFileSync(path.join(ROOT, "config/extra-screens.json"), "utf8")).screens || [];
  return [...SCREENS, ...recipes].filter((s) => s.id && s.root === "#datahub").map((s) => s.id);
}

/** Run capture.mjs; resolves { code, misses: Set<url> }. */
function capture(args, mode) {
  return new Promise((resolve) => {
    const out = fs.mkdtempSync(path.join(os.tmpdir(), `api-fixtures-${mode}-`));
    const p = spawn(process.execPath, [path.join(HERE, "capture.mjs"), ...args, "--out", out, "--no-retry"],
      { env: { ...process.env, ARCHIVE_API_FIXTURES: mode }, stdio: ["ignore", "inherit", "pipe"] });
    const misses = new Set();
    let buf = "";
    p.stderr.on("data", (d) => {
      process.stderr.write(d);
      buf += d;
      const lines = buf.split("\n");
      buf = lines.pop();
      for (const l of lines) { const m = MISS.exec(l); if (m) misses.add(m[1]); }
    });
    p.on("exit", (code) => { fs.rmSync(out, { recursive: true, force: true }); resolve({ code, misses }); });
  });
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const a = process.argv.slice(2), opt = (k) => { const i = a.indexOf(`--${k}`); return i >= 0 ? a[i + 1] : null; };
  const f1Game = opt("f1-game");
  if (!f1Game) { console.error("usage: record-api-fixtures.mjs --f1-game DIR [--screens a,b] [--forms f,g] [--prune]"); process.exit(2); }
  const cfg = JSON.parse(fs.readFileSync(path.join(ROOT, "config/capture.json"), "utf8"));
  const fx = apiFixturesConfig({ ...cfg.api_fixtures, mode: "replay" }, ROOT, {});
  if (!fx) { console.error("config/capture.json api_fixtures is off: nothing to record"); process.exit(2); }
  const screens = opt("screens") || (await dataHubScreens(path.resolve(f1Game))).join(",");
  const base = ["--f1-game", f1Game, "--screens", screens, ...(opt("forms") ? ["--forms", opt("forms")] : [])];
  const t0 = Date.now();
  console.error(`record-api-fixtures: recording ${screens} -> ${path.relative(ROOT, fx.dir)}`);
  const rec = await capture(base, "record");
  if (rec.code !== 0 && rec.code !== 6) { console.error(`record pass failed (capture exit ${rec.code})`); process.exit(1); }
  if (a.includes("--prune")) {
    let n = 0;
    for (const host of fx.hosts) {
      const d = path.join(fx.dir, host);
      for (const f of fs.existsSync(d) ? fs.readdirSync(d) : []) if (fs.statSync(path.join(d, f)).mtimeMs < t0) { fs.rmSync(path.join(d, f)); n++; }
    }
    console.error(`record-api-fixtures: pruned ${n} fixture(s) not asked any more`);
  }
  console.error("record-api-fixtures: replay check");
  const rep = await capture(base, "replay");
  if (rep.misses.size) {
    console.error(`record-api-fixtures: ${rep.misses.size} URL(s) still have no fixture (rate-limited while recording? run again):\n  ${[...rep.misses].join("\n  ")}`);
    process.exit(1);
  }
  const count = fx.hosts.reduce((n, h) => n + (fs.existsSync(path.join(fx.dir, h)) ? fs.readdirSync(path.join(fx.dir, h)).length : 0), 0);
  console.error(`record-api-fixtures: ok, ${count} fixture(s); replay capture exit ${rep.code}`);
}
