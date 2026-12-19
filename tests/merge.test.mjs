// scripts/capture/merge.mjs: joining the form x batch capture jobs (#40, #57).
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { mergeSummaries, mergeSelection, mergeFlows, mergeSteps, overBudget, unshot, retryScreens, applyRetry, partProblems, partName } from "../scripts/capture/merge.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SHA = "a".repeat(40);
const part = (form, o = {}) => ({
  sha: SHA, commit_time_ms: 1, screens: ["title", "settings"], shots: 4, skipped: [], layout_audit_exit: 0, seconds: 300,
  cells: [{ profile: "default", form }, { profile: "bryce", form }], determinism: { seed: 1 }, _form: form,
  hud: { exits: { default: 0, bryce: 0 }, seconds: 60, shots: 20, page_errors: [], _form: form }, ...o,
});

test("disjoint forms: union of cells, summed shots, wall time = slowest part, per-part seconds kept", () => {
  const m = mergeSummaries([part("landscape"), part("desktop", { seconds: 410 }), part("portrait")]);
  assert.equal(m.sha, SHA);
  assert.deepEqual(m.cells.map((c) => c.form), ["landscape", "landscape", "desktop", "desktop", "portrait", "portrait"]);
  assert.equal(m.shots, 12);
  assert.equal(m.seconds, 410);
  assert.deepEqual(m.screens, ["title", "settings"]);
  assert.deepEqual(m.parts.desktop, { seconds: 410, hud_seconds: 60, shots: 4 });
  assert.equal(m.hud.shots, 60);
  assert.deepEqual(Object.keys(m.hud.exits).sort(), ["desktop/bryce", "desktop/default", "landscape/bryce", "landscape/default", "portrait/bryce", "portrait/default"]);
});

test("skips are concatenated and a non-zero layout-audit exit wins, so publish.py still refuses", () => {
  const m = mergeSummaries([part("landscape"), part("desktop", { layout_audit_exit: 1, skipped: [{ screen: "x" }] }), part("portrait", { skipped: [{ screen: "y" }] })]);
  assert.equal(m.layout_audit_exit, 1);
  assert.deepEqual(m.skipped, [{ screen: "x" }, { screen: "y" }]);
});

test("parts of different SHAs are never merged", () => {
  assert.throws(() => mergeSummaries([part("landscape"), part("desktop", { sha: "b".repeat(40) })]), /disagree on the SHA/);
});

// Selective re-capture (#25) x per-form jobs (#40): every part judges reuse over all forms.
const sel = (o = {}) => ({ mode: "selective", pt_day: "2026-12-18", plan_mode: "some", reuse_from: "2026-12-18-abc",
  shot: ["title"], reused: ["settings", "careerhub"], fallback: {}, ...o });

test("selection: parts agree on what is reused; shots and fallbacks are unioned", () => {
  const m = mergeSummaries([
    part("landscape", { selection: sel(), catalog: ["title", "settings", "careerhub"], started_at: "2026-12-18T10:00:05Z" }),
    part("desktop", { selection: sel({ reused: ["careerhub", "settings"], fallback: { title: "x" } }), catalog: ["title", "settings", "careerhub"], started_at: "2026-12-18T10:00:01Z" }),
  ]);
  assert.deepEqual(m.selection.reused, ["settings", "careerhub"]);
  assert.deepEqual(m.selection.shot, ["title"]);
  assert.deepEqual(m.selection.fallback, { title: "x" });
  assert.equal(m.started_at, "2026-12-18T10:00:01Z", "earliest part start: publish.py derives the PT day from it");
  assert.deepEqual(m.catalog, ["title", "settings", "careerhub"]);
});

test("selection: parts that disagree on reuse are never merged (publish.py would carry over fresh shots)", () => {
  assert.throws(() => mergeSelection([sel(), sel({ reused: ["settings"] })]), /disagree on the re-capture selection/);
  assert.throws(() => mergeSelection([sel(), sel({ mode: "full", reused: [] })]), /disagree/);
  assert.throws(() => mergeSelection([sel(), null]), /--plan and some without/);
  assert.equal(mergeSelection([null, null]), null);
  assert.equal(mergeSummaries([part("landscape"), part("desktop")]).selection, null);
});

