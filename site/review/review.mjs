// Phone review flow for one snapshot. Loaded by site/snapshots/<id>/review/index.html (shell written by
// scripts/build-archive-index.py). Static only: reads ../meta.json, ../compare/index.html (apex-data),
// ../../history.json (previous snapshot = "before"), and the snapshot-diff ../changes/changes.json.
import * as C from "./review-core.mjs";

const $ = (id) => document.getElementById(id);
// Page: site/<snapshots|candidates>/<id>/review/ ; ?base=<snapshot id | candidates/id> picks the "before".
const page = new URL(location.href); page.hash = "";
const snapDir = new URL("../", page); snapDir.search = "";
// snapDir is site/<kind>/<id>/, so the site root is two levels up (not three: that is the domain root on Pages).
const siteRoot = new URL("../../", snapDir);
const segs = snapDir.pathname.split("/").filter(Boolean);
const sid = decodeURIComponent(segs[segs.length - 1] || "");
const kind = segs[segs.length - 2] === "candidates" ? "candidates" : "snapshots";
const baseParam = page.searchParams.get("base");

let store = null;
try { store = window.localStorage; } catch { store = null; }

const S = {
  meta: {}, all: [], items: [], i: 0, profile: "default", when: "after", mode: "profile",
  changedOnly: false, form: null, state: {}, source: "none", prevId: null, chosen: false, noBase: false,
  scale: 1, tx: 0, ty: 0,
};

async function getJSON(u) { const r = await fetch(u, { cache: "no-cache" }); if (!r.ok) throw new Error(`${r.status} ${u}`); return r.json(); }
async function getText(u) { const r = await fetch(u, { cache: "no-cache" }); if (!r.ok) throw new Error(`${r.status} ${u}`); return r.text(); }
const tryJSON = (u) => getJSON(u).catch(() => null);

async function loadItems(dir, comparePath = "compare/") {
  const base = new URL(comparePath, dir);
  const data = C.extractCompareData(await getText(new URL("index.html", base)));
  return C.buildItems(data, base.href);
}

async function load() {
  S.meta = (await tryJSON(new URL("meta.json", snapDir))) || {};
  S.all = await loadItems(snapDir, (S.meta.compare && S.meta.compare.path) || "compare/");
  const history = await tryJSON(new URL("history.json", siteRoot));
  const { prev, prevId, changes, chosen } = await C.selectBaseline({ kind, sid, param: baseParam, meta: S.meta, history, snapDir, readJSON: tryJSON });
  S.prevId = prevId; S.chosen = chosen;
  let prevItems = null;
  if (prev) {
    try { prevItems = await loadItems(new URL(`${prev.dir}/${encodeURIComponent(prev.id)}/`, siteRoot)); }
    catch { prevItems = null; }
  }
  S.noBase = chosen && !changes && !prevItems;
  S.source = C.annotate(S.all, { changes, prevItems, prevId: S.prevId });
  S.state = C.loadState(store, sid);
  // Default filter: changed only when we actually know what changed and something did.
  S.changedOnly = S.source !== "none" && S.all.some((it) => it.changed);
}

const formsList = () => [...new Set([...C.FORMS, ...C.formsOf(S.all)])];

/** Form chips from the forms this snapshot has (a new form such as iPad needs no page change). */
function buildFormChips() {
  const box = document.querySelector(".chips");
  for (const b of box.querySelectorAll("[data-form]:not([data-form=''])")) b.remove();
  for (const f of C.formsOf(S.all)) {
    const b = document.createElement("button");
    b.type = "button"; b.dataset.form = f; b.setAttribute("aria-pressed", "false"); b.textContent = C.formLabel(f);
    b.addEventListener("click", () => { const k = cur()?.key; S.form = f; refilter(k); resetZoom(); render(); });
    box.appendChild(b);
  }
}

function refilter(keepKey) {
  S.items = C.applyFilter(S.all, { changedOnly: S.changedOnly, form: S.form });
  const j = keepKey ? S.items.findIndex((it) => it.key === keepKey) : -1;
  S.i = j >= 0 ? j : Math.min(S.i, Math.max(0, S.items.length - 1));
}

function openFromHash() {
  const { screen, cell } = C.parseHash(location.hash);
  if (!screen) return false;
  const want = C.parseCell(cell, formsList());
  let j = C.findItem(S.items, screen, cell, true);
  if (j < 0) { // Not in the current filter: widen to all forms / all screens.
    S.changedOnly = false; S.form = null; refilter();
    j = C.findItem(S.items, screen, cell);
  }
  if (j < 0) return false;
  S.i = j;
  if (want.profile) S.profile = want.profile;
  return true;
}

const cur = () => S.items[S.i];
const curCell = () => { const it = cur(); return it ? C.cellOf(C.pickImage(it, S.profile, S.when).profile, it.form) : ""; };

