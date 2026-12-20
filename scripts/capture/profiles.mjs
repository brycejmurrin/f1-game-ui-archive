// profiles.mjs — the archive's profiles from config/capture.json `profiles` (#129 W12).
//
// default and bryce are the compare PAIR: every screen, every form. A profile with `lane: true` (light) is a
// variant: only its `screens`, only in the forms its cells name, each cell shot alone (heavy-lane shape) and
// planned per cell by batches.mjs. scripts/site/screen_meta.py reads the same block for the Python builders.

/** The pair every compare entry has; a config without `profiles` has only these. */
export const PAIR = ["default", "bryce"];

/** { name: spec } in config order (keys starting with "_" are notes). */
export function profilesOf(cfg) {
  const p = cfg && cfg.profiles;
  if (!p || typeof p !== "object") return Object.fromEntries(PAIR.map((n) => [n, {}]));
  return Object.fromEntries(Object.entries(p).filter(([k, v]) => !k.startsWith("_") && v && typeof v === "object"));
}

/** Names of the lane (variant) profiles. */
export function laneProfiles(cfg) {
  return Object.entries(profilesOf(cfg)).filter(([, v]) => v.lane === true).map(([k]) => k);
}

const matches = (pattern, id) => (pattern.endsWith("*") ? id.startsWith(pattern.slice(0, -1)) : pattern === id);

/** Does profile `name` shoot screen `id`? A pair profile (or one without `screens`) shoots every screen. */
export function profileWants(cfg, name, id) {
  const spec = profilesOf(cfg)[name];
  if (!spec || !Array.isArray(spec.screens)) return true;
  return spec.screens.some((p) => matches(p, id));
}

/** The lane cells of a form's cells, and the rest (the parallel gallery's cells). */
export function splitCells(cfg, cells) {
  const lane = new Set(laneProfiles(cfg));
  return { gallery: cells.filter((c) => !lane.has(c.profile)), lane: cells.filter((c) => lane.has(c.profile)) };
}

/**
 * The screens each lane cell shoots in a job: from the planner's `--lane` tokens (parseHeavy: screen -> Set(profiles)
 * | null) when given, else the job's screens the profile wants. Heavy screens (heavy(id)) and screens outside
 * `allowed` are never in a lane profile. Returns [{ viewport, profile, screens }] (cells order, empty dropped).
 */
export function laneScreens(cfg, laneCells, { screens = [], tokens = null, heavy = () => false, allowed = null } = {}) {
  const ok = (id) => (!allowed || allowed.has(id)) && !heavy(id);
  const out = [];
  for (const c of laneCells) {
    const list = tokens
      ? [...tokens].filter(([id, ps]) => (ps === null || ps.has(c.profile)) && profileWants(cfg, c.profile, id)).map(([id]) => id)
      : screens.filter((id) => profileWants(cfg, c.profile, id));
    const s = [...new Set(list)].filter(ok);
    if (s.length) out.push({ viewport: c.viewport, profile: c.profile, screens: s });
  }
  return out;
}

/** The shot-times key of a lane cell's seconds: "<screen>@<profile>" (never mixed with the pair's concurrent seconds). */
export const laneKey = (id, profile) => `${id}@${profile}`;

/**
 * Lane profiles per form, for batches.mjs: { form: [{ profile, wants(id), seed: { from, scale } }] }.
 */
export function formLaneProfiles(cfg) {
  const lane = new Set(laneProfiles(cfg));
  const specs = profilesOf(cfg);
  const out = {};
  for (const c of cfg.cells || []) {
    if (!lane.has(c.profile)) continue;
    const list = (out[c.form] ||= []);
    if (list.some((x) => x.profile === c.profile)) continue;
    list.push({ profile: c.profile, wants: (id) => profileWants(cfg, c.profile, id), seed: specs[c.profile].seed || { from: "default", scale: 1 } });
  }
  return out;
}
