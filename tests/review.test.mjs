// Phone review page: pure logic (site/review/review-core.mjs) and the per-snapshot shell writer
// (scripts/site/review_pages.py via build-archive-index.py). No browser.
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import * as C from "../site/review/review-core.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const BASE = "https://x.github.io/a/snapshots/S/compare/";
const A = (h) => `../../../assets/${h.repeat(64)}.webp`;

const DATA = {
  pairs: [
    { id: "settings__landscape", screen: "settings", label: "Settings", viewport: "landscape", order: 2, pctChanged: 4, img: { default: A("a"), bryce: A("b"), defaultThumb: A("c") } },
    { id: "title__portrait", screen: "title", label: "Title", viewport: "portrait", order: 0, pctChanged: 30, img: { default: A("d"), bryce: A("e") } },
    { id: "title__landscape", screen: "title", label: "Title", viewport: "landscape", order: 0, pctChanged: 30, img: { default: A("1"), bryce: A("2") } },
  ],
  singles: [{ id: "hud__desktop", screen: "hud", label: "HUD", viewport: "desktop", order: 1, single: "default", img: { default: "web/default/desktop/hud.webp" } }],
};
const items = () => C.buildItems(DATA, BASE);

test("extractCompareData reads the apex-data block", () => {
  const html = `<html><script id="apex-data" type="application/json">${JSON.stringify(DATA)}</script><script>x</script>`;
  assert.deepEqual(C.extractCompareData(html), DATA);
  assert.throws(() => C.extractCompareData("<html></html>"), /apex-data/);
});

test("buildItems: one item per screen x form, ordered, full images resolved against compare/", () => {
  const it = items();
  assert.deepEqual(it.map((x) => x.key), ["title__landscape", "title__portrait", "hud__desktop", "settings__landscape"]);
  assert.equal(it[0].imgs.default, `https://x.github.io/a/assets/${"1".repeat(64)}.webp`);
  assert.equal(it[2].imgs.default, "https://x.github.io/a/snapshots/S/compare/web/default/desktop/hud.webp");
  assert.equal(it[2].imgs.bryce, undefined);
  assert.ok(!("defaultThumb" in it[3].imgs));
  assert.equal(it[3].imgs.default, `https://x.github.io/a/assets/${"a".repeat(64)}.webp`, "full image preferred over thumb");
  const thumbOnly = C.buildItems({ singles: [{ screen: "t", viewport: "landscape", img: { defaultThumb: "web/t.thumb.webp" } }] }, BASE);
  assert.equal(thumbOnly[0].imgs.default, BASE + "web/t.thumb.webp", "thumb-only single still reviewable");
});

test("buildItems: images carried from an earlier snapshot say which one (per profile)", () => {
  const e = (screen, stale) => ({ id: screen + "__desktop", screen, viewport: "desktop", src: { default: "a.webp", bryce: "b.webp", light: "c.webp" }, ...(stale ? { stale } : {}) });
  const items = C.buildItems({ pairs: [e("a", { from: "s1", profiles: ["light"] }), e("b", { from: "s1" }), e("c")] }, "https://x/compare/");
  assert.deepEqual(items.map((i) => i.old), [{ light: "s1" }, { default: "s1", bryce: "s1", light: "s1" }, {}]);
});

test("cells and hashes round-trip; deep link finds the screen and form", () => {
  assert.deepEqual(C.parseCell("bryce/landscape"), { profile: "bryce", form: "landscape" });
  assert.deepEqual(C.parseCell("portrait"), { profile: null, form: "portrait" });
  assert.deepEqual(C.parseCell(""), { profile: null, form: null });
  const h = C.buildHash("title", "bryce/portrait");
  assert.equal(h, "#screen=title&cell=bryce/portrait");
  assert.deepEqual(C.parseHash(h), { screen: "title", cell: "bryce/portrait" });
  assert.deepEqual(C.parseHash("#screen=title&cell=bryce%2Fportrait"), { screen: "title", cell: "bryce/portrait" });
  const it = items();
  assert.equal(C.findItem(it, "title", "bryce/portrait"), 1);
  assert.equal(C.findItem(it, "title", "desktop"), 0, "missing form falls back to the screen's first form");
  assert.equal(C.findItem(it, "title", "desktop", true), -1, "strict: the form must match");
  assert.equal(C.findItem(it, "title", "", true), 0, "strict without a form: first form");
  assert.equal(C.findItem(it, "nope", ""), -1);
  assert.equal(C.findItem(it, null, ""), -1);
});

