// node --test tests/*.test.mjs — the per-screen history ledger (scripts/site/screen_history.py, #77 finding 6, #129 W7):
// state/screen-ledger.json survives keep_snapshots: 1, and the screen pages, gallery and agent API read it.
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
const sha = (b) => crypto.createHash("sha256").update(b).digest("hex");
const P = (s) => sha(s).slice(0, 16);

/** Repo-shaped fixture: <root>/site/snapshots/<sid>/... and <root>/state/. */
function fixtureRoot() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "ledger-"));
  fs.mkdirSync(path.join(root, "site", "assets"), { recursive: true });
  fs.mkdirSync(path.join(root, "state"));
  return root;
}

/**
 * One snapshot. cells: {"screen|profile/form": {img, dom?, lint?: [findings sevs]}}; changes: {key: status|pct}
 * against base. The images are content-addressed under site/assets/ like publish.py writes them.
 */
function addSnapshot(root, { sid, at, commit, base = null, cells, changes = {}, lint = true }) {
  const site = path.join(root, "site");
  const dir = path.join(site, "snapshots", sid);
  fs.mkdirSync(path.join(dir, "compare"), { recursive: true });
  fs.writeFileSync(path.join(dir, "meta.json"), JSON.stringify({
    snapshot_id: sid, sha: commit.padEnd(40, "0"), short_sha: commit.slice(0, 10), commit_subject: `subject ${commit}`,
    captured_at_utc: at, captured_at_pt: "x", compare: { path: "compare/" },
  }));
  const pairs = new Map(), dom = {}, lintCells = [], rows = [];
  for (const [key, c] of Object.entries(cells)) {
    const [screen, cell] = key.split("|");
    const [profile, form] = cell.split("/");
    const h = sha(c.img);
    fs.writeFileSync(path.join(site, "assets", h + ".webp"), c.img);
    const id = `${screen}__${form}`;
    if (!pairs.has(id)) pairs.set(id, { id, screen, viewport: form, label: screen.toUpperCase(), area: "Main Menus", img: {} });
    pairs.get(id).img[profile] = `../../../assets/${h}.webp`;
    if (c.dom) {
      ((dom[screen] ||= { cells: {} }).cells)[cell] = { sha256: sha(c.dom), path: `assets/${sha(c.dom)}.json`, nodes: 3 };
    }
    if (c.lint) lintCells.push({ screen, profile, form, findings: c.lint.map((sev) => ({ rule: "x", sev })) });
    const ch = changes[key];
    if (ch !== undefined) rows.push({ screen, profile, form, status: typeof ch === "number" ? "changed" : ch, pct: typeof ch === "number" ? ch : 0 });
  }
  fs.writeFileSync(path.join(dir, "compare", "index.html"),
    `<html><script id="apex-data" type="application/json">${JSON.stringify({ pairs: [...pairs.values()], singles: [] })}</script></html>`);
  fs.mkdirSync(path.join(dir, "dom"));
  fs.writeFileSync(path.join(dir, "dom", "index.json"), JSON.stringify({ screens: dom }));
  if (lint) {
    fs.mkdirSync(path.join(dir, "lint"));
    fs.writeFileSync(path.join(dir, "lint", "lint.json"), JSON.stringify({ cells: lintCells }));
  }
  if (base) {
    fs.mkdirSync(path.join(dir, "changes"));
    fs.writeFileSync(path.join(dir, "changes", "changes.json"), JSON.stringify({ snapshot: sid, base, rows,
      counts: { changed: rows.filter((x) => x.status === "changed").length, unchanged: rows.filter((x) => x.status === "unchanged").length } }));
  }
}

function py(code, env = {}) {
  const prelude = `
import json, sys
sys.path.insert(0, ${JSON.stringify(path.join(SCRIPTS, "site"))})
import screen_history as sh
`;
  const r = spawnSync("python3", ["-c", prelude + code], { encoding: "utf8", env: { ...process.env, PYTHONDONTWRITEBYTECODE: "1", ...env } });
  assert.equal(r.status, 0, r.stderr);
  return JSON.parse(r.stdout.trim().split("\n").pop());
}

const update = (root, sid) => py(`print(json.dumps(sh.update_ledger(${JSON.stringify(path.join(root, "site"))}, ${JSON.stringify(sid)})))`);
const ledger = (root) => JSON.parse(fs.readFileSync(path.join(root, "state", "screen-ledger.json"), "utf8"));
const S = (n) => `2026-12-2${n}-${String(n).repeat(10)}`;
const AT = (n) => `2026-12-2${n}T10:00:00Z`;

