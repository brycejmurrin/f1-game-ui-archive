// node --test tests/*.test.mjs — agent tools: latest/apex-shot.mjs (against a fixture site served
// locally, with a stub GitHub compare API and live shell), scripts/ops/pipeline_status.mjs (status.json),
// scripts/capture/capture-request.mjs (capture-request issues), and dom_url in latest/index.json.
import test from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { sha, fixtureSite, addCandidate } from "./fixtures/agent-site.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const PAGES = "https://brycejmurrin.github.io/f1-game-ui-archive/";
const HELPER = path.join(ROOT, "site/latest/apex-shot.mjs");
const A = "b".repeat(40); // fixture's archived sha
const readJSON = (p) => JSON.parse(fs.readFileSync(p, "utf8"));

process.env.APEX_SHOT_LIB = "1";
const shot = await import(HELPER);
const status = await import(path.join(ROOT, "scripts/ops/pipeline_status.mjs"));
const req = await import(path.join(ROOT, "scripts/capture/capture-request.mjs"));

function buildSite({ dom = true } = {}) {
  const { site, hashes } = fixtureSite();
  if (dom) {
    const doc = Buffer.from(JSON.stringify({ nodes: [{ role: "button", name: "Back" }, { role: "heading", name: "Settings" }] }));
    const h = sha(doc);
    fs.writeFileSync(path.join(site, "assets", h + ".json"), doc);
    const d = path.join(site, "snapshots/2026-12-19-bbbbbbbbbb/dom");
    fs.mkdirSync(d, { recursive: true });
    fs.writeFileSync(path.join(d, "index.json"), JSON.stringify({ version: 1, cells: 1, screens: {
      title: { cells: { "bryce/landscape": { sha256: h, path: `assets/${h}.json`, bytes: doc.length, nodes: 2 } } } } }));
    hashes.dom = h;
  }
  const r = spawnSync("python3", [path.join(ROOT, "scripts/site/build-archive-index.py"), "--site", site], { encoding: "utf8", env: { ...process.env, PYTHONDONTWRITEBYTECODE: "1" } });
  assert.equal(r.status, 0, r.stderr);
  return { site, hashes };
}

test("index.json: dom_url, dom_sha256, dom_nodes per cell from snapshots/<id>/dom/index.json; null without it", () => {
  const { site, hashes } = buildSite();
  const m = readJSON(path.join(site, "latest/index.json"));
  const t = m.screens.find((s) => s.id === "title");
  assert.deepEqual([t.cells["bryce/landscape"].dom_url, t.cells["bryce/landscape"].dom_sha256, t.cells["bryce/landscape"].dom_nodes],
    [PAGES + `assets/${hashes.dom}.json`, hashes.dom, 2]);
  assert.deepEqual([t.cells["default/landscape"].dom_url, t.cells["default/landscape"].dom_sha256, t.cells["default/landscape"].dom_nodes], [null, null, null]);
  assert.equal(m.dom_index_url, PAGES + "snapshots/2026-12-19-bbbbbbbbbb/dom/index.json");
  assert.equal(m.status_url, PAGES + "latest/status.json");
  assert.equal(m.helper_url, PAGES + "latest/apex-shot.mjs");
  const one = readJSON(path.join(site, "latest/screens/title.json"));
  assert.equal(one.screen.cells["bryce/landscape"].dom_sha256, hashes.dom);

  const bare = buildSite({ dom: false });
  const m2 = readJSON(path.join(bare.site, "latest/index.json"));
  assert.equal(m2.dom_index_url, null);
  for (const s of [...m2.screens, ...m2.hud]) for (const c of Object.values(s.cells)) assert.deepEqual([c.dom_url, c.dom_sha256, c.dom_nodes], [null, null, null]);
});

test("ui-rules.json mirrors the detector's rules (same classification as detect-ui-changes.mjs)", async () => {
  const { site } = buildSite({ dom: false });
  const rules = readJSON(path.join(site, "latest/ui-rules.json"));
  assert.equal(rules.schema, "apex-ui-rules/1");
  const det = await import(path.join(ROOT, "scripts/capture/detect-ui-changes.mjs"));
  const cls = shot.classifier(rules);
  const owners = readJSON(path.join(ROOT, "config/dom-owners.json")).owners;
  const paths = ["css/menu.css", "js/ui/hud.js", "js/physics/tyre.js", "README.md", "tools/ui/menu-screens.mjs", "js/agent/x.js", ...owners.slice(0, 20)];
  for (const p of paths) assert.equal(cls(p), det.classifyPath(p), p);
});

