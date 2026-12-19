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
