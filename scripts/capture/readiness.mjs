// readiness.mjs — "is this screen ready to shoot?" for the archive's gallery (hook.mjs, #74).
//
// Before layout-audit measures and shoots a screen, the hook waits until the screen is done
// loading, within a per-screen time budget (config/capture.json `readiness`):
//   - busy:    no loading indicator shows in the screen root (.dh-loading, aria-busy, a
//              select reading "loading…");
//   - fonts:   no web font face is still loading: each FontFace's own status, not the set's
//              document.fonts.status, which Chromium flips to "loaded" only after a layout that
//              follows the last load (FontFaceSetDocument waits for a clean layout). Behind long
//              main-thread frames (a SwiftShader 3D reveal) the set trailed its faces by two frames
//              in a local repro (3 s frames: face loaded at 12 s, set at 18 s) and held garage at
//              "not ready after 87s (fonts)" on CI (run 50518424193 desktop b7) while the same cell
//              alone saw fonts at 4.7 s. Same requirement, read where it cannot lag;
//   - images:  every visible <img> in the root is decoded;
//   - network: no fetch/XHR in flight for `network_idle_ms` (networkTracker, an init script);
//   - ready:   the screen's own f1-game signal, a JS expression (e.g. the garage's first frame,
//              __apex.garagePrebuild().firstFrame), when the config names one;
//   - min:     at least `min_ms` since the screen's open() started;
//   - stable:  (screens with `stable: true`: the 3D garage and photo screens) two frames
//              `stable_gap_ms` apart differ in under `stable_max_pct` of pixels, and under
//              `blank_max_pct` of the frame is near-black (the 3D view has drawn).
//   - scene:   (screens with `scene: true`: every 3D tuner / studio / garage screen) the visible
//              3D scene is drawn, not black: on a `scene_grid` x `scene_grid` grid of viewport
//              points, those where the topmost element is a <canvas> (so the UI panels covering
//              the scene do not count) must be under `scene_black_max_pct` % near-black with a
//              mean luma of at least `scene_min_luma`, on the second (settled) frame. Whole-frame
//              black % alone let a black scene through behind a big panel (#74: lightingtunerfly,
//              photocontrols, cameratuner, flybyeditor). Fewer than `scene_min_points` scene
//              points (the UI covers the scene) passes and records scene: null.
//   reveal_scene: (the tuner / free-camera screens, whose content IS the race's 3D view) f1-game's
//              gallery boots every cell with __apex.headless(true) (render() skipped) and #game
//              visibility:hidden (menu-capture bootPage hideGame), so these screens were black by
//              construction, or showed a stale frame by luck (#74 row 4). Before each stability
//              check the hook shows #game and paints `reveal_frames` frames with headless off, then
//              turns headless back on so that frame holds still (revealScene); the between-cell reset
//              hides #game again (hook.mjs undoShotState, __archiveShotUndo.scene).
//              A reveal_scene screen whose `ready` signal is only stamped by a DRAWN frame (the garage:
//              GaragePrebuild firstFrame) is also painted while that signal is false, at most every
//              `reveal_every_ms`: headless, the game never draws, so the signal never comes (#74
//              garage "not ready ... (ready signal)" in random cells, run 50490410050).
//   settle:    (photostudio*, garage*, selectcar, careergarage) a JS expression that must also hold, for something that comes WITHOUT
//              frames: the studio's garage exterior loads on a headless page by itself. It is waited for
//              without painting (a paint every `reveal_every_ms` while it loaded starved the load: the
//              exterior took 60 s+ instead of 10-15 s locally, and 3 of 12 cells ran out of time), and
//              the frame-stamped `ready` is only painted for once it holds. A frame painted before
//              `settle` held can predate what it waited for, so the scene is painted again before the
//              first stability check unless the last paint came after `settle` held, and a frame
//              after which `settle` no longer holds is not shot (#199). `settle_why`: a
//              short in-page diagnosis for the skip reason, like ready_why.
//              The scene is painted once before the first stability check, and again only after a
//              check that found it black / not drawn (at most every `reveal_every_ms`): repainting
//              before EVERY check left a frame still landing during the two shots on a slow CI host
//              (flybyeditor "frame not settled (0.75%)", run 50491581768), so it never settled.
//   freeze_scene: (the race-view tuner screens: cameratuner, lightingtuner*, flybyeditor,
//              photocontrols) these are live 3D scenes: the race runs under the open panel and the
//              reveal's frames were never waited for, so on CI SwiftShader a frame was still being
//              rasterised during the two stability shots and the check never settled ("frame not
//              settled (48.6% / 61% changed)", or the shot itself timed out behind the GPU backlog;
//              run 50497969959: the 3-frame reveal alone took 18-69 s there). With freeze_scene the
//              reveal freezes the sim (__apex.freeze(true); undone at the next screen start) and,
//              after its frames, waits for f1-game's own soft present (__apex.awaitPresent: the
//              frame's synchronous readback blitted onto #game-soft, so no GL work is left in
//              flight) before render() goes off again. The frame on screen is then a finished,
//              still frame: the check is ONE shot for "drawn, not black" (blank_max_pct and the
//              scene grid) instead of two shots that must match. When f1-game has no soft present
//              (headed, or an old tree) the two-shot settle check runs as before.
//   present_scene: (garage*, selectcar, careergarage: menu garages, no race to freeze) the reveal waits for
//              f1-game's soft present like freeze_scene, without the freeze and with the two-shot settle
//              check kept, and the scene is painted again once `ready` holds unless the last paint came
//              after it. Without it the frame on #game-soft was whatever the page last PRESENTED: a
//              freeze_scene screen shot before (photostudio*, whose reveal awaits the present) left its
//              frame there, the garage's own reveal frames were never blitted before headless went back
//              on, and two shots of that stale frame passed as settled (#129: careergarage showed the
//              Red Bull bay under GARAGE ALPINE after photostudio; garage / garagelivery / selectcar /
//              careergarage showed photostudiocircuit's pit straight, read as "mid-arrival"; local repro
//              f1-game ddff927d42, ios-iphone-landscape photostudio -> careergarage, fixed by the present).
//   ready_selector: optional CSS selector that must match for the screen to be ready (a positive
//              "done" signal, e.g. datalive's settled tab body). Kept apart from `ready` so it is
//              a one-line config change (datalive: #dh-panel not aria-busy, f1-game #13936, plus its settled tab body).
//   open_timeout_ms: (hook.mjs) a floor for the Playwright timeouts of the screen's own recipe
//              (waitForFunction / waitForSelector / selectOption / click) while it is the open
//              screen: f1-game's recipes budget for f1-game's runners, not for two archive cells
//              sharing a CI runner (photostudiocircuit's cold circuit switch, see config).
//   shots:     the stability shots get `shot_timeout_ms` (default 60 s; layout-audit gives its own
//              shot 300 s). Playwright's 12 s page default was too short for a frame with a visible
//              WebGL canvas on CI SwiftShader ("page.screenshot: Timeout 12000ms exceeded" on
//              cameratuner, lightingtuner, photocontrols, flybyeditor in run 50491581768; 0.4-5.5 s
//              locally). A shot that still fails is a failed check (the wait goes on to max_ms), not a throw.
//   repick:    (hook.mjs withRepick) { fell_back: JS expression, select, value, tries, poll_ms }: while the screen's
//              recipe waits (waitForFunction), a pick f1-game dropped is made again through the same control.
//              photostudiocircuit: f1-game gives SUBJECT circuit 20 s, then reopens the studio on the garage.
//   open_why:  (hook.mjs) optional JS expression printed with a timed-out recipe call's log: the
//              page state the recipe was waiting on (e.g. Photo Studio's source and the menu prep).
//   ready_why: optional JS expression giving a short in-page diagnosis, appended to the skip
//              reason when the `ready` signal never held (e.g. the garage's prebuild state).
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
export function readyFacts({ root: rootSel, ready = null, scene = 0, why = null, sel = null, settle = null, settleWhy = null }) {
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
  let selected = null;
  if (sel) {
    try { selected = !!document.querySelector(sel); } catch (e) { selected = "error: " + String(e && e.message || e).slice(0, 80); }
  }
  let readyWhy = null;
  if (why && custom !== true) {
    try { readyWhy = String((0, eval)(why)).slice(0, 160); } catch (e) { readyWhy = "error: " + String(e && e.message || e).slice(0, 80); }
  }
  let settled = null, settledWhy = null;
  if (settle) {
    try { settled = !!(0, eval)(settle); } catch (e) { settled = "error: " + String(e && e.message || e).slice(0, 80); }
    if (settled !== true && settleWhy) {
      try { settledWhy = String((0, eval)(settleWhy)).slice(0, 160); } catch (e) { settledWhy = "error: " + String(e && e.message || e).slice(0, 80); }
    }
  }
  // 3D scene sample points: grid points (CSS px) whose topmost element is a canvas
  let scenePts = null;
  if (scene > 0) {
    scenePts = [];
    const W = innerWidth, H = innerHeight;
    for (let j = 0; j < scene; j++) {
      for (let i = 0; i < scene; i++) {
        const x = Math.round((i + 0.5) * W / scene), y = Math.round((j + 0.5) * H / scene);
        const el = document.elementFromPoint(x, y);
        if (el && el.tagName === "CANVAS") scenePts.push([x, y]);
      }
    }
  }
  // fonts: the faces' own status (see header), the set's status only where faces cannot be listed
  const fs = document.fonts;
  let fontsLoading = [];
  if (fs && typeof fs[Symbol.iterator] === "function") {
    for (const f of fs) if (f.status === "loading") fontsLoading.push(`${f.family} ${f.weight}${f.style && f.style !== "normal" ? " " + f.style : ""}`);
  } else if (fs && fs.status !== "loaded") fontsLoading = ["document.fonts " + fs.status];
  return {
    busy, images, scenePts,
    fonts: fontsLoading.length === 0, fontsLoading: fontsLoading.slice(0, 3),
    inflight: net ? net.inflight : 0,
    idleMs: net ? Math.round(performance.now() - net.last) : 1e9,
    custom, readyWhy, ...(sel ? { selected } : {}), ...(settle ? { settled, ...(settledWhy ? { settleWhy: settledWhy } : {}) } : {}),
  };
}

