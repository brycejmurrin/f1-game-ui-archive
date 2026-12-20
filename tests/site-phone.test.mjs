// node --test tests/*.test.mjs — the archive's own pages on a 390 px phone (#129 W1, W6, W14, W15), in headless
// Chromium, served under /f1-game-ui-archive/ like GitHub Pages so a link one level too high shows up as a 404.
// Runs on a packed copy of this repo's site/ (the deploy steps). Skipped when Playwright is not installed.
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
let chromium = null, devices = null;
try { ({ chromium, devices } = createRequire(import.meta.url)("playwright")); } catch { /* not installed */ }
const SNAP_DIR = path.join(ROOT, "site/snapshots");
const SID = (fs.existsSync(SNAP_DIR) ? fs.readdirSync(SNAP_DIR) : [])
  .filter((s) => /^\d{4}-\d{2}-\d{2}-[0-9a-f]+/.test(s) && fs.existsSync(path.join(SNAP_DIR, s, "compare/index.html")))
  .sort().reverse()[0];
const TYPES = { ".html": "text/html", ".webp": "image/webp", ".jpg": "image/jpeg", ".png": "image/png", ".json": "application/json",
  ".svg": "image/svg+xml", ".mjs": "text/javascript", ".js": "text/javascript", ".css": "text/css", ".md": "text/markdown" };
const PREFIX = "/f1-game-ui-archive";

function serve(dir) {
  const srv = http.createServer((req, res) => {
    const u = decodeURIComponent(new URL(req.url, "http://x").pathname);
    if (!u.startsWith(PREFIX + "/")) { res.writeHead(404); return res.end(); }
    let p = path.join(dir, u.slice(PREFIX.length));
    if (!p.startsWith(dir)) { res.writeHead(403); return res.end(); }
    if (fs.existsSync(p) && fs.statSync(p).isDirectory()) p = path.join(p, "index.html");
    if (!fs.existsSync(p)) { res.writeHead(404); return res.end(); }
    res.writeHead(200, { "content-type": TYPES[path.extname(p)] || "application/octet-stream" });
    if (req.method === "HEAD") return res.end();
    fs.createReadStream(p).pipe(res);
  });
  return new Promise((r) => srv.listen(0, "127.0.0.1", () => r(srv)));
}

