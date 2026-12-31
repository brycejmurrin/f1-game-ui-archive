// scripts/capture/batches.mjs: the gate's form x screen batch matrix (#57).
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { chunk, buildMatrix, selection, forms, hudProfiles, DEFAULT_BATCH, seedUnseen, jobCeiling, formProfiles } from "../scripts/capture/batches.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const CFG = JSON.parse(fs.readFileSync(path.join(ROOT, "config/capture.json"), "utf8"));
const HUD_JOBS = Object.values(hudProfiles(CFG)).flat().length;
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
  assert.deepEqual(m.per_form, { landscape: 6, desktop: 6, portrait: 6 });
  assert.equal(m.batches, 18);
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
  assert.deepEqual(forms(CFG).sort(), ["desktop", "ipadlandscape", "ipadportrait", "landscape", "portrait"]);
});

test("CLI prints the matrix JSON the gate passes to fromJSON", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "batches-"));
  const plan = path.join(dir, "plan.json");
  fs.writeFileSync(plan, JSON.stringify({ mode: "all", full: true, screens: ids(25), catalog: ids(25) }));
  const r = spawnSync(process.execPath, [path.join(ROOT, "scripts/capture/batches.mjs"), "--plan", plan, "--state", path.join(dir, "none.json")], { encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
  const out = JSON.parse(r.stdout);
  assert.equal(out.matrix.include.length, forms(CFG).length * 3 + HUD_JOBS);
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
  assert.equal(out.parts.length, forms(CFG).length * 6 + HUD_JOBS, "full matrix: 6 gallery batches per form + one HUD job per form x HUD profile");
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

test("balance: LPT on recorded seconds keeps every screen once, in catalog order per batch, and evens the load", async () => {
  const { balance } = await import("../scripts/capture/batches.mjs");
  const all = ids(12);
  const seconds = Object.fromEntries(all.map((id, i) => [id, i < 2 ? 100 : 10])); // two slow screens at the front
  const count = chunk(all, 6);
  const load = (b) => b.reduce((a, id) => a + seconds[id], 0);
  assert.deepEqual(count.map(load), [240, 60]); // equal counts: both slow screens in b1
  const b = balance(all, 2, seconds);
  assert.equal(b.balance, "time");
  assert.deepEqual(b.batches.map(load), [150, 150]);
  assert.deepEqual(b.est, [150, 150]);
  assert.ok(b.batches.every((x) => x.filter((id) => seconds[id] === 100).length === 1), "one slow screen per batch");
  assert.deepEqual(b.batches.flat().sort(), [...all].sort());
  for (const batch of b.batches) assert.deepEqual(batch, [...batch].sort((x, y) => all.indexOf(x) - all.indexOf(y)));
  assert.deepEqual(balance(all, 2, seconds), b, "deterministic");
});

test("balance: unknown screens cost the median; no records at all falls back to equal counts", async () => {
  const { balance } = await import("../scripts/capture/batches.mjs");
  const b = balance(["a", "b", "c", "d"], 2, { a: 30, b: 10 }); // median 20 for c, d
  assert.deepEqual(b.est, [40, 40]);
  assert.deepEqual(b.batches, [["a", "b"], ["c", "d"]]);
  const none = balance(ids(63), 6, {});
  assert.equal(none.balance, "count");
  assert.deepEqual(none.batches, chunk(ids(63), 12));
  assert.deepEqual(balance([], 3, { a: 1 }).batches, []);
  assert.equal(balance(["a", "b"], 5, { a: 1, b: 2 }).batches.length, 2, "never more batches than screens");
});

test("buildMatrix with seconds: at most the count plan's batches, same coverage, the slow screens split apart", () => {
  const seconds = Object.fromEntries(ids(63).map((id, i) => [id, i < 3 ? 120 : 5]));
  const m = buildMatrix({ shoot: ids(63), hud: true, forms: ["landscape"], size: 12, seconds });
  assert.equal(m.per_form.landscape, 6, "660 s over 6 batches: each at the 120 s floor of one slow screen");
  assert.equal(m.balance, "time");
  const shot = m.matrix.include.filter((j) => j.batch !== "hud").map((j) => j.screens.split(","));
  assert.deepEqual(shot.flat().sort(), ids(63).sort());
  assert.ok(shot.every((b) => b.filter((id) => seconds[id] === 120).length <= 1), "one slow screen per batch");
  assert.ok(Math.max(...m.est_seconds.landscape) - Math.min(...m.est_seconds.landscape) <= 120);
  assert.equal(m.est_makespan, Math.max(...m.est_seconds.landscape));
});

test("the CLI balances on --shot-times and falls back to counts without it", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "batches-times-"));
  const plan = path.join(tmp, "plan.json"), times = path.join(tmp, "times.json");
  const cat = ids(24);
  fs.writeFileSync(plan, JSON.stringify({ mode: "all", full: true, screens: cat, catalog: cat }));
  fs.writeFileSync(times, JSON.stringify({ screens: { s0: { s: 200 }, s1: { s: 200, boot: true } } }));
  const run = (extra) => spawnSync(process.execPath, [path.join(ROOT, "scripts/capture/batches.mjs"), "--plan", plan,
    "--site", path.join(tmp, "site"), "--state", path.join(tmp, "none.json"), ...extra], { encoding: "utf8" });
  const timed = run(["--shot-times", times]);
  assert.equal(timed.status, 0, timed.stderr);
  const t = JSON.parse(timed.stdout);
  assert.equal(t.balance, "time");
  const first = t.matrix.include.filter((j) => j.form === t.matrix.include[0].form && j.batch !== "hud");
  assert.ok(!first.some((j) => j.screens.split(",").includes("s0") && j.screens.split(",").includes("s1")), "s0 and s1 in different batches");
  const counted = run(["--shot-times", path.join(tmp, "missing.json")]);
  assert.equal(counted.status, 0, counted.stderr);
  assert.equal(JSON.parse(counted.stdout).balance, "count");
  assert.match(counted.stderr, /balancing by count/);
});

