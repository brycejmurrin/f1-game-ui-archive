// node --test tests/*.test.mjs — #129 agent API: per-cell lint / change / links in screens/<id>.json (W9),
// f1-game commits and PRs in changes.json (W10), apex-shot --ref / short-sha expansion / candidates list and
// gate_url (W11), dom/selectors.json (W13). Spawns python3 (standard library only).
import test from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { sha, fixtureSite } from "./fixtures/agent-site.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SCRIPTS = path.join(ROOT, "scripts");
const PAGES = "https://brycejmurrin.github.io/f1-game-ui-archive/";
const HELPER = path.join(ROOT, "site/latest/apex-shot.mjs");
const PYENV = { ...process.env, PYTHONDONTWRITEBYTECODE: "1", GITHUB_TOKEN: "", GH_TOKEN: "" };
const SID = "2026-12-19-bbbbbbbbbb";
const readJSON = (p) => JSON.parse(fs.readFileSync(p, "utf8"));

process.env.APEX_SHOT_LIB = "1";
const shot = await import(HELPER);

function py(code) {
  const prelude = `
import importlib.util, json, sys
sys.path.insert(0, ${JSON.stringify(path.join(SCRIPTS, "site"))})
def load(name):
    spec = importlib.util.spec_from_file_location(name.replace("-", "_"), __import__("glob").glob(${JSON.stringify(SCRIPTS)} + "/*/" + name + ".py")[0])
    m = importlib.util.module_from_spec(spec); spec.loader.exec_module(m); return m
`;
  const r = spawnSync("python3", ["-c", prelude + code], { encoding: "utf8", env: PYENV });
  assert.equal(r.status, 0, r.stderr);
  return JSON.parse(r.stdout);
}

/** The agent fixture plus lint.json, changes.json and DOM outlines for the newer snapshot. */
function richSite({ dom = true, lint = true, changes = true } = {}) {
  const { site, hashes } = fixtureSite();
  const snap = path.join(site, "snapshots", SID);
  if (lint) {
    fs.mkdirSync(path.join(snap, "lint"));
    const thumb = "f".repeat(64) + ".webp";
    fs.writeFileSync(path.join(site, "assets", thumb), "x");
    fs.writeFileSync(path.join(snap, "lint", "lint.json"), JSON.stringify({ version: 3, rules: { tinyTap: { sev: "error", label: "Tap target under 24 px" }, contrast: { sev: "warn", label: "Low text contrast" } },
      cells: [{ screen: "title", profile: "bryce", form: "landscape", findings: [
        { rule: "contrast", sev: "warn", el: "#t-sub", text: "SUB", detail: "2.5:1", status: "still", box: [1, 2, 3, 4] },
        { rule: "tinyTap", sev: "error", el: "#t-go", text: "GO", detail: "20x20", status: "new", box: [5, 6, 7, 8], thumb },
        { rule: "contrast", sev: "warn", el: "#t-x", text: "X", detail: "2:1", status: "new", box: [0, 0, 1, 1] }] }] }));
    fs.writeFileSync(path.join(snap, "lint", "index.html"), "<html></html>");
  }
  if (changes) {
    fs.mkdirSync(path.join(snap, "changes"));
    const h = hashes[`${SID}|title|bryce/landscape`], b = hashes["2026-12-18-aaaaaaaaaa|title|bryce/landscape"];
    fs.writeFileSync(path.join(snap, "changes", "changes.json"), JSON.stringify({ schema: "apex-ui-diff/1", snapshot: SID, base: "2026-12-18-aaaaaaaaaa",
      counts: { changed: 1, unchanged: 1, added: 0, removed: 0, unstable: 0 }, screens_changed: 1,
      rows: [{ key: "title|landscape|bryce", id: "title", screen: "title", form: "landscape", profile: "bryce", status: "changed", pct: 3.25, raw_pct: 3.5,
        boxes: [[10, 20, 30, 40]], before: `../../../assets/${b}.webp`, after: `../../../assets/${h}.webp`, heat: `../../../assets/${"e".repeat(64)}.webp` },
      { key: "title|landscape|default", id: "title", screen: "title", form: "landscape", profile: "default", status: "unchanged", pct: 0, boxes: [] }] }));
    fs.writeFileSync(path.join(snap, "changes", "index.html"), "<html></html>");
  }
  if (dom) {
    const outline = (nodes) => { const doc = Buffer.from(JSON.stringify({ v: 1, nodes })); const h = sha(doc); fs.writeFileSync(path.join(site, "assets", h + ".json"), doc); return { sha256: h, path: `assets/${h}.json`, nodes: nodes.length }; };
    const go = { tag: "button", id: "t-go", role: "button", name: "GO", vis: [0, 0, 50, 20], focus: true, tab: 0 };
    fs.mkdirSync(path.join(snap, "dom"));
    fs.writeFileSync(path.join(snap, "dom", "index.json"), JSON.stringify({ version: "1", screens: {
      title: { cells: {
        "bryce/landscape": outline([go, { tag: "h1", id: "t-head", role: "heading", text: "TITLE", vis: [0, 0, 9, 9] }, { tag: "div", text: "x", vis: [0, 0, 1, 1] }]),
        "default/landscape": outline([{ ...go, hidden: true }]) } },
      garage: { cells: { "bryce/desktop": outline([{ ...go, name: "GO GARAGE" }, { tag: "select", id: "g-tyre", role: "combobox", vis: [0, 0, 0, 0] }]) } } } }));
  }
  const r = spawnSync("python3", [path.join(SCRIPTS, "site/build-archive-index.py"), "--site", site], { encoding: "utf8", env: PYENV });
  assert.equal(r.status, 0, r.stderr);
  return { site, hashes };
}

