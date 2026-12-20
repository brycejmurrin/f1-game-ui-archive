// candidate-safety.mjs — what may reach Pages from a candidate capture (#37 residual 2).
//
// A candidate's capture job runs unreviewed f1-game code (any branch or PR), so nothing it builds is
// trusted: the publish job takes only DATA from it (checkRaw: PNG screenshots plus JSON) and rebuilds
// every page with archive templates (capture-candidate.mjs buildCandidate). hardenTree then checks the
// rebuilt site/candidates/<id>/ and gives every HTML page a Content-Security-Policy whose script-src
// lists only the hashes of inline scripts that are archive template text (found verbatim in scripts/):
// a data string that broke out of its block into a <script>, an inline handler or a javascript: URL
// cannot run, and an unknown inline script fails the publish instead.
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const SEG = /^[A-Za-z0-9_][A-Za-z0-9._-]{0,127}$/;
const PNG_SIG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
export const RAW_LIMITS = { files: 20000, bytes: 1024 ** 3, jsonBytes: 64 * 1024 ** 2 };

/**
 * The capture data the publish job accepts (capture.mjs --out): exactly
 *   capture.json, ui-flow-map.json, [lint.json], images/<profile>/<form>/<screen>.png, [dom/<profile>/<form>/<screen>.json]
 * Plain files only (no symlinks), safe names, PNG signature checked, every JSON parsed. Throws.
 */
export function checkRaw(dir, limits = RAW_LIMITS) {
  let files = 0, bytes = 0;
  const bad = (rel, why) => { throw new Error(`capture/${rel}: ${why}`); };
  const file = (p, rel) => {
    const st = fs.lstatSync(p);
    if (!st.isFile()) bad(rel, "not a plain file");
    files++; bytes += st.size;
    if (files > limits.files) throw new Error(`capture: more than ${limits.files} files`);
    if (bytes > limits.bytes) throw new Error(`capture: more than ${limits.bytes} bytes`);
    if (rel.endsWith(".json")) {
      if (st.size > limits.jsonBytes) bad(rel, "JSON too large");
      try { JSON.parse(fs.readFileSync(p, "utf8")); } catch (e) { bad(rel, `not JSON (${e.message})`); }
    } else if (rel.endsWith(".png")) {
      const fd = fs.openSync(p, "r"), head = Buffer.alloc(8);
      fs.readSync(fd, head, 0, 8, 0); fs.closeSync(fd);
      if (!head.equals(PNG_SIG)) bad(rel, "not a PNG");
    } else bad(rel, "unexpected file type");
  };
  const tree = (sub, ext) => {   // <sub>/<profile>/<form>/<screen><ext>
    const walk = (p, rel, depth) => {
      if (!fs.lstatSync(p).isDirectory()) bad(rel, "expected a directory");
      for (const name of fs.readdirSync(p)) {
        const r = `${rel}/${name}`;
        if (depth < 2) { if (!SEG.test(name)) bad(r, "bad name"); walk(path.join(p, name), r, depth + 1); continue; }
        if (!name.endsWith(ext) || !SEG.test(name.slice(0, -ext.length))) bad(r, `expected <screen>${ext}`);
        file(path.join(p, name), r);
      }
    };
    walk(path.join(dir, sub), sub, 0);
  };
  const TOP = { "capture.json": "need", "ui-flow-map.json": "need", "lint.json": "opt", images: "need", dom: "opt" };
  const names = fs.readdirSync(dir);
  for (const n of names) if (!(n in TOP)) bad(n, "not capture data (allowed: " + Object.keys(TOP).join(", ") + ")");
  for (const [n, how] of Object.entries(TOP)) if (how === "need" && !names.includes(n)) bad(n, "missing");
  for (const n of ["capture.json", "ui-flow-map.json", "lint.json"]) if (names.includes(n)) file(path.join(dir, n), n);
  tree("images", ".png");
  if (names.includes("dom")) tree("dom", ".json");
  return { files, bytes };
}

/** Copy only checkRaw's allow-list from a capture.mjs --out dir (the capture job; the raw-* layout-audit dirs stay behind). */
export function exportRaw(capDir, dst) {
  fs.mkdirSync(dst, { recursive: true });
  for (const n of ["capture.json", "ui-flow-map.json", "lint.json"])
    if (fs.existsSync(path.join(capDir, n))) fs.copyFileSync(path.join(capDir, n), path.join(dst, n));
  for (const [sub, ext] of [["images", ".png"], ["dom", ".json"]]) {
    const src = path.join(capDir, sub);
    if (!fs.existsSync(src)) continue;
    for (const p of fs.readdirSync(src)) for (const f of fs.readdirSync(path.join(src, p))) {
      const d = path.join(src, p, f);
      if (!fs.statSync(d).isDirectory()) continue;
      for (const s of fs.readdirSync(d)) {
        if (!s.endsWith(ext)) continue;
        fs.mkdirSync(path.join(dst, sub, p, f), { recursive: true });
        fs.copyFileSync(path.join(d, s), path.join(dst, sub, p, f, s));
      }
    }
  }
  checkRaw(dst);
}

