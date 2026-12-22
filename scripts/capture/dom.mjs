// dom.mjs — a trimmed DOM / accessibility outline per screen x cell, taken right before each shot (#76, #77).
//
// f1-game agents rank a DOM/a11y snapshot above pixels (f1-game AGENTS.md "Seeing the game"), but may
// not start a browser. layout-audit's own DOM dump is off under --gallery, and hud-mock has none, so the
// archive takes its own: domOutline() runs in the page at shot time and keeps only what an agent asks
// about (where is X, what does it say, can it be tapped, is it under the notch). Format (v1):
//
//   { v, root, vw, vh, dpr, coarse, safe: {t,r,b,l}, title, n, truncated,
//     nodes: [{ i, p, tag, id?, cls?, role?, name?, text?, box:[x,y,w,h], vis:[x,y,w,h]|null,
//               focus?, tab?, state?, fixed?, scroll?:[clientH, scrollH], hidden?, inert?, z? }] }
//
//   box   CSS px from getBoundingClientRect; vis is box cut by every clipping ancestor and the viewport
//         (null: nothing of it shows).  p: index of the nearest kept ancestor (-1: none), so the tree can
//         be rebuilt without the nodes that were left out.  name: accessible name (aria-labelledby,
//         aria-label, <label>, alt, title, then text for controls).  hidden: inside an aria-hidden subtree.
//
// Kept nodes: rendered (checkVisibility) and one of: focusable / interactive, own text, an ARIA role or
// label, an id, img / canvas / svg with a role, a scroll container. svg descendants are dropped.
//
// patchPageForDom() hooks the two ways f1-game's capture tools take a shot (hook.mjs calls it once per
// page): page.screenshot({ path: <dir>/shots/<cell>.png }) (layout-audit --gallery: writes
// <dir>/archive-dom/<cell>.json) and CDP Page.captureScreenshot after page.evaluate(applyCell, cell)
// (hud-mock: writes <c.sideDir>/dom/<cell.id>.json, and, with c.hudLint, the lint facts to
// <c.sideDir>/lint/<cell.id>.json). Best effort: a failure writes { error } and never fails the shot.
import fs from "node:fs";
import path from "node:path";

export const DOM_VERSION = 1;
/** Raw-dir names next to layout-audit's shots/ (its own dom/ holds collectDomInfo dumps). */
export const GALLERY_DOM_DIR = "archive-dom";
/** Per-cell budget (bytes of compact JSON). Nodes past it are dropped from the end and counted. */
export const DOM_MAX_BYTES = 96 * 1024;
export const DOM_MAX_NODES = 700;

