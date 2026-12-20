// The light-theme profile (#129 W12): config/capture.json profiles.light, a lane profile shot on a curated subset of
// screens in portrait + desktop (profiles.mjs, hook.mjs theme, capture.mjs --lane, batches.mjs, merge.mjs, publish side).
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { profilesOf, laneProfiles, profileWants, splitCells, laneScreens, formLaneProfiles, laneKey, PAIR } from "../scripts/capture/profiles.mjs";
import { wrapContextOptions, contextTheme, seedTheme, THEME_KEY } from "../scripts/capture/hook.mjs";
import { buildMatrix, formItems, formProfiles } from "../scripts/capture/batches.mjs";
import { heavyRule, parseHeavy } from "../scripts/capture/heavy.mjs";
import { shotClock } from "../scripts/capture/shot-times.mjs";
import { unshot, laneWanted } from "../scripts/publish/merge.mjs";
import { selectScreens, parseArgs } from "../scripts/capture/capture.mjs";
import * as G from "../site/gallery/gallery-core.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const CFG = JSON.parse(fs.readFileSync(path.join(ROOT, "config/capture.json"), "utf8"));
const LIGHT = CFG.profiles.light;

test("config: light is a lane profile with the light theme, on portrait + desktop, never a heavy screen", () => {
  assert.deepEqual(Object.keys(profilesOf(CFG)), ["default", "bryce", "light"]);
  assert.deepEqual(laneProfiles(CFG), ["light"]);
  assert.equal(LIGHT.theme, "light");
  const cells = CFG.cells.filter((c) => c.profile === "light");
  assert.deepEqual(cells.map((c) => c.form), ["portrait", "desktop"]);
  const ev = Object.fromEntries(CFG.extra_viewports.map((v) => [v.name, v]));
  for (const c of cells) assert.equal(ev[c.viewport].context.archiveTheme, "light", c.viewport);
  assert.equal(ev["archive-light-portrait"].like, "ios-iphone-portrait", "the default portrait cell's device");
  assert.equal(ev["archive-light-desktop-1280x800"].like, "desktop-1280x800");
  const heavy = heavyRule(CFG);
  for (const s of LIGHT.screens) assert.equal(heavy(s), false, `${s} is heavy: the light profile shoots menus only`);
  assert.ok(!LIGHT.screens.some((s) => s.startsWith("hud")), "no race HUD");
  assert.ok(!(CFG.hud.cells || []).some((c) => c.profile === "light"), "no hud-mock light run");
  // light is never a heavy-lane profile of a form (the heavy lane shoots the pair only)
  for (const [f, ps] of Object.entries(formProfiles(CFG))) assert.deepEqual(ps.sort(), ["bryce", "default"], f);
  assert.ok(profileWants(CFG, "light", "settings") && !profileWants(CFG, "light", "garage") && profileWants(CFG, "default", "garage"));
  assert.ok(profileWants({ profiles: { x: { lane: true, screens: ["data*"] } } }, "x", "datahub"), "prefix*");
  assert.deepEqual(Object.keys(profilesOf({})), PAIR, "no profiles block: the pair");
});

test("hook: context.archiveTheme becomes colorScheme (over the gallery's dark) and is never passed to Playwright", () => {
  const c = { reducedMotion: true, timezoneId: "UTC" };
  const o = wrapContextOptions(c, { viewport: { width: 1, height: 2 }, colorScheme: "dark", archiveTheme: "light" });
  assert.equal(o.colorScheme, "light");
  assert.equal("archiveTheme" in o, false);
  assert.equal(o.reducedMotion, "reduce");
  assert.equal(contextTheme({ archiveTheme: "light" }), "light");
  assert.equal(contextTheme({ colorScheme: "dark" }), null);
  assert.equal(contextTheme({ archiveTheme: "x;y" }), null, "only a bare theme name");
  const plain = wrapContextOptions(c, { colorScheme: "dark" });
  assert.equal(plain.colorScheme, "dark", "other cells keep what layout-audit asked for");
  // seedTheme writes what f1-game's GameStore reads: apex26.uiTheme, JSON-encoded
  const store = new Map();
  globalThis.localStorage = { setItem: (k, v) => store.set(k, v) };
  try { seedTheme({ key: THEME_KEY, theme: "light" }); } finally { delete globalThis.localStorage; }
  assert.deepEqual([...store], [["apex26.uiTheme", "\"light\""]]);
});