function setHash() {
  const it = cur(); if (!it) return;
  const h = C.buildHash(it.screen, curCell());
  if (location.hash !== h) history.replaceState(null, "", page.search + h);
}

function resetZoom() { S.scale = 1; S.tx = 0; S.ty = 0; applyZoom(); }
function applyZoom() { $("img").style.transform = `translate(${S.tx}px, ${S.ty}px) scale(${S.scale})`; }

function preload(it) { if (!it) return; for (const u of Object.values(it.imgs)) { const im = new Image(); im.decoding = "async"; im.src = u; } }

function render() {
  const it = cur();
  const n = S.items.length;
  $("prog").style.width = n ? `${((S.i + 1) / n) * 100}%` : "0";
  const c = C.counts(S.items, S.state);
  $("count").textContent = n ? `${S.i + 1} / ${n}` : "0 / 0";
  $("count").title = `${c.seen} seen · ${c.flagged} flagged`;
  for (const b of document.querySelectorAll("[data-changed]")) b.setAttribute("aria-pressed", String((b.dataset.changed === "1") === S.changedOnly));
  for (const b of document.querySelectorAll("[data-form]")) b.setAttribute("aria-pressed", String((b.dataset.form || null) === S.form));
  $("mode").textContent = S.mode === "profile" ? "Default ⇄ Bryce" : "Before ⇄ After";
  $("mode").setAttribute("aria-pressed", String(S.mode === "time"));
  $("mode").disabled = !S.all.some((x) => x.before && Object.keys(x.before).length);
  if (!it) {
    $("img").removeAttribute("src"); $("tag").hidden = true;
    $("ttl").innerHTML = "<b>Nothing to review</b>";
    $("msg").hidden = false;
    $("msg").textContent = S.changedOnly ? "No changed screens in this filter. Tap “All” to see every screen." : "No screens in this filter.";
    $("badge").hidden = true; $("flag").removeAttribute("href");
    return;
  }
  $("msg").hidden = true;
  const pic = C.pickImage(it, S.profile, S.when);
  if ($("img").getAttribute("src") !== pic.url) $("img").src = pic.url;
  $("img").alt = `${it.label} — ${pic.profile} ${it.form}`;
  const who = { bryce: "Bryce", light: "Light theme" }[pic.profile] || "Default";
  const tag = $("tag"); tag.hidden = false;
  const noBefore = S.mode === "time" && S.when === "before" && pic.when === "after";
  tag.textContent = pic.when === "before" ? `${who} · ${kind === "candidates" || S.chosen ? "BASELINE" : "BEFORE"} (${S.prevId || "previous"})`
    : `${who}${S.mode === "time" ? (noBefore ? it.changed ? " · AFTER (no before: new screen)" : " · AFTER (unchanged)" : " · AFTER") : ""}`;
  const oldFrom = pic.when !== "before" && it.old?.[pic.profile];
  if (oldFrom) tag.textContent += ` · OLD IMAGE from ${oldFrom} (not shot at this build)`;
  tag.className = "tag" + (pic.when === "before" ? " before" : oldFrom ? " old" : "");
  const ttl = $("ttl"); ttl.textContent = "";
  const b = document.createElement("b"); b.textContent = it.label; ttl.appendChild(b);
  const sm = document.createElement("small");
  sm.textContent = `${it.form}${it.changed && S.source !== "none" ? " · changed" : ""}${it.note ? " · " + it.note : ""}`;
  ttl.appendChild(sm);
  // Mark seen on view, then show the badge.
  S.state = C.mark(S.state, it.key, "seen"); C.saveState(store, sid, S.state);
  const st = S.state[it.key];
  $("badge").hidden = !st; $("badge").className = "badge " + (st || "");
  $("badge").textContent = st === "flagged" ? "⚑ flagged" : "✓ seen";
  const reviewUrl = new URL(C.buildHash(it.screen, curCell()), page).href;
  $("flag").href = C.flagIssueUrl({
    snapshotId: sid, kind: kind === "candidates" ? "candidate" : "snapshot", sha: S.meta.sha, sourceRepo: S.meta.source_repo, item: it, cell: curCell(), reviewUrl, prevId: S.prevId,
  });
  setHash();
  preload(S.items[S.i + 1]); preload(S.items[S.i - 1]);
}

function go(d) {
  if (!S.items.length) return;
  S.i = Math.max(0, Math.min(S.items.length - 1, S.i + d));
  S.when = "after"; resetZoom(); render();
}

function toggle() {
  if (S.mode === "profile") S.profile = S.profile === "default" ? "bryce" : "default";
  else S.when = S.when === "after" ? "before" : "after";
  render();
}