test("apex-shot: cell spec and args", () => {
  assert.equal(shot.cellKey(undefined), "bryce/landscape");
  assert.equal(shot.cellKey("portrait"), "bryce/portrait");
  assert.equal(shot.cellKey("default"), "default/landscape");
  assert.equal(shot.cellKey("default/desktop"), "default/desktop");
  const o = shot.parseArgs(["settings", "desktop", "--sha", "ABCDEF1", "--dom", "--out=x"]);
  assert.deepEqual([o.screen, o.cell, o.sha, o.dom, o.out], ["settings", "bryce/desktop", "abcdef1", true, "x"]);
});

test("apex-shot: iPad forms (positional and --form / --profile)", () => {
  assert.equal(shot.cellKey("ipadportrait"), "bryce/ipadportrait");
  assert.equal(shot.cellKey("default/ipadlandscape"), "default/ipadlandscape");
  assert.equal(shot.parseArgs(["garage", "--form", "ipadlandscape"]).cell, "bryce/ipadlandscape");
  assert.equal(shot.parseArgs(["garage", "--form=ipadportrait", "--profile", "default"]).cell, "default/ipadportrait");
  assert.equal(shot.parseArgs(["garage", "default/portrait", "--form", "ipadportrait"]).cell, "default/ipadportrait");
  // a bad form exits 1 with the list of forms (usage), not a confusing 'missing' later
  const r = spawnSync(process.execPath, [path.join(ROOT, "site/latest/apex-shot.mjs"), "garage", "--form", "tablet", "--no-download"], { encoding: "utf8", env: { ...process.env, APEX_SHOT_LIB: "" } });
  assert.equal(r.status, 1);
  assert.match(r.stderr, /--form must be one of portrait, landscape, desktop, ipadportrait, ipadlandscape/);
});

test("apex-shot freshness: fresh / pending / stale / fresh-without-UI-change, from index + status + compare", async () => {
  const manifest = { sha: { full: A, short: A.slice(0, 10) } };
  const rules = { include: ["css/**", "js/ui/**"], exclude: [], capture_inputs: ["tools/ui/menu-screens.mjs"], dom_owners: [] };
  const deps = (cmp) => ({ compare: async () => cmp, rules: async () => rules });
  const T = "c".repeat(40);
  let f = await shot.freshness({ manifest, status: null, target: A.slice(0, 7), targetSource: "--sha", deps: deps(null) });
  assert.equal(f.state, "fresh");
  const st = { capture: { state: "running", runs: [{ kind: "candidate", ref: T, state: "running", phase: "in_progress", url: "u" }] } };
  f = await shot.freshness({ manifest, status: st, target: T, targetSource: "--sha", deps: deps(null) });
  assert.deepEqual([f.state, f.run], ["pending", "u"]);
  f = await shot.freshness({ manifest, status: null, target: T, targetSource: "--sha", deps: deps({ status: "ahead", ahead_by: 2, files: [{ filename: "css/menu.css" }, { filename: "README.md" }] }) });
  assert.equal(f.state, "stale");
  assert.match(f.reason, /1 UI-affecting file\(s\) changed \(css\/menu\.css\)/);
  f = await shot.freshness({ manifest, status: null, target: T, targetSource: "--sha", deps: deps({ status: "ahead", ahead_by: 2, files: [{ filename: "README.md" }] }) });
  assert.equal(f.state, "fresh");
  f = await shot.freshness({ manifest, status: null, target: T, targetSource: "--sha", deps: { compare: async () => { throw new Error("HTTP 403"); }, rules: async () => rules } });
  assert.equal(f.state, "stale");
  assert.match(f.reason, /could not compare/);
  // status.json already knows the live sha has no UI change: no API call needed
  const live = { archived: { sha: A }, live: { sha: T, ui_changed: false, reason: "no UI files" }, capture: { runs: [] } };
  f = await shot.freshness({ manifest, status: live, target: T, targetSource: "live", deps: { compare: async () => assert.fail("no compare"), rules: async () => rules } });
  assert.equal(f.state, "fresh");
  // a capture input counts too
  f = await shot.freshness({ manifest, status: null, target: T, targetSource: "--sha", deps: deps({ status: "ahead", ahead_by: 1, files: [{ filename: "tools/ui/menu-screens.mjs" }] }) });
  assert.equal(f.state, "stale");
});

