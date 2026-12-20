// f1-game code never runs inside an archive script's own process (#37 residual 1).
// The tree may be an unreviewed PR (capture-candidate); in-process it would see the parent's whole env.
// f1-game code runs only in children started with childEnv(): layout-audit / hud-mock with hook.mjs
// preloaded via --import, and f1-catalog.mjs's catalog reader.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { readCatalog, parseCatalogOutput } from "../scripts/capture/f1-catalog.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function scripts(dir = path.join(ROOT, "scripts")) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name);
    return e.isDirectory() ? scripts(p) : /\.(mjs|js|cjs)$/.test(e.name) ? [p] : [];
  });
}
const rel = (p) => path.relative(ROOT, p);
// Modules that only ever run INSIDE a childEnv() child (preloaded with --import), never in an archive process.
const CHILD_ONLY = new Set(["scripts/capture/hook.mjs"]);

test("archive scripts load no f1-game module in-process (dynamic imports are archive-relative literals)", () => {
  const bad = [];
  for (const f of scripts()) {
    const r = rel(f);
    if (CHILD_ONLY.has(r)) continue;
    let src = fs.readFileSync(f, "utf8");
    // f1-catalog.mjs's reader is a string run by a child process; its imports happen there.
    if (r === "scripts/capture/f1-catalog.mjs") src = src.replace(/const READER = `[\s\S]*?\n`;/, "");
    src.split("\n").forEach((line, i) => {
      const code = line.replace(/\/\/.*$/, "");
      for (const m of code.matchAll(/\bimport\s*\(\s*([^)]*)/g))
        if (!/^["']\.\.?\//.test(m[1].trim())) bad.push(`${r}:${i + 1} dynamic import(${m[1].trim()})`);
      if (/\b(createRequire|require)\s*\(/.test(code)) bad.push(`${r}:${i + 1} require`);
      for (const m of code.matchAll(/\bfrom\s+["']([^"']+)["']/g))
        if (!/^(node:|\.\.?\/)/.test(m[1])) bad.push(`${r}:${i + 1} import from ${m[1]}`);
      if (/tools\/(ui|lib|shot)\/[\w.-]+\.m?js["'`]/.test(code) && /import\s*\(/.test(code)) bad.push(`${r}:${i + 1} f1-game tool import`);
    });
  }
  assert.deepEqual(bad, [], "load f1-game code through scripts/capture/f1-catalog.mjs (readCatalog) or a childEnv() child instead");
});

test("hook.mjs (which imports f1-game modules) is only ever preloaded into childEnv() children", () => {
  for (const f of scripts()) {
    const r = rel(f);
    if (r === "scripts/capture/hook.mjs") continue;
    const src = fs.readFileSync(f, "utf8");
    for (const m of src.matchAll(/^.*hook\.mjs.*$/gm)) {
      const line = m[0];
      if (!/["'`]hook\.mjs["'`]/.test(line)) continue;   // comments and prose name it too
      assert.match(line, /env\.NODE_OPTIONS = .*--import=/, `${r}: hook.mjs referenced outside a --import preload: ${line.trim()}`);
    }
    if (/--import=.*hook\.mjs/.test(src)) assert.match(src, /const env = childEnv\(/, `${r}: preloads hook.mjs without a childEnv() env`);
  }
});

function fakeTree(screensSrc, doorsSrc = null) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "f1cat-"));
  fs.mkdirSync(path.join(dir, "tools/ui"), { recursive: true });
  fs.writeFileSync(path.join(dir, "tools/ui/menu-screens.mjs"), screensSrc);
  if (doorsSrc) fs.writeFileSync(path.join(dir, "tools/ui/menu-readiness.mjs"), doorsSrc);
  return dir;
}

test("readCatalog: f1-game code runs in a child without the parent's tokens or globals", () => {
  const dir = fakeTree(`
    globalThis.__f1Pwned = true;
    console.log("noise from the module");
    const leaked = Object.keys(process.env).filter((k) => /TOKEN|SECRET/.test(k)).join("+") || "none";
    export const SCREENS = [
      { id: "title", name: "Title", root: "#title", open: async (p) => { await p.click(menuDoor("settings").firstClick); } },
      { id: "leak-" + leaked.replace(/[^\\w]/g, "_"), root: 42, open: 7 },
    ];`, `export function menuDoor(id) { if (id !== "settings") throw new Error("x"); return { firstClick: "#mb-settings" }; }`);
  const prev = { ...process.env };
  Object.assign(process.env, { GITHUB_TOKEN: "ghs_fake", ACTIONS_RUNTIME_TOKEN: "fake", MY_SECRET: "x" });
  try {
    const cat = readCatalog(dir, { doors: true });
    assert.deepEqual(cat.screens.map((s) => s.id), ["title", "leak-none"]);
    assert.equal(cat.screens[0].root, "#title");
    assert.match(cat.screens[0].open, /menuDoor\("settings"\)/);
    assert.equal(cat.screens[1].root, null, "a non-string root comes back null");
    assert.equal(cat.screens[1].open, null, "a non-function open comes back null");
    assert.deepEqual(cat.doors, { settings: "#mb-settings" });
    assert.equal(globalThis.__f1Pwned, undefined);
  } finally {
    for (const k of Object.keys(process.env)) if (!(k in prev)) delete process.env[k];
  }
});

test("readCatalog throws on a missing module, a crash or a bad shape; the parser rejects junk", () => {
  assert.throws(() => readCatalog(fs.mkdtempSync(path.join(os.tmpdir(), "nocat-"))), /catalog reader exited/);
  assert.throws(() => readCatalog(fakeTree(`throw new Error("boom");`)), /boom/);
  assert.throws(() => readCatalog(fakeTree(`export const SCREENS = {};`)), /not an array/);
  assert.throws(() => readCatalog(fakeTree(`export const SCREENS = [{ id: "../x" }];`)), /bad id/);
  assert.throws(() => parseCatalogOutput("nothing"), /no catalog/);
  assert.throws(() => parseCatalogOutput(`@@ARCHIVE_F1_CATALOG@@{"screens":[{"id":"a","name":{"x":1}}]}`), /bad name/);
});
