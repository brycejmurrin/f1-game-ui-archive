// lint.mjs — per screen x cell UI lint facts for the archive (lint.json; see docs/CAPTURE.md "UI lint").
//
// Two sources, both measured in the page right before each gallery screenshot (hook.mjs):
//   1. f1-game's OWN geometry probe at that SHA: the `PROBE` arrow in tools/ui/layout-audit.mjs
//      (clipped, offscreen, underHardware, starved, tinyTaps, smallTaps, truncated, deepScroll,
//      maps, docOverflowX, hud overlaps). `--gallery` does not run it, and it is not exported,
//      so extractProbe() lifts its source text from the checkout at capture time (reused per
//      SHA, never copied into this repo). It needs window.__apexTap: tap-floor.mjs ensureTapFloor.
//   2. archive-side checks layout-audit lacks (config/capture.json tool_contract.lint.archive_checks):
//      text contrast, overlapping controls, pointer type, and boxes for the probe's findings
//      (the probe names elements but mostly gives no box; the lint page crops a thumbnail).
//
// lintCell() turns those raw facts into findings with a severity; it is pure (tests/lint.test.mjs).

import fs from "node:fs";
import path from "node:path";

export const LINT_VERSION = 3;   // 2: coverage over the final shots (not_linted), smallTap -> below_house_floor count, stable keys
                                 // 3: overlap facts (cover layer, tabindex, modal) + rendered font size for contrast (#76); `suppressed` counts
export const PROBE_MARKER = "const PROBE = (rootSel) => {";

/** Source text of layout-audit.mjs's in-page PROBE arrow, or null if the marker is gone. */
export function extractProbe(src) {
  const i = src.indexOf(PROBE_MARKER);
  if (i < 0) return null;
  const start = src.indexOf("(rootSel)", i);
  const end = src.indexOf("\n};", start);
  if (end < 0) return null;
  return src.slice(start, end + 2);
}