/** Serve a built fixture site at /, a stub GitHub API at /gh/ and a live f1-game shell at /live/. */
async function serve(site, { liveSha, compare = {}, statusDoc }) {
  const srv = http.createServer((q, r) => {
    const u = new URL(q.url, "http://x");
    if (u.pathname === "/live/") { r.end(`<html><head><meta name="apex-sha" content="${liveSha}"></head></html>`); return; }
    const cm = u.pathname.match(/^\/gh\/repos\/brycejmurrin\/f1-game\/compare\/([0-9a-f]+)\.\.\.([0-9a-f]+)$/);
    if (cm) { const doc = compare[cm[2]]; r.statusCode = doc ? 200 : 404; r.end(JSON.stringify(doc || { message: "Not Found" })); return; }
    if (u.pathname === "/latest/status.json" && statusDoc) { r.end(JSON.stringify(statusDoc)); return; }
    const f = path.join(site, decodeURIComponent(u.pathname));
    if (!f.startsWith(site) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) { r.statusCode = 404; r.end(); return; }
    r.end(fs.readFileSync(f));
  });
  await new Promise((ok) => srv.listen(0, "127.0.0.1", ok));
  const base = `http://127.0.0.1:${srv.address().port}/`;
  // Point the published manifest at this server (the generator writes Pages URLs).
  const cands = fs.existsSync(path.join(site, "candidates")) ? fs.readdirSync(path.join(site, "candidates")).map((n) => path.join(site, "candidates", n, "index.json")).filter((p) => fs.existsSync(p)) : [];
  for (const p of [path.join(site, "latest/index.json"), ...cands, ...fs.readdirSync(path.join(site, "latest/screens")).map((n) => path.join(site, "latest/screens", n))]) {
    fs.writeFileSync(p, fs.readFileSync(p, "utf8").replaceAll(PAGES, base).replaceAll("https://brycejmurrin.github.io/f1-game/", base + "live/"));
  }
  return { srv, base };
}

function cli(args, env) {
  return new Promise((ok) => {
    const p = spawn(process.execPath, [HELPER, ...args], { env: { ...process.env, APEX_SHOT_LIB: "", GITHUB_TOKEN: "", GH_TOKEN: "", ...env } });
    let out = "", err = "";
    p.stdout.on("data", (d) => (out += d));
    p.stderr.on("data", (d) => (err += d));
    p.on("close", (code) => { let json = null; try { json = JSON.parse(out); } catch {} ok({ code, json, out, err }); });
  });
}

