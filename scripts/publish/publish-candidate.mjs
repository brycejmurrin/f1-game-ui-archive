#!/usr/bin/env node
// publish-candidate.mjs — the write half of capture-candidate.yml (#37). Archive code only: it never
// imports or runs anything from f1-game.
//
//   node scripts/publish/publish-candidate.mjs --in incoming --id <candidate id> [--site site]
//
// The capture job (contents: read, no token) runs f1-game code (an unreviewed ref, maybe) and uploads
// DATA only (capture-candidate.mjs --raw-out):
//   <id>/capture/        capture.mjs's screenshots (PNG) and JSON (candidate-safety.mjs checkRaw)
//   <id>/candidate.json  the candidate block (ref, sha, baseline, screen selection, commit subject/time)
//   entry.json           its site/candidates/index.json entry
// Nothing it built is published: this checks the data's shape, then REBUILDS every page under
// <site>/candidates/<id>/ with archive templates (capture-candidate.mjs buildCandidate: publish.py
// --candidate + the review tools) and hardens them (CSP, archive-only scripts), so no HTML or script
// from the capture job can reach Pages. Then it prepends the entry to the index.
//
// The capture job and this one check out main at different times, and retention keeps one snapshot: a
// snapshot published in between removes the baseline the capture was planned against (#205). Then the
// candidate is compared with main's current snapshot (<site>/../state/last-capture.json) instead, and the
// log, meta.json candidate.planned_base and the changes page say so (currentBase).
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { fileURLToPath } from "node:url";
import { checkRaw } from "../capture/candidate-safety.mjs";
import { buildCandidate, addIndexEntry } from "../capture/capture-candidate.mjs";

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

const str = (v, max, what) => {
  if (typeof v !== "string" || v.length > max) throw new Error(`candidate.json: bad ${what}`);
  return v;
};

/** candidate.json, rebuilt from checked fields only (it ends up in meta.json and on the pages). */
export function checkCandidate(c, entry) {
  if (!c || typeof c !== "object" || Array.isArray(c)) throw new Error("candidate.json: not an object");
  for (const k of ["id", "ref", "sha", "dirty", "base_snapshot"]) if (c[k] !== entry[k]) throw new Error(`candidate.json: ${k} differs from entry.json`);
  if (typeof c.base_sha !== "string" || !/^[0-9a-f]{7,40}$/.test(c.base_sha)) throw new Error("candidate.json: bad base_sha");
  let changed = null;
  if (c.changed_files != null) {
    if (!Array.isArray(c.changed_files) || c.changed_files.length > 20000) throw new Error("candidate.json: bad changed_files");
    changed = c.changed_files.map((f) => str(f, 1000, "changed_files entry"));
  }
  const sel = c.screen_selection;
  if (!sel || typeof sel !== "object" || Array.isArray(sel) || !Array.isArray(sel.screens)) throw new Error("candidate.json: bad screen_selection");
  const reasons = {};
  for (const [k, v] of Object.entries(sel.reasons || {}).slice(0, 5000)) reasons[str(k, 1000, "reason key")] = str(v, 2000, "reason");
  const screen_selection = { spec: str(sel.spec, 5000, "spec"), mode: str(sel.mode, 20, "mode"),
    screens: sel.screens.map((x) => { if (typeof x !== "string" || !/^[\w.-]{1,100}$/.test(x)) throw new Error("candidate.json: bad screen id"); return x; }), reasons };
  const cm = c.commit;
  if (!cm || typeof cm !== "object" || !Number.isInteger(cm.time) || cm.time <= 0) throw new Error("candidate.json: bad commit");
  const commit = { subject: str(cm.subject, 2000, "commit subject"), time: cm.time };
  return { id: entry.id, ref: entry.ref, sha: entry.sha, dirty: entry.dirty, base_snapshot: entry.base_snapshot, base_sha: c.base_sha,
    changed_files: changed, screen_selection, commit };
}

/**
 * The baseline to compare with, as { base_snapshot, base_sha }: the planned one while it is still on the site,
 * else main's current snapshot, plus planned_base { id, sha }: what changed_files and the screen selection
 * were measured against (#205). Throws when neither exists.
 */