test("W9: screens/<id>.json cells carry lint (worst first), the change row and deep links; index.json does not", () => {
  const { site, hashes } = richSite();
  const one = readJSON(path.join(site, "latest/screens/title.json"));
  const c = one.screen.cells["bryce/landscape"];
  // the fields agents already read are unchanged
  assert.equal(c.sha256, hashes[`${SID}|title|bryce/landscape`]);
  assert.equal(c.changed_since_previous, true);
  assert.deepEqual(c.lint.counts, { error: 1, warn: 2, info: 0 });
  assert.deepEqual([c.lint.total, c.lint.new], [3, 2]);
  assert.deepEqual(c.lint.top.map((f) => f.selector), ["#t-go", "#t-x", "#t-sub"], "errors first, then new before still");
  assert.equal(c.lint.top[0].label, "Tap target under 24 px");
  assert.equal(c.lint.top[0].thumb_url, PAGES + "assets/" + "f".repeat(64) + ".webp");
  assert.equal(c.lint.top[1].thumb_url, null);
  assert.deepEqual(c.change, { status: "changed", changed: true, pct: 3.25, raw_pct: 3.5, boxes: [[10, 20, 30, 40]],
    before_url: PAGES + `assets/${hashes["2026-12-18-aaaaaaaaaa|title|bryce/landscape"]}.webp`,
    after_url: c.url, heat_url: PAGES + `assets/${"e".repeat(64)}.webp`, base: "2026-12-18-aaaaaaaaaa" });
  assert.deepEqual(c.links, {
    gallery: PAGES + "latest/gallery/#title/landscape/bryce",
    compare: PAGES + "latest/compare/#pair=title__landscape",
    lint: PAGES + "latest/lint/#title",
    changes: PAGES + "latest/changes/#c-title_landscape_bryce",
    review: PAGES + "latest/review/#screen=title&cell=bryce/landscape",
    dom: c.dom_url });
  // a clean, unchanged cell: zero counts, the unchanged row, no changes-card link
  const d = one.screen.cells["default/landscape"];
  assert.deepEqual([d.lint.counts, d.lint.top, d.change.status, d.change.changed, d.links.changes], [{ error: 0, warn: 0, info: 0 }, [], "unchanged", false, null]);
  // a cell changes.json has no row for; a screen with no lint findings has no lint-card link
  const g = readJSON(path.join(site, "latest/screens/garage.json")).screen.cells["bryce/desktop"];
  assert.deepEqual([g.change, g.links.lint, g.links.gallery], [null, null, PAGES + "latest/gallery/#garage/desktop/bryce"]);
  // index.json stays small: none of the per-cell detail
  const m = readJSON(path.join(site, "latest/index.json"));
  for (const s of [...m.screens, ...m.hud]) for (const cell of Object.values(s.cells)) for (const k of ["lint", "change", "links"]) assert.ok(!(k in cell), `${s.id} ${k}`);
  assert.ok(!("_detail" in m) && !("_selectors" in m));
});

