// Screenshot gallery app (shell: site/latest/gallery/index.html, written by scripts/gallery.py).
// Grid of the newest snapshot's screens + a full-screen viewer. Deep links: #<screen>/<form>/<profile>.
import * as C from "./gallery-core.mjs";

const $ = (id) => document.getElementById(id);
const D = JSON.parse($("gallery-data").textContent);
const FORM_LABEL = { portrait: "Portrait", landscape: "Landscape", desktop: "Desktop", ipadportrait: "iPad portrait", ipadlandscape: "iPad landscape" };
// The form filter on a phone: five segments in ~360px, so narrow screens show these (gallery.css .seg .s).
const FORM_SHORT = { portrait: "Port.", landscape: "Land.", desktop: "Desk", ipadportrait: "iPad P", ipadlandscape: "iPad L" };
// Taller than wide: the two profiles sit side by side (gallery.css [data-tall]).
const TALL = new Set(["portrait", "ipadportrait"]);
const ASPECT = { portrait: "393 / 852", landscape: "852 / 393", desktop: "1280 / 800", ipadportrait: "834 / 1194", ipadlandscape: "1194 / 834" };
const PKEY = "apexGalleryProfile";

const store = {
  get(k) { try { return localStorage.getItem(k); } catch { return null; } },
  set(k, v) { try { localStorage.setItem(k, v); } catch { /* private mode */ } },
};

const forms = D.forms.length ? D.forms : C.FORMS;
const S = {
  q: "",
  group: "",
  form: C.defaultForm(window.innerWidth, forms),
  profile: C.PROFILES.includes(store.get(PKEY)) ? store.get(PKEY) : "default",
  open: null, // screen id shown in the viewer
  fromGrid: false,
};
const byId = new Map(D.screens.map((s) => [s.id, s]));

// ---- theme (same key as the landing page) -------------------------------------------------------
const root = document.documentElement;
function isDark() {
  const t = root.getAttribute("data-theme");
  return t ? t === "dark" : matchMedia("(prefers-color-scheme: dark)").matches;
}
$("theme").addEventListener("click", () => {
  const next = isDark() ? "light" : "dark";
  root.setAttribute("data-theme", next);
  store.set("apexArchiveTheme", next);
});

// ---- top bar --------------------------------------------------------------------------------------
function chip(label, pressed, attrs) {
  const b = document.createElement("button");
  b.type = "button";
  b.textContent = label;
  b.setAttribute("aria-pressed", String(pressed));
  for (const [k, v] of Object.entries(attrs)) b.dataset[k] = v;
  return b;
}
/** A form segment: the full label, and a short one that narrow screens show instead (aria-label keeps the full one). */
function formChip(f, pressed) {
  const b = chip("", pressed, { f });
  const full = FORM_LABEL[f] || f;
  const l = document.createElement("span"), sh = document.createElement("span");
  l.className = "l"; l.textContent = full;
  sh.className = "s"; sh.textContent = FORM_SHORT[f] || full; sh.setAttribute("aria-hidden", "true");
  b.append(l, sh);
  b.setAttribute("aria-label", full);
  b.title = full;
  return b;
}
function renderBar() {
  const areas = $("areas");
  areas.replaceChildren(chip("All", !S.group, { g: "" }), ...D.groups.map((g) => chip(g.label, S.group === g.id, { g: g.id })));
  $("forms").replaceChildren(...forms.map((f) => formChip(f, S.form === f)));
  for (const seg of [$("profiles"), $("vProfiles")]) {
    for (const b of seg.querySelectorAll("button")) b.setAttribute("aria-pressed", String(b.dataset.p === S.profile));
  }
}
$("areas").addEventListener("click", (ev) => {
  const b = ev.target.closest("button"); if (!b) return;
  S.group = b.dataset.g; renderBar(); renderGrid();
});
$("forms").addEventListener("click", (ev) => {
  const b = ev.target.closest("button"); if (!b) return;
  S.form = b.dataset.f; renderBar(); renderGrid();
});
function setProfile(p) {
  S.profile = p; store.set(PKEY, p); renderBar();
  if (S.open) go(S.open, true); else renderGrid();
}
for (const seg of [$("profiles"), $("vProfiles")]) {
  seg.addEventListener("click", (ev) => { const b = ev.target.closest("button"); if (b) setProfile(b.dataset.p); });
}
let qTimer = 0;
$("q").addEventListener("input", () => {
  clearTimeout(qTimer);
  qTimer = setTimeout(() => { S.q = $("q").value; renderGrid(); }, 80);
});

