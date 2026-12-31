// node --test tests/*.test.mjs — the shoot job's capture deadline (scripts/capture/job-clock.mjs).
// Run 50920408392 (snapshot 2026-12-21-03c4599ab7): "Shoot portrait b4" (job 157187976875) spent 7.5 min in "Install
// f1-game dependencies and Chromium" (slow apt downloads from azure.archive.ubuntu.com), and the deadline counted from
// the job's first step, so capture started with "job deadline 2026-12-21T23:14:20Z (287s from now)" against a planned
// 400 s (batches.json est_seconds), its light-theme heavy lane never started and 17 cells were carried stale.
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { captureDeadline, RESERVE_S } from "../scripts/capture/job-clock.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const WF = fs.readFileSync(path.join(ROOT, ".github/workflows/capture-snapshot.yml"), "utf8");
const CFG = JSON.parse(fs.readFileSync(path.join(ROOT, "config/capture.json"), "utf8"));
const env = (k) => Number(new RegExp(`^ {2}${k}: (\\d+)$`, "m").exec(WF)[1]);
const SHOOT = env("SHOOT_TIMEOUT"), SETUP = env("SETUP_TIMEOUT");
const iso = (s) => Date.parse(s) / 1000;

// The job's real clock (job log of 157187976875): JOB_T0 from "Start the job clock", the Capture step's start.
const B4 = { jobT0: 1797894110, capture: iso("2026-12-21T23:09:31Z"), est: 400, oldDeadline: iso("2026-12-21T23:14:20Z") };
// The other shoot jobs' setup (Start the job clock -> Capture, run 50920408392's jobs API): 42 took 23-69 s;
// landscape b5 and b1 were slow too (254 s, 328 s), portrait b4 the slowest (460 s).
const SETUP_S = { "portrait b4": 460, "landscape b1": 328, "landscape b5": 254, "desktop b4": 56, "portrait b1": 48, "ipadlandscape b1": 23 };

test("run 50920408392 portrait b4: the old job-relative deadline left 287 s for a 400 s plan", () => {
  assert.equal(B4.jobT0 + SHOOT * 60 - RESERVE_S, B4.oldDeadline, "the old formula reproduces the logged deadline");
  assert.ok(B4.oldDeadline - B4.capture < B4.est, "less than the planned seconds");
});

test("captureDeadline: the capture's own budget from Capture's start; slow setup no longer eats it", () => {
  const r = captureDeadline({ jobT0: B4.jobT0, now: B4.capture, shootMin: SHOOT, setupMin: SETUP });
  assert.equal(r.setupS, 461);
  assert.equal(r.bound, "capture");
  assert.equal(r.short, false);
  assert.equal(r.budgetS, SHOOT * 60 - RESERVE_S, "750 s, as a job with a fast setup got");
  assert.ok(r.budgetS >= B4.est, "covers the plan");
  assert.equal(r.deadline, iso("2026-12-21T23:22:01Z"));
  // every job of the run gets the same capture budget, whatever its setup took
  for (const [job, s] of Object.entries(SETUP_S)) {
    const x = captureDeadline({ jobT0: 1000, now: 1000 + s, shootMin: SHOOT, setupMin: SETUP });
    assert.equal(x.budgetS, SHOOT * 60 - RESERVE_S, job);
    assert.ok(x.deadline + RESERVE_S <= 1000 + (SHOOT + SETUP) * 60, `${job}: ends before the job timeout less the reserve`);
  }
});

test("captureDeadline: a setup over its allowance is bounded by the job timeout (overall run time stays bounded)", () => {
  const jobT0 = 1000, over = SETUP * 60 + 120;
  const r = captureDeadline({ jobT0, now: jobT0 + over, shootMin: SHOOT, setupMin: SETUP });
  assert.equal(r.bound, "job");
  assert.equal(r.short, true);
  assert.equal(r.deadline, jobT0 + (SHOOT + SETUP) * 60 - RESERVE_S);
  assert.equal(r.budgetS, SHOOT * 60 - RESERVE_S - 120);
  // setup past the whole job: the deadline is already past (capture.mjs then starts no cell: a loud partial)
  const late = captureDeadline({ jobT0, now: jobT0 + (SHOOT + SETUP) * 60, shootMin: SHOOT, setupMin: SETUP });
  assert.ok(late.budgetS < 0);
  assert.throws(() => captureDeadline({ jobT0: NaN, now: 1, shootMin: SHOOT, setupMin: SETUP }), /JOB_T0|jobT0/);
  assert.throws(() => captureDeadline({ jobT0: 1, now: 1, shootMin: 2, setupMin: SETUP }), /leaves nothing/);
});

test("job-clock.mjs CLI: prints the deadline; warns when setup overran its allowance; fails on a missing clock", () => {
  const now = Math.floor(Date.now() / 1000);
  const run = (jobT0, extra = {}) => spawnSync("node", [path.join(ROOT, "scripts/capture/job-clock.mjs")],
    { encoding: "utf8", env: { PATH: process.env.PATH, JOB_T0: String(jobT0), SHOOT_TIMEOUT: String(SHOOT), SETUP_TIMEOUT: String(SETUP), ...extra } });
  const ok = run(now - 461);
  assert.equal(ok.status, 0, ok.stderr);
  const d = Number(ok.stdout.trim());
  assert.ok(Math.abs(d - (now + SHOOT * 60 - RESERVE_S)) <= 2, ok.stdout);
  assert.match(ok.stderr, /job clock: setup took 46\ds \(allowance 600s\); capture budget 750s of 750s/);
  assert.doesNotMatch(ok.stderr, /::warning/);
  const slow = run(now - SETUP * 60 - 120);
  assert.equal(slow.status, 0);
  assert.match(slow.stderr, /::warning title=Slow job setup::setup took 7[12]\ds, over its 600s allowance/);
  const bad = run("", { JOB_T0: "" });
  assert.notEqual(bad.status, 0);
  assert.equal(bad.stdout, "");
});