test("apex-shot CLI against a locally served fixture site", async () => {
  const { site, hashes } = buildSite();
  const C = "c".repeat(40), D = "d".repeat(40), E = "e".repeat(40);
  const { srv, base } = await serve(site, {
    liveSha: A,
    compare: { [C]: { status: "ahead", ahead_by: 3, files: [{ filename: "css/garage.css" }, { filename: "docs/x.md" }] },
      [D]: { status: "ahead", ahead_by: 1, files: [{ filename: "docs/notes.md" }] } },
    statusDoc: { schema: "apex-ui-status/1", archived: { sha: A }, capture: { state: "running", runs: [{ kind: "candidate", ref: E, state: "running", phase: "in_progress", url: "https://run/1" }] }, pending: null, last_failure: null },
  });
  const out = fs.mkdtempSync(path.join(os.tmpdir(), "apexshot-"));
  const env = { APEX_GH_API: base + "gh" };
  try {
    // live == archived: fresh, image + DOM saved and verified
    let r = await cli(["title", "--base", base, "--out", out, "--dom"], env);
    assert.equal(r.code, 0, r.out + r.err);
    assert.equal(r.json.state, "fresh");
    assert.equal(r.json.target_source, "live");
    assert.equal(r.json.cell, "bryce/landscape");
    assert.equal(sha(fs.readFileSync(r.json.image.path)), hashes["2026-12-19-bbbbbbbbbb|title|bryce/landscape"]);
    assert.equal(sha(fs.readFileSync(r.json.dom.path)), hashes.dom);
    assert.equal(r.json.dom.nodes, 2);
    // a cell without a DOM outline says so
    r = await cli(["title", "default/landscape", "--base", base, "--out", out, "--dom"], env);
    assert.equal(r.json.dom.url, null);
    // UI changed after the archived sha: stale with the file and a capture-request hint
    r = await cli(["title", "--sha", C, "--base", base, "--out", out], env);
    assert.equal(r.code, 3, r.out + r.err);
    assert.equal(r.json.state, "stale");
    assert.match(r.json.reason, /css\/garage\.css/);
    assert.match(r.json.request_capture.gh, /labels\[\]=capture-request/);
    assert.ok(fs.existsSync(r.json.image.path), "stale still downloads the (older) image");
    // no UI file changed: fresh
    r = await cli(["title", "--sha", D, "--base", base, "--no-download"], env);
    assert.equal(r.code, 0, r.out);
    assert.equal(r.json.image.path, null);
    // a candidate capture of that sha is running: pending
    r = await cli(["title", "--sha", E, "--base", base, "--no-download"], env);
    assert.equal(r.code, 4, r.out);
    assert.equal(r.json.run_url, "https://run/1");
    // missing screen / cell
    r = await cli(["tit", "--base", base, "--no-download"], env);
    assert.equal(r.code, 5);
    assert.match(r.json.reason, /similar: title/);
    r = await cli(["garage", "portrait", "--base", base, "--no-download"], env);
    assert.equal(r.json.state, "missing");
    // bad usage
    r = await cli(["title", "--sha", "xyz", "--base", base], env);
    assert.equal(r.code, 1);
  } finally { srv.close(); }
});

test("apex-shot runs from stdin (curl ... | node --input-type=module - <screen>)", async () => {
  const { site } = buildSite({ dom: false });
  const { srv, base } = await serve(site, { liveSha: A });
  try {
    const r = await new Promise((ok) => {
      const p = spawn(process.execPath, ["--input-type=module", "-", "title", "--base", base, "--no-download"], { env: { ...process.env, APEX_SHOT_LIB: "" } });
      let out = "";
      p.stdout.on("data", (d) => (out += d));
      p.on("close", (code) => ok({ code, out }));
      p.stdin.end(fs.readFileSync(HELPER));
    });
    assert.equal(r.code, 0, r.out);
    assert.equal(JSON.parse(r.out).state, "fresh");
  } finally { srv.close(); }
});

test("pipeline_status: capture phase, failures, rolling issue, candidate titles", () => {
  assert.deepEqual(status.capturePhase([{ name: "Compare live", status: "completed" }, { name: "Capture UI screenshots at the deployed SHA (#5) / Shoot landscape b1", status: "in_progress" }]),
    { state: "running", phase: "Shoot landscape b1" });
  assert.equal(status.capturePhase([{ name: "Capture UI x / Gate", status: "queued" }]).state, "queued");
  assert.equal(status.capturePhase([{ name: "Compare live", status: "in_progress" }]).state, "detect");
  assert.deepEqual(status.failedSteps([{ name: "Capture UI / Shoot desktop hud", conclusion: "failure", steps: [{ name: "Capture", conclusion: "failure" }] }, { name: "ok", conclusion: "success" }]),
    ["Capture UI / Shoot desktop hud: step `Capture` failed"]);
  const p = status.pendingFromIssues([{ number: 9, html_url: "u", created_at: "t", labels: [{ name: "ui-change-detected" }], body: `<!-- ui-change-rolling -->\n<!-- ui-change-sha: ${"f".repeat(40)} -->` }]);
  assert.deepEqual([p.sha, p.issue], ["f".repeat(40), 9]);
  assert.equal(status.pendingFromIssues([]), null);
  assert.deepEqual(status.candidateTitle(`Capture candidate ${"a".repeat(40)} (request #12)`), { ref: "a".repeat(40), request: 12 });
  assert.deepEqual(status.candidateTitle("Capture candidate my-branch"), { ref: "my-branch", request: null });
});

