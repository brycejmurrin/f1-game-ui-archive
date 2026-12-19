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
// Recording (merge.mjs -> capture.json screen_seconds, publish.py -> state/shot-times.json): per
// screen { s, boot }. A boot-inclusive value never replaces a boot-free one already recorded.
const LINE_RE = /^(\S+)\s+(\S+)\s+(shot|SKIPPED|resumed)\b/;

/** A per-screen stopwatch. `run(t0)` starts one gallery run; feed it that run's stdout lines. */
export function shotClock() {
  const cells = new Map(); // "screen\0viewport" -> { s, boot }
  return {
    run(t0 = Date.now()) {
      const last = new Map();
      return (line, now = Date.now()) => {
        const m = LINE_RE.exec(String(line).trim());
        if (!m) return null;
        const [, screen, vp] = m;
        const boot = !last.has(vp);
        const s = Math.max(0, (now - (last.has(vp) ? last.get(vp) : t0)) / 1000);
        last.set(vp, now);
        const k = `${screen}\0${vp}`;
        const prev = cells.get(k);
        cells.set(k, prev ? { s: prev.s + s, boot: prev.boot || boot } : { s, boot });
        return { screen, vp, s, boot };
      };
    },
    /** { screen: { s, boot } }: the slowest viewport per screen, seconds to 0.1. */
    screens() {
      const out = {};
      for (const [k, v] of cells) {
        const screen = k.split("\0")[0];
        const cur = out[screen];
        if (!cur || v.s > cur.s) out[screen] = { s: Math.round(v.s * 10) / 10, boot: v.boot };
      }
      return out;
    },
  };
}

/** Pick one record from two measurements of a screen: a boot-free value beats a boot-inclusive one, else the newer/slower. */
function pick(a, b, preferB) {
  if (!a) return b;
  if (!b) return a;
  if (a.boot !== b.boot) return a.boot ? b : a;
  return preferB ? b : (b.s > a.s ? b : a);
}

/** Merge per-part screen_seconds (the forms run in parallel: per screen the slowest form). */
export function mergeParts(list) {
  const out = {};
  for (const m of list) for (const [id, v] of Object.entries(m || {})) {
    if (v && Number.isFinite(v.s)) out[id] = pick(out[id], { s: v.s, boot: !!v.boot }, false);
  }
  return out;
}

/** The new state screens map: fresh measurements over the recorded ones (a boot-inclusive one only where nothing boot-free is recorded). */
export function updateState(prev, fresh) {
  const out = { ...(prev || {}) };
  for (const [id, v] of Object.entries(fresh || {})) out[id] = pick(out[id], v, true);
  return Object.fromEntries(Object.entries(out).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
}

/** { id: seconds } from a state/shot-times.json document (or {} when absent/unreadable). */
export function secondsOf(doc) {
  const out = {};
  for (const [id, v] of Object.entries((doc && doc.screens) || {})) {
    const s = typeof v === "number" ? v : v && v.s;
    if (Number.isFinite(s) && s >= 0) out[id] = s;
  }
  return out;
}
