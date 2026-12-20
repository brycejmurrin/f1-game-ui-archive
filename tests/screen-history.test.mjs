// node --test tests/*.test.mjs — screen history pages (scripts/site/screen_history.py) on fixture snapshots.
// Spawns python3 (standard library only).
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SCRIPTS = path.join(ROOT, "scripts");
const PYENV = { ...process.env, PYTHONDONTWRITEBYTECODE: "1" };
const sha = (b) => crypto.createHash("sha256").update(b).digest("hex");

/**
 * A fixture site. Each snapshot: {sid, commit, captured, entries:[{screen, vp, single?, img:{default,bryce,...Thumb}}]}
 * where an img value is either {web: bytes} (manual snapshot, file under compare/web/) or {asset: bytes}
 * (content-addressed site/assets/<sha256>.webp, as publish.py and --pack-site write).
 */
function fixtureSite(snaps) {
  const site = fs.mkdtempSync(path.join(os.tmpdir(), "screens-"));
  for (const s of snaps) {
    const dir = path.join(site, "snapshots", s.sid);
    fs.mkdirSync(path.join(dir, "compare"), { recursive: true });
    fs.writeFileSync(path.join(dir, "meta.json"), JSON.stringify({
      snapshot_id: s.sid, sha: s.commit.padEnd(40, "0"), short_sha: s.commit.slice(0, 10),
      commit_date_utc: s.utc, captured_at_pt: s.captured, commit_date_pt: s.captured, compare: { path: "compare/" },
    }));
    const pairs = [], singles = [];
    for (const en of s.entries) {
      const img = {};
      for (const [k, v] of Object.entries(en.img)) {
        if (v.web !== undefined) {
          const rel = `web/${k.replace("Thumb", "")}/${en.vp}/${en.screen}${k.endsWith("Thumb") ? ".thumb" : ""}.webp`;
          fs.mkdirSync(path.dirname(path.join(dir, "compare", rel)), { recursive: true });
          fs.writeFileSync(path.join(dir, "compare", rel), v.web);
          img[k] = rel;
        } else {
          fs.mkdirSync(path.join(site, "assets"), { recursive: true });
          fs.writeFileSync(path.join(site, "assets", sha(v.asset) + ".webp"), v.asset);
          img[k] = "../../../assets/" + sha(v.asset) + ".webp";
        }
      }
      const e = { id: `${en.screen}__${en.vp}`, screen: en.screen, viewport: en.vp, label: en.label || en.screen, area: "Main Menus", img };
      if (en.single) { e.single = en.single; singles.push(e); } else pairs.push(e);
    }
    fs.writeFileSync(path.join(dir, "compare", "index.html"),
      `<html><script id="apex-data" type="application/json">${JSON.stringify({ pairs, singles })}</script></html>`);
  }
  return site;
}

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

const buildIndex = (site) => {
  const r = spawnSync("python3", [path.join(SCRIPTS, "site/build-archive-index.py"), "--site", site], { encoding: "utf8", env: PYENV });
  assert.equal(r.status, 0, r.stderr);
  return JSON.parse(fs.readFileSync(path.join(site, "screens", "screens.json"), "utf8"));
};

const pair = (screen, vp, d, b, extra = {}) => ({ screen, vp, img: { default: d, bryce: b, defaultThumb: { asset: Buffer.from("t" + JSON.stringify(d)) }, bryceThumb: { asset: Buffer.from("t" + JSON.stringify(b)) } }, ...extra });
const A = Buffer.from("image-A"), B = Buffer.from("image-B"), C = Buffer.from("image-C");

const SNAPS = [
  // manual snapshot: images under compare/web/ (not yet packed)
  { sid: "2026-12-16-aaaaaaaaaa", commit: "aaaaaaaaaa", utc: "2026-12-16T10:00:00Z", captured: "Wed Dec 16, 2026, 2:00 AM PT",
    entries: [pair("title", "landscape", { web: A }, { web: B }), pair("settings", "landscape", { web: A }, { web: A })] },
  // automated: same title/default bytes, now content-addressed -> same version (date range)
  { sid: "2026-12-17-bbbbbbbbbb", commit: "bbbbbbbbbb", utc: "2026-12-17T10:00:00Z", captured: "Thu Dec 17, 2026, 2:00 AM PT",
    entries: [pair("title", "landscape", { asset: A }, { asset: C })] },
  // title/default changes to C; settings absent in the middle snapshot (not a change)
  { sid: "2026-12-18-cccccccccc", commit: "cccccccccc", utc: "2026-12-18T10:00:00Z", captured: "Fri Dec 18, 2026, 2:00 AM PT",
    entries: [pair("title", "landscape", { asset: C }, { asset: C }), pair("settings", "landscape", { asset: A }, { asset: A }),
      pair("../escape", "landscape", { asset: A }, { asset: A })] },
  // revert to A
  { sid: "2026-12-19-dddddddddd", commit: "dddddddddd", utc: "2026-12-19T10:00:00Z", captured: "Sat Dec 19, 2026, 2:00 AM PT",
    entries: [pair("title", "landscape", { asset: A }, { asset: C })] },
];