/** Runs in the page (self-contained). Contrast, overlapping controls, pointer, boxes for named elements. */
export function archiveProbe({ root: rootSel, descs = [], maxText = 400, maxControls = 300 }) {
  const root = document.querySelector(rootSel);
  const vw = innerWidth, vh = innerHeight;
  const out = { vw, vh, dpr: devicePixelRatio, coarse: matchMedia("(pointer: coarse)").matches,
    contrast: [], overlaps: [], boxes: {}, checked: { texts: 0, contrast: 0, controls: 0 } };
  if (!root) return out;
  const r4 = (r) => [Math.round(r.left), Math.round(r.top), Math.round(r.width), Math.round(r.height)];
  const shown = (el) => {
    const r = el.getBoundingClientRect();
    if (r.width < 1 || r.height < 1) return false;
    if (typeof el.checkVisibility === "function" && !el.checkVisibility({ visibilityProperty: true, opacityProperty: true })) return false;
    return true;
  };
  const desc = (el) => el.id ? "#" + el.id
    : (el.className && typeof el.className === "string"
        ? el.tagName.toLowerCase() + "." + el.className.trim().split(/\s+/).slice(0, 2).join(".")
        : el.tagName.toLowerCase());
  const text = (el, n) => (el.innerText || el.value || el.getAttribute("aria-label") || "").trim().replace(/\s+/g, " ").slice(0, n);

  // What is actually visible of an element: its box cut by every clipping ancestor and the viewport.
  const visibleRect = (el) => {
    const b = el.getBoundingClientRect();
    let l = Math.max(0, b.left), t = Math.max(0, b.top), r = Math.min(vw, b.right), btm = Math.min(vh, b.bottom);
    for (let n = el.parentElement; n && n !== document.documentElement; n = n.parentElement) {
      const cs = getComputedStyle(n);
      if (cs.display === "contents" || !/(hidden|auto|scroll|clip)/.test(cs.overflowX + cs.overflowY)) continue;
      const c = n.getBoundingClientRect();
      if (c.width < 1 || c.height < 1) continue;
      l = Math.max(l, c.left); t = Math.max(t, c.top); r = Math.min(r, c.right); btm = Math.min(btm, c.bottom);
    }
    return r - l >= 1 && btm - t >= 1 ? { left: l, top: t, right: r, bottom: btm, width: r - l, height: btm - t } : null;
  };

  // CONTRAST: text colour composited over the first opaque stack of backgrounds behind it.
  // Computed colours come back as rgb(), oklab(), color(srgb ...): let a 1x1 canvas convert any of them.
  const cv = document.createElement("canvas"); cv.width = cv.height = 1;
  const g = cv.getContext("2d", { willReadFrequently: true });
  const memo = new Map();
  const rgba = (s) => {
    if (!s || s === "transparent") return null;
    if (memo.has(s)) return memo.get(s);
    let v = null;
    const m = /^rgba?\(([^)]+)\)$/.exec(s);
    if (m) {
      const p = m[1].split(/[\s,/]+/).filter(Boolean).map(Number);
      if (p.length >= 3 && p.slice(0, 3).every(Number.isFinite)) v = [p[0], p[1], p[2], p.length > 3 && Number.isFinite(p[3]) ? p[3] : 1];
    } else if (g) {
      g.clearRect(0, 0, 1, 1); g.fillStyle = "#000"; g.fillStyle = s; g.fillRect(0, 0, 1, 1);
      const d = g.getImageData(0, 0, 1, 1).data;
      v = [d[0], d[1], d[2], d[3] / 255];
    }
    memo.set(s, v);
    return v;
  };
  const over = (top, bot) => [0, 1, 2].map((i) => top[i] * top[3] + bot[i] * (1 - top[3])).concat(1);
  const lum = (c) => {
    const f = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); };
    return 0.2126 * f(c[0]) + 0.7152 * f(c[1]) + 0.0722 * f(c[2]);
  };
  // Paint layers behind the text, top to bottom, down to the first fully opaque one: each node's
  // background-image gradients (every colour stop is a candidate) then its background-color. A url()
  // image means unknown; nothing opaque at all (the 3D canvas) means unknown. Returns candidate
  // backgrounds { c, w }: w is the share of the painted area the candidate covers, from the stop
  // positions along the gradient line (#117 follow-up: a 3 px accent stripe on a 300 px card is ~1 %,
  // each end of a smooth two-stop button ~50 %). Shares multiply across stacked layers.
  const STOP = /(rgba?\([^)]*\)|hsla?\([^)]*\)|oklab\([^)]*\)|oklch\([^)]*\)|lab\([^)]*\)|lch\([^)]*\)|color\([^)]*\)|#[0-9a-f]{3,8}\b|transparent)/gi;
  const COLOR_AT = new RegExp("^" + STOP.source, "i");
  const colour = (x) => x.toLowerCase() === "transparent" ? [0, 0, 0, 0] : rgba(x);
  const splitTop = (str) => {
    const parts = []; let depth = 0, cur = "";
    for (const ch of str) {
      if (ch === "(") depth++;
      if (ch === ")") depth--;
      if (ch === "," && depth === 0) { parts.push(cur.trim()); cur = ""; } else cur += ch;
    }
    if (cur.trim()) parts.push(cur.trim());
    return parts;
  };
  // nb = the painted node's box, tb = the text's box: a linear gradient is weighted only over the stretch
  // of its gradient line that the text spans (the text over a card's dark end is not judged by its red end).
  const gradientStops = (fn, nb, tb) => {
    const bw = nb.width, bh = nb.height;
    let t0 = 0, t1 = 1;
    const m = /^(repeating-)?(linear|radial|conic)-gradient\((.*)\)$/is.exec(fn.trim());
    if (!m) {
      const cs = (fn.match(STOP) || []).map(colour).filter(Boolean);
      return cs.map((c) => ({ c, w: 1 / cs.length }));
    }
    const parts = splitTop(m[3]);
    let len = Math.max(bw, bh, 1) / 2;                       // radial: centre to edge
    if (parts.length && !COLOR_AT.test(parts[0])) {
      const dir = parts.shift();
      if (m[2] === "linear") {
        let a = 180;
        const deg = /(-?[\d.]+)(deg|turn|rad)/.exec(dir);
        if (deg) a = deg[2] === "turn" ? deg[1] * 360 : deg[2] === "rad" ? deg[1] * 180 / Math.PI : Number(deg[1]);
        else if (/to\s/.test(dir)) {
          const x = /right/.test(dir) ? 1 : /left/.test(dir) ? -1 : 0, y = /bottom/.test(dir) ? 1 : /top/.test(dir) ? -1 : 0;
          a = x && y ? Math.atan2(x * bh, -y * bw) * 180 / Math.PI : x ? (x > 0 ? 90 : 270) : (y > 0 ? 180 : 0);
        }
        const r = a * Math.PI / 180;
        len = Math.abs(bw * Math.sin(r)) + Math.abs(bh * Math.cos(r)) || 1;
        [t0, t1] = span(r, len);
      }
    } else if (m[2] === "linear") { len = bh || 1; [t0, t1] = span(Math.PI, len); }
    function span(r, L) {
      if (!tb || m[1]) return [0, 1];
      const cx = nb.left + bw / 2, cy = nb.top + bh / 2, dx = Math.sin(r), dy = -Math.cos(r);
      const ts = [[tb.left, tb.top], [tb.right, tb.top], [tb.left, tb.bottom], [tb.right, tb.bottom]]
        .map(([x, y]) => ((x - cx) * dx + (y - cy) * dy) / L + 0.5);
      const lo = Math.max(0, Math.min(...ts)), hi = Math.min(1, Math.max(...ts));
      return hi - lo > 1e-3 ? [lo, hi] : [0, 1];
    }
    const stops = [];
    for (const p of parts) {
      const cm = COLOR_AT.exec(p);
      if (!cm) continue;                                        // a colour hint ("40%"): no colour of its own
      const c = colour(cm[1]);
      if (!c) continue;
      const pos = [...p.slice(cm[0].length).matchAll(/(-?[\d.]+)(px|%|deg|turn)?/g)].map(([, v, u]) =>
        u === "%" ? v / 100 : u === "px" ? v / len : u === "deg" ? v / 360 : u === "turn" ? Number(v) : Number(v) === 0 ? 0 : null);
      if (!pos.length) stops.push({ c, p: null });
      for (const q of pos.slice(0, 2)) stops.push({ c, p: q });
    }
    if (!stops.length) return [];
    if (stops[0].p == null) stops[0].p = 0;
    if (stops[stops.length - 1].p == null) stops[stops.length - 1].p = Math.max(1, ...stops.map((x) => x.p ?? 0));
    for (let i = 1; i < stops.length - 1; i++) if (stops[i].p == null) {
      let j = i + 1;
      while (stops[j].p == null) j++;
      const a = stops[i - 1].p, b = stops[j].p;
      for (let k = i; k < j; k++) stops[k].p = a + (b - a) * (k - i + 1) / (j - i + 1);
    }
    for (let i = 1; i < stops.length; i++) stops[i].p = Math.max(stops[i].p, stops[i - 1].p);
    const lo = m[1] ? stops[0].p : 0, hi = m[1] ? stops[stops.length - 1].p : 1;   // repeating: one period
    const period = hi - lo || 1;
    const clamp = (v) => Math.min(t1, Math.max(t0, (v - lo) / period));
    const w = stops.map(() => 0);
    w[0] += clamp(stops[0].p) - t0;
    w[w.length - 1] += t1 - clamp(stops[stops.length - 1].p);
    // Between two stops the colour blends: the nearer half of the stretch counts for each end.
    for (let i = 0; i + 1 < stops.length; i++) {
      const a = (stops[i].p - lo) / period, b = (stops[i + 1].p - lo) / period, mid = (a + b) / 2;
      w[i] += Math.max(0, Math.min(mid, t1) - Math.max(a, t0));
      w[i + 1] += Math.max(0, Math.min(b, t1) - Math.max(mid, t0));
    }
    const tot = w.reduce((k, v) => k + v, 0) || 1;
    return stops.map((x, i) => ({ c: x.c, w: w[i] / tot })).filter((x) => x.w > 0);
  };
  const backgrounds = (el) => {
    const layers = [], tb = el.getBoundingClientRect();
    let opaque = false;
    for (let n = el; n && !opaque; n = n.parentElement) {
      const cs = getComputedStyle(n);
      const img = cs.backgroundImage;
      if (img && img !== "none") {
        if (/url\(/.test(img)) return null;
        const nb = n.getBoundingClientRect();
        for (const fn of splitTop(img)) {
          const stops = gradientStops(fn, nb, tb);
          if (!stops.length) continue;
          layers.push(stops);
          if (stops.every((x) => x.c[3] >= 0.999)) { opaque = true; break; }
        }
        if (opaque) break;
      }
      const c = rgba(cs.backgroundColor);
      if (c && c[3] > 0) { layers.push([{ c, w: 1 }]); if (c[3] >= 0.999) opaque = true; }
    }
    if (!opaque) return null;
    let opts = layers.pop();
    while (layers.length) {
      const top = layers.pop(), next = [];
      for (const t of top) for (const b of opts) next.push({ c: t.c[3] >= 0.999 ? t.c : over(t.c, b.c), w: t.w * b.w });
      // Keep the 24 biggest shares plus the worst-looking extremes stay measured via min/max below.
      opts = next.length > 24 ? next.sort((x, y) => y.w - x.w).slice(0, 24) : next;
    }
    return opts;
  };
  // Text of an inactive control (disabled, aria-disabled, or inside a disabled fieldset): WCAG 1.4.3 exempts it (#117).
  const disabledOf = (el) => {
    for (let n = el; n && n !== document.documentElement; n = n.parentElement) {
      if (n.getAttribute("aria-disabled") === "true") return true;
      try { if (n.matches(":disabled")) return true; } catch { /* old engine */ }
    }
    return false;
  };
  const opacityOf = (el) => { let o = 1; for (let n = el; n; n = n.parentElement) o *= Number(getComputedStyle(n).opacity) || 0; return o; };
  let seen = 0;
  for (const el of root.querySelectorAll("*")) {
    if (seen >= maxText) break;
    const own = [...el.childNodes].some((c) => c.nodeType === 3 && c.textContent.trim());
    if (!own || !shown(el) || !visibleRect(el)) continue;
    seen++;
    out.checked.texts++;
    const cs = getComputedStyle(el);
    const fg = rgba(cs.color), backs = backgrounds(el);
    if (!fg || !backs || !backs.length) continue;
    out.checked.contrast++;
    const alpha = fg[3] * opacityOf(el);
    let ratio = Infinity, best = 0;
    const byRatio = new Map();
    for (const { c: bg, w } of backs) {
      const L1 = lum(over([fg[0], fg[1], fg[2], alpha], bg)), L2 = lum(bg);
      const r = (Math.max(L1, L2) + 0.05) / (Math.min(L1, L2) + 0.05);
      ratio = Math.min(ratio, r); best = Math.max(best, r);
      const k = Math.round(r * 100) / 100;
      byRatio.set(k, (byRatio.get(k) || 0) + w);
    }
    // [ratio, share] per distinct background, worst first (lintCell takes the area-weighted median).
    const stops = [...byRatio].sort((a, b) => a[0] - b[0]).slice(0, 12).map(([r, w]) => [r, Math.round(w * 1000) / 1000]);
    // WCAG large text is judged at the size a player SEES: computed font-size times the element's
    // transform scale / CSS zoom (#76: the GAS label is 17.1px in CSS, ~28px on screen). Rect vs offset
    // size gives that scale for both; min() keeps a rotated box from reading as bigger.
    const css = parseFloat(cs.fontSize) || 16, weight = Number(cs.fontWeight) || 400;
    const rb = el.getBoundingClientRect();
    const sh = el.offsetHeight > 0 ? rb.height / el.offsetHeight : 0, sw = el.offsetWidth > 0 ? rb.width / el.offsetWidth : 0;
    const scale = sh && sw ? Math.min(sh, sw) : (sh || sw || 1);
    const size = css * scale;
    const large = size >= 24 || (size >= 18.66 && weight >= 700);
    const need = large ? 3 : 4.5;
    // Everything under 4.5:1 is reported with its rendered size; lintCell applies the threshold.
    if (ratio < 4.5) {
      out.contrast.push({ el: desc(el), text: text(el, 40), ratio: Math.round(ratio * 100) / 100, need,
        fontPx: Math.round(size * 10) / 10, cssPx: Math.round(css * 10) / 10, scale: Math.round(scale * 100) / 100, weight,
        shadow: cs.textShadow !== "none", gradient: backs.length > 1, ...(backs.length > 1 ? { best: Math.round(best * 100) / 100, stops } : {}),
        ...(disabledOf(el) ? { disabled: true } : {}), box: r4(rb) });
    }
  }

  // OVERLAPPING CONTROLS: two tappable things whose visible areas intersect and are not nested;
  // the hit test at the overlap's centre says which one a finger actually gets.
  const FOCUSABLE = "button:not([disabled]),a[href],input:not([disabled]),select:not([disabled]),textarea:not([disabled]),summary,[tabindex]:not([tabindex='-1'])";
  const ctrls = [];
  for (const el of root.querySelectorAll(FOCUSABLE)) {
    if (ctrls.length >= maxControls) break;
    if (!shown(el)) continue;
    const v = visibleRect(el);
    if (v) ctrls.push({ el, v });
  }
  out.checked.controls = ctrls.length;
  const labelOf = (el) => el.closest("label");
  // Facts lintCell uses to tell an intended layer from a defect (#76):
  //  - the cover's fixed/sticky layer (itself or an ancestor) and whether the covered control sits in a
  //    scroll container it can be scrolled out of (a sticky footer over a scrolling list);
  //  - each side's tabIndex and how much of the covered control is covered (underPct): a tabindex=-1
  //    backdrop (a big map button) under its small keyboard twin (the DETAIL chip) stays mostly tappable;
  //  - a modal the cover is in that the covered control is not in, and whether that control is inert.
  const layerOf = (el) => {
    for (let n = el; n && n !== document.documentElement; n = n.parentElement) {
      const p = getComputedStyle(n).position;
      if (p === "fixed" || p === "sticky") return { n, pos: p };
    }
    return null;
  };
  const scrollerOf = (el) => {
    for (let n = el.parentElement; n && n !== document.documentElement; n = n.parentElement) {
      const cs = getComputedStyle(n);
      if (/(auto|scroll)/.test(cs.overflowY + cs.overflowX) && (n.scrollHeight > n.clientHeight + 1 || n.scrollWidth > n.clientWidth + 1)) return n;
    }
    return null;
  };
  const modalOf = (el) => {
    const d = el.closest("dialog");
    let native = false;
    try { native = !!d && d.matches(":modal"); } catch { /* old engine */ }
    if (native) return { n: d, kind: "native" };
    const a = el.closest("[aria-modal=true]");
    return a ? { n: a, kind: "aria" } : null;
  };
  const coverFacts = (on, under, ov) => {
    const f = { underTab: under.el.tabIndex, overTab: on ? on.el.tabIndex : null, underPct: Math.round(ov / (under.v.width * under.v.height) * 100) };
    if (!on) return f;
    const L = layerOf(on.el);
    if (L && !L.n.contains(under.el)) {
      f.cover = L.pos;
      const S = scrollerOf(under.el);
      f.scrollsOut = !!S && !L.n.contains(S) && (L.pos === "fixed" || S.contains(L.n));
    }
    const m = modalOf(on.el);
    if (m && !m.n.contains(under.el)) {
      f.modal = m.kind;
      f.underInert = m.kind === "native" || !!under.el.closest("[inert]");
    }
    return f;
  };
  for (let i = 0; i < ctrls.length; i++) for (let j = i + 1; j < ctrls.length; j++) {
    const a = ctrls[i], b = ctrls[j];
    if (a.el.contains(b.el) || b.el.contains(a.el)) continue;
    const la = labelOf(a.el), lb = labelOf(b.el);
    if ((la && la.contains(b.el)) || (lb && lb.contains(a.el))) continue;
    const l = Math.max(a.v.left, b.v.left), t = Math.max(a.v.top, b.v.top);
    const w = Math.min(a.v.right, b.v.right) - l, h = Math.min(a.v.bottom, b.v.bottom) - t;
    if (w < 4 || h < 4) continue;
    const smaller = Math.min(a.v.width * a.v.height, b.v.width * b.v.height);
    const pct = Math.round((w * h) / smaller * 100);
    if (pct < 20) continue;
    const hit = document.elementFromPoint(l + w / 2, t + h / 2);
    const on = hit && a.el.contains(hit) ? a : hit && b.el.contains(hit) ? b : null;
    const under = on === a ? b : a;
    out.overlaps.push({ el: desc(under.el), text: text(under.el, 24), over: on ? desc(on.el) : (hit ? desc(hit) : null),
      overText: on ? text(on.el, 24) : "", pct, box: [Math.round(l), Math.round(t), Math.round(w), Math.round(h)], ...coverFacts(on, under, w * h) });
    if (out.overlaps.length >= 60) break;
  }

  // BOXES for the probe's element descriptors (#id, tag.class1.class2, tag): visible matches in root.
  for (const d of [...new Set(descs)].slice(0, 400)) {
    let list = [];
    try { list = [...root.querySelectorAll(d)]; if (root.matches(d)) list.unshift(root); } catch { continue; }
    out.boxes[d] = list.filter(shown).slice(0, 8).map((el) => {
      const r = el.getBoundingClientRect();
      const b = { box: r4(r), text: (el.textContent || "").trim().replace(/\s+/g, " ").slice(0, 40), w: Math.round(r.width), h: Math.round(r.height) };
      // A leaf text element that paints nothing itself (no child elements, background or border): only its
      // glyphs can be seen, so `ink` (the text's own box: a Range excludes ::before/::after) says whether a
      // clip cuts anything visible (#117: #hud-energy-n's hidden "▼ " pseudo-element reserves the width).
      const cs = getComputedStyle(el);
      const paints = (rgba(cs.backgroundColor) || [0, 0, 0, 0])[3] > 0 || cs.backgroundImage !== "none"
        || ["Top", "Right", "Bottom", "Left"].some((k) => parseFloat(cs[`border${k}Width`]) > 0) || cs.boxShadow !== "none";
      if (!el.children.length && !paints && (el.textContent || "").trim()) {
        const rg = document.createRange();
        rg.selectNodeContents(el);
        const ir = rg.getBoundingClientRect();
        if (ir.width > 0 && ir.height > 0) { b.ink = r4(ir); b.bare = true; }
      }
      return b;
    });
  }

  // CANVASES the lint page checks for pixels (#76 row 7: a never-drawn #minimap is a black square on
  // the shot). Only the box is measured here; build-lint-page.py samples the screenshot inside it.
  // top = the centre of what is visible is the canvas itself, so an overlay (rotate gate, pause) is
  // never read as a blank map.
  for (const sel of ["#minimap"]) {
    const el = document.querySelector(sel);
    if (!el || !shown(el)) continue;
    const v = visibleRect(el);
    if (!v) continue;
    const hit = document.elementFromPoint(v.left + v.width / 2, v.top + v.height / 2);
    out.canvases = out.canvases || {};
    out.canvases[sel] = { box: r4(el.getBoundingClientRect()), vis: r4(v), top: !!hit && (hit === el || el.contains(hit)),
      buf: el.width && el.height ? [el.width, el.height] : null };
  }
  return out;
}

