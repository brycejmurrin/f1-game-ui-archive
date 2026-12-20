// carry.mjs — carry-forward of cells a shoot job could not finish (runs 50668321028, 50670157983).
//
// One or two heavy 3D cells (garage*, photo*, hud* on the desktop runner) stuck in SwiftShader
// (awaitPresent, renderRaceScene) until the watchdog or the job deadline cut them used to fail their
// shoot job, so a ~1000-image snapshot was not published at all. With `capture.mjs --carry-forward`
// (the capture workflow's shoot jobs), a part whose ONLY remaining skips are watchdog cuts
// (config carry_forward.reasons) moves them from capture.json `skipped` to `stale` and exits 0.
// publish.py then carries those cells' whole compare entries (the pair, its light variant) from the
// previous snapshot, marked `stale` in the compare data, meta.json, latest/index.json and
// latest/screens/<id>.json, and refuses the publish when the run's stale cells exceed the cap
// (max_cells, max_pct of the run's cells). Anything else still skipped (a recipe, readiness or
// "not in manifest" skip, a failed HUD run) keeps the old behaviour: the job fails, nothing is published.

/** config/capture.json carry_forward with defaults; { enabled: false } when absent. */
export function carryConfig(cfg) {
  const c = (cfg && cfg.carry_forward) || {};
  return {
    enabled: c.enabled === true,
    reasons: (c.reasons || ["^watchdog: "]).map((r) => new RegExp(r)),
    max_cells: Number.isFinite(c.max_cells) ? c.max_cells : 20,
    max_pct: Number.isFinite(c.max_pct) ? c.max_pct : 2,
  };
}

/** May this skip be carried forward (a watchdog cut, not a broken screen)? */
export function carryable(skip, cc) {
  return cc.reasons.some((re) => re.test(String(skip && skip.reason)));
}

/**
 * All or nothing: when every remaining skip is carryable, none is a failed HUD run (hudExit 0) and
 * there are at most cc.max_cells of them, they become `stale` and `skipped` is empty; otherwise
 * nothing moves and the capture fails as before.
 * @returns {{ stale: object[], skipped: object[], why: string|null }} why: when skips stay skipped
 */
export function splitCarry(skipped, cc, { hudExit = 0 } = {}) {
  const keep = (why) => ({ stale: [], skipped, why });
  if (!skipped.length) return { stale: [], skipped, why: null };
  if (!cc.enabled) return keep("carry_forward is off");
  if (hudExit !== 0) return keep(`hud-mock exit ${hudExit}`);
  const hard = skipped.filter((s) => !carryable(s, cc));
  if (hard.length) return keep(`${hard.length} skip(s) are not watchdog cuts`);
  if (skipped.length > cc.max_cells) return keep(`${skipped.length} cells over carry_forward.max_cells ${cc.max_cells}`);
  return { stale: skipped.map((s) => ({ screen: s.screen, profile: s.profile, form: s.form, reason: s.reason })), skipped: [], why: null };
}
