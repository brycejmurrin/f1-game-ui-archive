// node --test tests/*.test.mjs — review tools (review-digest.py, review-compare.py, review-crop.py) on a
// two-snapshot fixture site. Spawns python3 with Pillow + numpy (as the capture job has).
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SCRIPTS = path.join(ROOT, "scripts");
const CFG = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "digest-cfg-")), "capture.json");
fs.writeFileSync(CFG, JSON.stringify({ unstable: { hud: "3D canvas noise (test)" } }));
// The unstable list comes from this config, not the real config/capture.json.
const PYENV = { ...process.env, PYTHONDONTWRITEBYTECODE: "1", REVIEW_CAPTURE_CONFIG: CFG };

function run(args, opts = {}) {
  const r = spawnSync("python3", args, { encoding: "utf8", env: PYENV, ...opts });
  assert.equal(r.status, 0, r.stderr + r.stdout);
  return r.stdout;
}

/** Fixture site: snapshot A (older) and B (newer). In B: "settings" has a red box drawn on it, "title" is
 * pixel-identical but re-encoded (different bytes), "garage" is new, "old-screen" is gone, cell bryce/portrait
 * is new; A has cells (default+bryce/desktop) that B did not capture. Optional lint.json / diff.json in B. */
function fixture({ lint = true } = {}) {
  const site = fs.mkdtempSync(path.join(os.tmpdir(), "digest-site-"));
  run(["-c", `
import hashlib, io, json, os, sys
from PIL import Image, ImageDraw
site = sys.argv[1]; lint = sys.argv[2] == "1"
store = os.path.join(site, "assets"); os.makedirs(store)
def put(im, q=80):
    b = io.BytesIO(); im.save(b, "WEBP", quality=q); b = b.getvalue()
    n = hashlib.sha256(b).hexdigest() + ".webp"
    open(os.path.join(store, n), "wb").write(b); return "../../../assets/" + n
def screen(color, box=False, size=(852, 393)):
    im = Image.new("RGB", size, color)
    d = ImageDraw.Draw(im); d.rectangle([20, 20, 200, 80], fill=(255, 255, 255))
    if box: d.rectangle([600, 200, 800, 380], fill=(255, 0, 0))
    return im
def pair(scr, vp, a, b, order):
    return {"screen": scr, "label": scr.title(), "area": "Main", "viewport": vp, "order": order, "pctChanged": 5.0,
            "img": {"default": a, "bryce": b, "defaultThumb": a, "bryceThumb": b}}
def snap(sid, commit, pairs, singles, extra=None):
    d = os.path.join(site, "snapshots", sid); os.makedirs(os.path.join(d, "compare"))
    json.dump({"snapshot_id": sid, "sha": sid[11:] * 4, "commit_date_utc": commit, "commit_subject": "x"}, open(os.path.join(d, "meta.json"), "w"))
    data = {"pairs": pairs, "singles": singles}
    open(os.path.join(d, "compare", "index.html"), "w").write(
        '<html><script id="apex-data" type="application/json">' + json.dumps(data) + '</script></html>')
    for rel, doc in (extra or {}).items():
        os.makedirs(os.path.dirname(os.path.join(d, rel)), exist_ok=True); json.dump(doc, open(os.path.join(d, rel), "w"))
gray, blue = (60, 60, 70), (20, 40, 90)
snap("2026-12-18-aaaaaaaaaa", "2026-12-18T01:00:00Z", [
    pair("title", "landscape", put(screen(gray)), put(screen(gray)), 0),
    pair("settings", "landscape", put(screen(blue)), put(screen(blue)), 1),
    pair("old-screen", "landscape", put(screen(gray)), put(screen(gray)), 2),
    pair("hud", "landscape", put(screen(gray)), put(screen(gray)), 4),
    pair("title", "desktop", put(screen(gray, size=(640, 400))), put(screen(gray, size=(640, 400))), 0),
], [])
extra = {"lint/lint.json": {"findings": [{"screen": "settings", "rule": "overlap", "message": "button overlaps title"}]},
         "diff/diff.json": {"screens": {"settings": {"pct": 4.2}}}} if lint else None
snap("2026-12-18-bbbbbbbbbb", "2026-12-18T09:00:00Z", [
    pair("title", "landscape", put(screen(gray), q=95), put(screen(gray), q=95), 0),
    pair("settings", "landscape", put(screen(blue, box=True)), put(screen(blue)), 1),
    pair("garage", "landscape", put(screen(blue)), put(screen(blue)), 3),
    pair("hud", "landscape", put(screen(gray, box=True)), put(screen(gray)), 4),
], [{"screen": "title", "label": "Title", "area": "Main", "viewport": "portrait", "order": 0, "single": "bryce",
     "img": {"bryceThumb": put(screen(gray, size=(393, 852)))}}], extra)
# A candidate (f1-game branch captured, not archived): no meta.json, same compare manifest shape.
c = os.path.join(site, "candidates", "idea-1", "compare"); os.makedirs(c)
data = {"pairs": [pair("settings", "landscape", put(screen((90, 20, 20))), put(screen(blue)), 1)], "singles": []}
open(os.path.join(c, "index.html"), "w").write('<script id="apex-data" type="application/json">' + json.dumps(data) + '</script>')
`, site, lint ? "1" : "0"]);
  return site;
}