/** Runs in the page (self-contained). The outline of document.body (root names the screen's own root). */
export function domOutline({ root = null, maxNodes = 700, maxText = 80 } = {}) {
  const vw = innerWidth, vh = innerHeight;
  const de = document.documentElement;
  const css = getComputedStyle(de);
  const px = (v) => { const n = parseFloat(v); return Number.isFinite(n) ? Math.round(n) : 0; };
  const out = { v: 1, root, vw, vh, dpr: devicePixelRatio, coarse: matchMedia("(pointer: coarse)").matches,
    safe: { t: px(css.getPropertyValue("--sat")), r: px(css.getPropertyValue("--sar")), b: px(css.getPropertyValue("--sab")), l: px(css.getPropertyValue("--sal")) },
    title: document.title || "", n: 0, truncated: 0, nodes: [] };
  const clean = (s, n = maxText) => String(s || "").replace(/\s+/g, " ").trim().slice(0, n);
  const r4 = (r) => [Math.round(r.left), Math.round(r.top), Math.round(r.width), Math.round(r.height)];
  const FOCUS = "a[href],button,input,select,textarea,summary,[tabindex],[contenteditable=''],[contenteditable=true]";
  const IMPLICIT = { button: "button", summary: "button", select: "combobox", textarea: "textbox", img: "img", dialog: "dialog",
    nav: "navigation", main: "main", ul: "list", ol: "list", li: "listitem", progress: "progressbar", meter: "meter",
    table: "table", h1: "heading", h2: "heading", h3: "heading", h4: "heading", h5: "heading", h6: "heading", details: "group" };
  const INPUT = { checkbox: "checkbox", radio: "radio", range: "slider", button: "button", submit: "button", reset: "button",
    number: "spinbutton", search: "searchbox" };
  const roleOf = (el, tag) => {
    const r = el.getAttribute("role");
    if (r) return r.split(/\s+/)[0];
    if (tag === "a") return el.hasAttribute("href") ? "link" : null;
    if (tag === "input") return INPUT[(el.type || "").toLowerCase()] || (el.type === "hidden" ? null : "textbox");
    return IMPLICIT[tag] || null;
  };
  const byIds = (ids) => ids.split(/\s+/).map((id) => document.getElementById(id)).filter(Boolean)
    .map((n) => n.innerText || n.textContent || "").join(" ");
  const nameOf = (el, tag, role, own) => {
    const lb = el.getAttribute("aria-labelledby");
    if (lb) { const t = clean(byIds(lb)); if (t) return t; }
    const al = el.getAttribute("aria-label");
    if (al && al.trim()) return clean(al);
    if (el.labels && el.labels.length) { const t = clean([...el.labels].map((l) => l.innerText).join(" ")); if (t) return t; }
    if (tag === "img" || (tag === "input" && el.type === "image")) { const a = el.getAttribute("alt"); if (a != null) return clean(a); }
    const ti = el.getAttribute("title");
    if (ti && ti.trim()) return clean(ti);
    if (role && /^(button|link|tab|menuitem|option|checkbox|radio|switch|heading|cell|listitem|treeitem)$/.test(role)) return clean(el.innerText || el.textContent);
    if (tag === "input" || tag === "textarea") return clean(el.placeholder);
    return own ? "" : "";
  };
  const shown = (el, r) => {
    if (r.width < 1 || r.height < 1) return false;
    if (typeof el.checkVisibility === "function" && !el.checkVisibility({ visibilityProperty: true, opacityProperty: true })) return false;
    return true;
  };
  // Visible part of an element: its box cut by every clipping ancestor and the viewport.
  const clipCache = new Map();
  const clipOf = (n) => {
    if (clipCache.has(n)) return clipCache.get(n);
    const cs = getComputedStyle(n);
    let c = null;
    if (cs.display !== "contents" && /(hidden|auto|scroll|clip)/.test(cs.overflowX + cs.overflowY)) {
      const b = n.getBoundingClientRect();
      if (b.width >= 1 && b.height >= 1) c = b;
    }
    clipCache.set(n, c);
    return c;
  };
  const visible = (el, b) => {
    let l = Math.max(0, b.left), t = Math.max(0, b.top), r = Math.min(vw, b.right), btm = Math.min(vh, b.bottom);
    for (let n = el.parentElement; n && n !== de; n = n.parentElement) {
      const c = clipOf(n);
      if (!c) continue;
      l = Math.max(l, c.left); t = Math.max(t, c.top); r = Math.min(r, c.right); btm = Math.min(btm, c.bottom);
    }
    return r - l >= 1 && btm - t >= 1 ? [Math.round(l), Math.round(t), Math.round(r - l), Math.round(btm - t)] : null;
  };
  const kept = new Map();   // element -> node index
  const all = document.body ? document.body.querySelectorAll("*") : [];
  for (const el of all) {
    const tag = el.tagName.toLowerCase();
    if (tag === "script" || tag === "style" || tag === "template" || tag === "noscript" || tag === "link" || tag === "meta") continue;
    if (el.closest("svg") && tag !== "svg") continue;
    const b = el.getBoundingClientRect();
    if (!shown(el, b)) continue;
    const cs = getComputedStyle(el);
    const role = roleOf(el, tag);
    const own = clean([...el.childNodes].filter((c) => c.nodeType === 3).map((c) => c.textContent).join(" "));
    const focusable = el.matches(FOCUS) && !el.disabled && el.tabIndex >= -1 && !(el.getAttribute("tabindex") === null && tag === "a" && !el.hasAttribute("href"));
    const scrolls = /(auto|scroll)/.test(cs.overflowY + cs.overflowX) && (el.scrollHeight > el.clientHeight + 1 || el.scrollWidth > el.clientWidth + 1);
    const media = tag === "img" || tag === "canvas" || tag === "video" || (tag === "svg" && (role || el.getAttribute("aria-label")));
    if (!(focusable || own || role || el.id || el.getAttribute("aria-label") || media || scrolls)) continue;
    if (out.nodes.length >= maxNodes) { out.truncated++; continue; }
    let p = -1;
    for (let a = el.parentElement; a; a = a.parentElement) if (kept.has(a)) { p = kept.get(a); break; }
    const node = { i: out.nodes.length, p, tag };
    if (el.id) node.id = el.id;
    if (typeof el.className === "string" && el.className.trim()) node.cls = el.className.trim().split(/\s+/).slice(0, 3).join(" ");
    if (role) node.role = role;
    const name = nameOf(el, tag, role, own);
    if (name) node.name = name;
    if (own) node.text = own;
    node.box = r4(b);
    node.vis = visible(el, b);
    if (focusable) { node.focus = true; node.tab = el.tabIndex; }
    const st = {};
    if (el.disabled || el.getAttribute("aria-disabled") === "true") st.disabled = true;
    for (const [k, a] of [["pressed", "aria-pressed"], ["expanded", "aria-expanded"], ["checked", "aria-checked"], ["selected", "aria-selected"], ["current", "aria-current"]]) {
      const v = el.getAttribute(a);
      if (v != null) st[k] = v === "true" ? true : v === "false" ? false : v;
    }
    if (tag === "input" && (el.type === "checkbox" || el.type === "radio")) st.checked = !!el.checked;
    if (tag === "details") st.expanded = !!el.open;
    if ((tag === "input" && !/^(checkbox|radio|button|submit|reset|image)$/.test(el.type)) || tag === "select" || tag === "textarea") st.value = clean(el.value, 40);
    if (Object.keys(st).length) node.state = st;
    if (cs.position === "fixed" || cs.position === "sticky") node.fixed = cs.position;
    if (scrolls) node.scroll = [el.clientHeight, el.scrollHeight];
    if (el.closest("[aria-hidden=true]")) node.hidden = true;
    if (el.closest("[inert]")) node.inert = true;
    if (cs.zIndex !== "auto" && cs.position !== "static") node.z = Number(cs.zIndex) || 0;
    kept.set(el, node.i);
    out.nodes.push(node);
  }
  out.n = out.nodes.length;
  return out;
}