/** Every element descriptor the probe names (for archiveProbe's box lookup). */
export function probeDescs(probe) {
  const out = [];
  for (const v of Object.values(probe || {})) if (Array.isArray(v)) {
    for (const f of v) if (f && typeof f === "object" && typeof f.el === "string") {
      out.push(f.el);
      if (typeof f.by === "string" && f.by) out.push(f.by);   // the clipping container's box (clipped ink check)
    }
  }
  return [...new Set(out)];
}

/** Soft contract for lint (config tool_contract.lint): problems disable lint, never the capture. */
export function checkLintContract(f1Game, contract, read = (p) => fs.readFileSync(p, "utf8")) {
  const bad = [];
  for (const [file, markers] of Object.entries(contract.sources || {})) {
    let src;
    try { src = read(path.join(f1Game, file)); } catch { bad.push(`missing file ${file}`); continue; }
    for (const m of markers) if (!src.includes(m)) bad.push(`${file} no longer contains ${JSON.stringify(m)}`);
    if (file.endsWith("layout-audit.mjs") && src.includes(PROBE_MARKER) && !extractProbe(src)) bad.push(`${file}: PROBE body not found`);
  }
  for (const [file, names] of Object.entries(contract.exports || {})) {
    let src;
    try { src = read(path.join(f1Game, file)); } catch { bad.push(`missing file ${file}`); continue; }
    for (const n of names) if (!new RegExp(`export\\s+(const|let|async\\s+function|function)\\s+${n}\\b`).test(src)) bad.push(`${file} no longer exports ${n}`);
  }
  return bad;
}

