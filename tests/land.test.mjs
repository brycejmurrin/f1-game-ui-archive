// node --test tests/*.test.mjs — pins how Land is triggered (archive issue: land-startup).
// GitHub blocks pull_request_target in public repositories by default since 2026-12-02, so every
// Land run on it ended in startup_failure. Land now follows land-request.yml (pull_request,
// read-only) on workflow_run, and must never check out or run PR code.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const WF = path.join(ROOT, ".github/workflows");
const read = (f) => fs.readFileSync(path.join(WF, f), "utf8");
/** Lines that are not comments, so prose about pull_request_target doesn't count. */
const code = (s) => s.split("\n").filter((l) => !/^\s*#/.test(l)).map((l) => l.replace(/\s+#.*$/, "")).join("\n");
/** The name: of a workflow file. */
const nameOf = (s) => s.match(/^name:\s*(.+?)\s*$/m)[1].replace(/^["']|["']$/g, "");

test("no workflow listens on pull_request_target (blocked by default on public repos)", () => {
  for (const f of fs.readdirSync(WF).filter((f) => /\.ya?ml$/.test(f))) {
    assert.doesNotMatch(code(read(f)), /pull_request_target/, `${f} uses pull_request_target`);
  }
});

test("Land follows Check, Test capture scripts and Land request on workflow_run", () => {
  const land = code(read("land.yml"));
  const m = land.match(/workflow_run:\s*\n\s*workflows:\s*\[([^\]]*)\]/);
  assert.ok(m, "land.yml has no workflow_run.workflows list");
  const names = m[1].split(",").map((s) => s.trim().replace(/^["']|["']$/g, ""));
  assert.ok(names.includes(nameOf(read("check.yml"))), "Land must follow Check");
  assert.ok(names.includes(nameOf(read("test.yml"))), "Land must follow the capture self-test, the slowest check");
  assert.ok(names.includes(nameOf(read("land-request.yml"))), "Land must follow Land request by its exact name");
});

test("Land never checks out or runs PR code", () => {
  const land = code(read("land.yml"));
  assert.doesNotMatch(land, /actions\/checkout/);
  assert.doesNotMatch(land, /github\.event\.pull_request|github\.head_ref/, "Land reads PRs through the API, not the event");
  assert.doesNotMatch(land, /actions:\s*write/);
});

test("Land request is a read-only nudge on pull_request", () => {
  const req = code(read("land-request.yml"));
  assert.match(req, /^on:\s*\n\s*pull_request:\s*\n\s*types:\s*\[labeled, unlabeled, ready_for_review\]/m);
  assert.match(req, /^permissions:\s*\{\}\s*$/m);
  assert.doesNotMatch(req, /actions\/checkout|secrets\./);
  assert.doesNotMatch(req, /^ +permissions:/m, "no job-level permissions");
});

test("label noise does not reach Land or Land deploy", () => {
  // A Land request with a skipped job (any label but land/hold) must not start a sweep,
  // and a skipped Land must not start Land deploy.
  assert.match(code(read("land.yml")), /github\.event\.workflow_run\.conclusion != 'skipped'/);
  assert.match(code(read("land-deploy.yml")), /github\.event\.workflow_run\.conclusion != 'skipped'/);
});

/** land.yml's github-script body, run against a fake API. */
async function runLand({ merge, token = "", tokenMerge = null }) {
  const yml = read("land.yml");
  const m = yml.match(/^ {10}script: \|\n((?: {12}.*\n|\s*\n)+)/m);
  assert.ok(m, "land.yml has no script: | block");
  const body = m[1].split("\n").map((l) => l.slice(12)).join("\n");
  const log = { info: [], warning: [], notice: [], failed: [] };
  const prs = [58, 51, 50].map((number) => ({
    number, state: "open", draft: false, mergeable: true, mergeable_state: "clean",
    labels: [{ name: "land" }], head: { sha: `sha${number}`.padEnd(40, "0"), repo: { full_name: "o/r" } },
    base: { repo: { full_name: "o/r" } },
  }));
  const merged = [];
  const viaToken = [];
  const getOctokit = (t) => {
    assert.equal(t, token, "the merge client must be built from LAND_TOKEN");
    return { rest: { pulls: { merge: async ({ pull_number, sha }) => {
      await tokenMerge(pull_number); viaToken.push(pull_number); return { data: { sha: `m${sha}` } };
    } } } };
  };
  const github = {
    paginate: async (fn, args) => fn(args),
    rest: {
      pulls: {
        list: () => prs,
        get: async ({ pull_number }) => ({ data: prs.find((p) => p.number === pull_number) }),
        merge: async ({ pull_number, sha }) => { await merge(pull_number); merged.push(pull_number); return { data: { sha: `m${sha}` } }; },
      },
      checks: { listForRef: () => [{ name: "check", status: "completed", conclusion: "success" }] },
      repos: { getCombinedStatusForRef: async () => ({ data: { statuses: [] } }) },
    },
  };
  const summary = { addRaw: () => summary, write: async () => {} };
  const core = {
    info: (s) => log.info.push(s), warning: (s) => log.warning.push(s), notice: (s) => log.notice.push(s),
    setFailed: (s) => log.failed.push(s), summary,
  };
  const AsyncFunction = Object.getPrototypeOf(async () => {}).constructor;
  const env = { ...process.env, LAND_PR: "", LAND_TOKEN: token };
  await new AsyncFunction("github", "context", "core", "process", "getOctokit", body)(
    github, { repo: { owner: "o", repo: "r" } }, core, { env }, getOctokit);
  return { log, merged, viaToken };
}

test("a merge refused for workflow permission is logged and the sweep goes on", async () => {
  const err = (status, message) => Object.assign(new Error(message), { status });
  const { log, merged } = await runLand({
    merge: async (n) => {
      if (n === 58) throw err(403, "refusing to allow a GitHub App to create or update workflow `.github/workflows/deploy-pages.yml` without `workflows` permission");
      if (n === 51) throw err(500, "boom");
    },
  });
  assert.deepEqual(merged, [50], "PRs after a failed one are still considered");
  assert.equal(log.failed.length, 0);
  assert.match(log.warning.find((w) => w.startsWith("#58")), /Update the branch with main/);
  assert.match(log.warning.find((w) => w.startsWith("#51")), /HTTP 500: boom/);
});

test("LAND_TOKEN is read only by land.yml, falls back to GITHUB_TOKEN, and only merges", () => {
  for (const f of fs.readdirSync(WF).filter((f) => /\.ya?ml$/.test(f))) {
    const uses = code(read(f)).match(/secrets\.LAND_TOKEN/g) || [];
    if (f === "land.yml") assert.equal(uses.length, 1, "land.yml reads LAND_TOKEN exactly once");
    else assert.equal(uses.length, 0, `${f} must not read LAND_TOKEN`);
  }
  const land = code(read("land.yml"));
  assert.match(land, /^ +LAND_TOKEN: \$\{\{ secrets\.LAND_TOKEN \}\}$/m, "passed as a step env var");
  assert.doesNotMatch(land, /github-token:/, "the step's own client stays on GITHUB_TOKEN");
  assert.equal((land.match(/getOctokit\(/g) || []).length, 1, "one merge-only client");
  assert.equal((land.match(/merger\.rest\.\w+\.\w+/g) || []).join(), "merger.rest.pulls.merge", "the token client is used for pulls.merge only");
  assert.doesNotMatch(land, /(info|notice|warning|error|log)\([^)]*process\.env\.LAND_TOKEN/, "never log the token");
});

test("with LAND_TOKEN, Land merges through it and logs only that it is set", async () => {
  const token = "github_pat_SECRET";
  const { log, merged, viaToken } = await runLand({ token, merge: async () => {}, tokenMerge: async () => {} });
  assert.deepEqual(viaToken, [58, 51, 50]);
  assert.deepEqual(merged, []);
  assert.ok(log.info.includes("merge token: LAND_TOKEN"));
  assert.ok(!JSON.stringify(log).includes(token), "the token value is never logged");
});

test("without LAND_TOKEN, or when it is rejected, Land merges with GITHUB_TOKEN", async () => {
  const none = await runLand({ merge: async () => {} });
  assert.deepEqual(none.merged, [58, 51, 50]);
  assert.ok(none.log.info.some((s) => /GITHUB_TOKEN \(LAND_TOKEN not set\)/.test(s)));

  const expired = await runLand({
    token: "expired", merge: async () => {},
    tokenMerge: async () => { throw Object.assign(new Error("Bad credentials"), { status: 401 }); },
  });
  assert.deepEqual(expired.merged, [58, 51, 50]);
  assert.equal(expired.log.warning.filter((w) => /LAND_TOKEN was rejected/.test(w)).length, 1, "warned once, then GITHUB_TOKEN");
});

test("the capture self-test runs on a PR only when capture code changes", () => {
  const t = code(read("test.yml"));
  const job = (name) => t.split(/^  (?=[a-z-]+:$)/m).find((j) => j.startsWith(`${name}:`)) || "";
  const changes = job("changes"), self = job("capture-selftest"), unit = job("unit");
  assert.ok(changes, "test.yml has a changes job");
  assert.match(self, /needs: changes/);
  assert.match(self, /if: needs\.changes\.outputs\.selftest == 'true'/, "skipped (not missing) when false");
  assert.doesNotMatch(unit, /needs:|if:/, "unit tests run on every PR");
  assert.match(changes, /pull-requests: read/);
  assert.doesNotMatch(changes, /write|uses:/, "read-only, no third-party action");
  assert.match(changes, /"\$EVENT" != pull_request \]; then echo "selftest=true"/, "push and dispatch always run it");
  // The paths that count as capture code.
  const re = new RegExp(changes.match(/grep -qE '([^']+)'/)[1]);
  for (const f of ["scripts/capture/capture.mjs", "config/capture.json", "config/ui-paths.json", ".github/workflows/test.yml"]) {
    assert.ok(re.test(f), `${f} runs the self-test`);
  }
  for (const f of ["scripts/ui-lint.py", "config/other.json", "tests/land.test.mjs", "site/index.html", ".github/workflows/land.yml"]) {
    assert.ok(!re.test(f), `${f} does not run the self-test`);
  }
});

test("the capture self-test has room for two slow capture runs", () => {
  const t = code(read("test.yml"));
  const self = t.split(/^  (?=[a-z-]+:$)/m).find((j) => j.startsWith("capture-selftest:"));
  const min = Number(self.match(/timeout-minutes: (\d+)/)[1]);
  // Two runs of up to 624s (measured on a busy runner) + ~70s setup = ~22 min.
  assert.ok(min >= 30, `timeout-minutes ${min} < 30`);
});