/** Trim an outline to maxBytes of compact JSON (drops nodes from the end, counts them in truncated). */
export function fitBudget(doc, maxBytes = DOM_MAX_BYTES) {
  let s = JSON.stringify(doc);
  if (s.length <= maxBytes || !doc?.nodes?.length) return s;
  const d = { ...doc, nodes: [...doc.nodes] };
  // Proportional cut first, then node by node: a cell over budget is rare and stays cheap.
  const keep = Math.max(1, Math.floor(d.nodes.length * maxBytes / s.length));
  const cut = d.nodes.length - keep;
  d.nodes.length = keep;
  d.truncated = (d.truncated || 0) + cut;
  s = JSON.stringify({ ...d, n: d.nodes.length });
  while (s.length > maxBytes && d.nodes.length > 1) {
    d.nodes.pop(); d.truncated++;
    s = JSON.stringify({ ...d, n: d.nodes.length });
  }
  return s;
}

/** The outline for the page, never throwing: { error } when it cannot be taken. */
export async function takeOutline(page, root, evaluate = page.evaluate.bind(page)) {
  try {
    return await evaluate(domOutline, { root, maxNodes: DOM_MAX_NODES });
  } catch (e) {
    return { v: DOM_VERSION, root, error: String(e?.message || e).split("\n")[0].slice(0, 200) };
  }
}

function writeJson(file, s) {
  try { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, s); } catch { /* best effort */ }
}

/**
 * Shot-time sidecars for one Page (idempotent). c.dom: outline every shot; c.sideDir + c.hudLint: hud-mock's lint.
 * lintPage(c, page, root) is hook.mjs's lint collector (passed in, so this module has no f1-game imports).
 */