test("ledger: first-seen, collapsed unchanged runs, changes with pct/lint/DOM, sub-threshold noise, reverts, idempotent", () => {
  const root = fixtureRoot();
  const A = "image-A", B = "image-B", N = "image-noise";
  addSnapshot(root, { sid: S(1), at: AT(1), commit: "1111", cells: {
    "title|default/landscape": { img: A, dom: "dA", lint: ["warn"] }, "title|bryce/landscape": { img: A, dom: "dA" } } });
  let r = update(root, S(1));
  assert.equal(r.events, 2);
  // unchanged: no event, only `seen` moves
  addSnapshot(root, { sid: S(2), at: AT(2), commit: "2222", base: S(1), cells: {
    "title|default/landscape": { img: A, dom: "dA", lint: ["warn"] }, "title|bryce/landscape": { img: A, dom: "dA" } },
  changes: { "title|default/landscape": "unchanged", "title|bryce/landscape": "unchanged" } });
  assert.equal(update(root, S(2)).events, 0);
  // default changes visibly (pct, DOM, lint); bryce's bytes change but the diff measured nothing: no event
  addSnapshot(root, { sid: S(3), at: AT(3), commit: "3333", base: S(2), cells: {
    "title|default/landscape": { img: B, dom: "dB", lint: ["error", "warn", "info"] }, "title|bryce/landscape": { img: N, dom: "dA" } },
  changes: { "title|default/landscape": 4.5, "title|bryce/landscape": "unchanged" } });
  assert.equal(update(root, S(3)).events, 1);
  // revert to A (iPad form appears: a new cell, read from data)
  addSnapshot(root, { sid: S(4), at: AT(4), commit: "4444", base: S(3), cells: {
    "title|default/landscape": { img: A, dom: "dA" }, "title|bryce/landscape": { img: N, dom: "dA" },
    "title|default/ipadportrait": { img: "ipad", dom: "dI" } },
  changes: { "title|default/landscape": 4.4 } });
  assert.equal(update(root, S(4)).events, 2);
  const before = fs.readFileSync(path.join(root, "state", "screen-ledger.json"), "utf8");
  r = update(root, S(4));
  assert.deepEqual([r.events, r.changed], [0, false], "re-applying a snapshot is a no-op");
  assert.equal(fs.readFileSync(path.join(root, "state", "screen-ledger.json"), "utf8"), before, "byte-identical");

  const L = ledger(root);
  assert.equal(L.schema, "apex-screen-ledger/1");
  assert.deepEqual(L.forms, ["landscape", "ipadportrait"]);
  assert.deepEqual(L.applied, [S(1), S(2), S(3), S(4)]);
  const d = L.screens.title.cells["default/landscape"];
  assert.equal(d.seen, S(4));
  assert.deepEqual(d.ev.map((e) => [e.s, e.i, e.k, e.p]), [
    [S(1), P(A), "new", undefined], [S(3), P(B), "image+dom", 4.5], [S(4), P(A), "image+dom (revert)", 4.4]]);
  assert.deepEqual(d.ev[0].l, [0, 1, 0]);
  assert.deepEqual(d.ev[1].l, [1, 1, 1]);
  assert.deepEqual(d.ev[2].l, [0, 0, 0], "an unlisted cell of a linted snapshot has no findings");
  const b = L.screens.title.cells["bryce/landscape"];
  assert.equal(b.ev.length, 1, "sub-threshold byte change: no event");
  assert.equal(b.cur, P(N), "but the current hash is kept");
  assert.equal(L.screens.title.label, "TITLE");
  assert.deepEqual(Object.keys(L.screens.title.cells), ["default/landscape", "default/ipadportrait", "bryce/landscape"]);
  // one line per cell (tidy commit diffs)
  assert.match(before, /\n {3}"default\/landscape": \{"seen":/);

  // history API: newest first, merged by snapshot, expanded fields
  const h = py(`print(json.dumps(sh.ledger_history(sh.load_ledger(${JSON.stringify(path.join(root, "state", "screen-ledger.json"))}), "title")))`);
  assert.deepEqual(h.map((x) => [x.snapshot, x.kind]), [[S(4), "changed"], [S(3), "changed"], [S(1), "new"]]);
  assert.equal(h[0].sha, "4444".padEnd(40, "0"));
  assert.equal(h[0].captured_at, AT(4));
  assert.deepEqual(h[0].cells["default/ipadportrait"].kind, "new");
  assert.deepEqual(h[1].cells["default/landscape"], {
    kind: "image+dom", image_sha256_prefix: P(B), dom_sha256_prefix: P("dB"), lint: { error: 1, warn: 1, info: 1 }, pct: 4.5 });
  assert.equal(h[2].cells["bryce/landscape"].dom_sha256_prefix, P("dA"), "carried-forward fields are expanded");
});

test("ledger: bounded per cell (first-seen kept), older snapshots ignored, untrusted diff base ignored", () => {
  const root = fixtureRoot();
  for (let n = 1; n <= 9; n++) {
    addSnapshot(root, { sid: S(n), at: AT(n), commit: String(n).repeat(4), base: n > 1 ? S(n - 1) : null,
      cells: { "t|default/portrait": { img: `img-${n}` } }, changes: n > 1 ? { "t|default/portrait": n } : {} });
    update(root, S(n));
  }
  let L = ledger(root);
  const c = L.screens.t.cells["default/portrait"];
  assert.equal(c.ev.length, L.max_events);
  assert.equal(c.ev[0].s, S(1), "first-seen is kept");
  assert.equal(c.ev.at(-1).s, S(9));
  assert.equal(c.dropped, 9 - L.max_events);
  assert.ok(!(S(2) in L.snapshots), "the snapshot table drops ids no event names");
  // a late re-run of an older snapshot must not rewrite history
  addSnapshot(root, { sid: "2026-12-20-older", at: "2026-12-20T09:00:00Z", commit: "0000", cells: { "t|default/portrait": { img: "zzz" } } });
  assert.equal(update(root, "2026-12-20-older").events, 0);
  assert.ok(!ledger(root).applied.includes("2026-12-20-older"));
  // changes.json measured against a snapshot that is not the ledger's previous one: no pct, no "same" collapse
  addSnapshot(root, { sid: "2026-12-29-x", at: "2026-12-29T23:00:00Z", commit: "abcd", base: S(5),
    cells: { "t|default/portrait": { img: "other" } }, changes: { "t|default/portrait": "unchanged" } });
  assert.equal(update(root, "2026-12-29-x").events, 1);
  L = ledger(root);
  const last = L.screens.t.cells["default/portrait"].ev.at(-1);
  assert.deepEqual([last.s, last.k, last.p], ["2026-12-29-x", "image", undefined]);
});

test("screen pages, gallery and agent API surface the ledger; no links to pruned snapshots", () => {
  const root = fixtureRoot();
  const site = path.join(root, "site");
  addSnapshot(root, { sid: S(1), at: AT(1), commit: "1111", cells: { "title|default/landscape": { img: "A", dom: "dA" } } });
  update(root, S(1));
  addSnapshot(root, { sid: S(2), at: AT(2), commit: "2222", base: S(1), cells: { "title|default/landscape": { img: "B", dom: "dB" } },
    changes: { "title|default/landscape": 3.25 } });
  update(root, S(2));
  fs.rmSync(path.join(site, "snapshots", S(1)), { recursive: true });  // keep_snapshots: 1
  const r = spawnSync("python3", [path.join(SCRIPTS, "site/build-archive-index.py"), "--site", site],
    { encoding: "utf8", env: { ...process.env, PYTHONDONTWRITEBYTECODE: "1" } });
  assert.equal(r.status, 0, r.stderr);

  // screens/<id>/ page: last changed + rows; the pruned snapshot is plain text, the retained one a link
  const page = fs.readFileSync(path.join(site, "screens", "title", "index.html"), "utf8");
  assert.match(page, /Last changed Dec 22, 2026, 2:00 AM PT at 2222000000/);
  assert.match(page, /first seen: default\/landscape/);
  assert.match(page, /up to 3\.25% pixels/);
  assert.doesNotMatch(page, new RegExp(`href="[^"]*snapshots/${S(1)}`), "no link to a pruned snapshot");
  assert.match(page, new RegExp(`href="\\.\\./\\.\\./snapshots/${S(2)}/compare/"`));
  for (const m of page.matchAll(/href="(\.\.\/[^"#]*)"/g)) {
    const target = path.resolve(path.join(site, "screens", "title"), m[1]);
    assert.ok(fs.existsSync(target), `dead link ${m[1]}`);
  }
  // ledger copy + history.json
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(site, "screens", "ledger.json"), "utf8")), ledger(root));
  const hist = JSON.parse(fs.readFileSync(path.join(site, "screens", "title", "history.json"), "utf8"));
  assert.equal(hist.ledger.summary.last_changed.snapshot, S(2));
  assert.equal(hist.ledger.history.length, 2);
  const idx = JSON.parse(fs.readFileSync(path.join(site, "screens", "index.json"), "utf8"));
  assert.match(idx.screens.find((s) => s.id === "title").ledger.text, /^last changed .* at 2222000000$/);

  // agent API: screens/<id>.json `history`, index.json `ledger_url`
  const m = JSON.parse(fs.readFileSync(path.join(site, "latest", "index.json"), "utf8"));
  assert.equal(m.ledger_url, "https://brycejmurrin.github.io/f1-game-ui-archive/screens/ledger.json");
  const one = JSON.parse(fs.readFileSync(path.join(site, "latest", "screens", "title.json"), "utf8"));
  assert.deepEqual(one.history.map((x) => [x.snapshot, x.kind]), [[S(2), "changed"], [S(1), "new"]]);
  assert.equal(one.history[0].cells["default/landscape"].pct, 3.25);

  // gallery: the viewer's last-changed line and tooltip rows
  const g = fs.readFileSync(path.join(site, "latest", "gallery", "index.html"), "utf8");
  const data = JSON.parse(g.match(/<script id="gallery-data" type="application\/json">(.*?)<\/script>/s)[1]);
  const t = data.screens.find((s) => s.id === "title");
  assert.match(t.h.t, /^last changed Dec 22, 2026, 2:00 AM PT at 2222000000$/);
  assert.equal(t.h.r.length, 2);
  assert.match(fs.readFileSync(path.join(ROOT, "site", "gallery", "gallery.mjs"), "utf8"), /screens\/\$\{encodeURIComponent\(s\.id\)\}\/#ledger/);
});

