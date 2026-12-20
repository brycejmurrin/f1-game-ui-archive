// scripts/ops/prune_snapshots.py + config/retention.json (#21: keep only the newest snapshot).
// Runs on a temp copy of tests/fixtures/storage-site (see storage-report.test.mjs):
//   2026-12-01 (unpacked: compare/web/ a, b), 2026-12-02 (assets b, c),
//   2026-12-03 (asset c; d via changes/vs-x/, which links to 2026-12-02's compare page),
//   plus one asset nobody references.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SCRIPT = path.join(ROOT, "scripts/ops/prune_snapshots.py");
const FIXTURE = path.join(ROOT, "tests/fixtures/storage-site");
const env = { ...process.env, PYTHONDONTWRITEBYTECODE: "1" };
const NEWEST = "2026-12-03-cccccccccc";

function copy() {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), "prune-"));
  fs.cpSync(FIXTURE, path.join(d, "site"), { recursive: true });
  return path.join(d, "site");
}
function prune(site, ...args) {
  const r = spawnSync("python3", [SCRIPT, "--site", site, ...args], { encoding: "utf8", env });
  return { ...r, json: r.status === 0 ? JSON.parse(r.stdout) : null };
}
const files = (d) => fs.readdirSync(d, { recursive: true }).sort();
const assetOf = (site, sha) => fs.readdirSync(path.join(site, "assets")).find((n) => n.startsWith(sha));

