// node --test tests/*.test.mjs — #74 leftovers: near-duplicate screens (config/screen-aliases.json), all-screens
// contact sheets (review-digest.py all.html), by-design n/a cells (scripts/site/screen_meta.py) in the digest, the
// agent manifest and the gallery. Spawns python3 with Pillow + numpy.
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import * as C from "../site/gallery/gallery-core.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SCRIPTS = path.join(ROOT, "scripts");
const SID = "2026-12-19-cccccccccc";
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "s74-cfg-"));
const ALIASES = path.join(TMP, "aliases.json");
const EXTRA = path.join(TMP, "extra.json");
const CAPCFG = path.join(TMP, "capture.json");
fs.writeFileSync(ALIASES, JSON.stringify({ aliases: {
  copycat: { of: "lighting", kind: "alias", why: "same route" },
  pause2: { of: "pause", kind: "variant", why: "no race card" },
  self: { of: "self" } } }));
fs.writeFileSync(EXTRA, JSON.stringify({ screens: [{ id: "phonepad", only: "touch" }, { id: "steerphone", only: "fine" }] }));
fs.writeFileSync(CAPCFG, JSON.stringify({ unstable: {} }));
const ENV = { ...process.env, PYTHONDONTWRITEBYTECODE: "1", APEX_SCREEN_ALIASES: ALIASES, APEX_EXTRA_SCREENS: EXTRA, REVIEW_CAPTURE_CONFIG: CAPCFG };

function run(args) {
  const r = spawnSync("python3", args, { encoding: "utf8", env: ENV });
  assert.equal(r.status, 0, r.stderr + r.stdout);
  return r.stdout;
}

/** One snapshot: lighting + copycat (same pixels, re-encoded), pause + pause2 (a box differs), other screens
 * distinct; hudmock-shipped-tv only in landscape/desktop, phonepad only on phones, steerphone only on desktop. */
function fixture() {
  const site = fs.mkdtempSync(path.join(os.tmpdir(), "s74-site-"));
  run(["-c", `
import hashlib, io, json, os, sys
from PIL import Image, ImageDraw
site, sid = sys.argv[1], sys.argv[2]
store = os.path.join(site, "assets"); os.makedirs(store)
def put(im, q=80):
    b = io.BytesIO(); im.save(b, "WEBP", quality=q); b = b.getvalue()
    n = hashlib.sha256(b).hexdigest() + ".webp"
    open(os.path.join(store, n), "wb").write(b); return "../../../assets/" + n
SIZE = {"portrait": (393, 852), "landscape": (852, 393), "desktop": (1280, 800)}
def screen(seed, vp, box=False):
    w, h = SIZE[vp]
    im = Image.new("RGB", (w, h), (seed * 37 % 255, seed * 71 % 255, seed * 13 % 255))
    d = ImageDraw.Draw(im); d.rectangle([w // 10, h // 10, w // 2, h // 3], fill=(250, 250, 250))
    d.rectangle([w // 2, h // 2, w - 20, h - 20], fill=((seed * 91) % 255, 30, 200))
    if box: d.rectangle([20, h - 120, 160, h - 20], fill=(255, 0, 0))
    return im
pairs, order = [], 0
def add(scr, seed, vps=("portrait", "landscape", "desktop"), box=False, q=80):
    global order; order += 1
    for vp in vps:
        pairs.append({"screen": scr, "label": scr.title(), "area": "Main", "viewport": vp, "order": order,
                      "img": {"default": put(screen(seed, vp, box), q), "bryce": put(screen(seed, vp, box), q)}})
add("title", 1); add("lighting", 2); add("copycat", 2, q=95); add("pause", 3); add("pause2", 3, box=True)
add("settings", 4); add("hudmock-shipped-tv", 5, ("landscape", "desktop"))
add("phonepad", 6, ("portrait", "landscape")); add("steerphone", 7, ("desktop",))
d = os.path.join(site, "snapshots", sid); os.makedirs(os.path.join(d, "compare"))
json.dump({"snapshot_id": sid, "sha": "c" * 40, "short_sha": "cccccccccc", "commit_date_utc": "2026-12-19T01:00:00Z",
           "captured_at_pt": "x", "compare": {"path": "compare/"}}, open(os.path.join(d, "meta.json"), "w"))
open(os.path.join(d, "compare", "index.html"), "w").write(
    '<html><script id="apex-data" type="application/json">' + json.dumps({"pairs": pairs, "singles": []}) + '</script></html>')
`, site, SID]);
  return site;
}

const readJSON = (p) => JSON.parse(fs.readFileSync(p, "utf8"));

