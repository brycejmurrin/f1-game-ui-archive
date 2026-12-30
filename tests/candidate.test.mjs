// node --test tests/*.test.mjs — scripts/capture/capture-candidate.mjs (argument parsing, cell/screen selection)
// and publish.py --candidate (manifest shape). No browser.
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs, refSpec, selectCells, selectScreens, candidateId, reviewCommands } from "../scripts/capture/capture-candidate.mjs";
import { plan } from "../scripts/capture/plan.mjs";
import { isUiPath } from "../scripts/capture/detect-ui-changes.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const CELLS = JSON.parse(fs.readFileSync(path.join(ROOT, "config/capture.json"), "utf8")).cells;

test("parseArgs: exactly one source, defaults to changed-vs-baseline screens, local only", () => {
  const o = parseArgs(["--ref", "13801"]);
  assert.equal(o.ref, "13801");
  assert.equal(o.screens, "changed");
  assert.equal(o.publish, false);
  assert.equal(o.review, true);
  assert.equal(parseArgs(["--f1-game=../f1", "--screens=changed-vs-baseline"]).screens, "changed");
  const p = parseArgs(["--f1-game", "x", "--cells", "default/landscape, desktop", "--publish", "--no-review", "--id", "idea-1"]);
  assert.deepEqual(p.cells, ["default/landscape", "desktop"]);
  assert.ok(p.publish && !p.review && p.id === "idea-1");
  assert.throws(() => parseArgs([]), /exactly one/);
  assert.throws(() => parseArgs(["--f1-game", "x", "--ref", "main"]), /exactly one/);
  assert.throws(() => parseArgs(["--ref"]), /needs a value/);
  assert.throws(() => parseArgs(["--ref", "x", "--bogus"]), /unknown flag/);
  assert.throws(() => parseArgs(["--ref", "x", "--id", "../escape"]), /--id/);
  assert.ok(parseArgs(["--help"]).help);
});

test("refSpec: PR numbers fetch pull/N/head; SHAs and branches fetch as given", () => {
  assert.deepEqual(refSpec("13801"), { fetch: "pull/13801/head", label: "PR #13801" });
  assert.deepEqual(refSpec("#42"), { fetch: "pull/42/head", label: "PR #42" });
  assert.equal(refSpec("b6020dde34").fetch, "b6020dde34");
  assert.equal(refSpec("claude/my-idea").fetch, "claude/my-idea");
});

test("selectCells matches profile/form, form, profile or viewport; typos fail loudly", () => {
  assert.equal(selectCells(CELLS, null).length, CELLS.length);
  assert.equal(selectCells(CELLS, ["all"]).length, CELLS.length);
  assert.deepEqual(selectCells(CELLS, ["default/landscape"]).map((c) => c.viewport), ["ios-iphone-landscape"]);
  assert.ok(selectCells(CELLS, ["desktop"]).every((c) => c.form === "desktop"));
  assert.ok(selectCells(CELLS, ["bryce"]).every((c) => c.profile === "bryce"));
  assert.deepEqual(selectCells(CELLS, ["desktop-1280x800"]).map((c) => `${c.profile}/${c.form}`), ["default/desktop"]);
  assert.throws(() => selectCells(CELLS, ["default/landscpe"]), /no cell matches default\/landscpe/);
});

const SCREENS = [{ id: "title", root: "#overlay" }, { id: "howtoplay", root: "#howtoplay" }, { id: "hud", root: "#hud" }, { id: "odd", root: ".x" }];
const OWN = { owners: { overlay: ["js/ui/title-flow.js"], howtoplay: ["js/ui/title-flow.js"], hud: ["js/ui/hud.js"] } };
const CATALOG = SCREENS.map((s) => s.id);
const sel = (screens, changed, extra = {}) => selectScreens({ screens, catalog: CATALOG, changed, isUi: isUiPath, planFn: plan, screenRoots: SCREENS, ownership: OWN, ...extra });

