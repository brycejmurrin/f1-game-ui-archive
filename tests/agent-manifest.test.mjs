// node --test tests/*.test.mjs — agent manifest site/latest/index.json (scripts/agent_manifest.py).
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
const sha = (b) => crypto.createHash("sha256").update(b).digest("hex");

function run(script, args) {
  const r = spawnSync("python3", [path.join(SCRIPTS, script), ...args], { encoding: "utf8", env: PYENV });
  assert.equal(r.status, 0, r.stderr + r.stdout);
  return r.stdout;
}

/** A minimal valid VP8X WebP header of the given size, made unique by tag. */
function webp(w, h, tag) {
  const body = Buffer.concat([Buffer.from("WEBP"), Buffer.from("VP8X"), Buffer.from([10, 0, 0, 0, 0, 0, 0, 0]),
    Buffer.from([(w - 1) & 255, ((w - 1) >> 8) & 255, 0, (h - 1) & 255, ((h - 1) >> 8) & 255, 0]), Buffer.from(tag)]);
  const head = Buffer.alloc(8);
  head.write("RIFF", 0);
  head.writeUInt32LE(body.length, 4);
  return Buffer.concat([head, body]);
}

function listFiles(dir, base = dir, out = []) {
  for (const n of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, n.name);
    if (n.isDirectory()) listFiles(p, base, out);
    else out.push(path.relative(base, p) + ":" + fs.statSync(p).size + ":" + sha(fs.readFileSync(p)));
  }
  return out.sort();
}

/** Two snapshots; the newer one has a digest, a flow map, a HUD screen and a screen without portrait. */
function fixtureSite() {
  const site = fs.mkdtempSync(path.join(os.tmpdir(), "agentman-"));
  fs.mkdirSync(path.join(site, "assets"), { recursive: true });
  const put = (buf) => {
    const h = sha(buf);
    fs.writeFileSync(path.join(site, "assets", h + ".webp"), buf);
    return { rel: "../../../assets/" + h + ".webp", h };
  };
  const snaps = [
    { sid: "2026-12-18-aaaaaaaaaa", commit: "a", ver: "1" },
    { sid: "2026-12-19-bbbbbbbbbb", commit: "b", ver: "2" },
  ];
  const hashes = {};
  for (const s of snaps) {
    const dir = path.join(site, "snapshots", s.sid);
    fs.mkdirSync(path.join(dir, "compare"), { recursive: true });
    fs.writeFileSync(path.join(dir, "meta.json"), JSON.stringify({
      snapshot_id: s.sid, sha: s.commit.repeat(40), short_sha: s.commit.repeat(10), captured_at_pt: "Sat Dec 19, 2026, 2:00 AM PT",
      commit_date_utc: "2026-12-19T09:39:29Z", live_url: "https://brycejmurrin.github.io/f1-game/", compare: { path: "compare/" },
      capture: { skipped: s.ver === "2" ? [{ screen: "garage", profile: "bryce", form: "portrait" }] : [] },
    }));
    const pairs = [];
    const add = (screen, vp, w, h, area, changeTag) => {
      const img = {};
      for (const prof of ["default", "bryce"]) {
        // title bryce/landscape changes between snapshots; everything else stays the same
        const tag = `${screen}-${vp}-${prof}-${changeTag && prof === "bryce" && vp === "landscape" ? s.ver : "0"}`;
        const f = put(webp(w, h, tag));
        const t = put(webp(36, 20, tag + "-thumb"));
        img[prof] = f.rel;
        img[prof + "Thumb"] = t.rel;
        hashes[`${s.sid}|${screen}|${prof}/${vp}`] = f.h;
      }
      pairs.push({ id: `${screen}__${vp}`, screen, viewport: vp, label: screen.toUpperCase(), area, img, src: img });
    };
    for (const vp of ["portrait", "landscape", "desktop"]) add("title", vp, vp === "portrait" ? 1179 : 2556, vp === "portrait" ? 2556 : 1179, "Main Menus", true);
    for (const vp of ["landscape", "desktop"]) add("garage", vp, 1280, 800, "Garage & Studio");
    for (const vp of ["landscape", "desktop"]) add("hudmock-shipped-cockpit", vp, 852, 393, "In-Race / Post-Race");
    fs.writeFileSync(path.join(dir, "compare", "index.html"),
      `<html><script id="apex-data" type="application/json">${JSON.stringify({ pairs, singles: [], generatedAt: "2026-12-19T10:00:58+00:00", viewportDesc: { portrait: "Portrait 393x852 @3x" } })}</script></html>`);
    if (s.ver === "2") {
      fs.mkdirSync(path.join(dir, "flow-map"));
      fs.writeFileSync(path.join(dir, "flow-map", "ui-flow-map.json"), JSON.stringify({ nodes: [], edges: [{ from: "title", to: "garage" }] }));
      fs.mkdirSync(path.join(dir, "digest"));
      const cells = {};
      for (const c of ["default/landscape", "bryce/landscape"]) cells[c] = { status: c === "bryce/landscape" ? "changed" : "same" };
      fs.writeFileSync(path.join(dir, "digest", "digest.json"), JSON.stringify({ previous: snaps[0].sid, screens: { title: { cells } }, cells_not_captured: [] }));
    }
  }
  return { site, hashes };
}