test("screen history folds identical images into date ranges, splits on change, flags reverts", () => {
  const site = fixtureSite(SNAPS);
  const out = buildIndex(site);
  const t = out.screens.title.cells;
  assert.deepEqual(Object.keys(t), ["default/landscape", "bryce/landscape"]);
  const d = t["default/landscape"];
  assert.deepEqual(d.map((v) => v.snaps), [
    ["2026-12-16-aaaaaaaaaa", "2026-12-17-bbbbbbbbbb"], ["2026-12-18-cccccccccc"], ["2026-12-19-dddddddddd"]]);
  assert.equal(d[0].hash, sha(A), "a compare/web/ file hashes to the asset name --pack-site would give it");
  assert.equal(d[0].full, `assets/${sha(A)}.webp`, "a merged version points at the newest snapshot's file");
  assert.equal(d[2].first, "2026-12-19-dddddddddd");
  assert.equal(d[2].firstSeen, "2026-12-16-aaaaaaaaaa", "revert: same image first appeared in the oldest snapshot");
  assert.deepEqual(t["bryce/landscape"].map((v) => v.first), ["2026-12-16-aaaaaaaaaa", "2026-12-17-bbbbbbbbbb"]);
  // absence in the middle snapshot does not start a new version
  assert.deepEqual(out.screens.settings.cells["default/landscape"].map((v) => v.snaps.length), [2]);
  assert.equal(out.screens["../escape"], undefined, "unsafe screen ids are skipped");
  assert.deepEqual(Object.keys(out.snapshots), SNAPS.map((s) => s.sid), "snapshots oldest first");
  assert.equal(out.snapshots["2026-12-18-cccccccccc"].compare, "snapshots/2026-12-18-cccccccccc/compare/");
});

test("screen pages and index are written, linked from the landing page, and stale pages are removed", () => {
  const site = fixtureSite(SNAPS);
  fs.mkdirSync(path.join(site, "screens", "gone"), { recursive: true });
  fs.writeFileSync(path.join(site, "screens", "gone", "index.html"), "stale");
  buildIndex(site);
  const landing = fs.readFileSync(path.join(site, "index.html"), "utf8");
  assert.match(landing, /href="\.\/screens\/"/);
  const idx = fs.readFileSync(path.join(site, "screens", "index.html"), "utf8");
  assert.match(idx, /id="q" type="search"/);
  const data = JSON.parse(idx.match(/<script id="index-data" type="application\/json">(.*?)<\/script>/s)[1]);
  const title = data.screens.find((s) => s.id === "title");
  assert.equal(title.versions, 5);
  assert.equal(title.changes, 3);
  assert.equal(title.lastChange, "2026-12-19-dddddddddd");
  assert.equal(title.thumb.startsWith("assets/"), true, "index thumbnail is the latest default/landscape image");
  const page = fs.readFileSync(path.join(site, "screens", "title", "index.html"), "utf8");
  assert.match(page, /<script id="screen-data" type="application\/json">/);
  assert.match(page, /src="\.\.\/screen\.js"/);
  for (const f of ["screens.css", "screen.js", "index.js", "theme.js"]) assert.ok(fs.existsSync(path.join(site, "screens", f)), f);
  assert.equal(fs.existsSync(path.join(site, "screens", "gone")), false);
  const js = fs.readFileSync(path.join(site, "screens", "screen.js"), "utf8");
  assert.doesNotThrow(() => new Function(js), "screen.js parses");
  assert.doesNotThrow(() => new Function(fs.readFileSync(path.join(site, "screens", "index.js"), "utf8")), "index.js parses");
});

test("a thumbnail-only single merges with the full image whose thumbnail it shares", () => {
  const r = py(`
sh = load("screen_history")
def im(h, th, full=True): return {"screen": "s", "label": "S", "area": "", "cell": "default/landscape",
    "full": "assets/%s.webp" % h if full else None, "thumb": "assets/%s.webp" % th, "hash": h if full else "t:" + th, "thumbHash": th}
rows = [({"_dir": "2026-12-16-a"}, [im("f1", "t1")]), ({"_dir": "2026-12-17-b"}, [im("x", "t1", full=False)]),
        ({"_dir": "2026-12-18-c"}, [im("x", "t2", full=False)])]
screens, _ = sh.build_history(rows)
v = screens["s"]["cells"]["default/landscape"]
print(json.dumps([[x["snaps"], x["full"]] for x in v]))
`);
  assert.deepEqual(r, [[["2026-12-16-a", "2026-12-17-b"], "assets/f1.webp"], [["2026-12-18-c"], null]]);
});