test("capture.mjs: lane cells leave the gallery; --lane tokens, else the job's screens the profile wants; heavy never", () => {
  const cells = CFG.cells.filter((c) => c.form === "portrait");
  const sp = splitCells(CFG, cells);
  assert.deepEqual(sp.gallery.map((c) => c.profile), ["default", "bryce"]);
  assert.deepEqual(sp.lane.map((c) => c.viewport), ["archive-light-portrait"]);
  const heavy = heavyRule(CFG);
  const def = laneScreens(CFG, sp.lane, { screens: ["title", "garage", "watch", "settings"], heavy });
  assert.deepEqual(def, [{ viewport: "archive-light-portrait", profile: "light", screens: ["title", "settings"] }]);
  // planner tokens: only what it names, and only what the selection shoots (allowed)
  const tok = laneScreens(CFG, sp.lane, { screens: ["title"], tokens: parseHeavy("datahub@light,pause@light,settings@light"), heavy, allowed: new Set(["datahub", "pause", "title"]) });
  assert.deepEqual(tok[0].screens, ["datahub", "pause"]);
  assert.deepEqual(laneScreens(CFG, sp.lane, { screens: ["title"], tokens: parseHeavy(""), heavy }), [], "--lane none: no lane cell");
  assert.equal(parseArgs(["--lane", "title@light"]).lane, "title@light");
  assert.equal(parseArgs(["--lane", "none"]).lane, "none");
});

test("shotClock: a lane run records '<screen>@<profile>' seconds, apart from the pair's", () => {
  const c = shotClock();
  const pair = c.run(0);
  pair("title ios-iphone-portrait shot", 4000);
  const lane = c.run(10000, { iso: true, suffix: "light" });
  lane("title archive-light-portrait shot", 13000);
  const s = c.screens();
  assert.equal(s.title.s, 4);
  assert.deepEqual(s[laneKey("title", "light")], { s: 3, boot: true, iso: true });
});

test("batches: light cells are per-cell items (seeded from the pair x scale), listed as the job's `lane`, every one once", () => {
  const lanes = formLaneProfiles(CFG);
  assert.deepEqual(Object.keys(lanes).sort(), ["desktop", "portrait"]);
  assert.equal(lanes.portrait[0].seed.scale, LIGHT.seed.scale);
  const cost = { title: 10, garage: 50, settings: 4 };
  const its = formItems(["title", "garage", "settings"], cost, { heavy: heavyRule(CFG), profiles: ["default", "bryce"], lanes: lanes.portrait, iso: { [laneKey("settings", "light")]: 2.5 } });
  const lane = its.filter((x) => x.lane);
  assert.deepEqual(lane.map((x) => [x.id, x.p, x.c]), [["title", "light", 10 * LIGHT.seed.scale], ["settings", "light", 2.5]], "seed, else the measured record");
  const shoot = ["title", "settings", "datahub", "garage", "watch", "pause"];
  const sec = Object.fromEntries(shoot.map((s, i) => [s, 5 + i * 3]));
  const m = buildMatrix({ shoot, hud: false, forms: ["portrait", "landscape"], formSeconds: { portrait: sec, landscape: sec }, seconds: sec,
    budget: 6, target: 10, overhead: 40, heavy: heavyRule(CFG), profiles: formProfiles(CFG), lanes, setup: 15 });
  const jobs = m.matrix.include;
  for (const j of jobs.filter((j) => j.form === "portrait")) assert.ok(typeof j.lane === "string" && j.lane.length, "a lane form always says");
  for (const j of jobs.filter((j) => j.form === "landscape")) assert.equal(j.lane, undefined, "no light on landscape");
  const laneCells = jobs.flatMap((j) => (j.lane && j.lane !== "none" ? j.lane.split(",") : []));
  assert.deepEqual(laneCells.sort(), ["datahub@light", "pause@light", "settings@light", "title@light"]);
  assert.equal(m.lane_cells.portrait, 4);
  // the pair still shoots every screen once per form (lane cells never add a screen to `screens`)
  const pairScreens = (f) => jobs.filter((j) => j.form === f && j.screens !== "none").flatMap((j) => j.screens.split(","));
  for (const f of ["portrait", "landscape"]) assert.deepEqual([...new Set(pairScreens(f))].sort(), [...shoot].sort(), f);
  // count-balanced (no times): explicit lane lists too
  const n = buildMatrix({ shoot, hud: false, forms: ["portrait"], size: 3, lanes, heavy: heavyRule(CFG) });
  assert.deepEqual(n.matrix.include.map((j) => j.lane), ["title@light,settings@light,datahub@light", "pause@light"]);
});

