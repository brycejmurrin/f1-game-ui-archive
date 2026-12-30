// Screenshot gallery (scripts/site/gallery.py via build-archive-index.py, app in site/gallery/) and the simpler
// landing page. Builds a fixture site; the browser part is skipped without Playwright.
// GALLERY_SHOTS=<dir> also saves phone (390x844) and desktop (1280x800) screenshots of the grid and viewer.
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import * as C from "../site/gallery/gallery-core.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SCRIPTS = path.join(ROOT, "scripts");
const PYENV = { ...process.env, PYTHONDONTWRITEBYTECODE: "1" };
let chromium = null;
try { ({ chromium } = createRequire(import.meta.url)("playwright")); } catch { /* not installed */ }

// A 1x1 webp; distinct bytes per name are not needed: the gallery only links files by name.
const WEBP = Buffer.from("UklGRiIAAABXRUJQVlA4IBYAAAAwAQCdASoBAAEADsD+JaQAA3AAAAAA", "base64");
const H = (c) => c.repeat(64);
const A = (c) => `../../../assets/${H(c)}.webp`;
const NEW = "2026-12-19-bbbbbbbbbb";
const OLD = "2026-12-18-aaaaaaaaaa";

function pair(screen, label, area, viewport, order, imgs) {
  return { id: `${screen}__${viewport}`, screen, label, area, viewport, order, img: imgs };
}

/** Two snapshots; the newest has a digest marking settings/portrait as changed. */
function fixture() {
  const site = fs.mkdtempSync(path.join(os.tmpdir(), "gallery-site-"));
  fs.mkdirSync(path.join(site, "assets"), { recursive: true });
  const used = "0123456789abcdef";
  for (const c of used) fs.writeFileSync(path.join(site, "assets", H(c) + ".webp"), WEBP);
  const data = {
    areas: ["Main Menus", "Settings", "In-Race / Post-Race"],
    pairs: [
      pair("title", "Title / main menu", "Main Menus", "portrait", 0, { default: A("0"), bryce: A("1"), defaultThumb: A("2"), bryceThumb: A("3") }),
      pair("title", "Title / main menu", "Main Menus", "desktop", 0, { default: A("4"), bryce: A("5") }),
      pair("settings", "Settings", "Settings", "portrait", 0, { default: A("6"), bryce: A("7"), defaultThumb: A("8"), bryceThumb: A("9") }),
      pair("settings", "Settings", "Settings", "landscape", 0, { default: A("a"), bryce: A("b") }),
      pair("hud", "In-race HUD", "In-Race / Post-Race", "landscape", 1, { default: A("c"), bryce: A("d") }),
      pair("results", "Results", "In-Race / Post-Race", "landscape", 0, { default: A("e"), bryce: A("f") }),
    ],
    singles: [{ id: "solo__desktop", screen: "solo", label: "Solo <b>", area: "Settings", viewport: "desktop", single: "bryce", order: 3, img: { bryce: "web/bryce/desktop/solo.webp" } }],
  };
  for (const [sid, date] of [[OLD, "2026-12-18T01:00:00Z"], [NEW, "2026-12-19T01:00:00Z"]]) {
    const d = path.join(site, "snapshots", sid);
    fs.mkdirSync(path.join(d, "compare", "web", "bryce", "desktop"), { recursive: true });
    fs.writeFileSync(path.join(d, "compare", "web", "bryce", "desktop", "solo.webp"), Buffer.concat([WEBP, Buffer.from(sid)]));
    fs.writeFileSync(path.join(d, "meta.json"), JSON.stringify({ snapshot_id: sid, sha: sid.slice(-10).repeat(4), short_sha: sid.slice(-10),
      commit_date_utc: date, captured_at_pt: "Sat Dec 19, 2026, 2:00 AM PT", stats: { pairs: 6 }, compare: { path: "compare/" } }));
    fs.writeFileSync(path.join(d, "compare", "index.html"), `<html><script id="apex-data" type="application/json">${JSON.stringify(data)}</script></html>`);
  }
  fs.mkdirSync(path.join(site, "snapshots", NEW, "digest"));
  fs.writeFileSync(path.join(site, "snapshots", NEW, "digest", "digest.json"), JSON.stringify({
    previous: OLD, counts: { changed_screens: 1, new_screens: 0 },
    screens: { settings: { cells: { "bryce/portrait": { status: "changed" }, "default/portrait": { status: "same" }, "default/landscape": { status: "same" } } },
      title: { cells: { "default/portrait": { status: "same" } } } } }));
  return site;
}

