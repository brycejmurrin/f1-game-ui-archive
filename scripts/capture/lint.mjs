// lint.mjs — per screen x cell UI lint facts for the archive (lint.json; see README "UI lint").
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

export const LINT_VERSION = 1;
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
  // background-image gradient (every colour stop is a candidate) then its background-color. A url()
  // image means unknown; nothing opaque at all (the 3D canvas) means unknown. Returns candidate
  // backgrounds; the text is flagged only if it fails against every one (best case).
  const STOP = /(rgba?\([^)]*\)|hsla?\([^)]*\)|oklab\([^)]*\)|oklch\([^)]*\)|lab\([^)]*\)|lch\([^)]*\)|color\([^)]*\)|#[0-9a-f]{3,8}\b|transparent)/gi;
  const backgrounds = (el) => {
    const layers = [];
    let opaque = false;
    for (let n = el; n && !opaque; n = n.parentElement) {
      const cs = getComputedStyle(n);
      const img = cs.backgroundImage;
      if (img && img !== "none") {
        if (/url\(/.test(img)) return null;
        const stops = (img.match(STOP) || []).map((x) => x.toLowerCase() === "transparent" ? [0, 0, 0, 0] : rgba(x)).filter(Boolean);
        if (stops.length) { layers.push(stops); if (stops.every((c) => c[3] >= 0.999)) { opaque = true; break; } }
      }
      const c = rgba(cs.backgroundColor);
      if (c && c[3] > 0) { layers.push([c]); if (c[3] >= 0.999) opaque = true; }
    }
    if (!opaque) return null;
    let opts = layers.pop();
    while (layers.length) {
      const top = layers.pop(), next = [];
      for (const t of top) for (const b of opts) if (next.length < 12) next.push(t[3] >= 0.999 ? t : over(t, b));
      opts = next;
    }
    return opts;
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
    let ratio = 0;
    for (const bg of backs) {
      const L1 = lum(over([fg[0], fg[1], fg[2], alpha], bg)), L2 = lum(bg);
      ratio = Math.max(ratio, (Math.max(L1, L2) + 0.05) / (Math.min(L1, L2) + 0.05));
    }
    const size = parseFloat(cs.fontSize) || 16, weight = Number(cs.fontWeight) || 400;
    const large = size >= 24 || (size >= 18.66 && weight >= 700);
    const need = large ? 3 : 4.5;
    if (ratio < need) {
      out.contrast.push({ el: desc(el), text: text(el, 40), ratio: Math.round(ratio * 100) / 100, need,
        fontPx: Math.round(size * 10) / 10, shadow: cs.textShadow !== "none", gradient: backs.length > 1, box: r4(el.getBoundingClientRect()) });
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
      overText: on ? text(on.el, 24) : "", pct, box: [Math.round(l), Math.round(t), Math.round(w), Math.round(h)] });
    if (out.overlaps.length >= 60) break;
  }

  // BOXES for the probe's element descriptors (#id, tag.class1.class2, tag): visible matches in root.
  for (const d of [...new Set(descs)].slice(0, 400)) {
    let list = [];
    try { list = [...root.querySelectorAll(d)]; if (root.matches(d)) list.unshift(root); } catch { continue; }
    out.boxes[d] = list.filter(shown).slice(0, 8).map((el) => {
      const r = el.getBoundingClientRect();
      return { box: r4(r), text: (el.textContent || "").trim().replace(/\s+/g, " ").slice(0, 40), w: Math.round(r.width), h: Math.round(r.height) };
    });
  }
  return out;
}

