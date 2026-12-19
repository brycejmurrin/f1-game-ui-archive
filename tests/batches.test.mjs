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

// ---- a plan failure never blocks a capture (#69, run 50467779997) ----
import { usablePlan, prevCatalog } from "../scripts/capture/batches.mjs";
import { spawnSync as run } from "node:child_process";

/** main's site/ + state with a previous snapshot of `screens` (HUD pairs too) in every configured form. */
function prevSite(screens) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "batches-site-"));
  const sid = "2026-12-18-aaaaaaaaaa";
  const comp = path.join(dir, "site/snapshots", sid, "compare");
  fs.mkdirSync(comp, { recursive: true });
  const pairs = [...screens, "hudmock-shipped-tv"].flatMap((s) => forms(CFG).map((f) => ({ id: `${s}__${f}`, screen: s, viewport: f, src: {} })));
  fs.writeFileSync(path.join(comp, "index.html"), `<script id="apex-data" type="application/json">${JSON.stringify({ pairs })}</script>`);
  fs.mkdirSync(path.join(dir, "state"));
  fs.writeFileSync(path.join(dir, "state/last-capture.json"), JSON.stringify({ last_captured_sha: "a".repeat(40), snapshot_id: sid }));
  return { dir, site: path.join(dir, "site"), state: path.join(dir, "state/last-capture.json"), sid };
}

test("usablePlan: a plan with a catalog is used as is; none/no catalog -> full plan over the previous snapshot's screens", () => {
  const good = { mode: "some", screens: ["a"], catalog: ["a", "b"] };
  assert.deepEqual(usablePlan(good, null), { plan: good, fallback: null });
  const prev = { sid: "S", data: { pairs: [{ id: "a__landscape", screen: "a" }, { id: "b__desktop" }, { id: "hudmock-shipped-tv__landscape", screen: "hudmock-shipped-tv" }] } };
  assert.deepEqual(prevCatalog(prev), ["a", "b"]);
  for (const bad of [null, {}, { catalog: [] }]) {
    const u = usablePlan(bad, prev, new Date("2026-12-19T09:00:00Z"));
    assert.ok(u.fallback);
    assert.deepEqual(u.plan, { mode: "all", full: true, screens: ["a", "b"], catalog: ["a", "b"], pt_day: "2026-12-19", reasons: u.plan.reasons });
  }
  assert.throws(() => usablePlan(null, null), /no previous snapshot/);
});

test("gate with no f1-game node_modules: plan.mjs crashes, plan.json is empty, batches still yields the full matrix", () => {
  const ids = Array.from({ length: 63 }, (_, i) => `s${i}`);
  const p = prevSite(ids);
  // f1-game checkout whose menu-screens.mjs requires a dependency that is not installed (playwright
  // in run 50467779997; a name no machine has here, since this sandbox may have a global playwright).
  const f1 = path.join(p.dir, "f1-game");
  fs.mkdirSync(path.join(f1, "tools/ui"), { recursive: true });
  fs.mkdirSync(path.join(f1, "tests/data"), { recursive: true });
  fs.writeFileSync(path.join(f1, "tools/ui/menu-screens.mjs"), `import { createRequire } from "node:module"; createRequire(import.meta.url)("archive-test-missing-playwright"); export const SCREENS = [];\n`);
  fs.writeFileSync(path.join(f1, "tests/data/dom-ownership-baseline.json"), "{}");
  const plan = path.join(p.dir, "plan.json");
  // The workflow's Plan step: default shell, no pipefail -> plan.json is just empty.
  const pl = run("bash", ["-c", `node ${path.join(ROOT, "scripts/capture/plan.mjs")} --f1-game ${f1} --full | tee ${plan}`], { encoding: "utf8" });
  assert.equal(pl.status, 0);
  assert.match(pl.stderr, /Cannot find (module|package) 'archive-test-missing-playwright'/);
  assert.equal(fs.readFileSync(plan, "utf8"), "");
  const r = run(process.execPath, [path.join(ROOT, "scripts/capture/batches.mjs"), "--plan", plan, "--site", p.site, "--state", p.state], { encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
  const out = JSON.parse(r.stdout);
  assert.match(out.fallback, /empty or unreadable/);
  assert.equal(out.parts.length, 3 * (6 + (CFG.hud ? 1 : 0)), "full matrix: 6 gallery batches + HUD per form");
  assert.deepEqual(out.shoot, ids);
  const rewritten = JSON.parse(fs.readFileSync(plan, "utf8"));
  assert.equal(rewritten.full, true, "shoot jobs and publish read a full plan");
  assert.deepEqual(rewritten.catalog, ids);
});

test("no usable plan and no previous snapshot: batches exits 2 (nothing to fall back to)", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "batches-none-"));
  const plan = path.join(dir, "plan.json");
  fs.writeFileSync(plan, "");
  const r = run(process.execPath, [path.join(ROOT, "scripts/capture/batches.mjs"), "--plan", plan, "--state", path.join(dir, "none.json")], { encoding: "utf8" });
  assert.equal(r.status, 2);
  assert.match(r.stderr, /no previous snapshot/);
});
