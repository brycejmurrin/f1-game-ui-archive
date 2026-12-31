// Pure logic for the phone review page (site/review/review.mjs). No DOM, no fetch: unit-tested in
// tests/review.test.mjs. Shared by every snapshot's review/index.html (written by
// scripts/build-archive-index.py), so a fix here reaches old snapshots too.

export const ARCHIVE_REPO = "brycejmurrin/f1-game-ui-archive";
export const FLAG_LABEL = "review-flag";
// Preferred order of the forms the archive knows today. Not a closed list: the page builds its form chips from
// the forms the snapshot's compare data actually has (formsOf), so a new form (iPad, ...) shows up by itself.
export const FORMS = ["landscape", "portrait", "desktop", "ipadlandscape", "ipadportrait"];
// Labels for forms whose id is not a plain word (the iPad forms, #77).
const FORM_LABELS = { ipadlandscape: "iPad landscape", ipadportrait: "iPad portrait" };
export const PROFILES = ["default", "bryce", "light"];  // light: config profiles, a subset of screens (#129 W12)
// Where a snapshot-diff changes file may live, relative to the snapshot dir. First hit wins.
// changes/changes.json is what scripts/build-snapshot-diff.py writes; the others are older guesses.
export const CHANGES_PATHS = ["changes/changes.json", "changes.json", "diff/changes.json", "compare/changes.json"];

/** The apex-data JSON embedded in a compare/index.html (build-compare-site.py). */
export function extractCompareData(html) {
  const m = /<script id="apex-data" type="application\/json">([\s\S]*?)<\/script>/.exec(html || "");
  if (!m) throw new Error("compare page has no apex-data block");
  return JSON.parse(m[1]);
}

export const itemKey = (screen, form) => `${screen}__${form}`;

const formRank = (f) => (FORMS.indexOf(f) < 0 ? FORMS.length : FORMS.indexOf(f));

/** The distinct forms of a list of items (or compare entries), known forms first, then the rest A-Z. */
export function formsOf(items) {
  const set = new Set();
  for (const it of items || []) { const f = it && (it.form || it.viewport); if (f) set.add(String(f)); }
  return [...set].sort((a, b) => formRank(a) - formRank(b) || a.localeCompare(b));
}

/** Chip label for a form id: "landscape" -> "Landscape", "ipadportrait" -> "iPad portrait", "foo-bar" -> "Foo bar". */
export const formLabel = (f) => { if (FORM_LABELS[f]) return FORM_LABELS[f]; const s = String(f || "").replace(/[-_]+/g, " "); return s.charAt(0).toUpperCase() + s.slice(1); };

/**
 * Review items (one per screen x form) from compare data. Image paths in the compare page are
 * relative to compare/; `compareBase` is that directory's absolute URL.
 */
export function buildItems(data, compareBase) {
  const byKey = new Map();
  const add = (e, isPair) => {
    const form = e.viewport;
    const key = itemKey(e.screen, form);
    const img = e.img || e.src || {};
    const imgs = {};
    // Full image; some single-profile entries only carry a thumbnail, which beats nothing.
    for (const p of PROFILES) { const u = img[p] || img[`${p}Thumb`]; if (u) imgs[p] = new URL(u, compareBase).href; }
    if (!Object.keys(imgs).length) return;
    const prev = byKey.get(key);
    // images carried from an earlier snapshot (publish.py `stale`): { profile: snapshot id that shot it }
    const old = {};
    if (e.stale) for (const p of Object.keys(imgs)) if (!Array.isArray(e.stale.profiles) || e.stale.profiles.includes(p)) old[p] = e.stale.from || "an earlier snapshot";
    if (prev) { Object.assign(prev.imgs, imgs); Object.assign(prev.old, old); return; }
    byKey.set(key, {
      key, screen: e.screen, label: e.label || e.screen, area: e.area || "", form,
      order: Number.isFinite(e.order) ? e.order : 1e6,
      imgs, old, pctChanged: isPair ? e.pctChanged ?? null : null, identical: !!e.identical,
    });
  };
  for (const e of data.pairs || []) add(e, true);
  for (const e of data.singles || []) add(e, false);
  return [...byKey.values()].sort((a, b) => a.order - b.order || formRank(a.form) - formRank(b.form) || a.screen.localeCompare(b.screen));
}

