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
const EXEMPT = (f) => /^probe\d+\.yml$/.test(f);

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
      if (/^ {4}uses: /m.test(body)) continue; // calls a reusable workflow: its jobs carry the timeouts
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

test("detect and the capture gate read state/last-capture.json from main, not the event SHA (#33)", () => {
  const detect = jobs(read("detect-ui-changes.yml")).detect;
  assert.match(detect, /uses: actions\/checkout@\S+.*\n\s+with:\n\s+ref: main\n/, "detect job checks out main");
  // #90 G: sparse, blobless checkout of just what the detector reads
  const co = detect.match(/uses: actions\/checkout@[\s\S]*?(?=\n\s+- )/)[0];
  assert.match(co, /filter: blob:none/);
  const dirs = co.match(/sparse-checkout: \|\n((?:\s+\S+\n?)+)/)[1].trim().split(/\s+/);
  assert.deepEqual(dirs.sort(), ["config", "scripts", "state"]);
  const det = fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), "../scripts/detect-ui-changes.mjs"), "utf8");
  const reads = [...det.matchAll(/path\.join\(ROOT, "([^"/]+)\//g)].map((m) => m[1]);
  for (const d of reads.filter((d) => d !== "site")) assert.ok(dirs.includes(d), "detector reads " + d + "/ but the checkout leaves it out");
  assert.ok(!/--capture-|--should-capture/.test(detect), "the site/-reading capture modes never run in the sparse detect job");
  const cap = read("capture-snapshot.yml");
  const gate = jobs(cap).gate;
  assert.match(gate, /ref: main/);
  assert.match(gate, /DETECT_DEPLOYED_SHA: \$\{\{ inputs\.sha \}\}\n[\s\S]*?run: node scripts\/detect-ui-changes\.mjs \|/, "gate re-runs the detector");
  assert.match(gate, /\[ "\$last" = "\$SHA" \]/, "gate recognises a SHA main already archived");
});

test("force_capture re-archives an already-captured SHA: gate does not short-circuit, publish passes --recapture (#49)", () => {
  const cap = read("capture-snapshot.yml");
  const { gate, publish } = jobs(cap);
  assert.match(gate, /\[ "\$last" = "\$SHA" \] && \[ "\$FORCE" != true \]/, "already only without force_capture");
  assert.match(publish, /FORCE: \$\{\{ inputs\.force_capture && 'true' \|\| 'false' \}\}/);
  assert.match(publish, /extra=\(--recapture\)/);
  assert.match(publish, /publish\.py capture [^\n]*"\$\{extra\[@\]\}"/);
});

test("accept_gate (#77): a workflow_dispatch input passed to the capture, honoured only with force_capture", () => {
  const det = read("detect-ui-changes.yml");
  assert.match(det, /workflow_dispatch:\n\s+inputs:[\s\S]*?accept_gate:\n\s+description:[^\n]*\n\s+type: boolean\n\s+default: false/);
  assert.match(jobs(det).capture, /accept_gate: \$\{\{ inputs\.accept_gate == true \}\}/);
  const cap = read("capture-snapshot.yml");
  assert.match(cap, /workflow_call:\n\s+inputs:[\s\S]*?accept_gate:\n\s+type: boolean\n\s+default: false/);
  const { publish } = jobs(cap);
  assert.match(publish, /ACCEPT_GATE: \$\{\{ inputs\.force_capture && inputs\.accept_gate && 'true' \|\| 'false' \}\}/);
  assert.match(publish, /publish_gate\.py --site site --snapshot "\$sid" --prev "\$prev"/);
  assert.match(publish, /cat gate\.md/, "the failure comment carries the gate's reasons");
});

test("f1-game code runs only in jobs without a write token (#37)", () => {
  const j = jobs(read("capture-snapshot.yml"));
  assert.match(j.shoot, /capture\/capture\.mjs/);
  assert.match(j.shoot, /^ {4}permissions:\n {6}contents: read\n(?! {6})/m, "shoot is contents: read only");
  for (const [name, body] of Object.entries(j)) {
    if (/contents: write/.test(body)) {
      assert.doesNotMatch(body, /capture\.mjs|npm ci|npx |layout-audit/, `${name} holds a write token and must not run f1-game code`);
    }
  }
});