// ---- grid -----------------------------------------------------------------------------------------
function shown() { return C.filterScreens(D.screens, { q: S.q, group: S.group, form: S.form, profile: S.profile }); }

function thumb(src, alt) {
  const im = document.createElement("img");
  im.loading = "lazy"; im.decoding = "async"; im.alt = alt;
  if (src) im.src = src;
  return im;
}
function renderGrid() {
  const list = shown();
  const grid = $("grid");
  grid.style.setProperty("--ar", ASPECT[S.form] || "16 / 10");
  grid.dataset.form = S.form;
  grid.dataset.tall = String(TALL.has(S.form));
  grid.dataset.both = String(S.profile === "both");
  const frag = document.createDocumentFragment();
  for (const s of list) {
    const im = C.cellImages(D, s, S.form);
    const li = document.createElement("li");
    const a = document.createElement("a");
    a.className = "card";
    a.href = C.buildHash(s.id, S.form, S.profile);
    a.dataset.id = s.id;
    const t = document.createElement("span");
    t.className = "thumbs";
    const profs = S.profile === "both" ? ["default", "bryce"] : [S.profile];
    for (const p of profs) {
      if (C.isMissing(D, s.id, S.form, p)) { // never the other profile's image in its place
        const g = document.createElement("span");
        g.className = "gone"; g.textContent = "not captured";
        t.append(g);
        continue;
      }
      const src = im[p + "Thumb"] || im.defaultThumb || im.bryceThumb;
      t.append(thumb(src, `${s.label} (${C.PROFILE_LABEL[p]})`));
    }
    const n = document.createElement("span");
    n.className = "name";
    n.textContent = s.label;
    a.append(t, n);
    const bd = C.aliasBadge(s);
    if (bd) {
      const b = document.createElement("span");
      b.className = "badge " + bd.kind;
      b.textContent = bd.text;
      b.title = bd.title;
      a.title = `${s.label}: ${bd.text}. ${bd.title}`;
      a.append(b);
    }
    const old = C.oldBadge(im, S.profile);
    if (old) {
      const b = document.createElement("span");
      b.className = "badge old"; b.textContent = old.text; b.title = old.title;
      a.append(b);
    }
    if (im.changed) {
      const dot = document.createElement("i");
      dot.className = "dot"; dot.title = "Changed since the previous snapshot";
      dot.setAttribute("aria-label", "changed");
      a.append(dot);
    }
    li.append(a);
    frag.append(li);
  }
  grid.replaceChildren(frag);
  $("empty").hidden = list.length > 0;
  renderLost();
  renderNa();
  const nCh = list.filter((s) => C.cellImages(D, s, S.form).changed).length;
  $("snap").textContent = `${D.short || ""} · ${D.captured || ""} · ${list.length} screen${list.length === 1 ? "" : "s"}` +
    (D.previous ? ` · ${nCh} changed in ${FORM_LABEL[S.form] || S.form}` : "") +
    (S.q || S.group ? "" : C.naCountNote(D, S.form, FORM_LABEL[S.form] || S.form));
}
$("grid").addEventListener("click", () => { S.fromGrid = true; });

/** Under the grid: the cells of this form that were not shot at this build (hidden when none). */
function renderLost() {
  const box = $("lost");
  if (!box) return; // a page written before this existed
  const notes = C.lostNotes(D, S.form);
  box.hidden = !notes.length;
  if (!notes.length) { box.replaceChildren(); return; }
  const h = document.createElement("p");
  h.className = "nah";
  h.textContent = `Not shot at this build in ${FORM_LABEL[S.form] || S.form}: ${notes.length} image${notes.length === 1 ? "" : "s"}`;
  const ul = document.createElement("ul");
  for (const n of notes) {
    const li = document.createElement("li"), b = document.createElement("b");
    b.textContent = (byId.get(n.screen) || {}).label || n.screen;
    li.append(b, document.createTextNode(" " + n.text));
    ul.append(li);
  }
  box.replaceChildren(h, ul);
}

/** Under the grid: screens that are not in this form on purpose, and why (hidden when none). */
function renderNa() {
  const box = $("na");
  const notes = C.naNotes(D, S.form);
  box.hidden = !notes.length;
  if (!notes.length) { box.replaceChildren(); return; }
  const h = document.createElement("p");
  h.className = "nah";
  h.textContent = `Not shot in ${FORM_LABEL[S.form] || S.form}, by design`;
  const ul = document.createElement("ul");
  for (const n of notes) {
    const li = document.createElement("li");
    const b = document.createElement("b");
    b.textContent = n.screens.length > 3 ? `${n.screens.length} screens (${n.screens.map((x) => x.id).join(", ")})` : n.screens.map((x) => x.label).join(", ");
    li.append(b, document.createTextNode(": " + n.reason + "."));
    li.title = n.reason;
    ul.append(li);
  }
  box.replaceChildren(h, ul);
}