test("flow maps: nodes unioned by id, edges deduplicated", () => {
  const f = mergeFlows([
    { build: 1, nodes: [{ id: "title" }, { id: "hudmock-a" }], edges: [{ from: "title", to: "settings" }] },
    { build: 1, nodes: [{ id: "title" }, { id: "hudmock-b" }], edges: [{ from: "title", to: "settings" }] },
  ]);
  assert.deepEqual(f.nodes.map((n) => n.id), ["title", "hudmock-a", "hudmock-b"]);
  assert.equal(f.edges.length, 1);
  assert.equal(f.build, 1);
});

test("steps: a step failed if it failed in any part (failure comment names it)", () => {
  const s = mergeSteps([{ capture: { outcome: "success" }, deps: { outcome: "success" } }, { capture: { outcome: "failure" } }, null]);
  assert.equal(s.capture.outcome, "failure");
  assert.equal(s.deps.outcome, "success");
});

test("budget guard flags a part over 70% of its job timeout", () => {
  const m = mergeSummaries([part("landscape", { seconds: 1000 }), part("desktop")]);
  assert.deepEqual(overBudget(m, 25), ["landscape: 1060s of a 25-min job"]);
  assert.deepEqual(overBudget(m, 40), []);
});

function writePart(dir, form, o = {}) {
  const d = path.join(dir, `capture-part-${form}`);
  for (const prof of ["default", "bryce"]) {
    fs.mkdirSync(path.join(d, "images", prof, form), { recursive: true });
    fs.writeFileSync(path.join(d, "images", prof, form, "title.png"), form);
  }
  const { _form, hud, ...cap } = part(form, o);
  fs.writeFileSync(path.join(d, "capture.json"), JSON.stringify({ ...cap, hud: { ...hud, _form: undefined } }));
  fs.writeFileSync(path.join(d, "ui-flow-map.json"), JSON.stringify({ nodes: [{ id: "title" }], edges: [] }));
  fs.writeFileSync(path.join(d, "steps.json"), JSON.stringify({ capture: { outcome: "success" } }));
  return d;
}

test("CLI: merges three part dirs into one capture dir publish.py can read", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "merge-"));
  const parts = ["landscape", "desktop", "portrait"].map((f) => writePart(dir, f));
  const out = path.join(dir, "capture");
  const r = spawnSync(process.execPath, [path.join(ROOT, "scripts/capture/merge.mjs"), "--out", out, ...parts], { encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
  const cap = JSON.parse(fs.readFileSync(path.join(out, "capture.json"), "utf8"));
  assert.equal(cap.shots, 12);
  assert.deepEqual(Object.keys(cap.parts), ["landscape", "desktop", "portrait"]);
  for (const f of ["landscape", "desktop", "portrait"]) assert.equal(fs.readFileSync(path.join(out, "images/bryce", f, "title.png"), "utf8"), f);
  assert.equal(JSON.parse(fs.readFileSync(path.join(out, "ui-flow-map.json"), "utf8")).nodes.length, 1);
});

test("CLI: a part with no capture.json fails the merge, or with --allow-partial is reported as skipped", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "merge-"));
  const ok = writePart(dir, "landscape");
  const dead = path.join(dir, "capture-part-portrait");
  fs.mkdirSync(dead);
  fs.writeFileSync(path.join(dead, "steps.json"), JSON.stringify({ deps: { outcome: "failure" } }));
  const run = (...a) => spawnSync(process.execPath, [path.join(ROOT, "scripts/capture/merge.mjs"), "--out", path.join(dir, "out" + a.length), ...a, ok, dead], { encoding: "utf8" });
  assert.equal(run().status, 2);
  const r = run("--allow-partial");
  assert.equal(r.status, 0, r.stderr);
  const cap = JSON.parse(fs.readFileSync(path.join(dir, "out1", "capture.json"), "utf8"));
  assert.deepEqual(cap.skipped, [{ part: "capture-part-portrait", reason: "no capture.json (job failed early)" }]);
  assert.equal(JSON.parse(fs.readFileSync(path.join(dir, "out1", "steps.json"), "utf8")).deps.outcome, "failure");
});

