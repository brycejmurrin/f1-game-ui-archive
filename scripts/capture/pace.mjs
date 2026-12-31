// Pacing of automatic captures (#88). A full capture is ~110 jobs, and every UI deploy of f1-game
// started one: on 2026-12-31 they ran nearly back to back and f1-game's own CI waited 40+ min for
// runners. So a run from a deploy (repository_dispatch) or the schedule shoots only when
// config/capture.json pace.min_hours have passed since the last capture STARTED shooting, whether
// that one was published or refused. Nothing is lost: the rolling issue already names the newest
// SHA, and the next deploy or scheduled run after the interval captures it.
//
// Asked twice (detect-ui-changes.mjs --pace): in the `detect` job, so a paced run never queues in
// `capture-ui`, and in the gate, because a capture may have started while this run waited there.
const HOUR = 3600e3;
const AUTOMATIC = new Set(["repository_dispatch", "schedule"]);
const ms = (t) => Date.parse(t);

/** Started by a deploy or the schedule, and not re-run by hand. Only such runs are paced or step aside for others. */
export const isAutomatic = ({ event, attempt }) => AUTOMATIC.has(event) && !(Number(attempt) > 1);

/**
 * Pure. last: { run_id, at } | null (newest shoot start of another run); manual: { run_id } | null
 * (a manual run waiting for `capture-ui`); attempt: this run's attempt (above 1 = somebody re-ran it).
 */
export function decidePace({ event, attempt = 1, minHours, last, manual, now }) {
  const go = (reason) => ({ too_soon: false, reason });
  if (!isAutomatic({ event, attempt })) return go("started by hand: not paced");
  if (!(minHours > 0)) return go("pacing is off (pace.min_hours)");
  // GitHub keeps only the newest pending run of `capture-ui`: queueing now would cancel the manual one.
  if (manual) return { too_soon: true, reason: `manual run ${manual.run_id} is waiting to capture; not queueing over it` };
  if (!last) return go(`no capture started shooting in the last ${minHours} h`);
  const next = ms(last.at) + minHours * HOUR;
  const said = `run ${last.run_id} started shooting ${Math.floor((now - ms(last.at)) / 60e3)} min ago`;
  if (now >= next) return go(said);
  return { too_soon: true, reason: `${said}; automatic captures start at least ${minHours} h apart, so the next may start from ${new Date(next).toISOString()}` };
}

/** Pure: when a run's first shoot job got a runner (ISO), or null. A queued job's started_at is only its creation time. */
export function shootStart(jobs) {
  const t = (jobs || [])
    .filter((j) => /(^|\/ )Shoot /.test(j.name || "") && j.runner_id && j.conclusion !== "skipped")
    .filter((j) => j.status === "in_progress" || j.status === "completed")
    .map((j) => j.started_at).filter((s) => Number.isFinite(ms(s)));
  return t.length ? t.reduce((a, b) => (ms(b) < ms(a) ? b : a)) : null;
}

/** Pure: the capture's gate job exists but has not started: the run waits in `capture-ui` (seen as "pending", run 52965265974). */
const waiting = (jobs) => jobs.some((j) => /^Capture UI.* \/ Gate /.test(j.name || "") && !["in_progress", "completed"].includes(j.status));

/** Reads the two facts from the Actions API. Runs that ended before the interval cannot matter and are not read. */
export async function paceFacts(gh, repo, { selfId, minHours, now }) {
  const base = `/repos/${repo}/actions/`;
  const lists = await Promise.all(["detect-ui-changes.yml", "capture-snapshot.yml"]
    .map((wf) => gh(`${base}workflows/${wf}/runs?per_page=50`)));
  const runs = lists.flatMap((l) => l.workflow_runs || [])
    .filter((r) => Number(r.id) !== Number(selfId))
    .filter((r) => r.status !== "completed" || now - ms(r.updated_at) < minHours * HOUR);
  let last = null, manual = null;
  for (const r of runs) {
    const jobs = [];
    for (let page = 1, total = 1; jobs.length < total && page <= 5; page++) {
      const d = await gh(`${base}runs/${r.id}/jobs?per_page=100&page=${page}`);
      if (!d.jobs?.length) break;
      jobs.push(...d.jobs);
      total = d.total_count;
    }
    if (r.event === "workflow_dispatch" && waiting(jobs)) manual = { run_id: r.id };
    const at = shootStart(jobs);
    if (at && (!last || ms(at) > ms(last.at))) last = { run_id: r.id, at };
  }
  return { last, manual };
}