test("HUD split (#77): one job per form x HUD profile with --profiles; forms without HUD cells get none", () => {
  const hp = { landscape: ["default", "bryce"], desktop: ["default", "bryce"], portrait: [] };
  const m = buildMatrix({ shoot: ids(24), hud: true, forms: ["landscape", "desktop", "portrait"], size: 12, hudProfiles: hp });
  const hud = m.matrix.include.filter((j) => j.screens === "hudmock");
  assert.deepEqual(hud, [
    { form: "landscape", batch: "hud-default", screens: "hudmock", profiles: "default" },
    { form: "landscape", batch: "hud-bryce", screens: "hudmock", profiles: "bryce" },
    { form: "desktop", batch: "hud-default", screens: "hudmock", profiles: "default" },
    { form: "desktop", batch: "hud-bryce", screens: "hudmock", profiles: "bryce" },
  ]);
  assert.ok(m.parts.includes("desktop-hud-bryce") && !m.parts.some((p) => p.startsWith("portrait-hud")));
  assert.ok(m.matrix.include.filter((j) => j.screens !== "hudmock").every((j) => !("profiles" in j)), "gallery batches shoot every profile");
  // nothing but the HUD to shoot: portrait still gets its one "none" job, so every form has a part
  const only = buildMatrix({ shoot: [], hud: true, forms: ["landscape", "portrait"], hudProfiles: hp });
  assert.deepEqual(only.matrix.include.map((j) => `${j.form}-${j.batch}`), ["landscape-hud-default", "landscape-hud-bryce", "portrait-none"]);
  // the real config: bryce and default HUD cells on landscape, desktop and both iPad forms, none on phone portrait
  assert.deepEqual(hudProfiles(CFG), { landscape: ["default", "bryce"], desktop: ["default", "bryce"], portrait: [],
    ipadportrait: ["default", "bryce"], ipadlandscape: ["default", "bryce"] });
});