test("review-digest: changed / new / same / gone per screen and cell, sheets, lint + diff feature-detect", () => {
  const site = fixture();
  const out = run([path.join(SCRIPTS, "site/review-digest.py"), "--all", "--site", site]);
  assert.match(out, /2026-12-18-aaaaaaaaaa: First snapshot/);
  const dir = path.join(site, "snapshots", "2026-12-18-bbbbbbbbbb", "digest");
  const d = JSON.parse(fs.readFileSync(path.join(dir, "digest.json"), "utf8"));
  assert.equal(d.previous, "2026-12-18-aaaaaaaaaa");
  const s = d.screens;
  assert.equal(s.settings.status, "changed");
  assert.equal(s.settings.cells["default/landscape"].status, "changed");
  assert.equal(s.settings.cells["bryce/landscape"].status, "same", "bryce image did not change");
  const c = s.settings.cells["default/landscape"];
  assert.ok(c.pct > 5 && c.pct < 20, `pct ${c.pct}`);
  assert.ok(c.bbox[0] > 0.6 && c.bbox[1] > 0.4, `bbox ${c.bbox}`);
  assert.match(c.url, /^https:\/\/brycejmurrin\.github\.io\/f1-game-ui-archive\/assets\/[0-9a-f]{64}\.webp$/);
  assert.match(c.prev_url, /assets\/[0-9a-f]{64}\.webp$/);
  assert.notEqual(c.hash, c.prev_hash);
  assert.equal(s.title.status, "same", "re-encoded identical pixels are not a change");
  assert.equal(s.title.cells["default/landscape"].prev_hash !== s.title.cells["default/landscape"].hash, true);
  assert.deepEqual(s.title.new_cells, ["bryce/portrait"]);
  assert.equal(s.garage.status, "new");
  assert.deepEqual(d.removed.screens, ["old-screen"]);
  assert.deepEqual(d.cells_not_captured, ["default/desktop", "bryce/desktop"], "an uncaptured cell is not reported as gone screens");
  assert.equal(d.cells["bryce/portrait"].new_cell, true);
  assert.equal(d.counts.changed_screens, 1, "unstable screens are counted apart");
  assert.equal(d.counts.unstable_changed_screens, 1);
  assert.equal(s.hud.status, "changed");
  assert.match(s.hud.unstable, /noise/);
  assert.equal(s.settings.unstable, undefined);
  assert.equal(d.counts.new_screens, 1);
  // lint + diff from other workers
  assert.equal(d.sources.lint, "lint/lint.json");
  assert.equal(s.settings.lint[0].rule, "overlap");
  assert.equal(d.sources.diff, "diff/diff.json");
  assert.equal(s.settings.diff[0].pct, 4.2);
  // sheets: changed first, then new; phone-width WebP
  const sheets = d.cells["default/landscape"].sheets;
  assert.equal(sheets.length, 1);
  assert.deepEqual(sheets[0].screens, ["settings", "hud", "garage"], "stable changes, then unstable, then new");
  const size = JSON.parse(run(["-c", "import sys,json; from PIL import Image; im=Image.open(sys.argv[1]); print(json.dumps([im.format, *im.size]))",
    path.join(dir, sheets[0].file)]));
  assert.deepEqual(size.slice(0, 2), ["WEBP", 1179], "change sheets are WebP (#129 W6)");
  assert.deepEqual([sheets[0].w, sheets[0].h], size.slice(1), "sheet entries carry their pixel size");
  assert.deepEqual(d.cells["bryce/landscape"].sheets.map((x) => x.screens), [["garage"]]);
  const md = fs.readFileSync(path.join(dir, "digest.md"), "utf8");
  assert.match(md, /1 of 4 screens changed vs 2026-12-18-aaaaaaaaaa \(\+1 unstable, likely 3D noise\); biggest: settings [\d.]+% \(default\/landscape\); 1 new screens; 1 screens gone; new cells bryce\/portrait; not captured this time: default\/desktop, bryce\/desktop\./);
  assert.match(md, /Lint: 1 findings/);
  assert.match(md, /Unstable screens .*: hud/);
  assert.match(md, /settings: button overlaps title/);
  const page = fs.readFileSync(path.join(dir, "index.html"), "utf8");
  assert.match(page, /sheets\/default-landscape-1\.webp/);
  // #129 W6: a lazy <img> without intrinsic size is 0x0 at load, inside the lazy margin, and downloads at once.
  for (const f of ["index.html", "all.html"]) {
    const imgs = fs.readFileSync(path.join(dir, f), "utf8").match(/<img [^>]*>/g) || [];
    assert.ok(imgs.length, `${f} has sheets`);
    for (const t of imgs) assert.match(t, /loading="lazy"[^>]* width="\d+" height="\d+"/, `${f}: ${t}`);
  }
  // --pages-only re-renders from digest.json; older entries without w/h take the size from the file.
  const dj = path.join(dir, "digest.json");
  const doc = JSON.parse(fs.readFileSync(dj, "utf8"));
  for (const c of Object.values(doc.cells)) for (const s of c.sheets) { delete s.w; delete s.h; }
  fs.writeFileSync(dj, JSON.stringify(doc));
  fs.writeFileSync(path.join(dir, "index.html"), "stale");
  run([path.join(ROOT, "scripts", "site", "review-digest.py"), path.dirname(dir), "--pages-only"]);
  assert.match(fs.readFileSync(path.join(dir, "index.html"), "utf8"), new RegExp(`width="${size[1]}" height="${size[2]}"`));
});

