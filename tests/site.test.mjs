// node --test tests/  — behaviour tests for the Python site scripts (index, pack ordering, publish).
// Spawns python3 (standard library; the publish test also needs Pillow + numpy, as the capture job does).
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SCRIPTS = path.join(ROOT, "scripts");
const PYENV = { ...process.env, PYTHONDONTWRITEBYTECODE: "1" };
const tmp = (p) => fs.mkdtempSync(path.join(os.tmpdir(), p));

/** Run a Python snippet with `load(name)` importing scripts/<name>.py by path; returns parsed JSON stdout. */
function py(code, args = []) {
  const prelude = `
import importlib.util, json, sys
from pathlib import Path
sys.path.insert(0, ${JSON.stringify(path.join(SCRIPTS, "site"))})
def load(name):
    spec = importlib.util.spec_from_file_location(name.replace("-", "_"), __import__("glob").glob(${JSON.stringify(SCRIPTS)} + "/*/" + name + ".py")[0])
    m = importlib.util.module_from_spec(spec); spec.loader.exec_module(m); return m
`;
  const r = spawnSync("python3", ["-c", prelude + code, ...args], { encoding: "utf8", env: PYENV });
  assert.equal(r.status, 0, r.stderr);
  return JSON.parse(r.stdout);
}

function writeMeta(site, sid, meta) {
  const d = path.join(site, "snapshots", sid);
  fs.mkdirSync(d, { recursive: true });
  fs.writeFileSync(path.join(d, "meta.json"), JSON.stringify({ snapshot_id: sid, ...meta }));
}

test("index 'latest' and the pack step's kept snapshots use one ordering (same-day snapshots)", () => {
  const site = tmp("site-order-");
  // Same PT capture day; the hex-later dir holds the OLDER commit.
  writeMeta(site, "2026-12-18-ffffffffff", { commit_date_utc: "2026-12-18T01:00:00Z", captured_at_pt: "Fri Dec 18, 2026, 9:00 AM PT" });
  writeMeta(site, "2026-12-18-0000000000", { commit_date_utc: "2026-12-18T20:00:00Z", captured_at_pt: "Fri Dec 18, 2026, 1:00 PM PT" });
  writeMeta(site, "2026-12-17-aaaaaaaaaa", { commit_date_utc: "2026-12-17T23:00:00Z" });
  const r = py(`
idx = load("build-archive-index"); idx.SNAP = Path(sys.argv[1]) / "snapshots"
pack = load("build-compare-site")
print(json.dumps({"index": [m["_dir"] for m in idx.load_snapshots()], "pack": pack.snapshots_newest_first(sys.argv[1] + "/snapshots")}))
`, [site]);
  assert.deepEqual(r.index, r.pack, "landing page and pack step disagree on newest-first order");
  assert.equal(r.index[0], "2026-12-18-0000000000", "latest is the newest commit of the day");
  assert.equal(r.index[2], "2026-12-17-aaaaaaaaaa");
});

test("landing page shows no flow-map buttons for a snapshot without a rendered flow map", () => {
  const r = py(`
idx = load("build-archive-index")
m = {"_dir": "2026-12-19-abcdefabcd", "sha": "ab" * 20, "stats": {"pairs": 1},
     "flow_map": {"path": "flow-map/", "json": "flow-map/ui-flow-map.json"}}
seed = dict(m, flow_map={"html": "flow-map/ui-flow-map.html", "png": "flow-map/ui-flow-map.png"})
print(json.dumps({"hero": idx.hero(m), "item": idx.history_item(m), "seed": idx.hero(seed) + idx.history_item(seed)}))
`);
  assert.doesNotMatch(r.hero, /Flow Map/, "no 'Open Interactive UI Flow Map' / 'View Flow Map PNG' button without a map");
  assert.doesNotMatch(r.item, /Flow (map|PNG)</);
  assert.doesNotMatch(r.hero + r.item, /ui-flow-map\.(html|png)/, "no link to a file the snapshot does not have");
  assert.match(r.seed, /ui-flow-map\.html/, "snapshots that have a rendered map keep their buttons");
  assert.match(r.seed, /ui-flow-map\.png/);
});

