// heavy.mjs — the heavy lane: 3D / in-race screens shot one cell at a time (#77).
//
// f1-game's layout-audit --gallery runs one worker per viewport (--jobs=N "parallel viewports"), and
// every worker sweeps the same screen list, so a form's two viewports shoot the SAME screen at the
// same time: every heavy screen ran against itself on the runner. Run 50518424193 (after #108):
// garage, cameratuner, pauseinputs and photostudiocircuit failed on that first pass (fonts held back
// behind long SwiftShader frames, a 60 s stability shot, a 15 s click, the 180 s studio open) and
// all shot alone on the retry, at the price of a retry pass per job (desktop b7: 325 s).
//
// So a heavy cell (screen x profile) never shares the runner with another page: batches.mjs plans
// heavy cells as their own items (each costs its ISOLATED seconds, state/shot-times.json forms.<form>.iso,
// plus one page boot per heavy viewport run), so a heavy screen's two cells can land in different
// jobs; capture.mjs shoots a job's light screens in the usual parallel gallery, then its heavy cells
// with one layout-audit run per viewport at --jobs=1, one after the other (the retry pass's shape).
//
// A screen is heavy when config `heavy.screens` names it (exact id or "prefix*") or its readiness
// spec (config readiness, readiness.mjs readinessFor) sets one of `heavy.readiness_flags`.
import { readinessFor } from "./readiness.mjs";

/** Does `pattern` (exact id, or "prefix*") match `id`? */
const matches = (pattern, id) => (pattern.endsWith("*") ? id.startsWith(pattern.slice(0, -1)) : pattern === id);

/** Is `id` heavy under config `heavy` (+ `readiness` for readiness_flags)? false when the lane is off. */
export function isHeavy(id, heavy, readiness = null) {
  if (!heavy || heavy.enabled === false) return false;
  if ((heavy.screens || []).some((p) => matches(p, id))) return true;
  const flags = heavy.readiness_flags || [];
  if (!flags.length || !readiness) return false;
  const spec = readinessFor(readiness, id);
  return flags.some((f) => spec[f] === true);
}

/** A predicate over screen ids from a capture config (config/capture.json). */
export function heavyRule(cfg) {
  return (id) => isHeavy(id, cfg && cfg.heavy, cfg && cfg.readiness);
}

/** "a@bryce,b,c@default" -> Map(screen -> Set(profiles) | null (= every cell)). Empty / null -> empty Map. */
export function parseHeavy(spec) {
  const out = new Map();
  for (const tok of String(spec || "").split(",").map((t) => t.trim()).filter(Boolean)) {
    const [id, prof] = tok.split("@");
    if (!prof) { out.set(id, null); continue; }
    if (out.has(id) && out.get(id) === null) continue;
    if (!out.has(id)) out.set(id, new Set());
    out.get(id).add(prof);
  }
  return out;
}

/**
 * Split a job's screens into the parallel gallery and the heavy lane.
 * screens: this job's screens; cells: its config cells ({ profile, form, viewport });
 * tokens: parseHeavy(--heavy) (the planner's heavy cells); heavy: (id) => bool (config rule) for
 * screens the tokens do not mention (a run without a planner, or a count-balanced plan).
 * Returns { light: [ids], lane: [{ viewport, screens: [ids] }] (cells order), covered: { id: [profiles] } }.
 * A screen with tokens is shot only in the cells its tokens name (the planner put its other cells in
 * other jobs); covered says which, for merge.mjs's per-cell completeness check.
 */
export function splitLane(screens, cells, tokens = new Map(), heavy = () => false) {
  const light = [], covered = {}, byVp = new Map(cells.map((c) => [c.viewport, []]));
  const profiles = cells.map((c) => c.profile);
  for (const id of screens) {
    const named = tokens.has(id);
    if (!named && !heavy(id)) { light.push(id); covered[id] = [...profiles]; continue; }
    const want = named ? tokens.get(id) : null;
    covered[id] = [];
    for (const c of cells) {
      if (want && !want.has(c.profile)) continue;
      byVp.get(c.viewport).push(id);
      covered[id].push(c.profile);
    }
  }
  return { light, lane: [...byVp].filter(([, s]) => s.length).map(([viewport, s]) => ({ viewport, screens: s })), covered };
}
