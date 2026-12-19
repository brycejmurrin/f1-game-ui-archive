// readiness.mjs — "is this screen ready to shoot?" for the archive's gallery (hook.mjs, #74).
//
// Before layout-audit measures and shoots a screen, the hook waits until the screen is done
// loading, within a per-screen time budget (config/capture.json `readiness`):
//   - busy:    no loading indicator shows in the screen root (.dh-loading, aria-busy, a
//              select reading "loading…");
//   - fonts:   document.fonts is loaded;
//   - images:  every visible <img> in the root is decoded;
//   - network: no fetch/XHR in flight for `network_idle_ms` (networkTracker, an init script);
//   - ready:   the screen's own f1-game signal, a JS expression (e.g. the garage's first frame,
//              __apex.garagePrebuild().firstFrame), when the config names one;
//   - min:     at least `min_ms` since the screen's open() started;
//   - stable:  (screens with `stable: true`: the 3D garage and photo screens) two frames
//              `stable_gap_ms` apart differ in under `stable_max_pct` of pixels, and under
//              `blank_max_pct` of the frame is near-black (the 3D view has drawn).
// The time each condition first held, and the total ready time from open(), are recorded per
// cell (capture.json `ready`). A screen not ready by `max_ms` is not shot: the hook throws, so
// layout-audit skips the cell with "not ready after Ns (...)". capture.mjs's retry pass runs it
// again alone with every budget scaled by `retry_scale`; still not ready, it stays skipped
// and the capture is partial (never a mid-load frame).
import zlib from "node:zlib";

/** Init script: counts in-flight fetch/XHR so readiness can wait for the network to go idle. */
export function networkTracker() {
  if (globalThis.__archiveNet) return;
  const net = (globalThis.__archiveNet = { inflight: 0, last: performance.now() });
  const done = () => { net.inflight = Math.max(0, net.inflight - 1); net.last = performance.now(); };
  const f = globalThis.fetch;
  if (typeof f === "function") {
    globalThis.fetch = function (...a) {
      net.inflight++; net.last = performance.now();
      let p;
      try { p = f.apply(this, a); } catch (e) { done(); throw e; }
      return p.then((r) => { done(); return r; }, (e) => { done(); throw e; });
    };
  }
  const X = globalThis.XMLHttpRequest;
  if (X && X.prototype && typeof X.prototype.send === "function") {
    const send = X.prototype.send;
    X.prototype.send = function (...a) {
      net.inflight++; net.last = performance.now();
      this.addEventListener("loadend", done, { once: true });
      try { return send.apply(this, a); } catch (e) { done(); throw e; }
    };
  }
}

/** In-page facts for one readiness poll. Self-contained (runs in the page). */
export function readyFacts({ root: rootSel, ready = null }) {
  const root = (rootSel && document.querySelector(rootSel)) || document.body;
  const shown = (el) => {
    const r = el.getBoundingClientRect();
    if (r.width < 1 || r.height < 1) return false;
    return typeof el.checkVisibility !== "function" || el.checkVisibility({ visibilityProperty: true, opacityProperty: true });
  };
  const desc = (el) => el.id ? "#" + el.id : el.tagName.toLowerCase() + (typeof el.className === "string" && el.className.trim() ? "." + el.className.trim().split(/\s+/)[0] : "");
  const busy = [];
  for (const el of root.querySelectorAll('.dh-loading, [aria-busy="true"]')) if (shown(el)) busy.push(desc(el));
  for (const s of root.querySelectorAll("select")) {
    const t = (s.selectedOptions?.[0]?.textContent || "").trim();
    if (shown(s) && /^loading\b/i.test(t)) busy.push(`${desc(s)} "${t}"`);
  }
  const images = [];
  for (const img of root.querySelectorAll("img")) {
    if (!img.getAttribute("src") || !shown(img)) continue;
    if (!img.complete || img.naturalWidth === 0) images.push(desc(img) + (img.currentSrc ? " " + String(img.currentSrc).split("/").pop().slice(0, 40) : ""));
  }
  const net = globalThis.__archiveNet;
  let custom = null;
  if (ready) {
    try { custom = !!(0, eval)(ready); } catch (e) { custom = "error: " + String(e && e.message || e).slice(0, 80); }
  }
  return {
    busy, images,
    fonts: !document.fonts || document.fonts.status === "loaded",
    inflight: net ? net.inflight : 0,
    idleMs: net ? Math.round(performance.now() - net.last) : 1e9,
    custom,
  };
}

