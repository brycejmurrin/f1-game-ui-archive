// Every place that names the archive's forms agrees with config/capture.json (the iPad forms, #77).
// A form added to the config cells but missed in one builder would ship a gallery, manifest or helper
// that silently drops its cells; this test names the file instead.
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { forms as cfgForms, buildMatrix, formProfiles, hudProfiles } from "../scripts/capture/batches.mjs";
import { partName } from "../scripts/publish/merge.mjs";
import { planHud } from "../scripts/capture/hud.mjs";
import { seedForms } from "../scripts/capture/shot-times.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (p) => fs.readFileSync(path.join(ROOT, p), "utf8");
const cfg = JSON.parse(read("config/capture.json"));
const FORMS = cfgForms(cfg);
const IPAD = ["ipadportrait", "ipadlandscape"];
const sorted = (xs) => [...xs].sort();

test("config: 5 forms x 2 profiles = 10 pair cells (+ light on portrait, desktop), the iPad ones on f1-game's ios-ipad-* (bryce via `like`)", () => {
  assert.deepEqual(sorted(FORMS), sorted(["portrait", "landscape", "desktop", ...IPAD]));
  assert.equal(cfg.cells.filter((c) => c.profile !== "light").length, 10);
  assert.deepEqual(cfg.cells.filter((c) => c.profile === "light").map((c) => c.form), ["portrait", "desktop"]);
  for (const f of FORMS) assert.deepEqual(sorted(formProfiles(cfg)[f]), ["bryce", "default"], f);
  const vp = Object.fromEntries(cfg.cells.map((c) => [`${c.profile}/${c.form}`, c.viewport]));
  assert.equal(vp["default/ipadportrait"], "ios-ipad-portrait");
  assert.equal(vp["default/ipadlandscape"], "ios-ipad-landscape");
  const extra = Object.fromEntries(cfg.extra_viewports.map((v) => [v.name, v]));
  assert.equal(extra[vp["bryce/ipadportrait"]].like, "ios-ipad-portrait");
  assert.equal(extra[vp["bryce/ipadlandscape"]].like, "ios-ipad-landscape");
  for (const f of IPAD) assert.equal(extra[vp[`bryce/${f}`]].mark.bryce, "standalone", "his live settings export, as bryce/desktop");
  // merge.mjs part names are <form>-<batch>: a form name with '-' would be split wrongly
  for (const f of FORMS) {
    assert.doesNotMatch(f, /-/, f);
    assert.equal(partName(`parts/capture-part-${f}-b3`).form, f);
    assert.equal(partName(`parts/capture-part-${f}-hud-bryce`).form, f);
  }
});

test("HUD: every iPad form has a hud-mock run per profile on the matching ios-ipad-* device", () => {
  const hp = hudProfiles(cfg);
  for (const f of IPAD) assert.deepEqual(sorted(hp[f]), ["bryce", "default"], f);
  assert.deepEqual(hp.portrait, [], "phone portrait: no hud-mock layout");
  const runs = planHud(cfg.hud, { forms: IPAD });
  for (const r of runs) assert.deepEqual(sorted(r.cells.map((c) => c.device)), ["ios-ipad-landscape", "ios-ipad-portrait"]);
  assert.equal(planHud(cfg.hud, {}).flatMap((r) => r.expect).length, 8 * cfg.hud.sets.length * cfg.hud.cams.length);
});

test("planner: the iPad forms get their own batches and HUD jobs, costed from seed_forms until measured", () => {
  const seeds = cfg.batch.seed_forms;
  assert.equal(seeds.ipadlandscape.from, "landscape");
  assert.equal(seeds.ipadportrait.from, "portrait");
  const measured = { landscape: { a: 10, b: 40 }, portrait: { a: 20, b: 30 }, desktop: { a: 5, b: 50 } };
  const seeded = seedForms(measured, seeds);
  assert.deepEqual(seeded.ipadlandscape, { a: 10 * seeds.ipadlandscape.scale, b: 40 * seeds.ipadlandscape.scale });
  // a measured iPad record wins over the seed
  assert.equal(seedForms({ ...measured, ipadportrait: { a: 99 } }, seeds).ipadportrait.a, 99);
  const shoot = ["a", "b", "c", "d"];
  const m = buildMatrix({ shoot, hud: true, forms: FORMS, size: 2, seconds: { a: 20, b: 50, c: 5, d: 5 }, formSeconds: seeded,
    hudProfiles: hudProfiles(cfg), budget: 30, target: 30, overhead: 10 });
  for (const f of IPAD) {
    const jobs = m.matrix.include.filter((j) => j.form === f);
    assert.ok(jobs.some((j) => /^b\d+$/.test(j.batch)), `${f} has gallery batches`);
    assert.deepEqual(sorted(jobs.filter((j) => j.batch.startsWith("hud-")).map((j) => j.batch)), ["hud-bryce", "hud-default"]);
    const shot = new Set(jobs.filter((j) => /^b\d+$/.test(j.batch)).flatMap((j) => j.screens.split(",")));
    assert.deepEqual(sorted(shot), shoot, `${f}'s batches cover the whole selection`);
  }
  assert.equal(m.balance, "time");
});