test("W9: without lint.json lint is null; without changes.json change is null; links never 404 on missing pages", () => {
  const { site } = richSite({ lint: false, changes: false, dom: false });
  const c = readJSON(path.join(site, "latest/screens/title.json")).screen.cells["bryce/landscape"];
  assert.deepEqual([c.lint, c.change, c.links.lint, c.links.changes, c.links.dom], [null, null, null, null, null]);
  assert.equal(c.links.gallery, PAGES + "latest/gallery/#title/landscape/bryce");
});

test("W13: latest/dom/selectors.json maps each interactive #id to the screens and cells that show it", () => {
  const { site } = richSite();
  const m = readJSON(path.join(site, "latest/index.json"));
  assert.equal(m.selectors_url, PAGES + "latest/dom/selectors.json");
  const doc = readJSON(path.join(site, "latest/dom/selectors.json"));
  assert.equal(doc.schema, "apex-ui-selectors/1");
  assert.equal(doc.snapshot, SID);
  assert.deepEqual(Object.keys(doc.selectors), ["#g-tyre", "#t-go"], "headings and id-less nodes are not interactive");
  assert.deepEqual(doc.selectors["#t-go"], [
    { screen: "title", cells: ["bryce/landscape"], hidden_cells: ["default/landscape"], role: "button", name: "GO" },
    { screen: "garage", cells: ["bryce/desktop"], hidden_cells: [], role: "button", name: "GO GARAGE" }]);
  assert.deepEqual(doc.selectors["#g-tyre"], [{ screen: "garage", cells: [], hidden_cells: ["bryce/desktop"], role: "combobox", name: null }]);
  assert.equal(doc.count, 2);
  // no DOM outlines: no selectors file, null URL (and a stale one is removed)
  const bare = richSite({ dom: false });
  fs.mkdirSync(path.join(bare.site, "latest/dom"), { recursive: true });
  fs.writeFileSync(path.join(bare.site, "latest/dom/selectors.json"), "{}");
  spawnSync("python3", [path.join(SCRIPTS, "site/agent_manifest.py"), "--site", bare.site], { env: PYENV });
  assert.equal(readJSON(path.join(bare.site, "latest/index.json")).selectors_url, null);
  assert.ok(!fs.existsSync(path.join(bare.site, "latest/dom/selectors.json")));
});

test("W11: candidates/index.json is [] until a candidate exists; gate_url when the snapshot has gate.json", () => {
  const { site } = richSite({ dom: false });
  assert.deepEqual(readJSON(path.join(site, "candidates/index.json")), []);
  assert.equal(readJSON(path.join(site, "latest/index.json")).gate_url, null);
  fs.writeFileSync(path.join(site, "candidates/index.json"), JSON.stringify([{ id: "x" }]));
  fs.writeFileSync(path.join(site, "snapshots", SID, "gate.json"), JSON.stringify({ schema: "apex-ui-gate/1", ok: true }));
  spawnSync("python3", [path.join(SCRIPTS, "site/build-archive-index.py"), "--site", site], { env: PYENV });
  assert.deepEqual(readJSON(path.join(site, "candidates/index.json")), [{ id: "x" }], "an existing list is kept");
  assert.equal(readJSON(path.join(site, "latest/index.json")).gate_url, PAGES + `snapshots/${SID}/gate.json`);
});

