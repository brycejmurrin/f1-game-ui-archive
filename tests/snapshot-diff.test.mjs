// node --test tests/*.test.mjs — scripts/build-snapshot-diff.py on fixture images (needs python3 + Pillow + numpy).
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SCRIPTS = path.join(ROOT, "scripts");
const PYENV = { ...process.env, PYTHONDONTWRITEBYTECODE: "1" };
const HAS_PIL = spawnSync("python3", ["-c", "import PIL, numpy"], { env: PYENV }).status === 0;
const opts = { skip: !HAS_PIL && "needs python3 Pillow + numpy (pip install pillow numpy)" };

function py(code, args = []) {
  const prelude = `
import importlib.util, json, os, sys
import numpy as np
from PIL import Image
sys.path.insert(0, ${JSON.stringify(SCRIPTS)})
def load(name):
    spec = importlib.util.spec_from_file_location(name.replace("-", "_"), ${JSON.stringify(SCRIPTS)} + "/" + name + ".py")
    m = importlib.util.module_from_spec(spec); spec.loader.exec_module(m); return m
sd = load("build-snapshot-diff")
def canvas(w=200, h=120):
    a = np.full((h, w, 3), 40, np.uint8); a[10:20, 10:190] = 200  # a "header bar"
    return a
def img(a): return Image.fromarray(a)
`;
  const r = spawnSync("python3", ["-c", prelude + code, ...args], { encoding: "utf8", env: PYENV });
  assert.equal(r.status, 0, r.stderr);
  return JSON.parse(r.stdout);
}

test("identical images: 0 %, unchanged, no regions", opts, () => {
  const r = py(`
d = sd.diff_images(img(canvas()), img(canvas()))
print(json.dumps({k: d[k] for k in ("pct", "changed", "boxes", "resized")}))`);
  assert.deepEqual(r, { pct: 0, changed: false, boxes: [], resized: false });
});

test("anti-alias noise (1-px edge fringe + scattered pixels) stays under the threshold", opts, () => {
  const r = py(`
a, b = canvas(), canvas()
b[20, 10:190] = 110            # 1-px softer bottom edge of the bar (AA shift), diff 70 > 30
rng = np.random.default_rng(1)
ys, xs = rng.integers(30, 120, 20), rng.integers(0, 200, 20)
b[ys, xs] = 120                # isolated speckles
d = sd.diff_images(img(a), img(b))
print(json.dumps({"pct": d["pct"], "raw": d["raw_pct"], "changed": d["changed"], "boxes": d["boxes"]}))`);
  assert.ok(r.raw > 0.5, `raw diff should see the fringe (${r.raw})`);
  assert.equal(r.pct, 0, "fringe and speckles must not count");
  assert.equal(r.changed, false);
  assert.deepEqual(r.boxes, []);
});

test("a real change: percent, changed flag and exact bounding box", opts, () => {
  const r = py(`
a, b = canvas(), canvas()
b[60:90, 50:90] = (225, 6, 0)   # a new 40x30 red button
d = sd.diff_images(img(a), img(b))
print(json.dumps({"pct": d["pct"], "changed": d["changed"], "boxes": d["boxes"], "heat": list(d["heat"].size),
                  "red": list(d["heat"].getpixel((70, 75))), "grey": list(d["heat"].getpixel((5, 5)))}))`);
  assert.equal(r.pct, +(100 * 40 * 30 / (200 * 120)).toFixed(3));
  assert.equal(r.changed, true);
  assert.deepEqual(r.boxes, [[50, 60, 40, 30]]);
  assert.deepEqual(r.heat, [200, 120]);
  assert.deepEqual(r.red, [235, 40, 30], "changed pixels are red in the heatmap");
  assert.ok(r.grey[0] === r.grey[1] && r.grey[1] === r.grey[2], "unchanged pixels are grey");
});

test("regions: nearby glyphs merge into one box, far-apart changes stay separate, largest first", opts, () => {
  const r = py(`
a, b = canvas(), canvas()
b[40:46, 20:26] = 255; b[40:46, 34:40] = 255     # two glyphs 8 px apart -> one region
b[100:118, 150:190] = 255                         # far away, bigger
print(json.dumps(sd.diff_images(img(a), img(b))["boxes"]))`);
  assert.deepEqual(r, [[150, 100, 40, 18], [20, 40, 20, 6]]);
});

test("a size change always counts as changed", opts, () => {
  const r = py(`
d = sd.diff_images(img(canvas(200, 120)), img(canvas(200, 130)))
print(json.dumps({"changed": d["changed"], "resized": d["resized"], "size": d["size"]}))`);
  assert.deepEqual(r, { changed: true, resized: true, size: [200, 130] });
});