test("selectScreens: changed-vs-baseline goes through the detector's path rules and plan.mjs", () => {
  const s = sel("changed", ["js/ui/title-flow.js", "tests/foo.test.mjs", "docs/x.md"]);
  assert.deepEqual(s.screens, ["title", "howtoplay", "odd"], "owner screens + the always-shot unmapped root; non-UI files ignored");
  assert.equal(sel("changed", ["tests/foo.test.mjs"]).mode, "none");
  assert.equal(sel("changed", ["index.html"]).mode, "all", "shared file -> everything");
  assert.equal(sel("changed", null).mode, "all", "no baseline diff -> conservative all");
  assert.equal(sel("changed", ["js/ui/hud.js"], { planFn: null }).mode, "all", "no planner -> all");
});

test("selectScreens: explicit list and all", () => {
  assert.deepEqual(sel("title,hud", []).screens, ["title", "hud"]);
  assert.deepEqual(sel("all", []).screens, CATALOG);
  assert.throws(() => sel("title,nope", []), /not in this tree's catalog: nope/);
});

test("candidateId is filesystem-safe and says dirty / which ref", () => {
  const now = new Date("2026-12-19T01:02:03Z");
  assert.equal(candidateId({ sha: "b6020dde341227e9", dirty: true, now }), "20261219-0102-b6020dde34-dirty");
  assert.equal(candidateId({ sha: "b6020dde341227e9", ref: "#13801", now }), "20261219-0102-b6020dde34-pr13801");
  assert.equal(candidateId({ sha: "b6020dde341227e9", ref: "claude/x y", now }), "20261219-0102-b6020dde34-claude_x_y");
  assert.match(candidateId({ sha: "abcdef0123456789", ref: "abcdef0", now }), /^[\w.-]+$/);
});

test("reviewCommands feature-detects tools by file", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cand-tools-"));
  fs.mkdirSync(path.join(dir, "scripts/agent"), { recursive: true });
  fs.writeFileSync(path.join(dir, "scripts/agent/review-compare.py"), "");
  const t = reviewCommands(dir, { baseSnapshot: "2026-12-18-b6020dde34", candidateDir: path.join(dir, "candidates/x") });
  const rc = t.find((x) => x.file === "scripts/agent/review-compare.py");
  assert.ok(rc.present);
  assert.deepEqual(rc.cmd.slice(2, 4), ["2026-12-18-b6020dde34", "candidates/x"]);
  assert.ok(t.filter((x) => x.file !== "scripts/agent/review-compare.py").every((x) => !x.present));
  const real = reviewCommands(ROOT, { baseSnapshot: "b", candidateDir: path.join(ROOT, "candidates/x") });
  for (const f of ["scripts/agent/ui-lint.py", "scripts/site/build-snapshot-diff.py", "scripts/agent/review-compare.py"]) assert.ok(real.find((x) => x.file === f).present, `${f} on main`);
});

