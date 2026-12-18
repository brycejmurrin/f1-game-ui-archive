// node --test tests/  — behaviour tests for the Python site scripts (index, pack ordering, publish).
// Spawns python3 (standard library; the publish test also needs Pillow + numpy, as the capture job does).
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SCRIPTS = path.join(ROOT, "scripts");
const PYENV = { ...process.env, PYTHONDONTWRITEBYTECODE: "1" };
const tmp = (p) => fs.mkdtempSync(path.join(os.tmpdir(), p));

/** Run a Python snippet with `load(name)` importing scripts/<name>.py by path; returns parsed JSON stdout. */
function py(code, args = []) {
  const prelude = `
import importlib.util, json, sys
from pathlib import Path
sys.path.insert(0, ${JSON.stringify(SCRIPTS)})
def load(name):
    spec = importlib.util.spec_from_file_location(name.replace("-", "_"), ${JSON.stringify(SCRIPTS)} + "/" + name + ".py")
    m = importlib.util.module_from_spec(spec); spec.loader.exec_module(m); return m
`;
  const r = spawnSync("python3", ["-c", prelude + code, ...args], { encoding: "utf8", env: PYENV });
  assert.equal(r.status, 0, r.stderr);
  return JSON.parse(r.stdout);
}

function writeMeta(site, sid, meta) {
  const d = path.join(site, "snapshots", sid);
  fs.mkdirSync(d, { recursive: true });
  fs.writeFileSync(path.join(d, "meta.json"), JSON.stringify({ snapshot_id: sid, ...meta }));
}

test("index 'latest' and the pack step's kept snapshots use one ordering (same-day snapshots)", () => {
  const site = tmp("site-order-");
  // Same PT capture day; the hex-later dir holds the OLDER commit.
  writeMeta(site, "2026-12-18-ffffffffff", { commit_date_utc: "2026-12-18T01:00:00Z", captured_at_pt: "Fri Dec 18, 2026, 9:00 AM PT" });
  writeMeta(site, "2026-12-18-0000000000", { commit_date_utc: "2026-12-18T20:00:00Z", captured_at_pt: "Fri Dec 18, 2026, 1:00 PM PT" });
  writeMeta(site, "2026-12-17-aaaaaaaaaa", { commit_date_utc: "2026-12-17T23:00:00Z" });
  const r = py(`
idx = load("build-archive-index"); idx.SNAP = Path(sys.argv[1]) / "snapshots"
pack = load("build-compare-site")
print(json.dumps({"index": [m["_dir"] for m in idx.load_snapshots()], "pack": pack.snapshots_newest_first(sys.argv[1] + "/snapshots")}))
`, [site]);
  assert.deepEqual(r.index, r.pack, "landing page and pack step disagree on newest-first order");
  assert.equal(r.index[0], "2026-12-18-0000000000", "latest is the newest commit of the day");
  assert.equal(r.index[2], "2026-12-17-aaaaaaaaaa");
});

test("landing page shows no flow-map buttons for a snapshot without a rendered flow map", () => {
  const r = py(`
idx = load("build-archive-index")
m = {"_dir": "2026-12-19-abcdefabcd", "sha": "ab" * 20, "stats": {"pairs": 1},
     "flow_map": {"path": "flow-map/", "json": "flow-map/ui-flow-map.json"}}
seed = dict(m, flow_map={"html": "flow-map/ui-flow-map.html", "png": "flow-map/ui-flow-map.png"})
print(json.dumps({"hero": idx.hero(m), "item": idx.history_item(m), "seed": idx.hero(seed) + idx.history_item(seed)}))
`);
  assert.doesNotMatch(r.hero, /Flow Map/, "no 'Open Interactive UI Flow Map' / 'View Flow Map PNG' button without a map");
  assert.doesNotMatch(r.item, /Flow (map|PNG)</);
  assert.doesNotMatch(r.hero + r.item, /ui-flow-map\.(html|png)/, "no link to a file the snapshot does not have");
  assert.match(r.seed, /ui-flow-map\.html/, "snapshots that have a rendered map keep their buttons");
  assert.match(r.seed, /ui-flow-map\.png/);
});

/** A solid-colour RGB PNG (no image library needed to write one). */
function png(w, h, [r, g, b]) {
  const chunk = (type, data) => {
    const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
    const td = Buffer.concat([Buffer.from(type), data]);
    const crc = Buffer.alloc(4); crc.writeUInt32BE(zlib.crc32(td));
    return Buffer.concat([len, td, crc]);
  };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 2;
  const row = Buffer.concat([Buffer.from([0]), Buffer.from(Array.from({ length: w }, () => [r, g, b]).flat())]);
  return Buffer.concat([Buffer.from("89504e470d0a1a0a", "hex"), chunk("IHDR", ihdr),
    chunk("IDAT", zlib.deflateSync(Buffer.concat(Array(h).fill(row)))), chunk("IEND", Buffer.alloc(0))]);
}

