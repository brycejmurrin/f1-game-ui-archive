// scripts/prune_snapshots.py + config/retention.json (#21: keep only the newest snapshot).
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
const SCRIPT = path.join(ROOT, "scripts/prune_snapshots.py");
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
  const order = ["prune_snapshots.py --site site --apply", "--pack-site site", "python3 scripts/build-archive-index.py",
    "storage_report.py site", "actions/upload-pages-artifact@"].map(at);
  assert.ok(order.every((i) => i > 0), String(order));
  assert.deepEqual([...order].sort((a, b) => a - b), order);
  assert.match(wf, /- "config\/retention\.json"/, "a retention change redeploys");
  assert.match(wf, /- "scripts\/prune_snapshots\.py"/);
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
  const order = ["sid=$(python3 scripts/capture/publish.py", '--capture-comment "$sid" --prev "$prev" > comment.md',
    'prune_snapshots.py --site site --protect "$sid" --apply',
    "build-archive-index.py --site site", "git add site state", "git commit -q"].map(at);
  assert.ok(order.every((i) => i > 0), String(order));
  assert.deepEqual([...order].sort((a, b) => a - b), order);
  assert.match(wf, /\[ -s comment\.md \] \|\| node scripts\/detect-ui-changes\.mjs --capture-comment "\$SID"/, "close step reuses it");
});