// ---- gestures: tap toggles, horizontal swipe navigates, two fingers pinch-zoom, one finger pans when zoomed.
function wireGestures() {
  const stage = $("stage");
  const pts = new Map();
  let start = null, pinch = null, moved = false;
  const dist = () => { const [a, b] = [...pts.values()]; return Math.hypot(a.x - b.x, a.y - b.y); };
  stage.addEventListener("pointerdown", (e) => {
    stage.setPointerCapture?.(e.pointerId);
    pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pts.size === 1) { start = { x: e.clientX, y: e.clientY, t: performance.now(), tx: S.tx, ty: S.ty }; moved = false; }
    if (pts.size === 2) { pinch = { d: dist(), s: S.scale }; moved = true; }
  });
  stage.addEventListener("pointermove", (e) => {
    if (!pts.has(e.pointerId)) return;
    pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
    const r = stage.getBoundingClientRect();
    if (pts.size >= 2 && pinch) {
      S.scale = C.pinchScale(pinch.s, pinch.d, dist());
      ({ tx: S.tx, ty: S.ty } = C.clampPan(S.tx, S.ty, S.scale, r.width, r.height));
      applyZoom();
    } else if (pts.size === 1 && start && S.scale > 1) {
      ({ tx: S.tx, ty: S.ty } = C.clampPan(start.tx + e.clientX - start.x, start.ty + e.clientY - start.y, S.scale, r.width, r.height));
      applyZoom();
    }
  });
  const end = (e) => {
    if (!pts.has(e.pointerId)) return;
    pts.delete(e.pointerId);
    if (pts.size === 1) { pinch = null; return; } // one finger left after a pinch: no tap/swipe
    if (pts.size > 0 || !start) return;
    if (moved) { start = null; if (S.scale <= 1.02) resetZoom(); return; }
    const g = C.classifyGesture({ dx: e.clientX - start.x, dy: e.clientY - start.y, dt: performance.now() - start.t, zoomed: S.scale > 1, width: stage.clientWidth });
    start = null;
    if (e.type === "pointercancel") return;
    if (g === "tap") toggle(); else if (g === "next") go(1); else if (g === "prev") go(-1);
  };
  stage.addEventListener("pointerup", end);
  stage.addEventListener("pointercancel", end);
  stage.addEventListener("dblclick", (e) => { e.preventDefault(); resetZoom(); });
  // Trackpad / ctrl+wheel zoom on desktop.
  stage.addEventListener("wheel", (e) => {
    if (!e.ctrlKey) return; e.preventDefault();
    const r = stage.getBoundingClientRect();
    S.scale = Math.min(6, Math.max(1, S.scale * Math.exp(-e.deltaY / 200)));
    ({ tx: S.tx, ty: S.ty } = C.clampPan(S.tx, S.ty, S.scale, r.width, r.height)); applyZoom();
  }, { passive: false });
  // iOS Safari page pinch (gesture* events) would zoom the chrome; we handle pinch ourselves.
  for (const t of ["gesturestart", "gesturechange"]) document.addEventListener(t, (e) => e.preventDefault());
}

function wireControls() {
  for (const b of document.querySelectorAll("[data-changed]")) b.addEventListener("click", () => { const k = cur()?.key; S.changedOnly = b.dataset.changed === "1"; refilter(k); resetZoom(); render(); });
  for (const b of document.querySelectorAll("[data-form]")) b.addEventListener("click", () => { const k = cur()?.key; S.form = b.dataset.form || null; refilter(k); resetZoom(); render(); });
  $("mode").addEventListener("click", () => { S.mode = S.mode === "profile" ? "time" : "profile"; S.when = "after"; render(); });
  $("zoom").addEventListener("click", resetZoom);
  $("prev").addEventListener("click", () => go(-1));
  $("next").addEventListener("click", () => go(1));
  $("flag").addEventListener("click", () => { const it = cur(); if (!it) return; S.state = C.mark(S.state, it.key, "flagged"); C.saveState(store, sid, S.state); render(); });
  document.addEventListener("keydown", (e) => {
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    if (e.key === "ArrowRight") go(1);
    else if (e.key === "ArrowLeft") go(-1);
    else if (e.key === " " && e.target?.closest?.("button")) return; // the browser presses the focused button
    else if (e.key === " " || e.key === "ArrowUp" || e.key === "ArrowDown") { e.preventDefault(); toggle(); }
    else if (e.key === "m") $("mode").click();
    else if (e.key === "0") resetZoom();
    else return;
  });
  addEventListener("hashchange", () => { if (openFromHash()) { resetZoom(); render(); } });
}

(async function main() {
  $("home").href = siteRoot.href;
  $("compare").href = new URL("compare/", snapDir).href;
  wireControls(); wireGestures();
  try {
    await load();
  } catch (err) {
    $("msg").hidden = false;
    $("msg").textContent = `Could not load snapshot ${sid}: ${err.message}`;
    return;
  }
  buildFormChips();
  refilter();
  openFromHash();
  $("src").textContent = S.noBase ? `baseline ${S.prevId} is not on this site` : S.source === "changes" ? "changes: snapshot diff" : S.source === "previous" ? `changes: vs ${S.prevId}` : "changes: unknown (all shown)";
  render();
})();