test("parseChanges accepts the likely snapshot-diff shapes", () => {
  const base = "https://x.github.io/a/snapshots/S/changes.json";
  const a = C.parseChanges([{ id: "title__portrait", changed: true, before: { default: "../P/d.webp" } }, { screen: "settings", viewport: "landscape", status: "unchanged" }], base);
  assert.equal(a.get("title__portrait").changed, true);
  assert.equal(a.get("title__portrait").before.default, "https://x.github.io/a/snapshots/P/d.webp");
  assert.equal(a.get("settings__landscape").changed, false);
  const b = C.parseChanges({ changes: { "title/landscape": { pct: 0 }, "bryce/hud/desktop": { pct: 2.5 } } }, base);
  assert.equal(b.get("title__landscape").changed, false);
  assert.equal(b.get("hud__desktop").changed, true);
  const c = C.parseChanges({ screens: [{ screen: "title", cell: "bryce/portrait", status: "changed", note: "button moved" }] });
  assert.equal(c.get("title__portrait").note, "button moved");
  // Two cells of one screen x form: changed if either profile changed.
  const d = C.parseChanges({ cells: [{ screen: "t", cell: "default/landscape", changed: false }, { screen: "t", cell: "bryce/landscape", changed: true }] });
  assert.equal(d.get("t__landscape").changed, true);
  assert.equal(C.parseChanges(null), null);
  assert.equal(C.parseChanges({ foo: 1 }), null);
  assert.equal(C.parseChanges([]), null);
});

test("annotate: changes file wins, else compare with previous snapshot, else everything", () => {
  const prev = C.buildItems({ pairs: [DATA.pairs[1], { ...DATA.pairs[2], img: { default: A("1"), bryce: A("9") } }, DATA.pairs[0]] }, BASE);
  let it = items();
  assert.equal(C.annotate(it, { prevItems: prev, prevId: "P" }), "previous");
  const ch = Object.fromEntries(it.map((x) => [x.key, x.changed]));
  assert.deepEqual(ch, { title__landscape: true, title__portrait: false, hud__desktop: true, settings__landscape: false });
  assert.equal(it[0].before.bryce, `https://x.github.io/a/assets/${"9".repeat(64)}.webp`);
  assert.equal(it[0].beforeId, "P");
  assert.deepEqual(it[2].before, {});
  assert.deepEqual(C.applyFilter(it, { changedOnly: true }).map((x) => x.key), ["title__landscape", "hud__desktop"]);
  assert.deepEqual(C.applyFilter(it, { changedOnly: true, form: "desktop" }).map((x) => x.key), ["hud__desktop"]);
  assert.deepEqual(C.applyFilter(it, { form: "landscape" }).map((x) => x.key), ["title__landscape", "settings__landscape"]);

  it = items();
  assert.equal(C.annotate(it, { changes: new Map([["title__portrait", { changed: true, note: "n" }]]), prevItems: prev }), "changes");
  assert.deepEqual(it.filter((x) => x.changed).map((x) => x.key), ["title__portrait"]);
  it = items();
  assert.equal(C.annotate(it, {}), "none");
  assert.ok(it.every((x) => x.changed));
});

test("previousSnapshot and pickImage", () => {
  const h = { snapshots: [{ snapshot_id: "C" }, { snapshot_id: "B" }, { snapshot_id: "A" }] };
  assert.equal(C.previousSnapshot(h, "B").snapshot_id, "A");
  assert.equal(C.previousSnapshot(h, "A"), null);
  assert.equal(C.previousSnapshot(null, "A"), null);
  const it = { imgs: { default: "d" }, before: { bryce: "pb" } };
  assert.deepEqual(C.pickImage(it, "bryce"), { url: "d", profile: "default", when: "after" });
  assert.deepEqual(C.pickImage(it, "bryce", "before"), { url: "pb", profile: "bryce", when: "before" });
  assert.deepEqual(C.pickImage({ imgs: { bryce: "b" }, before: {} }, "bryce", "before"), { url: "b", profile: "bryce", when: "after" });
});

