// publish-candidate.mjs (the write half of capture-candidate.yml) and child-env.mjs (#37).
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { publishCandidate, checkEntry, checkTree, checkCandidate, parseArgs } from "../scripts/publish/publish-candidate.mjs";
import { childEnv } from "../scripts/capture/child-env.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const ID = "20261219-1200-0123456789-pr42";
const entry = (o = {}) => ({ id: ID, ref: "PR #42", sha: "0123456789".repeat(4), dirty: false, base_snapshot: "2026-12-19-966c1a554b", screens: 3, path: `${ID}/`, ...o });

const PNG = Buffer.from("89504e470d0a1a0a0000000d4948445200000001000000010806000000" + "1f15c4890000000d4944415478da63f8ffff3f0005fe02fea7d6a4" + "5f0000000049454e44ae426082", "hex");
const cand = (o = {}) => ({ ...entry(), base_sha: "966c1a554b", changed_files: ["js/ui/a.js"],
  screen_selection: { spec: "title", mode: "some", screens: ["title"], reasons: { "*": "--screens list" } }, commit: { subject: "idea", time: 1766000000 }, ...o });

/** An artifact as capture-candidate.mjs --raw-out writes it, and a site with its baseline snapshot. */
function fixture(mut = () => {}) {
  const t = fs.mkdtempSync(path.join(os.tmpdir(), "pubcand-"));
  const inDir = path.join(t, "incoming"), site = path.join(t, "site");
  const cap = path.join(inDir, ID, "capture");
  fs.mkdirSync(path.join(cap, "images/default/landscape"), { recursive: true });
  fs.writeFileSync(path.join(cap, "images/default/landscape/title.png"), PNG);
  fs.writeFileSync(path.join(cap, "capture.json"), "{}");
  fs.writeFileSync(path.join(cap, "ui-flow-map.json"), "{}");
  fs.writeFileSync(path.join(inDir, ID, "candidate.json"), JSON.stringify(cand()));
  fs.writeFileSync(path.join(inDir, "entry.json"), JSON.stringify(entry()));
  fs.mkdirSync(path.join(site, "snapshots", entry().base_snapshot), { recursive: true });
  fs.writeFileSync(path.join(site, "snapshots", entry().base_snapshot, "meta.json"), "{}");
  mut({ t, inDir, site, cap });
  return { t, inDir, site, cap };
}

/** Stand-in for buildCandidate: records its arguments and writes one page. */
function fakeBuild(calls = []) {
  return (a) => {
    calls.push(a);
    fs.mkdirSync(path.join(a.out, "compare"), { recursive: true });
    fs.writeFileSync(path.join(a.out, "compare/index.html"), "<p>x</p>");
  };
}

test("rebuilds the candidate from its data (never copies the artifact) and prepends its index entry", () => {
  const { inDir, site } = fixture(({ site, inDir }) => {
    fs.mkdirSync(path.join(site, "candidates"), { recursive: true });
    fs.writeFileSync(path.join(site, "candidates/index.json"), JSON.stringify([{ id: "older" }]));
  });
  const calls = [];
  const r = publishCandidate({ in: inDir, id: ID, site }, fakeBuild(calls));
  assert.equal(r.files, 3);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].out, path.join(site, "candidates", ID));
  assert.deepEqual(calls[0].commit, { subject: "idea", time: 1766000000 });
  assert.equal(calls[0].harden, true);
  assert.ok(!calls[0].capDir.startsWith(inDir), "built from a copy outside the artifact");
  assert.ok(!fs.existsSync(path.join(site, "candidates", ID, "capture")), "the artifact's files are not published as such");
  const idx = JSON.parse(fs.readFileSync(path.join(site, "candidates/index.json"), "utf8"));
  assert.deepEqual(idx.map((e) => e.id), [ID, "older"]);
});

