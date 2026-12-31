// node --test tests/*.test.mjs — compare/flow-map/landing page fixes from the phone hunt (#27-#32).
// Pure-Python parts run everywhere; the full-resolution build needs Pillow + numpy (skipped without).
// The touch/scroll behaviour is checked in a real browser by tests/compare-phone.test.mjs.
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import vm from "node:vm";
import zlib from "node:zlib";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SCRIPTS = path.join(ROOT, "scripts");
const PYENV = { ...process.env, PYTHONDONTWRITEBYTECODE: "1" };
const tmp = (p) => fs.mkdtempSync(path.join(os.tmpdir(), p));
const HAS_PIL = spawnSync("python3", ["-c", "import PIL, numpy"], { env: PYENV }).status === 0;

function py(code, args = []) {
  const prelude = `
import importlib.util, json, sys
sys.path.insert(0, ${JSON.stringify(path.join(SCRIPTS, "site"))})
def load(name):
    spec = importlib.util.spec_from_file_location(name.replace("-", "_"), __import__("glob").glob(${JSON.stringify(SCRIPTS)} + "/*/" + name + ".py")[0])
    m = importlib.util.module_from_spec(spec); spec.loader.exec_module(m); return m
`;
  const r = spawnSync("python3", ["-c", prelude + code, ...args], { encoding: "utf8", env: PYENV });
  assert.equal(r.status, 0, r.stderr);
  return JSON.parse(r.stdout);
}

const SHA = "b6020dde341227e98f3c5794a8f34e957b273e7e";
const META = { snapshot_id: "2026-12-18-b6020dde34", sha: SHA, short_sha: "b6020dde34", source_repo: "brycejmurrin/f1-game",
  commit_subject: "Merge <pull> & co", commit_date_pt: "Fri Dec 18, 2026, 3:23 PM PT", date_label: "Dec 18, 2026 PT",
  commit_date_utc: "2026-12-18T23:23:52Z", flow_map: { path: "flow-map/", json: "flow-map/ui-flow-map.json" } };
// A compare page's DATA as an older build wrote it: build is f1-game's manifest number or null.
const DATA = { title: "Apex UI — Default vs Bryce's Settings", build: null, backend: "three WebGL2", draft: false, threshold: 30,
  areas: ["Main Menus"], summary: { pairs: 1 }, linked: true, singles: [],
  pairs: [{ id: "title__landscape", screen: "title", label: "Title", area: "Main Menus", viewport: "landscape", pctChanged: 1.5, mad: 0.4,
    identical: false, bryceShaped: false, size: [2556, 1179],
    img: { default: "../../../assets/" + "a".repeat(64) + ".webp", bryce: "../../../assets/" + "b".repeat(64) + ".webp" } }] };

function dataOf(html) {
  const m = html.match(/<script id="apex-data" type="application\/json">([\s\S]*?)<\/script>/);
  assert.ok(m, "page has its apex-data block");
  return JSON.parse(m[1]);
}