test("the shoot matrix comes from the gate's batches over every form in config/capture.json (cells and HUD cells)", async () => {
  const { forms } = await import("../scripts/capture/batches.mjs");
  const cfg = JSON.parse(fs.readFileSync(path.join(ROOT, "config/capture.json"), "utf8"));
  const want = new Set([...cfg.cells, ...(cfg.hud?.cells || [])].map((c) => c.form));
  assert.deepEqual(forms(cfg).sort(), [...want].sort());
  const wf = fs.readFileSync(path.join(ROOT, ".github/workflows/capture-snapshot.yml"), "utf8");
  assert.match(wf, /matrix: \$\{\{ fromJSON\(needs\.gate\.outputs\.matrix\) \}\}/);
  assert.match(wf, /node scripts\/capture\/batches\.mjs --plan plan\.json/);
});

// ---- form x screen batches (#57) ----
const fullSel = (shot) => ({ mode: "full", pt_day: "2026-12-19", plan_mode: "all", reuse_from: null, shot, reused: [], fallback: {} });
const bpart = (form, batch, screens, o = {}) => part(form, {
  _part: `${form}-${batch}`, screens, shots: screens.length * 2, hud: null, selection: fullSel(["title", "settings", "hudmock"]), ...o,
});

test("partName: capture-part-<form>-<batch> -> form and part key", () => {
  assert.deepEqual(partName("parts/capture-part-landscape-b2"), { part: "landscape-b2", form: "landscape" });
  assert.deepEqual(partName("capture-part-portrait-hud"), { part: "portrait-hud", form: "portrait" });
});

test("batches of one form: cells listed once, shots summed, per-batch seconds kept", () => {
  const m = mergeSummaries([bpart("landscape", "b1", ["title"]), bpart("landscape", "b2", ["settings"], { seconds: 90 })]);
  assert.equal(m.cells.length, 2);
  assert.equal(m.shots, 4);
  assert.deepEqual(m.screens, ["title", "settings"]);
  assert.deepEqual(Object.keys(m.parts), ["landscape-b1", "landscape-b2"]);
});

test("unshot: every selected screen and the HUD must be shot in every form", () => {
  const hud = { exits: { default: 0 }, seconds: 30, shots: 10, page_errors: [] };
  const all = ["landscape", "desktop"].flatMap((f) => [bpart(f, "b1", ["title", "settings"]), bpart(f, "hud", [], { hud, shots: 10 })]);
  assert.deepEqual(unshot(all), []);
  assert.deepEqual(unshot(all.filter((p) => p._part !== "desktop-hud")), ["desktop/hudmock"]);
  const lost = [...all.slice(0, 2), bpart("desktop", "b1", ["title"]), all[3]];
  assert.deepEqual(unshot(lost), ["desktop/settings"]);
});

test("retryScreens: skipped gallery screens, the HUD on any HUD skip or hud-mock exit, the whole batch on a bare layout-audit failure", () => {
  assert.deepEqual(retryScreens(bpart("landscape", "b1", ["title", "settings"])), []);
  assert.deepEqual(retryScreens(bpart("landscape", "b1", ["title", "settings"], { layout_audit_exit: 1, skipped: [{ screen: "settings", profile: "bryce" }] })), ["settings"]);
  assert.deepEqual(retryScreens(bpart("landscape", "b1", ["title", "settings"], { layout_audit_exit: 3 })), ["title", "settings"]);
  assert.deepEqual(retryScreens(bpart("landscape", "hud", [], { hud: { exits: { default: 0, bryce: 1 }, shots: 5 } })), ["hudmock"]);
  assert.deepEqual(retryScreens(bpart("landscape", "hud", [], { hud: { exits: { default: 0 }, shots: 9 }, skipped: [{ screen: "hudmock-shipped-tv" }] })), ["hudmock"]);
});