test("compare_data reads the embedded manifest and site_path never leaves the site", () => {
  const r = py(`
sh = load("screen_history")
print(json.dumps({
  "data": sh.compare_data('<script id="apex-data" type="application/json">{"pairs":[1]}</script>'),
  "none": sh.compare_data("<html></html>"),
  "web": sh.site_path("2026-12-18-x", "compare/", "web/default/portrait/title.webp"),
  "asset": sh.site_path("2026-12-18-x", "compare/", "../../../assets/ab.webp"),
  "esc": sh.site_path("2026-12-18-x", "compare/", "../../../../etc/passwd"),
  "data_url": sh.site_path("2026-12-18-x", "compare/", "data:image/webp;base64,AA"),
}))
`);
  assert.deepEqual(r.data, { pairs: [1] });
  assert.equal(r.none, null);
  assert.equal(r.web, "snapshots/2026-12-18-x/compare/web/default/portrait/title.webp");
  assert.equal(r.asset, "assets/ab.webp");
  assert.equal(r.esc, null);
  assert.equal(r.data_url, null);
});

test("agent API: per-screen history.json bisects the last change; index.json lists screens", () => {
  const site = fixtureSite(SNAPS);
  buildIndex(site);
  const h = JSON.parse(fs.readFileSync(path.join(site, "screens", "title", "history.json"), "utf8"));
  assert.equal(h.schema, "apex-screen-history/1");
  const lc = h.cells["default/landscape"].last_change;
  assert.equal(lc.good.snapshot, "2026-12-18-cccccccccc");
  assert.equal(lc.bad.snapshot, "2026-12-19-dddddddddd");
  assert.equal(lc.before, `assets/${sha(C)}.webp`);
  assert.equal(lc.after, `assets/${sha(A)}.webp`);
  assert.match(lc.commits_url, /\/compare\/cccccccccc0+\.\.\.dddddddddd0+$/);
  assert.equal(h.cells["default/landscape"].versions[2].revert, true);
  assert.equal(JSON.parse(fs.readFileSync(path.join(site, "screens", "settings", "history.json"), "utf8")).cells["default/landscape"].last_change, null);
  const idx = JSON.parse(fs.readFileSync(path.join(site, "screens", "index.json"), "utf8"));
  assert.equal(idx.schema, "apex-screen-history/1");
  assert.deepEqual(idx.screens.map((s) => s.id).sort(), ["settings", "title"]);
});

test("agent CLI: screen report, --candidate placement (outside site/), unknown screen exits 2", () => {
  const site = fixtureSite(SNAPS);
  // a candidate capture outside site/, same manifest shape, content-addressed refs into site/assets
  const cand = fs.mkdtempSync(path.join(os.tmpdir(), "cand-"));
  fs.mkdirSync(path.join(cand, "compare"));
  fs.writeFileSync(path.join(cand, "meta.json"), JSON.stringify({ candidate_id: "cand-1" }));
  const ref = (b) => "../../../assets/" + sha(b) + ".webp";
  const pairs = [{ screen: "title", viewport: "landscape", img: { default: ref(C), bryce: ref(Buffer.from("new")) } }];
  fs.writeFileSync(path.join(cand, "compare", "index.html"), `<script id="apex-data" type="application/json">${JSON.stringify({ pairs, singles: [] })}</script>`);
  const run = (...a) => spawnSync("python3", [path.join(SCRIPTS, "site/screen_history.py"), "--site", site, ...a], { encoding: "utf8", env: PYENV });
  const r = run("title", "--json", "--candidate", cand);
  assert.equal(r.status, 0, r.stderr);
  const rep = JSON.parse(r.stdout);
  assert.equal(rep.cells["default/landscape"].last_change.bad.snapshot, "2026-12-19-dddddddddd");
  const cc = rep.candidate.cells;
  assert.equal(rep.candidate.id, "cand-1");
  assert.equal(cc["default/landscape"].matches_v, 2, "candidate equals the older v2 image");
  assert.equal(cc["default/landscape"].same_as_latest, false);
  assert.equal(cc["default/landscape"].image, `assets/${sha(C)}.webp`, "content-addressed ref resolved into site/assets");
  assert.equal(cc["bryce/landscape"].matches_v, null, "a new image matches no version");
  const txt = run("title");
  assert.equal(txt.status, 0, txt.stderr);
  assert.match(txt.stdout, /default\/landscape: 3 versions; last change v2->v3 between 2026-12-18-cccccccccc/);
  const bad = run("titl");
  assert.equal(bad.status, 2);
  assert.match(bad.stderr, /similar: title/);
  const list = run("--list", "--json");
  assert.equal(JSON.parse(list.stdout).screens[0].id, "title", "most recently changed first");
});
