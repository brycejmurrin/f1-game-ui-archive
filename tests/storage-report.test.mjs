// scripts/ops/storage_report.py (#21): storage measurements over a fixture site, and the
// size guard deploy-pages.yml runs on the packed site before upload.
// Fixture tests/fixtures/storage-site: 3 snapshots. The oldest is unpacked (images under
// compare/web/, one byte-identical to an asset); the middle reuses b and adds c; the newest
// reuses c and adds d through a changes/ page. One asset (500 B) is referenced by nobody.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SCRIPT = path.join(ROOT, "scripts/ops/storage_report.py");
const FIXTURE = path.join(ROOT, "tests/fixtures/storage-site");
const env = { ...process.env, PYTHONDONTWRITEBYTECODE: "1" };

function run(site, ...args) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "storage-"));
  const out = path.join(tmp, "r.json");
  const r = spawnSync("python3", [SCRIPT, site, "--json-out", out, ...args], { encoding: "utf8", env });
  const json = fs.existsSync(out) ? JSON.parse(fs.readFileSync(out, "utf8")) : null;
  fs.rmSync(tmp, { recursive: true, force: true });
  return { ...r, json };
}

test("per-snapshot new vs reused images and consecutive dedup", () => {
  const { status, stdout, stderr, json } = run(FIXTURE);
  assert.equal(status, 0, stderr);
  assert.equal(json.snapshotCount, 3);
  const [a, b, c] = json.snapshots;
  assert.deepEqual(json.snapshots.map((s) => s.id),
    ["2026-12-01-aaaaaaaaaa", "2026-12-02-bbbbbbbbbb", "2026-12-03-cccccccccc"]);
  // oldest: a (1000) + b (2000) from compare/web/, all new, no ratio
  assert.deepEqual([a.images, a.imageBytes, a.newImages, a.reusedImages, a.dedupRatio], [2, 3000, 2, 0, null]);
  // middle: b reused (hash of web/b.webp == the b asset), c new
  assert.deepEqual([b.images, b.newBytes, b.reusedBytes, b.firstSeenBytes, b.dedupRatio], [2, 3000, 2000, 3000, 0.4]);
  // newest: c reused, d new (only referenced from changes/)
  assert.deepEqual([c.images, c.newBytes, c.reusedBytes, c.dedupRatio], [2, 4000, 3000, 0.4286]);
  assert.equal(json.dedupRatioConsecutive, 0.4167); // (2000 + 3000) / (5000 + 7000)
  assert.equal(json.avgNewBytesPerSnapshot, 3500); // first-seen bytes of the last two
  assert.deepEqual([json.assets.count, json.assets.bytes], [4, 9500]);
  assert.deepEqual([json.assets.unreferencedCount, json.assets.unreferencedBytes], [1, 500]);
  assert.equal(json.level, null);
  assert.match(stdout, /^\| 2026-12-02-bbbbbbbbbb \| .* \| 40% \|$/m);
  assert.match(stdout, /Dedup across consecutive snapshots .*\*\*42%\*\*/);
  assert.match(stdout, /^```json$/m);
  assert.doesNotMatch(stdout, /::(warning|error)::/);
});

test("artifact estimate equals the tar upload-pages-artifact builds", { skip: spawnSync("tar", ["--version"]).status !== 0 && "no tar" }, () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "storage-tar-"));
  const tar = path.join(tmp, "artifact.tar");
  const t = spawnSync("tar", ["--dereference", "--hard-dereference", "--directory", FIXTURE, "-cf", tar, "--exclude=.git", "--exclude=.github", "."]);
  assert.equal(t.status, 0, String(t.stderr));
  const size = fs.statSync(tar).size;
  fs.rmSync(tmp, { recursive: true, force: true });
  assert.equal(run(FIXTURE).json.artifactBytes, size);
});

test("guard: warning above --warn-mib, error and exit 1 above --fail-mib", () => {
  const ok = run(FIXTURE, "--warn-mib", "700", "--fail-mib", "950");
  assert.equal(ok.status, 0);
  assert.doesNotMatch(ok.stdout, /::(warning|error)/);
  assert.equal(typeof ok.json.snapshotsUntilFail, "number");

  const warn = run(FIXTURE, "--warn-mib", "0.001", "--fail-mib", "950");
  assert.equal(warn.status, 0);
  assert.match(warn.stdout, /^::warning title=Pages artifact growing::/m);
  assert.equal(warn.json.level, "warning");

  const fail = run(FIXTURE, "--warn-mib", "0.001", "--fail-mib", "0.002");
  assert.equal(fail.status, 1);
  assert.match(fail.stdout, /^::error title=Pages artifact too large::/m);
  assert.doesNotMatch(fail.stdout, /::warning/);
  assert.equal(fail.json.level, "error");
});

test("read-only: the fixture is unchanged after a run", () => {
  const list = (d) => fs.readdirSync(d, { recursive: true }).sort();
  const before = list(FIXTURE);
  run(FIXTURE, "--fail-mib", "0.001");
  assert.deepEqual(list(FIXTURE), before);
});

test("deploy-pages.yml runs the guard on the packed site, before upload", () => {
  const wf = fs.readFileSync(path.join(ROOT, ".github/workflows/deploy-pages.yml"), "utf8");
  const pack = wf.indexOf("--pack-site site");
  const guard = wf.search(/python3 scripts\/ops\/storage_report\.py site [^\n]*--warn-mib 700 --fail-mib 950/);
  const upload = wf.indexOf("actions/upload-pages-artifact@");
  assert.ok(pack > 0 && guard > pack && upload > guard, "pack, then guard, then upload");
  // the guard's exit status must fail the step (no `|| true`, no continue-on-error)
  const step = wf.slice(guard, upload);
  assert.doesNotMatch(step, /\|\|\s*true|continue-on-error/);
  // Not a deploy push path: the guard only measures, so changing it needs no redeploy
  // (and land-deploy.yml's DEPLOY_PATHS must mirror those paths exactly).
});