test("pipeline_status: buildStatus from stubbed API; signature ignores timestamps", async () => {
  const F = "f".repeat(40);
  const routes = {
    "issues?state=open": [{ number: 9, html_url: "https://i/9", created_at: "2026-12-19T11:00:00Z", labels: [{ name: "ui-change-detected" }], body: `<!-- ui-change-rolling -->\n<!-- ui-change-sha: ${F} -->` }],
    "issues/9/comments": [{ created_at: "2026-12-19T11:20:00Z", body: "Automatic capture of `ffffffffff` did **not** publish: step `capture` failed\n\nmore" }],
    "detect-ui-changes.yml/runs": { workflow_runs: [
      { id: 2, status: "in_progress", html_url: "https://r/2", created_at: "2026-12-19T11:30:00Z" },
      { id: 1, status: "completed", conclusion: "failure", html_url: "https://r/1", created_at: "2026-12-19T11:00:00Z", updated_at: "2026-12-19T11:21:00Z" }] },
    "runs/2/jobs": { jobs: [{ name: "Compare", status: "completed" }, { name: "Capture UI screenshots at the deployed SHA (#5) / Gate (x)", status: "in_progress" }] },
    "capture-candidate.yml/runs": { workflow_runs: [{ id: 3, status: "queued", html_url: "https://r/3", display_title: `Capture candidate ${"a".repeat(40)} (request #12)`, created_at: "2026-12-19T11:31:00Z" }] },
  };
  status.setIo({
    gh: async (u) => { const k = Object.keys(routes).find((k) => u.includes(k)); if (!k) throw new Error("unexpected " + u); return routes[k]; },
    detect: async () => ({ deployed_sha: F, short_sha: F.slice(0, 10), deployed_sha_source: "live", ui_changed: true, reason: "2 UI files", matched_count: 2, compare_url: "c" }),
  });
  const s = await status.buildStatus({ now: new Date("2026-12-19T11:32:00Z") });
  assert.equal(s.schema, "apex-ui-status/1");
  assert.equal(s.capture.state, "running");
  assert.deepEqual(s.capture.runs.map((r) => [r.kind, r.state, r.phase, r.sha || r.ref]),
    [["snapshot", "running", "Gate (x)", F], ["candidate", "queued", "queued", "a".repeat(40)]]);
  assert.deepEqual([s.pending.sha, s.pending.issue], [F, 9]);
  assert.equal(s.live.ui_changed, true);
  assert.equal(s.last_failure.run_id, 1);
  assert.match(s.last_failure.reason, /^Automatic capture of `ffffffffff` did not publish: step `capture` failed$/);
  assert.equal(s.errors, undefined);
  const later = { ...s, generated_at: "x", live: { ...s.live, checked_at: "y" } };
  assert.equal(status.signature(later), status.signature(s));
  assert.notEqual(status.signature({ ...s, capture: { state: "idle", runs: [] } }), status.signature(s));
  assert.equal(status.signature(null), null);
});

