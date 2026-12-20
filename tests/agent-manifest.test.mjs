// node --test tests/*.test.mjs — agent manifest site/latest/index.json (scripts/site/agent_manifest.py).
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
const SITE = path.join(ROOT, "site");
const PAGES = "https://brycejmurrin.github.io/f1-game-ui-archive/";
const PYENV = { ...process.env, PYTHONDONTWRITEBYTECODE: "1" };
const CELLS = ["default/portrait", "default/landscape", "default/desktop", "bryce/portrait", "bryce/landscape", "bryce/desktop"];
// every cell key the real site may have: config/capture.json cells (profile/form, incl. a lane profile's
// subset such as light, #129 W12) plus the HUD cells, so a new profile or form needs no edit here
const CAPTURE_CFG = JSON.parse(fs.readFileSync(path.join(ROOT, "config", "capture.json"), "utf8"));
const ALL_CELLS = [...new Set([...CAPTURE_CFG.cells, ...(CAPTURE_CFG.hud?.cells || [])].map((c) => `${c.profile}/${c.form}`))];
import { sha, webp, fixtureSite } from "./fixtures/agent-site.mjs";

function run(script, args) {
  const r = spawnSync("python3", [path.join(SCRIPTS, script), ...args], { encoding: "utf8", env: PYENV });
  assert.equal(r.status, 0, r.stderr + r.stdout);
  return r.stdout;
}

function listFiles(dir, base = dir, out = []) {
  for (const n of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, n.name);
    if (n.isDirectory()) listFiles(p, base, out);
    else out.push(path.relative(base, p) + ":" + fs.statSync(p).size + ":" + sha(fs.readFileSync(p)));
  }
  return out.sort();
}

const readJSON = (p) => JSON.parse(fs.readFileSync(p, "utf8"));
// screens/<id>.json = the index.json entry plus per-cell lint / change / links (#129 W9)
const W9 = ["lint", "change", "links"];
const indexPart = (scr) => ({ ...scr, cells: Object.fromEntries(Object.entries(scr.cells).map(([k, c]) =>
  [k, Object.fromEntries(Object.entries(c).filter(([f]) => !W9.includes(f)))])) });

test("not_captured: a recipe screen whose every cell failed (extra_screens.errors) is listed with its reason (#129: evening)", () => {
  const { site } = fixtureSite();
  const mp = path.join(site, "snapshots", "2026-12-19-bbbbbbbbbb", "meta.json");
  const meta = readJSON(mp);
  const why = "not ready after 30s (ready signal: no EVENING in #select; the daily chip reads ...)";
  meta.capture.extra_screens = { errors: [
    { screen: "evening", profile: "bryce", form: "landscape", reason: why },
    { screen: "evening", profile: "default", form: "landscape", reason: why }] };
  fs.writeFileSync(mp, JSON.stringify(meta));
  run("site/build-archive-index.py", ["--site", site]);
  const m = readJSON(path.join(site, "latest", "index.json"));
  assert.deepEqual(m.not_captured.find((n) => n.id === "evening"), { id: "evening", cells: ["default/landscape", "bryce/landscape"], reason: why });
  assert.deepEqual(m.not_captured.find((n) => n.id === "garage"), { id: "garage", cells: ["default/portrait", "bryce/portrait"] }, "other entries unchanged");
});

