// candidate-safety.mjs: what reaches Pages from a candidate capture (#37 residual 2).
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { checkRaw, exportRaw, hardenHtml, hardenTree, isArchiveScript } from "../scripts/capture/candidate-safety.mjs";
import { buildCandidate } from "../scripts/capture/capture-candidate.mjs";

const EVIL = `</script><script>alert(1)</script><img src=x onerror=alert(2)>"'<!--`;
const THEME = `(function(){try{var t=localStorage.getItem("apexArchiveTheme");if(t==="light"||t==="dark")document.documentElement.setAttribute("data-theme",t);}catch(e){}})();`;
const page = (body) => `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>t</title><script>${THEME}</script></head><body>${body}</body></html>`;
const csp = (html) => html.match(/<meta http-equiv="Content-Security-Policy" content="([^"]*)">/)?.[1];

test("hardenHtml: CSP right after <meta charset>, script-src = hashes of archive scripts only", () => {
  const out = hardenHtml(page(`<script id="d" type="application/json">{"a":1}</script><script type="module" src="../../../review/review.mjs"></script>`));
  assert.match(out, /^<!doctype html><html lang="en"><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy"/);
  const c = csp(out);
  assert.match(c, /script-src 'self' 'sha256-[A-Za-z0-9+/=]{44}'$/);
  for (const d of ["object-src 'none'", "base-uri 'none'", "form-action 'none'"]) assert.ok(c.includes(d), d);
  assert.doesNotMatch(c, /unsafe-inline'[^;]*$|script-src[^;]*unsafe/, "no unsafe-inline for scripts");
});

test("hardenHtml fails closed: a non-archive inline script, a foreign script src, a page not from a template", () => {
  assert.throws(() => hardenHtml(page(`<script>alert(1)</script>`)), /not archive template text/);
  assert.throws(() => hardenHtml(page(`<script>${"x".repeat(40)}</script>`)), /not archive template text/);
  assert.throws(() => hardenHtml(page(`<script src="https://evil.example/x.js"></script>`)), /external script/);
  assert.throws(() => hardenHtml(`<p>x</p>${page("")}`), /does not start/);
  assert.equal(isArchiveScript("alert(1)"), false);
  assert.equal(isArchiveScript(THEME), true);
});

test("checkRaw / exportRaw: screenshots and JSON only", () => {
  const t = fs.mkdtempSync(path.join(os.tmpdir(), "raw-"));
  const cap = path.join(t, "cap");
  fs.mkdirSync(path.join(cap, "images/default/portrait"), { recursive: true });
  fs.mkdirSync(path.join(cap, "raw/shots"), { recursive: true });
  fs.writeFileSync(path.join(cap, "raw/index.html"), "<script>alert(1)</script>");   // layout-audit's own gallery
  fs.writeFileSync(path.join(cap, "images/default/portrait/title.png"), Buffer.from("89504e470d0a1a0a00", "hex"));
  for (const f of ["capture.json", "ui-flow-map.json"]) fs.writeFileSync(path.join(cap, f), "{}");
  assert.throws(() => checkRaw(cap), /raw: not capture data/);
  exportRaw(cap, path.join(t, "out"));
  assert.deepEqual(fs.readdirSync(path.join(t, "out")).sort(), ["capture.json", "images", "ui-flow-map.json"]);
  assert.deepEqual(checkRaw(path.join(t, "out")), { files: 3, bytes: 13 });
});

test("hardenTree: CSP on every page, unknown file types and active SVG refused", () => {
  const t = fs.mkdtempSync(path.join(os.tmpdir(), "hard-"));
  fs.mkdirSync(path.join(t, "a"));
  fs.writeFileSync(path.join(t, "a/index.html"), page("x"));
  fs.writeFileSync(path.join(t, "a/m.svg"), "<svg><text>ok</text></svg>");
  assert.deepEqual(hardenTree(t), { pages: 1 });
  assert.ok(csp(fs.readFileSync(path.join(t, "a/index.html"), "utf8")));
  fs.writeFileSync(path.join(t, "x.js"), "alert(1)");
  assert.throws(() => hardenTree(t), /\.js is not published/);
  fs.rmSync(path.join(t, "x.js"));
  fs.writeFileSync(path.join(t, "a/m.svg"), "<svg onload=alert(1)></svg>");
  assert.throws(() => hardenTree(t), /active SVG/);
});

const havePillow = () => spawnSync("python3", ["-c", "import PIL, numpy"]).status === 0;
test("buildCandidate rebuilds every page from data alone; hostile labels stay text under the CSP", { skip: !havePillow() && "needs Pillow + numpy" }, () => {
  const t = fs.mkdtempSync(path.join(os.tmpdir(), "candbuild-"));
  const cap = path.join(t, "capture"), out = path.join(t, "site/candidates/c1"), site = path.join(t, "site");
  for (const p of ["default", "bryce"]) {
    fs.mkdirSync(path.join(cap, "images", p, "landscape"), { recursive: true });
    spawnSync("python3", ["-c", `from PIL import Image; Image.new("RGB",(40,20),(${p === "bryce" ? 200 : 10},0,0)).save("${path.join(cap, "images", p, "landscape", "title.png")}")`]);
  }
  const sha = "0123456789".repeat(4);
  fs.writeFileSync(path.join(cap, "ui-flow-map.json"), JSON.stringify({ nodes: [{ id: "title", label: EVIL, category: "Main Menus" }], edges: [] }));
  fs.writeFileSync(path.join(cap, "lint.json"), JSON.stringify({ sha, cells: [{ screen: "title", profile: "default", form: "landscape", viewport: "ios-iphone-landscape",
    vw: 40, vh: 20, findings: [{ rule: "clipped", sev: "error", el: EVIL, text: EVIL, box: [1, 1, 5, 5], detail: EVIL }] }] }));
  const cells = JSON.parse(fs.readFileSync(path.join(path.dirname(new URL(import.meta.url).pathname), "../config/capture.json"), "utf8")).cells;
  fs.writeFileSync(path.join(cap, "capture.json"), JSON.stringify({ sha, shots: 2, cells: cells.slice(0, 2), seconds: 1, layout_audit_exit: 0, skipped: [] }));
  const candFile = path.join(t, "candidate.json");
  fs.writeFileSync(candFile, JSON.stringify({ id: "c1", ref: EVIL, sha, dirty: false, base_snapshot: "none", base_sha: "0123456",
    changed_files: [EVIL], screen_selection: { spec: "title", mode: "some", screens: ["title"], reasons: { "*": EVIL } } }));
  buildCandidate({ capDir: cap, candFile, out, commit: { subject: EVIL, time: 1766000000 }, baseSnapshot: "none", review: false, harden: true, site });
  const pages = [];
  const walk = (d) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); if (e.isDirectory()) walk(p); else if (p.endsWith(".html")) pages.push(p); } };
  walk(out);
  assert.ok(pages.some((p) => p.endsWith("compare/index.html")) && pages.some((p) => p.endsWith("ui-flow-map.html")), pages.join(" "));
  for (const p of pages) {
    const html = fs.readFileSync(p, "utf8");
    assert.ok(csp(html), `${p}: no CSP`);
    assert.doesNotMatch(html, /<script>alert\(1\)<\/script>|<img src=x onerror/, `${p}: hostile label rendered as markup`);
  }
});