test("applyRetry: a clean re-shoot of the skipped screens makes the part complete", () => {
  const base = bpart("landscape", "b1", ["title", "settings"], { shots: 3, layout_audit_exit: 1, seconds: 100,
    skipped: [{ screen: "settings", profile: "bryce", form: "landscape", reason: "page.click: Timeout" }] });
  assert.ok(partProblems(base).length);
  const retry = bpart("landscape", "b1", ["settings"], { shots: 2, seconds: 40 });
  const m = applyRetry(base, retry);
  assert.equal(m.shots, 4);
  assert.deepEqual(m.skipped, []);
  assert.equal(m.layout_audit_exit, 0);
  assert.equal(m.seconds, 140);
  assert.deepEqual(m.retried, ["settings"]);
  assert.deepEqual(partProblems(m), []);
});

test("applyRetry: still skipped after the re-shoot stays a problem (the job fails, nothing is published)", () => {
  const skip = { screen: "settings", profile: "bryce", form: "landscape", reason: "x" };
  const base = bpart("landscape", "b1", ["title", "settings"], { shots: 3, layout_audit_exit: 1, skipped: [skip] });
  const m = applyRetry(base, bpart("landscape", "b1", ["settings"], { shots: 1, layout_audit_exit: 1, skipped: [skip] }));
  assert.equal(m.shots, 3);
  assert.ok(partProblems(m).some((p) => /skipped/.test(p)));
});

test("applyRetry: a HUD re-shoot replaces the HUD result", () => {
  const base = bpart("landscape", "hud", [], { shots: 15, hud: { exits: { default: 0, bryce: 1 }, shots: 15 } });
  const m = applyRetry(base, bpart("landscape", "hud", [], { shots: 20, hud: { exits: { default: 0, bryce: 0 }, shots: 20 } }));
  assert.equal(m.shots, 20);
  assert.deepEqual(partProblems(m), []);
});

test("partProblems: a gallery short of cells x screens is not complete even with exit 0", () => {
  assert.match(partProblems(bpart("landscape", "b1", ["title", "settings"], { shots: 3 })).join(), /3 gallery shots, expected 4/);
});

test("CLI --expect: a planned part with no artifact fails the merge (re-run failed jobs must bring it back)", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "merge-"));
  const ok = writePart(dir, "landscape");
  const r = spawnSync(process.execPath, [path.join(ROOT, "scripts/capture/merge.mjs"), "--out", path.join(dir, "out"), "--expect", "landscape,desktop", ok], { encoding: "utf8" });
  assert.equal(r.status, 2);
  assert.match(r.stderr, /capture-part-desktop/);
});

test("CLI --retry-into: images of the re-shoot overwrite the part's, capture.json is folded, exit 0 when complete", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "merge-"));
  const mk = (name, cap, png) => {
    const d = path.join(dir, name);
    fs.mkdirSync(path.join(d, "images/bryce/landscape"), { recursive: true });
    if (png) fs.writeFileSync(path.join(d, "images/bryce/landscape/settings.png"), png);
    const { _form, _part, ...c } = cap;
    fs.writeFileSync(path.join(d, "capture.json"), JSON.stringify(c));
    return d;
  };
  const base = mk("capture-part-landscape-b1", bpart("landscape", "b1", ["title", "settings"], { shots: 3, layout_audit_exit: 1, skipped: [{ screen: "settings", profile: "bryce", form: "landscape" }] }), "old");
  const retry = mk("capture-part-landscape-b1-retry", bpart("landscape", "b1", ["settings"], { shots: 2 }), "new");
  const cli = (...a) => spawnSync(process.execPath, [path.join(ROOT, "scripts/capture/merge.mjs"), ...a], { encoding: "utf8" });
  assert.equal(cli("--retry-list", base).stdout.trim(), "settings");
  const r = cli("--retry-into", base, retry);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(fs.readFileSync(path.join(base, "images/bryce/landscape/settings.png"), "utf8"), "new");
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(base, "capture.json"), "utf8")).skipped, []);
});