test("capture-request: body parsing and validation", () => {
  const S = "0123456789abcdef0123456789abcdef01234567";
  assert.deepEqual(req.parseBody(`ref: ${S}`), { ref: S, kind: "sha", screens: "changed", cells: "all" });
  assert.deepEqual(req.parseBody(`Please shoot this\n\n- branch: \`claude/new-hud\`\nscreens: settings,garage\ncells: bryce/landscape`),
    { ref: "claude/new-hud", kind: "branch", screens: "settings,garage", cells: "bryce/landscape" });
  assert.equal(req.parseBody(`commit ${S.toUpperCase()} broke it`).ref, S);
  assert.match(req.parseBody("nothing here").error, /no `ref:/);
  assert.match(req.parseBody(`${S} vs ${"f".repeat(40)}`).error, /several shas/);
  assert.match(req.parseBody("ref: abc1234").error, /short shas/);
  assert.match(req.parseBody("sha: main").error, /40-hex/);
  for (const bad of ["ref: -rf", "ref: a..b", "ref: $(id)", "ref: x;rm", "ref: a/", "ref: x@{1}"]) assert.ok(req.parseBody(bad).error, bad);
  assert.match(req.parseBody(`ref: ${S}\nscreens: a;b`).error, /screens/);
});

test("capture-request: only labeled events on open issues by the owner or collaborators", () => {
  const ev = (o = {}) => ({ action: "labeled", label: { name: "capture-request" }, issue: { number: 1, state: "open", author_association: "OWNER", body: "", ...o } });
  assert.equal(req.gate(ev()), null);
  assert.equal(req.gate(ev({ author_association: "COLLABORATOR" })), null);
  for (const a of ["NONE", "CONTRIBUTOR", "FIRST_TIME_CONTRIBUTOR", undefined]) assert.match(req.gate(ev({ author_association: a })), /not owner/);
  assert.ok(req.gate({ ...ev(), action: "opened" }));
  assert.ok(req.gate({ ...ev(), label: { name: "bug" } }));
  assert.ok(req.gate(ev({ state: "closed" })));
  assert.ok(req.gate(ev({ pull_request: {} })));
});

test("capture-request: resolves a branch to its tip, dispatches with request=<issue>, comments the run; rejects unknown refs", async () => {
  const S = "1".repeat(40);
  const calls = [];
  let now = Date.parse("2026-12-19T12:00:00Z");
  req.setIo({
    now: () => now, sleep: async () => { now += 5000; },
    gh: async (u, init = {}) => {
      calls.push([init.method || "GET", u, init.body ? JSON.parse(init.body) : null]);
      if (u === "/repos/brycejmurrin/f1-game/branches/claude/new-hud") return { commit: { sha: S } };
      if (u.startsWith("/repos/brycejmurrin/f1-game/branches/")) { const e = new Error("404"); e.status = 404; throw e; }
      if (u.includes("capture-candidate.yml/runs")) return { workflow_runs: [{ display_title: `Capture candidate ${S} (request #7)`, created_at: "2026-12-19T12:00:03Z", html_url: "https://run/7" }] };
      return {};
    },
  });
  const ev = (body) => ({ action: "labeled", label: { name: "capture-request" }, issue: { number: 7, state: "open", author_association: "OWNER", body } });
  const r = await req.handle(ev("ref: claude/new-hud\nscreens: settings"));
  assert.deepEqual(r, { action: "dispatched", sha: S, run: "https://run/7" });
  const disp = calls.find(([m, u]) => m === "POST" && u.endsWith("/dispatches"));
  assert.deepEqual(disp[2], { ref: "main", inputs: { ref: S, screens: "settings", cells: "all", request: "7" } });
  const c = calls.find(([m, u]) => m === "POST" && u.endsWith("/issues/7/comments"));
  assert.match(c[2].body, /https:\/\/run\/7/);

  calls.length = 0;
  const bad = await req.handle(ev("ref: no-such-branch"));
  assert.equal(bad.action, "rejected");
  assert.ok(calls.some(([m, u]) => m === "DELETE" && u.endsWith("/labels/capture-request")));
  assert.ok(!calls.some(([, u]) => u.endsWith("/dispatches")), "nothing dispatched");
  assert.deepEqual(await req.handle({ ...ev("x"), issue: { ...ev("x").issue, author_association: "NONE" } }), { action: "ignored", reason: "author association NONE is not owner/collaborator" });
});