test("per-form plan (#77): each form LPT-balanced on its own costs, batches to the slowest form within the job budget", async () => {
  const { allocate } = await import("../scripts/capture/batches.mjs");
  const all = ids(20);
  const formSeconds = {
    desktop: Object.fromEntries(all.map((id, i) => [id, i < 4 ? 100 : 20])), // 720 s
    landscape: Object.fromEntries(all.map((id) => [id, 10])), // 200 s
  };
  const m = buildMatrix({ shoot: all, hud: false, forms: ["landscape", "desktop"], formSeconds, budget: 8, overhead: 10 });
  assert.deepEqual(m.per_form, { landscape: 2, desktop: 6 });
  assert.equal(m.matrix.include.length, 8, "the budget");
  for (const f of ["landscape", "desktop"]) {
    const shot = m.matrix.include.filter((j) => j.form === f).flatMap((j) => j.screens.split(","));
    assert.deepEqual(shot.sort(), [...all].sort(), `${f}: every screen once`);
  }
  assert.ok(Math.max(...m.est_seconds.desktop) <= 140 && Math.max(...m.est_seconds.landscape) <= 100);
  assert.equal(m.est_makespan, 10 + Math.max(...Object.values(m.est_seconds).flat()));
  // no batch is spent below the floor (overhead + the slowest screen): desktop can't beat 110 s
  assert.deepEqual(allocate({ ids: all, forms: ["desktop"], cost: formSeconds, budget: 50, overhead: 10 }), { desktop: 8 });
  // the target stops it early
  assert.deepEqual(allocate({ ids: all, forms: ["landscape"], cost: formSeconds, budget: 50, target: 110 }), { landscape: 2 });
  // a form without its own record uses the slowest-form seconds, then the median
  const mixed = buildMatrix({ shoot: all, hud: false, forms: ["landscape", "portrait"], formSeconds, seconds: Object.fromEntries(all.map((id) => [id, id === "s0" ? 500 : 10])), budget: 4 });
  assert.equal(mixed.balance, "time");
  assert.ok(mixed.matrix.include.filter((j) => j.form === "portrait").some((j) => j.screens === "s0"), "portrait's s0 (500 s) gets a job of its own");
  assert.deepEqual(buildMatrix({ shoot: all, hud: false, forms: ["landscape"], formSeconds, budget: 8 }), buildMatrix({ shoot: all, hud: false, forms: ["landscape"], formSeconds, budget: 8 }), "deterministic");
});