test("rejects a bad id, extra entries, symlinks, non-data files, an existing dir, a bad entry or candidate", () => {
  const fails = (mut, re) => {
    const f = fixture(mut);
    assert.throws(() => publishCandidate({ in: f.inDir, id: ID, site: f.site }, fakeBuild()), re);
    assert.ok(!fs.existsSync(path.join(f.site, "candidates", ID, "compare")), "nothing published on a rejected artifact");
  };
  let f = fixture();
  assert.throws(() => publishCandidate({ in: f.inDir, id: "../x", site: f.site }, fakeBuild()), /bad candidate id/);
  fails(({ inDir }) => fs.writeFileSync(path.join(inDir, "extra"), ""), /exactly/);
  fails(({ inDir }) => fs.mkdirSync(path.join(inDir, ID, "compare")), /exactly capture\/ and candidate\.json/);
  fails(({ cap }) => fs.symlinkSync("/etc/passwd", path.join(cap, "images/default/landscape/leak.png")), /not a plain file/);
  fails(({ cap }) => fs.writeFileSync(path.join(cap, "index.html"), "<script>alert(1)</script>"), /not capture data/);
  fails(({ cap }) => fs.writeFileSync(path.join(cap, "images/default/landscape/x.html"), ""), /expected <screen>\.png/);
  fails(({ cap }) => fs.writeFileSync(path.join(cap, "images/default/landscape/x.png"), "<svg onload=alert(1)>"), /not a PNG/);
  fails(({ cap }) => fs.writeFileSync(path.join(cap, "lint.json"), "{nope"), /not JSON/);
  fails(({ site }) => fs.mkdirSync(path.join(site, "candidates", ID), { recursive: true }), /already exists/);
  fails(({ inDir }) => fs.writeFileSync(path.join(inDir, "entry.json"), JSON.stringify(entry({ path: "../../" }))), /bad path/);
  fails(({ inDir }) => fs.writeFileSync(path.join(inDir, ID, "candidate.json"), JSON.stringify(cand({ sha: "1".repeat(40) }))), /sha differs/);
  fails(({ inDir }) => fs.writeFileSync(path.join(inDir, ID, "candidate.json"), JSON.stringify(cand({ commit: { subject: 1, time: 1 } }))), /commit subject/);
  fails(({ site }) => fs.rmSync(path.join(site, "snapshots"), { recursive: true }), /no baseline snapshot/);
  // A failed build leaves nothing half-built behind.
  f = fixture();
  assert.throws(() => publishCandidate({ in: f.inDir, id: ID, site: f.site }, (a) => { fakeBuild()(a); throw new Error("csp"); }), /csp/);
  assert.ok(!fs.existsSync(path.join(f.site, "candidates", ID)));
});

/** A snapshot landed during the capture: its baseline is gone from main, state names the new one (#205). */
const NEW_BASE = { id: "2026-12-30-da55194856", sha: "da55194856ffe246f194866b7b7543aea1df7f02" };
function replaceBaseline({ t, site }) {
  fs.rmSync(path.join(site, "snapshots", entry().base_snapshot), { recursive: true });
  fs.mkdirSync(path.join(site, "snapshots", NEW_BASE.id), { recursive: true });
  fs.writeFileSync(path.join(site, "snapshots", NEW_BASE.id, "meta.json"), "{}");
  fs.mkdirSync(path.join(t, "state"));
  fs.writeFileSync(path.join(t, "state/last-capture.json"), JSON.stringify({ snapshot_id: NEW_BASE.id, last_captured_sha: NEW_BASE.sha }));
}

test("a baseline replaced during the capture: published against the current snapshot, and says so (#205)", () => {
  const { inDir, site } = fixture(replaceBaseline);
  let built;
  const r = publishCandidate({ in: inDir, id: ID, site }, (a) => { built = { ...a, cand: JSON.parse(fs.readFileSync(a.candFile, "utf8")) }; fakeBuild()(a); });
  const planned = { id: entry().base_snapshot, sha: cand().base_sha };
  assert.equal(built.baseSnapshot, NEW_BASE.id, "the review tools compare with a snapshot that exists");
  assert.equal(built.cand.base_snapshot, NEW_BASE.id);
  assert.equal(built.cand.base_sha, NEW_BASE.sha);
  assert.deepEqual(built.cand.planned_base, planned, "what changed_files was measured against stays on record");
  assert.equal(JSON.parse(fs.readFileSync(path.join(site, "candidates/index.json"), "utf8"))[0].base_snapshot, NEW_BASE.id);
  assert.equal(r.base_snapshot, NEW_BASE.id);
  assert.deepEqual(r.planned_base, planned);
});

test("a baseline still on the site is kept, even when a newer snapshot exists; no usable snapshot at all is refused", () => {
  let f = fixture((x) => { replaceBaseline(x); const d = path.join(x.site, "snapshots", entry().base_snapshot); fs.mkdirSync(d); fs.writeFileSync(path.join(d, "meta.json"), "{}"); });
  const r = publishCandidate({ in: f.inDir, id: ID, site: f.site }, fakeBuild());
  assert.equal(r.base_snapshot, entry().base_snapshot);
  assert.equal(r.planned_base, undefined);
  f = fixture((x) => { replaceBaseline(x); fs.rmSync(path.join(x.site, "snapshots", NEW_BASE.id), { recursive: true }); });
  assert.throws(() => publishCandidate({ in: f.inDir, id: ID, site: f.site }, fakeBuild()), /no baseline snapshot 2026-12-19-966c1a554b, and the current snapshot "2026-12-30-da55194856" is not on the site either/);
});

test("checkEntry and checkTree", () => {
  assert.deepEqual(checkEntry(entry(), ID), entry());
  assert.throws(() => checkEntry({ ...entry(), html: "<script>" }, ID), /unexpected keys/);
  assert.throws(() => checkEntry(entry({ sha: "nope" }), ID), /bad sha/);
  assert.throws(() => checkEntry(entry({ id: "other" }), ID), /is not/);
  const { inDir } = fixture();
  assert.throws(() => checkTree(path.join(inDir, ID), { files: 1, bytes: 1e9 }), /more than 1 files/);
  assert.equal(checkCandidate(cand({ screen_selection: { spec: "x", mode: "some", screens: ["title"], reasons: {}, extra: "<b>" } }), entry()).screen_selection.extra, undefined, "unknown fields dropped");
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
