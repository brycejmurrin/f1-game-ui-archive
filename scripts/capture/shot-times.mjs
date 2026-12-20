// shot-times.mjs — how long each screen takes to shoot, so batches.mjs can balance shoot jobs by
// time instead of by count (#77 finding 7.1).
//
// Measuring (capture.mjs): f1-game's gallery sweeps every screen of a viewport in one page and
// prints one line per cell ("<screen> <viewport> shot ..." / "SKIPPED: ..." / "resumed ...").
// capture.mjs timestamps those lines as they arrive; a screen's time on a viewport is the gap
// since that viewport's previous line (or since the gallery started, for its first screen, which
// then also carries the page boot: flagged `boot`). A skipped cell's timeout lands on its own
// screen, and a retry pass adds its time to the retried screen. Per screen: the slowest viewport
// (the two viewports of a form run in parallel, so a batch lasts as long as its slower one).
//
// Recording (merge.mjs -> capture.json screen_seconds + form_seconds, publish.py -> state/shot-times.json):
// per screen and form a short history `h` of net seconds (the page boot taken out: BOOT_S, which the
// planner charges once per batch instead) and its median `s`, so one slow outlier (a skip timeout plus its
// retry) moves the estimate only halfway and a real change wins after two captures.
// A FAILED run records too (#77): the publish job's TIMES_ONLY mode runs merge.mjs --times-only over the parts the
// shoot jobs uploaded (a job the watchdog's deadline stopped still writes capture.json), the same median update,
// committing state/shot-times.json alone. Without it only runs that published were measured, so the costs lagged
// slow runners (run 50592754504 planned desktop jobs at ~506 s that took up to 916 s). `runs` names the parts
// recorded per run, so a run's later publish (after "Re-run failed jobs") does not add them twice. The screen's
// top-level `s` is its slowest form. Forms are kept apart because they differ a lot: run 50506895747's
// desktop shot hudlive in 142 s, landscape in 32 s.
//
// Heavy lane (heavy.mjs): a heavy cell is shot alone (one viewport, --jobs=1), so its seconds are ISOLATED
// per-cell seconds, not the slower of two concurrent viewports. capture.mjs marks those runs (run(t0, { iso: true }));
// they are recorded apart, as forms.<form>.iso { s, h }, which batches.mjs charges per heavy CELL. The
// concurrent forms.<form>.s / h stay what light screens (and a heavy screen with no isolated record yet) cost:
// the two are different quantities and never share a history.
//
// Lane profiles (config/capture.json profiles `lane: true`, the light theme, #129 W12): their cells are shot alone
// too (run(t0, { iso: true, suffix: profile })) and recorded under "<screen>@<profile>" (forms.<form>.iso), so they
// never mix with the pair's seconds of the same screen; batches.mjs prices a lane cell from that key.
//
// (Before #77's per-form costs: one value per screen, and a boot-inclusive measurement never replaced a
// boot-free one, which froze photostudiocircuit at 85 s after its 180 s open floor made it 154-280 s.)
const LINE_RE = /^(\S+)\s+(\S+)\s+(shot|SKIPPED|resumed)\b/;

/** A per-screen stopwatch. `run(t0)` starts one gallery run; feed it that run's stdout lines. */
export function shotClock() {
  const cells = new Map(); // "screen\0viewport" -> { s, boot }
  return {
    run(t0 = Date.now(), { iso = false, suffix = null } = {}) {
      const last = new Map();
      return (line, now = Date.now()) => {
        const m = LINE_RE.exec(String(line).trim());
        if (!m) return null;
        // a lane profile's cell (config profiles, light): recorded as "<screen>@<profile>", its own record
        const [, screen0, vp] = m;
        const screen = suffix ? `${screen0}@${suffix}` : screen0;
        const boot = !last.has(vp);
        const s = Math.max(0, (now - (last.has(vp) ? last.get(vp) : t0)) / 1000);
        last.set(vp, now);
        const k = `${screen}\0${vp}`;
        const prev = cells.get(k);
        // a retry adds to the cell; the cell stays isolated or not as its first measurement was
        cells.set(k, prev ? { s: prev.s + s, boot: prev.boot || boot, iso: prev.iso } : { s, boot, iso });
        return { screen, vp, s, boot, iso };
      };
    },
    /** { screen: { s, boot, iso? } }: the slowest viewport per screen, seconds to 0.1; iso: measured alone (heavy lane). */
    screens() {
      const out = {};
      for (const [k, v] of cells) {
        const screen = k.split("\0")[0];
        const cur = out[screen];
        if (!cur || v.s > cur.s) out[screen] = { s: Math.round(v.s * 10) / 10, boot: v.boot, ...(v.iso ? { iso: true } : {}) };
      }
      return out;
    },
  };
}

/** Seconds a gallery page boot adds to the first cell of each viewport (runs 50506895747: 12-17 s to a 2-4 s first screen). */
export const BOOT_S = 12;
/** Measurements kept per screen and form; the estimate is their median. */
export const HISTORY = 3;

/** A measurement without its page boot. */
export const net = (v) => Math.max(0, Math.round(((v.boot ? v.s - BOOT_S : v.s)) * 10) / 10);

const median = (xs) => { const v = [...xs].sort((a, b) => a - b); const m = v.length >> 1; return v.length % 2 ? v[m] : (v[m - 1] + v[m]) / 2; };