test("real costs (run 50506895747): per-form plan within max_jobs, slowest job near the floor, far below the shared split", async () => {
  const { balance } = await import("../scripts/capture/batches.mjs");
  const { secondsOf, formSecondsOf, seedForms } = await import("../scripts/capture/shot-times.mjs");
  const doc = JSON.parse(fs.readFileSync(path.join(ROOT, "tests/fixtures/shot-times-run-50506895747.json"), "utf8"));
  // the fixture predates the iPad forms: they cost their seed_forms seconds, as batches.mjs does
  const fsec = seedForms(formSecondsOf(doc), CFG.batch.seed_forms);
  const shoot = Object.keys(doc.screens);
  assert.equal(shoot.length, 86);
  const b = CFG.batch;
  const m = buildMatrix({ shoot, hud: true, forms: forms(CFG), seconds: secondsOf(doc), formSeconds: fsec, hudProfiles: hudProfiles(CFG),
    budget: b.max_jobs, target: b.target_seconds, overhead: b.overhead_seconds });
  assert.ok(m.parts.length <= b.max_jobs, `${m.parts.length} jobs`);
  assert.ok(m.per_form.desktop > m.per_form.landscape, JSON.stringify(m.per_form));
  for (const f of forms(CFG)) {
    const shot = m.matrix.include.filter((j) => j.form === f && j.screens !== "hudmock").flatMap((j) => j.screens.split(","));
    assert.deepEqual(shot.sort(), [...shoot].sort());
  }
  const floor = b.overhead_seconds + Math.max(...Object.values(fsec).flatMap((x) => Object.values(x)));
  // 3 forms in 28 jobs reached the floor; 5 forms (the iPad forms, 8 HUD jobs) in 36 land within 25 % of it
  // (377 s vs 314 s on this fixture): one more job per form is what the budget does not cover.
  assert.ok(m.est_makespan <= Math.round(floor * 1.25), `est ${m.est_makespan} s vs floor ${floor} s`);
  // the plan main ran: 8 batches shared by every form, balanced on the slowest form
  const shared = balance(shoot, Math.ceil(shoot.length / b.screens), secondsOf(doc)).batches;
  const span = (f, batch) => b.overhead_seconds + batch.reduce((a, id) => a + fsec[f][id], 0);
  const sharedSpan = Math.max(...forms(CFG).flatMap((f) => shared.map((x) => span(f, x))));
  // 3 forms: < 0.8x the shared split; with the iPad forms each form has fewer jobs, so the gain is smaller
  assert.ok(m.est_makespan < 0.9 * sharedSpan, `${m.est_makespan} vs shared ${Math.round(sharedSpan)}`);
});

test("allocate: past max_jobs a form above the ceiling (batch.max_timeout_share x SHOOT_TIMEOUT) still gets batches (run 50592754504)", async () => {
  const { allocate, jobCeiling } = await import("../scripts/capture/batches.mjs");
  const ids = Array.from({ length: 12 }, (_, i) => `s${i}`);
  const cost = { desktop: Object.fromEntries(ids.map((id) => [id, 100])), landscape: Object.fromEntries(ids.map((id) => [id, 20])) };
  // budget 4: desktop gets 3 (est 400 s each), landscape 1 (240 s)
  assert.deepEqual(allocate({ ids, forms: ["desktop", "landscape"], cost, budget: 4 }), { desktop: 3, landscape: 1 });
  // a 300 s ceiling: desktop goes on to 4 batches (300 s); landscape stays under it
  assert.deepEqual(allocate({ ids, forms: ["desktop", "landscape"], cost, budget: 4, ceiling: 300 }), { desktop: 4, landscape: 1 });
  // never below the floor (one item alone), and at most `budget` extra jobs
  assert.deepEqual(allocate({ ids, forms: ["desktop"], cost, budget: 2, ceiling: 1 }), { desktop: 4 });
  assert.equal(jobCeiling({}, "15"), 450);
  assert.equal(jobCeiling({ max_timeout_share: 0.6 }, null), 540);
  assert.equal(jobCeiling({ max_timeout_share: 0 }, "15"), Infinity);
});

test("allocate: batch.max_extra_jobs sets how many jobs past max_jobs (default: max_jobs more)", async () => {
  const { allocate } = await import("../scripts/capture/batches.mjs");
  const ids = Array.from({ length: 12 }, (_, i) => `s${i}`);
  const cost = { desktop: Object.fromEntries(ids.map((id) => [id, 100])) };
  assert.deepEqual(allocate({ ids, forms: ["desktop"], cost, budget: 2, ceiling: 1 }), { desktop: 4 });
  assert.deepEqual(allocate({ ids, forms: ["desktop"], cost, budget: 2, ceiling: 1, extra: 6 }), { desktop: 8 });
  assert.deepEqual(allocate({ ids, forms: ["desktop"], cost, budget: 2, ceiling: 1, extra: 0 }), { desktop: 2 });
  // stops at the ceiling, not at the cap: 12 x 100 s under a 300 s ceiling is 4 jobs
  assert.deepEqual(allocate({ ids, forms: ["desktop"], cost, budget: 2, ceiling: 300, extra: 50 }), { desktop: 4 });
});

