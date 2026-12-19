// node --test tests/  — runs the github-script body of .github/workflows/land-deploy.yml against a
// stubbed GitHub API (no network): which deploy-pages run counts as "deployed".
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

/** The `script: |` block of the workflow, de-indented. */
function workflowScript(file) {
  const lines = fs.readFileSync(path.join(ROOT, file), "utf8").split("\n");
  const at = lines.findIndex((l) => /^\s*script: \|\s*$/.test(l));
  assert.ok(at >= 0, "no script: | block");
  const body = [];
  let indent = null;
  for (const l of lines.slice(at + 1)) {
    if (l.trim() === "") { body.push(""); continue; }
    const n = l.match(/^ */)[0].length;
    indent ??= n;
    if (n < indent) break;
    body.push(l.slice(indent));
  }
  return body.join("\n");
}

const TIP = "t".repeat(40), GOOD = "g".repeat(40);

/** runs: newest first, like the API. Returns what the script dispatched. */
async function runLandDeploy(runs, changedSinceGood) {
  const dispatched = [];
  const github = { rest: {
    repos: {
      getBranch: async () => ({ data: { commit: { sha: TIP } } }),
      compareCommitsWithBasehead: async ({ basehead }) => {
        assert.equal(basehead, `${GOOD}...${TIP}`, "diff base must be the last successful deploy");
        return { data: { files: changedSinceGood.map((filename) => ({ filename })) } };
      },
    },
    actions: {
      listWorkflowRuns: async (q) => {
        const hit = runs.filter((r) => (!q.status || r.conclusion === q.status || r.status === q.status));
        return { data: { workflow_runs: hit.slice(0, q.per_page || 30) } };
      },
      createWorkflowDispatch: async (q) => { dispatched.push(q); },
    },
  } };
  const core = { info() {}, notice() {} };
  const context = { repo: { owner: "o", repo: "r" } };
  const AsyncFunction = (async () => {}).constructor;
  await new AsyncFunction("github", "context", "core", workflowScript(".github/workflows/land-deploy.yml"))(github, context, core);
  return dispatched;
}

const run = (sha, conclusion) => ({ head_sha: sha, status: conclusion ? "completed" : "in_progress", conclusion, html_url: "u" });

test("a FAILED deploy-pages run at the tip is not 'already deployed'", async () => {
  const d = await runLandDeploy([run(TIP, "failure"), run(GOOD, "success")], ["site/index.html"]);
  assert.equal(d.length, 1, "must re-dispatch deploy-pages when the tip's deploy failed");
});

test("a cancelled run at an older SHA is not the diff base", async () => {
  const d = await runLandDeploy([run("c".repeat(40), "cancelled"), run(GOOD, "success")], ["site/history.json"]);
  assert.equal(d.length, 1);
});

test("a successful run at the tip means nothing to do", async () => {
  assert.deepEqual(await runLandDeploy([run(TIP, "success")], []), []);
});

test("a change to a module the site builders import (snapshot_order.py, build-flow-map.py) redeploys", async () => {
  for (const f of ["scripts/snapshot_order.py", "scripts/build-flow-map.py"]) {
    const d = await runLandDeploy([run(GOOD, "success")], [f]);
    assert.equal(d.length, 1, `${f} decides what the live site shows`);
  }
  const wf = fs.readFileSync(path.join(ROOT, ".github/workflows/deploy-pages.yml"), "utf8");
  assert.match(wf, /- "scripts\/snapshot_order\.py"/, "deploy-pages.yml push paths");
  assert.match(wf, /- "scripts\/build-flow-map\.py"/);
});