/** Every relative href/src in every .html resolves, and every asset name a file mentions exists. */
function danglingRefs(site) {
  const bad = [];
  for (const rel of files(site)) {
    const p = path.join(site, rel);
    if (!/\.(html|json)$/.test(rel) || !fs.statSync(p).isFile()) continue;
    const t = fs.readFileSync(p, "utf8");
    for (const [, u] of t.matchAll(/(?:href|src)="([^"]*)"/g)) {
      if (!u || /^(https?:|mailto:|data:|#)/.test(u)) continue;
      if (!fs.existsSync(path.resolve(path.dirname(p), u.split(/[#?]/)[0]))) bad.push(`${rel}: ${u}`);
    }
    for (const [name] of t.matchAll(/[0-9a-f]{64}\.[A-Za-z0-9]+/g)) {
      if (!fs.existsSync(path.join(site, "assets", name))) bad.push(`${rel}: asset ${name}`);
    }
  }
  return bad;
}

test("config/retention.json keeps only the newest snapshot", () => {
  const cfg = JSON.parse(fs.readFileSync(path.join(ROOT, "config/retention.json"), "utf8"));
  assert.equal(cfg.keep_snapshots, 1);
});

test("dry run (default) plans with the config's keep and changes nothing", () => {
  const site = copy();
  const before = files(site);
  const { status, json, stderr } = prune(site);
  assert.equal(status, 0, stderr);
  assert.equal(json.applied, false);
  assert.equal(json.keep, 1);
  assert.deepEqual(json.kept, [NEWEST]);
  assert.deepEqual(json.dropped, ["2026-12-02-bbbbbbbbbb", "2026-12-01-aaaaaaaaaa"]);
  assert.deepEqual([json.orphanAssets, json.orphanAssetBytes], [2, 2500]); // b (2000) + orphan (500)
  assert.deepEqual(files(site), before);
});

test("--apply keeps the newest snapshot and its images, drops older snapshots and orphaned images", () => {
  const site = copy();
  const before = danglingRefs(site);
  assert.deepEqual(before, [], "fixture starts clean");
  const { status, json, stderr } = prune(site, "--apply");
  assert.equal(status, 0, stderr);
  assert.equal(json.applied, true);
  assert.deepEqual(fs.readdirSync(path.join(site, "snapshots")), [NEWEST]);
  // c (compare page) and d (changes page only) survive; b and the orphan go
  const left = fs.readdirSync(path.join(site, "assets")).map((n) => fs.statSync(path.join(site, "assets", n)).size).sort((x, y) => x - y);
  assert.deepEqual(left, [3000, 4000]);
  assert.ok(fs.existsSync(path.join(site, "snapshots", NEWEST, "meta.json")));
  // the changes page's link to the dropped snapshot now points at git history
  const page = fs.readFileSync(path.join(site, "snapshots", NEWEST, "changes/vs-x/index.html"), "utf8");
  assert.match(page, /href="https:\/\/github\.com\/brycejmurrin\/f1-game-ui-archive\/commits\/main\/site\/snapshots\/2026-12-02-bbbbbbbbbb"/);
  assert.match(page, /href="\.\.\/\.\.\/compare\/"/, "links inside the kept snapshot are untouched");
  assert.equal(json.pagesRelinked, 1);
  assert.deepEqual(danglingRefs(site), []);
  // idempotent
  const again = prune(site, "--apply").json;
  assert.deepEqual([again.dropped, again.orphanAssets, again.pagesRelinked], [[], 0, 0]);
});

test("--apply also relinks a sibling link without snapshots/ (the lint page's \"vs <previous>\")", () => {
  const site = copy();
  const lint = path.join(site, "snapshots", NEWEST, "lint");
  fs.mkdirSync(lint, { recursive: true });
  fs.writeFileSync(path.join(lint, "index.html"),
    '<li>vs <a href="../../2026-12-02-bbbbbbbbbb/compare/">2026-12-02-bbbbbbbbbb</a></li><a href="../../' + NEWEST + '/compare/">self</a><a href="../">up</a>');
  assert.deepEqual(danglingRefs(site), [], "fixture starts clean");
  const { status, json, stderr } = prune(site, "--apply");
  assert.equal(status, 0, stderr);
  assert.equal(json.pagesRelinked, 2);
  const page = fs.readFileSync(path.join(lint, "index.html"), "utf8");
  assert.match(page, /href="https:\/\/github\.com\/brycejmurrin\/f1-game-ui-archive\/commits\/main\/site\/snapshots\/2026-12-02-bbbbbbbbbb"/);
  assert.match(page, new RegExp(`href="\\.\\./\\.\\./${NEWEST}/compare/"`), "a link into the kept snapshot stays");
  assert.match(page, /href="\.\.\/"/);
  assert.deepEqual(danglingRefs(site), []);
});

test("--keep 2 keeps the two newest and the images either uses", () => {
  const site = copy();
  const { json } = prune(site, "--keep", "2", "--apply");
  assert.deepEqual(json.kept, [NEWEST, "2026-12-02-bbbbbbbbbb"]);
  assert.equal(fs.readdirSync(path.join(site, "assets")).length, 3); // b, c, d
  assert.ok(!assetOf(site, "f0ff2f8a"), "the unreferenced asset goes");
  assert.deepEqual(danglingRefs(site), []);
});

test("--keep 0 is refused: the newest snapshot is never pruned", () => {
  const site = copy();
  const before = files(site);
  const r = prune(site, "--keep", "0", "--apply");
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /at least 1/);
  assert.deepEqual(files(site), before);
});

test("deploy-pages.yml applies retention before packing, then indexes, guards and uploads", () => {
  const wf = fs.readFileSync(path.join(ROOT, ".github/workflows/deploy-pages.yml"), "utf8");
  const at = (s) => wf.indexOf(s);
  const order = ["prune_snapshots.py --site site --apply", "--pack-site site", "python3 scripts/site/build-archive-index.py",
    "storage_report.py site", "actions/upload-pages-artifact@"].map(at);
  assert.ok(order.every((i) => i > 0), String(order));
  assert.deepEqual([...order].sort((a, b) => a - b), order);
  assert.match(wf, /- "config\/retention\.json"/, "a retention change redeploys");
  assert.match(wf, /- "scripts\/ops\/prune_snapshots\.py"/);
});

test("--protect keeps a just-published snapshot even when it is not the newest (force_capture of an older SHA)", () => {
  const site = copy();
  const { status, json, stderr } = prune(site, "--protect", "2026-12-01-aaaaaaaaaa", "--apply");
  assert.equal(status, 0, stderr);
  assert.deepEqual(json.kept, [NEWEST, "2026-12-01-aaaaaaaaaa"]);
  assert.deepEqual(json.dropped, ["2026-12-02-bbbbbbbbbb"]);
  assert.deepEqual(danglingRefs(site), []);
  const bad = prune(copy(), "--protect", "2099-01-01-nope", "--apply");
  assert.notEqual(bad.status, 0);
  assert.match(bad.stderr, /not a snapshot/);
});

test("capture-snapshot.yml prunes after publish.py, protecting the new snapshot, and reindexes before the commit", () => {
  const wf = fs.readFileSync(path.join(ROOT, ".github/workflows/capture-snapshot.yml"), "utf8");
  const at = (s) => wf.indexOf(s);
  // the closing comment diffs against the previous snapshot, so it is written before the prune removes it
  const order = ["sid=$(python3 scripts/publish/publish.py", '--capture-comment "$sid" --prev "$prev" > comment.md',
    'prune_snapshots.py --site site --protect "$sid" --apply',
    "build-archive-index.py --site site", "git add site state", "git commit -q"].map(at);
  assert.ok(order.every((i) => i > 0), String(order));
  assert.deepEqual([...order].sort((a, b) => a - b), order);
  assert.match(wf, /\[ -s comment\.md \] \|\| node scripts\/capture\/detect-ui-changes\.mjs --capture-comment "\$SID"/, "close step reuses it");
});

// ---------------------------------------------------------------- candidate TTL (#77)

const NOW_ISO = "2026-12-19T12:00:00Z";
/** Adds site/candidates/<id>/ with meta.json (capturedAt, or none), compare page, own assets/ store, and index.json. */
function addCandidates(site, list) {
  const idx = [];
  for (const { id, capturedAt, asset } of list) {
    const d = path.join(site, "candidates", id);
    fs.mkdirSync(path.join(d, "assets"), { recursive: true });
    fs.mkdirSync(path.join(d, "compare"), { recursive: true });
    if (capturedAt !== undefined) fs.writeFileSync(path.join(d, "meta.json"), JSON.stringify(capturedAt ? { captured_at_utc: capturedAt } : {}));
    const own = "e".repeat(64) + ".webp";
    fs.writeFileSync(path.join(d, "assets", own), "x");
    fs.writeFileSync(path.join(d, "compare/index.html"), `<img src="../assets/${own}">` + (asset ? `<img src="../../../assets/${asset}">` : ""));
    idx.push({ id, path: `${id}/` });
  }
  fs.writeFileSync(path.join(site, "candidates/index.json"), JSON.stringify(idx, null, 1) + "\n");
}

test("config/retention.json sets a 7-day candidate TTL", () => {
  const cfg = JSON.parse(fs.readFileSync(path.join(ROOT, "config/retention.json"), "utf8"));
  assert.equal(cfg.candidate_ttl_days, 7);
});

test("candidate TTL: drops candidates older than 7 d (meta.json, else the id's UTC time) with their asset stores", () => {
  const site = copy();
  // an older snapshot's image (b) that only an expiring candidate still references
  const b = fs.readdirSync(path.join(site, "assets")).find((n) => fs.statSync(path.join(site, "assets", n)).size === 2000);
  addCandidates(site, [
    { id: "20261218-0900-aaaaaaaaaa-pr12", capturedAt: "2026-12-18T09:00:00.000000Z" },        // 1 d: kept
    { id: "20261201-0900-bbbbbbbbbb", capturedAt: "2026-12-01T09:00:00.000000Z", asset: b },  // 18 d: dropped
    { id: "20261210-1159-cccccccccc" },                                                       // no meta.json, id 9 d: dropped
    { id: "20261213-0000-dddddddddd", capturedAt: null },                                     // meta without time, id 6.5 d: kept
    { id: "manual-candidate" },                                                               // undated: kept
  ]);
  const dry = prune(site, "--now", NOW_ISO);
  assert.equal(dry.status, 0, dry.stderr);
  assert.equal(dry.json.candidateTtlDays, 7);
  assert.deepEqual(dry.json.droppedCandidates, ["20261201-0900-bbbbbbbbbb", "20261210-1159-cccccccccc"]);
  assert.deepEqual(dry.json.undatedCandidates, ["manual-candidate"]);
  assert.ok(dry.json.droppedCandidateBytes > 0);
  assert.ok(fs.existsSync(path.join(site, "candidates/20261201-0900-bbbbbbbbbb")), "dry run changes nothing");

  const { status, json, stderr } = prune(site, "--now", NOW_ISO, "--apply");
  assert.equal(status, 0, stderr);
  const left = fs.readdirSync(path.join(site, "candidates")).sort();
  assert.deepEqual(left, ["20261213-0000-dddddddddd", "20261218-0900-aaaaaaaaaa-pr12", "index.json", "manual-candidate"]);
  const idx = JSON.parse(fs.readFileSync(path.join(site, "candidates/index.json"), "utf8"));
  assert.deepEqual(idx.map((e) => e.id), ["20261218-0900-aaaaaaaaaa-pr12", "20261213-0000-dddddddddd", "manual-candidate"]);
  assert.ok(!assetOf(site, b.slice(0, 8)), "an image only a dropped candidate referenced is garbage-collected");
  assert.deepEqual(json.dropped, ["2026-12-02-bbbbbbbbbb", "2026-12-01-aaaaaaaaaa"], "snapshot retention unchanged");
  // idempotent
  const again = prune(site, "--now", NOW_ISO, "--apply").json;
  assert.deepEqual(again.droppedCandidates, []);
});

test("candidate TTL: a kept candidate keeps site/assets images it references; --candidate-ttl-days 0 keeps all", () => {
  const site = copy();
  const b = fs.readdirSync(path.join(site, "assets")).find((n) => fs.statSync(path.join(site, "assets", n)).size === 2000);
  addCandidates(site, [{ id: "20261218-0900-aaaaaaaaaa", capturedAt: "2026-12-18T09:00:00Z", asset: b },
    { id: "20261101-0900-bbbbbbbbbb", capturedAt: "2026-11-01T09:00:00Z" }]);
  const r = prune(site, "--now", NOW_ISO, "--candidate-ttl-days", "0", "--apply");
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(r.json.droppedCandidates, []);
  assert.equal(fs.readdirSync(path.join(site, "candidates")).length, 3);
  assert.ok(assetOf(site, b.slice(0, 8)), "still referenced by a kept candidate");
  const r2 = prune(site, "--now", NOW_ISO, "--apply");
  assert.deepEqual(r2.json.droppedCandidates, ["20261101-0900-bbbbbbbbbb"]);
});
