// watchdog.mjs — hard per-cell and per-job time limits for a capture (#77; run 50592754504).
//
// Every readiness wait, recipe timeout and screenshot has its own budget, but nothing bounded a
// CELL or the JOB as a whole: run 50592754504's desktop b5 heavy lane shot photostudio, garage,
// garageteam and garagewheels at 2-3.5x their usual seconds, and GitHub cancelled the job 73 s
// into cameratuner (the live-race screen, which the gallery runs last). A cancelled job uploads
// nothing and says nothing. Two limits now hold whatever the page does:
//
//   cell watchdog (hook.mjs, inside layout-audit): a cell starts at the screen reset (ui-reset's
//     resetOverlays, or the live-race closeRaceLayers) and may take its budget
//       (open_timeout_ms || watchdog.open_ms) + max_ms + watchdog.margin_ms   (all x the retry scale)
//     Every page call the hook wraps (evaluate, click, selectOption, waitFor*, screenshot, and the
//     readiness steps: facts, reveal/settle/present/freeze, stability shots) races the cell's
//     deadline. On expiry the call rejects with "watchdog: <step> (...)", which layout-audit records
//     as the cell's skip reason, so the retry pass shoots it again alone in a fresh browser. A call
//     the hook does not wrap (a locator, a keyboard press) is caught by the backstop: `grace_ms`
//     after the deadline, a cell that has neither shot nor ended closes its page, so the stuck call
//     rejects and the page's later cells skip at once (the retry pass reopens them). After an
//     expiry the next cell first checks that the page still answers (`probe_ms`); a page that does
//     not is closed the same way rather than costing every later cell a full budget.
//     A cell that runs longer than `heartbeat_ms` prints the step it is in, every heartbeat_ms, so a
//     slow cell is never a silent one.
//   job deadline (capture.mjs --deadline, from the workflow's job clock): no cell starts after it
//     (skipped "watchdog: job deadline"), no heavy viewport, retry pass or HUD retry starts after it,
//     and a gallery still running `kill_grace_ms` past it is killed. capture.json is then written and
//     the capture exits 6 (partial): the job fails loudly with its partial part uploaded, instead of
//     being cancelled with nothing.

/** The `watchdog` block of config/capture.json, with defaults. */
export const WATCHDOG_DEFAULTS = Object.freeze({
  enabled: true, open_ms: 120000, margin_ms: 120000, grace_ms: 30000, probe_ms: 10000, heartbeat_ms: 60000, kill_grace_ms: 60000,
  step_slack_ms: 60000, max_step_slack_ms: 300000,
});

export function watchdogConfig(c) {
  const o = { ...WATCHDOG_DEFAULTS };
  for (const [k, v] of Object.entries(c || {})) if (!k.startsWith("_")) o[k] = v;
  return o;
}

/** A cell's budget in ms: the screen's open budget (its readiness open_timeout_ms floor, else open_ms), its
 *  readiness max_ms and the margin. `spec` is readinessFor(...) (already scaled) or null; `scale` is the retry
 *  pass's wait scale (applies to open_ms and margin_ms; spec values are scaled by readinessFor). */
export function cellBudgetMs(wd, spec, scale = 1) {
  const open = spec?.open_timeout_ms > 0 ? spec.open_timeout_ms : wd.open_ms * scale;
  // a screen whose readiness steps get more slack (stepSlackMs) gets the extra in its cell budget too
  const extra = Math.max(0, stepSlackMs(wd, spec, scale) - (wd.step_slack_ms ?? 0) * scale);
  return Math.round(open + (spec?.max_ms ?? 0) + wd.margin_ms * scale + extra);
}

/** How long a readiness step may outlast what is left of the screen's max_ms (or its own cap) before the watchdog
 *  cuts it ("no answer in Ns"): the screen's readiness `step_slack_ms` override, else watchdog.step_slack_ms, never
 *  more than watchdog.max_step_slack_ms; times the retry pass's wait scale. Run 50954606673 (desktop b1) and archive-61:
 *  desktop garagelivery-* reveal + awaitPresent takes ~145 s even shot alone, past garage*'s 60 s max_ms + 60 s slack,
 *  so new screens were cut every run with no previous image to carry. The job deadline still cuts any step
 *  (createWatchdog: the step's limit is min(cell deadline, job deadline)). */