test("merge: a light cell outside its subset (or heavy) is never a gap; a missing one in it is", () => {
  const w = laneWanted(CFG);
  assert.equal(w("garage", "light"), false);
  assert.equal(w("watch", "light"), false);
  assert.equal(w("title", "light"), true);
  assert.equal(w("garage", "bryce"), true);
  const sel = { mode: "full", pt_day: "2026-12-20", plan_mode: "all", reuse_from: null, reused: [], shot: ["title", "watch"] };
  const cells = CFG.cells.filter((c) => c.form === "portrait");
  const part = (covered) => ({ _form: "portrait", selection: sel, screens: ["title", "watch"], cells, covered });
  assert.deepEqual(unshot([part({ title: ["default", "bryce", "light"], watch: ["default", "bryce"] })], null, w), []);
  assert.deepEqual(unshot([part({ title: ["default", "bryce"], watch: ["default", "bryce"] })], null, w), ["portrait/title(light)"]);
});

test("selectScreens: a screen is reused only when the previous entry also has its light images", () => {
  const src = (extra = {}) => ({ default: "../../../assets/" + "a".repeat(64) + ".webp", bryce: "../../../assets/" + "b".repeat(64) + ".webp",
    defaultThumb: "../../../assets/" + "c".repeat(64) + ".webp", bryceThumb: "../../../assets/" + "d".repeat(64) + ".webp", ...extra });
  const light = { light: "../../../assets/" + "e".repeat(64) + ".webp", lightThumb: "../../../assets/" + "f".repeat(64) + ".webp" };
  const prev = { sid: "S", compareDir: "/x", data: { pairs: [
    { id: "title__portrait", src: src() }, { id: "settings__portrait", src: src(light) }, { id: "watch__portrait", src: src() }] } };
  const r = selectScreens({ catalog: ["title", "settings", "watch"], plan: { screens: [] }, prev, forms: ["portrait"],
    variants: formLaneProfiles(CFG), heavy: heavyRule(CFG), exists: () => true });
  assert.deepEqual(r.shoot, ["title"], "title has no light image yet: re-shot once");
  assert.match(r.fallback.title, /light image is not in the asset store/);
  assert.deepEqual(r.reuse, ["settings", "watch"], "watch is not a light screen");
});

test("gallery-core: light is its own profile key (w), filters the grid to its subset", () => {
  assert.ok(G.PROFILES.includes("light"));
  const D = { assets: "A/" };
  const s = { id: "title", label: "Title", area: "", f: { portrait: { d: "d.webp", b: "b.webp", w: "w.webp", wt: "wt.webp" }, landscape: { d: "x", b: "y" } } };
  const im = G.cellImages(D, s, "portrait");
  assert.equal(im.light, "A/w.webp");
  assert.equal(im.lightThumb, "A/wt.webp");
  assert.deepEqual(G.filterScreens([s], { form: "landscape", profile: "light" }), []);
  assert.deepEqual(G.filterScreens([s], { form: "portrait", profile: "light" }).map((x) => x.id), ["title"]);
  assert.equal(G.parseHash("#title/portrait/light").profile, "light");
  assert.equal(G.toggleProfile("light"), "light");
});

test("profile lists in step: Python (screen_meta) and every JS copy name the config's profiles", () => {
  const py = spawnSync("python3", ["-c", "import sys; sys.path.insert(0, 'scripts/site'); import screen_meta as m; import json; "
    + "print(json.dumps([m.PROFILES, m.PAIR_PROFILES, m.LANE_PROFILES, m.PROFILE_FORMS['light'], m.na_cells('garage'), m.na_cells('title')]))"], { cwd: ROOT, encoding: "utf8" });
  assert.equal(py.status, 0, py.stderr);
  const [all, pair, lane, forms, garage, title] = JSON.parse(py.stdout);
  assert.deepEqual(all, Object.keys(profilesOf(CFG)));
  assert.deepEqual(pair, PAIR);
  assert.deepEqual(lane, ["light"]);
  assert.deepEqual(forms, ["portrait", "desktop"]);
  assert.deepEqual(Object.keys(garage), ["light/portrait", "light/desktop"], "a screen outside the subset: n/a by design");
  assert.deepEqual(title, {});
  const js = (f, re) => JSON.parse("[" + fs.readFileSync(path.join(ROOT, f), "utf8").match(re)[1] + "]");
  assert.deepEqual(js("site/latest/apex-shot.mjs", /const PROFILES = \[([^\]]*)\]/), all);
  assert.deepEqual(js("site/review/review-core.mjs", /export const PROFILES = \[([^\]]*)\]/), all);
  assert.deepEqual(js("site/gallery/gallery-core.mjs", /export const PROFILES = \[([^\]]*)\]/), [...all, "both"]);
});
