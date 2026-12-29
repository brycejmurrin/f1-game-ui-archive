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