// ---- viewer ---------------------------------------------------------------------------------------
const viewer = $("viewer");
function navList() {
  const list = shown();
  return list.some((s) => s.id === S.open) ? list : C.filterScreens(D.screens, { form: S.form });
}
function figure(src, label, alt) {
  const f = document.createElement("figure");
  const im = document.createElement("img");
  im.decoding = "async"; im.alt = alt; im.draggable = false;
  if (src) im.src = src;
  const cap = document.createElement("figcaption");
  cap.textContent = label;
  f.append(im, cap);
  return f;
}
function renderViewer() {
  const s = byId.get(S.open);
  if (!s) { closeViewer(); return; }
  if (!s.f[S.form]) S.form = forms.find((f) => s.f[f]) || S.form;
  const im = C.cellImages(D, s, S.form);
  $("vTitle").textContent = s.label;
  const list = navList();
  const i = list.findIndex((x) => x.id === s.id);
  $("vSub").textContent = `${(D.groups.find((g) => g.id === s.group) || {}).label || s.area} · ${FORM_LABEL[S.form]}` +
    (i >= 0 ? ` · ${i + 1}/${list.length}` : "") + (im.changed ? " · changed" : "") +
    (C.aliasBadge(s) ? ` · ${C.aliasBadge(s).text}` : "") + (s.na && s.na.portrait && S.form !== "portrait" ? " · no portrait (by design)" : "");
  // screen ledger (#129 W7): last change + the newest few rows; the full list is the screen's history page
  const vh = $("vHist");
  vh.hidden = !s.h;
  if (s.h) {
    vh.textContent = s.h.t;
    vh.href = `../../screens/${encodeURIComponent(s.id)}/#ledger`;
    vh.title = (s.h.r || []).join("\n");
  }
  $("vSub").title = [s.dup && s.dup.why, ...Object.entries(s.na || {}).map(([f, r]) => `${FORM_LABEL[f] || f}: ${r}`)].filter(Boolean).join("\n");
  // lint badge: findings in this cell, and how many are n/a (the intended HUD layout), for the profile(s) shown
  const lb = $("vLint"), L = (s.f[S.form] || {}).l;
  const profs0 = S.profile === "both" ? ["d", "b"] : [{ default: "d", bryce: "b", light: "w" }[S.profile]];
  const [ln, lna] = profs0.reduce((a, p) => { const v = (L && L[p]) || [0, 0]; return [a[0] + v[0], a[1] + v[1]]; }, [0, 0]);
  lb.hidden = !(D.links.lint && (ln || lna));
  if (!lb.hidden) {
    lb.href = D.links.lint + "#" + encodeURIComponent(s.id);
    lb.textContent = `Lint ${ln}` + (lna ? ` · ${lna} n/a` : "");
    lb.title = lna ? `${lna} finding(s) are the intended HUD layout (n/a)` : "UI lint findings for this cell";
  }
  const stage = $("vStage");
  stage.dataset.form = S.form;
  stage.dataset.tall = String(TALL.has(S.form));
  stage.dataset.both = String(S.profile === "both");
  const profs = S.profile === "both" ? ["default", "bryce"] : [S.profile];
  stage.replaceChildren(...profs.map((p) => {
    // the light profile is a subset: no stand-in image under its label
    const gone = C.isMissing(D, s.id, S.form, p);
    const src = gone ? null : im[p] || (p === "default" ? im.bryce : p === "bryce" ? im.default : null);
    const from = im[p] && im.old[p];
    return figure(src, gone ? `${C.PROFILE_LABEL[p]}: not captured at this build` : from ? `${C.PROFILE_LABEL[p]} · OLD IMAGE from ${from}, not shot at this build` : src ? C.PROFILE_LABEL[p] : `${C.PROFILE_LABEL[p]}: not shot for this screen`, `${s.label}, ${FORM_LABEL[S.form]}, ${C.PROFILE_DESC[p]}`);
  }));
  // warm the neighbours
  for (const d of [1, -1]) {
    const n = list[C.step(list, s.id, d)];
    const ni = n && C.cellImages(D, n, S.form);
    if (ni) for (const p of profs) { const src = ni[p]; if (src) { const x = new Image(); x.src = src; } }
  }
  renderBar();
  if (viewer.hidden) {
    viewer.hidden = false;
    document.body.classList.add("noscroll");
    $("vClose").focus({ preventScroll: true });
  }
}
function closeViewer() {
  if (viewer.hidden) return;
  viewer.hidden = true;
  document.body.classList.remove("noscroll");
  const last = S.open && document.querySelector(`.card[data-id="${CSS.escape(S.open)}"]`);
  S.open = null;
  renderGrid();
  const card = last && document.querySelector(`.card[data-id="${CSS.escape(last.dataset.id)}"]`);
  if (card) card.focus({ preventScroll: false });
}
/** Show screen id (replace: keep one history entry for the whole viewer session). */
function go(id, replace) {
  S.open = id;
  const h = C.buildHash(id, S.form, S.profile);
  if (replace) history.replaceState(null, "", h); else location.hash = h;
  renderViewer();
}
function move(dir) {
  const list = navList();
  const n = list[C.step(list, S.open, dir)];
  if (n) go(n.id, true);
}
function close() {
  if (S.fromGrid && history.length > 1) { S.fromGrid = false; history.back(); return; }
  history.replaceState(null, "", location.pathname + location.search);
  closeViewer();
}
$("vClose").addEventListener("click", close);
$("vPrev").addEventListener("click", () => move(-1));
$("vNext").addEventListener("click", () => move(1));