const readJSON = (p) => JSON.parse(fs.readFileSync(p, "utf8"));

test("fixture: build-archive-index.py (the publish/prune/deploy path) writes latest/index.json with the schema", () => {
  const { site, hashes } = fixtureSite();
  run("build-archive-index.py", ["--site", site]);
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
  assert.deepEqual(one.screen, title);
  assert.equal(title.json_url, PAGES + "latest/screens/title.json");
  assert.ok(fs.statSync(path.join(site, "latest", "screens", "title.json")).size < 8000);
});

test("fixture: regenerating writes nothing outside latest/ and drops stale per-screen files", () => {
  const { site } = fixtureSite();
  run("build-archive-index.py", ["--site", site]);
  fs.writeFileSync(path.join(site, "latest", "screens", "gone.json"), "{}");
  const outside = () => listFiles(site).filter((f) => !f.startsWith("latest" + path.sep));
  const before = outside();
  run("agent_manifest.py", ["--site", site]);
  assert.deepEqual(outside(), before);
  assert.ok(!fs.existsSync(path.join(site, "latest", "screens", "gone.json")));
  // the asset store does not grow: the manifest points at existing images
  assert.equal(fs.readdirSync(path.join(site, "assets")).length, before.filter((f) => f.startsWith("assets" + path.sep)).length);
});

test("real site: every URL resolves to a file in site/, keys are profile/form, hashes match", () => {
  const out = fs.mkdtempSync(path.join(os.tmpdir(), "agentman-real-"));
  const before = listFiles(SITE).filter((f) => !f.startsWith("latest" + path.sep) && !f.startsWith("screens" + path.sep));
  run("agent_manifest.py", ["--site", SITE, "--out", out]);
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
  const ids = new Set([...m.screens, ...m.hud].map((s) => s.id));
  assert.ok(m.screens.some((s) => s.to.length), "some screen has flow-map edges");
  assert.ok(fs.existsSync(path.join(SITE, "latest", "AGENTS.md")));
  let n = 0;
  for (const s of [...m.screens, ...m.hud]) {
    assert.match(s.id, /^[A-Za-z0-9][A-Za-z0-9._-]*$/);
    assert.ok(fs.existsSync(toFile(s.json_url)), s.json_url);
    assert.ok(Array.isArray(s.from) && Array.isArray(s.to), `${s.id} from/to`);
    for (const x of [...s.from, ...s.to]) assert.ok(ids.has(x), `${s.id} edge to unknown screen ${x}`);
    for (const [key, c] of Object.entries(s.cells)) {
      assert.ok(CELLS.includes(key), `${s.id} cell key ${key}`);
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
  const bai = fs.readFileSync(path.join(SCRIPTS, "build-archive-index.py"), "utf8");
  assert.match(bai, /^\s+agent_manifest\.write\(site, snaps\)/m);
  assert.match(fs.readFileSync(path.join(SCRIPTS, "capture", "publish.py"), "utf8"), /build-archive-index\.py/);
  const gi = fs.readFileSync(path.join(ROOT, ".gitignore"), "utf8").split("\n");
  assert.ok(gi.includes("/site/latest/index.json") && gi.includes("/site/latest/screens/"));
  const md = fs.readFileSync(path.join(SITE, "latest", "AGENTS.md"), "utf8");
  assert.equal(fs.readFileSync(path.join(SITE, "latest", "agents.txt"), "utf8"), md);
  assert.ok(md.includes(PAGES + "latest/index.json"));
});
