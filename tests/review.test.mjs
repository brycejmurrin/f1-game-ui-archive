// Phone review page: pure logic (site/review/review-core.mjs) and the per-snapshot shell writer
// (scripts/review_pages.py via build-archive-index.py). No browser.
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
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

test("build-archive-index writes a review page per snapshot with a compare site, and a Review latest button", () => {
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
  const r = spawnSync("python3", [path.join(ROOT, "scripts", "build-archive-index.py"), "--site", site], { encoding: "utf8", env: { ...process.env, PYTHONDONTWRITEBYTECODE: "1" } });
  assert.equal(r.status, 0, r.stderr);
  const page = path.join(site, "snapshots", "2026-12-19-aaaaaaaaaa", "review", "index.html");
  const shell = fs.readFileSync(page, "utf8");
  assert.match(shell, /<script type="module" src="\.\.\/\.\.\/\.\.\/review\/review\.mjs"><\/script>/);
  assert.match(shell, /id="stage"/);
  assert.ok(fs.existsSync(path.join(site, "snapshots", "2026-12-18-bbbbbbbbbb", "review", "index.html")), "older snapshots are backfilled");
  assert.ok(!fs.existsSync(path.join(site, "snapshots", "2026-12-17-cccccccccc", "review")), "no compare site, no review page");
  const index = fs.readFileSync(path.join(site, "index.html"), "utf8");
  assert.match(index, /<a class="btn review" href="\.\/snapshots\/2026-12-19-aaaaaaaaaa\/review\/">Review latest<\/a>/);
  const hist = JSON.parse(fs.readFileSync(path.join(site, "history.json"), "utf8"));
  assert.equal(hist.snapshots[0].paths.review, "snapshots/2026-12-19-aaaaaaaaaa/review/");
  // The shared app files the shells point at exist in this repo's site/.
  for (const f of ["review.mjs", "review-core.mjs", "review.css"]) assert.ok(fs.existsSync(path.join(ROOT, "site", "review", f)), f);
});
