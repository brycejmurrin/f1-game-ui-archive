import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync, mkdtempSync, rmSync, mkdirSync, writeFileSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";

const root = "site/lighting";
const runs = JSON.parse(readFileSync(join(root, "index.json")));
test("lighting gallery has complete turns and intact PNGs", () => {
  const seen = new Set();
  assert.ok(runs.length);
  assert.equal(new Set(runs.map(r => r.id)).size, runs.length);
  for (const run of runs) for (const turn of ["T1", "T5"]) {
    const cells = run.views[turn].cells;
    assert.equal(Object.keys(cells).length, 24);
    for (const t of ["dawn", "day", "dusk", "night"]) for (const w of ["dry", "wet", "rain", "storm", "overcast", "fog"]) {
      const { sha256, meanL } = cells[t + "-" + w];
      assert.ok(Number.isFinite(meanL));
      assert.match(sha256, /^[0-9a-f]{64}$/);
      if (seen.has(sha256)) continue;
      const png = readFileSync(join(root, "images", sha256 + ".png"));
      assert.equal(createHash("sha256").update(png).digest("hex"), sha256);
      seen.add(sha256);
    }
  }
  assert.equal(readdirSync(join(root, "images")).length, seen.size);
});

test("lighting imports deduplicate, reject incomplete pairs and protect saved runs", t => {
  if (spawnSync("python3", ["-c", "import PIL"]).status !== 0) return t.skip("needs Pillow");
  const dir = mkdtempSync(join(tmpdir(), "wx-test-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const input = join(dir, "sample-review"), out = join(dir, "out");
  const run = runs[0], sample = run.views.T1.cells["day-dry"];
  const png = readFileSync(join(root, "images", sample.sha256 + ".png"));
  const load = () => spawnSync("python3", ["scripts/site/import-lighting.py", "--out", out, input], { encoding: "utf8" });
  for (const turn of [1, 5]) {
    const view = join(input, "T" + turn);
    mkdirSync(view, { recursive: true });
    const cells = {};
    for (const [key, cell] of Object.entries(run.views.T1.cells)) {
      cells[key] = { ...cell, file: key + ".png", evidence: "scene-content" };
      writeFileSync(join(view, cells[key].file), png);
    }
    writeFileSync(join(view, "luminance.json"), JSON.stringify({ ...run, ...run.views.T1, tool: "wx-grid", turn, cells }));
    if (turn === 1) assert.notEqual(load().status, 0);
  }
  const first = load();
  assert.equal(first.status, 0, first.stderr);
  const index = () => readFileSync(join(out, "index.json"), "utf8");
  const original = index();
  assert.equal(load().status, 0);
  assert.equal(readdirSync(join(out, "images")).length, 1);
  assert.equal(index(), original);
  const report = join(input, "T5", "luminance.json");
  const changed = JSON.parse(readFileSync(report));
  changed.cells["day-dry"].meanL += 1;
  writeFileSync(report, JSON.stringify(changed));
  assert.match(load().stderr, /changed/);
  rmSync(join(input, "T1", "day-dry.png"));
  assert.notEqual(load().status, 0);
  assert.equal(index(), original);
});

test("changed shots filter compares the two turns independently", async () => {
  const { changedTurns } = await import("../site/lighting/gallery.mjs");
  const a = runs[0], b = structuredClone(a);
  b.views.T5.cells["night-rain"].sha256 = "changed";
  assert.deepEqual(changedTurns([a, b], "night-rain", true), ["T5"]);
  assert.deepEqual(changedTurns([a, b], "day-dry", true), []);
  assert.deepEqual(changedTurns([a, b], "night-rain", false), ["T1", "T5"]);
});

test("road median ignores sky, roadside and a narrow white stripe", async () => {
  const { roadMedian } = await import("../site/lighting/gallery.mjs");
  const rgba = new Uint8Array(320 * 180 * 4).fill(255);
  for (let y = 138; y < 168; y++) for (let x = 139; x <= 180; x++) {
    if (x !== 160) rgba.set([20, 30, 40, 255], 4 * (y * 320 + x));
  }
  assert.equal(roadMedian(rgba, 320, 180), 29);
});

test("Hockenheim T5 measures the left lane without shifting other cameras", async () => {
  const { roadMedian } = await import("../site/lighting/gallery.mjs");
  const pixels = new Uint8Array(320 * 180 * 4).fill(185);
  for (let y = 138; y < 168; y++) pixels.fill(94, (y * 320 + 66) * 4, (y * 320 + 110) * 4);
  assert.equal(roadMedian(pixels, 320, 180, "hockenheim", "T5"), 94);
  assert.equal(roadMedian(pixels, 320, 180, "hockenheim", "T1"), 185);
  assert.equal(roadMedian(pixels, 320, 180, "spa", "T5"), 185);
});

test("weather differences keep turns independent and ignore alpha", async () => {
  const { weatherDistance } = await import("../site/lighting/gallery.mjs");
  const a = [0, 10, 20, 0, 30, 40, 50, 255];
  const b = [6, 4, 26, 255, 36, 34, 56, 0];
  assert.equal(weatherDistance(a, b), 6);
  assert.equal(weatherDistance(b, a), 6);
  assert.equal(weatherDistance(a, a), 0);
  assert.equal(weatherDistance([0, 0, 0, 255], [8, 8, 8, 255]), 8);
  assert.throws(() => weatherDistance(a, []), /matching/);
});