function toast(msg) {
  const t = $("toast");
  t.textContent = msg; t.classList.add("on");
  clearTimeout(toast.t); toast.t = setTimeout(() => t.classList.remove("on"), 1600);
}
$("vShare").addEventListener("click", async () => {
  const url = location.href;
  const s = byId.get(S.open);
  if (navigator.share) {
    try { await navigator.share({ title: s ? s.label : document.title, url }); return; } catch (e) { if (e && e.name === "AbortError") return; }
  }
  try { await navigator.clipboard.writeText(url); toast("Link copied"); } catch { prompt("Copy this link", url); }
});

// touch: horizontal swipe moves, a tap toggles Default <-> Bryce; pinch zoom stays native
let t0 = null;
const zoomed = () => window.visualViewport && window.visualViewport.scale > 1.05;
$("vStage").addEventListener("touchstart", (ev) => {
  t0 = ev.touches.length === 1 && !zoomed() ? { x: ev.touches[0].clientX, y: ev.touches[0].clientY, t: Date.now() } : null;
}, { passive: true });
$("vStage").addEventListener("touchmove", (ev) => { if (ev.touches.length > 1) t0 = null; }, { passive: true });
$("vStage").addEventListener("touchend", (ev) => {
  if (!t0 || ev.changedTouches.length !== 1) return;
  const dx = ev.changedTouches[0].clientX - t0.x, dy = ev.changedTouches[0].clientY - t0.y, ms = Date.now() - t0.t;
  t0 = null;
  const dir = C.swipeDir(dx, dy, ms);
  if (dir) { move(dir); return; }
  if (Math.abs(dx) < 10 && Math.abs(dy) < 10 && ms < 350 && S.profile !== "both") {
    ev.preventDefault(); // no synthetic click: the tap is handled here
    setProfile(C.toggleProfile(S.profile));
  }
});
$("vStage").addEventListener("click", (ev) => {
  if (ev.target.tagName === "IMG" && S.profile !== "both") setProfile(C.toggleProfile(S.profile));
});
document.addEventListener("keydown", (ev) => {
  if (viewer.hidden || ev.altKey || ev.ctrlKey || ev.metaKey) return;
  if (ev.key === "ArrowRight") { move(1); ev.preventDefault(); }
  else if (ev.key === "ArrowLeft") { move(-1); ev.preventDefault(); }
  else if (ev.key === "Escape") { close(); ev.preventDefault(); }
  else if ((ev.key === " " || ev.key === "t") && ev.target.tagName !== "BUTTON") { setProfile(C.toggleProfile(S.profile)); ev.preventDefault(); }
});

// ---- routing --------------------------------------------------------------------------------------
function route() {
  const r = C.parseHash(location.hash);
  if (!r || !byId.has(r.screen)) { closeViewer(); return; }
  if (r.form && byId.get(r.screen).f[r.form]) S.form = r.form;
  if (r.profile) S.profile = r.profile;
  S.open = r.screen;
  renderViewer();
}
window.addEventListener("hashchange", route);

renderBar();
renderGrid();
route();