test("review-digest without lint/diff files says so; a re-run replaces digest/", () => {
  const site = fixture({ lint: false });
  const sid = path.join(site, "snapshots", "2026-12-18-bbbbbbbbbb");
  fs.mkdirSync(path.join(sid, "digest", "sheets"), { recursive: true });
  fs.writeFileSync(path.join(sid, "digest", "sheets", "stale.jpg"), "x");
  run([path.join(SCRIPTS, "site/review-digest.py"), sid]);
  const d = JSON.parse(fs.readFileSync(path.join(sid, "digest", "digest.json"), "utf8"));
  assert.deepEqual(d.sources, { lint: null, diff: null });
  assert.equal(d.screens.settings.lint, undefined);
  assert.ok(!fs.existsSync(path.join(sid, "digest", "sheets", "stale.jpg")));
  assert.match(fs.readFileSync(path.join(sid, "digest", "digest.md"), "utf8"), /no lint\.json/);
});

test("review-compare lists changes between two arbitrary snapshots and writes a side-by-side sheet", () => {
  const site = fixture();
  const out = fs.mkdtempSync(path.join(os.tmpdir(), "cmp-"));
  const txt = run([path.join(SCRIPTS, "agent/review-compare.py"), "2026-12-18-aaaaaaaaaa", "2026-12-18-bbbbbbbbbb", "--site", site, "--out", out]);
  assert.match(txt, /2 changed, 3 new, 2 gone/);
  assert.match(txt.split("\n")[1], /changed .*default\/landscape\s+settings$/, "stable change listed first");
  assert.match(txt.split("\n")[2], /changed .*default\/landscape\s+hud  \(unstable\)$/);
  assert.ok(fs.existsSync(path.join(out, "compare-1.jpg")));
  const js = JSON.parse(run([path.join(SCRIPTS, "agent/review-compare.py"), "2026-12-18-aaaaaaaaaa", "2026-12-18-bbbbbbbbbb",
    "--site", site, "--screen", "settings", "--json", "--out", out]));
  assert.deepEqual(js.map((r) => [r.cell, r.status]), [["default/landscape", "changed"], ["bryce/landscape", "same"]]);
  assert.match(js[0].url_a, /assets\/[0-9a-f]{64}\.webp$/);
});

