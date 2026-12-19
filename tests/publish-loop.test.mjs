// The `Publish snapshot` step of capture-snapshot.yml, run for real against local git
// remotes with a stub publish.py (#39.6, #33): when main moves during the capture, the
// step regenerates on the new main instead of rebasing, and a SHA main already has is
// not pushed twice.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

/** The `run: |` block of the step named `name` in a workflow, de-indented. */
function stepScript(file, name) {
  const lines = fs.readFileSync(path.join(ROOT, file), "utf8").split("\n");
  const at = lines.findIndex((l) => l.trim() === `- name: ${name}`);
  assert.ok(at >= 0, `no step ${name}`);
  const run = lines.findIndex((l, i) => i > at && /^\s+run: \|\s*$/.test(l));
  const body = [];
  let indent = null;
  for (const l of lines.slice(run + 1)) {
    if (l.trim() === "") { body.push(""); continue; }
    const n = l.match(/^ */)[0].length;
    indent ??= n;
    if (n < indent) break;
    body.push(l.slice(indent));
  }
  return body.join("\n");
}

// Deterministic stand-in for publish.py: idempotent per SHA like the real one, and it
// rewrites site/history.json, the file a concurrent change conflicts on.
const STUB = `import json, os, sys
sha = os.environ["SHA"]
st = json.load(open("state/last-capture.json"))
if st.get("last_captured_sha") == sha:
    print(st["snapshot_id"]); sys.exit(0)
sid = "2026-12-19-" + sha[:10]
hist = json.load(open("site/history.json"))
hist.insert(0, sid)
json.dump(hist, open("site/history.json", "w"))
json.dump({"last_captured_sha": sha, "snapshot_id": sid}, open("state/last-capture.json", "w"))
os.makedirs("site/snapshots/" + sid, exist_ok=True)
open("site/snapshots/" + sid + "/meta.json", "w").write("{}")
print(sid)
`;

const sh = (cwd, cmd, env = {}) => {
  const r = spawnSync("bash", ["-eo", "pipefail", "-c", cmd], { cwd, encoding: "utf8", env: { ...process.env, ...env } });
  return r;
};
const ok = (cwd, cmd) => { const r = sh(cwd, cmd); assert.equal(r.status, 0, `${cmd}\n${r.stderr}`); return r.stdout.trim(); };

function setup(state = { last_captured_sha: "old", snapshot_id: "2026-12-18-old" }) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "publish-loop-"));
  const remote = path.join(dir, "remote.git");
  ok(dir, `git init -q --bare -b main ${remote}`);
  const seed = path.join(dir, "seed");
  ok(dir, `git init -q -b main seed`);
  fs.mkdirSync(path.join(seed, "site"), { recursive: true });
  fs.mkdirSync(path.join(seed, "state"));
  fs.mkdirSync(path.join(seed, "scripts/capture"), { recursive: true });
  fs.writeFileSync(path.join(seed, "site/history.json"), JSON.stringify(["2026-12-18-old"]));
  fs.writeFileSync(path.join(seed, "state/last-capture.json"), JSON.stringify(state));
  fs.writeFileSync(path.join(seed, "scripts/capture/publish.py"), STUB);
  // Retention prune + reindex after publish (#21) are covered by tests/prune-snapshots.test.mjs.
  for (const f of ["prune_snapshots.py", "build-archive-index.py", "detect-ui-changes.mjs"]) fs.writeFileSync(path.join(seed, "scripts", f), "");
  ok(seed, `git -c user.name=t -c user.email=t@t commit -q --allow-empty -m init && git add -A && git -c user.name=t -c user.email=t@t commit -q -m seed && git remote add origin ${remote} && git push -q origin main`);
  const runner = path.join(dir, "runner");
  ok(dir, `git clone -q ${remote} runner`);
  fs.mkdirSync(path.join(runner, "capture"));
  return { dir, remote, seed, runner };
}

function runStep(c, sha, gateLast = "old") {
  const out = path.join(c.dir, "gh-output");
  fs.writeFileSync(out, "");
  const script = stepScript(".github/workflows/capture-snapshot.yml", "Publish snapshot").replace(/sleep \$\(\(i \* 5\)\)/, "true");
  const r = sh(c.runner, script, { SHA: sha, GATE_LAST: gateLast, GH_TOKEN: "dummy", GITHUB_OUTPUT: out, CAPTURE_RUN_URL: "https://example.invalid/run" });
  const outputs = Object.fromEntries(fs.readFileSync(out, "utf8").trim().split("\n").filter(Boolean).map((l) => l.split(/=(.*)/s).slice(0, 2)));
  return { ...r, outputs };
}

test("main moved during the capture (conflicting site/history.json): regenerate on the new main and push, never left mid-rebase", () => {
  const c = setup();
  // Someone else's snapshot lands on main while ours is being shot.
  ok(c.seed, `echo '["2026-12-19-other", "2026-12-18-old"]' > site/history.json && git -c user.name=t -c user.email=t@t commit -qam other && git push -q origin main`);
  // Make the runner's first push lose the race: its checkout is the pre-"other" main.
  const r = runStep(c, "b".repeat(40));
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.equal(r.outputs.pushed, "true");
  assert.equal(r.outputs.snapshot_id, "2026-12-19-bbbbbbbbbb");
  assert.ok(!fs.existsSync(path.join(c.runner, ".git/rebase-merge")) && !fs.existsSync(path.join(c.runner, ".git/rebase-apply")));
  const hist = ok(c.dir, `git --git-dir=${c.remote} show main:site/history.json`);
  assert.deepEqual(JSON.parse(hist), ["2026-12-19-bbbbbbbbbb", "2026-12-19-other", "2026-12-18-old"], "both snapshots on main");
  assert.equal(ok(c.dir, `git --git-dir=${c.remote} log --format=%s -1 main`), "Snapshot 2026-12-19-bbbbbbbbbb: in-repo capture of f1-game bbbbbbbbbb");
});

test("a SHA main already archived (re-run, duplicate dispatch) pushes nothing and succeeds", () => {
  const sha = "c".repeat(40);
  const c = setup({ last_captured_sha: sha, snapshot_id: "2026-12-18-cccccccccc" });
  const before = ok(c.dir, `git --git-dir=${c.remote} rev-parse main`);
  const r = runStep(c, sha);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.equal(r.outputs.pushed, "false");
  assert.equal(r.outputs.snapshot_id, "2026-12-18-cccccccccc");
  assert.equal(ok(c.dir, `git --git-dir=${c.remote} rev-parse main`), before);
});

test("the write token reaches `git push` only, never .git/config (#37)", () => {
  const c = setup();
  const r = runStep(c, "d".repeat(40));
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.doesNotMatch(fs.readFileSync(path.join(c.runner, ".git/config"), "utf8"), /extraheader|dummy|AUTHORIZATION/i);
});

test("a late re-run after another capture moved main's state publishes nothing (no rollback) and succeeds (#57)", () => {
  const c = setup({ last_captured_sha: "e".repeat(40), snapshot_id: "2026-12-19-eeeeeeeeee" });
  const before = ok(c.dir, `git --git-dir=${c.remote} rev-parse main`);
  const r = runStep(c, "b".repeat(40), "old");
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.equal(r.outputs.stale, "true");
  assert.equal(r.outputs.pushed, "false");
  assert.equal(r.outputs.snapshot_id, undefined);
  assert.equal(ok(c.dir, `git --git-dir=${c.remote} rev-parse main`), before);
});