test("#30 compare page in the archive: links back, per-snapshot title, f1-game SHA, triage keyed by snapshot", () => {
  const r = py(`
m = load("build-compare-site")
meta, data = json.loads(sys.argv[1]), json.loads(sys.argv[2])
snap = m.snapshot_info(meta)
with_map = m.snapshot_info(dict(meta, flow_map={"html": "flow-map/ui-flow-map.html"}))
print(json.dumps({"snap": snap, "html": m.render_data(data, snap), "map": m.render_data(data, with_map), "bare": m.render_data(data)}))
`, [JSON.stringify(META), JSON.stringify(DATA)]);
  assert.equal(r.snap.id, META.snapshot_id);
  assert.equal(r.snap.shortSha, "b6020dde34");
  assert.match(r.html, /<title>Apex UI — Default vs Bryce's Settings — b6020dde34 · Dec 18, 2026 PT<\/title>/);
  assert.match(r.html, /<nav class="crumbs" id="crumbs" aria-label="Archive"><a href="\.\.\/\.\.\/\.\.\/">← Archive<\/a><a href="\.\.\/\.\.\/\.\.\/latest\/">Latest<\/a><\/nav>/);
  assert.doesNotMatch(r.html, /flow-map\/ui-flow-map\.html/, "no flow-map link when the snapshot has no rendered map");
  assert.match(r.map, /<a href="\.\.\/flow-map\/ui-flow-map\.html">Flow map<\/a>/);
  const d = dataOf(r.html);
  assert.equal(d.snapshot.sha, SHA, "the page knows its f1-game commit");
  assert.equal(d.snapshot.subject, META.commit_subject, "data survives the <, & escaping");
  assert.deepEqual(d.pairs, DATA.pairs, "pairs kept exactly");
  assert.match(r.html, /var LS_T = "apexCompareTriage:" \+ \(\(SNAP && SNAP\.id\) \|\| DATA\.build/, "triage key is the snapshot id first");
  assert.match(r.html, /"\/commit\/"\+SNAP\.sha/, "header links the SHA to the f1-game commit");
  assert.match(r.html, /"snapshot "\+SNAP\.id\+", f1-game "\+SNAP\.sha/, "bug-list heading names snapshot + SHA");
  // a page built outside the archive (no meta.json): nav hidden, no dead links
  assert.match(r.bare, /<nav class="crumbs" id="crumbs" aria-label="Archive" hidden><\/nav>/);
  assert.doesNotMatch(r.bare, /href="\.\.\/\.\.\/\.\.\/"/);
  const js = r.html.slice(r.html.lastIndexOf("<script>") + 8, r.html.lastIndexOf("</script>"));
  assert.doesNotThrow(() => new Function(js), "the page script parses");
});

test("#30 --pack-site re-renders kept snapshots with the current template; data and image refs kept; idempotent", () => {
  const site = tmp("site-retemplate-");
  const sid = META.snapshot_id;
  const comp = path.join(site, "snapshots", sid, "compare");
  fs.mkdirSync(comp, { recursive: true });
  fs.writeFileSync(path.join(site, "snapshots", sid, "meta.json"), JSON.stringify(META));
  // an old page: old template, the data block is all that matters
  fs.writeFileSync(path.join(comp, "index.html"), `<!doctype html><title>old</title><script id="apex-data" type="application/json">${JSON.stringify(DATA)}</script>`);
  fs.mkdirSync(path.join(site, "assets"));
  for (const c of "ab") fs.writeFileSync(path.join(site, "assets", c.repeat(64) + ".webp"), c);
  const pack = () => {
    const r = spawnSync("python3", [path.join(SCRIPTS, "site/build-compare-site.py"), "--pack-site", site], { encoding: "utf8", env: PYENV });
    assert.equal(r.status, 0, r.stderr);
    return JSON.parse(r.stdout);
  };
  const rep = pack();
  assert.equal(rep.pagesRetemplated, 1);
  assert.equal(rep.assetsCollected, 0, "re-rendered page still references its images");
  const html = fs.readFileSync(path.join(comp, "index.html"), "utf8");
  assert.match(html, /<title>[^<]*b6020dde34/);
  assert.match(html, /href="\.\.\/\.\.\/\.\.\/"/);
  assert.deepEqual(dataOf(html).pairs, DATA.pairs);
  pack();
  assert.equal(fs.readFileSync(path.join(comp, "index.html"), "utf8"), html, "second pack changes nothing");
});

test("#27/#28/#29/#32 compare template: strip, touch, lens and hash fixes are in place", () => {
  const src = fs.readFileSync(path.join(SCRIPTS, "site/build-compare-site.py"), "utf8");
  const tpl = src.slice(src.indexOf('TEMPLATE = r"""'));
  // #27: no page-scrolling scrollIntoView on select; the strip is rebuilt only by refresh()
  const select = tpl.slice(tpl.indexOf("function select(id){"), tpl.indexOf("/* ---------- flip"));
  assert.doesNotMatch(select, /scrollIntoView|renderStrip/);
  assert.match(select, /markStrip\(\)/);
  // #28: touch-action leaves vertical pan + pinch to the browser everywhere on the stage
  assert.doesNotMatch(tpl, /touch-action:\s*none/);
  assert.match(tpl, /\.stage \*\{touch-action:pan-y pinch-zoom\}/);
  assert.match(tpl, /Math\.abs\(dx\)>8 && Math\.abs\(dx\)>Math\.abs\(dy\)/, "horizontal direction lock before taking a touch");
  assert.match(tpl, /addEventListener\("touchstart", function\(e\)\{[\s\S]*?\}, \{passive:true\}\)/, "touchstart never blocks the browser");
  // #29: bounded diff cache, canvases freed
  assert.match(tpl, /var DIFF_KEEP = 3/);
  assert.match(tpl, /freeCanvas\(cb\)/, "the second full-size canvas is freed right after use");
  // #32.3: hash decode guarded
  assert.match(tpl, /try\{ o\[decodeURIComponent/);
  // #32.2: empty result clears the side-by-side images
  assert.match(tpl, /\["imgA","imgB","sbsA","sbsB"\]\.forEach\(function\(k\)\{\$\(k\)\.removeAttribute\("src"\);\}\)/);
});

test("#129 W14 compare template: Default vs Bryce wording, folded stats/filters, deep link scrolls to the pair", () => {
  const src = fs.readFileSync(path.join(SCRIPTS, "site/build-compare-site.py"), "utf8");
  const tpl = src.slice(src.indexOf('TEMPLATE = r"""'));
  assert.match(tpl, /\["Default vs Bryce differ", s\.changedPairs\+" pairs"\]/);
  assert.doesNotMatch(tpl, /\["Changed", s\.changedPairs\]/, "'Changed' read as changed since the last snapshot");
  assert.match(tpl, /<details class="fold stats" id="statsBox">/);
  assert.match(tpl, /<details class="fold filt" id="filtBox">/);
  const apply = tpl.slice(tpl.indexOf("function applyHash(){"), tpl.indexOf('window.addEventListener("hashchange"'));
  assert.match(apply, /scrollIntoView\(\{block:"start"\}\)/);
});

test("#32.6 one theme key across landing, compare and flow-map pages", () => {
  for (const f of ["build-archive-index.py", "build-compare-site.py", "build-flow-map.py"]) {
    const s = fs.readFileSync(path.join(SCRIPTS, "site", f), "utf8");
    assert.match(s, /apexArchiveTheme/, f);
  }
  const cmp = fs.readFileSync(path.join(SCRIPTS, "site/build-compare-site.py"), "utf8");
  assert.doesNotMatch(cmp, /store\("apexCompareTheme"/, "compare page stores the shared key (old key only read as a fallback)");
});

test("#32.5/#30 flow-map page: 44px targets, labelled search, aria-pressed, links back", () => {
  const dir = tmp("flow-a11y-");
  fs.writeFileSync(path.join(dir, "base.json"), JSON.stringify({ build: "x", nodes: [{ id: "title", label: "Title", category: "Main Menus" }], edges: [] }));
  const r = spawnSync("python3", [path.join(SCRIPTS, "site/build-flow-map.py"), "--base", path.join(dir, "base.json"), "--out", path.join(dir, "out")],
    { encoding: "utf8", env: PYENV });
  assert.equal(r.status, 0, r.stderr);
  const html = fs.readFileSync(path.join(dir, "out", "ui-flow-map.html"), "utf8");
  assert.match(html, /<input id="q" [^>]*aria-label="Search screens"/);
  assert.match(html, /\.tabs button,button\.chip\{min-height:44px\}/);
  assert.doesNotMatch(html, /min-height:32px/);
  assert.match(html, /id="tOutline" class="on" type="button" aria-pressed="true"/);
  assert.match(html, /id="tCards" type="button" aria-pressed="false"/);
  assert.match(html, /setAttribute\("aria-pressed"/);
  assert.match(html, /<a href="\.\.\/\.\.\/\.\.\/">&larr; Archive<\/a><a href="\.\.\/compare\/">Compare<\/a>/);
  const js = html.slice(html.lastIndexOf("<script>") + 8, html.lastIndexOf("</script>"));
  assert.doesNotThrow(() => new Function(js));
});

test("#32.7 landing and latest/ pages carry description, theme-color and a touch icon", () => {
  const site = tmp("site-meta-");
  const r = spawnSync("python3", [path.join(SCRIPTS, "site/build-archive-index.py"), "--site", site], { encoding: "utf8", env: PYENV });
  assert.equal(r.status, 0, r.stderr);
  for (const f of ["index.html", "latest/index.html"]) {
    const html = fs.readFileSync(path.join(site, f), "utf8");
    assert.match(html, /<meta name="description" content="[^"]+">/, f);
    assert.match(html, /<meta name="theme-color"/, f);
    const icon = html.match(/<link rel="apple-touch-icon" href="data:image\/png;base64,([^"]+)">/);
    assert.ok(icon, f);
    assert.equal(Buffer.from(icon[1], "base64").subarray(1, 4).toString(), "PNG");
  }
});

/** A solid-colour RGB PNG. */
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

test("#31 full frames keep native @3x resolution; sizes recorded in the manifest; pills only for present values",
  { skip: !HAS_PIL && "needs python3 Pillow + numpy (pip install pillow numpy)" }, () => {
  const g = tmp("gallery-native-");
  for (const [prof, rgb] of [["default", [10, 10, 10]], ["bryce", [200, 10, 10]]]) {
    fs.mkdirSync(path.join(g, "images", prof, "landscape"), { recursive: true });
    fs.writeFileSync(path.join(g, "images", prof, "landscape", "title.png"), png(2556, 1179, rgb));
  }
  fs.writeFileSync(path.join(g, "ui-flow-map.json"), JSON.stringify({ build: null, nodes: [{ id: "title", label: "Title", category: "Main Menus" }], edges: [] }));
  const store = path.join(g, "assets");
  const r = spawnSync("python3", [path.join(SCRIPTS, "site/build-compare-site.py"), "--gallery", g, "--flowmap", path.join(g, "ui-flow-map.json"),
    "--mode", "linked", "--linked-dir", path.join(g, "compare"), "--manifest", path.join(g, "m.json"),
    "--asset-store", store, "--asset-url", "../../../assets/"], { encoding: "utf8", env: PYENV });
  assert.equal(r.status, 0, r.stderr);
  const man = JSON.parse(fs.readFileSync(path.join(g, "m.json"), "utf8"));
  assert.ok(man.maxDim >= 2556, "default max-dim keeps the native long edge");
  const p = man.pairs[0];
  assert.deepEqual(p.size, [2556, 1179]);
  for (const k of ["default", "bryce", "defaultThumb", "bryceThumb"]) assert.ok(p.bytes[k] > 0, `bytes.${k} recorded for the #21 storage report`);
  const page = fs.readFileSync(path.join(g, "compare", "index.html"), "utf8");
  const full = path.join(store, dataOf(page).pairs[0].img.default.split("/").pop());
  const dims = py(`
from PIL import Image
print(json.dumps(Image.open(sys.argv[1]).size))`, [full]);
  assert.deepEqual(dims, [2556, 1179], "full frame stored at native size (stage is ~2118 device px wide on an iPhone 15)");
});

test("f1-game #15708 A6: a pair whose profiles use two window sizes keeps each picture at its own size and shape",
  { skip: !HAS_PIL && "needs python3 Pillow + numpy (pip install pillow numpy)" }, () => {
  const g = tmp("gallery-two-sizes-");
  for (const [prof, w, h, rgb] of [["default", 1280, 800, [10, 10, 10]], ["bryce", 1728, 1117, [200, 10, 10]]]) {
    fs.mkdirSync(path.join(g, "images", prof, "desktop"), { recursive: true });
    fs.writeFileSync(path.join(g, "images", prof, "desktop", "title.png"), png(w, h, rgb));
  }
  fs.writeFileSync(path.join(g, "ui-flow-map.json"), JSON.stringify({ build: null, nodes: [{ id: "title", label: "Title", category: "Main Menus" }], edges: [] }));
  const store = path.join(g, "assets");
  const r = spawnSync("python3", [path.join(SCRIPTS, "site/build-compare-site.py"), "--gallery", g, "--flowmap", path.join(g, "ui-flow-map.json"),
    "--mode", "linked", "--linked-dir", path.join(g, "compare"), "--manifest", path.join(g, "m.json"),
    "--asset-store", store, "--asset-url", "../../../assets/"], { encoding: "utf8", env: PYENV });
  assert.equal(r.status, 0, r.stderr);
  const p = JSON.parse(fs.readFileSync(path.join(g, "m.json"), "utf8")).pairs[0];
  assert.deepEqual(p.native, { default: [1280, 800], bryce: [1728, 1117] });
  assert.equal(p.pctChanged, 100, "still measured, on one grid");
  assert.match(p.align, /default 1280x800.*bryce 1728x1117/);
  const page = fs.readFileSync(path.join(g, "compare", "index.html"), "utf8");
  const img = dataOf(page).pairs[0].img;
  const dims = py(`
from PIL import Image
print(json.dumps([Image.open(a).size for a in sys.argv[1:]]))`, ["default", "bryce"].map((k) => path.join(store, img[k].split("/").pop())));
  assert.deepEqual(dims, [[1280, 800], [1728, 1117]], "neither picture is squashed to the other's grid");
  assert.match(page, /p\.native/, "the page sizes each picture from its own native size");
});

test("#129 W14: Space on a focused button or fold presses it in every mode; elsewhere it flips the picture", () => {
  const html = py(`
m = load("build-compare-site")
print(json.dumps(m.render_data(json.loads(sys.argv[1]))))
`, [JSON.stringify(DATA)]);
  const from = html.indexOf('document.addEventListener("keydown", function(e)');
  const handler = html.slice(from, html.indexOf("/* ---------- singles", from));
  assert.ok(from > 0 && handler.endsWith("});\n\n"), "found the page's key handler");
  for (const mode of ["slide", "fade", "flip", "sbs"]) {
    let onKey, flips = 0;
    vm.runInNewContext(handler, { document: { addEventListener: (_, fn) => { onKey = fn; } }, state: { mode }, flip: () => { flips++; } });
    const space = (tagName) => { let prevented = false; onKey({ key: " ", code: "Space", target: { tagName }, preventDefault: () => { prevented = true; } }); return prevented; };
    for (const tag of ["BUTTON", "SUMMARY"]) assert.deepEqual([space(tag), flips], [false, 0], `${tag} in ${mode}`);
    assert.deepEqual([space("BODY"), flips], [true, 1], `page in ${mode}`);
  }
});