test("W10: f1_commits reads PRs from merge and squash subjects, pages the compare API, retries a refused token anonymously", () => {
  const r = py(`
import io, urllib.error
fc = load("f1_commits")
def c(sha, msg, login="bryce"): return {"sha": sha, "html_url": "https://github.com/o/r/commit/" + sha,
    "author": {"login": login}, "commit": {"message": msg, "committer": {"date": "2026-12-19T00:00:00Z"}}}
page1 = [c("1" * 40, "Fix tyre"), c("2" * 40, "Menu polish (#12)")] + [c(f"{i:040x}", "x") for i in range(3, 101)]
page2 = [c("f" * 40, "Merge pull request #14 from brycejmurrin/train/x\\n\\nTrain: garage fixes")]
calls = []
class R(io.BytesIO):
    def __enter__(self): return self
    def __exit__(self, *a): pass
def opener(req, timeout=None):
    calls.append((req.full_url, req.get_header("Authorization")))
    if req.get_header("Authorization"):
        raise urllib.error.HTTPError(req.full_url, 403, "Forbidden", {}, None)
    page = 1 if req.full_url.endswith("&page=1") else 2
    return R(json.dumps({"status": "ahead", "total_commits": 101, "commits": page1 if page == 1 else page2}).encode())
res = fc.commit_range("o/r", "a" * 10, "b" * 40, token="tok", opener=opener, api="http://api")
err = fc.commit_range("o/r", "a" * 10, "b" * 40, token="", api="http://api",
    opener=lambda req, timeout=None: (_ for _ in ()).throw(urllib.error.URLError("no network")))
print(json.dumps({"prs": res["prs"], "first": res["commits"][0], "n": len(res["commits"]), "total": res["total"],
  "truncated": res["truncated"], "error": res["error"], "calls": calls, "err": err["error"], "errc": err["commits"],
  "same": fc.commit_range("o/r", "abc1234", "abc1234" + "0" * 33, opener=None)["total"],
  "sid": [fc.sha_from_snapshot_id("2026-12-19-96c29173d3"), fc.sha_from_snapshot_id("2026-12-19-96c29173d3-r2"), fc.sha_from_snapshot_id("x")],
  "pr_of": [fc.pr_of("Merge pull request #7 from a/b"), fc.pr_of("No PR here")]}))`);
  assert.deepEqual(r.prs, [
    { number: 14, title: "Train: garage fixes", url: "https://github.com/o/r/pull/14", sha: "f".repeat(40) },
    { number: 12, title: "Menu polish", url: "https://github.com/o/r/pull/12", sha: "2".repeat(40) }], "newest first");
  assert.deepEqual(r.first, { sha: "f".repeat(40), short: "ffffffffff", subject: "Merge pull request #14 from brycejmurrin/train/x",
    author: "bryce", date: "2026-12-19T00:00:00Z", url: "https://github.com/o/r/commit/" + "f".repeat(40), pr: 14 });
  assert.deepEqual([r.n, r.total, r.truncated, r.error], [101, 101, false, null]);
  assert.deepEqual(r.calls.map(([u, a]) => [u.replace(/.*\?/, ""), !!a]), [["per_page=100&page=1", true], ["per_page=100&page=1", false], ["per_page=100&page=2", false]]);
  assert.match(r.calls[0][0], /^http:\/\/api\/repos\/o\/r\/compare\/aaaaaaaaaa\.\.\.b{40}\?/);
  assert.match(r.err, /no network/);
  assert.deepEqual(r.errc, []);
  assert.equal(r.same, 0, "same commit: no API call, 0 commits");
  assert.deepEqual(r.sid, ["96c29173d3", "96c29173d3", null]);
  assert.deepEqual(r.pr_of, [[7, "a/b"], [null, null]]);
});

