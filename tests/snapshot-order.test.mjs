// scripts/site/snapshot_order.py: snapshots are ordered by capture day, then commit time, then capture
// time (captured_at_utc), and only then by dir name. Two f1-game deploys committed in the same second
// must be ordered by when they were captured, never by their (random) SHA.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SCRIPTS = path.join(ROOT, "scripts");
const PYENV = { ...process.env, PYTHONDONTWRITEBYTECODE: "1" };
const HAS_PIL = spawnSync("python3", ["-c", "import PIL, numpy"], { env: PYENV }).status === 0;

function key(dir, meta) {
  const r = spawnSync("python3", ["-c", `import json, sys; sys.path.insert(0, ${JSON.stringify(path.join(SCRIPTS, "site"))})
from snapshot_order import snapshot_sort_key
print(json.dumps(snapshot_sort_key(sys.argv[1], json.loads(sys.argv[2]))))`, dir, JSON.stringify(meta)], { encoding: "utf8", env: PYENV });
  assert.equal(r.status, 0, r.stderr);
  return JSON.parse(r.stdout);
}
const cmp = (a, b) => (JSON.stringify(a) < JSON.stringify(b) ? -1 : 1);

test("same-second commits order by captured_at_utc, not the dir name (SHA)", () => {
  const commit = "2026-12-18T19:29:50Z";
  const early = key("2026-12-18-ffffffffff", { commit_date_utc: commit, captured_at_utc: "2026-12-18T20:00:00.000001Z" });
  const late = key("2026-12-18-0000000000", { commit_date_utc: commit, captured_at_utc: "2026-12-18T20:00:00.5Z" });
  assert.equal(cmp(early, late), -1, "captured first sorts first, though its SHA sorts last");
  // whole seconds (manual metas) and microseconds compare by time, not by string shape
  assert.equal(cmp(key("2026-12-18-0", { commit_date_utc: commit, captured_at_utc: "2026-12-18T20:00:01Z" }),
    key("2026-12-18-f", { commit_date_utc: commit, captured_at_utc: "2026-12-18T20:00:00.999999Z" })), 1);
  // commit time still decides first; the capture day before that
  assert.equal(cmp(key("2026-12-18-a", { commit_date_utc: "2026-12-18T10:00:00Z", captured_at_utc: "2026-12-18T23:00:00Z" }),
    key("2026-12-18-b", { commit_date_utc: "2026-12-18T11:00:00Z", captured_at_utc: "2026-12-18T12:00:00Z" })), -1);
  assert.equal(cmp(key("2026-12-17-z", { commit_date_utc: "2026-12-18T11:00:00Z" }), key("2026-12-18-a", { commit_date_utc: "2026-12-18T10:00:00Z" })), -1);
  // no capture time (old metas): the dir name still makes the order total
  assert.equal(cmp(key("2026-12-18-a", { commit_date_utc: commit }), key("2026-12-18-b", { commit_date_utc: commit })), -1);
});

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

test("publish: two deploys committed in the same second; the later capture is latest and diffs against the earlier",
  { skip: !HAS_PIL && "needs python3 Pillow + numpy (pip install pillow numpy)" }, () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "order-"));
  const f1 = path.join(dir, "f1-game"), cap = path.join(dir, "capture"), site = path.join(dir, "site"), state = path.join(dir, "state.json");
  fs.mkdirSync(f1);
  fs.mkdirSync(path.join(site, "snapshots"), { recursive: true });
  fs.writeFileSync(state, '{"last_captured_sha": "old"}\n');
  const when = "2026-12-18T12:00:00Z"; // both commits in this second
  const git = (...a) => spawnSync("git", ["-C", f1, ...a], { encoding: "utf8",
    env: { ...process.env, GIT_AUTHOR_DATE: when, GIT_COMMITTER_DATE: when } });
  git("init", "-q");
  const commit = (msg) => {
    git("-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "--allow-empty", "-m", msg);
    return git("rev-parse", "HEAD").stdout.trim();
  };
  const first = commit("first");
  // Make the second deploy's SHA sort BEFORE the first's, so a SHA tie-break would get it wrong.
  let second, n = 0;
  do {
    git("reset", "-q", "--hard", first);
    second = commit(`second ${n++}`);
  } while (second.slice(0, 10) >= first.slice(0, 10));

  const publishAt = (sha, rgb) => {
    git("reset", "-q", "--hard", sha);
    fs.rmSync(cap, { recursive: true, force: true });
    for (const prof of ["default", "bryce"]) {
      const d = path.join(cap, "images", prof, "landscape");
      fs.mkdirSync(d, { recursive: true });
      fs.writeFileSync(path.join(d, "title.png"), png(64, 32, prof === "bryce" ? [200, ...rgb.slice(1)] : rgb));
    }
    fs.writeFileSync(path.join(cap, "ui-flow-map.json"), JSON.stringify({ nodes: [{ id: "title", label: "Title", category: "Main Menus" }], edges: [] }));
    fs.writeFileSync(path.join(cap, "capture.json"), JSON.stringify({ sha, shots: 2, screens: ["title"], cells: [], skipped: [],
      layout_audit_exit: 0, seconds: 1, determinism: null }));
    const r = spawnSync("python3", [path.join(SCRIPTS, "publish/publish.py"), cap, "--f1-game", f1, "--site", site, "--state", state],
      { encoding: "utf8", env: PYENV });
    assert.equal(r.status, 0, r.stderr);
    return r.stdout.trim();
  };
  const a = publishAt(first, [10, 10, 10]);
  const b = publishAt(second, [10, 90, 10]);
  assert.ok(b < a, "the later deploy's dir name sorts first (the trap)");
  const meta = (sid) => JSON.parse(fs.readFileSync(path.join(site, "snapshots", sid, "meta.json"), "utf8"));
  assert.equal(meta(a).commit_date_utc, meta(b).commit_date_utc, "same-second commits");
  assert.match(meta(b).captured_at_utc, /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{6}Z$/);
  const hist = JSON.parse(fs.readFileSync(path.join(site, "history.json"), "utf8"));
  const ids = JSON.stringify(hist).match(/2026-\d\d-\d\d-[0-9a-f]{10}/g);
  assert.equal(ids[0], b, "latest = the later capture");
  assert.match(fs.readFileSync(path.join(site, "latest/gallery/index.html"), "utf8"), new RegExp(`"snapshot":"${b}"`), "latest/ (the gallery) shows the later capture");
  const changes = JSON.parse(fs.readFileSync(path.join(site, "snapshots", b, "changes/changes.json"), "utf8"));
  assert.equal(changes.base, a, "the later snapshot is diffed against the earlier one");
  fs.rmSync(dir, { recursive: true, force: true });
});