test("deploy-time candidate review pages (review_pages.py) carry the CSP and no inline script; snapshot pages unchanged", () => {
  const t = fs.mkdtempSync(path.join(os.tmpdir(), "revcsp-"));
  for (const k of ["candidates", "snapshots"]) {
    fs.mkdirSync(path.join(t, k, "x/compare"), { recursive: true });
    fs.writeFileSync(path.join(t, k, "x/compare/index.html"), "");
  }
  const py = `import sys; sys.path.insert(0, 'scripts/site'); import review_pages as r; r.write_review_pages(sys.argv[1], ['x'], 'candidates'); r.write_review_pages(sys.argv[1], ['x'])`;
  const r = spawnSync("python3", ["-c", py, t], { encoding: "utf8", cwd: path.join(path.dirname(new URL(import.meta.url).pathname), "..") });
  assert.equal(r.status, 0, r.stderr);
  const cand = fs.readFileSync(path.join(t, "candidates/x/review/index.html"), "utf8");
  assert.match(csp(cand), /script-src 'self'$/);
  assert.doesNotMatch(cand.replace(/<script type="module" src="[^"]*"><\/script>/g, ""), /<script/i);
  assert.equal(csp(fs.readFileSync(path.join(t, "snapshots/x/review/index.html"), "utf8")), undefined);
});