test("W10: build-snapshot-diff add_commits fills changes.json once per range; the changes page lists the PRs", () => {
  const r = py(`
sd = load("build-snapshot-diff")
calls = []
def fetch(repo, base, head):
    calls.append([repo, base, head])
    return {"base_sha": base, "head_sha": head, "compare_url": "https://github.com/o/r/compare/x", "source": "github-api", "total": 2,
            "truncated": False, "error": None, "commits": [{"sha": "c" * 40, "short": "cccccccccc", "subject": "Merge pull request #9 from a/<b>", "url": "https://github.com/o/r/commit/c", "pr": 9},
                                                           {"sha": "d" * 40, "short": "dddddddddd", "subject": "Tweak", "url": "https://github.com/o/r/commit/d", "pr": None}],
            "prs": [{"number": 9, "title": "Garage <fix>", "url": "https://github.com/o/r/pull/9", "sha": "c" * 40}]}
res = {"snapshot": "2026-12-19-bbbbbbbbbb", "base": "2026-12-18-aaaaaaaaaa", "rows": [], "counts": {}}
meta = {"sha": "b" * 40, "source_repo": "o/r"}
first = sd.add_commits(res, meta, {"sha": "a" * 40}, fetch)
again = sd.add_commits(res, meta, {}, fetch)              # base pruned: base_sha kept from commit_range
pruned = {"snapshot": "s", "base": "2026-12-18-1234567890", "rows": []}
sd.add_commits(pruned, meta, {}, fetch)                   # never fetched, base gone: sha from the snapshot id
err = dict(res); err["commit_range"] = dict(res["commit_range"], error="HTTPError: 403")
retried = sd.add_commits(err, meta, {}, fetch)
page = sd.commits_html(res)
none = sd.commits_html({"rows": []})
print(json.dumps({"first": first, "again": again, "retried": retried, "calls": calls, "keys": sorted(res), "prs": res["prs"], "page": page, "none": none}))`);
  assert.deepEqual([r.first, r.again, r.retried], [true, false, true]);
  assert.deepEqual(r.calls, [["o/r", "a".repeat(40), "b".repeat(40)], ["o/r", "1234567890", "b".repeat(40)], ["o/r", "a".repeat(40), "b".repeat(40)]]);
  assert.ok(["commit_range", "commits", "prs", "rows", "base"].every((k) => r.keys.includes(k)));
  assert.match(r.page, /f1-game since the previous snapshot: 1 PR, 2 commits/);
  assert.match(r.page, /<a href="https:\/\/github.com\/o\/r\/pull\/9">#9<\/a> Garage &lt;fix&gt;/);
  assert.match(r.page, /from a\/&lt;b&gt;/);
  assert.equal(r.none, "");
});

test("W10: review-digest copies commit_range / commits / prs from changes.json into digest.json", () => {
  const src = fs.readFileSync(path.join(SCRIPTS, "site/review-digest.py"), "utf8");
  assert.match(src, /for k in \("commit_range", "commits", "prs"\) if k in changes/);
  const pub = fs.readFileSync(path.join(SCRIPTS, "publish/publish.py"), "utf8");
  assert.match(pub, /"--commits"\] if want_commits/);
});

/** Fixture site + a stub GitHub API (/gh/) that knows commits by short sha and by branch. */
async function serve(site, commits) {
  const srv = http.createServer((q, r) => {
    const u = new URL(q.url, "http://x");
    const cm = u.pathname.match(/^\/gh\/repos\/brycejmurrin\/f1-game\/commits\/(.+)$/);
    if (cm) { const s = commits[decodeURIComponent(cm[1])]; r.statusCode = s ? 200 : 404; r.end(JSON.stringify(s ? { sha: s } : { message: "No commit found" })); return; }
    if (u.pathname.startsWith("/gh/")) { r.statusCode = 404; r.end("{}"); return; }
    if (u.pathname === "/live/") { r.end(`<meta name="apex-sha" content="${"b".repeat(40)}">`); return; }
    const f = path.join(site, decodeURIComponent(u.pathname));
    if (!f.startsWith(site) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) { r.statusCode = 404; r.end(); return; }
    r.end(fs.readFileSync(f));
  });
  await new Promise((ok) => srv.listen(0, "127.0.0.1", ok));
  const base = `http://127.0.0.1:${srv.address().port}/`;
  for (const p of [path.join(site, "latest/index.json"), ...fs.readdirSync(path.join(site, "latest/screens")).map((n) => path.join(site, "latest/screens", n))]) {
    fs.writeFileSync(p, fs.readFileSync(p, "utf8").replaceAll(PAGES, base).replaceAll("https://brycejmurrin.github.io/f1-game/", base + "live/"));
  }
  return { srv, base };
}

