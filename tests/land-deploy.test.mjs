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

/** runs: deploy-pages runs, newest first, like the API. checkRunsAtTip: Check runs at main's tip.
 *  Returns the deploy-pages dispatches; CI dispatches go to opts.ci. */
async function runLandDeploy(runs, changedSinceGood, { checkRunsAtTip = 1, ci = [] } = {}) {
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
        if (q.workflow_id === "check.yml") {
          assert.equal(q.head_sha, TIP, "CI must be judged at main's tip");
          return { data: { total_count: checkRunsAtTip, workflow_runs: [] } };
        }
        assert.equal(q.workflow_id, "deploy-pages.yml");
        const hit = runs.filter((r) => (!q.status || r.conclusion === q.status || r.status === q.status)
          && (!q.head_sha || r.head_sha === q.head_sha));
        return { data: { workflow_runs: hit.slice(0, q.per_page || 30) } };
      },
      createWorkflowDispatch: async (q) => {
        assert.equal(q.ref, "main");
        (q.workflow_id === "deploy-pages.yml" ? dispatched : ci).push(q.workflow_id);
      },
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

test("a deploy-pages run already queued or running at the tip (a LAND_TOKEN merge's push) is not doubled", async () => {
  assert.deepEqual(await runLandDeploy([run(TIP), run(GOOD, "success")], ["site/index.html"]), []);
});

test("a successful run at the tip means nothing to do", async () => {
  assert.deepEqual(await runLandDeploy([run(TIP, "success")], []), []);
});

test("a tip without a Check run (Land merge, snapshot commit) gets check.yml + test.yml dispatched (#35)", async () => {
  const ci = [];
  await runLandDeploy([run(TIP, "success")], [], { checkRunsAtTip: 0, ci });
  assert.deepEqual(ci, ["check.yml", "test.yml"]);
});

test("a tip that already has a Check run (person's push, or an earlier sweep) is not re-dispatched", async () => {
  const ci = [];
  await runLandDeploy([run(TIP, "success")], [], { checkRunsAtTip: 1, ci });
  assert.deepEqual(ci, []);
});

test("DEPLOY_PATHS covers exactly deploy-pages.yml's push paths, and every local module the site builders import", () => {
  const wf = fs.readFileSync(path.join(ROOT, ".github/workflows/deploy-pages.yml"), "utf8");
  const block = wf.split("\n    paths:\n")[1].split(/\n  \w/)[0];
  const globs = [...block.matchAll(/^\s+- "([^"]+)"$/gm)].map((m) => m[1]);
  const src = workflowScript(".github/workflows/land-deploy.yml");
  const res = eval(src.match(/const DEPLOY_PATHS = (\[[\s\S]*?\]);/)[1]);
  const asRe = (g) => new RegExp("^" + g.replace(/[.]/g, "\\.").replace("/**", "/") + (g.endsWith("/**") ? "" : "$"));
  assert.deepEqual(res.map(String).sort(), globs.map(asRe).map(String).sort());
  for (const builder of ["scripts/site/build-compare-site.py", "scripts/site/build-archive-index.py"]) {
    const py = fs.readFileSync(path.join(ROOT, builder), "utf8");
    for (const [, mod] of py.matchAll(/^\s*(?:from|import) (\w+)/gm)) {
      if (fs.existsSync(path.join(ROOT, "scripts", "site", `${mod}.py`))) {
        assert.ok(globs.includes(`scripts/site/${mod}.py`), `${builder} imports scripts/site/${mod}.py, which deploy-pages.yml paths miss`);
      }
    }
  }
});

test("a change to a module the site builders import (snapshot_order.py, build-flow-map.py) redeploys", async () => {
  for (const f of ["scripts/site/snapshot_order.py", "scripts/site/build-flow-map.py"]) {
    const d = await runLandDeploy([run(GOOD, "success")], [f]);
    assert.equal(d.length, 1, `${f} decides what the live site shows`);
  }
  const wf = fs.readFileSync(path.join(ROOT, ".github/workflows/deploy-pages.yml"), "utf8");
  assert.match(wf, /- "scripts\/site\/snapshot_order\.py"/, "deploy-pages.yml push paths");
  assert.match(wf, /- "scripts\/site\/build-flow-map\.py"/);
});