test("workflow: the shoot job's timeout covers capture + setup; Capture takes its deadline from job-clock.mjs", () => {
  const shoot = WF.slice(WF.indexOf("\n  shoot:"), WF.indexOf("\n  publish:"));
  assert.match(shoot, new RegExp(`^ {4}timeout-minutes: ${SHOOT + SETUP}$`, "m"), "job timeout = SHOOT_TIMEOUT + SETUP_TIMEOUT");
  assert.match(shoot, /run: echo "JOB_T0=\$\(date \+%s\)" >> "\$GITHUB_ENV"/, "the job clock still starts first");
  const cap = shoot.slice(shoot.indexOf("- name: Capture\n"), shoot.indexOf("- name: Record step outcomes"));
  assert.match(cap, /deadline=\$\(node scripts\/capture\/job-clock\.mjs\)\n\s+CAPTURE_DEADLINE=\$deadline node scripts\/capture\/capture\.mjs /);
  assert.doesNotMatch(WF, /JOB_T0 \+ SHOOT_TIMEOUT/, "no job-relative shoot budget left");
  // the step's own timeout is the last resort: past the capture's budget + the gallery kill grace, under SHOOT_TIMEOUT
  const stepMin = Number(/timeout-minutes: (\d+)/.exec(cap)[1]);
  assert.ok(stepMin * 60 >= SHOOT * 60 - RESERVE_S + CFG.watchdog.kill_grace_ms / 1000, "the kill grace fits");
  assert.ok(stepMin < SHOOT, "under SHOOT_TIMEOUT");
  // the planner and the budget guard still cost capture seconds against SHOOT_TIMEOUT alone
  assert.match(WF, /merge\.mjs --out capture --timeout-minutes "\$SHOOT_TIMEOUT"/);
  // no new caches: only ~/.npm (Cacheract)
  assert.deepEqual([...shoot.matchAll(/^\s+path: (.+)$/gm)].map((m) => m[1]).filter((p) => p !== "|"), ["~/.npm"]);
});

// Run the shoot job's own checkout step with a fake git, sleep and clock: `refusals` fetches fail (each taking
// `fetchS` seconds) before one succeeds.
function checkoutStep(refusals, fetchS = 0) {
  const shoot = WF.slice(WF.indexOf("\n  shoot:"), WF.indexOf("\n  publish:"));
  const step = shoot.slice(shoot.indexOf("- name: Check out f1-game at the deployed SHA"));
  const script = /run: \|\n((?: {10}.*\n)+)/.exec(step)[1].replace(/^ {10}/gm, "");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "f1-fetch-"));
  const put = (name, body) => fs.writeFileSync(path.join(dir, name), `#!/bin/bash\n${body}\n`, { mode: 0o755 });
  try {
    fs.writeFileSync(path.join(dir, "now"), "1000");
    fs.writeFileSync(path.join(dir, "tries"), "0");
    const tick = (s) => `echo $(( $(cat "${dir}/now") + ${s} )) > "${dir}/now"`;
    put("date", `cat "${dir}/now"`);
    put("sleep", tick("$1"));
    put("git", `case " $* " in *" fetch "*) ;; *) echo "$*" >> "${dir}/log"; exit 0;; esac
n=$(( $(cat "${dir}/tries") + 1 )); echo $n > "${dir}/tries"; ${tick(fetchS)}
[ $n -gt ${Math.min(refusals, 999)} ] || { echo "The requested URL returned error: 403" >&2; exit 128; }`);
    const r = spawnSync("bash", ["-e", "-c", script], { encoding: "utf8", timeout: 30_000, env: { PATH: `${dir}:${process.env.PATH}`, SHA: "abc123" } });
    const read = (f) => fs.readFileSync(path.join(dir, f), "utf8");
    return { status: r.status, out: r.stdout + r.stderr, tries: Number(read("tries")), took: Number(read("now")) - 1000, checkedOut: /checkout -q FETCH_HEAD/.test(read("log")) };
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}

test("run 52919927330 ipadlandscape b14: three refused fetches of f1-game no longer lose the job (and the capture)", () => {
  const ok = checkoutStep(0);
  assert.deepEqual([ok.status, ok.tries, ok.took, ok.checkedOut], [0, 1, 0, true]);
  const r = checkoutStep(3);
  assert.deepEqual([r.status, r.tries, r.checkedOut], [0, 4, true], r.out);
});

test("a fetch of f1-game that never works gives up after about 4 min, loudly, inside the setup allowance", () => {
  for (const fetchS of [0, 20]) {
    const r = checkoutStep(Infinity, fetchS);
    assert.equal(r.status, 1);
    assert.equal(r.checkedOut, false, "no checkout of a missing FETCH_HEAD");
    assert.match(r.out, /::error title=f1-game fetch failed::no fetch of abc123/);
    assert.ok(r.took >= 240 && r.took < 300 && r.took < SETUP * 60, `${r.took}s`);
  }
});