/** Pick one record from two measurements of a screen: a boot-free value beats a boot-inclusive one, else the slower. */
function pick(a, b) {
  if (!a) return b;
  if (!b) return a;
  if (a.boot !== b.boot) return a.boot ? b : a;
  return b.s > a.s ? b : a;
}

/** Merge per-part screen_seconds (the forms run in parallel: per screen the slowest form). capture.json's summary. */
export function mergeParts(list) {
  const out = {};
  for (const m of list) for (const [id, v] of Object.entries(m || {})) {
    if (v && Number.isFinite(v.s)) out[id] = pick(out[id], { s: v.s, boot: !!v.boot });
  }
  return out;
}

/** Per form: { form: { screen: { s, boot } } } from parts [{ _form, screen_seconds }]. */
export function formParts(parts) {
  const out = {};
  for (const p of parts) if (p && p._form && p.screen_seconds) {
    const f = (out[p._form] ||= {});
    for (const [id, v] of Object.entries(p.screen_seconds)) {
      if (!v || !Number.isFinite(v.s)) continue;
      // a heavy screen's cells can be split over parts (one profile each): its isolated cost is the slowest cell
      const iso = v.iso ? { iso: true } : {};
      f[id] = f[id] ? { s: Math.max(f[id].s, v.s), boot: f[id].boot && !!v.boot, ...(f[id].iso || v.iso ? { iso: true } : {}) } : { s: v.s, boot: !!v.boot, ...iso };
    }
  }
  return out;
}

/**
 * The new state screens map: each fresh per-form measurement (net of boot) appended to that form's
 * history (last HISTORY kept), the form's `s` its median, the screen's `s` its slowest form. Screens
 * not measured keep their record (a legacy { s, boot } one included, until a capture measures them).
 */
export function updateState(prev, freshByForm) {
  const out = { ...(prev || {}) };
  for (const [form, screens] of Object.entries(freshByForm || {})) {
    for (const [id, v] of Object.entries(screens || {})) {
      if (!v || !Number.isFinite(v.s)) continue;
      const cur = out[id] && out[id].forms ? out[id] : { forms: {} };
      const was = cur.forms[form] || {};
      let rec;
      if (v.iso) {
        // isolated (heavy lane): its own history; the concurrent s/h are kept as they were
        const h = [...((was.iso && was.iso.h) || []), net(v)].slice(-HISTORY);
        rec = { ...was, iso: { s: Math.round(median(h) * 10) / 10, h } };
        if (!Number.isFinite(rec.s)) { rec.s = rec.iso.s; rec.h = []; }
      } else {
        const h = [...(was.h || []), net(v)].slice(-HISTORY);
        rec = { ...was, s: Math.round(median(h) * 10) / 10, h };
      }
      const forms = { ...cur.forms, [form]: Object.fromEntries(Object.entries(rec).sort()) };
      out[id] = { s: Math.max(...Object.values(forms).map((f) => f.s)), forms: Object.fromEntries(Object.entries(forms).sort()) };
    }
  }
  return Object.fromEntries(Object.entries(out).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
}

/** { id: seconds } from a state/shot-times.json document (or {} when absent/unreadable): per screen its slowest form. */
export function secondsOf(doc) {
  const out = {};
  for (const [id, v] of Object.entries((doc && doc.screens) || {})) {
    const s = typeof v === "number" ? v : v && v.s;
    if (Number.isFinite(s) && s >= 0) out[id] = s;
  }
  return out;
}

/** { form: { id: seconds } } from a state/shot-times.json document: the per-form estimates ({} for legacy records). */
export function formSecondsOf(doc) {
  const out = {};
  for (const [id, v] of Object.entries((doc && doc.screens) || {})) {
    for (const [form, f] of Object.entries((v && v.forms) || {})) {
      if (f && Number.isFinite(f.s) && f.s >= 0) (out[form] ||= {})[id] = f.s;
    }
  }
  return out;
}

/** { form: { id: seconds } }: the isolated per-cell estimates (heavy lane, forms.<form>.iso.s). */
export function isoFormSecondsOf(doc) {
  const out = {};
  for (const [id, v] of Object.entries((doc && doc.screens) || {})) {
    for (const [form, f] of Object.entries((v && v.forms) || {})) {
      const s = f && f.iso && f.iso.s;
      if (Number.isFinite(s) && s >= 0) (out[form] ||= {})[id] = s;
    }
  }
  return out;
}

/**
 * Seeded costs for a form with no (or partial) records, e.g. the iPad forms before their first capture: config
 * batch.seed_forms { form: { from, scale } }. Each screen the form has no record for costs its `from` form's
 * value x `scale`; a measured record always wins, so the first capture that shoots the form replaces the seed
 * (state/shot-times.json is never edited by hand; the planner reads seeds from config). `byForm`: formSecondsOf
 * or isoFormSecondsOf output. Pure; returns a new map.
 */
export function seedForms(byForm, seeds = {}) {
  const out = { ...(byForm || {}) };
  for (const [form, sd] of Object.entries(seeds || {})) {
    if (!sd || !sd.from || form.startsWith("_")) continue;
    const src = (byForm || {})[sd.from] || {};
    const scale = Number.isFinite(sd.scale) ? sd.scale : 1;
    const dst = { ...(out[form] || {}) };
    for (const [id, s] of Object.entries(src)) if (!Number.isFinite(dst[id])) dst[id] = Math.round(s * scale * 10) / 10;
    if (Object.keys(dst).length) out[form] = dst;
  }
  return out;
}