export const SEVERITIES = ["error", "warn", "info"];

/** Rule ids -> label + severity (the lint page groups by severity, then rule). */
export const RULES = {
  clipped: { sev: "error", label: "Clipped / overflowing", src: "layout-audit" },
  overflowX: { sev: "error", label: "Page scrolls sideways", src: "layout-audit" },
  offscreen: { sev: "error", label: "Control off screen", src: "layout-audit" },
  underHardware: { sev: "error", label: "Under the notch / home bar", src: "layout-audit" },
  starved: { sev: "error", label: "Scroll region starved", src: "layout-audit" },
  tinyTap: { sev: "error", label: "Tap target under 24 px (WCAG)", src: "layout-audit" },
  // layout-audit computes hudOverlap in its main loop, not in PROBE, so the gallery lint never measures it (#76):
  // `na` says so on the page. A finding (from a future port) whose pair is the readout's own control is n/a too.
  hudOverlap: { sev: "error", label: "HUD readout over a control", src: "layout-audit",
    na: "not measured in gallery mode: layout-audit computes it outside PROBE" },
  mapBlank: { sev: "warn", label: "Map canvas blank / cropped", src: "layout-audit" },
  overlap: { sev: "warn", label: "Overlapping controls", src: "archive" },
  // An overlap whose cover is inside an [aria-modal] the covered control is not in, and that control is not inert (#76).
  behindModal: { sev: "warn", label: "Control behind modal / not inert", src: "archive" },
  tap44: { sev: "warn", label: "Tap target under 44 px (touch)", src: "archive" },
  contrast: { sev: "warn", label: "Low text contrast", src: "archive" },
  // Measured from the screenshot by build-lint-page.py / ui-lint.py (box from archiveProbe canvases).
  minimapBlank: { sev: "warn", label: "Minimap blank (never drawn)", src: "archive" },
  // Not emitted since lint v2 (counted per cell as below_house_floor); kept so older lint.json still renders.
  smallTap: { sev: "info", label: "Tap target under the house floor", src: "layout-audit" },
  truncated: { sev: "info", label: "Ellipsised text", src: "layout-audit" },
  deepScroll: { sev: "info", label: "Very long scroll", src: "layout-audit" },
  probeError: { sev: "info", label: "Lint probe failed", src: "archive" },
  // Capture quality, not UI (#74): the shot may not show the screen as a player sees it.
  capturedLoading: { sev: "warn", label: "Captured while still loading", src: "archive" },
  rotateGate: { sev: "warn", label: "Shot shows the rotate-to-landscape gate", src: "archive" },
};