test("digest: all-screens WebP sheets, aliases measured, duplicates scan, n/a cells; --extras-only keeps the rest", () => {
  const site = fixture();
  const snap = path.join(site, "snapshots", SID);
  run([path.join(SCRIPTS, "site/review-digest.py"), snap, "--site", site]);
  const dir = path.join(snap, "digest");
  const d = readJSON(path.join(dir, "digest.json"));
  // every screen of every cell is on the all-screens sheets
  assert.deepEqual(Object.keys(d.all_sheets), ["default/portrait", "bryce/portrait", "default/landscape", "bryce/landscape", "default/desktop", "bryce/desktop"]);
  assert.deepEqual(d.all_sheets["default/landscape"].sheets.flatMap((s) => s.screens),
    ["title", "lighting", "copycat", "pause", "pause2", "settings", "hudmock-shipped-tv", "phonepad"]);
  for (const v of Object.values(d.all_sheets)) {
    for (const s of v.sheets) {
      assert.match(s.file, /^sheets\/all-.+-\d+\.webp$/);
      const [fmt, w] = JSON.parse(run(["-c", "import sys,json; from PIL import Image; im=Image.open(sys.argv[1]); print(json.dumps([im.format, im.size[0]]))", path.join(dir, s.file)]));
      assert.deepEqual([fmt, w], ["WEBP", 1179]);
      assert.ok(fs.statSync(path.join(dir, s.file)).size < 400_000, "small sheet");
      assert.match(s.url, new RegExp(`snapshots/${SID}/digest/sheets/all-`));
    }
  }
  // declared pairs, measured per cell; an alias pointing at itself is ignored
  assert.deepEqual(Object.keys(d.aliases).sort(), ["copycat", "pause2"]);
  assert.equal(d.aliases.copycat.kind, "alias");
  assert.ok(d.aliases.copycat.max_pct < 0.5, `copycat ${d.aliases.copycat.max_pct}`);
  assert.ok(d.aliases.pause2.min_pct > 0.5, "variant differs");
  assert.equal(Object.keys(d.aliases.copycat.cells).length, 6);
  assert.equal(d.screens.copycat.duplicate_of, "lighting");
  assert.equal(d.screens.pause2.alias_kind, "variant");
  // the scan finds the identical-looking pair, and flags it as declared
  const sus = d.suspected_duplicates.find((x) => x.screens.join() === "copycat,lighting");
  assert.ok(sus && sus.declared && sus.cells.length === 6, JSON.stringify(d.suspected_duplicates));
  assert.ok(!d.suspected_duplicates.some((x) => x.screens.includes("settings")), "distinct screens are not flagged");
  // by-design n/a cells
  const na = Object.fromEntries(d.not_applicable.flatMap((x) => Object.entries(x.screens).map(([s, c]) => [s, [c, x.reason]])));
  assert.deepEqual(na["hudmock-shipped-tv"][0], ["default/portrait", "bryce/portrait"]);
  assert.match(na["hudmock-shipped-tv"][1], /hud-mock.*no portrait layout/);
  assert.deepEqual(na.phonepad[0], ["default/desktop", "bryce/desktop"]);
  assert.match(na.phonepad[1], /touch/);
  assert.equal(na.steerphone[0].length, 8, "every touch cell: phones and iPads");
  assert.ok(na.steerphone[0].includes("bryce/ipadlandscape"));
  assert.ok(!na.phonepad[0].some((c) => c.includes("ipad")), "phonepad exists on iPads (touch)");
  // pages
  const all = fs.readFileSync(path.join(dir, "all.html"), "utf8");
  assert.match(all, /name="viewport"/);
  assert.match(all, /sheets\/all-bryce-landscape-1\.webp/);
  assert.match(all, /copycat is an alias of lighting/);
  assert.match(all, /no portrait layout/);
  assert.match(fs.readFileSync(path.join(dir, "index.html"), "utf8"), /href="all\.html"/);
  assert.match(fs.readFileSync(path.join(dir, "digest.md"), "utf8"), /pause2 is a variant of pause/);

  // --extras-only: keeps the comparison fields, refreshes the extras, drops stale all-* sheets
  const dg = readJSON(path.join(dir, "digest.json"));
  dg.previous = "2026-12-18-pruned0000"; dg.counts.changed_screens = 7; dg.screens.title.cells["default/portrait"].status = "changed";
  fs.writeFileSync(path.join(dir, "digest.json"), JSON.stringify(dg));
  fs.writeFileSync(path.join(dir, "sheets", "all-stale-9.webp"), "x");
  run([path.join(SCRIPTS, "site/review-digest.py"), snap, "--site", site, "--extras-only"]);
  const d2 = readJSON(path.join(dir, "digest.json"));
  assert.equal(d2.previous, "2026-12-18-pruned0000");
  assert.equal(d2.counts.changed_screens, 7);
  assert.ok(!fs.existsSync(path.join(dir, "sheets", "all-stale-9.webp")));
  assert.equal(Object.keys(d2).at(-1), "screens");
  assert.deepEqual(Object.keys(d2.aliases).sort(), ["copycat", "pause2"]);
});