test("selective re-capture (#25) x per-form jobs (#40): one plan from the gate, one reuse decision", () => {
  const j = jobs(read("capture-snapshot.yml"));
  assert.match(j.gate, /scripts\/capture\/plan\.mjs/, "the gate plans once");
  assert.match(j.gate, /plan\.json/, "and uploads the plan with its artifact");
  assert.match(j.shoot, /capture\.mjs [^\n]*--forms [^\n]*--plan plan\.json/, "every form shoots the gate's plan");
  assert.doesNotMatch(j.shoot, /plan\.mjs/, "no per-form planning (a PT-midnight split would disagree)");
  assert.doesNotMatch(j.publish, /plan\.mjs/, "publish records the gate's plan, not a new one");
  // capture.mjs judges reuse over every configured form, not --forms, so the parts agree.
  const cap = fs.readFileSync(path.join(ROOT, "scripts/capture/capture.mjs"), "utf8");
  assert.match(cap, /selectScreens\(\{[^}]*forms: pairForms\(cfg\.cells\)/);
  assert.match(cap, /selectHud\(\{[^}]*forms: pairForms\(planHud\(cfg\.hud, \{\}\)/);
});

test("form x batch shoot jobs (#57): gate matrix, 15-min read-only jobs, re-runnable publish", () => {
  const j = jobs(read("capture-snapshot.yml"));
  assert.match(j.gate, /batches\.mjs --plan plan\.json/);
  assert.match(j.gate, /matrix: \$\{\{ steps\.batches\.outputs\.matrix \}\}/);
  assert.match(j.shoot, /matrix: \$\{\{ fromJSON\(needs\.gate\.outputs\.matrix\) \}\}/);
  assert.match(j.shoot, /fail-fast: false/);
  assert.match(j.shoot, /timeout-minutes: 15\n/);
  assert.match(j.shoot, /--forms "\$FORM" --screens "\$SCREENS" --plan plan\.json/, "each job shoots its batch of the gate's plan");
  assert.match(j.shoot, /name: \$\{\{ env\.PART \}\}[\s\S]*overwrite: true/, "a re-run failed job replaces its part");
  assert.match(j.publish, /pattern: capture-part-\*/);
  assert.match(j.publish, /--expect "\$PARTS"/, "publish checks every planned part is present");
  assert.match(read("capture-snapshot.yml"), /SHOOT_TIMEOUT: 15\n/);
});

test("a late re-run never rolls main's state back: publish no-ops when state moved since the gate (#57)", () => {
  const j = jobs(read("capture-snapshot.yml"));
  assert.match(j.gate, /last_sha: \$\{\{ steps\.decide\.outputs\.last_sha \}\}/);
  assert.match(j.publish, /GATE_LAST: \$\{\{ needs\.gate\.outputs\.last_sha \}\}/);
  assert.match(j.publish, /if \[ "\$cur" != "\$GATE_LAST" \] && \[ "\$cur" != "\$SHA" \]; then[\s\S]*?stale=true[\s\S]*?exit 0/);
  assert.match(j.publish, /- name: Close the rolling issue[^\n]*\n\s+id: close\n\s+if: steps\.publish\.outputs\.stale != 'true'/);
});

test("the gate installs f1-game's node_modules before plan.mjs imports menu-screens.mjs (run 50467779997)", () => {
  const gate = jobs(read("capture-snapshot.yml")).gate;
  const install = gate.indexOf("npm ci --ignore-scripts"), plan = gate.indexOf("scripts/capture/plan.mjs");
  assert.ok(install > 0 && plan > install, "npm ci before plan.mjs");
  assert.match(gate, /path: f1-game\/node_modules\n\s+key: f1-node-\$\{\{ hashFiles\('f1-game\/package-lock\.json'\) \}\}/, "same cache as shoot");
  assert.doesNotMatch(gate, /playwright install/, "no browser in the gate");
});

test("shoot jobs pass the matrix's HUD profile to capture.mjs (HUD split, #77)", () => {
  const wf = fs.readFileSync(path.join(ROOT, ".github/workflows/capture-snapshot.yml"), "utf8");
  assert.match(wf, /PROFILES: \$\{\{ matrix\.profiles \|\| '' \}\}/);
  assert.match(wf, /capture\.mjs [^\n]*--plan plan\.json \$\{PROFILES:\+--profiles "\$PROFILES"\}/);
});

test("shoot jobs pass the matrix's heavy-lane cells to capture.mjs (heavy.mjs)", () => {
  const wf = fs.readFileSync(path.join(ROOT, ".github/workflows/capture-snapshot.yml"), "utf8");
  assert.match(wf, /HEAVY: \$\{\{ matrix\.heavy \|\| '' \}\}/);
  assert.match(wf, /capture\.mjs [^\n]*--plan plan\.json [^\n]*\$\{HEAVY:\+--heavy "\$HEAVY"\}/);
});