const norm = (s) => String(s || "").trim().replace(/\s+/g, " ").slice(0, 40);

/** Pick the box for a probe finding: matches for its descriptor, preferring the same text / size. */
export function pickBox(boxes, f) {
  const list = (boxes && boxes[f.el]) || [];
  if (!list.length) return null;
  const t = norm(f.text);
  const score = (b) => (t && norm(b.text).startsWith(t.slice(0, 20)) ? 2 : 0)
    + (f.w != null && Math.abs(b.w - f.w) <= 1 && Math.abs(b.h - f.h) <= 1 ? 1 : 0);
  return [...list].sort((a, b) => score(b) - score(a))[0].box;
}

/**
 * Raw facts for one cell -> findings. raw = { probe, archive, error? }; opts.maxPerRule caps each rule.
 * Each finding: { rule, sev, el, text, box: [x,y,w,h] CSS px | null, detail }.
 */
export function lintCell(raw, { maxPerRule = 25 } = {}) {
  const out = [];
  const probe = raw?.probe || {}, arc = raw?.archive || {}, boxes = arc.boxes || {};
  const add = (rule, f, detail, box, sev) => out.push({ rule, sev: sev || RULES[rule].sev, el: f.el || "", text: norm(f.text),
    box: box === undefined ? pickBox(boxes, f) : box, detail });
  const suppressed = {};
  const skip = (k) => { suppressed[k] = (suppressed[k] || 0) + 1; };
  if (raw?.error) out.push({ rule: "probeError", sev: "info", el: "", text: "", box: null, detail: String(raw.error).slice(0, 160) });
  const st = raw?.state || {};
  if (st.ready && st.ready.ok === false) add("capturedLoading", { el: st.ready.screen || "" }, `not ready after ${Math.round((st.ready.wait_ms ?? 0) / 1000)}s: ${st.ready.why || "?"}`, null);
  if (st.rotate_gate && !st.rotate_gate.passed) add("rotateGate", { el: "#rotate-device" }, st.rotate_gate.why || "RACE IN PORTRAIT did not lift the gate", null);
  for (const f of probe.clipped || []) {
    const p = f.past || {};
    const side = Object.entries(p).filter(([, v]) => v > 1).map(([k, v]) => `${k} ${v}px`).join(", ");
    // Text or a control cut off is a defect; clipped artwork with no text (svg paths, car art) usually is not.
    const deco = !norm(f.text) && !/^(button|a|input|select|label)\b/.test(f.el) ? "info" : undefined;
    // A clip of at most 1 px on every side is a line box rounding past its container, not visible
    // clipping (#117 #hud-energy-n: a 17 px line box in a 15 px bar, 1 px over top and bottom; the
    // glyph-box check cannot clear it because a Range reports the font's full line height).
    if (Object.keys(p).length && Object.values(p).every((v) => Number(v) <= 1)) { skip("clipped_subpixel"); continue; }
    if (inkFits(boxes, f)) { skip("clipped_text_fits"); continue; }
    add("clipped", f, `past ${f.by}${side ? ` (${side})` : ""}${deco ? " (no text: decoration?)" : ""}`, undefined, deco);
  }
  if (probe.docOverflowX) add("overflowX", { el: "html" }, "document is wider than the viewport", [0, 0, arc.vw || 0, arc.vh || 0]);
  for (const f of probe.offscreen || []) add("offscreen", f, `box ${(f.box || []).join(",")}`, f.box || null);
  for (const f of probe.underHardware || []) {
    const into = Object.entries(f.into || {}).filter(([, v]) => v > 1).map(([k, v]) => `${k} ${v}px`).join(", ");
    add("underHardware", f, `${f.kind || "control"} ${into ? "into " + into : ""}`.trim());
  }
  for (const f of probe.starved || []) add("starved", f, `${f.h}px tall, ${f.hidden}px hidden`);
  for (const pair of probe.hudOverlap || []) add("hudOverlap", { el: String(pair) }, String(pair), null);
  for (const m of probe.maps || []) if (m.blank || m.cropped) add("mapBlank", m, m.blank ? "drew nothing" : `outline runs off the edge (${m.longestEdgeRunPct}%)`);
  // Tap targets (#76): the house floor (f1-game --tap-paint / ui-scale, 74 px on phones) is a design
  // goal, not a defect. Findings are only under 24 px (WCAG 2.2 target size, any pointer) and, on a
  // touch screen, under 44 px. Everything else layout-audit lists as smallTaps is counted per cell
  // (belowHouseFloor), never a finding.
  const tiny = new Set((probe.tinyTaps || []).map((f) => `${f.el}|${f.w}|${f.h}|${f.text}`));
  const coarse = arc.coarse !== false;   // unknown pointer: judge as touch (the archive is phone first)
  let belowHouseFloor = 0;
  for (const f of probe.smallTaps || []) {
    const size = `${f.w}x${f.h}px`, min = Math.min(Number(f.w) || 0, Number(f.h) || 0);
    if (tiny.has(`${f.el}|${f.w}|${f.h}|${f.text}`) || min < TAP_WCAG) add("tinyTap", f, size);
    else if (coarse && min < TAP_TOUCH) add("tap44", f, size);
    else belowHouseFloor++;
  }
  for (const f of probe.truncated || []) add("truncated", f, "text-overflow: ellipsis");
  for (const f of probe.deepScroll || []) add("deepScroll", f, `${f.screens} screens of scroll`);
  // Overlaps (#76). Suppressed ones are counted per reason (cell.suppressed), never silent:
  //  - the covered control is inert behind a modal (native showModal or [inert]): correct, not tappable;
  //  - cover inside an [aria-modal] the control is not in, control NOT inert: relabelled behindModal;
  //  - cover is a fixed/sticky layer and the control can be scrolled out from under it: intended layer;
  //  - the covered control is a tabindex=-1 backdrop, under half of it is covered, and the cover is its
  //    keyboard-reachable twin. A small tabindex=-1 touch control half under another (photo-mode D-pad
  //    under EXIT) is still an overlap: tabindex=-1 does not make a control untappable.
  // A fixed control over another control with no scrolling (HUD pedals) is still an overlap.
  for (const f of arc.overlaps || []) {
    const under = `${f.pct}% under ${f.over || "?"}${f.overText ? ` "${f.overText}"` : ""}`;
    if (f.modal && f.underInert) { skip("overlap_inert_behind_modal"); continue; }
    if (f.modal) { add("behindModal", f, `${under} (modal ${f.over || "?"} is open; this control is not inert)`, f.box); continue; }
    if (f.cover && f.scrollsOut) { skip("overlap_under_fixed_layer"); continue; }
    if (f.underTab === -1 && Number.isInteger(f.overTab) && f.overTab >= 0 && f.underPct < 50) { skip("overlap_tabindex_twin"); continue; }
    add("overlap", f, under, f.box);
  }
  for (const f of arc.contrast || []) {
    // Threshold by the RENDERED size and weight (lint v3 facts); older facts carry their own `need`.
    const need = f.weight != null ? contrastNeed(f.fontPx, f.weight) : (f.need ?? 4.5);
    if (f.disabled) { skip("contrast_disabled"); continue; }   // WCAG 1.4.3: inactive UI is exempt (#117)
    if (!(f.ratio < need)) { skip("contrast_large_text"); continue; }
    f.need = need;
    // A gradient (lint v3 `stops`): warn when the text fails against the area-weighted median background;
    // failing ONLY where a minor stop paints (an accent stripe, a fade's far end) is info (#117 follow-up).
    const typ = Array.isArray(f.stops) && f.stops.length ? typicalRatio(f.stops) : null;
    const minorOnly = typ != null && typ >= need;
    const failShare = minorOnly ? Math.round(f.stops.filter(([r]) => r < need).reduce((k, [, w]) => k + w, 0) * 100) : null;
    // Shadowed text can still read on a weak background: warn only when clearly low.
    const soft = (f.shadow && f.ratio >= 3) || minorOnly;
    const px = f.scale && Math.abs(f.scale - 1) >= 0.05 ? `${f.fontPx}px rendered (${f.cssPx}px x${f.scale})` : `${f.fontPx}px`;
    add("contrast", f, `${f.ratio}:1 (needs ${f.need}:1, ${px}${f.shadow ? ", text-shadow" : ""}${f.gradient ? (minorOnly ? `, only at the worst gradient stop: ${failShare}% of the background; median ${typ}:1`
      : typ != null ? `, worst gradient stop; median ${typ}:1, best ${f.best}:1`
      : f.best != null ? `, worst gradient stop (best ${f.best}:1)` : ", best gradient stop") : ""})`, f.box, soft ? "info" : undefined);
  }
  // De-duplicate (same rule/el/text) and cap each rule; the cap is recorded, never silent.
  const seen = new Set(), per = {}, capped = {};
  const kept = [];
  for (const f of collapseClipped(out)) {
    const k = findingKey(f);
    if (seen.has(k)) continue;
    seen.add(k);
    per[f.rule] = (per[f.rule] || 0) + 1;
    if (per[f.rule] > maxPerRule) { capped[f.rule] = (capped[f.rule] || 0) + 1; continue; }
    kept.push(f);
  }
  return { findings: kept, capped, belowHouseFloor, suppressed };
}

