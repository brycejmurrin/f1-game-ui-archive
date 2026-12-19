// scripts/capture/batches.mjs: the gate's form x screen batch matrix (#57).
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { chunk, buildMatrix, selection, forms, DEFAULT_BATCH } from "../scripts/capture/batches.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const CFG = JSON.parse(fs.readFileSync(path.join(ROOT, "config/capture.json"), "utf8"));
const ids = (n) => Array.from({ length: n }, (_, i) => `s${i}`);

test("chunk: ceil(n/size) batches, sizes within one of each other, order kept", () => {
  const c = chunk(ids(63), 12);
  assert.equal(c.length, 6);
  assert.deepEqual(c.map((b) => b.length), [11, 11, 11, 10, 10, 10]);
  assert.deepEqual(c.flat(), ids(63));
  assert.deepEqual(chunk([], 12), []);
  assert.deepEqual(chunk(ids(3), 12), [ids(3)]);
  assert.throws(() => chunk(ids(3), 0));
});

test("every planned screen is shot exactly once per form, the HUD once per form in its own batch", () => {
  const fs3 = ["landscape", "desktop", "portrait"];
  const m = buildMatrix({ shoot: ids(63), hud: true, forms: fs3, size: 12 });
  assert.equal(m.batches, 7);
  assert.equal(m.matrix.include.length, 21);
  for (const f of fs3) {
    const jobs = m.matrix.include.filter((j) => j.form === f);
    const shot = jobs.flatMap((j) => j.screens.split(","));
    assert.deepEqual(shot.filter((s) => s !== "hudmock").sort(), ids(63).sort());
    assert.equal(new Set(shot).size, shot.length, "no screen twice");
    assert.deepEqual(jobs.filter((j) => j.screens.includes("hudmock")).map((j) => [j.batch, j.screens]), [["hud", "hudmock"]]);
    assert.ok(jobs.every((j) => j.screens.split(",").length <= 12));
  }
  assert.deepEqual(m.parts.slice(0, 2), ["landscape-b1", "landscape-b2"]);
  assert.equal(m.parts.length, new Set(m.parts).size);
});

test("selective: only the planned screens are batched; nothing to shoot still yields one batch per form", () => {
  const m = buildMatrix({ shoot: ["title", "garage"], hud: false, forms: ["landscape"] });
  assert.deepEqual(m.matrix.include, [{ form: "landscape", batch: "b1", screens: "title,garage" }]);
  const none = buildMatrix({ shoot: [], hud: false, forms: ["landscape", "desktop"] });
  assert.deepEqual(none.parts, ["landscape-none", "desktop-none"]);
});

test("selection mirrors capture.mjs: a full plan shoots the plan's whole catalog and the HUD", () => {
  const plan = { mode: "all", full: true, screens: ["a", "b", "c"], catalog: ["a", "b", "c"] };
  assert.deepEqual(selection({ cfg: CFG, plan, prev: null }), { shoot: ["a", "b", "c"], hud: !!CFG.hud });
});

test("selection: a selective plan with no previous snapshot re-shoots everything (nothing reusable)", () => {
  const plan = { mode: "some", full: false, screens: ["a"], catalog: ["a", "b"] };
  assert.deepEqual(selection({ cfg: CFG, plan, prev: null }).shoot, ["a", "b"]);
});

test("config batch.screens is the batch size (default 12) and every form of the config gets batches", () => {
  assert.equal(CFG.batch?.screens ?? DEFAULT_BATCH, 12);
  assert.deepEqual(forms(CFG).sort(), ["desktop", "landscape", "portrait"]);
});

test("CLI prints the matrix JSON the gate passes to fromJSON", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "batches-"));
  const plan = path.join(dir, "plan.json");
  fs.writeFileSync(plan, JSON.stringify({ mode: "all", full: true, screens: ids(25), catalog: ids(25) }));
  const r = spawnSync(process.execPath, [path.join(ROOT, "scripts/capture/batches.mjs"), "--plan", plan, "--state", path.join(dir, "none.json")], { encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
  const out = JSON.parse(r.stdout);
  assert.equal(out.matrix.include.length, 3 * (3 + (CFG.hud ? 1 : 0)));
  assert.equal(out.parts.length, out.matrix.include.length);
});
