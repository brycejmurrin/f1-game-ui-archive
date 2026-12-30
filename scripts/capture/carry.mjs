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
// (max_cells, max_pct of the run's cells).
//
// A catalog cell that timed out, and timed out again in the retry pass (carry_forward.timeout_reasons: a Playwright
// "Timeout Nms exceeded", the readiness wait), is carried the same way since 2026-12-30: one such cell used to fail its
// job, which also threw away that job's watchdog cuts, and the archive stayed on one snapshot for a week. So that a
// really broken screen cannot hide behind this, publish.py counts how many snapshots in a row each cell was carried or
// missing, and the health check names it from report_after on. Anything else still skipped ("boot failed",
// "not in manifest", "recipe broken", a failed HUD run) keeps the old behaviour: the job fails, nothing is published.

/** config/capture.json carry_forward with defaults; { enabled: false } when absent. */
export function carryConfig(cfg) {
  const c = (cfg && cfg.carry_forward) || {};
  return {
    enabled: c.enabled === true,
    reasons: (c.reasons || ["^watchdog: "]).map((r) => new RegExp(r)),
    timeouts: (c.timeout_reasons || []).map((r) => new RegExp(r)),
    max_cells: Number.isFinite(c.max_cells) ? c.max_cells : 20,
    max_pct: Number.isFinite(c.max_pct) ? c.max_pct : 2,
  };
}

/** May this skip be carried forward (a watchdog cut, not a broken screen)? */
export function carryable(skip, cc) {
  return cc.reasons.some((re) => re.test(String(skip && skip.reason)));
}

/** A timeout that is not a watchdog cut (carry_forward.timeout_reasons). Only for catalog cells left after the retry. */
export function timedOut(skip, cc) {
  return (cc.timeouts || []).some((re) => re.test(String(skip && skip.reason)));
}

/**
 * All or nothing: when every remaining skip is a watchdog cut or a timeout, none is a failed HUD run (hudExit 0) and
 * there are at most cc.max_cells of them, they become `stale` and `skipped` is empty; otherwise
 * nothing moves and the capture fails as before.
 * @returns {{ stale: object[], skipped: object[], why: string|null }} why: when skips stay skipped
 */
export function splitCarry(skipped, cc, { hudExit = 0 } = {}) {
  const keep = (why) => ({ stale: [], skipped, why });
  if (!skipped.length) return { stale: [], skipped, why: null };
  if (!cc.enabled) return keep("carry_forward is off");
  if (hudExit !== 0) return keep(`hud-mock exit ${hudExit}`);
  const hard = skipped.filter((s) => !carryable(s, cc) && !timedOut(s, cc));
  if (hard.length) return keep(`${hard.length} skip(s) are not watchdog cuts or timeouts`);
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
 * skips; when they are carried they leave `recipeErrors` (extra_screens.errors) for `stale`. A recipe cell that
 * plainly timed out stays an error, as before: it never failed a capture and is listed in not_captured.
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

/**
 * One layout-audit run's stdout, for the cells its manifest cannot account for. `line(l)` reads each stdout line,
 * `label(manifest)` relabels watchdog-cut boots (above), and `missing(screen, viewport)` is the skip reason of a
 * cell the run's manifest does not list.
 * Run 50954606673, job 157304517790 (Shoot desktop b1): the retry pass's layout-audit was still running at the job
 * deadline, so the watchdog's backstop (capture.mjs runNode killAt) killed it before it wrote manifest.json. Every
 * retried cell then became "not in manifest", replacing its watchdog reason (garage even shot, then lost), and
 * "3 skip(s) are not watchdog cuts" failed the batch. When the run was killed at the job deadline (`killed()`),
 * a cell its manifest does not list was cut by that kill: its reason is the watchdog skip the run logged for it, or
 * "watchdog: job deadline (layout-audit killed before writing its manifest)". A run that ended on its own keeps
 * "not in manifest" (a real contract or tool failure, never carried).
 */
const SKIP_LINE_RE = /^(\S+)\s+(\S+)\s+SKIPPED: (.*)$/;
export const KILLED_REASON = "watchdog: job deadline (layout-audit killed before writing its manifest)";

export function bootWatch() {
  const why = new Map();    // viewport -> its boot error (first line, as layout-audit logs it)
  const skips = new Map();  // "screen\0viewport" -> the SKIPPED reason the run logged
  let killed = false;
  const relabel = (reason, viewport) => (reason === "boot failed" && why.has(viewport) && bootSkipReason(why.get(viewport))) || reason;
  return {
    why,
    line(l) {
      const t = String(l).trim();
      const m = BOOT_FAILED_RE.exec(t);
      if (m) { why.set(m[1], m[2]); return; }
      const k = SKIP_LINE_RE.exec(t);
      if (k) skips.set(`${k[1]}\0${k[2]}`, k[3]);
    },
    /** The run was killed at the job deadline (runNode onKill). */
    kill() { killed = true; },
    killed: () => killed,
    /** The manifest with each "boot failed" cell of a watchdog-cut viewport relabelled (in place; returned). */
    label(manifest) {
      for (const c of (manifest && manifest.cells) || []) {
        if (c.skipped === "boot failed") c.skipped = relabel(c.skipped, c.viewport);
      }
      return manifest;
    },
    /** Skip reason of a cell the run's manifest does not list (normalise). */
    missing(screen, viewport) {
      if (!killed) return "not in manifest";
      const r = relabel(skips.get(`${screen}\0${viewport}`), viewport);
      return r && /^watchdog: /.test(r) ? r : KILLED_REASON;
    },
  };
}