/** Area-weighted lower median of [ratio, share] pairs: the ratio at which half the background is covered. */
export function typicalRatio(stops) {
  const s = [...stops].sort((a, b) => a[0] - b[0]);
  const tot = s.reduce((k, x) => k + (Number(x[1]) || 0), 0) || 1;
  let cum = 0;
  for (const [r, w] of s) { cum += Number(w) || 0; if (cum >= tot / 2 - 1e-9) return r; }
  return s[s.length - 1][0];
}

/** WCAG 2.x contrast minimum: 3:1 for large text (>= 24 px, or >= 18.66 px bold), else 4.5:1. px = rendered CSS px. */
export function contrastNeed(px, weight = 400) {
  return px >= 24 || (px >= 18.66 && weight >= 700) ? 3 : 4.5;
}

/**
 * A clipped finding cuts nothing visible when the element is a bare leaf (archiveProbe `bare`: text only,
 * no paint of its own) and its glyph box lies inside the clipping container's box (#117 #hud-energy-n).
 * Needs both boxes measured; anything unknown stays a finding.
 */
export function inkFits(boxes, f) {
  const own = (boxes?.[f.el] || []);
  const t = norm(f.text);
  const me = own.find((b) => b.bare && b.ink && (!t || norm(b.text).startsWith(t.slice(0, 20)))) || (own.length === 1 && own[0].bare && own[0].ink ? own[0] : null);
  if (!me) return false;
  const by = (boxes?.[f.by] || []).filter((b) => b.box && inside(me.ink, b.box));
  return by.length > 0;
}