export function patchPageForDom(c, page, { lintPage = null } = {}) {
  if (!page || page.__archiveDom) return page;
  page.__archiveDom = true;
  let root = null, cellId = null;
  const evaluate = page.evaluate.bind(page);
  page.evaluate = async (fn, arg, ...rest) => {
    if (typeof fn === "function" && arg && typeof arg === "object") {
      if (fn.name === "collectDomInfo" && typeof arg.root === "string") root = arg.root;
      if (fn.name === "applyCell" && typeof arg.id === "string") cellId = arg.id;
    }
    const step = c.sideDir && (c.hudQuietMs > 0 || c.hudCalmRadio) && typeof fn === "function" ? hudMockStep(fn) : null;
    if (step === "fit" && c.hudCalmRadio) await evaluate(hudCalmRadio).catch(() => {});
    const r = await evaluate(fn, arg, ...rest);
    if (step && c.hudQuietMs > 0) await evaluate(hudQuiet, { ms: c.hudQuietMs }).catch(() => {});
    return r;
  };
  // layout-audit --gallery (menu-capture writeMenuCapture): collectDomInfo({ root }), then screenshot({ path: <dir>/shots/<cell>.png }).
  const screenshot = page.screenshot.bind(page);
  page.screenshot = async (o = {}) => {
    const p = o && o.path;
    if (c.dom && p && path.basename(path.dirname(p)) === "shots" && p.endsWith(".png")) {
      const doc = await takeOutline(page, root, evaluate);
      writeJson(path.join(path.dirname(path.dirname(p)), GALLERY_DOM_DIR, path.basename(p).replace(/\.png$/, ".json")), fitBudget(doc));
    }
    return screenshot(o);
  };
  // hud-mock (ui-mock-core captureShot): page.evaluate(applyCell, cell) ... CDP Page.captureScreenshot.
  const ctx = page.context?.();
  if (ctx && c.sideDir && !ctx.__archiveDomCdp && typeof ctx.newCDPSession === "function") {
    ctx.__archiveDomCdp = true;
    const newCDPSession = ctx.newCDPSession.bind(ctx);
    ctx.newCDPSession = async (target, ...a) => {
      const s = await newCDPSession(target, ...a);
      const send = s.send.bind(s);
      s.send = async (method, params, ...r) => {
        const id = target?.__archiveCellId?.();
        if (method === "Page.captureScreenshot" && id) await hudSidecars(c, target, id, lintPage);
        return send(method, params, ...r);
      };
      return s;
    };
  }
  page.__archiveCellId = () => cellId;
  return page;
}

/** Which hud-mock step a page.evaluate is, by its source: "release" (the cell start, where the rAF
 *  callbacks held over from the previous cell run), "knobs" (hud-survey's applyCell: the cell's HUD style,
 *  elements and camera, rAF running) or "fit" (the three fit passes, rAF held). null otherwise. */
export function hudMockStep(fn) {
  if (fn.name === "applyCell") return "knobs";
  const src = String(fn);
  if (src.includes("__uiMock.release()")) return "release";
  if (src.includes("__uiMock.hold = true") && src.includes("invalidateFit")) return "fit";
  return null;
}

/** In-page (self-contained): let f1-game's deferred HUD work run out before hud-mock's next step. The HUD
 *  packer (js/ui/hud-layout-pack.js) re-packs on rAF and on a trailing 120 ms timer, and the fit's settle
 *  window is 400 ms (js/ui/hud-fit.js FIT_SETTLE_MS). hud-mock moves on after 30-60 ms, so whether a
 *  pack moved the inputs strip before the radio card's slot was chosen depended on runner speed: on
 *  ipadportrait the card flipped between the top-row slot and the lane under the tower (#139). Two
 *  frames (when rAF is not held) and then `ms`, past both timers, so the order is the same every run.
 *  After the knobs too: hud-mock calls the fit right after applyCell, and whether a game frame ran in
 *  between (its HUD tick re-hides or re-shows the mirror and readouts for the new camera) depended on load;
 *  on ipadportrait shipped-chase, the first cell after cockpit, the card flipped slots in both profiles. */
export async function hudQuiet({ ms = 500 } = {}) {
  const held = !!globalThis.__uiMock?.hold;
  if (!held) for (let i = 0; i < 2; i++) await new Promise((r) => requestAnimationFrame(() => setTimeout(r, 0)));
  await new Promise((r) => setTimeout(r, ms));
  return { held, ms };
}

/** In-page (self-contained), right before hud-mock's fit passes: the radio card in its no-message state.
 *  f1-game's banner (js/race/announce-banner.js) ticks on every frame, frozen sim or not, so a live line's
 *  timer runs only while hud-mock's rAF is released (each cell start and its knobs). On the bryce
 *  ipadportrait run a coach line ("ENERGY FULL ...") shown at the first cell's fit expired a few cells
 *  later and hid #announce, by then the previous cell's MOCKED card; which cell's fit saw it hidden
 *  depended on runner speed, and a shown or hidden card moves the inputs strip and so the radio card's
 *  slot (#139). The card is put in the state the banner leaves on expiry (hidden, no class, no
 *  kind), and rAF is held from here, so no frame can tick the banner before the fit (the fit step holds it
 *  itself). hud-mock's mockWidgets then paints its own card, so the shot still has the mocked radio. */
export function hudCalmRadio() {
  if (globalThis.__uiMock) globalThis.__uiMock.hold = true;
  const a = document.getElementById("announce");
  if (!a) return null;
  const was = a.hidden ? null : a.dataset.kind || "shown";
  a.hidden = true;
  a.className = "";
  delete a.dataset.kind;
  return { was };
}