const DEFAULTS = { max_ms: 20000, min_ms: 0, network_idle_ms: 500, poll_ms: 150, ready: null,
  network: true, stable: false, stable_gap_ms: 400, stable_max_pct: 0.1, blank_max_pct: 60 };

/** Readiness spec for a screen: config default, then the first matching `screens` entry
 *  (exact id, else the longest "prefix*" pattern). Budgets are scaled by `scale` (retry pass). */
export function readinessFor(cfg = {}, screen = null, scale = 1) {
  const pats = Object.entries(cfg.screens || {});
  let hit = screen ? pats.find(([k]) => k === screen) : null;
  if (!hit && screen) hit = pats.filter(([k]) => k.endsWith("*") && screen.startsWith(k.slice(0, -1))).sort((a, b) => b[0].length - a[0].length)[0];
  const spec = { ...DEFAULTS, ...(cfg.default || {}), ...(hit ? hit[1] : {}) };
  for (const k of Object.keys(spec)) if (k.startsWith("_")) delete spec[k];
  spec.max_ms = Math.round(spec.max_ms * scale);
  spec.min_ms = Math.round(spec.min_ms * scale);
  spec.pattern = hit ? hit[0] : null;
  return spec;
}

/** Which conditions hold for one poll. */
export function conditions(facts, spec, sinceOpenMs) {
  return {
    busy: facts.busy.length === 0,
    fonts: !!facts.fonts,
    images: facts.images.length === 0,
    network: !spec.network || (facts.inflight === 0 && facts.idleMs >= spec.network_idle_ms),
    ready: !spec.ready || facts.custom === true,
    min: sinceOpenMs >= spec.min_ms,
  };
}

/** What is still not ready, for the skip reason. */
export function describeNotReady(conds, facts, stable) {
  const out = [];
  if (!conds.busy) out.push(`loading: ${facts.busy.slice(0, 3).join(", ")}`);
  if (!conds.fonts) out.push("fonts");
  if (!conds.images) out.push(`images: ${facts.images.slice(0, 2).join(", ")}`);
  if (!conds.network) out.push(`network: ${facts.inflight} in flight`);
  if (!conds.ready) out.push(`ready signal${typeof facts.custom === "string" ? " " + facts.custom : ""}`);
  if (!conds.min) out.push("min time");
  if (stable && !stable.ok) out.push(stable.why);
  return out.join("; ");
}

// ---- frame stability (PNG from page.screenshot) --------------------------------------

/** Minimal PNG decoder: 8-bit greyscale/RGB/RGBA (Chromium's screenshots), no interlace. */
export function decodePng(buf) {
  if (buf.readUInt32BE(0) !== 0x89504e47) throw new Error("not a PNG");
  let off = 8, w = 0, h = 0, depth = 0, type = 0, inter = 0;
  const idat = [];
  while (off < buf.length) {
    const len = buf.readUInt32BE(off), kind = buf.toString("ascii", off + 4, off + 8), data = buf.subarray(off + 8, off + 8 + len);
    if (kind === "IHDR") { w = data.readUInt32BE(0); h = data.readUInt32BE(4); depth = data[8]; type = data[9]; inter = data[12]; }
    else if (kind === "IDAT") idat.push(data);
    else if (kind === "IEND") break;
    off += 12 + len;
  }
  const ch = { 0: 1, 2: 3, 6: 4 }[type];
  if (depth !== 8 || !ch || inter) throw new Error(`unsupported PNG (depth ${depth}, type ${type}, interlace ${inter})`);
  const raw = zlib.inflateSync(Buffer.concat(idat)), stride = w * ch, px = Buffer.alloc(h * stride);
  for (let y = 0; y < h; y++) {
    const f = raw[y * (stride + 1)], src = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1)), row = y * stride;
    for (let x = 0; x < stride; x++) {
      const a = x >= ch ? px[row + x - ch] : 0, b = y ? px[row - stride + x] : 0, c = x >= ch && y ? px[row - stride + x - ch] : 0;
      let v = src[x];
      if (f === 1) v += a; else if (f === 2) v += b; else if (f === 3) v += (a + b) >> 1;
      else if (f === 4) { const p = a + b - c, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c); v += pa <= pb && pa <= pc ? a : pb <= pc ? b : c; }
      px[row + x] = v & 255;
    }
  }
  return { w, h, ch, px };
}