function build(site) {
  const r = spawnSync("python3", [path.join(SCRIPTS, "site/build-archive-index.py"), "--site", site], { encoding: "utf8", env: PYENV });
  assert.equal(r.status, 0, r.stderr);
}
const read = (site, rel) => fs.readFileSync(path.join(site, rel), "utf8");
const galleryData = (html) => JSON.parse(html.match(/<script id="gallery-data" type="application\/json">(.*?)<\/script>/s)[1]);

/** Relative href/src in an html page that do not resolve to a file (directories resolve to index.html). */
function dangling(site, rel) {
  const p = path.join(site, rel);
  const bad = [];
  for (const [, u] of read(site, rel).matchAll(/(?:href|src)="([^"]*)"/g)) {
    if (!u || /^(https?:|mailto:|data:|#)/.test(u)) continue;
    let t = path.resolve(path.dirname(p), u.split(/[#?]/)[0]);
    if (fs.existsSync(t) && fs.statSync(t).isDirectory()) t = path.join(t, "index.html");
    if (!fs.existsSync(t)) bad.push(`${rel}: ${u}`);
  }
  return bad;
}

test("gallery builds from a fixture: groups (HUD apart), forms, order, changed dots", () => {
  const site = fixture();
  build(site);
  const html = read(site, "latest/gallery/index.html");
  const d = galleryData(html);
  assert.equal(d.snapshot, NEW);
  assert.equal(d.previous, OLD);
  assert.equal(d.changedScreens, 1);
  assert.deepEqual(d.groups.map((g) => g.id), ["Main Menus", "Settings", "In-Race / Post-Race", "HUD"]);
  assert.equal(d.groups[2].label, "In-Race/Post-Race");
  assert.deepEqual(d.forms, ["portrait", "landscape", "desktop"]);
  assert.deepEqual(d.screens.map((s) => s.id), ["title", "settings", "solo", "results", "hud"]);
  assert.equal(d.screens.find((s) => s.id === "hud").group, "HUD");
  const set = d.screens.find((s) => s.id === "settings");
  assert.equal(set.f.portrait.c, 1, "changed in a profile of the form -> dot");
  assert.ok(!set.f.landscape.c);
  assert.equal(set.f.portrait.dt, H("8") + ".webp", "thumbs used for the grid");
  assert.equal(set.f.landscape.dt, H("a") + ".webp", "no thumb: the full image");
  const solo = d.screens.find((s) => s.id === "solo");
  assert.equal(solo.f.desktop.b, `../../snapshots/${NEW}/compare/web/bryce/desktop/solo.webp`, "unpacked image: path, not copied");
  assert.ok(!("d" in solo.f.desktop));
  assert.ok(!fs.readdirSync(path.join(site, "latest", "gallery")).some((f) => /\.(webp|png|jpe?g)$/.test(f)), "no images duplicated");
  assert.deepEqual(fs.readdirSync(path.join(site, "assets")).length, 16, "no new assets");
});

test("every gallery image URL resolves; landing, latest/ and gallery have 0 dangling links", () => {
  const site = fixture();
  build(site);
  const d = galleryData(read(site, "latest/gallery/index.html"));
  const gal = path.join(site, "latest", "gallery");
  let n = 0;
  for (const s of d.screens) for (const f of Object.keys(s.f)) {
    const im = C.cellImages(d, s, f);
    for (const k of ["default", "bryce", "defaultThumb", "bryceThumb"]) {
      if (!im[k]) continue;
      n++;
      assert.ok(fs.existsSync(path.resolve(gal, im[k])), `${s.id}/${f} ${k}: ${im[k]}`);
    }
  }
  assert.ok(n >= 20, `checked ${n} image URLs`);
  for (const rel of ["index.html", "latest/index.html", "latest/gallery/index.html"]) assert.deepEqual(dangling(site, rel), [], rel);
  for (const f of ["gallery.mjs", "gallery-core.mjs", "gallery.css"]) assert.ok(fs.existsSync(path.join(site, "gallery", f)), f);
});

test("landing: Browse screenshots is the first action, snapshot line, other tools in one More tools disclosure", () => {
  const site = fixture();
  build(site);
  const html = read(site, "index.html");
  const hero = html.slice(html.indexOf('<section class="card hero"'), html.indexOf("</section>"));
  const links = [...hero.matchAll(/<a [^>]*href="([^"]+)"/g)].map((m) => m[1]);
  assert.equal(links[0], "./latest/gallery/", "gallery link first");
  assert.match(hero, /<a class="btn browse" id="browse" href="\.\/latest\/gallery\/">Browse screenshots<\/a>/);
  assert.match(hero, /class="meta snapline"[^>]*><code>bbbbbbbbbb<\/code> &middot; Sat Dec 19, 2026, 2:00 AM PT &middot; 6 pairs &middot; 1 screen changed</);
  const more = hero.slice(hero.indexOf('<details class="more"'));
  assert.match(more, /<summary>More tools<\/summary>/);
  for (const t of ["Compare", "Review", "Screen history"]) assert.match(more, new RegExp(`>${t}</a>`), t);
  assert.ok(hero.indexOf("Browse screenshots") < hero.indexOf("<details"), "tools come after the gallery button");
  const latest = read(site, "latest/index.html");
  assert.match(latest, /http-equiv="refresh" content="0; url=gallery\/"/, "latest/ opens the gallery");
});

test("#129 W18: screens a form leaves out by design are counted next to the gallery's per-form total", () => {
  const D = { screens: [{ id: "a" }, { id: "hudmock-x", na: { portrait: "no portrait layout" } }, { id: "hudmock-y", na: { portrait: "no portrait layout" } }] };
  assert.equal(C.naCountNote(D, "portrait", "Portrait"), " (+2 not in Portrait by design)");
  assert.equal(C.naCountNote(D, "landscape"), "");
});

test("cells not shot at this build: an old-image badge, no stand-in for a missing one, both listed", () => {
  const d = { assets: "A/", lost: [
    { screen: "garage", profile: "bryce", form: "desktop", state: "carried", from: "s1", in_a_row: 3 },
    { screen: "newone", profile: "bryce", form: "desktop", state: "missing", from: null, in_a_row: 1 }] };
  const im = C.cellImages(d, { f: { desktop: { d: "x.webp", b: "y.webp", o: { b: "s1" } } } }, "desktop");
  assert.deepEqual(im.old, { bryce: "s1" });
  assert.equal(C.oldBadge(im, "default"), null);
  assert.match(C.oldBadge(im, "bryce").title, /Not shot at this build.*s1/);
  assert.ok(C.oldBadge(im, "both"));
  assert.ok(C.isMissing(d, "newone", "desktop", "bryce"));
  assert.ok(!C.isMissing(d, "newone", "desktop", "default") && !C.isMissing(d, "garage", "desktop", "bryce") && !C.isMissing({}, "garage", "desktop", "bryce"));
  assert.deepEqual(C.lostNotes(d, "desktop").map((n) => n.text), ["Bryce: older image, from s1 (3 snapshots in a row)", "Bryce: no image"]);
  assert.deepEqual(C.lostNotes(d, "portrait"), []);
});

test("hash routes parse and round-trip", () => {
  assert.deepEqual(C.parseHash("#settings/portrait/bryce"), { screen: "settings", form: "portrait", profile: "bryce" });
  assert.deepEqual(C.parseHash("#/settings/desktop/both"), { screen: "settings", form: "desktop", profile: "both" });
  assert.deepEqual(C.parseHash("#hud"), { screen: "hud", form: null, profile: null });
  assert.deepEqual(C.parseHash("#hud/sideways/nobody"), { screen: "hud", form: null, profile: null });
  assert.deepEqual(C.parseHash("#a%E0/portrait"), { screen: "a%E0", form: "portrait", profile: null }, "bad escapes do not throw");
  assert.equal(C.parseHash(""), null);
  assert.equal(C.parseHash("#"), null);
  assert.equal(C.buildHash("hudmock-all-on-tv", "landscape", "default"), "#hudmock-all-on-tv/landscape/default");
  for (const h of ["#settings/portrait/bryce", "#a%20b/desktop/both"]) {
    const r = C.parseHash(h);
    assert.equal(C.buildHash(r.screen, r.form, r.profile), h);
  }
});

test("core helpers: default form, filter, step, swipe, toggle", () => {
  assert.equal(C.defaultForm(390), "portrait");
  assert.equal(C.defaultForm(1280), "desktop");
  assert.equal(C.defaultForm(390, ["landscape", "desktop"]), "landscape");
  const S = [{ id: "title", label: "Title", area: "Main Menus", group: "Main Menus", f: { portrait: {} } },
    { id: "settings", label: "Settings — Audio", area: "Settings", group: "Settings", f: { portrait: {}, desktop: {} } }];
  assert.deepEqual(C.filterScreens(S, { form: "desktop" }).map((s) => s.id), ["settings"]);
  assert.deepEqual(C.filterScreens(S, { q: "AUDIO set" }).map((s) => s.id), ["settings"]);
  assert.deepEqual(C.filterScreens(S, { group: "Main Menus" }).map((s) => s.id), ["title"]);
  assert.equal(C.step(S, "settings", 1), 0, "wraps");
  assert.equal(C.step(S, "title", -1), 1);
  assert.equal(C.swipeDir(-120, 10, 200), 1);
  assert.equal(C.swipeDir(120, 10, 200), -1);
  assert.equal(C.swipeDir(60, 80, 200), 0, "vertical drag is not a swipe");
  assert.equal(C.toggleProfile("default"), "bryce");
  assert.equal(C.toggleProfile("both"), "both");
  assert.equal(C.imgUrl({ assets: "../../assets/" }, H("a") + ".webp"), `../../assets/${H("a")}.webp`);
});

function serve(dir) {
  const TYPES = { ".html": "text/html", ".webp": "image/webp", ".mjs": "text/javascript", ".css": "text/css", ".json": "application/json" };
  const srv = http.createServer((req, res) => {
    let p = path.join(dir, decodeURIComponent(new URL(req.url, "http://x").pathname));
    if (fs.existsSync(p) && fs.statSync(p).isDirectory()) p = path.join(p, "index.html");
    if (!p.startsWith(dir) || !fs.existsSync(p)) { res.writeHead(404); return res.end(); }
    res.writeHead(200, { "content-type": TYPES[path.extname(p)] || "application/octet-stream" });
    fs.createReadStream(p).pipe(res);
  });
  return new Promise((r) => srv.listen(0, "127.0.0.1", () => r(srv)));
}

test("gallery in a browser: phone grid + viewer (swipe, tap toggle, deep link), desktop keys, no horizontal scroll",
  { skip: !chromium && "needs playwright (preinstalled in Claude Code cloud sessions)", timeout: 120000 }, async () => {
  // The repo's own site when it has snapshots (real screenshots), else the fixture.
  let site = fixture();
  if (fs.existsSync(path.join(ROOT, "site", "snapshots")) && fs.readdirSync(path.join(ROOT, "site", "snapshots")).length) {
    site = fs.mkdtempSync(path.join(os.tmpdir(), "gallery-real-"));
    for (const d of ["assets", "snapshots", "gallery", "review"]) fs.cpSync(path.join(ROOT, "site", d), path.join(site, d), { recursive: true });
  }
  build(site);
  const shots = process.env.GALLERY_SHOTS;
  if (shots) fs.mkdirSync(shots, { recursive: true });
  const srv = await serve(site);
  const B = `http://127.0.0.1:${srv.address().port}`;
  const browser = await chromium.launch();
  try {
    // phone
    for (const [w, h] of [[390, 844], [360, 740]]) {
      const ctx = await browser.newContext({ viewport: { width: w, height: h }, isMobile: true, hasTouch: true, deviceScaleFactor: shots ? 2 : 1 });
      const page = await ctx.newPage();
      const errs = []; page.on("pageerror", (e) => errs.push(String(e)));
      await page.goto(`${B}/latest/`);
      await page.waitForSelector(".card");
      assert.match(page.url(), /\/latest\/gallery\/$/);
      const g = await page.evaluate(() => ({ sw: document.documentElement.scrollWidth,
        cols: getComputedStyle(document.getElementById("grid")).gridTemplateColumns.split(" ").length,
        form: document.querySelector('#forms [aria-pressed="true"]').dataset.f,
        small: [...document.querySelectorAll("button, .ic, .card")].filter((b) => b.offsetParent && b.getBoundingClientRect().height < 44).length,
        lazy: [...document.querySelectorAll(".thumbs img")].every((i) => i.loading === "lazy") }));
      assert.equal(g.sw, w, "no horizontal scroll");
      assert.equal(g.cols, 2, "2 columns on phones");
      assert.equal(g.form, "portrait", "portrait by default on phones");
      assert.equal(g.small, 0, "44px touch targets");
      assert.ok(g.lazy);
      if (shots && w === 390) await page.screenshot({ path: path.join(shots, "gallery-phone.png") });
      await page.tap(".card >> nth=0");
      await page.waitForSelector("#viewer:not([hidden])");
      const first = await page.evaluate(() => location.hash);
      assert.match(first, /^#[^/]+\/portrait\/default$/);
      await page.waitForTimeout(300);
      if (shots && w === 390) await page.screenshot({ path: path.join(shots, "viewer-phone.png") });
      // tap toggles profile
      const box = await page.locator("#vStage").boundingBox();
      await page.touchscreen.tap(box.x + box.width / 2, box.y + box.height / 2);
      await page.waitForTimeout(150);
      assert.match(await page.evaluate(() => location.hash), /\/bryce$/, "tap: Default -> Bryce");
      // swipe left -> next screen
      const cdp = await ctx.newCDPSession(page);
      const y = box.y + box.height / 2;
      await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: box.x + box.width * 0.8, y }] });
      await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x: box.x + box.width * 0.5, y }] });
      await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x: box.x + box.width * 0.2, y }] });
      await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
      await page.waitForTimeout(150);
      const second = await page.evaluate(() => location.hash);
      assert.notEqual(second.split("/")[0], first.split("/")[0], "swipe moves to the next screen");
      if (shots && w === 390) {
        await page.tap('#vProfiles [data-p="both"]'); await page.waitForTimeout(300);
        await page.screenshot({ path: path.join(shots, "viewer-both-phone.png") });
      }
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), w);
      await page.tap("#vClose");
      await page.waitForSelector("#viewer[hidden]", { state: "attached" });
      // deep link
      await page.goto(`${B}/latest/gallery/${second.split("/")[0] + "/portrait/both"}`);
      await page.waitForSelector("#viewer:not([hidden])");
      const dl = await page.evaluate(() => ({ figs: document.querySelectorAll("#vStage figure").length, form: document.getElementById("vStage").dataset.form }));
      assert.equal(dl.figs, 2, "deep link: both profiles side by side");
      assert.deepEqual(errs, []);
      await ctx.close();
    }
    // desktop
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: shots ? 2 : 1 });
    const page = await ctx.newPage();
    await page.goto(`${B}/latest/gallery/`);
    await page.waitForSelector(".card");
    const d = await page.evaluate(() => ({ cols: getComputedStyle(document.getElementById("grid")).gridTemplateColumns.split(" ").length,
      form: document.querySelector('#forms [aria-pressed="true"]').dataset.f }));
    assert.ok(d.cols >= 3, "more columns on wide screens");
    assert.equal(d.form, "desktop", "desktop form by default on wide screens");
    if (shots) await page.screenshot({ path: path.join(shots, "gallery-desktop.png") });
    await page.click(".card >> nth=0");
    await page.waitForSelector("#viewer:not([hidden])");
    const h0 = await page.evaluate(() => location.hash);
    await page.keyboard.press("ArrowRight");
    assert.notEqual(await page.evaluate(() => location.hash), h0, "arrow keys move");
    await page.keyboard.press("ArrowLeft");
    assert.equal(await page.evaluate(() => location.hash), h0);
    await page.waitForTimeout(300);
    if (shots) await page.screenshot({ path: path.join(shots, "viewer-desktop.png") });
    await page.keyboard.press("Escape");
    await page.waitForSelector("#viewer[hidden]", { state: "attached" });
    await page.goto(`${B}/`);
    const first = await page.evaluate(() => document.querySelector("main a.btn").getAttribute("href"));
    assert.equal(first, "./latest/gallery/", "landing: gallery is the first action on desktop too");
    assert.ok(await page.evaluate(() => document.getElementById("moreTools").open), "desktop keeps the tool row open");
    await ctx.close();
  } finally {
    await browser.close(); srv.close();
  }
});
