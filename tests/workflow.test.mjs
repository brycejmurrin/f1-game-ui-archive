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
  const det = fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), "../scripts/capture/detect-ui-changes.mjs"), "utf8");
  const reads = [...det.matchAll(/path\.join\(ROOT, "([^"/]+)\//g)].map((m) => m[1]);
  for (const d of reads.filter((d) => d !== "site")) assert.ok(dirs.includes(d), "detector reads " + d + "/ but the checkout leaves it out");
  assert.ok(!/--capture-|--should-capture/.test(detect), "the site/-reading capture modes never run in the sparse detect job");
  const cap = read("capture-snapshot.yml");
  const gate = jobs(cap).gate;
  assert.match(gate, /ref: main/);
  assert.match(gate, /DETECT_DEPLOYED_SHA: \$\{\{ inputs\.sha \}\}\n[\s\S]*?run: node scripts\/capture\/detect-ui-changes\.mjs \|/, "gate re-runs the detector");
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

test("form x batch shoot jobs (#57): gate matrix, 15-min capture + 10-min setup read-only jobs, re-runnable publish", () => {
  const j = jobs(read("capture-snapshot.yml"));
  assert.match(j.gate, /batches\.mjs --plan plan\.json/);
  assert.match(j.gate, /matrix: \$\{\{ steps\.batches\.outputs\.matrix \}\}/);
  assert.match(j.shoot, /matrix: \$\{\{ fromJSON\(needs\.gate\.outputs\.matrix\) \}\}/);
  assert.match(j.shoot, /fail-fast: false/);
  assert.match(j.shoot, /^ {4}timeout-minutes: 25\n/m, "SHOOT_TIMEOUT + SETUP_TIMEOUT");
  assert.match(j.shoot, /--forms "\$FORM" --screens "\$SCREENS" --plan plan\.json/, "each job shoots its batch of the gate's plan");
  assert.match(j.shoot, /name: \$\{\{ env\.PART \}\}[\s\S]*overwrite: true/, "a re-run failed job replaces its part");
  assert.match(j.publish, /pattern: capture-part-\*/);
  assert.match(j.publish, /--expect "\$PARTS"/, "publish checks every planned part is present");
  assert.match(read("capture-snapshot.yml"), /SHOOT_TIMEOUT: 15\n/);
  assert.match(read("capture-snapshot.yml"), /SETUP_TIMEOUT: 10\n/);
});

test("a late re-run never rolls main's state back: publish no-ops when state moved since the gate (#57)", () => {
  const j = jobs(read("capture-snapshot.yml"));
  assert.match(j.gate, /last_sha: \$\{\{ steps\.decide\.outputs\.last_sha \}\}/);
  assert.match(j.publish, /GATE_LAST: \$\{\{ needs\.gate\.outputs\.last_sha \}\}/);
  assert.match(j.publish, /if \[ "\$cur" != "\$GATE_LAST" \] && \[ "\$cur" != "\$SHA" \]; then[\s\S]*?stale=true[\s\S]*?exit 0/);
  assert.match(j.publish, /- name: Close the rolling issue[^\n]*\n\s+id: close\n\s+if: steps\.publish\.outputs\.stale != 'true'/);
});

test("the gate installs f1-game's node_modules before plan.mjs reads menu-screens.mjs (run 50467779997)", () => {
  const { gate, shoot } = jobs(read("capture-snapshot.yml"));
  const install = gate.indexOf("npm ci --ignore-scripts"), plan = gate.indexOf("scripts/capture/plan.mjs");
  assert.ok(install > 0 && plan > install, "npm ci before plan.mjs");
  const npmCache = /path: ~\/\.npm\n\s+key: f1-npm-\$\{\{ runner\.os \}\}-\$\{\{ hashFiles\('f1-game\/package-lock\.json'\) \}\}/;
  assert.match(gate, npmCache, "same cache as shoot");
  assert.match(shoot, npmCache);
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

// ---- f1-game code never shares a job with a write token, in any workflow (#37) ----------

/** Steps of a job body (each starts at `      - `). */
const steps = (body) => body.split(/\n(?= {6}- )/).filter((s) => /^ {6}- /m.test(s));

/** Does this step run f1-game code (its tools, its node_modules, its catalog import)? */
function runsF1Game(step) {
  const run = step.match(/^ {6}[- ] {1,2}run:[\s\S]*/m)?.[0] || "";
  if (!run) return false;
  const wd = step.match(/^ {8}working-directory:\s*(\S+)/m)?.[1] || "";
  if (/f1-game/.test(wd)) return true;
  return /\b(?:capture-candidate|capture\/capture|capture\/plan)\.mjs\b|layout-audit|\bcd\s+\.?\/?f1-game\b|--prefix\s+f1-game|-C\s+f1-game\s+(?:ci|install|run|exec)/.test(run);
}

/** Write scopes a job's token gets: its own `permissions:`, else the workflow's, else the repo default (assume write). */
function writeScopes(text, body) {
  const block = (src, indent) => {
    const re = new RegExp(`^ {${indent}}permissions:(.*)\\n((?: {${indent + 2}}.*\\n)*)`, "m");
    const m = src.match(re);
    if (!m) return null;
    const inline = m[1].trim();
    if (inline === "write-all") return ["write-all"];
    if (inline === "{}" || inline === "read-all") return [];
    return [...m[2].matchAll(/^\s+([\w-]+):\s*write\b/gm)].map((x) => x[1]);
  };
  return block(body, 4) ?? block(text.split(/^jobs:/m)[0], 0) ?? ["(repo default)"];
}

const TOKEN_ENV = /^\s+(GH_TOKEN|GITHUB_TOKEN|[\w]*TOKEN[\w]*):|\$\{\{\s*(?:github\.token|secrets\.)/m;
/** The `env:` block of a job (indent 4) or step (indent 8). */
const envBlock = (src, indent) => src.match(new RegExp(`^ {${indent}}env:\\n((?: {${indent + 2}}.*\\n?)*)`, "m"))?.[1] || "";

test("no job that runs f1-game code holds a write token or a token in its env, in any workflow (#37)", () => {
  const bad = [], seen = [];
  for (const f of FILES.filter((f) => !EXEMPT(f))) {
    const text = read(f);
    const wfEnv = envBlock(text.split(/^jobs:/m)[0], 0);
    for (const [name, body] of Object.entries(jobs(text))) {
      const f1 = steps(body).filter(runsF1Game);
      if (!f1.length) continue;
      seen.push(`${f}:${name}`);
      const w = writeScopes(text, body);
      if (w.length) bad.push(`${f}:${name} runs f1-game code with write scopes ${w.join(",")}`);
      if (TOKEN_ENV.test(wfEnv)) bad.push(`${f}: workflow env holds a token`);
      if (TOKEN_ENV.test(envBlock(body, 4))) bad.push(`${f}:${name} job env holds a token`);
      for (const s of f1) if (TOKEN_ENV.test(envBlock(s + "\n", 8))) bad.push(`${f}:${name} step "${s.match(/name:\s*(.*)/)?.[1] || s.trim().split("\n")[0]}" runs f1-game code with a token in env`);
    }
  }
  assert.deepEqual(bad, []);
  // The detector must actually see the jobs it guards, or the check above proves nothing.
  for (const j of ["capture-snapshot.yml:gate", "capture-snapshot.yml:shoot", "capture-candidate.yml:capture"]) assert.ok(seen.includes(j), `${j} not recognised as running f1-game code`);
  for (const j of ["capture-snapshot.yml:publish", "capture-candidate.yml:publish"]) assert.ok(!seen.includes(j), `${j} must not run f1-game code`);
});

test("the f1-game detector and the scope reader catch what they should (#37)", () => {
  assert.ok(runsF1Game("      - name: x\n        working-directory: f1-game\n        run: npx playwright install\n"));
  assert.ok(runsF1Game("      - run: node scripts/capture/capture-candidate.mjs --ref 1 --dry-run\n"));
  assert.ok(runsF1Game("      - name: y\n        run: |\n          cd f1-game && npm test\n"));
  assert.ok(!runsF1Game("      - name: z\n        run: git -C f1-game log -1\n"));
  assert.ok(!runsF1Game("      - uses: actions/checkout@0000000000000000000000000000000000000000\n        with:\n          path: f1-game\n"));
  const wf = "on: push\npermissions:\n  contents: write\njobs:\n";
  assert.deepEqual(writeScopes(wf, "    runs-on: x\n"), ["contents"]);
  assert.deepEqual(writeScopes(wf, "    permissions:\n      contents: read\n"), []);
  assert.deepEqual(writeScopes("on: push\njobs:\n", "    runs-on: x\n"), ["(repo default)"]);
  assert.ok(TOKEN_ENV.test(envBlock("      - run: x\n        env:\n          GH_TOKEN: ${{ github.token }}\n", 8)));
});

test("capture-candidate.yml: read-only capture uploads, archive-only publish pushes (#37)", () => {
  const j = jobs(read("capture-candidate.yml"));
  assert.deepEqual(Object.keys(j).sort(), ["capture", "publish", "report"]);
  assert.match(j.capture, /^ {4}permissions:\n {6}contents: read\n(?! {6})/m, "capture is contents: read only");
  assert.doesNotMatch(j.capture, /GH_TOKEN|GITHUB_TOKEN|github\.token|secrets\.|git push/);
  assert.match(j.capture, /upload-artifact@[\s\S]*name: candidate\n\s+path: candidate-out/);
  assert.match(j.publish, /needs: capture\n/);
  assert.match(j.publish, /download-artifact@[\s\S]*name: candidate\n\s+path: incoming/);
  assert.match(j.publish, /node scripts\/publish\/publish-candidate\.mjs --in incoming --id "\$ID"/);
  assert.doesNotMatch(j.publish, /github\.com\/brycejmurrin\/f1-game|--f1-game|--src|working-directory|npm |npx |capture-candidate\.mjs|capture\.mjs|playwright/, "publish never fetches or runs f1-game code");
  assert.match(j.report, /needs: \[capture, publish\]/);
  // #37 residual 2: the capture job hands over data only; pages are built in the publish job.
  assert.match(j.capture, /capture-candidate\.mjs "\$\{args\[@\]\}"[\s\S]*--raw-out candidate-out/);
  assert.doesNotMatch(j.capture, /--publish\b/, "the capture job builds no pages for Pages");
  assert.match(j.publish, /pip install --quiet pillow numpy/, "publish.py needs Pillow to rebuild the pages");
});

// ---- A no-op (already archived) capture run ends green (#77) ---------------------------
// Run 50547888264 failed in Summary: `jq ... capture/capture.json` exits 2 when the gate
// found main already archived the SHA and nothing was shot. Steps that run on that path
// (the publish job's unconditional steps) or on always()/failure() must guard every read
// of a file a skipped or failed step would have written.

const OPTIONAL_FILES = /(?:capture\/[\w.-]+|plan\.json|gate\.(?:md|json)|comment\.md|batches\.json|detect-result\.json)/;

/** Does this run line read an optional file with cat/jq/head without a guard? */
function unguardedRead(line) {
  const reads = new RegExp(String.raw`(?:^|[\s;|{(])(?:cat|head(?:\s+-c\s+\d+)?|jq(?:\s+-\w+)*\s+'[^']*')\s+` + OPTIONAL_FILES.source);
  if (!reads.test(line)) return false;
  return !/\[\s+-[sf]\s+/.test(line) && !/\|\|\s*(?:true|:)\b/.test(line);
}

test("steps that run without a capture never read capture/plan/gate files unguarded (#77)", () => {
  const bad = [];
  for (const f of FILES.filter((f) => !EXEMPT(f))) {
    const text = read(f);
    for (const [job, body] of Object.entries(jobs(text))) {
      for (const step of steps(body)) {
        const cond = step.match(/^ {8}if:\s*(.*)$/m)?.[1] || "";
        // publish runs on the already-archived path: every step not gated on `already != 'true'` counts.
        const noCapture = /always\(\)|failure\(\)|cancelled\(\)/.test(cond) ||
          (f === "capture-snapshot.yml" && job === "publish" && !/already != 'true'/.test(cond));
        if (!noCapture) continue;
        const run = step.match(/^ {6}[- ] {1,2}run:[\s\S]*/m)?.[0] || "";
        for (const line of run.split("\n")) if (unguardedRead(line)) bad.push(`${f} ${job}: ${line.trim()}`);
      }
    }
  }
  assert.deepEqual(bad, []);
});

test("unguardedRead flags the #77 summary line and passes its guarded form", () => {
  assert.ok(unguardedRead("jq '{sha, shots, seconds, parts, skipped}' capture/capture.json 2>/dev/null"));
  assert.ok(unguardedRead("cat plan.json 2>/dev/null | head -c 4000"));
  assert.ok(!unguardedRead("if [ -s capture/capture.json ]; then jq '{sha}' capture/capture.json || true; fi"));
  assert.ok(!unguardedRead("cat gate.md 2>/dev/null || true"));
  assert.ok(!unguardedRead("prev=$(jq -r '.snapshot_id // \"\"' state/last-capture.json)"));
});

test("capture-snapshot Summary exits 0 under bash -e with no capture files (already archived, #77)", async () => {
  const { spawnSync } = await import("node:child_process");
  const os = await import("node:os");
  const body = jobs(read("capture-snapshot.yml")).publish;
  const step = steps(body).find((s) => /name: Summary\b/.test(s));
  assert.ok(step, "publish job has a Summary step");
  const script = step.split(/\n {8}run: \|\n/)[1].split("\n").map((l) => l.replace(/^ {10}/, "")).join("\n")
    .replace(/\$\{\{[^}]*\}\}/g, "");
  const run = (setup) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "summary-"));
    setup(dir);
    const out = path.join(dir, "summary.md");
    const r = spawnSync("bash", ["-e", "-c", script], { cwd: dir, env: { ...process.env, GITHUB_STEP_SUMMARY: out }, encoding: "utf8" });
    const md = fs.existsSync(out) ? fs.readFileSync(out, "utf8") : "";
    fs.rmSync(dir, { recursive: true, force: true });
    return { status: r.status, stderr: r.stderr, md };
  };
  const empty = run(() => {});
  assert.equal(empty.status, 0, empty.stderr);
  assert.match(empty.md, /### Capture/);
  const full = run((d) => {
    fs.mkdirSync(path.join(d, "capture"));
    fs.writeFileSync(path.join(d, "capture/capture.json"), JSON.stringify({ sha: "abc", shots: 3, seconds: 9, parts: [], skipped: [] }));
    fs.writeFileSync(path.join(d, "plan.json"), '{"plan":1}');
    fs.writeFileSync(path.join(d, "gate.md"), "gate says ok\n");
  });
  assert.equal(full.status, 0, full.stderr);
  for (const s of ["gate says ok", '{"plan":1}']) assert.ok(full.md.includes(s), s);
  if (spawnSync("jq", ["--version"]).status === 0) assert.match(full.md, /"shots": 3/);
});

test("publish TIMES_ONLY (a shoot job failed): archive code records state/shot-times.json and nothing else (#77)", () => {
  const j = jobs(read("capture-snapshot.yml"));
  assert.match(j.publish, /needs\.shoot\.result == 'failure'/, "publish also runs when a shoot job failed");
  assert.match(j.publish, /TIMES_ONLY: \$\{\{ needs\.shoot\.result == 'failure' \}\}/);
  const step = j.publish.match(/- name: Record shot times from the failed run[\s\S]*?\n {6}exit 1|- name: Record shot times from the failed run[\s\S]*?exit 1\n/)[0];
  assert.match(step, /if: env\.TIMES_ONLY == 'true'/);
  assert.match(step, /merge\.mjs --times-only --run-id "\$GITHUB_RUN_ID" --max-seconds \$\(\(SHOOT_TIMEOUT \* 60\)\) --shot-times state\/shot-times\.json/,
    "untrusted parts: seconds capped at the shoot timeout");
  assert.match(step, /git add state\/shot-times\.json\n/, "only the shot times are staged");
  assert.doesNotMatch(step, /git add (site|state)\b(?!\/shot-times)/);
  assert.match(step, /http\.https:\/\/github\.com\/\.extraheader="\$auth" push/, "the token goes to git push alone (#37)");
  // every step that publishes, deploys or closes is off in TIMES_ONLY
  for (const name of ["Merge the shoot batches", "Fetch f1-game at the deployed SHA (read only)", "Publish snapshot", "Snapshot id", "Redeploy Pages", "Close the rolling issue with the snapshot link and thumbnails"]) {
    const i = j.publish.indexOf(`- name: ${name}`);
    assert.ok(i >= 0, name);
    const head = j.publish.slice(i, j.publish.indexOf("run:", i));
    assert.match(head, /env\.TIMES_ONLY != 'true'/, `${name} must not run in TIMES_ONLY`);
  }
  assert.match(j.publish, /merge\.mjs --out capture [^\n]*--run-id "\$GITHUB_RUN_ID"/, "a publish skips parts a times-only pass of the run recorded");
});

// ---- caches: what a job running f1-game code can write must not run unverified elsewhere (#37) --

/** The `actions/cache` (and setup-* `cache:`) uses in a job: [{ path, key }]. */
function caches(body) {
  return steps(body).filter((st) => /uses: actions\/cache(?:\/restore)?@|uses: actions\/setup-\w+@[\s\S]*?\n {10}cache:/.test(st)).map((st) => ({
    path: st.match(/^ {10}path:\s*(.*)$/m)?.[1]?.trim() ?? "(setup cache)",
    key: st.match(/^ {10}key:\s*(.*)$/m)?.[1]?.trim() ?? "",
  }));
}

test("caches: no job with a write token restores one; only npm's integrity-checked tarball cache is cached (#37)", () => {
  // Any job that runs f1-game code (an unreviewed candidate ref included) can reach the run's cache
  // token and save an entry under ANY key in main's scope, so no key prefix keeps it out. So:
  //  1. a job holding a write scope never restores a cache, and
  //  2. nothing executable is cached unverified: no node_modules, no browser builds. ~/.npm is
  //     safe because npm ci checks every tarball against the trusted lockfile's integrity hashes.
  const bad = [], seen = [];
  for (const f of FILES.filter((f) => !EXEMPT(f))) {
    const text = read(f);
    for (const [name, body] of Object.entries(jobs(text))) {
      const cs = caches(body);
      if (!cs.length) continue;
      seen.push(`${f}:${name}`);
      const w = writeScopes(text, body);
      if (w.length) bad.push(`${f}:${name} restores a cache while holding ${w.join(",")}`);
      for (const c of cs) {
        if (c.path !== "~/.npm") bad.push(`${f}:${name} caches ${c.path} (only ~/.npm is integrity-checked on use)`);
        if (!/^f1-npm-/.test(c.key)) bad.push(`${f}:${name} cache key ${c.key} (use f1-npm-*; f1-node-* held node_modules)`);
      }
      const install = body.split("\n").filter((l) => !/^\s*#/.test(l) && /\bnpm ci\b/.test(l));
      if (!install.length || install.some((l) => !/--ignore-scripts/.test(l))) bad.push(`${f}:${name} caches ~/.npm without npm ci --ignore-scripts`);
      if (/\[ -d node_modules/.test(body)) bad.push(`${f}:${name} skips npm ci when node_modules exists`);
    }
  }
  assert.deepEqual(bad, []);
  for (const j of ["capture-snapshot.yml:gate", "capture-snapshot.yml:shoot", "test.yml:capture-selftest"]) assert.ok(seen.includes(j), `${j}: cache not recognised`);
  assert.equal(caches("      - uses: actions/cache@x # v\n        with:\n          path: f1-game/node_modules\n          key: k\n")[0].path, "f1-game/node_modules");
});

test("every Chromium install goes through install-chromium.sh (third-party apt 403, run 50692087451)", () => {
  const bad = [];
  let n = 0;
  for (const f of FILES) {
    for (const line of read(f).split("\n")) {
      if (/^\s*#/.test(line)) continue;
      if (/playwright install/.test(line)) bad.push(`${f}: ${line.trim()}`);
      if (/scripts\/ops\/install-chromium\.sh/.test(line)) n++;
    }
  }
  assert.deepEqual(bad, [], "call scripts/ops/install-chromium.sh instead of npx playwright install");
  assert.equal(n, 3, "capture-snapshot shoot, capture-candidate capture and test.yml capture-selftest");
  const sh = fs.readFileSync(path.join(ROOT, "scripts/ops/install-chromium.sh"), "utf8");
  assert.match(sh, /ubuntu\.sources \| ubuntu\*\.list\) continue/, "the Ubuntu archive stays enabled");
  assert.match(sh, /for attempt in 1 2/, "one retry");
});