test("fixture: build-archive-index.py (the publish/prune/deploy path) writes latest/index.json with the schema", () => {
  const { site, hashes } = fixtureSite();
  run("site/build-archive-index.py", ["--site", site]);
  const m = readJSON(path.join(site, "latest", "index.json"));
  assert.equal(m.schema, "apex-ui-latest/1");
  assert.equal(m.snapshot, "2026-12-19-bbbbbbbbbb");
  assert.equal(m.previous_snapshot, "2026-12-18-aaaaaaaaaa");
  assert.deepEqual(m.sha, { full: "b".repeat(40), short: "b".repeat(10) });
  assert.equal(m.captured_at.utc, "2026-12-19T10:00:58+00:00");
  assert.match(m.captured_at.pt, /PT$/);
  assert.equal(m.live_url, "https://brycejmurrin.github.io/f1-game/");
  assert.equal(m.catalog_url, PAGES + "snapshots/2026-12-19-bbbbbbbbbb/compare/");
  for (const k of ["screens", "hud", "skipped", "not_captured"]) assert.ok(Array.isArray(m[k]), k);
  // #129 W16: one base for every URL; the manifest is compact, the per-screen files carry the base too
  assert.equal(m.url_base, PAGES);
  assert.ok(!fs.readFileSync(path.join(site, "latest", "index.json"), "utf8").includes("\n "), "index.json is compact JSON");
  assert.equal(readJSON(path.join(site, "latest", "screens", "title.json")).url_base, PAGES);

  // HUD split out, with set/cam
  assert.deepEqual(m.screens.map((s) => s.id), ["title", "garage"]);
  assert.deepEqual(m.hud.map((s) => [s.id, s.set, s.cam]), [["hudmock-shipped-cockpit", "shipped", "cockpit"]]);
  const title = m.screens[0], garage = m.screens[1];
  assert.equal(title.title, "TITLE");
  assert.equal(title.area, "Main Menus");
  assert.equal(title.parent, null);
  assert.equal(garage.parent, "title");
  assert.deepEqual([title.from, title.to, garage.from, garage.to], [[], ["garage"], ["title"], []]);
  assert.equal(m.flow_map.json, PAGES + "snapshots/2026-12-19-bbbbbbbbbb/flow-map/ui-flow-map.json");
  assert.equal(m.flow_map.png, null);
  assert.deepEqual(Object.keys(title.cells), CELLS);

  const c = title.cells["bryce/landscape"];
  assert.equal(c.url, PAGES + "assets/" + hashes["2026-12-19-bbbbbbbbbb|title|bryce/landscape"] + ".webp");
  assert.equal(c.sha256, hashes["2026-12-19-bbbbbbbbbb|title|bryce/landscape"]);
  assert.deepEqual([c.width, c.height], [2556, 1179]);
  assert.equal(c.changed_since_previous, true);
  assert.equal(title.cells["default/landscape"].changed_since_previous, false);
  assert.deepEqual([title.cells["default/portrait"].width, title.cells["default/portrait"].height], [1179, 2556]);

  // garage lacks portrait (gallery screen, so expected); HUD never has portrait cells in config/capture.json
  assert.deepEqual(m.not_captured, [{ id: "garage", cells: ["default/portrait", "bryce/portrait"] }]);
  assert.deepEqual(m.skipped, [{ screen: "garage", profile: "bryce", form: "portrait" }]);

  // per-screen JSON: small, same cell data
  const one = readJSON(path.join(site, "latest", "screens", "title.json"));
  assert.equal(one.snapshot, m.snapshot);
  assert.deepEqual(indexPart(one.screen), title);
  assert.equal(title.json_url, PAGES + "latest/screens/title.json");
  assert.ok(fs.statSync(path.join(site, "latest", "screens", "title.json")).size < 8000);
});

test("fixture: regenerating writes nothing outside latest/ and drops stale per-screen files", () => {
  const { site } = fixtureSite();
  run("site/build-archive-index.py", ["--site", site]);
  fs.writeFileSync(path.join(site, "latest", "screens", "gone.json"), "{}");
  const outside = () => listFiles(site).filter((f) => !f.startsWith("latest" + path.sep));
  const before = outside();
  run("site/agent_manifest.py", ["--site", site]);
  assert.deepEqual(outside(), before);
  assert.ok(!fs.existsSync(path.join(site, "latest", "screens", "gone.json")));
  // the asset store does not grow: the manifest points at existing images
  assert.equal(fs.readdirSync(path.join(site, "assets")).length, before.filter((f) => f.startsWith("assets" + path.sep)).length);
});

