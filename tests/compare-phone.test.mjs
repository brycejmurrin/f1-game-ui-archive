// node --test tests/*.test.mjs — the compare page on an iPhone 15 (393x852 and 852x393, touch), in headless
// Chromium: Prev/Next and thumb taps keep the page still (#27), a vertical swipe on the frame scrolls and a
// pinch zooms while a horizontal drag still moves the wipe (#28), the diff-lens cache stays bounded (#29),
// plus #30/#32 checks. Runs on a packed copy of this repo's site/ (the deploy step re-renders the pages).
// Skipped when Playwright is not installed (CI's check job); run locally before changing the page.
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
let chromium = null;
try { ({ chromium } = createRequire(import.meta.url)("playwright")); } catch { /* not installed */ }
// Whatever snapshots site/ holds, newest first (#90 C: retention keeps only the newest, so pinned ids
// went missing and the test skipped silently). Same order as the old pin: [newest, ..., oldest].
const SNAP_DIR = path.join(ROOT, "site/snapshots");
const SNAPS = (fs.existsSync(SNAP_DIR) ? fs.readdirSync(SNAP_DIR) : [])
  .filter((s) => /^\d{4}-\d{2}-\d{2}-[0-9a-f]+$/.test(s) && fs.existsSync(path.join(SNAP_DIR, s, "compare/index.html")))
  .sort().reverse().slice(0, 2);
const TYPES = { ".html": "text/html", ".webp": "image/webp", ".png": "image/png", ".json": "application/json", ".svg": "image/svg+xml" };

function serve(dir) {
  const srv = http.createServer((req, res) => {
    let p = path.join(dir, decodeURIComponent(new URL(req.url, "http://x").pathname));
    if (!p.startsWith(dir)) { res.writeHead(403); return res.end(); }
    if (fs.existsSync(p) && fs.statSync(p).isDirectory()) p = path.join(p, "index.html");
    if (!fs.existsSync(p)) { res.writeHead(404); return res.end(); }
    res.writeHead(200, { "content-type": TYPES[path.extname(p)] || "application/octet-stream" });
    fs.createReadStream(p).pipe(res);
  });
  return new Promise((r) => srv.listen(0, "127.0.0.1", () => r(srv)));
}