function cli(args, env = {}) {
  return new Promise((ok) => {
    const p = spawn(process.execPath, [HELPER, ...args], { env: { ...process.env, APEX_SHOT_LIB: "", GITHUB_TOKEN: "", GH_TOKEN: "", ...env } });
    let out = "";
    p.stdout.on("data", (d) => (out += d));
    p.on("close", (code) => { let json = null; try { json = JSON.parse(out); } catch {} ok({ code, json, out }); });
  });
}

test("W11 apex-shot: --ref resolves a branch, a short --sha is expanded before the capture hint, an empty candidate list", async () => {
  const { site } = richSite({ dom: false });
  const B = "b".repeat(40), N = "1234567".padEnd(40, "9");
  const { srv, base } = await serve(site, { "feat/x": B, "1234567": N });
  const env = { APEX_GH_API: base + "gh" };
  try {
    let r = await cli(["title", "--ref", "feat/x", "--base", base, "--no-download"], env);
    assert.equal(r.code, 0, r.out);
    assert.deepEqual([r.json.state, r.json.target_ref, r.json.target_sha, r.json.target_source], ["fresh", "feat/x", B, "--ref feat/x"]);
    // a missing cell's hint names the expanded sha (capture-request rejects short ones)
    r = await cli(["garage", "portrait", "--sha", "1234567", "--base", base, "--no-download"], env);
    assert.equal(r.json.state, "missing");
    assert.match(r.json.request_capture.gh, new RegExp(`body='ref: ${N}'`));
    // a short sha the API cannot expand: no short sha in the body, and a note
    r = await cli(["garage", "portrait", "--sha", "abcdef0", "--base", base, "--no-download"], env);
    assert.match(r.json.request_capture.gh, /body='ref: <full 40-hex sha of abcdef0>'/);
    assert.match(r.json.request_capture.note, /short sha/);
    assert.match(r.json.resolve_error, /abcdef0/);
    // an unknown branch: stale (cannot tell), and the hint asks for that branch
    r = await cli(["title", "--ref", "nope", "--base", base, "--no-download"], env);
    assert.equal(r.code, 3, r.out);
    assert.match(r.json.reason, /could not resolve --ref nope/);
    assert.match(r.json.request_capture.gh, /body='ref: nope'/);
    // the empty candidate list (written by build-archive-index), and a 404 one, both read as "none"
    r = await cli(["title", "--candidate", "nope", "--base", base, "--no-download"], env);
    assert.equal(r.code, 1);
    assert.match(r.json.reason, /there are no candidate captures/);
    fs.rmSync(path.join(site, "candidates/index.json"));
    r = await cli(["title", "--candidate", "nope", "--base", base, "--no-download"], env);
    assert.match(r.json.reason, /there are no candidate captures/);
    // usage
    r = await cli(["title", "--ref", "x", "--sha", B, "--base", base]);
    assert.equal(r.code, 1);
  } finally { srv.close(); }
});

test("W11 apex-shot: requestHint takes a full sha or a branch, never a bare short sha", () => {
  assert.match(shot.requestHint("a".repeat(40)).gh, new RegExp(`body='ref: ${"a".repeat(40)}'`));
  assert.match(shot.requestHint("train/x").gh, /title='Capture train\/x' -f body='ref: train\/x'/);
  const h = shot.requestHint("abc1234");
  assert.match(h.gh, /<full 40-hex sha of abc1234>/);
  assert.ok(h.note);
  assert.equal(shot.parseArgs(["title", "--ref", "train/x"]).ref, "train/x");
});

test("AGENTS.md documents the #129 agent fields (W9-W13); agents.txt mirrors it", () => {
  const md = fs.readFileSync(path.join(ROOT, "site/latest/AGENTS.md"), "utf8");
  for (const s of ["selectors.json", "selectors_url", "gate_url", "--ref", "commit_range", "prs[]", ".lint.top", ".links.compare", ".change.pct"]) assert.ok(md.includes(s), s);
  assert.equal(fs.readFileSync(path.join(ROOT, "site/latest/agents.txt"), "utf8"), md);
});