/** A solid-colour RGB PNG (no image library needed to write one). */
function png(w, h, [r, g, b]) {
  const chunk = (type, data) => {
    const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
    const td = Buffer.concat([Buffer.from(type), data]);
    const crc = Buffer.alloc(4); crc.writeUInt32BE(zlib.crc32(td));
    return Buffer.concat([len, td, crc]);
  };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 2;
  const row = Buffer.concat([Buffer.from([0]), Buffer.from(Array.from({ length: w }, () => [r, g, b]).flat())]);
  return Buffer.concat([Buffer.from("89504e470d0a1a0a", "hex"), chunk("IHDR", ihdr),
    chunk("IDAT", zlib.deflateSync(Buffer.concat(Array(h).fill(row)))), chunk("IEND", Buffer.alloc(0))]);
}

// build-compare-site.py's screenshot build needs Pillow + numpy (the capture job pip-installs them).
const HAS_PIL = spawnSync("python3", ["-c", "import PIL, numpy"], { env: PYENV }).status === 0;

// A capture.mjs output dir + an f1-game git checkout, enough for publish.py.
function fakeCapture({ exit = 0, skipped = [] } = {}) {
  const dir = tmp("publish-");
  const f1 = path.join(dir, "f1-game");
  fs.mkdirSync(f1);
  const git = (...a) => spawnSync("git", ["-C", f1, ...a], { encoding: "utf8",
    env: { ...process.env, GIT_AUTHOR_DATE: "2026-12-18T12:00:00Z", GIT_COMMITTER_DATE: "2026-12-18T12:00:00Z" } });
  git("init", "-q"); git("-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "--allow-empty", "-m", "subject");
  const sha = git("rev-parse", "HEAD").stdout.trim();
  const cap = path.join(dir, "capture");
  for (const [prof, rgb] of [["default", [10, 10, 10]], ["bryce", [200, 10, 10]]]) {
    const d = path.join(cap, "images", prof, "landscape");
    fs.mkdirSync(d, { recursive: true });
    fs.writeFileSync(path.join(d, "title.png"), png(64, 32, rgb));
  }
  fs.writeFileSync(path.join(cap, "ui-flow-map.json"), JSON.stringify({ nodes: [{ id: "title", label: "Title", category: "Main Menus" }], edges: [] }));
  fs.writeFileSync(path.join(cap, "capture.json"), JSON.stringify({ sha, shots: 2, screens: ["title"], cells: [], skipped,
    layout_audit_exit: exit, seconds: 1, determinism: null }));
  const site = path.join(dir, "site");
  fs.mkdirSync(path.join(site, "snapshots"), { recursive: true });
  const state = path.join(dir, "last-capture.json");
  fs.writeFileSync(state, '{"last_captured_sha": "old"}\n');
  return { dir, f1, cap, site, state };
}

function publish(c, extra = []) {
  return spawnSync("python3", [path.join(SCRIPTS, "publish/publish.py"), c.cap, "--f1-game", c.f1, "--site", c.site, "--state", c.state, ...extra],
    { encoding: "utf8", env: PYENV });
}

test("publish tolerates an unreadable 'recorded only' plan and ships the full flow-map set",
  { skip: !HAS_PIL && "needs python3 Pillow + numpy (pip install pillow numpy)" }, () => {
  const c = fakeCapture();
  const plan = path.join(c.dir, "plan.json");
  fs.writeFileSync(plan, '{"mode": "so'); // what `plan.mjs ... | tee plan.json` leaves when plan.mjs crashes
  const r = publish(c, ["--plan", plan]);
  assert.equal(r.status, 0, `a bad plan.json must not block publishing:\n${r.stderr}`);
  const sid = r.stdout.trim();
  const meta = JSON.parse(fs.readFileSync(path.join(c.site, "snapshots", sid, "meta.json"), "utf8"));
  assert.equal(meta.capture.plan, null);
  for (const ext of ["html", "png", "webp", "svg", "json", "mmd"]) {
    assert.equal(meta.flow_map[ext], `flow-map/ui-flow-map.${ext}`, `meta.flow_map.${ext}`);
    assert.ok(fs.statSync(path.join(c.site, "snapshots", sid, meta.flow_map[ext])).size > 0, `ui-flow-map.${ext} written`);
  }
  assert.equal(meta.stats.flow_nodes, 1);
  const flow = JSON.parse(fs.readFileSync(path.join(c.site, "snapshots", sid, "flow-map/ui-flow-map.json"), "utf8"));
  assert.deepEqual(flow.nodes[0].verifiedLive, ["landscape 852x393"], "verifiedLive from the capture's images");
  assert.equal(JSON.parse(fs.readFileSync(c.state, "utf8")).last_captured_sha, meta.sha);
  const index = fs.readFileSync(path.join(c.site, "index.html"), "utf8");
  assert.match(index, new RegExp(sid), "publish rebuilds the index of the --site it wrote to");
  assert.match(index, new RegExp(`snapshots/${sid}/flow-map/ui-flow-map\\.html`), "Flow Map button");
  assert.match(index, new RegExp(`snapshots/${sid}/flow-map/ui-flow-map\\.webp`), "Flow Map image button links the lossless WebP (#90 F)");
  assert.doesNotMatch(index, /ui-flow-map\.png/, "the page links the WebP, not the PNG");
});

test("publish refuses a partial capture: no snapshot, state not advanced", () => {
  const c = fakeCapture({ exit: 1, skipped: [{ screen: "garage", profile: "bryce", form: "desktop", reason: "Timeout" }] });
  const r = publish(c);
  assert.notEqual(r.status, 0, "a partial capture must not be published as complete");
  assert.match(r.stderr, /partial capture/);
  assert.deepEqual(fs.readdirSync(path.join(c.site, "snapshots")), []);
  assert.equal(JSON.parse(fs.readFileSync(c.state, "utf8")).last_captured_sha, "old");
});

test("landing page shows flow-map buttons exactly when the rendered files exist on disk", () => {
  const site = tmp("site-flow-");
  // json-only meta, but the html + png were backfilled next to it
  writeMeta(site, "2026-12-19-aaaaaaaaaa", { sha: "aa".repeat(20), commit_date_utc: "2026-12-19T02:00:00Z",
    flow_map: { path: "flow-map/", json: "flow-map/ui-flow-map.json" } });
  const fmDir = path.join(site, "snapshots/2026-12-19-aaaaaaaaaa/flow-map");
  fs.mkdirSync(fmDir);
  for (const f of ["ui-flow-map.json", "ui-flow-map.html", "ui-flow-map.png"]) fs.writeFileSync(path.join(fmDir, f), "x");
  // meta names an html/png that is not there: no dead buttons
  writeMeta(site, "2026-12-18-bbbbbbbbbb", { sha: "bb".repeat(20), commit_date_utc: "2026-12-18T02:00:00Z",
    flow_map: { html: "flow-map/ui-flow-map.html", png: "flow-map/ui-flow-map.png" } });
  const r = spawnSync("python3", [path.join(SCRIPTS, "site/build-archive-index.py"), "--site", site], { encoding: "utf8", env: PYENV });
  assert.equal(r.status, 0, r.stderr);
  const index = fs.readFileSync(path.join(site, "index.html"), "utf8");
  assert.match(index, /snapshots\/2026-12-19-aaaaaaaaaa\/flow-map\/ui-flow-map\.html/);
  assert.match(index, /snapshots\/2026-12-19-aaaaaaaaaa\/flow-map\/ui-flow-map\.png/);
  assert.doesNotMatch(index, /2026-12-18-bbbbbbbbbb\/flow-map/);
  const hist = JSON.parse(fs.readFileSync(path.join(site, "history.json"), "utf8"));
  const byId = Object.fromEntries(hist.snapshots.map((s) => [s.snapshot_id, s]));
  assert.equal(byId["2026-12-19-aaaaaaaaaa"].paths.flow_map_html, "snapshots/2026-12-19-aaaaaaaaaa/flow-map/ui-flow-map.html");
  assert.equal(byId["2026-12-18-bbbbbbbbbb"].paths.flow_map_png, null);
  assert.equal(byId["2026-12-19-aaaaaaaaaa"]._path, undefined, "no internal keys in history.json");
});

test("build-flow-map renders a capture.mjs flow map: every category gets a column, forms from images", () => {
  const dir = tmp("flow-");
  const cap = path.join(dir, "capture");
  for (const [prof, form] of [["default", "landscape"], ["bryce", "desktop"]]) {
    fs.mkdirSync(path.join(cap, "images", prof, form), { recursive: true });
    fs.writeFileSync(path.join(cap, "images", prof, form, "title.png"), "x");
  }
  fs.writeFileSync(path.join(cap, "capture.json"), JSON.stringify({ sha: "c".repeat(40) }));
  // the shape capture.mjs writes: no stats, no edges, no verifiedLive; one category the renderer has no colour for
  fs.writeFileSync(path.join(cap, "ui-flow-map.json"), JSON.stringify({ build: null, backend: "three WebGL2",
    nodes: [{ id: "title", label: "Title <b>", category: "Main Menus", bryceShaped: false },
            { id: "odd", label: "Odd", category: "Brand New Area", bryceShaped: false }], edges: [] }));
  const out = path.join(dir, "out");
  const r = spawnSync("python3", [path.join(SCRIPTS, "site/build-flow-map.py"), "--base", path.join(cap, "ui-flow-map.json"),
    "--gallery", cap, "--out", out, "--png"], { encoding: "utf8", env: PYENV });
  assert.equal(r.status, 0, r.stderr);
  const data = JSON.parse(fs.readFileSync(path.join(out, "ui-flow-map.json"), "utf8"));
  assert.equal(data.build, "cccccccccc", "build falls back to the capture SHA");
  assert.deepEqual(data.nodes.find((n) => n.id === "title").verifiedLive, ["landscape 852x393", "desktop 1280x800"]);
  assert.deepEqual(data.nodes.find((n) => n.id === "odd").verifiedLive, []);
  assert.equal(data.stats.nodes, 2);
  const svg = fs.readFileSync(path.join(out, "ui-flow-map.svg"), "utf8");
  assert.match(svg, /Brand New Area \(1\)/, "a category outside the known list still gets a column");
  assert.equal((svg.match(/<rect [^>]*rx="7"/g) || []).length, 2, "both nodes drawn");
  assert.match(svg, /Captured in Landscape &amp; Desktop/);
  const html = fs.readFileSync(path.join(out, "ui-flow-map.html"), "utf8");
  assert.match(svg, /Title &lt;b&gt;/, "labels escaped in the SVG");
  assert.doesNotMatch(html, /<\/b>|<b>[^"]*<\/text>/, "no raw label markup in the page");
  const js = html.slice(html.lastIndexOf("<script>") + 8, html.lastIndexOf("</script>"));
  assert.doesNotThrow(() => new Function(js), "the page script parses (a Python-eaten \\\" once broke every card)");
  assert.match(js, /"<div class=\\"card"/);
  assert.match(html, /@media \(max-height:500px\)/, "phone-landscape layout (852x393) un-sticks the header");
  assert.match(fs.readFileSync(path.join(out, "ui-flow-map.mmd"), "utf8"), /^flowchart LR\n {2}title\["Title <b>"\]/);
  if (HAS_PIL) {
    assert.equal(fs.readFileSync(path.join(out, "ui-flow-map.png")).subarray(1, 4).toString(), "PNG");
    const webp = fs.readFileSync(path.join(out, "ui-flow-map.webp"));
    assert.equal(webp.subarray(8, 16).toString(), "WEBPVP8L", "lossless WebP beside the PNG (#90 F)");
    assert.match(r.stdout, /\(json,mmd,svg,html,reach\.md,png,webp\)/);
    const px = py(`
from PIL import Image, ImageChops
a = Image.open(${JSON.stringify(path.join(out, "ui-flow-map.png"))}).convert("RGB")
b = Image.open(${JSON.stringify(path.join(out, "ui-flow-map.webp"))}).convert("RGB")
print(json.dumps([a.size == b.size, ImageChops.difference(a, b).getbbox() is None]))`);
    assert.deepEqual(px, [true, true], "the WebP has the PNG's exact pixels");
  }
});

test("landing page links the flow-map WebP when a snapshot has one, else the PNG (#90 F)", () => {
  const site = tmp("site-webp-");
  for (const [sid, sha, d, files] of [["2026-12-19-cccccccccc", "cc", "2026-12-19T02:00:00Z", ["png", "webp"]],
                                      ["2026-12-18-dddddddddd", "dd", "2026-12-18T02:00:00Z", ["png"]]]) {
    writeMeta(site, sid, { sha: sha.repeat(20), commit_date_utc: d, flow_map: { path: "flow-map/" } });
    const fmDir = path.join(site, "snapshots", sid, "flow-map");
    fs.mkdirSync(fmDir);
    for (const ext of files) fs.writeFileSync(path.join(fmDir, "ui-flow-map." + ext), "x");
  }
  const r = spawnSync("python3", [path.join(SCRIPTS, "site/build-archive-index.py"), "--site", site], { encoding: "utf8", env: PYENV });
  assert.equal(r.status, 0, r.stderr);
  const index = fs.readFileSync(path.join(site, "index.html"), "utf8");
  assert.match(index, /2026-12-19-cccccccccc\/flow-map\/ui-flow-map\.webp">Flow map image/);
  assert.doesNotMatch(index, /2026-12-19-cccccccccc\/flow-map\/ui-flow-map\.png/);
  // #77: the landing page has no history list (one snapshot is kept); history.json still has the older one.
  assert.doesNotMatch(index, /2026-12-18-dddddddddd/);
  const hist = JSON.parse(fs.readFileSync(path.join(site, "history.json"), "utf8"));
  const byId = Object.fromEntries(hist.snapshots.map((s) => [s.snapshot_id, s]));
  assert.equal(byId["2026-12-19-cccccccccc"].paths.flow_map_webp, "snapshots/2026-12-19-cccccccccc/flow-map/ui-flow-map.webp");
  assert.equal(byId["2026-12-19-cccccccccc"].paths.flow_map_png, "snapshots/2026-12-19-cccccccccc/flow-map/ui-flow-map.png");
  assert.equal(byId["2026-12-18-dddddddddd"].paths.flow_map_webp, null);
  assert.equal(byId["2026-12-18-dddddddddd"].paths.flow_map_png, "snapshots/2026-12-18-dddddddddd/flow-map/ui-flow-map.png", "older snapshot without a WebP keeps its PNG");
});

test("compare header shows real Pacific time with the DST-correct zone abbreviation", () => {
  const r = py(`
import datetime
m = load("build-compare-site")
u = datetime.timezone.utc
print(json.dumps([m.format_pacific(datetime.datetime(2026,12,18,11,28,tzinfo=u)),
                  m.format_pacific(datetime.datetime(2026,7,4,19,5,tzinfo=u))]))`);
  assert.equal(r[0], "Fri Dec 18 2026, 3:28 AM PST");
  assert.equal(r[1], "Sat Jul 04 2026, 12:05 PM PDT");
});

test("compare site lists portrait with landscape/desktop; landing page shows per-viewport pair counts", () => {
  const r = py(`
m = load("build-compare-site")
i = load("build-archive-index")
print(json.dumps({"vps": m.VPS, "desc": list(m.VP_DESC),
  "chips": i.stat_chips({"pairs": 9, "portrait_pairs": 3, "landscape_pairs": 3, "desktop_pairs": 3}),
  "none": i.stat_chips({"pairs": 9})}))`);
  assert.deepEqual(r.vps, ["portrait", "landscape", "desktop", "ipadportrait", "ipadlandscape"]);
  assert.deepEqual(r.desc, r.vps);
  assert.match(r.chips, /3 portrait \/ 3 landscape \/ 3 desktop<\/b> by viewport/, "a snapshot from before the iPad forms");
  assert.doesNotMatch(r.none, /by viewport/);
  const ipad = py(`
i = load("build-archive-index")
m = load("build-compare-site")
print(json.dumps({"chips": i.stat_chips({"pairs": 15, "portrait_pairs": 3, "landscape_pairs": 3, "desktop_pairs": 3, "ipadportrait_pairs": 3, "ipadlandscape_pairs": 3}),
  "desc": m.VP_DESC}))`);
  assert.match(ipad.chips, /3 portrait \/ 3 landscape \/ 3 desktop \/ 3 iPad portrait \/ 3 iPad landscape<\/b> by viewport/);
  assert.equal(ipad.desc.ipadportrait, "iPad portrait 834x1194 @1x");
  assert.equal(ipad.desc.portrait, "Portrait 393x852 @3x", "the phone descriptions are unchanged");
});

// #33: a re-run, a retried dispatch or a queued duplicate of one SHA must never mint a
// second snapshot, nor fail red after a full capture.
test("publish is idempotent per SHA: state already names it -> prints that id, writes nothing, exit 0", () => {
  const c = fakeCapture();
  const sha = JSON.parse(fs.readFileSync(path.join(c.cap, "capture.json"), "utf8")).sha;
  const state = `{"last_captured_sha": "${sha}", "snapshot_id": "2026-12-17-${sha.slice(0, 10)}"}\n`;
  fs.writeFileSync(c.state, state);
  const r = publish(c);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout.trim(), `2026-12-17-${sha.slice(0, 10)}`);
  assert.match(r.stderr, /already published/);
  assert.deepEqual(fs.readdirSync(path.join(c.site, "snapshots")), [], "no new snapshot dir");
  assert.equal(fs.readFileSync(c.state, "utf8"), state, "state untouched");
});

test("publish is idempotent per SHA: a snapshot dir for the SHA exists (state moved on) -> that id, exit 0", () => {
  const c = fakeCapture();
  const sha = JSON.parse(fs.readFileSync(path.join(c.cap, "capture.json"), "utf8")).sha;
  fs.mkdirSync(path.join(c.site, "snapshots", `2026-12-16-${sha.slice(0, 10)}`));
  const r = publish(c);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout.trim(), `2026-12-16-${sha.slice(0, 10)}`);
  assert.deepEqual(fs.readdirSync(path.join(c.site, "snapshots")), [`2026-12-16-${sha.slice(0, 10)}`]);
});

test("a rolled-back state is repointed at the SHA's existing snapshot, so the schedule stops re-capturing it (#57)", () => {
  const c = fakeCapture();
  const sha = JSON.parse(fs.readFileSync(path.join(c.cap, "capture.json"), "utf8")).sha;
  const sid = `2026-12-16-${sha.slice(0, 10)}`;
  fs.mkdirSync(path.join(c.site, "snapshots", sid));
  fs.writeFileSync(path.join(c.site, "snapshots", sid, "meta.json"), JSON.stringify({ stats: { pairs: 7 } }));
  fs.writeFileSync(c.state, JSON.stringify({ last_captured_sha: "f".repeat(40), snapshot_id: "2026-12-15-ffffffffff", last_full_pt_day: "2026-12-15" }));
  const r = publish(c);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout.trim(), sid);
  const st = JSON.parse(fs.readFileSync(c.state, "utf8"));
  assert.equal(st.last_captured_sha, sha);
  assert.equal(st.snapshot_id, sid);
  assert.deepEqual(st.stats, { pairs: 7 });
  assert.equal(st.last_full_pt_day, "2026-12-15", "other state fields kept");
  assert.deepEqual(fs.readdirSync(path.join(c.site, "snapshots")), [sid], "no new snapshot");
});

test("publish twice on one capture dir: one snapshot, same id, exit 0 both times",
  { skip: !HAS_PIL && "needs python3 Pillow + numpy (pip install pillow numpy)" }, () => {
  const c = fakeCapture();
  const a = publish(c), b = publish(c);
  assert.equal(a.status, 0, a.stderr);
  assert.equal(b.status, 0, b.stderr);
  assert.equal(b.stdout.trim(), a.stdout.trim());
  assert.equal(fs.readdirSync(path.join(c.site, "snapshots")).length, 1);
});

test("--recapture (force_capture) of an archived SHA publishes as -r2 instead of being dropped (#49)",
  { skip: !HAS_PIL && "needs python3 Pillow + numpy (pip install pillow numpy)" }, () => {
  const c = fakeCapture();
  const first = publish(c);
  assert.equal(first.status, 0, first.stderr);
  const sid = first.stdout.trim();
  const again = publish(c, ["--recapture"]);
  assert.equal(again.status, 0, `second publish of the same SHA must not fail:\n${again.stderr}`);
  assert.equal(again.stdout.trim(), `${sid}-r2`);
  assert.equal(JSON.parse(fs.readFileSync(c.state, "utf8")).snapshot_id, `${sid}-r2`);
  assert.ok(fs.existsSync(path.join(c.site, "snapshots", sid, "meta.json")), "the first snapshot is kept");
});

test("no script imports from a machine-local path (#49: dead capture-live-ui.mjs imported /home/box)", () => {
  const files = [];
  const walk = (d) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); if (e.isDirectory()) walk(p); else if (/\.(mjs|js|py)$/.test(e.name)) files.push(p); } };
  walk(SCRIPTS);
  const bad = files.filter((f) => /(\bfrom\s+|\bimport\s*\(\s*|\brequire\s*\(\s*|pathToFileURL\(\s*)["'`]\/(home|workspace|Users)\//.test(fs.readFileSync(f, "utf8")));
  assert.deepEqual(bad, []);
});

// ---- selective re-capture (#5 §5): publish fills unchanged screens from the previous snapshot ----
/** A capture dir for f1-game commit `msg` shooting `shoot` (landscape), with capture.mjs's selection. */
function selCapture(c, msg, shoot, selection) {
  // Each deploy commit one minute after the last, as real deploys are. With wall-clock dates,
  // two commits in the same second tie on commit_date_utc, snapshot_order.py falls back to the
  // (random) SHA, and a snapshot can sort before the one it reuses: its diff then runs against
  // the wrong base and stores heatmaps the test does not expect (the "17 !== 14" flake).
  c.commits = (c.commits || 0) + 1;
  const when = new Date(Date.UTC(2026, 11, 18, 12, c.commits)).toISOString();
  const git = (...a) => spawnSync("git", ["-C", c.f1, ...a], { encoding: "utf8",
    env: { ...process.env, GIT_AUTHOR_DATE: when, GIT_COMMITTER_DATE: when } });
  git("-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "--allow-empty", "-m", msg);
  const sha = git("rev-parse", "HEAD").stdout.trim();
  fs.rmSync(c.cap, { recursive: true, force: true });
  fs.mkdirSync(c.cap);
  shoot.forEach((s, i) => {
    for (const [prof, rgb] of [["default", [10 + i * 40, 10, 10]], ["bryce", [200, 10 + i * 40, msg.length]]]) {
      const d = path.join(c.cap, "images", prof, "landscape");
      fs.mkdirSync(d, { recursive: true });
      fs.writeFileSync(path.join(d, `${s}.png`), png(64, 32, rgb));
    }
  });
  const label = { title: "Title", garage: "Garage", hud: "HUD" };
  fs.writeFileSync(path.join(c.cap, "ui-flow-map.json"), JSON.stringify({ nodes: shoot.map((id) => ({ id, label: label[id], category: "Main Menus" })), edges: [] }));
  fs.writeFileSync(path.join(c.cap, "capture.json"), JSON.stringify({ sha, shots: shoot.length * 2, screens: shoot, catalog: ["title", "garage", "hud"],
    cells: [], skipped: [], layout_audit_exit: 0, seconds: 1, determinism: null, started_at: "2026-12-18T20:00:00Z", selection }));
}
const pageData = (site, sid) => {
  const h = fs.readFileSync(path.join(site, "snapshots", sid, "compare/index.html"), "utf8");
  return JSON.parse(/<script id="apex-data" type="application\/json">([\s\S]*?)<\/script>/.exec(h)[1]);
};
const assetCount = (site) => fs.readdirSync(path.join(site, "assets")).length;

test("selective publish reuses the previous snapshot's assets for unchanged screens; state records the plan",
  { skip: !HAS_PIL && "needs python3 Pillow + numpy (pip install pillow numpy)" }, () => {
  const c = fakeCapture();
  fs.writeFileSync(c.state, JSON.stringify({ last_captured_sha: "old", captured_at_pt: "2026-12-17 09:00 AM PT" }));
  // 1. full run: all three screens
  selCapture(c, "full", ["title", "garage", "hud"], { mode: "full", pt_day: "2026-12-18", shot: ["title", "garage", "hud"], reused: [], fallback: {} });
  let r = publish(c);
  assert.equal(r.status, 0, r.stderr);
  const full = r.stdout.trim();
  let st = JSON.parse(fs.readFileSync(c.state, "utf8"));
  assert.deepEqual([st.plan, st.last_full_pt_day], [{ mode: "full", pt_day: "2026-12-18" }, "2026-12-18"]);
  const before = pageData(c.site, full);
  const assets = new Set(fs.readdirSync(path.join(c.site, "assets")));
  // 2. selective run: only garage shot, title + hud reused
  selCapture(c, "selective", ["garage"], { mode: "selective", pt_day: "2026-12-19", reuse_from: full, shot: ["garage"], reused: ["title", "hud"], fallback: {} });
  r = publish(c);
  assert.equal(r.status, 0, r.stderr);
  const sel = r.stdout.trim();
  assert.notEqual(sel, full);
  const after = pageData(c.site, sel);
  assert.deepEqual(after.pairs.map((e) => e.screen), ["title", "garage", "hud"], "full set, catalog order");
  assert.deepEqual(after.pairs.map((e) => e.playIndex), [0, 1, 2]);
  for (const s of ["title", "hud"]) {
    assert.deepEqual(after.pairs.find((e) => e.screen === s).src, before.pairs.find((e) => e.screen === s).src, `${s} points at the same assets`);
  }
  assert.notDeepEqual(after.pairs.find((e) => e.screen === "garage").src, before.pairs.find((e) => e.screen === "garage").src, "garage re-shot");
  const garage = new Set(Object.values(after.pairs.find((e) => e.screen === "garage").src).map((u) => path.basename(u)));
  // build-snapshot-diff.py also stores heatmaps/crops for the changed screen; those are not compare images
  const changesPage = path.join(c.site, "snapshots", sel, "changes", "index.html");
  const diffRefs = fs.existsSync(changesPage) ? fs.readFileSync(changesPage, "utf8") : "";
  const added = fs.readdirSync(path.join(c.site, "assets")).filter((a) => !assets.has(a) && !(diffRefs.includes(a) && !garage.has(a)));
  assert.ok(added.length > 0 && added.every((a) => garage.has(a)), `only the re-shot screen added images: ${added}`);
  const count = assetCount(c.site);
  assert.equal(after.summary.pairs, 3);
  assert.equal(after.summary.reusedPairs, 2);
  const meta = JSON.parse(fs.readFileSync(path.join(c.site, "snapshots", sel, "meta.json"), "utf8"));
  assert.deepEqual([meta.stats.pairs, meta.stats.total_screenshots, meta.stats.shot_screenshots, meta.stats.reused_pairs], [3, 6, 2, 2]);
  assert.equal(meta.capture.selection.mode, "selective");
  const flow = JSON.parse(fs.readFileSync(path.join(c.site, "snapshots", sel, "flow-map/ui-flow-map.json"), "utf8"));
  assert.deepEqual(flow.nodes.map((n) => [n.id, n.verifiedLive]), [["title", ["landscape 852x393"]], ["garage", ["landscape 852x393"]], ["hud", ["landscape 852x393"]]]);
  st = JSON.parse(fs.readFileSync(c.state, "utf8"));
  assert.deepEqual([st.snapshot_id, st.plan, st.last_full_pt_day], [sel, { mode: "selective", pt_day: "2026-12-19" }, "2026-12-18"],
    "a selective run keeps the previous full day");
  // 3. nothing shot (no screen owns the change): every screen reused, still the full set
  selCapture(c, "none", [], { mode: "selective", pt_day: "2026-12-19", reuse_from: sel, shot: [], reused: ["title", "garage", "hud"], fallback: {} });
  r = publish(c);
  assert.equal(r.status, 0, r.stderr);
  const none = pageData(c.site, r.stdout.trim());
  assert.deepEqual(none.pairs.map((e) => e.src), after.pairs.map((e) => e.src));
  assert.equal(assetCount(c.site), count, "an all-reused snapshot adds no images");
});

test("publish refuses a reuse whose previous asset vanished, and a legacy state's day carries over",
  { skip: !HAS_PIL && "needs python3 Pillow + numpy (pip install pillow numpy)" }, () => {
  const c = fakeCapture();
  selCapture(c, "full", ["title", "garage"], undefined); // no selection: a full capture (no --plan)
  let r = publish(c);
  assert.equal(r.status, 0, r.stderr);
  const full = r.stdout.trim();
  let st = JSON.parse(fs.readFileSync(c.state, "utf8"));
  assert.deepEqual(st.plan, { mode: "full", pt_day: "2026-12-18" }, "no selection = full, day from started_at");
  // legacy state (no plan field): its captured_at_pt day is the last full day
  fs.writeFileSync(c.state, JSON.stringify({ ...st, plan: undefined, last_full_pt_day: undefined, captured_at_pt: "2026-12-17 11:00 PM PT" }));
  const title = pageData(c.site, full).pairs.find((e) => e.screen === "title");
  const gone = path.join(c.site, "snapshots", full, "compare", title.src.bryce);
  fs.renameSync(gone, gone + ".bak");
  selCapture(c, "sel", ["garage"], { mode: "selective", pt_day: "2026-12-18", reuse_from: full, shot: ["garage"], reused: ["title"], fallback: {} });
  r = publish(c);
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /not in .*assets; not publishing/);
  assert.equal(fs.readdirSync(path.join(c.site, "snapshots")).length, 1, "no snapshot written");
  fs.renameSync(gone + ".bak", gone);
  r = publish(c);
  assert.equal(r.status, 0, r.stderr);
  st = JSON.parse(fs.readFileSync(c.state, "utf8"));
  assert.equal(st.last_full_pt_day, "2026-12-17");
});