test("end to end: two snapshots -> changes page, heatmap in the store, compare link, landing link, pack keeps heatmap", opts, () => {
  const site = fs.mkdtempSync(path.join(os.tmpdir(), "snapdiff-"));
  const r = py(`
import io, hashlib, shutil
site = sys.argv[1]; store = os.path.join(site, "assets"); os.makedirs(store)
def put(a):
    buf = io.BytesIO(); Image.fromarray(a).save(buf, "WEBP", lossless=True)
    return sd.cas_put(store, buf.getvalue())
def snap(sid, day, imgs, web=False):
    d = os.path.join(site, "snapshots", sid); os.makedirs(os.path.join(d, "compare"))
    json.dump({"snapshot_id": sid, "short_sha": sid[-10:], "commit_date_utc": day}, open(os.path.join(d, "meta.json"), "w"))
    pairs = []
    for screen, (da, ba) in imgs.items():
        src = {}
        for prof, a in (("default", da), ("bryce", ba)):
            name = put(a)
            if web:  # a manual snapshot keeps its images in compare/web/ until --pack-site
                os.makedirs(os.path.join(d, "compare", "web"), exist_ok=True)
                shutil.move(os.path.join(store, name), os.path.join(d, "compare", "web", prof + "-" + screen + ".webp"))
                src[prof] = "web/" + prof + "-" + screen + ".webp"
            else:
                src[prof] = "../../../assets/" + name
        pairs.append({"id": screen + "__landscape", "screen": screen, "label": screen.title(), "area": "Menus",
                      "viewport": "landscape", "src": src})
    data = json.dumps({"pairs": pairs, "singles": []})
    open(os.path.join(d, "compare", "index.html"), "w").write(
        '<header class="top">\\n  <div class="sub" id="sub"></div>\\n</header><script type="application/json" id="apex-data">' + data + '</script>')
base, moved, hud = canvas(), canvas(), canvas()
moved[60:90, 50:90] = (225, 6, 0)
hud2 = hud.copy(); hud2[30:100, 30:170] = 255
snap("2026-12-17-aaaaaaaaaa", "2026-12-17T00:00:00Z", {"title": (base, base), "settings": (base, base), "hud": (hud, hud), "gone": (base, base)}, web=True)
snap("2026-12-18-bbbbbbbbbb", "2026-12-18T00:00:00Z", {"title": (moved, base), "settings": (base, base), "hud": (hud2, hud), "fresh": (base, base)})
out = {}
for _ in range(2):  # second run reuses changes.json and must not duplicate the compare link
    r = __import__("subprocess").run([sys.executable, ${JSON.stringify(SCRIPTS)} + "/build-snapshot-diff.py", "--site", site,
        "--manifest", "/nonexistent", "--config", ${JSON.stringify(path.join(ROOT, "config", "capture.json"))}], capture_output=True, text=True)
    assert r.returncode == 0, r.stderr
ch = json.load(open(os.path.join(site, "snapshots/2026-12-18-bbbbbbbbbb/changes/changes.json")))
st = {row["key"]: row["status"] for row in ch["rows"]}
changed = [row for row in ch["rows"] if row["status"] == "changed"]
html = open(os.path.join(site, "snapshots/2026-12-18-bbbbbbbbbb/changes/index.html")).read()
comp = open(os.path.join(site, "snapshots/2026-12-18-bbbbbbbbbb/compare/index.html")).read()
heat = changed[0]["heat"].split("/")[-1]
idx = load("build-archive-index"); snaps = idx.load_snapshots(__import__("pathlib").Path(site) / "snapshots")
landing = idx.build_index(snaps)
pack = load("build-compare-site"); pack.pack_site(site, 40, 900)
print(json.dumps({"status": st, "counts": ch["counts"], "base": ch["base"], "first": changed[0]["key"],
  "before_in_store": os.path.isfile(os.path.join(store, changed[0]["before"].split("/")[-1])),
  "heat_kept_after_pack": os.path.isfile(os.path.join(store, heat)),
  "page_has_data": 'id="diff-data"' in html, "links": comp.count("<!--snapshot-diff-->"),
  "old_has_changes": os.path.exists(os.path.join(site, "snapshots/2026-12-17-aaaaaaaaaa/changes")),
  "landing": "./snapshots/2026-12-18-bbbbbbbbbb/changes/" in landing and "What changed (1 changed cell)" in landing}))
`, [site]);
  assert.deepEqual(r.status, {
    "fresh|landscape|bryce": "added", "fresh|landscape|default": "added",
    "gone|landscape|bryce": "removed", "gone|landscape|default": "removed",
    "hud|landscape|bryce": "unchanged", "hud|landscape|default": "unstable",
    "settings|landscape|bryce": "unchanged", "settings|landscape|default": "unchanged",
    "title|landscape|bryce": "unchanged", "title|landscape|default": "changed",
  });
  assert.deepEqual(r.counts, { changed: 1, unchanged: 4, added: 2, removed: 2, unstable: 1 });
  assert.equal(r.base, "2026-12-17-aaaaaaaaaa");
  assert.equal(r.first, "title|landscape|default");
  assert.ok(r.before_in_store, "a manual snapshot's compare/web image is copied into the store");
  assert.ok(r.heat_kept_after_pack, "--pack-site must not garbage-collect heatmaps");
  assert.ok(r.page_has_data);
  assert.equal(r.links, 1, "compare page gets exactly one 'what changed' link");
  assert.equal(r.old_has_changes, false, "the oldest snapshot has nothing to compare with");
  assert.ok(r.landing, "landing page links the changes page with its count");
});
