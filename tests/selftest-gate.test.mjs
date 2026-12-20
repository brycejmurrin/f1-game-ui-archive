// scripts/ops/selftest-gate.mjs: the slow capture self-test runs only when capture code changed (#77).
import test from "node:test";
import assert from "node:assert/strict";
import { decide, touchesCapture, lastSelftested } from "../scripts/ops/selftest-gate.mjs";

const R = "o/r";
function api(routes) {
  const calls = [];
  const f = async (p) => { calls.push(p); for (const [re, v] of routes) if (re.test(p)) { if (v instanceof Error) throw v; return typeof v === "function" ? v(p) : v; } throw new Error("unexpected " + p); };
  f.calls = calls;
  return f;
}
const run = (id, sha, event = "workflow_dispatch") => ({ id, head_sha: sha, event });
const jobs = (selftest) => ({ jobs: [{ name: "Unit tests (no browser)", conclusion: "success" }, { name: "Capture self-test (real browser, same SHA twice)", conclusion: selftest }] });

test("#77 restructure: the moved files keep their old capture-code status", () => {
  const moved = ["scripts/publish/publish.py", "scripts/publish/publish_gate.py", "scripts/publish/merge.mjs"];
  const notCapture = ["scripts/capture/detect-ui-changes.mjs", "scripts/capture/sync-dom-owners.mjs", "scripts/capture/capture-candidate.mjs",
    "scripts/capture/candidate-safety.mjs", "scripts/capture/capture-request.mjs", "scripts/publish/publish-candidate.mjs"];
  assert.deepEqual(touchesCapture([...moved, ...notCapture, "scripts/capture/hook.mjs"]), [...moved, "scripts/capture/hook.mjs"]);
});

test("capture code: scripts/capture, capture + ui-paths config, test.yml; nothing else", () => {
  assert.deepEqual(touchesCapture(["scripts/ops/install-chromium.sh"]), ["scripts/ops/install-chromium.sh"]);
  assert.deepEqual(touchesCapture(["scripts/capture/capture.mjs", "config/capture.json", "config/ui-paths.json", ".github/workflows/test.yml",
    "scripts/agent/ui-lint.py", "config/other.json", "tests/land.test.mjs", "site/index.html", ".github/workflows/land.yml", "state/shot-times.json"]),
  ["scripts/capture/capture.mjs", "config/capture.json", "config/ui-paths.json", ".github/workflows/test.yml"]);
});

test("PR: by its file list (paged)", async () => {
  const page1 = Array.from({ length: 100 }, (_, i) => ({ filename: `site/x${i}.html` }));
  const yes = await decide({ event: "pull_request", repo: R, pr: 5, api: api([[/files\?per_page=100&page=1$/, page1], [/page=2$/, [{ filename: "scripts/capture/plan.mjs" }]]]) });
  assert.deepEqual([yes.selftest, /plan\.mjs/.test(yes.reason)], [true, true]);
  const no = await decide({ event: "pull_request", repo: R, pr: 5, api: api([[/page=1$/, [{ filename: "README.md" }]]]) });
  assert.equal(no.selftest, false);
});

test("nightly and force always run", async () => {
  assert.equal((await decide({ event: "schedule", api: api([]) })).selftest, true);
  assert.equal((await decide({ event: "workflow_dispatch", force: true, api: api([]) })).selftest, true);
});

test("main: diffs from the last commit whose self-test passed (skipped runs do not count)", async () => {
  const routes = (files) => [
    [/workflows\/test\.yml\/runs/, { workflow_runs: [run(3, "c3"), run(2, "c2", "pull_request"), run(1, "c1", "push")] }],
    [/runs\/3\/jobs/, jobs("skipped")], [/runs\/1\/jobs/, jobs("success")],
    [/compare\/c1\.\.\.c9$/, { files: files.map((filename) => ({ filename })) }],
  ];
  const snap = await decide({ event: "workflow_dispatch", repo: R, sha: "c9", api: api(routes(["site/snapshots/x/meta.json", "state/last-capture.json"])) });
  assert.equal(snap.selftest, false, "a snapshot commit skips it");
  assert.match(snap.reason, /c1/);
  const land = await decide({ event: "push", repo: R, sha: "c9", api: api(routes(["README.md", "scripts/capture/batches.mjs"])) });
  assert.equal(land.selftest, true, "capture code merged since c1 (even if a later tip is what got dispatched)");
  const same = await decide({ event: "workflow_dispatch", repo: R, sha: "c1", api: api(routes([])) });
  assert.equal(same.selftest, false);
});

test("main: no passing self-test found, a huge diff or an API error -> run it", async () => {
  assert.equal((await decide({ event: "push", repo: R, sha: "c9", api: api([[/runs\?/, { workflow_runs: [] }]]) })).selftest, true);
  const big = api([[/runs\?/, { workflow_runs: [run(1, "c1")] }], [/jobs/, jobs("success")], [/compare/, { files: Array.from({ length: 300 }, () => ({ filename: "x" })) }]]);
  assert.equal((await decide({ event: "push", repo: R, sha: "c9", api: big })).selftest, true);
  await assert.rejects(decide({ event: "push", repo: R, sha: "c9", api: api([]) }), "main() turns a throw into selftest=true");
  assert.equal(await lastSelftested({ repo: R, api: api([[/runs\?/, { workflow_runs: [run(1, "c1")] }], [/jobs/, jobs("failure")]]) }), null);
});
