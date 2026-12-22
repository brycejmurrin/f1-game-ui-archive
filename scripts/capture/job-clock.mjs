#!/usr/bin/env node
// The shoot job's capture deadline (capture.mjs --deadline / CAPTURE_DEADLINE; watchdog.mjs).
//
// Run 50920408392 (snapshot 2026-12-21-03c4599ab7), job "Shoot portrait b4": the step "Install f1-game dependencies
// and Chromium" took 7.5 min (slow apt mirror; other jobs ~20 s), and the deadline was measured from the job's first
// step (JOB_T0 + SHOOT_TIMEOUT*60 - 150), so capture started with 287 s left. The planned heavy lane (16 light-theme
// cells) never started and pauseinputs bryce was cut: 17 stale cells, 3 under the publish cap.
//
// Now the capture's budget is its own: SHOOT_TIMEOUT minutes less `reserve` seconds, measured from when Capture
// starts, the same quantity batches.mjs plans against (batch.max_timeout_share x SHOOT_TIMEOUT of capture seconds,
// state/shot-times.json) and merge.mjs overBudget checks. Setup gets an allowance of its own, SETUP_TIMEOUT minutes:
// the job's timeout-minutes is SHOOT_TIMEOUT + SETUP_TIMEOUT, and the deadline is never later than the job's end less
// `reserve`, so a setup that overruns even its allowance still ends in a loud partial capture with its part uploaded.
//
//   CAPTURE_DEADLINE=$(node scripts/capture/job-clock.mjs)   (env JOB_T0, SHOOT_TIMEOUT, SETUP_TIMEOUT)
//
// Prints the deadline (epoch seconds) on stdout; the setup time and which bound applies on stderr, with a ::warning
// when setup overran its allowance and the capture gets less than its budget.

/** reserve: seconds kept after the deadline for writing capture.json and uploading the part. */
export const RESERVE_S = 150;

/**
 * jobT0, now: epoch seconds (job start, capture start). shootMin, setupMin: minutes.
 * Returns { deadline, setupS, budgetS (what the capture gets), fullS (its budget), bound: "capture" | "job", short }.
 */
export function captureDeadline({ jobT0, now, shootMin, setupMin, reserve = RESERVE_S }) {
  for (const [k, v] of Object.entries({ jobT0, now, shootMin, setupMin, reserve })) {
    const min = k === "jobT0" || k === "now" ? 1 : 0;  // a clock of 0 is an unset JOB_T0, not 1970
    if (!Number.isFinite(v) || v < min) throw Object.assign(new Error(`job-clock: ${k} must be a number >= ${min}, got ${v}`), { exitCode: 2 });
  }
  if (!(shootMin * 60 > reserve)) throw Object.assign(new Error(`job-clock: SHOOT_TIMEOUT ${shootMin} min leaves nothing after the ${reserve}s reserve`), { exitCode: 2 });
  const fullS = shootMin * 60 - reserve;
  const own = now + fullS;                                  // the capture's own budget, from Capture's start
  const job = jobT0 + (shootMin + setupMin) * 60 - reserve; // the job's timeout-minutes, less the reserve
  const deadline = Math.min(own, job);
  return { deadline, setupS: now - jobT0, budgetS: deadline - now, fullS, bound: own <= job ? "capture" : "job", short: own > job };
}

export function describe(r, setupMin) {
  const lines = [`job clock: setup took ${r.setupS}s (allowance ${setupMin * 60}s); capture budget ${r.budgetS}s of ${r.fullS}s, `
    + `deadline ${new Date(r.deadline * 1000).toISOString()} (${r.bound === "capture" ? "the capture's own budget" : "the job timeout"})`];
  if (r.short) {
    lines.push(`::warning title=Slow job setup::setup took ${r.setupS}s, over its ${setupMin * 60}s allowance (SETUP_TIMEOUT); `
      + `the capture gets ${Math.max(0, r.budgetS)}s of its ${r.fullS}s, so cells may be cut by the job deadline`);
  }
  return lines;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  try {
    const num = (k) => (process.env[k] ?? "").trim() === "" ? NaN : Number(process.env[k]);
    const setupMin = num("SETUP_TIMEOUT");
    const r = captureDeadline({ jobT0: num("JOB_T0"), now: Math.floor(Date.now() / 1000), shootMin: num("SHOOT_TIMEOUT"), setupMin });
    for (const l of describe(r, setupMin)) console.error(l);
    console.log(String(r.deadline));
  } catch (e) {
    console.error(e.message);
    process.exit(e.exitCode || 1);
  }
}
