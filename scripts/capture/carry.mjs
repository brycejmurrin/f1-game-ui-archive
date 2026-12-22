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

/**
 * splitCarry over the catalog skips AND the recipe screens' watchdog cuts (run 50730289410, snapshot
 * 2026-12-20-bb6e29bd25). Recipe screens (config/extra-screens.json: pausephoto, selectcar, ...) never fail a
 * capture: extra-screens.mjs splitSkips moves their skips to extra_screens (broken / n/a / error) before carry
 * runs. A watchdog cut of a recipe cell therefore landed in extra_screens.errors, splitCarry never saw it, the
 * job went green with stale [], and publish.py dropped the whole screen x form (both profiles) as not captured:
 * 4 desktop images lost, none marked stale. Here those cuts join the same all-or-nothing decision as the catalog
 * skips; when they are carried they leave `recipeErrors` (extra_screens.errors) for `stale`.
 * @param {object[]} skipped the catalog skips still remaining (they fail the capture unless carried)
 * @param {object[]} recipeErrors extra_screens error cells (splitSkips extra.error)
 * @returns {{ stale: object[], skipped: object[], recipeErrors: object[], why: string|null }}
 */
export function splitCarryAll(skipped, recipeErrors, cc, opts = {}) {
  const cuts = (recipeErrors || []).filter((s) => carryable(s, cc));
  if (!cuts.length) return { ...splitCarry(skipped, cc, opts), recipeErrors: recipeErrors || [] };
  const r = splitCarry([...skipped, ...cuts], cc, opts);
  if (r.stale.length) return { stale: r.stale, skipped: [], recipeErrors: recipeErrors.filter((s) => !cuts.includes(s)), why: null };
  return { stale: [], skipped, recipeErrors, why: `${r.why} (incl. ${cuts.length} recipe-screen watchdog cut(s))` };
}

/**
 * Every planned cell of one part, accounted for (merge.mjs; the silent drop of run 50730289410 must not recur).
 * Planned: `covered` (screen -> profiles this part shot it in) x the part's form. A cell is accounted for when it
 * has an image (`hasImage(profile, form, screen)`), is `stale`, is `skipped`, or is a recipe cell declared n/a or
 * broken (extra_screens). Anything else (a recipe `error` cell, or a cell no list names) is returned, with the
 * reason a list gave it if any.
 * @returns {{ screen, profile, form, reason: string|null }[]}
 */
export function unaccountedCells(part, form, hasImage) {
  const key = (s) => `${s.screen}\0${s.profile}\0${s.form}`;
  const xs = part.extra_screens || {};
  const declared = new Set([...(part.stale || []), ...(part.skipped || []), ...(xs.not_applicable || []), ...(xs.broken || [])]
    .filter((s) => s && s.screen).map((s) => key({ form, ...s })));
  // a recipe screen broken as a whole (static check) names no profile or form: all of its cells are declared
  const wholeBroken = new Set((xs.broken || []).filter((b) => b && !b.profile).map((b) => b.screen));
  const why = new Map((xs.errors || []).map((s) => [key({ form, ...s }), s.reason]));
  const out = [];
  for (const [screen, profiles] of Object.entries(part.covered || {})) {
    for (const profile of new Set(profiles)) {
      const c = { screen, profile, form };
      if (hasImage(profile, form, screen) || declared.has(key(c)) || wholeBroken.has(screen)) continue;
      out.push({ ...c, reason: why.get(key(c)) ?? null });
    }
  }
  return out;
}

/**
 * Boot failures cut by the watchdog (run 50951616936, job 157294027608, desktop b8). When a viewport's page does not
 * boot, f1-game's layout-audit logs "<viewport>: BOOT FAILED — <error>" and records each of that viewport's cells as
 * plain "boot failed": the manifest keeps no cause. When the cause was the archive watchdog (the hook's cell budget or
 * the job deadline cut the boot's waitForFunction), those cells are watchdog cuts like any other, but "boot failed"
 * does not match carry_forward.reasons, so one desktop batch failed the whole snapshot. `bootWatch()` reads each
 * gallery run's stdout and `label(manifest)` gives such cells "watchdog: <step> (...) (boot failed)", so carry treats
 * them as it treats every other watchdog cut. A boot that failed for any other reason (a page error, no __apex within
 * f1-game's own timeout) keeps "boot failed" and still fails the job.
 */
const BOOT_FAILED_RE = /^(\S+?)(?:~\S+)?: BOOT FAILED — (.*)$/;

/** The skip reason for a viewport's cells whose boot failed with `error`, or null when it was not a watchdog cut. */
export function bootSkipReason(error) {
  const e = String(error || "").trim();
  return /^watchdog: /.test(e) ? `${e} (boot failed)` : null;
}

/** One gallery run's boot failures: feed it the run's stdout lines, then label its manifest. */
export function bootWatch() {
  const why = new Map();   // viewport -> its boot error (first line, as layout-audit logs it)
  return {
    why,
    line(l) {
      const m = BOOT_FAILED_RE.exec(String(l).trim());
      if (m) why.set(m[1], m[2]);
    },
    /** The manifest with each "boot failed" cell of a watchdog-cut viewport relabelled (in place; returned). */
    label(manifest) {
      for (const c of (manifest && manifest.cells) || []) {
        if (c.skipped !== "boot failed" || !why.has(c.viewport)) continue;
        const r = bootSkipReason(why.get(c.viewport));
        if (r) c.skipped = r;
      }
      return manifest;
    },
  };
}