export function stepSlackMs(wd, spec, scale = 1) {
  const own = spec?.step_slack_ms > 0 ? spec.step_slack_ms : (wd?.step_slack_ms ?? 0);
  const cap = wd?.max_step_slack_ms > 0 ? wd.max_step_slack_ms : Infinity;
  return Math.round(Math.min(own, cap) * scale);
}

export class WatchdogError extends Error {
  constructor(message, info = {}) { super(message); this.name = "WatchdogError"; this.watchdog = info; }
}

export const isWatchdog = (e) => e instanceof WatchdogError || /^watchdog: /.test(String(e?.message || ""));

/** Short label for a page call: `click(#mb-garage)`, `evaluate(fn resetOverlays)`. */
export function stepLabel(method, target) {
  const head = (src) => String(src).replace(/\s+/g, " ").slice(0, 60);
  // an anonymous function (a recipe's own `page.evaluate(() => ...)`) is named by its source
  const what = typeof target === "string" ? head(target)
    : typeof target === "function" ? (target.name ? `fn ${target.name}` : head(target)) : "";
  return `${method}(${what})`;
}

/**
 * One page's cell watchdog. Pure timing logic; the page is reached only through `close()` and `probe()`.
 *   budgetFor(screen|null) -> ms        deadlineAt: epoch ms of the job deadline, or null
 *   close(why) -> Promise               closes the page (backstop / unresponsive page)
 *   probe(ms) -> Promise<boolean>       does the page still answer within ms?
 *   label() -> string                   which page, for the log (e.g. "1280x800")
 */