/** In-page: show the race's 3D view for this shot (see reveal_scene above): #game visible, render
 *  `frames` animation frames (headless off), then headless again so the drawn frame holds still
 *  for the stability check and the shot. Self-contained; the frames resolve within `cap_ms`.
 *  freeze (freeze_scene above): the live race's sim is frozen first (undo keeps the prior state),
 *  and after the frames f1-game's soft present is awaited (`present_ms`), so the frame left on
 *  screen is finished: `presented` is the blit generation, or null with `present_why`. */
export async function revealScene({ frames = 3, cap_ms = 6000, freeze = false, present_ms = 0 } = {}) {
  const g = document.getElementById("game");
  const a = globalThis.__apex;
  if (!g || !a || typeof a.headless !== "function") return { revealed: false, why: "no #game or __apex.headless()" };
  const u = (globalThis.__archiveShotUndo ||= {});
  if (!u.scene) u.scene = { vis: g.style.visibility };
  g.style.visibility = "visible";
  // the soft-GL present overlay too: hook.mjs resetBackdrop hides it at every screen start (#129 W3)
  const soft = document.getElementById("game-soft");
  if (soft) { if (!("soft" in u.scene)) u.scene.soft = soft.style.visibility; soft.style.visibility = "visible"; }
  let frozen = null;
  if (freeze && typeof a.freeze === "function") {
    let info = null;
    try { info = a.info?.(); } catch { /* old tree */ }
    if (info?.track && (info.state === "race" || info.state === "count")) {
      if (!("frozen" in u.scene)) u.scene.frozen = !!a.freeze();
      a.freeze(true);
      frozen = true;
    }
  }
  const t0 = performance.now();
  a.headless(false);
  let n = 0, presented = null, presentWhy = null;
  try {
    await new Promise((done) => {
      const cap = setTimeout(done, cap_ms);
      const tick = () => { if (++n >= frames) { clearTimeout(cap); done(); } else requestAnimationFrame(tick); };
      requestAnimationFrame(tick);
    });
    if (present_ms > 0) {
      // GLX is a top-level lexical global in f1-game (not window.GLX); this runs as a page script.
      // eslint-disable-next-line no-undef
      const soft = typeof GLX !== "undefined" && GLX && typeof GLX.softPresentState === "function" ? GLX.softPresentState() : null;
      if (!soft || !soft.on || typeof a.awaitPresent !== "function") presentWhy = soft ? "soft present off" : "no soft present";
      else {
        try { presented = await a.awaitPresent(present_ms); } catch (e) { presentWhy = String(e && e.message || e).slice(0, 80); }
        if (typeof presented !== "number") { presentWhy ??= `awaitPresent gave ${String(presented)}`; presented = null; }
      }
    }
  } finally { a.headless(true); }
  return { revealed: true, frames: n, ms: Math.round(performance.now() - t0), was: u.scene.vis || "",
    ...(freeze || present_ms > 0 ? { frozen, presented, ...(presentWhy ? { present_why: presentWhy } : {}) } : {}) };
}

