#!/usr/bin/env node
// publish-candidate.mjs — the write half of capture-candidate.yml (#37). Archive code only: it never
// imports or runs anything from f1-game.
//
//   node scripts/publish-candidate.mjs --in incoming --id <candidate id> [--site site]
//
// The capture job (contents: read, no token) runs f1-game code and uploads an artifact holding
//   <id>/        the candidate dir that capture-candidate.mjs --publish wrote under site/candidates/
//   entry.json   that run's site/candidates/index.json entry
// That artifact is untrusted (unreviewed f1-game code shared its runner), so this checks its shape
// before copying it into <site>/candidates/<id>/ and prepending the entry to the index: a safe id,
// only plain files and directories (no symlinks), a bounded size, and an entry of the known shape.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const ID_RE = /^[A-Za-z0-9_][A-Za-z0-9._-]{0,127}$/;
export const LIMITS = { files: 20000, bytes: 1024 ** 3 };
const ENTRY_KEYS = ["id", "ref", "sha", "dirty", "base_snapshot", "screens", "path"];

export function parseArgs(argv) {
  const o = { site: "site" };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const v = () => { const x = argv[++i]; if (x == null || x === "") throw new Error(`${a} needs a value`); return x; };
    if (a === "--in") o.in = v();
    else if (a === "--id") o.id = v();
    else if (a === "--site") o.site = v();
    else throw new Error(`unknown flag ${a}`);
  }
  if (!o.in || !o.id) throw new Error("usage: publish-candidate.mjs --in DIR --id ID [--site site]");
  return o;
}

/** The index entry, checked field by field; throws on anything else. */
export function checkEntry(e, id) {
  if (!e || typeof e !== "object" || Array.isArray(e)) throw new Error("entry.json: not an object");
  const extra = Object.keys(e).filter((k) => !ENTRY_KEYS.includes(k));
  if (extra.length) throw new Error(`entry.json: unexpected keys ${extra.join(", ")}`);
  if (e.id !== id) throw new Error(`entry.json: id ${JSON.stringify(e.id)} is not ${id}`);
  if (typeof e.ref !== "string" || !e.ref || e.ref.length > 300) throw new Error("entry.json: bad ref");
  if (typeof e.sha !== "string" || !/^[0-9a-f]{40}$/.test(e.sha)) throw new Error("entry.json: bad sha");
  if (typeof e.dirty !== "boolean") throw new Error("entry.json: bad dirty");
  if (typeof e.base_snapshot !== "string" || !ID_RE.test(e.base_snapshot)) throw new Error("entry.json: bad base_snapshot");
  if (!Number.isInteger(e.screens) || e.screens < 0) throw new Error("entry.json: bad screens");
  if (e.path !== `${id}/`) throw new Error("entry.json: bad path");
  return Object.fromEntries(ENTRY_KEYS.map((k) => [k, e[k]]));
}

/** Every entry under dir: plain files and directories only, within LIMITS. Returns { files, bytes }. */
export function checkTree(dir, limits = LIMITS) {
  let files = 0, bytes = 0;
  const walk = (d) => {
    for (const name of fs.readdirSync(d)) {
      const p = path.join(d, name);
      const st = fs.lstatSync(p);
      if (st.isDirectory()) walk(p);
      else if (st.isFile()) { files++; bytes += st.size; }
      else throw new Error(`not a plain file: ${path.relative(dir, p)}`);
      if (files > limits.files) throw new Error(`more than ${limits.files} files`);
      if (bytes > limits.bytes) throw new Error(`more than ${limits.bytes} bytes`);
    }
  };
  walk(dir);
  return { files, bytes };
}

export function publishCandidate({ in: inDir, id, site }) {
  if (!ID_RE.test(id)) throw new Error(`bad candidate id ${JSON.stringify(id)}`);
  const names = fs.readdirSync(inDir).sort();
  if (names.join(",") !== [id, "entry.json"].sort().join(",")) throw new Error(`artifact must hold exactly ${id}/ and entry.json (has ${names.join(", ")})`);
  const src = path.join(inDir, id);
  if (!fs.lstatSync(src).isDirectory()) throw new Error(`${id} is not a directory`);
  if (!fs.lstatSync(path.join(inDir, "entry.json")).isFile()) throw new Error("entry.json is not a file");
  const entry = checkEntry(JSON.parse(fs.readFileSync(path.join(inDir, "entry.json"), "utf8")), id);
  const stats = checkTree(src);
  if (!fs.existsSync(path.join(src, "meta.json"))) throw new Error(`${id}/meta.json missing`);
  const root = path.join(site, "candidates");
  const dst = path.join(root, id);
  if (fs.existsSync(dst)) throw new Error(`${dst} already exists`);
  fs.mkdirSync(root, { recursive: true });
  fs.cpSync(src, dst, { recursive: true, errorOnExist: true, force: false });
  const idx = path.join(root, "index.json");
  const list = fs.existsSync(idx) ? JSON.parse(fs.readFileSync(idx, "utf8")) : [];
  if (!Array.isArray(list)) throw new Error(`${idx} is not a list`);
  list.unshift(entry);
  fs.writeFileSync(idx, JSON.stringify(list, null, 1) + "\n");
  return { dst, ...stats };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const r = publishCandidate(parseArgs(process.argv.slice(2)));
    console.log(`published ${r.dst}/ (${r.files} files, ${r.bytes} bytes)`);
  } catch (e) {
    console.error(`publish-candidate: ${e.message}`);
    process.exit(1);
  }
}