test("workflows: capture-request is label-only, owner/collaborator-gated, never interpolates the issue body", () => {
  const wf = fs.readFileSync(path.join(ROOT, ".github/workflows/capture-request.yml"), "utf8");
  assert.match(wf, /^on:\n {2}issues:\n {4}types: \[labeled\]\n\n/m);
  assert.match(wf, /github\.event\.label\.name == 'capture-request'/);
  assert.match(wf, /contains\(fromJSON\('\["OWNER","COLLABORATOR","MEMBER"\]'\), github\.event\.issue\.author_association\)/);
  assert.doesNotMatch(wf, /github\.event\.issue\.(body|title)/);
  assert.doesNotMatch(wf, /secrets\./);
  assert.doesNotMatch(wf, /contents: write/);
  const cand = fs.readFileSync(path.join(ROOT, ".github/workflows/capture-candidate.yml"), "utf8");
  assert.match(cand, /^run-name: "Capture candidate \$\{\{ inputs\.ref \}\}.*request #\{0\}/m, "run-name carries the request number");
  const report = cand.split("\n  report:\n")[1];
  assert.ok(report, "report job");
  assert.doesNotMatch(report, /checkout|npm|npx|capture\.mjs|contents: write/);
  assert.match(report, /\[\[ "\$REQUEST" =~ \^\[0-9\]\{1,7\}\$ \]\]/);
  const ps = fs.readFileSync(path.join(ROOT, ".github/workflows/pipeline-status.yml"), "utf8");
  assert.match(ps, /workflows: \["Detect f1-game UI changes", "Capture a candidate \(unshipped f1-game UI\)"\]/);
  for (const [f, name] of [["detect-ui-changes.yml", "Detect f1-game UI changes"], ["capture-candidate.yml", "Capture a candidate (unshipped f1-game UI)"]]) {
    assert.ok(fs.readFileSync(path.join(ROOT, ".github/workflows", f), "utf8").startsWith(`name: ${name}\n`), f);
  }
  assert.doesNotMatch(ps, /npm |npx |capture\.mjs/, "the refresher runs archive code only");
  const dp = fs.readFileSync(path.join(ROOT, ".github/workflows/deploy-pages.yml"), "utf8");
  assert.match(dp, /pipeline_status\.mjs --out site\/latest\/status\.json \|\|/, "status never fails the deploy");
});

test("AGENTS.md documents apex-shot, status.json, capture-request and the dom fields; agents.txt is identical", () => {
  const md = fs.readFileSync(path.join(ROOT, "site/latest/AGENTS.md"), "utf8");
  for (const s of ["apex-shot.mjs", "status.json", "capture-request", "dom_url", "dom_sha256", "dom_nodes"]) assert.ok(md.includes(s), s);
  for (const s of ["--candidate", "candidates/<id>/index.json", "latest_pages", ...["changes", "lint", "compare", "flow-map", "review", "digest"].map((n) => `${PAGES}latest/${n}/`)]) assert.ok(md.includes(s), s);
  assert.equal(fs.readFileSync(path.join(ROOT, "site/latest/agents.txt"), "utf8"), md);
});

test("apex-shot --candidate <id>: reads candidates/<id>/index.json; fresh for its own sha, stale for another", async () => {
  const { site } = fixtureSite();
  const { id, hashes } = addCandidate(site);
  const r0 = spawnSync("python3", [path.join(ROOT, "scripts/site/build-archive-index.py"), "--site", site], { encoding: "utf8", env: { ...process.env, PYTHONDONTWRITEBYTECODE: "1" } });
  assert.equal(r0.status, 0, r0.stderr);
  const { srv, base } = await serve(site, { liveSha: A });
  const out = fs.mkdtempSync(path.join(os.tmpdir(), "apexshot-cand-"));
  try {
    assert.equal(shot.manifestUrl({ base, candidate: id }), base + `candidates/${id}/index.json`);
    let r = await cli(["title", "--candidate", id, "--base", base, "--out", out]);
    assert.equal(r.code, 0, r.out + r.err);
    assert.equal(r.json.state, "fresh");
    assert.equal(r.json.snapshot, id);
    assert.equal(r.json.target_source, "candidate");
    assert.equal(r.json.manifest_url, base + `candidates/${id}/index.json`);
    assert.equal(r.json.candidate.ref, "#13801");
    assert.match(r.json.reason, /candidate .*#13801/);
    assert.equal(sha(fs.readFileSync(r.json.image.path)), hashes["title|bryce/landscape"]);
    assert.match(r.json.image.path, /--cand-/);
    // another sha than the candidate shows: stale (no live/compare lookups for candidates)
    r = await cli(["title", "desktop", "--candidate", id, "--sha", "d".repeat(40), "--base", base, "--no-download"]);
    assert.equal(r.code, 3, r.out);
    assert.equal(r.json.cell, "bryce/desktop");
    // a screen the candidate did not shoot
    r = await cli(["garage", "--candidate", id, "--base", base, "--no-download"]);
    assert.equal(r.code, 5);
    assert.match(r.json.reason, /drop --candidate/);
    // unknown candidate: error that points at candidates/index.json
    r = await cli(["title", "--candidate", "nope", "--base", base, "--no-download"]);
    assert.equal(r.code, 1);
    assert.match(r.json.reason, /candidates\/index\.json/);
    // bad id
    r = await cli(["title", "--candidate", "../x", "--base", base]);
    assert.equal(r.code, 1);
  } finally { srv.close(); }
});