/** In-page (self-contained), at a hud-mock cell's screenshot: the rear-view mirror and the HUD fit as the shot sees
 *  them. Diagnostic only (capture.json shot_state[].hud_mock): the self-test of PR #178 failed twice on
 *  bryce/ipadportrait/hudmock-shipped-cockpit (0.71 %), the mirror centred top in run-a and beside the tower in run-b
 *  (hud-mock "tower+mirror 4.4px"), as on main 2026-12-20 13:19Z; locally (f1-game b3bb255, 4 runs) it was always
 *  centred. The next occurrence names the state that differed: __apex.mirror(), the #hud-mirror box, the fit. */
export function hudMirrorState() {
  const a = window.__apex, round = (r) => r && [r.x, r.y, r.width, r.height].map((v) => Math.round(v * 10) / 10);
  let m = null, fit = null;
  try { m = a && a.mirror ? a.mirror() : null; } catch { m = null; }
  try { fit = a && a.hudFitSettled ? a.hudFitSettled() : null; } catch { fit = null; }
  const e = document.getElementById("hud-mirror"), hud = document.getElementById("hud");
  const cs = e ? getComputedStyle(e) : null;
  return {
    mirror: m && { mode: m.mode, shown: m.shown, collapsed: m.collapsed, cam: m.cam, rect: m.rect || null },
    el: e ? { hidden: e.hidden, display: cs.display, box: round(e.getBoundingClientRect()), placed: e.getAttribute("data-hl-set") || null,
      edge: e.getAttribute("data-hl-edge") || null } : null,
    body_mirror_on: document.body.classList.contains("hud-mirror-on"), body_mirror_side: document.body.classList.contains("hud-mirror-side"),
    fit, fit_stamp: hud ? getComputedStyle(hud).getPropertyValue("--hud-fit-stamp").trim() || null : null,
    raf_held: !!(globalThis.__uiMock && globalThis.__uiMock.hold),
    // the page this cell was shot in (#178's third red self-test: bryce/desktop hud-mock booted in 6 s in run-a, 76 s in
    // run-b, and all 10 of its cells differed 7-15 %): how old it is, what its store holds, the clock and the machine
    page: (() => {
      let keys = 0, hash = 2166136261, names = [];
      try {
        names = Object.keys(localStorage).sort();
        keys = names.length;
        for (const k of names) { const s = k + "=" + localStorage.getItem(k) + ";"; for (let i = 0; i < s.length; i++) hash = Math.imul(hash ^ s.charCodeAt(i), 16777619) >>> 0; }
      } catch { keys = -1; }
      let gl = null;
      try { const c = document.createElement("canvas").getContext("webgl"); const x = c && c.getExtension("WEBGL_debug_renderer_info"); gl = x ? c.getParameter(x.UNMASKED_RENDERER_WEBGL) : null; } catch { gl = null; }
      return { age_ms: Math.round(performance.now()), storage_keys: keys, storage_hash: keys >= 0 ? hash.toString(16) : null,
        date_now: Date.now(), seeded: typeof globalThis.__archiveReseed === "function", cores: navigator.hardwareConcurrency || null, gl,
        fonts: document.fonts ? document.fonts.status : null };
    })(),
  };
}

/** hud-mock cell: outline (c.dom), lint facts (c.hudLint) and the mirror / fit state (hudMirrorState) under c.sideDir,
 *  named by hud-mock's cell id. */
export async function hudSidecars(c, page, id, lintPage) {
  if (!/^[\w.-]+$/.test(id)) return;
  const st = await page.evaluate(hudMirrorState).catch((e) => ({ error: String(e?.message || e).slice(0, 200) }));
  writeJson(path.join(c.sideDir, "state", `${id}.json`), JSON.stringify(st));
  if (c.dom) writeJson(path.join(c.sideDir, "dom", `${id}.json`), fitBudget(await takeOutline(page, "#hud")));
  if (c.hudLint && lintPage) {
    const raw = await lintPage(c, page, "#hud").catch((e) => ({ root: "#hud", error: String(e?.message || e).slice(0, 200) }));
    writeJson(path.join(c.sideDir, "lint", `${id}.json`), JSON.stringify(raw));
  }
}

/** The sidecar next to a gallery shot (absolute png path): <dir>/<kind>/<cell>.json; kind "lint" or GALLERY_DOM_DIR. */
export function gallerySidecar(png, kind) {
  return path.join(path.dirname(path.dirname(png)), kind, path.basename(png).replace(/\.png$/, ".json"));
}