test("seedUnseen: a heavy screen no capture measured costs config heavy.unseen, not the median (run 50975506966)", async () => {
  const { seedUnseen } = await import("../scripts/capture/batches.mjs");
  const { heavyRule } = await import("../scripts/capture/heavy.mjs");
  const heavy = heavyRule(CFG), rules = CFG.heavy.unseen;
  const ids = ["racehud-wet", "racehud-night", "racehud-sc", "racehud-campicker", "garagelivery-cover", "lightingtuner-lamps", "garage", "title", "lightingtuner"];
  const isoSeconds = { desktop: { garage: 145, lightingtuner: 87.3, "racehud-sc": 41 } };
  const formSeconds = { desktop: { garage: 79, title: 3, lightingtuner: 124 }, landscape: { lightingtuner: 36 } };
  const out = seedUnseen({ ids, forms: ["desktop", "landscape"], heavy, isoSeconds, formSeconds, rules, isoScale: 0.6 });
  // seeds by pattern, first rule wins; a measured record (racehud-sc) stays
  assert.equal(out.desktop["racehud-wet"], 240);
  assert.equal(out.desktop["racehud-night"], 150);
  assert.equal(out.desktop["racehud-campicker"], 15);
  assert.equal(out.desktop["racehud-sc"], 41);
  // `from`: the parent's isolated seconds on the form, else its concurrent seconds x isoScale
  assert.equal(out.desktop["garagelivery-cover"], 145);
  assert.equal(out.desktop["lightingtuner-lamps"], 87.3);
  assert.equal(out.landscape["lightingtuner-lamps"], 21.6);
  // garage has no landscape record at all: falls through to '*'
  assert.equal(out.landscape["garagelivery-cover"], CFG.heavy.unseen.find((r) => r.match === "*").seconds);
  // light screens and screens with a concurrent record are left alone (formItems prices those)
  assert.equal(out.desktop.title, undefined);
  assert.equal(out.landscape.lightingtuner, undefined);
  assert.equal(out.desktop.lightingtuner, 87.3);
  // the input is not changed; no rules: a copy
  assert.equal(isoSeconds.desktop["racehud-wet"], undefined);
  assert.deepEqual(seedUnseen({ ids, forms: ["desktop"], heavy, isoSeconds, formSeconds }), isoSeconds);
});