test("agent manifest + gallery: duplicate_of / aliases / not_applicable, badges, n/a notes and the sheets link", () => {
  const site = fixture();
  run([path.join(SCRIPTS, "site/review-digest.py"), path.join(site, "snapshots", SID), "--site", site]);
  run([path.join(SCRIPTS, "site/build-archive-index.py"), "--site", site]);
  const m = readJSON(path.join(site, "latest", "index.json"));
  const by = Object.fromEntries([...m.screens, ...m.hud].map((s) => [s.id, s]));
  assert.equal(by.copycat.duplicate_of, "lighting");
  assert.equal(by.copycat.alias_kind, "alias");
  assert.equal(by.copycat.alias_note, "same route");
  assert.equal(Object.keys(by.copycat.alias_pct).length, 6);
  assert.deepEqual(by.lighting.aliases, ["copycat"]);
  assert.equal(by.title.duplicate_of, null);
  assert.deepEqual(by.title.not_applicable, {});
  assert.deepEqual(Object.keys(by["hudmock-shipped-tv"].not_applicable), ["default/portrait", "bryce/portrait"]);
  // + the light profile's cells: phonepad is not in config profiles.light.screens (#129 W12)
  assert.deepEqual(Object.keys(by.phonepad.not_applicable), ["default/desktop", "bryce/desktop", "light/portrait", "light/desktop"]);
  assert.ok(!m.not_captured.some((x) => ["phonepad", "steerphone"].includes(x.id)), "n/a cells are not 'not captured'");
  assert.equal(m.aliases.pause2.of, "pause");
  assert.match(m.all_screens_url, new RegExp(`snapshots/${SID}/digest/all\\.html$`));

  const html = fs.readFileSync(path.join(site, "latest", "gallery", "index.html"), "utf8");
  const D = JSON.parse(html.match(/<script id="gallery-data" type="application\/json">(.*?)<\/script>/s)[1]);
  assert.match(html, new RegExp(`id="sheets" href="\\.\\./\\.\\./snapshots/${SID}/digest/all\\.html"`));
  assert.ok(fs.existsSync(path.join(site, "snapshots", SID, "digest", "all.html")));
  const g = Object.fromEntries(D.screens.map((s) => [s.id, s]));
  assert.deepEqual(C.aliasBadge(g.copycat), { text: "alias of lighting", title: "same route", kind: "alias" });
  assert.equal(C.aliasBadge(g.pause2).text, "variant of pause");
  assert.equal(C.aliasBadge(g.title), null);
  assert.deepEqual(g.lighting.kids, ["copycat"]);
  assert.match(g["hudmock-shipped-tv"].na.portrait, /no portrait layout/);
  const portrait = C.naNotes(D, "portrait");
  assert.deepEqual(portrait.flatMap((n) => n.screens.map((s) => s.id)).sort(), ["hudmock-shipped-tv", "steerphone"]);
  assert.deepEqual(C.naNotes(D, "desktop").flatMap((n) => n.screens.map((s) => s.id)), ["phonepad"]);
  const landing = fs.readFileSync(path.join(site, "index.html"), "utf8");
  assert.match(landing, new RegExp(`href="\\./snapshots/${SID}/digest/all\\.html">All screens \\(sheets\\)`));
});

test("real config: the #74 near-duplicates are declared; the live site has the all-screens page", () => {
  const al = readJSON(path.join(ROOT, "config", "screen-aliases.json")).aliases;
  assert.deepEqual(Object.fromEntries(Object.entries(al).map(([k, v]) => [k, [v.of, v.kind]])),
    { photocontrols: ["lightingtunerfly", "alias"], hudpause: ["pause", "variant"], resultsseason: ["results", "variant"],
      datahub: ["dataschedule", "alias"], "cameratuner-tcam": ["cameratuner-cockpit", "variant"] });
  // every declared pair names two different screens, none chained (an alias of an alias)
  for (const [k, v] of Object.entries(al)) {
    assert.notEqual(k, v.of, k);
    assert.ok(!(v.of in al), `${k} -> ${v.of} is itself an alias`);
    assert.ok(v.why && v.why.length > 20, `${k} explains why`);
  }
  const snaps = fs.readdirSync(path.join(ROOT, "site", "snapshots")).filter((s) => /^\d{4}-/.test(s)).sort();
  const dg = path.join(ROOT, "site", "snapshots", snaps.at(-1), "digest");
  if (!fs.existsSync(path.join(dg, "digest.json"))) return;
  const d = readJSON(path.join(dg, "digest.json"));
  if (!d.all_sheets) return; // a snapshot published before this change
  for (const v of Object.values(d.all_sheets)) for (const s of v.sheets) assert.ok(fs.existsSync(path.join(dg, s.file)), s.file);
  assert.ok(fs.existsSync(path.join(dg, "all.html")));
});