test("flagIssueUrl prefills title, label and body; no token", () => {
  const it = items()[0];
  it.before = { default: "https://x/p.webp" };
  const u = new URL(C.flagIssueUrl({ snapshotId: "2026-12-18-b6020dde34", sha: "b6020dde341227e98f3c5794a8f34e957b273e7e", item: it, cell: "bryce/landscape", reviewUrl: "https://x/review/#screen=title", prevId: "P" }));
  assert.equal(u.origin + u.pathname, "https://github.com/brycejmurrin/f1-game-ui-archive/issues/new");
  assert.equal(u.searchParams.get("title"), "review: title bryce/landscape @ 2026-12-18-b6020dde34");
  assert.equal(u.searchParams.get("labels"), "review-flag");
  const body = u.searchParams.get("body");
  assert.match(body, /https:\/\/github\.com\/brycejmurrin\/f1-game\/commit\/b6020dde341227e98f3c5794a8f34e957b273e7e/);
  assert.match(body, /- Default: https:\/\/x\.github\.io\/a\/assets\/1{64}\.webp/);
  assert.match(body, /- Bryce: /);
  assert.match(body, /- Before \(P\), Default: https:\/\/x\/p\.webp/);
  assert.match(body, /What looks wrong\?/);
  assert.match(body, /review\/#screen=title/);
  assert.doesNotMatch(u.href, /token|access_token/i);
  assert.ok(u.href.length < 8000);
});

test("reviewed state: storage failures are swallowed, flagged is sticky", () => {
  const mem = new Map();
  const ok = { getItem: (k) => mem.get(k) ?? null, setItem: (k, v) => mem.set(k, v) };
  const boom = { getItem() { throw new Error("SecurityError"); }, setItem() { throw new Error("QuotaExceeded"); } };
  assert.deepEqual(C.loadState(ok, "S"), {});
  let s = C.mark({}, "a", "seen");
  s = C.mark(s, "b", "flagged");
  s = C.mark(s, "b", "seen");
  assert.deepEqual(s, { a: "seen", b: "flagged" });
  assert.equal(C.saveState(ok, "S", s), true);
  assert.deepEqual(C.loadState(ok, "S"), s);
  assert.equal(mem.has("apexReview:S"), true);
  assert.deepEqual(C.loadState(boom, "S"), {});
  assert.equal(C.saveState(boom, "S", s), false);
  assert.deepEqual(C.loadState(null, "S"), {});
  mem.set("apexReview:T", "not json{");
  assert.deepEqual(C.loadState(ok, "T"), {});
  assert.deepEqual(C.counts([{ key: "a" }, { key: "b" }, { key: "c" }], s), { total: 3, seen: 2, flagged: 1 });
});

test("gestures: tap, swipe direction, pans when zoomed, pinch and pan clamps", () => {
  assert.equal(C.classifyGesture({ dx: 2, dy: 3, dt: 120 }), "tap");
  assert.equal(C.classifyGesture({ dx: 2, dy: 3, dt: 800 }), "none", "long press is not a tap");
  assert.equal(C.classifyGesture({ dx: -120, dy: 10, dt: 200, width: 393 }), "next");
  assert.equal(C.classifyGesture({ dx: 120, dy: -10, dt: 200, width: 852 }), "prev");
  assert.equal(C.classifyGesture({ dx: -120, dy: 100, dt: 200 }), "none", "diagonal is not a swipe");
  assert.equal(C.classifyGesture({ dx: -120, dy: 0, dt: 200, zoomed: true }), "none", "zoomed drag pans");
  assert.equal(C.classifyGesture({ dx: 1, dy: 1, dt: 100, zoomed: true }), "tap");
  assert.equal(C.pinchScale(1, 100, 250), 2.5);
  assert.equal(C.pinchScale(1, 100, 50), 1);
  assert.equal(C.pinchScale(2, 100, 1000), 6);
  assert.equal(C.pinchScale(2, 0, 10), 2);
  assert.deepEqual(C.clampPan(500, -500, 2, 400, 200), { tx: 200, ty: -100 });
  assert.deepEqual(C.clampPan(10, 10, 1, 400, 200), { tx: 0, ty: 0 });
});

test("build-archive-index writes a review page per snapshot with a compare site, and a Review button under More tools", () => {
  const site = fs.mkdtempSync(path.join(os.tmpdir(), "site-review-"));
  const mk = (sid, compare, date) => {
    const d = path.join(site, "snapshots", sid);
    fs.mkdirSync(path.join(d, "compare"), { recursive: true });
    fs.writeFileSync(path.join(d, "meta.json"), JSON.stringify({ snapshot_id: sid, sha: "ab".repeat(20), commit_date_utc: date }));
    if (compare) fs.writeFileSync(path.join(d, "compare", "index.html"), "<html></html>");
  };
  mk("2026-12-19-aaaaaaaaaa", true, "2026-12-19T01:00:00Z");
  mk("2026-12-18-bbbbbbbbbb", true, "2026-12-18T01:00:00Z");
  mk("2026-12-17-cccccccccc", false, "2026-12-17T01:00:00Z");
  fs.mkdirSync(path.join(site, "candidates", "pr-9-abc", "compare"), { recursive: true });
  fs.writeFileSync(path.join(site, "candidates", "pr-9-abc", "compare", "index.html"), "<html></html>");
  const r = spawnSync("python3", [path.join(ROOT, "scripts", "site", "build-archive-index.py"), "--site", site], { encoding: "utf8", env: { ...process.env, PYTHONDONTWRITEBYTECODE: "1" } });
  assert.equal(r.status, 0, r.stderr);
  const page = path.join(site, "snapshots", "2026-12-19-aaaaaaaaaa", "review", "index.html");
  const shell = fs.readFileSync(page, "utf8");
  assert.match(shell, /<script type="module" src="\.\.\/\.\.\/\.\.\/review\/review\.mjs"><\/script>/);
  assert.match(shell, /id="stage"/);
  assert.ok(fs.existsSync(path.join(site, "snapshots", "2026-12-18-bbbbbbbbbb", "review", "index.html")), "older snapshots are backfilled");
  assert.ok(!fs.existsSync(path.join(site, "snapshots", "2026-12-17-cccccccccc", "review")), "no compare site, no review page");
  assert.match(fs.readFileSync(path.join(site, "candidates", "pr-9-abc", "review", "index.html"), "utf8"), /review\/review\.mjs/, "candidates get a review page");
  const index = fs.readFileSync(path.join(site, "index.html"), "utf8");
  assert.match(index, /<a class="btn secondary" href="\.\/snapshots\/2026-12-19-aaaaaaaaaa\/review\/">Review<\/a>/);
  const hist = JSON.parse(fs.readFileSync(path.join(site, "history.json"), "utf8"));
  assert.equal(hist.snapshots[0].paths.review, "snapshots/2026-12-19-aaaaaaaaaa/review/");
  // The shared app files the shells point at exist in this repo's site/.
  for (const f of ["review.mjs", "review-core.mjs", "review.css"]) assert.ok(fs.existsSync(path.join(ROOT, "site", "review", f)), f);
});

// ---- agent flag path (scripts/agent/flag-screen.py) and baselines / candidates -----------------------------

const PYENV = { ...process.env, PYTHONDONTWRITEBYTECODE: "1" };
const FLAG = path.join(ROOT, "scripts", "agent", "flag-screen.py");

test("flag template: review page (JS) and flag-screen.py (Python) give identical issues", () => {
  const item = { screen: "settings", label: "Settings · Display", imgs: { default: "https://p/a.webp", bryce: "https://p/b.webp" }, before: { bryce: "https://p/c.webp" } };
  const ctxs = [
    { snapshotId: "2026-12-18-b6020dde34", sha: "ab".repeat(20), item, cell: "bryce/landscape", reviewUrl: "https://p/r/#screen=settings", prevId: "P" },
    { snapshotId: "cand-1", kind: "candidate", item: { ...item, before: {} }, cell: "default/portrait", note: "Toggle text clipped\nsecond line", crop: { x: 1, y: 2, w: 30, h: 40 } },
    { snapshotId: "S", item: { screen: "t", label: "T", imgs: { bryce: "u" } }, cell: "bryce/desktop", sourceRepo: "o/r", sha: "f".repeat(40), prevId: null },
  ];
  const code = `
import importlib.util, json, sys
spec = importlib.util.spec_from_file_location("flag_screen", ${JSON.stringify(FLAG)})
m = importlib.util.module_from_spec(spec); spec.loader.exec_module(m)
print(json.dumps([m.flag_issue(c) for c in json.load(sys.stdin)]))`;
  const r = spawnSync("python3", ["-c", code], { input: JSON.stringify(ctxs), encoding: "utf8", env: PYENV });
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(JSON.parse(r.stdout), ctxs.map((c) => C.flagIssue(c)));
  assert.match(C.flagIssue(ctxs[1]).body, /\*\*Candidate:\*\* `cand-1`/);
  assert.match(C.flagIssue(ctxs[1]).body, /\*\*Crop:\*\* x=1 y=2 w=30 h=40/);
});

test("resolveBaseline: ?base, then meta, then previous snapshot / latest for a candidate", () => {
  const history = { latest: "C", snapshots: [{ snapshot_id: "C" }, { snapshot_id: "B" }, { snapshot_id: "A" }] };
  assert.deepEqual(C.resolveBaseline({ sid: "B", history }), { id: "A", dir: "snapshots" });
  assert.equal(C.resolveBaseline({ sid: "A", history }), null);
  assert.deepEqual(C.resolveBaseline({ sid: "C", param: "A", history }), { id: "A", dir: "snapshots" });
  assert.deepEqual(C.resolveBaseline({ sid: "C", param: "candidates/x1", history }), { id: "x1", dir: "candidates" });
  assert.deepEqual(C.resolveBaseline({ kind: "candidates", sid: "x1", history }), { id: "C", dir: "snapshots" });
  assert.deepEqual(C.resolveBaseline({ kind: "candidates", sid: "x1", meta: { baseline: { snapshot_id: "B" } }, history }), { id: "B", dir: "snapshots" });
  assert.deepEqual(C.resolveBaseline({ kind: "candidates", sid: "x1", meta: { baseline_snapshot: "A" }, param: "B", history }), { id: "B", dir: "snapshots" }, "?base beats meta");
  assert.deepEqual(C.resolveBaseline({ sid: "B", param: "B", history }), { id: "A", dir: "snapshots" }, "self as base is ignored");
});

test("flag-screen.py: candidate vs its baseline, crop + note, json/url/title formats, exit 2 on unknowns", () => {
  const site = fs.mkdtempSync(path.join(os.tmpdir(), "site-flag-"));
  const entry = (kind, sid, meta, data) => {
    const d = path.join(site, kind, sid);
    fs.mkdirSync(path.join(d, "compare", "web", "default", "landscape"), { recursive: true });
    fs.writeFileSync(path.join(d, "meta.json"), JSON.stringify({ snapshot_id: sid, ...meta }));
    fs.writeFileSync(path.join(d, "compare", "index.html"), `<script id="apex-data" type="application/json">${JSON.stringify(data)}</script>`);
    return d;
  };
  entry("snapshots", "2026-12-18-aaaaaaaaaa", { commit_date_utc: "2026-12-18T01:00:00Z" }, { pairs: [{ screen: "settings", viewport: "landscape", label: "Settings", img: { default: A("1"), bryce: A("2") } }] });
  const seed = entry("snapshots", "2026-12-17-bbbbbbbbbb", { commit_date_utc: "2026-12-17T01:00:00Z" }, { singles: [{ screen: "settings", viewport: "landscape", img: { default: "web/default/landscape/settings.webp" } }] });
  fs.writeFileSync(path.join(seed, "compare", "web", "default", "landscape", "settings.webp"), "img-bytes");
  entry("candidates", "pr-123-abc", { sha: "cd".repeat(20), baseline: "2026-12-17-bbbbbbbbbb" }, { pairs: [{ screen: "settings", viewport: "landscape", label: "Settings", img: { default: "../../../assets/x.webp", bryce: "../../../assets/y.webp" } }] });
  const run = (...args) => spawnSync("python3", [FLAG, "--site", site, ...args], { encoding: "utf8", env: PYENV });

  let r = run("pr-123-abc", "settings", "bryce/landscape", "--note", "Labels overlap", "--crop", "10,20,300,40", "--format", "json");
  assert.equal(r.status, 0, r.stderr);
  const f = JSON.parse(r.stdout);
  assert.equal(f.title, "review: settings bryce/landscape @ pr-123-abc");
  assert.deepEqual(f.labels, ["review-flag"]);
  assert.match(f.body, /\*\*Candidate:\*\* `pr-123-abc`/);
  assert.match(f.body, /review\/#screen=settings&cell=bryce\/landscape/);
  assert.match(f.body, /\*\*Crop:\*\* x=10 y=20 w=300 h=40/);
  assert.match(f.body, /- Bryce: https:\/\/brycejmurrin\.github\.io\/f1-game-ui-archive\/assets\/y\.webp/);
  // Baseline's unpacked web/ image is linked by the content hash the Pages pack step stores it under.
  const sha = crypto.createHash("sha256").update("img-bytes").digest("hex");
  assert.ok(f.body.includes(`- Before (2026-12-17-bbbbbbbbbb), Default: https://brycejmurrin.github.io/f1-game-ui-archive/assets/${sha}.webp`), f.body);
  assert.match(f.body, /Labels overlap\n$/);

  r = run("snapshots/2026-12-18-aaaaaaaaaa", "settings", "--format", "title");
  assert.equal(r.stdout, "review: settings default/landscape @ 2026-12-18-aaaaaaaaaa\n");
  r = run("2026-12-18-aaaaaaaaaa", "settings", "landscape", "--base", "candidates/pr-123-abc");
  assert.match(r.stdout, /review\/\?base=candidates\/pr-123-abc#screen=settings/);
  assert.match(r.stdout, /- Before \(candidates\/pr-123-abc\), Default: .*assets\/x\.webp/);
  r = run("2026-12-18-aaaaaaaaaa", "settings", "bryce/landscape", "--format", "url");
  const u = new URL(r.stdout.trim());
  assert.equal(u.searchParams.get("labels"), "review-flag");
  assert.equal(u.searchParams.get("title"), "review: settings bryce/landscape @ 2026-12-18-aaaaaaaaaa");
  const out = path.join(site, "issue.md");
  assert.equal(run("2026-12-18-aaaaaaaaaa", "settings", "--out", out).status, 0);
  assert.match(fs.readFileSync(out, "utf8"), /\*\*What looks wrong\?\*\*/);

  assert.equal(run("nope", "settings").status, 2);
  assert.equal(run("2026-12-18-aaaaaaaaaa", "zzz").status, 2);
  assert.equal(run("2026-12-18-aaaaaaaaaa", "settings", "portrait").status, 2);
  assert.notEqual(run("2026-12-18-aaaaaaaaaa", "settings", "--crop", "1,2").status, 0);
});

// #129 W1: the review page was broken on Pages (⌂ and history.json at the domain root, changes.json never
// found, Next off-screen on a 390 px phone).
test("#129 W1: site root is two levels above the snapshot dir; changes/changes.json is looked up first", () => {
  const src = fs.readFileSync(path.join(ROOT, "site", "review", "review.mjs"), "utf8");
  assert.match(src, /const siteRoot = new URL\("\.\.\/\.\.\/", snapDir\);/);
  const snapDir = new URL("https://x.github.io/f1-game-ui-archive/snapshots/S/");
  assert.equal(new URL("../../", snapDir).href, "https://x.github.io/f1-game-ui-archive/");
  assert.equal(C.CHANGES_PATHS[0], "changes/changes.json");
});

test("#129 W1: build-snapshot-diff rows (one per screen x form x profile) give changed flags and per-profile befores", () => {
  const base = "https://x.github.io/a/snapshots/S/changes/changes.json";
  const json = { schema: "x", rows: [
    { key: "title|landscape|default", screen: "title", form: "landscape", profile: "default", status: "changed", before: "../../../assets/b1.webp" },
    { key: "title|landscape|bryce", screen: "title", form: "landscape", profile: "bryce", status: "unchanged", before: "../../../assets/b2.webp" },
    { key: "settings|landscape|default", screen: "settings", form: "landscape", profile: "default", status: "unstable" },
    { key: "settings|landscape|bryce", screen: "settings", form: "landscape", profile: "bryce", status: "unchanged" },
    { key: "title|ipad|bryce", screen: "title", form: "ipad", profile: "bryce", status: "added" },
  ] };
  const m = C.parseChanges(json, base);
  assert.equal(m.get("title__landscape").changed, true);
  assert.deepEqual(m.get("title__landscape").before, {
    default: "https://x.github.io/a/assets/b1.webp", bryce: "https://x.github.io/a/assets/b2.webp" });
  assert.equal(m.get("title__ipad").changed, true, "a form the page does not know yet still parses");
});

test("#129: form chips come from the data, so a new form (iPad) needs no page change", () => {
  const its = C.buildItems({ pairs: [
    { screen: "a", viewport: "ipad", order: 0, img: { default: "x.webp" } },
    { screen: "a", viewport: "desktop", order: 0, img: { default: "y.webp" } },
    { screen: "a", viewport: "landscape", order: 0, img: { default: "z.webp" } },
  ] }, BASE);
  assert.deepEqual(C.formsOf(its), ["landscape", "desktop", "ipad"], "known forms first, then the rest");
  assert.equal(C.formLabel("ipad-landscape"), "Ipad landscape");
  assert.deepEqual(C.parseCell("bryce/ipad", C.formsOf(its)), { profile: "bryce", form: "ipad" });
  assert.equal(C.findItem(its, "a", "default/ipad"), its.findIndex((x) => x.form === "ipad"));
  const shell = spawnSync("python3", ["-c", "import sys; sys.path.insert(0, 'scripts/site'); import review_pages; print(review_pages.review_shell('S'))"],
    { cwd: ROOT, encoding: "utf8" }).stdout;
  assert.match(shell, /data-form="" aria-pressed="true">Any form/);
  assert.doesNotMatch(shell, /data-form="(landscape|portrait|desktop)"/, "no hardcoded form chips");
  assert.match(shell, /id="mode" class="mode"/);
  const css = fs.readFileSync(path.join(ROOT, "site", "review", "review.css"), "utf8");
  assert.match(css, /\.bottom \.actions \.mode\{flex:0 1 auto;min-width:0/, "the mode toggle shrinks so Next stays on screen");
  assert.match(css, /\.chips button\{flex:none;/, "filter chips scroll sideways; squeezed, their labels overlap at 852x393");
});

// ---- the page itself (site/review/review.mjs), run in Node on a small stand-in DOM -------------------------
// Real browser behaviour is not needed here: which Before the page picks, what it says, and what Flag links.

const SITE = "https://x.github.io/a/";
const hex = (c) => `${c.repeat(64)}.webp`;
const img = (c) => `${SITE}assets/${hex(c)}`;
const comparePage = (d, b) => `<script id="apex-data" type="application/json">${JSON.stringify({ pairs: [
  { screen: "title", label: "Title", viewport: "landscape", order: 0, img: { default: `../../../assets/${hex(d)}`, bryce: `../../../assets/${hex(b)}` } }] })}</script>`;
const diffDoc = (snapshot, base, status, before, up = "../../../assets/") => ({ snapshot, base, rows: [
  { screen: "title", form: "landscape", profile: "bryce", status, ...(before ? { before: up + hex(before) } : {}) }] });

/** Open the review page at `url` over `files` ({site path: text or JSON}). */
async function openReview(t, url, files) {
  const els = new Map(), listeners = {}, missing = [];
  const element = () => { const attrs = {}, on = {}; return {
    style: {}, dataset: {}, className: "", textContent: "", innerHTML: "", title: "", href: "", hidden: false, disabled: false,
    setAttribute(k, v) { attrs[k] = String(v); }, getAttribute: (k) => attrs[k] ?? null, removeAttribute(k) { delete attrs[k]; if (k === "href") this.href = ""; },
    addEventListener: (type, fn) => { on[type] = fn; }, click() { if (!this.disabled) on.click?.({}); }, appendChild() {}, querySelectorAll: () => [] }; };
  const $ = (id) => { if (!els.has(id)) els.set(id, element()); return els.get(id); };
  const g = { location: new URL(url), history: { replaceState() {} }, window: {}, Image: class {}, addEventListener() {},
    document: { getElementById: $, createElement: element, querySelector: element, querySelectorAll: () => [], addEventListener: (type, fn) => { listeners[type] = fn; } },
    fetch: async (u) => { const k = String(u).slice(SITE.length), v = files[k]; if (v === undefined) missing.push(k);
      return { ok: v !== undefined, status: v === undefined ? 404 : 200, json: async () => (typeof v === "string" ? JSON.parse(v) : v), text: async () => v }; } };
  const old = Object.keys(g).map((k) => [k, Object.getOwnPropertyDescriptor(globalThis, k)]);
  for (const [k, value] of Object.entries(g)) Object.defineProperty(globalThis, k, { value, configurable: true, writable: true });
  t.after(() => { for (const [k, d] of old) if (d) Object.defineProperty(globalThis, k, d); else delete globalThis[k]; });
  await import(`${new URL("../site/review/review.mjs", import.meta.url)}?t=${openReview.n = (openReview.n || 0) + 1}`);
  for (let i = 0; i < 200 && !$("count").textContent && !$("msg").textContent; i++) await new Promise((r) => setTimeout(r, 5));
  const key = (k, tagName = "BODY") => { let prevented = false;
    listeners.keydown({ key: k, target: { tagName, closest: (q) => (q.split(",").includes(tagName.toLowerCase()) ? {} : null) }, preventDefault: () => { prevented = true; } }); return prevented; };
  return { $, key, missing, shown: () => $("img").src, tag: () => $("tag").textContent, flag: () => new URL($("flag").href).searchParams.get("body"),
    before: () => { $("mode").click(); key("ArrowUp"); } };
}

const reviewSite = (extra = {}) => ({
  "history.json": { latest: "C", snapshots: [{ snapshot_id: "C" }, { snapshot_id: "B" }, { snapshot_id: "A" }] },
  "snapshots/C/compare/index.html": comparePage("1", "c"), "snapshots/B/compare/index.html": comparePage("1", "b"),
  "snapshots/A/compare/index.html": comparePage("1", "a"), "snapshots/C/changes/changes.json": diffDoc("C", "B", "changed", "b"), ...extra });
const DEEP = "#screen=title&cell=bryce/landscape";

test("#129 W1: ?base= decides the Before picture, the Changed flag and the Flag link, not the default diff", async (t) => {
  // The default diff (C vs B) must not stand in for the chosen baseline A.
  const p = await openReview(t, `${SITE}snapshots/C/review/?base=A${DEEP}`, reviewSite());
  p.before();
  assert.equal(p.shown(), img("a"));
  assert.match(p.tag(), /BASELINE \(A\)/);
  assert.ok(p.flag().includes(`- Before (A), Bryce: ${img("a")}`), p.flag());
  assert.ok(!p.flag().includes(img("b")), "no picture of another snapshot in the issue");
});

test("#129 W1: ?base= reads the diff made against that baseline when there is one", async (t) => {
  const p = await openReview(t, `${SITE}snapshots/C/review/?base=A${DEEP}`,
    reviewSite({ "snapshots/C/changes/vs-A/changes.json": diffDoc("C", "A", "unchanged", "a", "../../../../assets/") }));
  assert.equal(p.$("src").textContent, "changes: snapshot diff");
  assert.doesNotMatch(p.$("ttl").textContent, /changed/);
  p.before();
  assert.equal(p.shown(), img("a"));
});

test("#129 W1: a chosen baseline that is not on the site shows no Before at all, and says so", async (t) => {
  const p = await openReview(t, `${SITE}snapshots/C/review/?base=GONE${DEEP}`, reviewSite());
  assert.equal(p.$("mode").disabled, true, "no Before to switch to");
  p.before();
  assert.equal(p.shown(), img("1"), "a tap still shows the other profile of this snapshot");
  assert.doesNotMatch(p.tag(), /BASELINE|new screen/);
  assert.match(p.$("src").textContent, /GONE is not on this site/);
  assert.doesNotMatch(p.flag(), /- Before/);
});

test("#129 W1: with one kept snapshot, the default diff names the pruned Before", async (t) => {
  const history = { latest: "C", snapshots: [{ snapshot_id: "C" }] };
  for (const q of ["", "?base=B", "?base=C"]) {  // none, the diff's own (pruned) base, and the page itself (ignored)
    const p = await openReview(t, `${SITE}snapshots/C/review/${q}${DEEP}`, reviewSite({ "history.json": history, "snapshots/B/compare/index.html": undefined }));
    p.before();
    assert.equal(p.shown(), img("b"), q);
    assert.match(p.tag(), /\(B\)/, q);
    assert.ok(p.flag().includes(`- Before (B), Bryce: ${img("b")}`), p.flag());
    if (!q) assert.deepEqual(p.missing.filter((f) => f !== "snapshots/C/meta.json"), [], "never asks for the pruned snapshot");
  }
  const same = await openReview(t, `${SITE}snapshots/C/review/${DEEP}`, reviewSite({ "history.json": history, "snapshots/C/changes/changes.json": diffDoc("C", "B", "unchanged") }));
  same.before();
  assert.doesNotMatch(same.tag(), /new screen/, "an unchanged screen without a kept picture is not new");
});

test("#129 W1: a candidate's Before is the snapshot its diff was made against, not the latest", async (t) => {
  const p = await openReview(t, `${SITE}candidates/x1/review/${DEEP}`, reviewSite({
    "candidates/x1/compare/index.html": comparePage("1", "e"), "candidates/x1/changes/changes.json": diffDoc("x1", "B", "changed", "b") }));
  p.before();
  assert.equal(p.shown(), img("b"));
  assert.match(p.tag(), /BASELINE \(B\)/);
  assert.ok(p.flag().includes(`- Before (B), Bryce: ${img("b")}`), p.flag());
  assert.ok(p.flag().includes(`- Before (B), Default: ${img("1")}`), p.flag());
});

test("review page: Space on a focused button presses it; anywhere else it toggles the picture", async (t) => {
  const p = await openReview(t, `${SITE}snapshots/C/review/${DEEP}`, reviewSite());
  assert.equal(p.key(" ", "BUTTON"), false, "left to the browser, which presses the button");
  assert.equal(p.shown(), img("c"));
  assert.equal(p.key(" "), true);
  assert.equal(p.shown(), img("1"));
});