test("f1-game #15708 A6: screen_meta's per-profile window is the one config/capture.json shoots", () => {
  const py = spawnSync("python3", ["-c", `
import sys, json; sys.path.insert(0, ${JSON.stringify(path.join(ROOT, "scripts/site"))})
import screen_meta as m
print(json.dumps({"own": [[p, f, *s] for (p, f), s in m.PROFILE_SIZE.items()], "desc": m.form_desc("desktop")}))`],
  { encoding: "utf8", env: { ...process.env, PYTHONDONTWRITEBYTECODE: "1" } });
  assert.equal(py.status, 0, py.stderr);
  const { own, desc } = JSON.parse(py.stdout), cfg = JSON.parse(read("config/capture.json"));
  for (const [profile, form, width, height] of own) {
    const { viewport } = cfg.cells.find((c) => c.profile === profile && c.form === form);
    assert.deepEqual(cfg.extra_viewports.find((v) => v.name === viewport).context.viewport, { width, height }, `${profile}/${form}`);
    assert.deepEqual(cfg.hud.cells.find((c) => c.profile === profile && c.form === form).viewport, { width, height }, `hud ${profile}/${form}`);
  }
  assert.equal(desc, "Desktop 1280x800 @1x (Bryce 1728x1117)");
});

test("every hardcoded forms list names exactly the config's forms", () => {
  const py = spawnSync("python3", ["-c", `
import sys, json; sys.path.insert(0, ${JSON.stringify(path.join(ROOT, "scripts/site"))})
import screen_meta, importlib.util as u
def load(n):
    s = u.spec_from_file_location(n.replace("-", "_"), __import__("glob").glob(${JSON.stringify(path.join(ROOT, "scripts"))} + "/*/" + n + ".py")[0])
    m = u.module_from_spec(s); s.loader.exec_module(m); return m
out = {"screen_meta": screen_meta.FORMS, "labels": sorted(screen_meta.FORM_LABEL), "sizes": sorted(screen_meta.FORM_SIZE),
       "dpr": sorted(screen_meta.FORM_DPR)}
for n, attr in [("gallery", "FORMS"), ("agent_manifest", "FORMS"), ("review_lib", "VIEWPORTS"), ("screen_history", "VIEWPORTS"),
                ("build-compare-site", "VPS"), ("build-flow-map", "VPS"), ("flag-screen", "FORMS")]:
    out[n] = list(getattr(load(n), attr))
d = load("review-digest"); out["digest_cols"] = sorted(d.ALL_COLS); out["digest_per_sheet"] = sorted(d.ALL_PER_SHEET)
out["archive_index"] = [k[:-len("_pairs")] for k, _ in load("build-archive-index").VIEWPORT_KEYS]
out["manifest_cells"] = sorted({c.split("/")[1] for c in load("agent_manifest").CELL_KEYS})
print(json.dumps(out))`], { encoding: "utf8", env: { ...process.env, PYTHONDONTWRITEBYTECODE: "1" } });
  assert.equal(py.status, 0, py.stderr);
  for (const [where, list] of Object.entries(JSON.parse(py.stdout))) assert.deepEqual(sorted(list), sorted(FORMS), where);

  const jsList = (file, re) => {
    const m = re.exec(read(file));
    assert.ok(m, `${file}: no match for ${re}`);
    return [...m[1].matchAll(/"([a-z]+)"/g)].map((x) => x[1]);
  };
  const jsKeys = (file, re) => {
    const m = re.exec(read(file));
    assert.ok(m, `${file}: no match for ${re}`);
    return [...m[1].matchAll(/([a-z]+):/g)].map((x) => x[1]);
  };
  const lists = {
    "site/gallery/gallery-core.mjs FORMS": jsList("site/gallery/gallery-core.mjs", /export const FORMS = \[([^\]]*)\]/),
    "site/review/review-core.mjs FORMS": jsList("site/review/review-core.mjs", /export const FORMS = \[([^\]]*)\]/),
    "site/latest/apex-shot.mjs FORMS": jsList("site/latest/apex-shot.mjs", /const FORMS = \[([^\]]*)\]/),
    "scripts/capture/detect-ui-changes.mjs VP_PREF": jsList("scripts/capture/detect-ui-changes.mjs", /const VP_PREF = \[([^\]]*)\]/),
    "compare page VPS fallback": jsList("scripts/site/build-compare-site.py", /var VPS = DATA\.viewports \|\| \[([^\]]*)\]/),
    "site/gallery/gallery.mjs FORM_LABEL": jsKeys("site/gallery/gallery.mjs", /const FORM_LABEL = \{([^}]*)\}/),
    "site/gallery/gallery.mjs FORM_SHORT": jsKeys("site/gallery/gallery.mjs", /const FORM_SHORT = \{([^}]*)\}/),
    "site/gallery/gallery.mjs ASPECT": jsKeys("site/gallery/gallery.mjs", /const ASPECT = \{([^}]*)\}/),
    "publish.py <form>_pairs": [...read("scripts/publish/publish.py").matchAll(/"([a-z]+)_pairs": byvp\.get/g)].map((x) => x[1]),
  };
  for (const [where, list] of Object.entries(lists)) assert.deepEqual(sorted(list), sorted(FORMS), where);
});

test("review page: iPad chips read 'iPad portrait' / 'iPad landscape' and sort after the phone and desktop forms", async () => {
  const C = await import("../site/review/review-core.mjs");
  assert.equal(C.formLabel("ipadportrait"), "iPad portrait");
  assert.equal(C.formLabel("ipadlandscape"), "iPad landscape");
  assert.deepEqual(C.formsOf([{ form: "ipadportrait" }, { form: "desktop" }, { form: "ipadlandscape" }, { form: "landscape" }]),
    ["landscape", "desktop", "ipadlandscape", "ipadportrait"]);
});