export function createWatchdog({ budgetFor, deadlineAt = null, cfg = WATCHDOG_DEFAULTS, close = async () => {}, probe = async () => true,
  label = () => "", log = (m) => console.error(m), now = Date.now, setTimer = setTimeout, clearTimer = clearTimeout } = {}) {
  let cell = null;          // { n, start, screen, step, done, expired, timer, beat }
  let n = 0, dead = null, pendingProbe = false;
  const sec = (ms) => Math.round(ms / 1000);
  const name = () => `${cell?.screen ?? "(opening)"}${label() ? ` ${label()}` : ""}`;
  const cellDeadline = () => (cell ? cell.start + budgetFor(cell.screen) : Infinity);
  const deadline = () => Math.min(cellDeadline(), deadlineAt ?? Infinity);
  const unref = (t) => { try { t?.unref?.(); } catch { /* fake timers */ } return t; };
  const disarm = () => {
    if (!cell) return;
    if (cell.timer) clearTimer(cell.timer);
    if (cell.beat) clearTimer(cell.beat);
    cell.timer = cell.beat = null;
  };
  const arm = () => {
    if (!cell || cell.done) return;
    if (cell.timer) clearTimer(cell.timer);
    const at = deadline();
    if (!Number.isFinite(at)) return;
    const c = cell;
    cell.timer = unref(setTimer(() => backstop(c), Math.max(0, at - now()) + cfg.grace_ms));
  };
  const heartbeat = () => {
    if (!cell || !(cfg.heartbeat_ms > 0)) return;
    const c = cell;
    cell.beat = unref(setTimer(function beat() {
      if (cell !== c || c.done) return;
      log(`archive hook: watchdog: ${name()} still in ${c.step} (${sec(now() - c.start)}s of ${sec(cellDeadline() - c.start)}s)`);
      c.beat = unref(setTimer(beat, cfg.heartbeat_ms));
    }, cfg.heartbeat_ms));
  };
  async function backstop(c) {
    if (cell !== c || c.done || dead) return;
    const why = `${name()} stuck in ${c.step} ${sec(cfg.grace_ms)}s past its ${c.expired ? "expiry" : "deadline"}`;
    log(`archive hook: watchdog: ${why}: closing the page (its later cells skip; the retry pass reopens them)`);
    c.expired ??= { step: c.step, at: now() };
    await kill(why);
  }
  async function kill(why) {
    dead = why;
    disarm();
    try { await close(why); } catch (e) { log(`archive hook: watchdog: page close failed: ${String(e?.message || e).split("\n")[0]}`); }
  }
  // jobBound: the step's limit was the job deadline (run() decides when it arms the limit). Re-deriving it from now()
  // at expiry raced the timer: setTimeout may fire a millisecond before Date.now() reaches deadlineAt, and a job
  // deadline cut was then reported as "cell over its budget" (main run 50675208476, tests/watchdog.test.mjs).
  const jobBound = () => deadlineAt != null && deadlineAt <= cellDeadline();
  const expire = (step, job = jobBound() && now() >= deadlineAt) => {
    const t = now();
    if (cell && !cell.expired) cell.expired = { step, at: t };
    if (cell) pendingProbe = true;
    const msg = job ? `watchdog: ${step} (job deadline)`
      : `watchdog: ${step} (cell over its ${sec(cellDeadline() - (cell?.start ?? t))}s budget)`;
    log(`archive hook: ${msg}: ${name()} after ${sec(t - (cell?.start ?? t))}s`);
    return new WatchdogError(msg, { step, screen: cell?.screen ?? null, job });
  };

  const api = {
    get cell() { return cell; },
    get dead() { return dead; },
    deadline,
    /** A new cell (screen reset). Throws when the job deadline has passed or the page was closed. */
    async start() {
      disarm();
      if (dead) { cell = null; throw new WatchdogError(`watchdog: page closed (${dead})`, { step: "cell start", dead: true }); }
      if (pendingProbe) {
        pendingProbe = false;
        let ok = false;
        try { ok = await probe(cfg.probe_ms); } catch { ok = false; }
        if (!ok) {
          const why = `page did not answer in ${sec(cfg.probe_ms)}s after a watchdog expiry`;
          log(`archive hook: watchdog: ${why}: closing it`);
          await kill(why);
          cell = null;
          throw new WatchdogError(`watchdog: page closed (${why})`, { step: "cell start", dead: true });
        }
      }
      cell = { n: ++n, start: now(), screen: null, step: "cell start", done: false, expired: null, timer: null, beat: null };
      if (deadlineAt != null && now() >= deadlineAt) {
        const e = expire("cell start");
        pendingProbe = false;
        cell.done = true;
        throw e;
      }
      arm();
      heartbeat();
    },
    /** The cell's screen is known (its open() began): its own budget applies from the cell start. */
    screen(id) {
      if (!cell || cell.screen) return;
      cell.screen = id;
      arm();
    },
    /** The cell shot (or ended): the backstop and heartbeat stop. */
    finish() {
      if (!cell) return;
      cell.done = true;
      disarm();
    },
    /** The page closed: nothing more to watch. */
    closed() { disarm(); cell = null; },
    /** Run one step of the cell against its deadline. fn: () => Promise. */
    async run(step, fn) {
      if (dead) throw new WatchdogError(`watchdog: page closed (${dead})`, { step, dead: true });
      if (cell && !cell.done) cell.step = step;
      const at = deadline();
      if (!Number.isFinite(at)) return fn();
      const job = jobBound();   // which deadline `at` is, fixed now: the label must not depend on when the timer fires
      if (now() >= at) throw expire(step, job);
      let timer = null;
      // not unref'd: someone awaits this step, so its limit must fire even when nothing else keeps the loop alive
      const limit = new Promise((_, rej) => { timer = setTimer(() => rej(expire(step, job)), Math.max(0, at - now())); });
      const work = Promise.resolve().then(fn);
      work.catch(() => {});   // a step abandoned at expiry may still reject later
      try { return await Promise.race([work, limit]); } finally { clearTimer(timer); }
    },
  };
  return api;
}

/** Race `promise` against `ms`: rejects with WatchdogError("watchdog: <step> (no answer in Ns)"). ms <= 0 or
 *  non-finite: the promise as it is. For in-page awaits that must not outlive their own budget. */
export function withTimeout(step, ms, promise, { setTimer = setTimeout, clearTimer = clearTimeout } = {}) {
  const p = Promise.resolve(promise);
  if (!(ms > 0) || !Number.isFinite(ms)) return p;
  let t = null;
  p.catch(() => {});
  const limit = new Promise((_, rej) => {
    t = setTimer(() => rej(new WatchdogError(`watchdog: ${step} (no answer in ${Math.round(ms / 1000)}s)`, { step })), ms);
  });
  return Promise.race([p, limit]).finally(() => clearTimer(t));
}