test("no ledger: pages build without it and the agent API says so", () => {
  const root = fixtureRoot();
  const site = path.join(root, "site");
  addSnapshot(root, { sid: S(1), at: AT(1), commit: "1111", cells: { "title|default/landscape": { img: "A" } } });
  const r = spawnSync("python3", [path.join(SCRIPTS, "site/build-archive-index.py"), "--site", site],
    { encoding: "utf8", env: { ...process.env, PYTHONDONTWRITEBYTECODE: "1" } });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(JSON.parse(fs.readFileSync(path.join(site, "latest", "index.json"), "utf8")).ledger_url, null);
  assert.equal(JSON.parse(fs.readFileSync(path.join(site, "latest", "screens", "title.json"), "utf8")).history, undefined);
  assert.ok(!fs.existsSync(path.join(site, "screens", "ledger.json")));
  assert.doesNotMatch(fs.readFileSync(path.join(site, "screens", "title", "index.html"), "utf8"), /id="ledger"/);
});

test("publish.py folds the snapshot into the ledger after the diff and before the landing pages; the self-test checks it", () => {
  const pub = fs.readFileSync(path.join(SCRIPTS, "publish", "publish.py"), "utf8");
  const iDiff = pub.indexOf("build-snapshot-diff.py\"), \"--site\"");
  const iLedger = pub.indexOf("screen_history.update_ledger(");
  const iIndex = pub.lastIndexOf("build-archive-index.py");
  assert.ok(iDiff > 0 && iLedger > iDiff && iIndex > iLedger, "diff -> ledger -> index");
  assert.match(pub, /"screen-ledger\.json"/);
  const wf = fs.readFileSync(path.join(ROOT, ".github", "workflows", "test.yml"), "utf8");
  assert.match(wf, /state\/screen-ledger\.json/);
  // the committed ledger parses and covers the newest snapshot on disk
  const L = JSON.parse(fs.readFileSync(path.join(ROOT, "state", "screen-ledger.json"), "utf8"));
  assert.equal(L.schema, "apex-screen-ledger/1");
  const snaps = fs.readdirSync(path.join(ROOT, "site", "snapshots"));
  for (const s of snaps) assert.ok(L.applied.includes(s), `ledger has ${s}`);
});