export function currentBase(cand, site) {
  const metaOf = (id) => path.join(site, "snapshots", id, "meta.json");
  const planned = { id: cand.base_snapshot, sha: cand.base_sha };
  if (fs.existsSync(metaOf(planned.id))) return { base_snapshot: planned.id, base_sha: planned.sha };
  const none = (why) => new Error(`candidate.json: no baseline snapshot ${planned.id}, and ${why}`);
  const stateFile = path.join(site, "..", "state", "last-capture.json");
  if (!fs.existsSync(stateFile)) throw none(`no ${stateFile} to name the current one`);
  const s = JSON.parse(fs.readFileSync(stateFile, "utf8"));
  if (typeof s.snapshot_id !== "string" || !ID_RE.test(s.snapshot_id) || !fs.existsSync(metaOf(s.snapshot_id))) {
    throw none(`the current snapshot ${JSON.stringify(s.snapshot_id)} is not on the site either`);
  }
  return { base_snapshot: s.snapshot_id, base_sha: s.last_captured_sha, planned_base: planned };
}

export function publishCandidate({ in: inDir, id, site }, build = buildCandidate) {
  if (!ID_RE.test(id)) throw new Error(`bad candidate id ${JSON.stringify(id)}`);
  const names = fs.readdirSync(inDir).sort();
  if (names.join(",") !== [id, "entry.json"].sort().join(",")) throw new Error(`artifact must hold exactly ${id}/ and entry.json (has ${names.join(", ")})`);
  const src = path.join(inDir, id);
  if (!fs.lstatSync(src).isDirectory()) throw new Error(`${id} is not a directory`);
  if (!fs.lstatSync(path.join(inDir, "entry.json")).isFile()) throw new Error("entry.json is not a file");
  const entry = checkEntry(JSON.parse(fs.readFileSync(path.join(inDir, "entry.json"), "utf8")), id);
  const inner = fs.readdirSync(src).sort();
  if (inner.join(",") !== "candidate.json,capture") throw new Error(`${id}/ must hold exactly capture/ and candidate.json (has ${inner.join(", ")})`);
  if (!fs.lstatSync(path.join(src, "candidate.json")).isFile()) throw new Error("candidate.json is not a file");
  checkTree(src);
  const stats = checkRaw(path.join(src, "capture"));
  const cand = checkCandidate(JSON.parse(fs.readFileSync(path.join(src, "candidate.json"), "utf8")), entry);
  const base = currentBase(cand, site);
  Object.assign(cand, base);
  entry.base_snapshot = base.base_snapshot;
  const root = path.join(site, "candidates");
  const dst = path.join(root, id);
  if (fs.existsSync(dst)) throw new Error(`${dst} already exists`);
  // Work on a copy outside site/: publish.py writes scratch files next to the capture data.
  const work = fs.mkdtempSync(path.join(os.tmpdir(), "candidate-build-"));
  try {
    const capDir = path.join(work, "capture");
    fs.cpSync(path.join(src, "capture"), capDir, { recursive: true });
    const candFile = path.join(work, "candidate.json");
    fs.writeFileSync(candFile, JSON.stringify(cand, null, 1));
    fs.mkdirSync(root, { recursive: true });
    try {
      build({ capDir, candFile, out: dst, commit: cand.commit, baseSnapshot: entry.base_snapshot, review: true, harden: true, site });
    } catch (e) {
      fs.rmSync(dst, { recursive: true, force: true });   // never leave a half-built, unhardened page behind
      throw e;
    }
  } finally {
    fs.rmSync(work, { recursive: true, force: true });
  }
  addIndexEntry(path.join(root, "index.json"), entry);
  return { dst, ...stats, ...base };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const r = publishCandidate(parseArgs(process.argv.slice(2)));
    if (r.planned_base) console.log(`::warning title=Baseline snapshot replaced::${r.planned_base.id} was replaced on main while this candidate was captured; compared with the current snapshot ${r.base_snapshot} instead`);
    console.log(`published ${r.dst}/ (${r.files} files, ${r.bytes} bytes), baseline ${r.base_snapshot}`);
  } catch (e) {
    console.error(`publish-candidate: ${e.message}`);
    process.exit(1);
  }
}