/** revealScene's default frame cap (cap_ms): a paint may take this on top of its present wait. */
export const REVEAL_CAP_MS = 6000;

const DEFAULTS = { max_ms: 20000, min_ms: 0, network_idle_ms: 500, poll_ms: 150, ready: null, ready_why: null, reveal_every_ms: 1000, settle: null, settle_why: null, shot_timeout_ms: 60000,
  freeze_scene: false, present_scene: false, clock_step_ms: 0, present_timeout_ms: 45000, ready_selector: null, open_timeout_ms: 0, open_why: null, repick: null, step_slack_ms: 0,
  network: true, stable: false, stable_gap_ms: 400, stable_max_pct: 0.1, blank_max_pct: 60,
  scene: false, reveal_scene: false, reveal_frames: 3, scene_grid: 24, scene_min_points: 12, scene_black_max_pct: 80, scene_min_luma: 12 };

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
  spec.open_timeout_ms = Math.round((spec.open_timeout_ms || 0) * scale);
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
    ready: (!spec.ready || facts.custom === true) && (!spec.ready_selector || facts.selected === true),
    min: sinceOpenMs >= spec.min_ms,
    ...(spec.settle ? { settle: facts.settled === true } : {}),
  };
}

/** What is still not ready, for the skip reason. */
export function describeNotReady(conds, facts, stable) {
  const out = [];
  if (!conds.busy) out.push(`loading: ${facts.busy.slice(0, 3).join(", ")}`);
  if (!conds.fonts) out.push(facts.fontsLoading?.length ? `fonts: ${facts.fontsLoading.join(", ")} loading` : "fonts");
  if (!conds.images) out.push(`images: ${facts.images.slice(0, 2).join(", ")}`);
  if (!conds.network) out.push(`network: ${facts.inflight} in flight`);
  if (!conds.ready && facts.custom !== true && facts.custom != null) out.push(`ready signal${typeof facts.custom === "string" ? " " + facts.custom : ""}${facts.readyWhy ? ": " + facts.readyWhy : ""}`);
  if (!conds.ready && "selected" in facts && facts.selected !== true) out.push(`ready selector${typeof facts.selected === "string" ? " " + facts.selected : " not matched"}`);
  if (!conds.min) out.push("min time");
  if (conds.settle === false) out.push(`settling${typeof facts.settled === "string" ? " " + facts.settled : ""}${facts.settleWhy ? ": " + facts.settleWhy : ""}`);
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

/** The 3D scene at sample points [[x, y]] (CSS px) of a decoded frame: { points, blackPct, luma }.
 *  Points outside the frame are ignored. null when there are no points. */
export function sceneStats(f, pts) {
  let n = 0, black = 0, sum = 0;
  for (const [x, y] of pts || []) {
    if (x < 0 || y < 0 || x >= f.w || y >= f.h) continue;
    const o = (y * f.w + x) * f.ch;
    const r = f.px[o], g = f.ch > 1 ? f.px[o + 1] : r, b = f.ch > 1 ? f.px[o + 2] : r;
    const l = 0.2126 * r + 0.7152 * g + 0.0722 * b;
    n++; sum += l; if (l < 16) black++;
  }
  return n ? { points: n, blackPct: +(100 * black / n).toFixed(1), luma: +(sum / n).toFixed(1) } : null;
}

/** Is the visible 3D scene drawn? { ok, why, scene } (ok when too few scene points to judge). */
export function judgeScene(scene, spec) {
  if (!scene || scene.points < spec.scene_min_points) return { ok: true, why: "", scene };
  const bad = scene.blackPct > spec.scene_black_max_pct || scene.luma < spec.scene_min_luma;
  return { ok: !bad, why: bad ? `3D scene not drawn (${scene.blackPct}% of ${scene.points} scene points black, luma ${scene.luma})` : "", scene };
}

/** Two shots `gap` ms apart: settled and drawn? `shoot()` returns a PNG Buffer. scenePts: the
 *  3D scene's sample points (readyFacts), judged on the second frame when given.
 *  single: one shot, judged only for "drawn" (a frozen, presented frame: freeze_scene above);
 *  changedPct is then null. */
export async function checkStable(shoot, spec, sleep = (ms) => new Promise((r) => setTimeout(r, ms)), scenePts = null, { single = false } = {}) {
  let a = null, b;
  try {
    if (!single) {
      a = decodePng(await shoot(spec.shot_timeout_ms));
      await sleep(spec.stable_gap_ms);
    }
    b = decodePng(await shoot(spec.shot_timeout_ms));
  } catch (e) {
    return { ok: false, why: `screenshot failed: ${String(e && e.message || e).split("\n")[0].slice(0, 100)}`, shotError: true, changedPct: null, blackPct: null };
  }
  const s = frameStats(a, b);
  if (single) s.changedPct = null;
  const settled = single || s.changedPct <= spec.stable_max_pct;
  const sc = scenePts ? judgeScene(sceneStats(b, scenePts), spec) : null;
  const ok = settled && s.blackPct <= spec.blank_max_pct && (!sc || sc.ok);
  const why = !settled ? `frame not settled (${s.changedPct}% changed)` : s.blackPct > spec.blank_max_pct ? `frame mostly black (${s.blackPct}%)` : sc && !sc.ok ? sc.why : "";
  return { ok, why, ...s, ...(sc ? { scene: sc.scene } : {}) };
}

/**
 * Wait until the open screen is ready (see header). evaluate: the page's unpatched evaluate;
 * shoot: () => PNG Buffer at CSS scale; openAt: Date.now() when open() started (or null).
 * Returns { ok, ready_ms, wait_ms, first: {cond: ms since open}, stable?, why? }.
 * guard(step, fn, answerMs): runs each page step (hook.mjs: the cell watchdog, watchdog.mjs) with its name
 * ("readiness facts", "readiness reveal + present_scene (awaitPresent)", "readiness stability shot") and the
 * time it may take: what is left of max_ms, at least the step's own cap. A step that throws ends the wait.
 */
export async function waitReady({ evaluate, shoot, root, spec, openAt, now = Date.now, sleep = (ms) => new Promise((r) => setTimeout(r, ms)), guard = (step, fn) => fn() }) {
  const t0 = now(), base = openAt ?? t0, deadline = t0 + spec.max_ms;
  const first = {};
  const src = `(${readyFacts})(${JSON.stringify({ root, ready: spec.ready, scene: spec.scene ? spec.scene_grid : 0, why: spec.ready_why, sel: spec.ready_selector, settle: spec.settle, settleWhy: spec.settle_why })})`;
  let facts = null, conds = null, stable = null, reveal = null, paintedAt = -Infinity, settledAt = null, paints = 0, paintsAtReady = null;
  const paintStep = `readiness reveal${spec.freeze_scene ? " + freeze_scene (awaitPresent)" : spec.present_scene ? " + present_scene (awaitPresent)" : ""}`;
  const factsStep = `readiness facts${spec.settle ? " (settle)" : ""}`;
  const readFacts = () => guard(factsStep, () => evaluate(src), Math.max(0, deadline - now()));
  const paint = async () => {
    paintedAt = now(); paints++;
    const present = spec.freeze_scene || spec.present_scene ? { present_ms: Math.max(1000, Math.min(spec.present_timeout_ms, deadline - now())) } : {};
    const freeze = spec.freeze_scene ? { freeze: true } : {};
    const own = (present.present_ms || 0) + REVEAL_CAP_MS;   // revealScene's frame cap + the present wait
    const src = `(${revealScene})(${JSON.stringify({ frames: spec.reveal_frames, ...freeze, ...present })})`;
    try { reveal = await guard(paintStep, () => evaluate(src), Math.max(own, deadline - now())); }
    catch (e) {
      if (/^watchdog: /.test(String(e?.message))) throw e;
      reveal = { revealed: false, why: String(e && e.message || e).split("\n")[0].slice(0, 120) };
    }
  };
  for (;;) {
    facts = await readFacts();
    const t = now();
    conds = conditions(facts, spec, t - base);
    for (const [k, v] of Object.entries(conds)) if (v && first[k] == null) first[k] = t - base;
    settledAt = conds.settle === false ? null : settledAt ?? t;
    paintsAtReady = conds.ready ? paintsAtReady ?? paints : null;   // paints made before `ready` first held
    // a frame-stamped ready signal (the garage's firstFrame) needs a drawn frame: paint, then poll again
    // (only once `settle` holds: painting while it loads starves it; see header)
    if (spec.reveal_scene && spec.ready && !conds.ready && conds.settle !== false && t - paintedAt >= spec.reveal_every_ms && t < deadline) {
      await paint();
      continue;
    }
    if (Object.values(conds).every(Boolean)) {
      if (!spec.stable && !spec.scene) break;
      // paint before the first check, then only after a check that found the scene black / not
      // drawn: a repaint before every check can land mid-check and never settle (see header)
      const undrawn = stable && !stable.ok && !stable.shotError && !/not settled/.test(stable.why);
      // settle: the last paint predates it, so it may not show what `settle` waited for
      // present_scene: the last paint must come after `ready` held (the garage room built for this visit's team)
      const stale = (!!spec.settle && paintedAt < settledAt) || (!!spec.present_scene && paints === paintsAtReady);
      if (spec.reveal_scene && (!reveal || stale || (undrawn && t - paintedAt >= spec.reveal_every_ms))) {
        await paint(); facts = await readFacts();   // scene points with #game shown
      }
      // the painted frame can itself ask for another outside (a career team's circuit after free play's): that
      // frame lacks it, so it is not shot; wait for `settle` again, then paint (stale)
      if (spec.settle && facts.settled !== true) { conds = conditions(facts, spec, now() - base); settledAt = null; }
      else {
        // a frozen scene whose frame f1-game presented holds still by construction: one shot, judged for "drawn"
        const single = !!(spec.freeze_scene && reveal && typeof reveal.presented === "number");
        stable = await guard("readiness stability shot", () => checkStable(shoot, spec.stable ? spec : { ...spec, stable_max_pct: 100, blank_max_pct: 100 }, sleep, spec.scene ? facts.scenePts : null, { single }),
          (single ? 1 : 2) * spec.shot_timeout_ms + (single ? 0 : spec.stable_gap_ms));
        if (stable.ok) { first.stable ??= now() - base; break; }
      }
    }
    if (now() >= deadline) {
      return { ok: false, ready_ms: null, wait_ms: now() - t0, first, stable, ...(reveal ? { reveal } : {}),
        why: describeNotReady(conds, facts, stable) || "unknown" };
    }
    await sleep(spec.poll_ms);
  }
  const t = now();
  return { ok: true, ready_ms: t - base, wait_ms: t - t0, first,
    ...(stable ? { stable: { changedPct: stable.changedPct, blackPct: stable.blackPct } } : {}),
    ...(stable && "scene" in stable ? { scene: stable.scene } : {}), ...(reveal ? { reveal } : {}) };
}
