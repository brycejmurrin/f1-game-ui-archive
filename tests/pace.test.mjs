// Pacing of automatic captures (#88): a deploy or scheduled run shoots only when config/capture.json
// pace.min_hours have passed since the last capture STARTED shooting, published or refused.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { decideCaptureSkip } from "../scripts/capture/detect-ui-changes.mjs";
import { decidePace, shootStart, paceFacts } from "../scripts/capture/pace.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (f) => fs.readFileSync(path.join(ROOT, f), "utf8");
const NOW = Date.parse("2026-12-31T12:00:00Z"), MIN = 60e3;
const at = (min) => new Date(NOW - min * MIN).toISOString();
const auto = (o = {}) => ({ event: "repository_dispatch", minHours: 2, now: NOW, last: null, manual: null, ...o });

test("too soon: an automatic run within the interval is held back, and says until when", () => {
  for (const event of ["repository_dispatch", "schedule"]) {
    const d = decidePace(auto({ event, last: { run_id: 7, at: at(50) } }));
    assert.equal(d.too_soon, true, event);
    assert.match(d.reason, /run 7 started shooting 50 min ago/);
    assert.match(d.reason, /2026-12-31T13:10:00/);
  }
});

test("long enough: at or past the interval it captures", () => {
  assert.equal(decidePace(auto({ last: { run_id: 7, at: at(119) } })).too_soon, true);
  assert.equal(decidePace(auto({ last: { run_id: 7, at: at(120) } })).too_soon, false);
  assert.equal(decidePace(auto({ last: { run_id: 7, at: at(300) } })).too_soon, false);
});

test("no earlier capture: it captures; an interval of 0 turns pacing off", () => {
  assert.equal(decidePace(auto()).too_soon, false);
  assert.equal(decidePace(auto({ minHours: 0, last: { run_id: 7, at: at(1) } })).too_soon, false);
});

test("forced: a manual run is never held back, nor is a person's re-run of an automatic one", () => {
  const last = { run_id: 7, at: at(1) };
  assert.equal(decidePace(auto({ event: "workflow_dispatch", last })).too_soon, false);
  assert.equal(decidePace(auto({ attempt: 2, last })).too_soon, false);
});

test("an automatic run yields to a waiting manual one: queueing behind it would replace it in capture-ui", () => {
  const d = decidePace(auto({ manual: { run_id: 9 } }));
  assert.equal(d.too_soon, true);
  assert.match(d.reason, /manual run 9/);
});

test("forced: a run started by hand does not step aside for a newer deploy run, which pacing would end", () => {
  const newer = [{ id: 11, run_number: 11, status: "in_progress", event: "repository_dispatch" }];
  const me = { id: 10, run_number: 10 };
  assert.equal(decideCaptureSkip(newer, { ...me, event: "workflow_dispatch", attempt: "1" }).skip, false);
  assert.equal(decideCaptureSkip(newer, { ...me, event: "repository_dispatch", attempt: "2" }).skip, false);
  assert.equal(decideCaptureSkip(newer, { ...me, event: "repository_dispatch", attempt: "1" }).skip, true);
});

const job = (o) => ({ name: "Capture UI screenshots at the deployed SHA (#5) / Shoot landscape b1", status: "completed", conclusion: "success", runner_id: 5, started_at: at(30), ...o });

test("shootStart: the first shoot job that got a runner; refused captures count, queued and skipped jobs do not", () => {
  assert.equal(shootStart([job({ started_at: at(20) }), job({ started_at: at(30), conclusion: "failure" })]), at(30));
  assert.equal(shootStart([job({ name: "Shoot desktop b2", status: "in_progress", conclusion: null })]), at(30));
  assert.equal(shootStart([
    job({ status: "queued", conclusion: null, runner_id: 0 }),
    job({ conclusion: "skipped", runner_id: 0 }),
    job({ conclusion: "cancelled", runner_id: 0 }),
    job({ name: "Capture UI screenshots at the deployed SHA (#5) / Gate (newer deploy queued?)" }),
    job({ name: "Compare live f1-game deploy with last archived snapshot" }),
  ]), null);
});

const GATE = "Capture UI screenshots at the deployed SHA (#5) / Gate (newer deploy queued?)";

test("paceFacts: newest shoot start over both workflows and every job page; self and old runs are not read", async () => {
  const seen = [];
  const run = (id, o = {}) => ({ id, event: "repository_dispatch", status: "completed", created_at: at(100), updated_at: at(10), ...o });
  const page1 = Array.from({ length: 100 }, () => job({ status: "queued", conclusion: null, runner_id: 0 }));
  const gh = async (u) => {
    seen.push(u);
    if (/detect-ui-changes\.yml\/runs/.test(u)) return { workflow_runs: [
      run(1), run(2, { status: "in_progress", updated_at: at(200) }), run(3), run(4, { updated_at: at(130) }),
      run(5, { event: "workflow_dispatch", status: "queued" }), run(6, { event: "workflow_dispatch" }),
      run(9, { event: "workflow_dispatch", status: "in_progress" }),
    ] };
    if (/capture-snapshot\.yml\/runs/.test(u)) return { workflow_runs: [run(8, { event: "workflow_dispatch" })] };
    if (/runs\/2\/jobs.*[?&]page=1/.test(u)) return { total_count: 101, jobs: page1 };
    if (/runs\/2\/jobs.*[?&]page=2/.test(u)) return { total_count: 101, jobs: [job({ started_at: at(90) })] };
    if (/runs\/3\/jobs/.test(u)) return { total_count: 1, jobs: [job({ started_at: at(95) })] };
    if (/runs\/8\/jobs/.test(u)) return { total_count: 1, jobs: [job({ name: "Shoot desktop b1", started_at: at(40) })] };
    if (/runs\/5\/jobs/.test(u)) return { total_count: 1, jobs: [job({ name: GATE, status: "pending", conclusion: null, runner_id: 0 })] };
    // still in detect: it may never capture, so it holds nobody back
    if (/runs\/[69]\/jobs/.test(u)) return { total_count: 0, jobs: [] };
    throw new Error("unexpected " + u);
  };
  const f = await paceFacts(gh, "o/r", { selfId: 1, minHours: 2, now: NOW });
  assert.deepEqual(f.last, { run_id: 8, at: at(40) });
  assert.deepEqual(f.manual, { run_id: 5 });
  assert.ok(!seen.some((u) => /runs\/(1|4)\/jobs/.test(u)));
});

test("workflows: detect ends a paced run after updating the rolling issue, the gate asks again, and the interval is configured", () => {
  assert.equal(JSON.parse(read("config/capture.json")).pace.min_hours, 2);
  const det = read(".github/workflows/detect-ui-changes.yml"), cap = read(".github/workflows/capture-snapshot.yml");
  assert.match(det, /too_soon: \$\{\{ steps\.pace\.outputs\.too_soon \}\}/);
  assert.ok(det.indexOf("--issue detect-result.json") < det.indexOf("--pace"), "the issue is updated first");
  assert.match(det, /needs\.detect\.outputs\.too_soon != 'true'/);
  assert.match(cap, /id: pace\n[\s\S]*?--pace/);
  // already archived (redeploy, no shooting) comes before the pace check
  assert.match(cap, /already=true[\s\S]*?elif \[ "\$TOO_SOON" = true \]; then\n\s+skip=true reason="\$PACE_REASON"/);
  assert.match(cap, /max-parallel: 20\n/);
});