/** Two decoded frames -> % of pixels that changed (any channel by more than `thr`), and the
 *  % of near-black pixels (luma under 16) in the second. */
export function frameStats(a, b, thr = 24) {
  let changed = 0, black = 0;
  const n = b.w * b.h, same = a && a.w === b.w && a.h === b.h && a.ch === b.ch;
  for (let i = 0; i < n; i++) {
    const o = i * b.ch;
    const r = b.px[o], g = b.ch > 1 ? b.px[o + 1] : r, bl = b.ch > 1 ? b.px[o + 2] : r;
    if (0.2126 * r + 0.7152 * g + 0.0722 * bl < 16) black++;
    if (!same) continue;
    for (let k = 0; k < Math.min(3, b.ch); k++) if (Math.abs(a.px[o + k] - b.px[o + k]) > thr) { changed++; break; }
  }
  return { changedPct: same ? +(100 * changed / n).toFixed(3) : 100, blackPct: +(100 * black / n).toFixed(1) };
}

/** Two shots `gap` ms apart: settled and drawn? `shoot()` returns a PNG Buffer. */
export async function checkStable(shoot, spec, sleep = (ms) => new Promise((r) => setTimeout(r, ms))) {
  const a = decodePng(await shoot());
  await sleep(spec.stable_gap_ms);
  const b = decodePng(await shoot());
  const s = frameStats(a, b);
  const ok = s.changedPct <= spec.stable_max_pct && s.blackPct <= spec.blank_max_pct;
  const why = s.changedPct > spec.stable_max_pct ? `frame not settled (${s.changedPct}% changed)` : s.blackPct > spec.blank_max_pct ? `frame mostly black (${s.blackPct}%)` : "";
  return { ok, why, ...s };
}

/**
 * Wait until the open screen is ready (see header). evaluate: the page's unpatched evaluate;
 * shoot: () => PNG Buffer at CSS scale; openAt: Date.now() when open() started (or null).
 * Returns { ok, ready_ms, wait_ms, first: {cond: ms since open}, stable?, why? }.
 */
export async function waitReady({ evaluate, shoot, root, spec, openAt, now = Date.now, sleep = (ms) => new Promise((r) => setTimeout(r, ms)) }) {
  const t0 = now(), base = openAt ?? t0, deadline = t0 + spec.max_ms;
  const first = {};
  const src = `(${readyFacts})(${JSON.stringify({ root, ready: spec.ready })})`;
  let facts = null, conds = null, stable = null;
  for (;;) {
    facts = await evaluate(src);
    const t = now();
    conds = conditions(facts, spec, t - base);
    for (const [k, v] of Object.entries(conds)) if (v && first[k] == null) first[k] = t - base;
    if (Object.values(conds).every(Boolean)) {
      if (!spec.stable) break;
      stable = await checkStable(shoot, spec, sleep);
      if (stable.ok) { first.stable ??= now() - base; break; }
    }
    if (now() >= deadline) {
      return { ok: false, ready_ms: null, wait_ms: now() - t0, first, stable,
        why: describeNotReady(conds, facts, stable) || "unknown" };
    }
    await sleep(spec.poll_ms);
  }
  const t = now();
  return { ok: true, ready_ms: t - base, wait_ms: t - t0, first, ...(stable ? { stable: { changedPct: stable.changedPct, blackPct: stable.blackPct } } : {}) };
}