test("real site: every URL resolves to a file in site/, keys are profile/form, hashes match", () => {
  const out = fs.mkdtempSync(path.join(os.tmpdir(), "agentman-real-"));
  const before = listFiles(SITE).filter((f) => !f.startsWith("latest" + path.sep) && !f.startsWith("screens" + path.sep));
  run("site/agent_manifest.py", ["--site", SITE, "--out", out]);
  const after = listFiles(SITE).filter((f) => !f.startsWith("latest" + path.sep) && !f.startsWith("screens" + path.sep));
  assert.deepEqual(after, before, "agent_manifest.py --out must not touch site/");
  const m = readJSON(path.join(out, "index.json"));
  const latest = readJSON(path.join(SITE, "history.json")).latest;
  assert.equal(m.snapshot, latest);
  assert.match(m.sha.full, /^[0-9a-f]{40}$/);
  assert.ok(m.screens.length > 0);
  const toFile = (u) => {
    assert.ok(u.startsWith(PAGES), u);
    const rel = u.slice(PAGES.length);
    if (rel.startsWith("latest/")) return path.join(out, rel.slice("latest/".length));
    return path.join(SITE, rel.endsWith("/") ? rel + "index.html" : rel);
  };
  for (const k of ["catalog_url", "digest_url", "changes_url", "lint_url", "flow_map_url", "manifest_url"]) {
    if (m[k]) assert.ok(fs.existsSync(toFile(m[k])), `${k} ${m[k]}`);
  }
  for (const [k, u] of Object.entries(m.flow_map)) if (u) assert.ok(fs.existsSync(toFile(u)), `flow_map.${k} ${u}`);
  assert.ok(m.flow_map.json && m.flow_map.png && m.flow_map.html, "flow map json/png/html");
  // a flow-map edge may lead to a screen the capture could not shoot (listed in not_captured, e.g. evening #129 W5)
  const ids = new Set([...m.screens, ...m.hud, ...m.not_captured].map((s) => s.id));
  assert.ok(m.screens.some((s) => s.to.length), "some screen has flow-map edges");
  assert.ok(fs.existsSync(path.join(SITE, "latest", "AGENTS.md")));
  let n = 0;
  for (const s of [...m.screens, ...m.hud]) {
    assert.match(s.id, /^[A-Za-z0-9][A-Za-z0-9._-]*$/);
    assert.ok(fs.existsSync(toFile(s.json_url)), s.json_url);
    assert.ok(Array.isArray(s.from) && Array.isArray(s.to), `${s.id} from/to`);
    for (const x of [...s.from, ...s.to]) assert.ok(ids.has(x), `${s.id} edge to unknown screen ${x}`);
    for (const [key, c] of Object.entries(s.cells)) {
      assert.ok(ALL_CELLS.includes(key), `${s.id} cell key ${key}`);
      const f = toFile(c.url);
      assert.ok(fs.existsSync(f), c.url);
      assert.equal(sha(fs.readFileSync(f)), c.sha256, c.url);
      if (c.thumb_url) assert.ok(fs.existsSync(toFile(c.thumb_url)), c.thumb_url);
      assert.ok(c.width > 0 && c.height > 0, `${s.id} ${key} size`);
      assert.ok([true, false, null].includes(c.changed_since_previous));
      n++;
    }
  }
  assert.equal(n, m.counts.images);
});

