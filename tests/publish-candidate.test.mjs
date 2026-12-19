// publish-candidate.mjs (the write half of capture-candidate.yml) and child-env.mjs (#37).
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { publishCandidate, checkEntry, checkTree, parseArgs } from "../scripts/publish-candidate.mjs";
import { childEnv } from "../scripts/capture/child-env.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const ID = "20261219-1200-0123456789-pr42";
const entry = (o = {}) => ({ id: ID, ref: "PR #42", sha: "0123456789".repeat(4), dirty: false, base_snapshot: "2026-12-19-966c1a554b", screens: 3, path: `${ID}/`, ...o });

function fixture(mut = () => {}) {
  const t = fs.mkdtempSync(path.join(os.tmpdir(), "pubcand-"));
  const inDir = path.join(t, "incoming"), site = path.join(t, "site");
  fs.mkdirSync(path.join(inDir, ID, "compare"), { recursive: true });
  fs.writeFileSync(path.join(inDir, ID, "meta.json"), "{}");
  fs.writeFileSync(path.join(inDir, ID, "compare/index.html"), "<p>x</p>");
  fs.writeFileSync(path.join(inDir, "entry.json"), JSON.stringify(entry()));
  mut({ t, inDir, site });
  return { t, inDir, site };
}

test("publishes the candidate dir and prepends its index entry", () => {
  const { inDir, site } = fixture(({ site }) => {
    fs.mkdirSync(path.join(site, "candidates"), { recursive: true });
    fs.writeFileSync(path.join(site, "candidates/index.json"), JSON.stringify([{ id: "older" }]));
  });
  const r = publishCandidate({ in: inDir, id: ID, site });
  assert.equal(r.files, 2);
  assert.ok(fs.existsSync(path.join(site, "candidates", ID, "compare/index.html")));
  const idx = JSON.parse(fs.readFileSync(path.join(site, "candidates/index.json"), "utf8"));
  assert.deepEqual(idx.map((e) => e.id), [ID, "older"]);
});

test("rejects a bad id, extra artifact entries, symlinks, an existing dir and a bad entry", () => {
  let f = fixture();
  assert.throws(() => publishCandidate({ in: f.inDir, id: "../x", site: f.site }), /bad candidate id/);
  f = fixture(({ inDir }) => fs.writeFileSync(path.join(inDir, "extra"), ""));
  assert.throws(() => publishCandidate({ in: f.inDir, id: ID, site: f.site }), /exactly/);
  f = fixture(({ inDir }) => fs.symlinkSync("/etc/passwd", path.join(inDir, ID, "leak")));
  assert.throws(() => publishCandidate({ in: f.inDir, id: ID, site: f.site }), /not a plain file/);
  f = fixture(({ site }) => fs.mkdirSync(path.join(site, "candidates", ID), { recursive: true }));
  assert.throws(() => publishCandidate({ in: f.inDir, id: ID, site: f.site }), /already exists/);
  f = fixture(({ inDir }) => fs.writeFileSync(path.join(inDir, "entry.json"), JSON.stringify(entry({ path: "../../" }))));
  assert.throws(() => publishCandidate({ in: f.inDir, id: ID, site: f.site }), /bad path/);
  assert.ok(!fs.existsSync(path.join(f.site, "candidates", ID)), "nothing copied on a rejected artifact");
});

test("checkEntry and checkTree", () => {
  assert.deepEqual(checkEntry(entry(), ID), entry());
  assert.throws(() => checkEntry({ ...entry(), html: "<script>" }, ID), /unexpected keys/);
  assert.throws(() => checkEntry(entry({ sha: "nope" }), ID), /bad sha/);
  assert.throws(() => checkEntry(entry({ id: "other" }), ID), /is not/);
  const { inDir } = fixture();
  assert.throws(() => checkTree(path.join(inDir, ID), { files: 1, bytes: 1e9 }), /more than 1 files/);
  assert.throws(() => parseArgs(["--in", "x"]), /usage/);
});

test("childEnv passes only allow-listed variables, never a token", () => {
  const env = childEnv({ PATH: "/bin", HOME: "/h", CI: "true", LC_ALL: "C", PLAYWRIGHT_BROWSERS_PATH: "/pw",
    GH_TOKEN: "t", GITHUB_TOKEN: "t", ACTIONS_RUNTIME_TOKEN: "t", ACTIONS_ID_TOKEN_REQUEST_URL: "u", AWS_SECRET_ACCESS_KEY: "k",
    NPM_CONFIG_USERCONFIG: "x", LC_AUTH_TOKEN: "t", RANDOM_THING: "x" }, { ARCHIVE_CAPTURE_HOOK: "{}" });
  assert.deepEqual(Object.keys(env).sort(), ["ARCHIVE_CAPTURE_HOOK", "CI", "HOME", "LC_ALL", "PATH", "PLAYWRIGHT_BROWSERS_PATH"]);
});

test("capture.mjs and hud.mjs never hand f1-game the whole process env", () => {
  for (const f of ["scripts/capture/capture.mjs", "scripts/capture/hud.mjs"]) {
    const src = fs.readFileSync(path.join(ROOT, f), "utf8");
    assert.doesNotMatch(src, /\.\.\.process\.env/, f);
    // Every node spawn in an f1-game cwd passes an env.
    for (const m of src.matchAll(/spawn(?:Sync)?\(process\.execPath,[^\n]*\{ cwd[^}]*\}/g)) assert.match(m[0], /\benv\b/, `${f}: ${m[0]}`);
  }
});