test("full capture of run 50975506966 (137 screens, 31 never measured): every job fits the ceiling", () => {
  // the run's plan planned 47 jobs at ~448 s; the unseen heavy cells cost ~3.6 s each and 6 jobs ran out of time.
  // Priced by heavy.unseen, the plan needs more jobs and none is planned above batch.max_timeout_share x 15 min.
  const heavy = (id) => /^(racehud|garage|lightingtuner)/.test(id);
  const fm = forms(CFG), unseen = [...["yellow", "vsc", "sc", "redflag", "lights", "pit-near", "pit-armed", "wet", "night", "retired", "campicker"].map((m) => `racehud-${m}`),
    ...["quick", "body", "cover", "wings", "fin", "marks", "cockpit", "wheels", "running", "helmet"].map((m) => `garagelivery-${m}`),
    ...["ambient-bounce", "shadows", "lamps", "night-glow-bloom", "atmosphere", "road-reflections", "car", "sky-weather", "image-colour", "fx"].map((m) => `lightingtuner-${m}`)];
  const light = ids(100), shoot = [...light, "garage", "lightingtuner", ...unseen];
  const formSeconds = Object.fromEntries(fm.map((f) => [f, { ...Object.fromEntries(light.map((id) => [id, 12])), garage: 60, lightingtuner: 80 }]));
  const iso0 = Object.fromEntries(fm.map((f) => [f, { garage: f === "desktop" ? 145 : 45, lightingtuner: f === "desktop" ? 87 : 45 }]));
  const isoSeconds = seedUnseen({ ids: shoot, forms: fm, heavy, isoSeconds: iso0, formSeconds, rules: CFG.heavy.unseen, isoScale: 0.6 });
  const b = CFG.batch, ceiling = jobCeiling(b, 15);
  const m = buildMatrix({ shoot, hud: false, forms: fm, size: b.screens, formSeconds, budget: b.max_jobs, target: b.target_seconds, overhead: b.overhead_seconds,
    heavy, profiles: formProfiles(CFG), isoSeconds, isoScale: 0.6, setup: CFG.heavy.setup_seconds, ceiling, extra: b.max_extra_jobs });
  assert.ok(m.est_makespan <= ceiling, `slowest job ${m.est_makespan} s > ${ceiling} s`);
  assert.ok(m.parts.length > b.max_jobs * 2 - 8, `${m.parts.length} jobs: the default cap (2 x max_jobs) would not fit this plan`);
  // without the seeds the same plan looks like it fits in far fewer jobs: that was the bug
  const blind = buildMatrix({ shoot, hud: false, forms: fm, size: b.screens, formSeconds, budget: b.max_jobs, target: b.target_seconds, overhead: b.overhead_seconds,
    heavy, profiles: formProfiles(CFG), isoSeconds: iso0, isoScale: 0.6, setup: CFG.heavy.setup_seconds, ceiling, extra: b.max_extra_jobs });
  assert.ok(blind.parts.length <= b.max_jobs && blind.parts.length < 0.6 * m.parts.length, `${blind.parts.length} vs ${m.parts.length}`);
});

test("allocate: an irreducibly slow wet HUD cell cannot hide other over-ceiling jobs", async () => {
  const { allocate, lpt } = await import("../scripts/capture/batches.mjs");
  const forms = ["desktop", "portrait"];
  // Dec 30 measured archive costs: one desktop wet HUD even alone already exceeds
  // the planned share. The other cells must still have their own usable budget.
  const items = { desktop: [{ id: "wet", i: 0, c: 729.3, g: "default" }, ...Array.from({ length: 9 }, (_, i) => ({ id: `a${i}`, i: i + 1, c: 80 }))],
    portrait: Array.from({ length: 10 }, (_, i) => ({ id: `b${i}`, i, c: 70 })) };
  const n = allocate({ ids: [], forms, items, budget: 20, target: 200, overhead: 46, setup: 15, ceiling: 450, extra: 10 });
  assert.deepEqual(n, { desktop: 3, portrait: 2 });
  for (const form of forms) {
    const r = lpt(items[form], n[form], 15);
    assert.equal(r.bins.flat().length, items[form].length, "every item still planned");
    assert.ok(r.bins.every((bin, i) => r.est[i] + 46 <= 450 || bin.length === 1), "only an irreducible singleton may exceed the share");
  }
  // Even when the base allocation consumes the regular job budget, the bounded
  // extra phase must not stop because the wet singleton dominates the makespan.
  assert.deepEqual(allocate({ ids: [], forms, items, budget: 3, target: 200, overhead: 46, setup: 15, ceiling: 450, extra: 2 }), n);
});

// ---- solo heavy cells (config batch.solo_heavy, #88) ----
test("lpt: no bin gets two solo items; bins grow to the solo count; the rest fills up around them", async () => {
  const { lpt } = await import("../scripts/capture/batches.mjs");
  const items = [300, 40, 30, 20].map((c, i) => ({ id: `slow${i}`, i, c, g: "bryce", solo: true }))
    .concat([90, 80, 70, 60, 50].map((c, i) => ({ id: `x${i}`, i: 4 + i, c })));
  const r = lpt(items, 2, 15);
  assert.equal(r.bins.length, 4, "four solo items need four bins, whatever was asked for");
  assert.ok(r.bins.every((b) => b.filter((x) => x.solo).length === 1));
  assert.equal(r.bins.flat().length, items.length);
  assert.equal(r.bins.find((b) => b.some((x) => x.id === "slow0")).length, 1, "nothing is added to the slowest one while others have room");
  assert.ok(r.bins.every((b) => b.every((x, i) => !i || b[i - 1].i < x.i)), "catalog order kept");
});