test("wiring: build-archive-index.py calls the generator; generated files are gitignored; agents.txt = AGENTS.md", () => {
  const bai = fs.readFileSync(path.join(SCRIPTS, "site/build-archive-index.py"), "utf8");
  assert.match(bai, /^\s+agent_manifest\.write\(site, snaps\b/m);
  assert.match(bai, /^\s+agent_manifest\.write_latest_aliases\(site, /m);
  assert.match(bai, /^\s+agent_manifest\.write_candidates\(site\)/m);
  assert.match(fs.readFileSync(path.join(SCRIPTS, "publish", "publish.py"), "utf8"), /build-archive-index\.py/);
  const gi = fs.readFileSync(path.join(ROOT, ".gitignore"), "utf8").split("\n");
  assert.ok(gi.includes("/site/latest/index.json") && gi.includes("/site/latest/screens/"));
  for (const n of ["changes", "lint", "compare", "flow-map", "review", "digest"]) assert.ok(gi.includes(`/site/latest/${n}/`), n);
  assert.ok(gi.includes("/site/candidates/*/index.json") && gi.includes("/site/candidates/*/screens/"));
  const md = fs.readFileSync(path.join(SITE, "latest", "AGENTS.md"), "utf8");
  assert.equal(fs.readFileSync(path.join(SITE, "latest", "agents.txt"), "utf8"), md);
  assert.ok(md.includes(PAGES + "latest/index.json"));
});

// ---- #77: stable /latest/<page>/ aliases, landing copy, candidate manifests ----
import { addCandidate } from "./fixtures/agent-site.mjs";

const ALIASES = ["changes", "lint", "compare", "flow-map", "review", "digest"];

test("latest/<page>/ aliases: a redirect stub for every page, to the newest snapshot (or the gallery when it lacks one)", () => {
  const { site } = fixtureSite();
  const sid = "2026-12-19-bbbbbbbbbb";
  const sdir = path.join(site, "snapshots", sid);
  for (const d of ["changes", "lint"]) { fs.mkdirSync(path.join(sdir, d), { recursive: true }); fs.writeFileSync(path.join(sdir, d, "index.html"), "<html></html>"); }
  fs.writeFileSync(path.join(sdir, "flow-map", "ui-flow-map.html"), "<html></html>");
  run("site/build-archive-index.py", ["--site", site]);
  const target = (n) => {
    const h = fs.readFileSync(path.join(site, "latest", n, "index.html"), "utf8");
    const js = h.match(/location\.replace\(("[^"]*") \+ location\.search \+ location\.hash\)/);
    assert.ok(js, `${n}: keeps query and hash`);
    assert.match(h, /<noscript><meta http-equiv="refresh" content="0; url=[^"]+"><\/noscript>/, `${n}: works without JS`);
    return JSON.parse(js[1]);
  };
  const want = { changes: "changes/", lint: "lint/", compare: "compare/", "flow-map": "flow-map/ui-flow-map.html", review: "review/" };
  for (const [n, rel] of Object.entries(want)) {
    assert.equal(target(n), `../../snapshots/${sid}/${rel}`, n);
    assert.ok(fs.existsSync(path.join(site, "latest", n, path.join("../..", "snapshots", sid, rel))), `${n} target exists`);
  }
  assert.equal(target("digest"), "../gallery/", "no digest in this snapshot: the stub still answers, to the gallery");
  const m = readJSON(path.join(site, "latest", "index.json"));
  assert.deepEqual(Object.keys(m.latest_pages), ALIASES);
  for (const n of Object.keys(want)) assert.equal(m.latest_pages[n], PAGES + `latest/${n}/`);
  assert.equal(m.latest_pages.digest, null);
  assert.equal(m.kind, "snapshot");

  // the next build (newer snapshot) repoints the same URLs; stale stubs are replaced
  fs.rmSync(path.join(sdir, "lint"), { recursive: true });
  run("site/build-archive-index.py", ["--site", site]);
  assert.equal(target("lint"), "../gallery/");
});

test("landing page: no Snapshot history list; Default-vs-Bryce chips are not called 'changed pairs'", () => {
  const { site } = fixtureSite();
  run("site/build-archive-index.py", ["--site", site]);
  const html = fs.readFileSync(path.join(site, "index.html"), "utf8");
  assert.doesNotMatch(html, /Snapshot history/);
  assert.doesNotMatch(html, /<ol class="history">/);
  const r = spawnSync("python3", ["-c", `
import importlib.util, sys
spec = importlib.util.spec_from_file_location("bai", "${path.join(SCRIPTS, "site/build-archive-index.py")}")
m = importlib.util.module_from_spec(spec); spec.loader.exec_module(m)
print(m.stat_chips({"changed_pairs": 275, "identical_pairs": 0}))`], { encoding: "utf8", env: PYENV });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /<b>275<\/b> Default \u2260 Bryce/);
  assert.match(r.stdout, /<b>0<\/b> Default = Bryce/);
  assert.doesNotMatch(r.stdout, /changed pairs/);
});

test("candidate manifest: candidates/<id>/index.json in the apex-ui-latest/1 schema, URLs under candidates/<id>/", () => {
  const { site } = fixtureSite();
  const { id, hashes } = addCandidate(site);
  run("site/build-archive-index.py", ["--site", site]);
  const latest = readJSON(path.join(site, "latest", "index.json"));
  const m = readJSON(path.join(site, "candidates", id, "index.json"));
  assert.equal(m.schema, latest.schema);
  assert.equal(m.kind, "candidate");
  for (const k of Object.keys(latest)) if (k !== "latest_pages") assert.ok(k in m, `candidate manifest has ${k}`);
  assert.equal(m.snapshot, id);
  assert.equal(m.previous_snapshot, "2026-12-19-bbbbbbbbbb");
  assert.deepEqual(m.sha, { full: "c".repeat(40), short: "c".repeat(10) });
  assert.equal(m.candidate.ref, "#13801");
  assert.equal(m.candidate.base_snapshot, "2026-12-19-bbbbbbbbbb");
  assert.equal(m.manifest_url, PAGES + `candidates/${id}/index.json`);
  assert.equal(m.catalog_url, PAGES + `candidates/${id}/compare/`);
  assert.equal(m.latest_pages, null);
  assert.deepEqual(m.screens.map((s) => s.id), ["title"]);
  const t = m.screens[0];
  assert.deepEqual(Object.keys(t.cells), ["bryce/landscape", "bryce/desktop"]);
  const c = t.cells["bryce/landscape"];
  assert.equal(c.url, PAGES + `candidates/${id}/assets/${hashes["title|bryce/landscape"]}.webp`);
  assert.equal(c.sha256, hashes["title|bryce/landscape"]);
  assert.deepEqual([c.width, c.height], [2556, 1179]);
  assert.equal(c.changed_since_previous, null, "no measured diff vs the baseline: unknown, not 'changed'");
  assert.deepEqual(m.not_captured, [], "only the cells the candidate shot are expected");
  assert.equal(t.json_url, PAGES + `candidates/${id}/screens/title.json`);
  const one = readJSON(path.join(site, "candidates", id, "screens", "title.json"));
  assert.equal(one.kind, "candidate");
  assert.deepEqual(indexPart(one.screen), t);
  // the latest manifest is untouched by candidates
  assert.equal(latest.snapshot, "2026-12-19-bbbbbbbbbb");
  // agent_manifest.py on its own writes candidates too
  fs.rmSync(path.join(site, "candidates", id, "index.json"));
  run("site/agent_manifest.py", ["--site", site]);
  assert.ok(fs.existsSync(path.join(site, "candidates", id, "index.json")));
});

test("iPad forms: index.json lists them in forms and cell_keys; a snapshot with iPad cells expects them on every screen", () => {
  const IPAD = ["default/ipadportrait", "default/ipadlandscape", "bryce/ipadportrait", "bryce/ipadlandscape"];
  const { site } = fixtureSite({ ipad: true });
  run("site/build-archive-index.py", ["--site", site]);
  const m = readJSON(path.join(site, "latest", "index.json"));
  for (const k of IPAD) assert.ok(m.cell_keys.includes(k), k);
  assert.equal(m.cell_keys.length, 12, "the pair x 5 forms + light x portrait, desktop (config profiles, #129 W12)");
  assert.equal(m.forms.ipadportrait, "iPad portrait 834x1194 @1x");
  assert.equal(m.forms.ipadlandscape, "iPad landscape 1194x834 @1x");
  const title = m.screens.find((s) => s.id === "title");
  assert.deepEqual([title.cells["bryce/ipadportrait"].width, title.cells["bryce/ipadportrait"].height], [834, 1194]);
  // garage has no iPad cells in a snapshot that has the iPad forms: reported, like any other missing cell
  const garage = m.not_captured.find((x) => x.id === "garage");
  for (const k of IPAD) assert.ok(garage.cells.includes(k), k);
  // config/capture.json's HUD cells include the iPad forms too
  assert.ok(m.not_captured.find((x) => x.id === "hudmock-shipped-cockpit").cells.includes("bryce/ipadlandscape"));
});

test("iPad forms: a snapshot taken before them does not report their cells as not captured", () => {
  const { site } = fixtureSite();
  run("site/build-archive-index.py", ["--site", site]);
  const m = readJSON(path.join(site, "latest", "index.json"));
  assert.ok(!JSON.stringify(m.not_captured).includes("ipad"), JSON.stringify(m.not_captured));
  assert.ok(m.cell_keys.includes("bryce/ipadlandscape"), "cell_keys is the archive's whole cell set");
});