/** Tap target floors (CSS px): WCAG 2.2 AA target size, and the touch floor (Apple HIG / Material 48dp). */
export const TAP_WCAG = 24, TAP_TOUCH = 44;

const inside = (a, b) => a && b && a[0] >= b[0] - 1 && a[1] >= b[1] - 1 && a[0] + a[2] <= b[0] + b[2] + 1 && a[1] + a[3] <= b[1] + b[3] + 1;
const clippedBy = (f) => (/^past (\S+)/.exec(f.detail || "") || [])[1] || "";

/**
 * One clipped box reports every descendant again (#hud-sectors -> div.sec-row -> span.sec-val).
 * A clipped finding whose box lies inside another clipped finding's box, clipped by the same element,
 * folds into it as `children` (the outer one stays, at the worse severity of the two).
 */
export function collapseClipped(findings) {
  const cl = findings.filter((f) => f.rule === "clipped" && f.box);
  if (cl.length < 2) return findings;
  // Biggest first, so a child always finds its outermost parent.
  const order = [...cl].sort((a, b) => b.box[2] * b.box[3] - a.box[2] * a.box[3]);
  const parent = new Map();
  for (let i = 0; i < order.length; i++) {
    const f = order[i];
    for (let j = 0; j < i; j++) {
      const g = order[j];
      if (parent.has(g) || clippedBy(g) !== clippedBy(f) || !inside(f.box, g.box)) continue;
      if (g.box[2] * g.box[3] === f.box[2] * f.box[3] && g.el === f.el) continue;
      parent.set(f, g);
      break;
    }
  }
  if (!parent.size) return findings;
  const rank = (s) => SEVERITIES.indexOf(s);
  const out = [];
  for (const f of findings) {
    if (parent.has(f)) continue;
    const kids = [...parent].filter(([, g]) => g === f).map(([k]) => k);
    if (!kids.length) { out.push(f); continue; }
    const sev = kids.reduce((s, k) => (rank(k.sev) < rank(s) ? k.sev : s), f.sev);
    out.push({ ...f, sev, children: kids.length, detail: `${f.detail} (+${kids.length} inside)` });
  }
  return out;
}