test("compare page on iPhone 15: scroll, pinch, wipe, lens, strip, hash, pills, nav",
  { skip: (!chromium && "needs playwright (preinstalled in Claude Code cloud sessions)") || (!SNAPS.length && "no snapshots in site/"), timeout: 300000 }, async () => {
  const site = fs.mkdtempSync(path.join(os.tmpdir(), "phone-site-"));
  fs.cpSync(path.join(ROOT, "site"), site, { recursive: true });
  const pk = spawnSync("python3", [path.join(ROOT, "scripts/site/build-compare-site.py"), "--pack-site", site], { encoding: "utf8" });
  assert.equal(pk.status, 0, pk.stderr);
  const srv = await serve(site);
  const BASE = `http://127.0.0.1:${srv.address().port}`;
  const browser = await chromium.launch();
  const out = [];
  try {
    const ok = (name, pass, detail) => { out.push({ name, pass, detail }); if (process.env.PHONE_LOG) console.log((pass ? "PASS " : "FAIL ") + name + "  " + JSON.stringify(detail)); };
    for (const sid of SNAPS) for (const [w, h] of [[393, 852], [852, 393]]) {
      const tag = `${sid.slice(-10)} ${w}x${h}`;
      const ctx = await browser.newContext({ viewport: { width: w, height: h }, hasTouch: true, isMobile: true, deviceScaleFactor: 3 });
      const page = await ctx.newPage();
      const errs = []; page.on("pageerror", (e) => errs.push(String(e)));
      await page.goto(`${BASE}/snapshots/${sid}/compare/`); await page.waitForTimeout(400);
      const cdp = await ctx.newCDPSession(page);
      const split = () => page.evaluate(() => getComputedStyle(document.getElementById("stage")).getPropertyValue("--split").trim());
      async function tapAt(sel) {
        const b = await page.locator(sel).boundingBox(); const x = b.x + b.width / 2, y = b.y + b.height / 2;
        await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y }] });
        await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
        await page.waitForTimeout(150);
      }
      async function pinch(x, y) {
        const tp = (a) => [{ x: x - a, y, id: 0 }, { x: x + a, y, id: 1 }];
        await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: tp(20) });
        for (let i = 1; i <= 15; i++) { await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: tp(20 + i * 8) }); await page.waitForTimeout(16); }
        await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
        await page.waitForTimeout(300);
      }
      const stageIntoView = async () => { await page.evaluate(() => { scrollTo(0, 0); document.getElementById("stage").scrollIntoView({ block: "center" }); }); await page.waitForTimeout(150);
        const b = await page.locator("#stage").boundingBox(); const top = Math.max(b.y, 0), bot = Math.min(b.y + b.height, h);
        return { b, cx: b.x + b.width / 2, cy: (top + bot) / 2, sy: await page.evaluate(() => scrollY) }; };
      async function drag(x0, y0, x1, y1, steps = 12) {
        await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: x0, y: y0 }] });
        for (let i = 1; i <= steps; i++) {
          await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x: x0 + (x1 - x0) * i / steps, y: y0 + (y1 - y0) * i / steps }] });
          await page.waitForTimeout(16);
        }
        await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
        await page.waitForTimeout(300);
      }
      // #27 Prev/Next do not scroll the page; strip not rebuilt
      await page.evaluate(() => { document.getElementById("nextBtn").scrollIntoView({ block: "center" }); window.__s0 = document.getElementById("strip").children[0]; window.__sy = scrollY; });
      for (let i = 0; i < 3; i++) await tapAt("#nextBtn");
      const r27 = await page.evaluate(() => ({ scrollY, before: window.__sy, stageTop: document.getElementById("stage").getBoundingClientRect().top, same: document.getElementById("strip").children[0] === window.__s0,
        cur: document.querySelector('#strip [aria-current="true"]')?.dataset.id, sel: document.getElementById("screenSel").value }));
      ok(`${tag} #27 Next x3 keeps page scroll`, r27.scrollY === r27.before && r27.same && r27.cur === r27.sel, r27);
      // strip in the middle, tap a visible thumb: strip stays put
      await page.evaluate(() => { const s = document.getElementById("strip"); s.scrollIntoView({ block: "center" }); s.scrollLeft = s.scrollWidth / 2; });
      await page.waitForTimeout(100);
      const before = await page.evaluate(() => { const s = document.getElementById("strip"), r = s.getBoundingClientRect();
        const t = [...s.children].find((c) => { const b = c.getBoundingClientRect(); return b.left > r.left + 10 && b.right < r.right - 10; });
        window.__pick = t.dataset.id; window.__top = r.top; return { left: s.scrollLeft, id: t.dataset.id }; });
      await tapAt(`#strip [data-id="${before.id}"]`);
      const after = await page.evaluate(() => ({ left: document.getElementById("strip").scrollLeft, cur: document.querySelector('#strip [aria-current="true"]')?.dataset.id, dy: Math.round(document.getElementById("strip").getBoundingClientRect().top - window.__top) }));
      ok(`${tag} #27 thumb tap keeps strip scroll`, Math.abs(after.left - before.left) <= 104 && after.cur === before.id && Math.abs(after.dy) <= 2, { before, after });
      // #28 vertical swipe on the stage scrolls the page; wipe unchanged
      let st = await stageIntoView();
      await drag(st.cx, st.cy + 60, st.cx + 3, st.cy - 90);
      const v = await page.evaluate(() => scrollY) - st.sy, sv = await split();
      ok(`${tag} #28 vertical swipe on stage scrolls page`, v > 30 && sv === "50%", { scrolledBy: v, split: sv });
      // horizontal drag moves the wipe (#14 stays fixed)
      st = await stageIntoView(); const b2 = st.b, y2 = st.cy;
      await drag(b2.x + b2.width * 0.5, y2, b2.x + b2.width * 0.75, y2 + 4);
      const sh = parseFloat(await split());
      ok(`${tag} #28 horizontal drag moves wipe to ~75%`, Math.abs(sh - 75) <= 3, { split: sh });
      // pinch-zoom over the stage
      st = await stageIntoView(); await pinch(st.cx, st.cy);
      const scale = await page.evaluate(() => visualViewport.scale);
      ok(`${tag} #28 pinch-zoom over stage zooms`, scale > 1.2, { scale });
      await ctx.close();
    }
    // #29 lens LRU + #32 checks, portrait phone
    {
      const ctx = await browser.newContext({ viewport: { width: 393, height: 852 }, hasTouch: true, isMobile: true, deviceScaleFactor: 3 });
      const page = await ctx.newPage(); const errs = []; page.on("pageerror", (e) => errs.push(String(e)));
      await page.goto(`${BASE}/snapshots/${SNAPS[SNAPS.length - 1]}/compare/#diff=1`); await page.waitForTimeout(500);
      for (let i = 0; i < 20; i++) { await page.click("#nextBtn"); await page.waitForTimeout(120); }
      await page.waitForTimeout(800);
      const r = await page.evaluate(() => { const c = document.getElementById("diffCv"); const x = c.getContext("2d");
        let nz = 0; if (c.width) { const d = x.getImageData(0, 0, c.width, c.height).data; for (let i = 3; i < d.length; i += 4000) if (d[i]) nz++; }
        return { size: window.__apexCompare && window.__apexCompare.diffCacheSize(), w: c.width, h: c.height, nz }; });
      ok("#29 diff lens: cache <= 3 after 20 Next, last pair painted", r.size <= 3 && r.w > 0 && r.nz > 0, r);
      // #32.3 malformed hash
      await page.goto(`${BASE}/snapshots/${SNAPS[0]}/compare/#pair=%E0&mode=fade`); await page.reload(); await page.waitForTimeout(400);
      const hs = await page.evaluate(() => ({ thumbs: document.getElementById("strip").children.length, img: !!document.getElementById("imgA").getAttribute("src") }));
      ok("#32.3 #pair=%E0 still renders", hs.thumbs > 0 && hs.img, hs);
      // #32.1 pills: only values that have pairs
      const pills = await page.evaluate(() => { const D = JSON.parse(document.getElementById("apex-data").textContent);
        const vps = [...document.querySelectorAll("#vpPills [data-vp]")].map((b) => b.dataset.vp).filter((v) => v !== "all");
        const areas = [...document.querySelectorAll("#areaPills [data-area]")].map((b) => b.dataset.area).filter((v) => v !== "all");
        const bad = vps.filter((v) => !D.pairs.some((p) => p.viewport === v)).concat(areas.filter((a) => a === "__shaped" ? !D.pairs.some((p) => p.bryceShaped) : !D.pairs.some((p) => p.area === a)));
        return { vps, areas, bad }; });
      ok("#32.1 no 0-pair pills", pills.bad.length === 0, pills);
      // #32.2 empty combination in sbs mode leaves no old images
      const e = await page.evaluate(async () => {
        document.querySelector('#modeSeg [data-mode="sbs"]').click();
        const D = JSON.parse(document.getElementById("apex-data").textContent);
        const vps = [...document.querySelectorAll("#vpPills [data-vp]")].map((b) => b.dataset.vp).filter((v) => v !== "all");
        const areas = [...document.querySelectorAll("#areaPills [data-area]")].map((b) => b.dataset.area).filter((v) => v !== "all" && v !== "__shaped");
        for (const v of vps) for (const a of areas) if (!D.pairs.some((p) => p.viewport === v && p.area === a)) {
          document.querySelector(`#vpPills [data-vp="${v}"]`).click(); document.querySelector(`#areaPills [data-area="${CSS.escape(a)}"]`).click();
          return { combo: v + "/" + a, sbsA: document.getElementById("sbsA").getAttribute("src"), stageHidden: document.querySelector(".stagewrap").hidden, empty: !document.getElementById("empty").hidden };
        }
        return { combo: null };
      });
      ok("#32.2 empty filter in side-by-side clears images", e.combo === null || (!e.sbsA && e.stageHidden && e.empty), e);
      ok("no page errors", errs.length === 0, errs);
      // #30 nav + identity
      await page.goto(`${BASE}/snapshots/${SNAPS[0]}/compare/`); await page.waitForTimeout(300);
      const id = await page.evaluate(() => ({ title: document.title, links: [...document.querySelectorAll("#crumbs a")].map((a) => a.getAttribute("href")), sub: document.getElementById("sub").textContent, commit: document.querySelector("#sub a")?.href }));
      ok("#30 nav links, title and commit link", id.links.includes("../../../") && /[0-9a-f]{10}/.test(id.title) && /commit\/[0-9a-f]{40}$/.test(id.commit || ""), id);
      await page.click("#crumbs a"); await page.waitForTimeout(300);
      ok("#30 ← Archive opens the landing page", new URL(page.url()).pathname === "/", page.url());
      await ctx.close();
    }
  } finally {
    await browser.close(); srv.close(); fs.rmSync(site, { recursive: true, force: true });
  }
  const failed = out.filter((o) => !o.pass);
  assert.deepEqual(failed, [], failed.map((f) => f.name + " " + JSON.stringify(f.detail)).join("\n"));
});