test("a hung bryce/desktop screen has no other slow bryce/desktop screen in its job (runs 52960110588, 52969002937, 52973757290)", () => {
  // Shoot desktop b18 of run 52969002937 held garagelivery-fin, lightingtuner and flybyeditor: the first hung, its retry
  // met the job deadline, the page was closed and all three were lost. The CLI with the committed config must not repeat it.
  const slow = ["garagelivery-fin", "lightingtuner", "flybyeditor", "lightingtuner-ambient-bounce", "lightingtuner-fx", "pausephoto", "garage-camera", "racehud-pit-box"];
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "batches-solo-"));
  const cat = [...ids(24), ...slow], plan = path.join(tmp, "plan.json"), times = path.join(tmp, "times.json");
  const rec = (s, iso) => ({ s, forms: Object.fromEntries(forms(CFG).map((f) => [f, { s, h: [s], ...(iso ? { iso: { s: iso, h: [iso] } } : {}) }])) });
  fs.writeFileSync(plan, JSON.stringify({ mode: "all", full: true, screens: cat, catalog: cat }));
  // fast records: on time alone the planner would put them all into a few jobs
  fs.writeFileSync(times, JSON.stringify({ screens: Object.fromEntries(cat.map((id) => [id, slow.includes(id) ? rec(20, 20) : rec(5)])) }));
  const r = spawnSync(process.execPath, [path.join(ROOT, "scripts/capture/batches.mjs"), "--plan", plan, "--site", path.join(tmp, "site"),
    "--state", path.join(tmp, "none.json"), "--shot-times", times], { encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
  const jobs = JSON.parse(r.stdout).matrix.include.filter((j) => j.form === "desktop").map((j) => (j.heavy || "").split(",").filter(Boolean));
  const bryce = jobs.map((h) => h.filter((c) => c.endsWith("@bryce")));
  assert.ok(bryce.every((h) => h.length <= 1), `two in one job: ${JSON.stringify(bryce.filter((h) => h.length > 1))}`);
  assert.deepEqual(bryce.flat().map((c) => c.split("@")[0]).sort(), [...slow].sort(), "each is still planned once");
  assert.deepEqual(jobs.flat().filter((c) => c.endsWith("@default")).length, slow.length, "the 1280x800 cells too");
  // the other forms are not split: they do not hang
  const phone = JSON.parse(r.stdout).matrix.include.filter((j) => j.form === "portrait" && (j.heavy || "").split(",").filter((c) => c.endsWith("@bryce")).length > 1);
  assert.ok(phone.length, "a phone job may still hold several");
});

test("batch.solo_heavy names configured cells, and the solo jobs count against the job budget", async () => {
  const { soloProfiles, allocate } = await import("../scripts/capture/batches.mjs");
  assert.deepEqual(soloProfiles(CFG.batch), { desktop: ["bryce"] });
  assert.deepEqual(soloProfiles(), {});
  for (const [form, ps] of Object.entries(soloProfiles(CFG.batch))) for (const p of ps) assert.ok(formProfiles(CFG)[form].includes(p), `${p}/${form}`);
  const items = { desktop: Array.from({ length: 5 }, (_, i) => ({ id: `s${i}`, i, c: 10, solo: true })), portrait: Array.from({ length: 6 }, (_, i) => ({ id: `p${i}`, i, c: 100 })) };
  assert.deepEqual(allocate({ ids: [], forms: ["desktop", "portrait"], items, budget: 8, target: 0, extra: 0 }), { desktop: 5, portrait: 3 });
});
