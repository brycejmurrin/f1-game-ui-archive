// Shape checks over .github/workflows/*.yml that actionlint does not make (#37, #39).
// Line-based on purpose: the files are small, hand-written and 2-space indented, and the
// repo has no YAML dependency.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const DIR = path.join(ROOT, ".github/workflows");
const FILES = fs.readdirSync(DIR).filter((f) => /\.ya?ml$/.test(f)).sort();
const read = (f) => fs.readFileSync(path.join(DIR, f), "utf8");

// Temporary exemptions, each owned by an open PR that removes it:
//  - probe*.yml: Land startup_failure probes, deleted by #44.
//  - detect-ui-changes.yml: rewritten (matrix capture, unprivileged capture job, pins,
//    timeouts) by the workflow-fixes capture PR, stacked on #23 to avoid a conflict.
const EXEMPT = (f) => /^probe\d+\.yml$/.test(f) || f === "detect-ui-changes.yml";

/** { name: blockText } for each job under the top-level `jobs:` key. */
function jobs(text) {
  const lines = text.split("\n");
  const at = lines.findIndex((l) => /^jobs:\s*$/.test(l));
  const out = {};
  let name = null;
  for (const l of lines.slice(at + 1)) {
    if (/^\S/.test(l)) break;
    const m = l.match(/^ {2}([\w-]+):\s*$/);
    if (m) { name = m[1]; out[name] = ""; continue; }
    if (name) out[name] += l + "\n";
  }
  return out;
}

test("every workflow parses into at least one job", () => {
  for (const f of FILES) assert.ok(Object.keys(jobs(read(f))).length > 0, f);
});

test("every `uses:` is pinned to a full commit SHA (or a docker digest) (#37)", () => {
  const bad = [];
  for (const f of FILES.filter((f) => !EXEMPT(f))) {
    for (const [, ref] of read(f).matchAll(/^\s*(?:-\s+)?uses:\s*(\S+)/gm)) {
      if (ref.startsWith("./")) continue;
      const ok = ref.startsWith("docker://") ? /@sha256:[0-9a-f]{64}$/.test(ref) : /@[0-9a-f]{40}$/.test(ref);
      if (!ok) bad.push(`${f}: ${ref}`);
    }
  }
  assert.deepEqual(bad, []);
});

test("every job sets timeout-minutes (#39.5)", () => {
  const bad = [];
  for (const f of FILES.filter((f) => !EXEMPT(f))) {
    for (const [name, body] of Object.entries(jobs(read(f)))) {
      if (!/^ {4}timeout-minutes:\s*\d+/m.test(body)) bad.push(`${f}: ${name}`);
    }
  }
  assert.deepEqual(bad, []);
});

test("a job with contents: write that checks out code does not persist the token (#37)", () => {
  const bad = [];
  for (const f of FILES.filter((f) => !EXEMPT(f))) {
    const text = read(f);
    const wfWrite = /^permissions:\n(?: {2}.*\n)*? {2}contents: write/m.test(text);
    for (const [name, body] of Object.entries(jobs(text))) {
      const jobPerms = body.match(/^ {4}permissions:.*\n((?: {6}.*\n)*)/m);
      const write = jobPerms ? /contents: write/.test(jobPerms[0]) : wfWrite;
      if (!write) continue;
      for (const step of body.split(/\n(?= {6}- )/)) {
        if (/uses: actions\/checkout@/.test(step) && !/persist-credentials: false/.test(step)) bad.push(`${f}: ${name}`);
      }
    }
  }
  assert.deepEqual(bad, []);
});

test("workflows that run on push to main never cancel those runs (#39.2)", () => {
  for (const f of FILES) {
    const text = read(f);
    if (!/^ {2}push:/m.test(text)) continue;
    assert.doesNotMatch(text, /cancel-in-progress:\s*true\b/, `${f}: cancel-in-progress must be limited to pull_request`);
  }
});

test("Check and Test group PR runs and cancel only superseded PR runs (#39.2, #39.7)", () => {
  for (const f of ["check.yml", "test.yml"]) {
    const text = read(f);
    assert.match(text, /^concurrency:\n {2}group: \w+-\$\{\{ github\.event\.pull_request\.number \|\| github\.ref \}\}\n {2}cancel-in-progress: \$\{\{ github\.event_name == 'pull_request' \}\}$/m, f);
  }
});

test("Check and Test can be dispatched, so land-deploy can test GITHUB_TOKEN pushes to main (#35)", () => {
  for (const f of ["check.yml", "test.yml"]) assert.match(read(f), /^ {2}workflow_dispatch:/m, f);
  const ld = read("land-deploy.yml");
  for (const f of ["check.yml", "test.yml"]) assert.ok(ld.includes(`'${f}'`), `land-deploy.yml must dispatch ${f}`);
});