/**
 * Cell string ("bryce/landscape", "landscape", "bryce") -> {profile, form}; unknown parts are null.
 * `forms` lists the forms to recognise (default FORMS; the page passes formsOf(its items)).
 */
export function parseCell(cell, forms = FORMS) {
  const out = { profile: null, form: null };
  const s = String(cell || "").toLowerCase();
  // Whole form ids first, so a form with a separator in its name ("ipad-landscape") still matches.
  for (const f of [...forms].sort((a, b) => b.length - a.length)) {
    if (new RegExp(`(^|[/_:\\s-])${f.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}($|[/_:\\s-])`).test(s)) { out.form = f; break; }
  }
  for (const part of s.split(/[/_:\s-]+/)) if (PROFILES.includes(part)) out.profile = part;
  return out;
}

export const cellOf = (profile, form) => `${profile}/${form}`;

/** "#screen=title&cell=bryce/landscape" -> {screen, cell}. */
export function parseHash(hash) {
  const q = new URLSearchParams(String(hash || "").replace(/^#/, ""));
  return { screen: q.get("screen") || null, cell: q.get("cell") || null };
}

export function buildHash(screen, cell) {
  const q = new URLSearchParams();
  if (screen) q.set("screen", screen);
  if (cell) q.set("cell", cell);
  return "#" + q.toString().replace(/%2F/gi, "/");
}

/** Index of the item a deep link names, or -1. Prefers the cell's form; else (unless strict) the screen's first form. */
export function findItem(items, screen, cell, strict = false) {
  if (!screen) return -1;
  const { form } = parseCell(cell, [...new Set([...FORMS, ...formsOf(items)])]);
  const exact = form ? items.findIndex((it) => it.screen === screen && it.form === form) : -1;
  if (exact >= 0 || (strict && form)) return exact;
  return items.findIndex((it) => it.screen === screen);
}

/**
 * Normalize a snapshot-diff changes file into Map<key, {changed, before?:{default,bryce}, note?}>.
 * Tolerant of shape so this page can land before (or drift from) the diff worker:
 *   array of entries, or {rows (build-snapshot-diff.py changes.json)|changes|screens|items|entries|pairs: [...]}, or {changes: {key: entry}};
 *   entry keys: id | key | (screen + viewport|form|cell); change: changed (bool) | status
 *   ("unchanged"/"same"/"identical" = not changed) | pct/pctChanged/diff (> 0 = changed);
 *   before images: before | prev | previous (string = both profiles, or {default, bryce}).
 * Image URLs resolve against `base` (the changes file's URL). Returns null when nothing usable.
 */
export function parseChanges(json, base) {
  if (!json || typeof json !== "object") return null;
  let list = Array.isArray(json) ? json : null;
  if (!list) {
    for (const k of ["rows", "changes", "screens", "items", "entries", "pairs", "cells"]) {
      const v = json[k];
      if (Array.isArray(v)) { list = v; break; }
      if (v && typeof v === "object") { list = Object.entries(v).map(([id, e]) => ({ id, ...(typeof e === "object" ? e : { changed: !!e }) })); break; }
    }
  }
  if (!list) return null;
  const out = new Map();
  const abs = (u) => { try { return base ? new URL(u, base).href : u; } catch { return u; } };
  for (const e of list) {
    if (!e || typeof e !== "object") continue;
    let key = e.key || e.id || null;
    const form = e.form || e.viewport || parseCell(e.cell).form;
    if (e.screen && form) key = itemKey(e.screen, form);
    if (!key) continue;
    key = String(key).replace(/^(default|bryce)[/_:]/, "");
    if (!key.includes("__")) { const m = /^(.*)[/:|]([a-z][a-z0-9-]*)$/.exec(key); if (m) key = itemKey(m[1], m[2]); }
    let changed;
    if (typeof e.changed === "boolean") changed = e.changed;
    else if (typeof e.status === "string") changed = !/^(unchanged|same|identical|equal|none)$/i.test(e.status);
    else { const n = [e.pct, e.pctChanged, e.diff, e.score].find((x) => typeof x === "number"); changed = n === undefined ? true : n > 0; }
    const rec = out.get(key) || { changed: false };
    rec.changed = rec.changed || changed;
    const b = e.before ?? e.prev ?? e.previous;
    // build-snapshot-diff.py rows are one per screen x form x profile: the "before" belongs to that profile.
    if (typeof b === "string" && PROFILES.includes(e.profile)) { rec.before = rec.before || {}; rec.before[e.profile] = abs(b); }
    else if (typeof b === "string") rec.before = { default: abs(b), bryce: abs(b) };
    else if (b && typeof b === "object") {
      rec.before = rec.before || {};
      for (const p of PROFILES) if (typeof b[p] === "string") rec.before[p] = abs(b[p]);
    }
    if (e.note || e.summary) rec.note = String(e.note || e.summary);
    out.set(key, rec);
  }
  return out.size ? out : null;
}

/**
 * Attach before images + a changed flag to each item.
 * Changes data (snapshot-diff) wins when present. Otherwise compare against the previous snapshot's
 * items: content-addressed image URLs (site/assets/<sha256>.webp) that differ, or a screen that is new,
 * count as changed. With neither, every item counts as changed (review everything).
 */
export function annotate(items, { changes = null, prevItems = null, prevId = null } = {}) {
  const prev = new Map((prevItems || []).map((it) => [it.key, it]));
  const source = changes ? "changes" : prevItems ? "previous" : "none";
  for (const it of items) {
    const p = prev.get(it.key);
    it.before = {};
    if (p) for (const k of PROFILES) if (p.imgs[k]) it.before[k] = p.imgs[k];
    it.beforeId = p ? prevId : null;
    if (changes) {
      const c = changes.get(it.key);
      it.changed = c ? c.changed : false;
      if (c?.before) { Object.assign(it.before, c.before); it.beforeId = it.beforeId || "diff"; }
      it.note = c?.note || "";
    } else if (prevItems) {
      it.changed = !p || PROFILES.some((k) => (it.imgs[k] || null) !== (p.imgs[k] || null));
    } else {
      it.changed = true;
    }
  }
  return source;
}

/** Items visible under the filter chips: {changedOnly, form: null|"landscape"|...}. */
export function applyFilter(items, { changedOnly = false, form = null } = {}) {
  return items.filter((it) => (!changedOnly || it.changed) && (!form || it.form === form));
}

/** The snapshot just older than `sid` in history.json ({snapshots:[{snapshot_id|paths}]} newest first). */
export function previousSnapshot(history, sid) {
  const list = (history && history.snapshots) || [];
  const ids = list.map((s) => s.snapshot_id || (s.paths && s.paths.meta || "").split("/")[1]);
  const i = ids.indexOf(sid);
  return i >= 0 && i + 1 < ids.length ? list[i + 1] : null;
}

/** A baseline as written in ?base= or meta.json ("<snapshot id>" | "candidates/<id>" | {snapshot_id}) -> {id, dir} or null. */
export function parseBaseline(v) {
  if (!v) return null;
  const id = typeof v === "object" ? v.snapshot_id || v.id : String(v);
  if (!id) return null;
  const m = /^(snapshots|candidates)\/(.+?)\/?$/.exec(id);
  return m ? { id: m[2], dir: m[1] } : { id, dir: "snapshots" };
}

/** {id, dir} -> the name the page, its links and the flag issue use. */
export const baselineName = (b) => (b.dir === "candidates" ? `candidates/${b.id}` : b.id);

/**
 * Which archive entry is "before" for this page. kind: "snapshots" | "candidates" (the page's parent dir).
 * Order: ?base= (a snapshot id, or "candidates/<id>"), then the entry's meta (baseline | baseline_snapshot |
 * base, string or {snapshot_id}), then for a snapshot the previous one in history.json, for a candidate the
 * latest snapshot. Returns {id, dir} or null.
 */
export function resolveBaseline({ kind = "snapshots", sid, param = null, meta = {}, history = null }) {
  const explicit = parseBaseline(param) || parseBaseline(meta.baseline || meta.baseline_snapshot || meta.base);
  if (explicit && !(explicit.id === sid && explicit.dir === kind)) return explicit;
  if (kind === "candidates") {
    const latest = history && (history.latest || (history.snapshots && history.snapshots[0] && history.snapshots[0].snapshot_id));
    return latest ? { id: latest, dir: "snapshots" } : null;
  }
  const prev = previousSnapshot(history, sid);
  return prev ? { id: prev.snapshot_id, dir: "snapshots" } : null;
}

/**
 * The baseline and the snapshot diff that belong together: {prev: {id, dir}|null, prevId, changes, chosen}.
 * Every Before picture, Changed flag and flag issue must come from this one baseline.
 * chosen (?base= names another entry): only a diff made against that entry counts, else changes is null and the
 * page compares images itself. Otherwise the page's own diff decides: its base is the "before", even when that
 * snapshot is pruned (then prev is null: there is nothing to load, only the diff's own before pictures).
 * readJSON(url) resolves to the parsed file or null.
 */
export async function selectBaseline({ kind = "snapshots", sid, param = null, meta = {}, history = null, snapDir, readJSON }) {
  let prev = resolveBaseline({ kind, sid, param, meta, history });
  const want = parseBaseline(param);
  const chosen = !!(want && prev && want.id === prev.id && want.dir === prev.dir);
  const name = prev && baselineName(prev);
  const paths = chosen && prev.dir === "snapshots"
    ? [`changes/vs-${encodeURIComponent(prev.id)}/changes.json`, ...CHANGES_PATHS] : CHANGES_PATHS;
  for (const p of paths) {
    const url = new URL(p, snapDir).href;
    const doc = await readJSON(url);
    if (!doc || (chosen && doc.base !== name)) continue;
    const changes = parseChanges(doc, url);
    if (!changes) continue;
    // A diff against a candidate records its bare id, hence prev.id here.
    if (!doc.base || (prev && doc.base === prev.id) || doc.base === name) return { prev, prevId: name, changes, chosen };
    const kept = ((history && history.snapshots) || []).some((s) => s.snapshot_id === doc.base);
    prev = kept ? { id: doc.base, dir: "snapshots" } : null;
    return { prev, prevId: doc.base, changes, chosen };
  }
  return { prev, prevId: name, changes: null, chosen };
}

/** Profile + which image (after = this snapshot, before = previous) to show. Falls back when missing. */
export function pickImage(item, profile, when = "after") {
  const set = when === "before" ? item.before || {} : item.imgs;
  const other = profile === "bryce" ? "default" : "bryce";
  if (set[profile]) return { url: set[profile], profile, when };
  if (set[other]) return { url: set[other], profile: other, when };
  if (when === "before") return pickImage(item, profile, "after");
  return { url: null, profile, when };
}

/**
 * The review-flag issue ({title, body, labels}). ONE template, mirrored line for line by
 * scripts/flag-screen.py (agents, no browser); tests/review.test.mjs checks both give identical output.
 * ctx: {snapshotId, kind ("snapshot"|"candidate"), sha, sourceRepo, item, cell, reviewUrl, prevId, note, crop}
 * crop: {x, y, w, h} in px on the full image, or null.
 */
export function flagIssue(ctx) {
  const { snapshotId, kind = "snapshot", sha = "", sourceRepo = "brycejmurrin/f1-game", item, cell, reviewUrl = "", prevId = null, note = "", crop = null } = ctx;
  const who = (p) => ({ bryce: "Bryce", light: "Light theme" }[p] || "Default");
  const lines = [`**Screen:** ${item.label} (\`${item.screen}\`) · **Cell:** \`${cell}\` · **${kind === "candidate" ? "Candidate" : "Snapshot"}:** \`${snapshotId}\``];
  if (reviewUrl) lines.push(`**Review link:** ${reviewUrl}`);
  if (sha) lines.push(`**f1-game commit:** https://github.com/${sourceRepo}/commit/${sha} (\`${sha}\`)`);
  if (crop) lines.push(`**Crop:** x=${crop.x} y=${crop.y} w=${crop.w} h=${crop.h} (px on the full image)`);
  lines.push("", "**Images**");
  for (const p of PROFILES) if (item.imgs[p]) lines.push(`- ${who(p)}: ${item.imgs[p]}`);
  for (const p of PROFILES) if (item.before && item.before[p]) lines.push(`- Before${prevId ? ` (${prevId})` : ""}, ${who(p)}: ${item.before[p]}`);
  lines.push("", "**What looks wrong?**", note ? String(note) : "<!-- Describe the problem here: what you expected vs what the screenshot shows. -->", "");
  return { title: `review: ${item.screen} ${cell} @ ${snapshotId}`, body: lines.join("\n"), labels: [FLAG_LABEL] };
}

/** Prefilled GitHub new-issue URL for the page's Flag button. No token: GitHub asks the viewer to sign in. */
export function flagIssueUrl(ctx, repo = ARCHIVE_REPO) {
  const f = flagIssue(ctx);
  const q = new URLSearchParams({ title: f.title, labels: f.labels.join(","), body: f.body });
  return `https://github.com/${repo}/issues/new?${q.toString()}`;
}

/** Per-viewer reviewed state ({key: "seen"|"flagged"}) in localStorage; every access may throw. */
export function stateKey(snapshotId) { return `apexReview:${snapshotId}`; }

export function loadState(storage, snapshotId) {
  try {
    const raw = storage && storage.getItem(stateKey(snapshotId));
    const v = raw ? JSON.parse(raw) : {};
    return v && typeof v === "object" && !Array.isArray(v) ? v : {};
  } catch { return {}; }
}

export function saveState(storage, snapshotId, state) {
  try { storage && storage.setItem(stateKey(snapshotId), JSON.stringify(state)); return true; } catch { return false; }
}

/** Mark an item; "flagged" is sticky (seeing a flagged screen again keeps the flag). */
export function mark(state, key, value) {
  if (value === "seen" && state[key] === "flagged") return state;
  return { ...state, [key]: value };
}

export function counts(items, state) {
  let seen = 0, flagged = 0;
  for (const it of items) { const s = state[it.key]; if (s === "flagged") flagged++; if (s) seen++; }
  return { total: items.length, seen, flagged };
}

/**
 * Classify a finished one-finger gesture. dx/dy px, dt ms, zoomed = scale > 1 (then a drag pans).
 * Returns "tap" | "next" | "prev" | "none". Swipe left (dx < 0) = next.
 */
export function classifyGesture({ dx, dy, dt, zoomed = false, width = 400 }) {
  const ax = Math.abs(dx), ay = Math.abs(dy);
  if (ax < 10 && ay < 10 && dt < 350) return "tap";
  if (zoomed) return "none";
  const min = Math.max(40, Math.min(90, width * 0.12));
  if (ax >= min && ax > ay * 1.4 && dt < 900) return dx < 0 ? "next" : "prev";
  return "none";
}

/** Pinch: new scale from start scale and finger distances, clamped to [1, max]. */
export function pinchScale(startScale, startDist, dist, max = 6) {
  if (!(startDist > 0)) return startScale;
  return Math.min(max, Math.max(1, startScale * (dist / startDist)));
}

/** Keep a zoomed image's pan inside the frame: |t| <= (scale-1)*size/2 on each axis. */
export function clampPan(tx, ty, scale, w, h) {
  const mx = ((scale - 1) * w) / 2, my = ((scale - 1) * h) / 2;
  return { tx: Math.max(-mx, Math.min(mx, tx)), ty: Math.max(-my, Math.min(my, ty)) };
}