test("review-crop cuts a fractional box at full resolution", () => {
  const site = fixture();
  const out = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "crop-")), "c.png");
  const txt = run([path.join(SCRIPTS, "agent/review-crop.py"), "2026-12-18-bbbbbbbbbb", "settings", "default/landscape",
    "--box", "0.5,0.5,1,1", "--out", out, "--site", site]);
  assert.match(txt, /426x197/);
  assert.ok(fs.existsSync(out));
});

test("landing page links a snapshot's digest only when it has one", () => {
  const site = fixture();
  run([path.join(SCRIPTS, "site/review-digest.py"), "2026-12-18-bbbbbbbbbb", "--site", site]);
  run([path.join(SCRIPTS, "site/build-archive-index.py"), "--site", site]);
  const html = fs.readFileSync(path.join(site, "index.html"), "utf8");
  assert.match(html, /snapshots\/2026-12-18-bbbbbbbbbb\/digest\//);
  assert.doesNotMatch(html, /snapshots\/2026-12-18-aaaaaaaaaa\/digest\//);
});

test("review-compare --digest: a candidate vs the newest snapshot gets the same digest files", () => {
  const site = fixture();
  const txt = run([path.join(SCRIPTS, "agent/review-compare.py"), "2026-12-18-bbbbbbbbbb", "idea-1", "--site", site, "--digest",
    "--out", fs.mkdtempSync(path.join(os.tmpdir(), "cand-"))]);
  assert.match(txt, /2026-12-18-bbbbbbbbbb -> idea-1: 1 changed, 0 new, 6 gone/);
  assert.match(txt, /changed .*default\/landscape\s+settings/);
  // without --out the digest lands in the candidate dir; review-digest.py on a candidate defaults to the newest snapshot
  const out = run([path.join(SCRIPTS, "site/review-digest.py"), "idea-1", "--site", site]);
  assert.match(out, /^idea-1: 1 of 1 screens changed vs 2026-12-18-bbbbbbbbbb; biggest: settings/);
  const d = JSON.parse(fs.readFileSync(path.join(site, "candidates", "idea-1", "digest", "digest.json"), "utf8"));
  assert.equal(d.kind, "candidate");
  assert.equal(d.pages, null);
  assert.equal(d.cells["default/landscape"].sheets[0].url, null, "no Pages URL for an unpublished candidate");
  assert.ok(fs.existsSync(path.join(site, "candidates", "idea-1", "digest", d.cells["default/landscape"].sheets[0].file)));
  assert.equal(d.screens.settings.cells["bryce/landscape"].status, "same");
});

test("review-digest: one diff pass — takes build-snapshot-diff's changes.json verdicts for the same baseline (#77)", () => {
  const site = fixture();
  const B = path.join(site, "snapshots", "2026-12-18-bbbbbbbbbb");
  const changes = (base) => ({ schema: "apex-ui-diff/1", snapshot: "2026-12-18-bbbbbbbbbb", base, max_pct: 0.1, rows: [
    { key: "settings|landscape|default", screen: "settings", form: "landscape", profile: "default", status: "changed",
      pct: 12.345, size: [852, 393], boxes: [[600, 200, 201, 181], [610, 210, 10, 10]] },
    // the diff's fringe filter calls hud noise "unstable": the digest still counts it, sorted apart
    { key: "hud|landscape|default", screen: "hud", form: "landscape", profile: "default", status: "unstable", pct: 40, size: [852, 393], boxes: [[0, 0, 852, 393]] },
    // a re-encode the diff measured as below its bound
    { key: "title|landscape|default", screen: "title", form: "landscape", profile: "default", status: "unchanged", pct: 0.01, size: [852, 393] },
  ] });
  fs.mkdirSync(path.join(B, "changes"));
  fs.writeFileSync(path.join(B, "changes", "changes.json"), JSON.stringify(changes("2026-12-18-aaaaaaaaaa")));
  run([path.join(SCRIPTS, "site/review-digest.py"), B]);
  const d = JSON.parse(fs.readFileSync(path.join(B, "digest", "digest.json"), "utf8"));
  const c = d.screens.settings.cells["default/landscape"];
  assert.equal(c.status, "changed");
  assert.equal(c.pct, 12.35, "pct from changes.json, not measured again");
  assert.deepEqual(c.bbox, [0.7042, 0.5089, 0.9401, 0.9695]);
  assert.equal(d.screens.hud.status, "changed");
  assert.ok(d.screens.hud.unstable);
  assert.equal(d.screens.title.cells["default/landscape"].status, "same");
  assert.equal(d.screens.title.cells["default/landscape"].pct, 0.01);
  assert.match(d.method.source, /changes\.json/);
  // changes.json against another baseline: ignored, the digest measures itself
  fs.writeFileSync(path.join(B, "changes", "changes.json"), JSON.stringify(changes("2026-12-17-cccccccccc")));
  run([path.join(SCRIPTS, "site/review-digest.py"), B]);
  const m = JSON.parse(fs.readFileSync(path.join(B, "digest", "digest.json"), "utf8"));
  assert.match(m.method.source, /measured here/);
  assert.notEqual(m.screens.settings.cells["default/landscape"].pct, 12.35);
});

test("#196: digest preserves v3 lint rows, cell context and count convention without changing legacy diff", () => {
  const site = fixture();
  const B = path.join(site, "snapshots", "2026-12-18-bbbbbbbbbb");
  const findings = [
    {rule: "clipped", sev: "error", status: "new", el: "#title", box: [1, 2, 3, 4], detail: "past right edge"},
    {rule: "contrast", sev: "warn", status: "still", el: "#subtitle", text: "PLAY", detail: "3:1", thumb: "crop.webp"},
  ];
  const v3 = {version: 3, counts: {error: 1, warn: 2, info: 1}, cells: [
    {screen: "title", profile: "default", form: "landscape", viewport: "phone-wide", findings},
    {screen: "title", profile: "bryce", form: "portrait", viewport: "phone-tall",
     findings: [{rule: "deepScroll", sev: "info", status: "unc", el: "#scroll", detail: "5 screens", children: 3}]},
    {screen: "settings", profile: "bryce", form: "landscape", viewport: "phone-wide", findings: []},
    {screen: "missing-screen", profile: "default", form: "desktop", viewport: "desktop",
     findings: [{rule: "contrast", sev: "warn", status: "still", el: "#missing", detail: "4:1"}]},
  ]};
  fs.writeFileSync(path.join(B, "lint", "lint.json"), JSON.stringify(v3));
  run([path.join(SCRIPTS, "site/review-digest.py"), B]);
  const dir = path.join(B, "digest");
  const d = JSON.parse(fs.readFileSync(path.join(dir, "digest.json"), "utf8"));
  assert.deepEqual(d.screens.title.lint, [
    ...findings.map(f => ({...f, screen: "title", profile: "default", form: "landscape", viewport: "phone-wide"})),
    {...v3.cells[1].findings[0], screen: "title", profile: "bryce", form: "portrait", viewport: "phone-tall"},
  ]);
  assert.equal(d.screens.settings.lint?.length || 0, 0, "empty cell makes no finding");
  assert.deepEqual(d.screens.settings.diff, [{pct: 4.2}]);
  assert.equal(Object.values(d.screens).flatMap(s => s.lint || []).length, 3);
  assert.deepEqual(d.unmatched_lint, {"missing-screen": [{...v3.cells[3].findings[0], screen: "missing-screen",
    profile: "default", form: "desktop", viewport: "desktop"}]});
  assert.equal(d.screens["missing-screen"], undefined, "lint does not fabricate a visual screen");
  const md = fs.readFileSync(path.join(dir, "digest.md"), "utf8");
  assert.match(md, /Lint: 4 findings .*1 error, 2 warning, 1 informational.*1 new error\/warning/);
  assert.match(md, /Lint rows without a matching screenshot screen: 1/);
  assert.match(md, /title.*default\/landscape.*clipped.*past right edge/);
  assert.match(md, /title.*bryce\/portrait.*deepScroll.*5 screens/);
});

test("#196: legacy flat and screen-keyed lint retain records, distinct from diff parsing", () => {
  const py = `
import importlib.util, json, sys
spec = importlib.util.spec_from_file_location("digest", sys.argv[1])
m = importlib.util.module_from_spec(spec); spec.loader.exec_module(m)
flat = [{"screenId": "settings__portrait", "message": "old"}]
keyed = {"findings": {"settings": [{"rule": "old", "detail": "keep"}]}}
diff = {"screens": {"settings": {"pct": 4.2}}}
print(json.dumps([m.lint_by_screen(flat), m.lint_by_screen(keyed), m.by_screen(diff)]))
`;
  const rows = JSON.parse(run(["-c", py, path.join(SCRIPTS, "site/review-digest.py")]));
  assert.deepEqual(rows, [
    {settings: [{screenId: "settings__portrait", message: "old"}]},
    {settings: [{rule: "old", detail: "keep"}]},
    {settings: [{pct: 4.2}]},
  ]);
});