test("archive pages on a 390 px phone: review works, digest lazy-loads, compare deep link, changes page",
  { skip: (!chromium && "needs playwright (preinstalled in Claude Code cloud sessions)") || (!SID && "no snapshots in site/"), timeout: 300000 }, async () => {
  const site = fs.mkdtempSync(path.join(os.tmpdir(), "site-phone-"));
  fs.cpSync(path.join(ROOT, "site"), site, { recursive: true });
  for (const [s, a] of [["build-compare-site.py", ["--pack-site", site]], ["build-archive-index.py", ["--site", site]]]) {
    const r = spawnSync("python3", [path.join(ROOT, "scripts", "site", s), ...a], { encoding: "utf8" });
    assert.equal(r.status, 0, r.stderr);
  }
  const srv = await serve(site);
  const BASE = `http://127.0.0.1:${srv.address().port}${PREFIX}/snapshots/${SID}/`;
  const browser = await chromium.launch();
  const open = async (url) => {
    const ctx = await browser.newContext(devices["iPhone 13"]);
    const page = await ctx.newPage();
    const bad = [], errs = [], imgs = [];
    page.on("console", (m) => { if (m.type() === "error") errs.push(m.text()); });
    page.on("pageerror", (e) => errs.push(String(e)));
    page.on("response", (r) => {
      if (r.status() >= 400) bad.push(`${r.status()} ${r.url()}`);
      if (/\.(webp|jpg|png)$/.test(new URL(r.url()).pathname)) imgs.push(r.url());
    });
    await page.goto(url, { waitUntil: "networkidle" });
    await page.waitForTimeout(500);
    return { ctx, page, bad, errs, imgs };
  };
  try {
    // W1: review page
    {
      const { ctx, page, bad, errs } = await open(BASE + "review/");
      const r = await page.evaluate(() => ({
        home: document.getElementById("home").href, src: document.getElementById("src").textContent,
        next: document.getElementById("next").getBoundingClientRect().right, W: document.documentElement.clientWidth,
        forms: [...document.querySelectorAll("[data-form]")].map((b) => b.dataset.form) }));
      assert.deepEqual(bad, [], "no 404s");
      assert.deepEqual(errs, [], "no console errors");
      assert.ok(r.home.endsWith(PREFIX + "/"), `⌂ goes to the archive root, not the domain root: ${r.home}`);
      if (fs.existsSync(path.join(SNAP_DIR, SID, "changes/changes.json"))) assert.equal(r.src, "changes: snapshot diff");
      assert.ok(r.next <= r.W, `Next is on screen (${r.next} <= ${r.W})`);
      assert.ok(r.forms.length > 1 && r.forms[0] === "", `form chips from the data: ${r.forms}`);
      await ctx.close();
    }
    // W6: digest pages fetch only the sheets near the first screen
    for (const f of ["digest/", "digest/all.html"]) {
      if (!fs.existsSync(path.join(SNAP_DIR, SID, f.endsWith("/") ? f + "index.html" : f))) continue;
      const { ctx, page, bad, errs, imgs } = await open(BASE + f);
      const n = await page.evaluate(() => document.querySelectorAll("main img").length);
      assert.deepEqual([bad, errs], [[], []]);
      if (n > 8) assert.ok(imgs.length < n / 2, `${f}: ${imgs.length} of ${n} sheets loaded on open`);
      await ctx.close();
    }
    // W14: compare stats wording, and #pair= brings the pair on screen
    {
      const html = fs.readFileSync(path.join(site, "snapshots", SID, "compare/index.html"), "utf8");
      const id = JSON.parse(/<script id="apex-data" type="application\/json">([\s\S]*?)<\/script>/.exec(html)[1]).pairs.slice(-1)[0].id;
      const { ctx, page, errs } = await open(BASE + "compare/#pair=" + encodeURIComponent(id));
      const r = await page.evaluate(() => ({ sel: document.getElementById("screenSel").value, top: document.getElementById("stage").getBoundingClientRect().top,
        h: innerHeight, stats: document.getElementById("summary").textContent, scrollW: document.documentElement.scrollWidth }));
      assert.deepEqual(errs, []);
      assert.equal(r.sel, id);
      assert.ok(r.top >= 0 && r.top < r.h, `deep-linked pair on screen (stage top ${r.top})`);
      assert.match(r.stats, /Default vs Bryce differ/);
      assert.doesNotMatch(r.stats, /Changed \d/);
      assert.equal(r.scrollW, 390, "no horizontal page scroll");
      await ctx.close();
      const plain = await open(BASE + "compare/");
      const top = await plain.page.evaluate(() => document.getElementById("stage").getBoundingClientRect().top);
      assert.ok(top < 664, `an image starts on the first screen (stage top ${top})`);
      await plain.ctx.close();
    }
    // W15: changes page
    if (fs.existsSync(path.join(SNAP_DIR, SID, "changes/index.html"))) {
      const { ctx, page, bad, errs, imgs } = await open(BASE + "changes/");
      const r = await page.evaluate(() => ({ cards: document.querySelectorAll("#list .card").length, scrollW: document.documentElement.scrollWidth,
        box: (document.querySelector("[data-bx]") || { getBoundingClientRect: () => ({ width: 24 }) }).getBoundingClientRect().width }));
      assert.deepEqual([bad, errs], [[], []]);
      assert.equal(r.scrollW, 390);
      assert.ok(r.box >= 24, `checkbox ${r.box}px`);
      if (r.cards > 4) assert.ok(imgs.length <= 6, `only the first cards load images (${imgs.length} for ${r.cards} cards)`);
      await ctx.close();
    }
  } finally {
    await browser.close();
    srv.close();
    fs.rmSync(site, { recursive: true, force: true });
  }
});