/**
 * Identity of a finding across snapshots (#76): position-free (boxes move when unrelated UI changes)
 * and free of live values. An element with an id is unique, so it keys on the id alone: a readout such
 * as #hud-gap-ahead "▲ STR 110.6s" / "▲ PER 123.7s" is one finding. Other descriptors (tag.class) need
 * the text to tell siblings apart; digits in it collapse to "#", and a text with no word in it is dropped.
 */
export function stableText(text) {
  const t = norm(text).replace(/[+-]?\d+(?:[.,:]\d+)*/g, "#");
  return /\p{L}{2,}/u.test(t) ? t : "";
}

export function findingKey(f) {
  const el = String(f.el || "");
  return /^#[^\s.]+$/.test(el) ? `${f.rule}|${el}` : `${f.rule}|${el}|${stableText(f.text)}`;
}

/**
 * Shots + their raw lint facts -> lint.json document (#76: coverage is the FINAL shot list).
 * shots: capture.mjs's shots after retries and the HUD run, each { screen, profile, form, lint? } where
 * lint is the raw lint file for that shot (absolute or as readRaw takes it), or null when the tool that
 * shot it ran without lint. readRaw(lint) returns parsed JSON or null. Every shot is either a lint cell
 * or one entry of not_linted (with the reason); cells_without_lint = shots - linted cells.
 */
export function buildLint({ shots, readRaw, sha = null, maxPerRule }) {
  const out = [], notLinted = [];
  let belowFloor = 0;
  const suppressedAll = {};
  for (const s of shots || []) {
    const id = { screen: s.screen, profile: s.profile, form: s.form };
    const raw = s.lint ? readRaw(s.lint) : null;
    if (!raw) { notLinted.push({ ...id, reason: s.lint ? "no lint facts written" : (s.lintOff || "shot without lint") }); continue; }
    const { findings, capped, belowHouseFloor, suppressed } = lintCell(raw, { maxPerRule });
    belowFloor += belowHouseFloor || 0;
    for (const [k, v] of Object.entries(suppressed || {})) suppressedAll[k] = (suppressedAll[k] || 0) + v;
    out.push({ ...id, ...(s.viewport ? { viewport: s.viewport } : {}),
      vw: raw.archive?.vw ?? null, vh: raw.archive?.vh ?? null, coarse: raw.archive?.coarse ?? null,
      findings, ...(raw.archive?.canvases ? { canvases: raw.archive.canvases } : {}),
      ...(belowHouseFloor ? { below_house_floor: belowHouseFloor } : {}),
      ...(Object.keys(suppressed || {}).length ? { suppressed } : {}), ...(Object.keys(capped).length ? { capped } : {}) });
  }
  const counts = { error: 0, warn: 0, info: 0 };
  for (const c of out) for (const f of c.findings) counts[f.sev]++;
  return { version: LINT_VERSION, sha, rules: RULES, counts, shots: (shots || []).length, cells_without_lint: notLinted.length,
    not_linted: notLinted, below_house_floor: belowFloor, suppressed: suppressedAll, cells: out };
}