// publish.py --candidate on a tiny fake capture: snapshot meta.json shape + candidate block,
// no state/index writes, partial capture recorded rather than refused.
function havePillow() {
  return spawnSync("python3", ["-c", "import PIL, numpy"]).status === 0;
}
test("publish.py --candidate writes the snapshot manifest shape plus `candidate`, never state or index", { skip: !havePillow() && "needs Pillow + numpy" }, () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cand-pub-"));
  const f1 = path.join(dir, "f1");
  fs.mkdirSync(f1);
  const g = (...a) => spawnSync("git", ["-C", f1, ...a], { encoding: "utf8" });
  g("init", "-q"); g("-c", "user.email=a@b", "-c", "user.name=a", "commit", "-q", "--allow-empty", "-m", "idea");
  const sha = g("rev-parse", "HEAD").stdout.trim();
  const cap = path.join(dir, "cand/capture");
  for (const p of ["default", "bryce"]) {
    fs.mkdirSync(path.join(cap, "images", p, "landscape"), { recursive: true });
    spawnSync("python3", ["-c", `from PIL import Image; Image.new("RGB",(40,20),(${p === "bryce" ? 200 : 10},0,0)).save("${path.join(cap, "images", p, "landscape", "title.png")}")`]);
  }
  const finding = (el) => ({ rule: "clipped", sev: "error", el, text: "Start", box: [4, 4, 10, 6], detail: "clipped past the edge" });
  fs.writeFileSync(path.join(cap, "lint.json"), JSON.stringify({ sha, cells: [{ screen: "title", profile: "default", form: "landscape",
    viewport: "ios-iphone-landscape", vw: 40, vh: 20, findings: [finding("#old"), finding("#new")] }] }));
  fs.writeFileSync(path.join(cap, "ui-flow-map.json"), JSON.stringify({ nodes: [{ id: "title", label: "Title", category: "Main Menus" }], edges: [] }));
  fs.writeFileSync(path.join(cap, "capture.json"), JSON.stringify({ sha, shots: 2, cells: CELLS.slice(0, 2), seconds: 1, layout_audit_exit: 1,
    skipped: [{ screen: "howtoplay", profile: "default", form: "landscape", reason: "timeout" }] }));
  const cand = path.join(dir, "cand/candidate.json");
  fs.writeFileSync(cand, JSON.stringify({ id: "t1", ref: "PR #1", sha, dirty: true, base_snapshot: "2026-12-18-b6020dde34", base_sha: "b6020dde34", changed_files: ["js/ui/title-flow.js"], screen_selection: { mode: "some" } }));
  const site = path.join(dir, "site"), state = path.join(dir, "state.json");
  const out = path.join(dir, "cand");
  const r = spawnSync("python3", [path.join(ROOT, "scripts/publish/publish.py"), cap, "--f1-game", f1, "--site", site, "--state", state,
    "--candidate", cand, "--out", out, "--asset-store", path.join(out, "assets"), "--asset-url", "../assets/"], { encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout.trim(), "t1");
  const meta = JSON.parse(fs.readFileSync(path.join(out, "meta.json"), "utf8"));
  // Retention keeps only the newest snapshot(s) on main: compare against whichever real one is there.
  const realSnap = fs.readdirSync(path.join(ROOT, "site/snapshots")).filter((d) => fs.existsSync(path.join(ROOT, "site/snapshots", d, "meta.json"))).sort().pop();
  const snapKeys = Object.keys(JSON.parse(fs.readFileSync(path.join(ROOT, "site/snapshots", realSnap, "meta.json"), "utf8")));
  // `dom` is written only when the capture has DOM outlines (publish.py meta), and this fixture has none:
  // the first snapshot on main with outlines (2026-12-19-0897260a05) made the check depend on which one is newest.
  const OPTIONAL = new Set(["dom"]);
  for (const k of snapKeys) if (!OPTIONAL.has(k)) assert.ok(k in meta, `candidate meta.json lacks snapshot key ${k}`);
  assert.deepEqual(Object.keys(meta.candidate).slice(0, 4), ["ref", "sha", "dirty", "base_snapshot"]);
  assert.equal(meta.candidate.base_snapshot, "2026-12-18-b6020dde34");
  assert.equal(meta.candidate.dirty, true);
  assert.equal(meta.snapshot_id, "t1");
  assert.equal(meta.stats.skipped_cells, 1, "partial capture recorded");
  assert.equal(meta.compare.asset_store, "assets/");
  assert.ok(fs.existsSync(path.join(out, "compare/index.html")));
  assert.ok(fs.readdirSync(path.join(out, "assets")).length > 0, "images in the candidate's own asset store");
  assert.ok(!fs.existsSync(state), "state/last-capture.json untouched");
  assert.ok(!fs.existsSync(path.join(site, "index.html")) && !fs.existsSync(path.join(site, "snapshots")), "no landing page / snapshot history writes");
  const again = spawnSync("python3", [path.join(ROOT, "scripts/publish/publish.py"), cap, "--f1-game", f1, "--site", site, "--state", state, "--candidate", cand, "--out", out], { encoding: "utf8" });
  assert.notEqual(again.status, 0, "never overwrites an existing candidate");

  // --publish layout: site/candidates/<id>/assets survives deploy-pages' --pack-site, whose GC
  // drops every site/assets file no kept snapshot references.
  fs.mkdirSync(path.join(site, "snapshots"), { recursive: true });
  fs.mkdirSync(path.join(site, "assets"), { recursive: true });
  const baseLint = path.join(site, "snapshots", "2026-12-18-b6020dde34", "lint");
  fs.mkdirSync(baseLint, { recursive: true });
  fs.writeFileSync(path.join(baseLint, "lint.json"), JSON.stringify({ cells: [{ screen: "title", profile: "default", form: "landscape", findings: [finding("#old")] }] }));
  fs.writeFileSync(path.join(site, "assets", "0".repeat(64) + ".webp"), "orphan");
  // The baseline already archives this SHA (a dirty working tree on it): the candidate still publishes.
  fs.writeFileSync(state, JSON.stringify({ last_captured_sha: sha, snapshot_id: "2026-12-18-b6020dde34" }));
  const pubOut = path.join(site, "candidates", "t2");
  const cand2 = path.join(dir, "cand/candidate2.json");
  fs.writeFileSync(cand2, JSON.stringify({ ...JSON.parse(fs.readFileSync(cand, "utf8")), id: "t2", planned_base: { id: "2026-12-17-aaaaaaaaaa", sha: "aaaaaaaaaa" } }));
  const p2 = spawnSync("python3", [path.join(ROOT, "scripts/publish/publish.py"), cap, "--f1-game", f1, "--site", site, "--state", state,
    "--candidate", cand2, "--out", pubOut, "--asset-store", path.join(pubOut, "assets"), "--asset-url", "../assets/"], { encoding: "utf8" });
  assert.equal(p2.status, 0, p2.stderr);
  assert.equal(p2.stdout.trim(), "t2");
  assert.ok(!("planned_base" in meta.candidate), "only recorded when the baseline was replaced");
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(pubOut, "meta.json"), "utf8")).candidate.planned_base, { id: "2026-12-17-aaaaaaaaaa", sha: "aaaaaaaaaa" }, "a replaced baseline stays on record (#205)");
  const before = fs.readdirSync(path.join(pubOut, "assets")).sort();
  const lintSum = JSON.parse(fs.readFileSync(path.join(pubOut, "lint", "summary.json"), "utf8"));
  assert.deepEqual([lintSum.previous, lintSum.total, lintSum.new], ["2026-12-18-b6020dde34", 2, 1], "lint 'new' is measured against the baseline snapshot");
  const thumbs = JSON.parse(fs.readFileSync(path.join(pubOut, "lint", "lint.json"), "utf8")).cells[0].findings.map((f) => f.thumb).filter(Boolean);
  assert.ok(thumbs.length > 0 && thumbs.every((t) => before.includes(t)), "lint thumbnails in the candidate's own assets/");
  assert.match(fs.readFileSync(path.join(pubOut, "lint", "index.html"), "utf8"), /"\.\.\/assets\/[0-9a-f]{64}\.webp"/);
  assert.deepEqual(fs.readdirSync(path.join(site, "assets")), ["0".repeat(64) + ".webp"], "nothing written to the shared site/assets");
  const pack = spawnSync("python3", [path.join(ROOT, "scripts/site/build-compare-site.py"), "--pack-site", site, "--keep", "40"], { encoding: "utf8" });
  assert.equal(pack.status, 0, pack.stderr);
  assert.ok(!fs.existsSync(path.join(site, "assets", "0".repeat(64) + ".webp")), "pack-site did run its GC");
  assert.deepEqual(fs.readdirSync(path.join(pubOut, "assets")).sort(), before, "candidate assets untouched by pack-site");
});