// build-compare-site.py's screenshot build needs Pillow + numpy (the capture job pip-installs them).
const HAS_PIL = spawnSync("python3", ["-c", "import PIL, numpy"], { env: PYENV }).status === 0;

// A capture.mjs output dir + an f1-game git checkout, enough for publish.py.
function fakeCapture({ exit = 0, skipped = [] } = {}) {
  const dir = tmp("publish-");
  const f1 = path.join(dir, "f1-game");
  fs.mkdirSync(f1);
  const git = (...a) => spawnSync("git", ["-C", f1, ...a], { encoding: "utf8",
    env: { ...process.env, GIT_AUTHOR_DATE: "2026-12-18T12:00:00Z", GIT_COMMITTER_DATE: "2026-12-18T12:00:00Z" } });
  git("init", "-q"); git("-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "--allow-empty", "-m", "subject");
  const sha = git("rev-parse", "HEAD").stdout.trim();
  const cap = path.join(dir, "capture");
  for (const [prof, rgb] of [["default", [10, 10, 10]], ["bryce", [200, 10, 10]]]) {
    const d = path.join(cap, "images", prof, "landscape");
    fs.mkdirSync(d, { recursive: true });
    fs.writeFileSync(path.join(d, "title.png"), png(64, 32, rgb));
  }
  fs.writeFileSync(path.join(cap, "ui-flow-map.json"), JSON.stringify({ nodes: [{ id: "title", label: "Title", category: "Main Menus" }], edges: [] }));
  fs.writeFileSync(path.join(cap, "capture.json"), JSON.stringify({ sha, shots: 2, screens: ["title"], cells: [], skipped,
    layout_audit_exit: exit, seconds: 1, determinism: null }));
  const site = path.join(dir, "site");
  fs.mkdirSync(path.join(site, "snapshots"), { recursive: true });
  const state = path.join(dir, "last-capture.json");
  fs.writeFileSync(state, '{"last_captured_sha": "old"}\n');
  return { dir, f1, cap, site, state };
}

function publish(c, extra = []) {
  return spawnSync("python3", [path.join(SCRIPTS, "capture/publish.py"), c.cap, "--f1-game", c.f1, "--site", c.site, "--state", c.state, ...extra],
    { encoding: "utf8", env: PYENV });
}

test("publish tolerates an unreadable 'recorded only' plan and writes no flow-map links to the JSON",
  { skip: !HAS_PIL && "needs python3 Pillow + numpy (pip install pillow numpy)" }, () => {
  const c = fakeCapture();
  const plan = path.join(c.dir, "plan.json");
  fs.writeFileSync(plan, '{"mode": "so'); // what `plan.mjs ... | tee plan.json` leaves when plan.mjs crashes
  const r = publish(c, ["--plan", plan]);
  assert.equal(r.status, 0, `a bad plan.json must not block publishing:\n${r.stderr}`);
  const sid = r.stdout.trim();
  const meta = JSON.parse(fs.readFileSync(path.join(c.site, "snapshots", sid, "meta.json"), "utf8"));
  assert.equal(meta.capture.plan, null);
  assert.equal(meta.flow_map.html, undefined, "Flow Map button must not open a JSON file");
  assert.equal(meta.flow_map.png, undefined, "Flow Map PNG button must not open a JSON file");
  assert.equal(JSON.parse(fs.readFileSync(c.state, "utf8")).last_captured_sha, meta.sha);
  const index = fs.readFileSync(path.join(c.site, "index.html"), "utf8");
  assert.match(index, new RegExp(sid), "publish rebuilds the index of the --site it wrote to");
  assert.doesNotMatch(index, /Flow Map/);
});

test("publish refuses a partial capture: no snapshot, state not advanced", () => {
  const c = fakeCapture({ exit: 1, skipped: [{ screen: "garage", profile: "bryce", form: "desktop", reason: "Timeout" }] });
  const r = publish(c);
  assert.notEqual(r.status, 0, "a partial capture must not be published as complete");
  assert.match(r.stderr, /partial capture/);
  assert.deepEqual(fs.readdirSync(path.join(c.site, "snapshots")), []);
  assert.equal(JSON.parse(fs.readFileSync(c.state, "utf8")).last_captured_sha, "old");
});