/** Every element descriptor the probe names (for archiveProbe's box lookup). */
export function probeDescs(probe) {
  const out = [];
  for (const v of Object.values(probe || {})) if (Array.isArray(v)) {
    for (const f of v) if (f && typeof f === "object" && typeof f.el === "string") out.push(f.el);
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
  hudOverlap: { sev: "error", label: "HUD readout over a control", src: "layout-audit" },
  mapBlank: { sev: "warn", label: "Map canvas blank / cropped", src: "layout-audit" },
  overlap: { sev: "warn", label: "Overlapping controls", src: "archive" },
  tap44: { sev: "warn", label: "Tap target under 44 px (touch)", src: "archive" },
  contrast: { sev: "warn", label: "Low text contrast", src: "archive" },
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
  if (raw?.error) out.push({ rule: "probeError", sev: "info", el: "", text: "", box: null, detail: String(raw.error).slice(0, 160) });
  const st = raw?.state || {};
  for (const el of st.loading || []) add("capturedLoading", { el: String(el) }, `still loading after ${st.busy_wait_ms ?? "?"} ms`, null);
  if (st.rotate_gate && !st.rotate_gate.passed) add("rotateGate", { el: "#rotate-device" }, st.rotate_gate.why || "RACE IN PORTRAIT did not lift the gate", null);
  for (const f of probe.clipped || []) {
    const p = f.past || {};
    const side = Object.entries(p).filter(([, v]) => v > 1).map(([k, v]) => `${k} ${v}px`).join(", ");
    // Text or a control cut off is a defect; clipped artwork with no text (svg paths, car art) usually is not.
    const deco = !norm(f.text) && !/^(button|a|input|select|label)\b/.test(f.el) ? "info" : undefined;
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
  const tiny = new Set((probe.tinyTaps || []).map((f) => `${f.el}|${f.w}|${f.h}|${f.text}`));
  const coarse = arc.coarse !== false;   // unknown pointer: judge as touch (the archive is phone first)
  for (const f of probe.smallTaps || []) {
    const size = `${f.w}x${f.h}px`;
    if (tiny.has(`${f.el}|${f.w}|${f.h}|${f.text}`)) add("tinyTap", f, size);
    else if (coarse && Math.min(f.w, f.h) < 44) add("tap44", f, size);
    else add("smallTap", f, `${size} (floor ${probe.thresholds?.smallTaps?.floor ?? probe.tapFloor ?? "?"}px)`);
  }
  for (const f of probe.truncated || []) add("truncated", f, "text-overflow: ellipsis");
  for (const f of probe.deepScroll || []) add("deepScroll", f, `${f.screens} screens of scroll`);
  for (const f of arc.overlaps || []) add("overlap", f, `${f.pct}% under ${f.over || "?"}${f.overText ? ` "${f.overText}"` : ""}`, f.box);
  for (const f of arc.contrast || []) {
    // Shadowed text can still read on a weak background: warn only when clearly low.
    const soft = f.shadow && f.ratio >= 3;
    add("contrast", f, `${f.ratio}:1 (needs ${f.need}:1, ${f.fontPx}px${f.shadow ? ", text-shadow" : ""}${f.gradient ? ", best gradient stop" : ""})`, f.box, soft ? "info" : undefined);
  }
  // De-duplicate (same rule/el/text) and cap each rule; the cap is recorded, never silent.
  const seen = new Set(), per = {}, capped = {};
  const kept = [];
  for (const f of out) {
    const k = findingKey(f);
    if (seen.has(k)) continue;
    seen.add(k);
    per[f.rule] = (per[f.rule] || 0) + 1;
    if (per[f.rule] > maxPerRule) { capped[f.rule] = (capped[f.rule] || 0) + 1; continue; }
    kept.push(f);
  }
  return { findings: kept, capped };
}

/** Identity of a finding across snapshots (position-free: boxes move when unrelated UI changes). */
export function findingKey(f) {
  return `${f.rule}|${f.el}|${norm(f.text)}`;
}

/**
 * Gallery manifest + raw lint dir -> lint.json document. readRaw(relPath) returns parsed JSON or null.
 * cells: archive slots (profile x form -> viewport) as in config/capture.json.
 */
export function buildLint({ manifest, cells, readRaw, sha = null, maxPerRule }) {
  const byVp = new Map(cells.map((c) => [c.viewport, c]));
  const out = [];
  let missing = 0;
  for (const c of manifest.cells || []) {
    const slot = byVp.get(c.viewport);
    if (!slot || !c.shot || c.skipped) continue;
    const rel = c.shot.replace(/^shots\//, "lint/").replace(/\.png$/, ".json");
    const raw = readRaw(rel);
    if (!raw) { missing++; continue; }
    const { findings, capped } = lintCell(raw, { maxPerRule });
    out.push({ screen: c.screen, profile: slot.profile, form: slot.form, viewport: c.viewport,
      vw: raw.archive?.vw ?? null, vh: raw.archive?.vh ?? null, coarse: raw.archive?.coarse ?? null,
      findings, ...(Object.keys(capped).length ? { capped } : {}) });
  }
  const counts = { error: 0, warn: 0, info: 0 };
  for (const c of out) for (const f of c.findings) counts[f.sev]++;
  return { version: LINT_VERSION, sha, rules: RULES, counts, cells_without_lint: missing, cells: out };
}
