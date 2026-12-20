// f1-catalog.mjs — read f1-game's screen catalog (tools/ui/menu-screens.mjs SCREENS, and optionally
// tools/ui/menu-readiness.mjs menuDoor) WITHOUT importing f1-game code into this process (#37).
//
// The f1-game tree may be an unreviewed branch or PR (capture-candidate). Importing its modules here
// would run them with this process's whole environment (tokens, ACTIONS_RUNTIME_TOKEN, ...). Instead a
// child `node --input-type=module -e` imports them with childEnv() (the allow-list from child-env.mjs),
// prints plain JSON after a marker, and exits; this process only parses and validates that JSON.
// tests/f1-isolation.test.mjs fails if an archive script imports an f1-game path directly again.
import { spawnSync } from "node:child_process";
import path from "node:path";
import { childEnv } from "./child-env.mjs";

const MARK = "@@ARCHIVE_F1_CATALOG@@";

// Runs in the child. argv: [dir, "doors"?]. Functions do not cross the process boundary, so open()
// comes back as its source text and menuDoor() as {id: firstClick} for every menuDoor("id") the
// catalog module names.
const READER = `
import fs from "node:fs"; import path from "node:path"; import { pathToFileURL } from "node:url";
const [dir, doors] = process.argv.slice(1);
const file = path.join(dir, "tools/ui/menu-screens.mjs");
const { SCREENS } = await import(pathToFileURL(file).href);
if (!Array.isArray(SCREENS)) throw new Error("menu-screens SCREENS is not an array");
const str = (v) => (typeof v === "string" ? v : null);
const out = { screens: SCREENS.map((s) => ({ id: str(s?.id), name: str(s?.name), root: str(s?.root), view: str(s?.view),
  open: typeof s?.open === "function" ? String(s.open) : null })) };
if (doors === "doors") {
  const { menuDoor } = await import(pathToFileURL(path.join(dir, "tools/ui/menu-readiness.mjs")).href);
  if (typeof menuDoor !== "function") throw new Error("menu-readiness menuDoor is not a function");
  out.doors = {};
  for (const m of fs.readFileSync(file, "utf8").matchAll(/menuDoor\\(\\s*["'](\\w[\\w-]*)["']/g)) {
    let v = null;
    try { v = str(menuDoor(m[1])?.firstClick); } catch {}
    out.doors[m[1]] = v;
  }
}
process.stdout.write("\\n${MARK}" + JSON.stringify(out) + "\\n");
process.exit(0);
`;

const STR_MAX = 200_000;   // an open() body is a few KB; anything larger is not a catalog
const okStr = (v, max = 500) => v === null || (typeof v === "string" && v.length <= max);

/** Validate the child's JSON: only plain strings/nulls of bounded size reach archive code. Throws. */
export function parseCatalogOutput(stdout) {
  const line = String(stdout).split("\n").filter((l) => l.startsWith(MARK)).pop();
  if (!line) throw new Error("catalog reader printed no catalog");
  const doc = JSON.parse(line.slice(MARK.length));
  if (!doc || !Array.isArray(doc.screens)) throw new Error("catalog reader: no screens array");
  const screens = doc.screens.map((s, i) => {
    if (!s || typeof s.id !== "string" || !/^[\w.-]{1,100}$/.test(s.id)) throw new Error(`catalog screen ${i}: bad id`);
    for (const k of ["name", "root", "view"]) if (!okStr(s[k])) throw new Error(`catalog screen ${s.id}: bad ${k}`);
    if (!okStr(s.open, STR_MAX)) throw new Error(`catalog screen ${s.id}: bad open`);
    return { id: s.id, name: s.name, root: s.root, view: s.view, open: s.open };
  });
  let doors = null;
  if (doc.doors != null) {
    if (typeof doc.doors !== "object" || Array.isArray(doc.doors)) throw new Error("catalog reader: bad doors");
    doors = {};
    for (const [k, v] of Object.entries(doc.doors)) {
      if (!/^[\w-]{1,100}$/.test(k) || !okStr(v)) throw new Error(`catalog door ${k}: bad entry`);
      doors[k] = v;
    }
  }
  return { screens, doors };
}

/**
 * f1-game's catalog read in a sandboxed child: { screens: [{id, name, root, view, open}], doors: {id: firstClick}|null }.
 * open is the source text of the screen's open() (null if not a function). opts.doors also reads menuDoor.
 * Throws when the child fails (module missing, shape changed, timeout).
 */
export function readCatalog(f1Game, { doors = false, timeoutMs = 120_000, env = childEnv() } = {}) {
  const dir = path.resolve(f1Game);
  const r = spawnSync(process.execPath, ["--input-type=module", "-e", READER, dir, doors ? "doors" : ""],
    { cwd: dir, env, encoding: "utf8", timeout: timeoutMs, maxBuffer: 64 * 1024 * 1024, stdio: ["ignore", "pipe", "pipe"] });
  if (r.error) throw new Error(`catalog reader: ${r.error.message}`);
  if (r.status !== 0) {
    const lines = (r.stderr || "").trim().split("\n").filter(Boolean);
    const tail = lines.find((l) => /^\w*Error\b|^Error:/.test(l.trim())) || lines.slice(-1)[0];
    throw new Error(`catalog reader exited ${r.status ?? r.signal}: ${tail || "no output"}`);
  }
  return parseCatalogOutput(r.stdout);
}
