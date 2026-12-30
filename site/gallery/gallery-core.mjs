// Pure logic of the screenshot gallery (site/latest/gallery/). No DOM: tests import it directly.

export const FORMS = ["portrait", "landscape", "desktop", "ipadportrait", "ipadlandscape"];
// light: the light-theme profile (config/capture.json profiles, #129 W12), a subset of screens and forms
export const PROFILES = ["default", "bryce", "light", "both"];
// a cell's per-profile keys ("w" for light: "l" is the cell's lint)
const KEY = { default: "d", bryce: "b", light: "w" };
export const PROFILE_LABEL = { default: "Default", bryce: "Bryce", light: "Light" };
export const PROFILE_DESC = { default: "default settings", bryce: "Bryce's settings", light: "light theme (default settings)" };

/** "#settings/portrait/bryce" -> { screen, form, profile }; "" / "#" -> null. Unknown form/profile -> null field. */
export function parseHash(hash) {
  let s = String(hash || "").replace(/^#\/?/, "");
  if (!s) return null;
  const parts = s.split("/").map((p) => { try { return decodeURIComponent(p); } catch { return p; } });
  const [screen, form, profile] = parts;
  if (!screen) return null;
  return { screen, form: FORMS.includes(form) ? form : null, profile: PROFILES.includes(profile) ? profile : null };
}

export function buildHash(screen, form, profile) {
  return "#" + [screen, form, profile].filter(Boolean).map(encodeURIComponent).join("/");
}

/** Form to start on: portrait on phones, desktop on wide screens (falls back to what the snapshot has). */
export function defaultForm(width, forms = FORMS) {
  const want = width >= 900 ? "desktop" : width >= 600 && width > 0 ? "landscape" : "portrait";
  return forms.includes(want) ? want : forms[0] || "portrait";
}

/** Image URL for a stored name: "<sha256>.<ext>" lives in the asset store, anything with a "/" is a path. */
export function imgUrl(data, name) {
  if (!name) return null;
  return name.includes("/") ? name : (data.assets || "../../assets/") + name;
}

/** { default, bryce, light } full and thumb URLs for one screen x form (missing profiles are null). */
export function cellImages(data, screen, form) {
  const c = screen && screen.f && screen.f[form];
  const out = { default: null, bryce: null, light: null, defaultThumb: null, bryceThumb: null, lightThumb: null, changed: false, old: {} };
  if (!c) return out;
  for (const p of ["default", "bryce", "light"]) {
    out[p] = imgUrl(data, c[KEY[p]]);
    out[p + "Thumb"] = imgUrl(data, c[KEY[p] + "t"] || c[KEY[p]]);
  }
  out.changed = !!c.c;
  // images carried from an earlier snapshot: { profile: the snapshot that shot it }
  for (const p of ["default", "bryce", "light"]) if (c.o && KEY[p] in c.o) out.old[p] = c.o[KEY[p]] || "an earlier snapshot";
  return out;
}

const norm = (s) => String(s || "").toLowerCase().normalize("NFKD").replace(/[\u0300-\u036f]/g, "");

/** Screens shown in the grid: in the form, in the group ("" = all), matching every word of the query; with
 *  profile "light", only screens that have a light image in the form (the light profile is a subset). */
export function filterScreens(screens, { q = "", group = "", form = "", profile = "" } = {}) {
  const words = norm(q).split(/\s+/).filter(Boolean);
  return (screens || []).filter((s) => {
    if (form && !(s.f && s.f[form])) return false;
    if (profile === "light" && !(form && s.f[form] && s.f[form][KEY.light])) return false;
    if (group && s.group !== group) return false;
    const hay = norm(s.label + " " + s.id + " " + s.area);
    return words.every((w) => hay.includes(w));
  });
}

/** Index of the next screen (dir +1/-1) in list, wrapping; -1 for an empty list. */
export function step(list, id, dir) {
  if (!list.length) return -1;
  const i = list.findIndex((s) => s.id === id);
  if (i < 0) return 0;
  return (i + dir + list.length) % list.length;
}

/** The profile a tap switches to (both stays both). */
export function toggleProfile(p) {
  return p === "default" ? "bryce" : p === "bryce" ? "default" : p;
}

/** A horizontal swipe: enough sideways travel, mostly sideways, not too slow. -> -1 (prev), +1 (next), 0. */
export function swipeDir(dx, dy, ms, min = 40) {
  if (Math.abs(dx) < min || Math.abs(dx) < 1.5 * Math.abs(dy) || ms > 800) return 0;
  return dx < 0 ? 1 : -1;
}

/** Badge for a near-duplicate screen (config/screen-aliases.json): { text, title } or null. */
export function aliasBadge(screen) {
  const d = screen && screen.dup;
  if (!d) return null;
  return { text: `${d.kind === "variant" ? "variant" : "alias"} of ${d.of}`, title: d.why || "", kind: d.kind === "variant" ? "variant" : "alias" };
}

/** Badge for a cell whose shown image was carried from an earlier snapshot: { text, title } or null. */
export function oldBadge(images, profile) {
  const shown = profile === "both" ? ["default", "bryce"] : [profile];
  const from = shown.map((p) => images.old[p]).find(Boolean);
  return from ? { text: "old image", title: `Not shot at this build: the image is from snapshot ${from}` } : null;
}

/** Was this cell lost with no earlier image to show (publish.py capture.degraded, state "missing")? */
export function isMissing(data, screen, form, profile) {
  return (data.lost || []).some((c) => c.state === "missing" && c.screen === screen && c.form === form && c.profile === profile);
}

/** The cells of one form not shot at this build, one line each: [{ screen, text }]. */
export function lostNotes(data, form) {
  return (data.lost || []).filter((c) => c.form === form).map((c) => ({ screen: c.screen,
    text: `${PROFILE_LABEL[c.profile] || c.profile}: ${c.state === "carried" ? `older image, from ${c.from}` : "no image"}`
      + (c.in_a_row > 1 ? ` (${c.in_a_row} snapshots in a row)` : "") }));
}

/** By-design n/a notes for one form: [{ reason, screens: [{id, label}] }] (screens not shot in that form on purpose). */
export function naNotes(data, form) {
  const byId = new Map((data.screens || []).map((s) => [s.id, s]));
  return (data.na || []).filter((n) => n.form === form)
    .map((n) => ({ reason: n.reason, screens: n.screens.map((id) => ({ id, label: (byId.get(id) || {}).label || id })) }));
}

/**
 * "(+11 not in Portrait by design)": the screens a form leaves out on purpose (the HUD mocks have no portrait
 * layout), so the gallery's per-form count (85) next to the digest's total (96) reads as by design (#129 W18).
 */
export function naCountNote(data, form, formLabel = form) {
  const n = (data.screens || []).filter((s) => s.na && s.na[form]).length;
  return n ? ` (+${n} not in ${formLabel} by design)` : "";
}