// ---- rebuilt pages: CSP + archive-only scripts -------------------------------------------------

let corpus = null;
/** Every archive source under scripts/ (where the page templates live), as one string. */
function archiveSource() {
  if (corpus) return corpus;
  const parts = [];
  const walk = (d) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) { if (!["snapshots", "candidates", "assets", "node_modules"].includes(e.name)) walk(p); }
      else if (/\.(py|mjs|js)$/.test(e.name)) parts.push(fs.readFileSync(p, "utf8"));
    }
  };
  walk(path.join(ROOT, "scripts"));
  corpus = parts.join("\n\u0000\n");
  return corpus;
}

/** Is this inline script archive template text (verbatim, or as written inside a Python f-string / with <\/script>)? */
export function isArchiveScript(body, src = archiveSource()) {
  if (body.trim().length < 20) return false;
  const variants = [body, body.replaceAll("</script>", "<\\/script>"), body.replaceAll("{", "{{").replaceAll("}", "}}")];
  return variants.some((v) => src.includes(v));
}

const JS_TYPES = new Set(["", "module", "text/javascript", "application/javascript", "text/ecmascript", "application/ecmascript"]);
export const CSP_BASE = [
  "default-src 'self'", "img-src 'self' data: blob:", "style-src 'self' 'unsafe-inline'", "font-src 'self'",
  "connect-src 'self'", "media-src 'self'", "object-src 'none'", "base-uri 'none'", "form-action 'none'", "frame-src 'none'",
];

/**
 * One rebuilt page with its CSP meta first in <head>. Throws when an executable inline script is not
 * archive template text, or the page does not start like an archive template.
 */
export function hardenHtml(html, { src, file = "page" } = {}) {
  const head = html.match(/^\s*<!doctype html>\s*<html\b[^>]*>\s*<head>/i);
  if (!head) throw new Error(`${file}: does not start with <!doctype html><html><head>`);
  const hashes = [];
  for (const m of html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script\s*>/gi)) {
    const attrs = m[1], body = m[2];
    const type = (attrs.match(/\btype\s*=\s*["']?([^"'\s>]*)/i)?.[1] || "").toLowerCase();
    if (!JS_TYPES.has(type)) continue;   // data block (application/json): never executed
    if (/\bsrc\s*=/i.test(attrs)) {
      const s = attrs.match(/\bsrc\s*=\s*["']([^"']*)["']/i)?.[1] || "";
      if (!/^(\.\.?\/)+[\w./-]+\.m?js$/.test(s)) throw new Error(`${file}: external script ${s || attrs.trim()} is not an archive-relative .js`);
      continue;
    }
    if (!isArchiveScript(body, src)) throw new Error(`${file}: inline script is not archive template text: ${JSON.stringify(body.slice(0, 80))}`);
    hashes.push(`'sha256-${crypto.createHash("sha256").update(body, "utf8").digest("base64")}'`);
  }
  const csp = [...CSP_BASE, ["script-src 'self'", ...new Set(hashes)].join(" ")].join("; ");
  // Right after <head> (and its <meta charset>, which must stay in the first 1024 bytes): a meta CSP
  // covers only what follows it.
  const charset = html.slice(head.index + head[0].length).match(/^\s*<meta charset="[\w-]+">/i);
  const at = head.index + head[0].length + (charset ? charset[0].length : 0);
  return html.slice(0, at) + `<meta http-equiv="Content-Security-Policy" content="${csp}">` + html.slice(at);
}

const OUT_EXT = new Set([".html", ".json", ".webp", ".png", ".jpg", ".svg", ".mmd", ".md", ".txt"]);
const SVG_BAD = /<script|<foreignObject|<iframe|<embed|<object|\bon[a-z]+\s*=|javascript:|<!ENTITY/i;

/** Harden a rebuilt candidate dir in place: allowed file types only, CSP on every page, no active SVG. Returns { pages }. */
export function hardenTree(dir, { src = archiveSource() } = {}) {
  let pages = 0;
  const walk = (d) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name), rel = path.relative(dir, p);
      if (e.isDirectory()) { walk(p); continue; }
      if (!e.isFile()) throw new Error(`${rel}: not a plain file`);
      const ext = path.extname(e.name).toLowerCase();
      if (!OUT_EXT.has(ext)) throw new Error(`${rel}: file type ${ext || "(none)"} is not published for candidates`);
      if (ext === ".svg" && SVG_BAD.test(fs.readFileSync(p, "utf8"))) throw new Error(`${rel}: active SVG content`);
      if (ext === ".html") { fs.writeFileSync(p, hardenHtml(fs.readFileSync(p, "utf8"), { src, file: rel })); pages++; }
    }
  };
  walk(dir);
  return { pages };
}
