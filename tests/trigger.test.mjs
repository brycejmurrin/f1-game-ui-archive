// Automatic captures (#57): a f1-game deploy's repository_dispatch carries its SHA all the way to
// publish, and the 2-hourly schedule is a cheap safety net that ends in `detect` when the live
// SHA is already archived.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { detect, setIo, decideCaptureSkip } from "../scripts/capture/detect-ui-changes.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (f) => fs.readFileSync(path.join(ROOT, ".github/workflows", f), "utf8");
const DETECT = read("detect-ui-changes.yml"), CAP = read("capture-snapshot.yml");
const A = "a".repeat(40);
/** Line-based: the block under `  <name>:` in jobs. */
const job = (text, name) => { const m = text.match(new RegExp(`\\n  ${name}:\\n([\\s\\S]*?)(?=\\n  [\\w-]+:\\n|$)`)); assert.ok(m, `job ${name}`); return m[1]; };

test("triggers: f1-game-pages-deployed dispatch, manual dispatch, and a 2-hourly schedule", () => {
  assert.match(DETECT, /repository_dispatch:\n\s+types: \[f1-game-pages-deployed\]/);
  assert.match(DETECT, /workflow_dispatch:/);
  assert.match(DETECT, /schedule:\n\s+- cron: "23 \*\/2 \* \* \*"/);
});

test("a dispatch payload SHA flows detect -> gate -> shoot batches -> publish", () => {
  const detectJob = job(DETECT, "detect");
  assert.match(detectJob, /DETECT_DEPLOYED_SHA: \$\{\{ github\.event\.client_payload\.sha \|\| inputs\.sha \|\| '' \}\}/, "payload sha into the detector");
  assert.match(detectJob, /deployed_sha: \$\{\{ steps\.detect\.outputs\.deployed_sha \}\}/);
  const capJob = job(DETECT, "capture");
  assert.match(capJob, /uses: \.\/\.github\/workflows\/capture-snapshot\.yml/);
  assert.match(capJob, /sha: \$\{\{ needs\.detect\.outputs\.deployed_sha \}\}/);
  assert.match(CAP, /\n  SHA: \$\{\{ inputs\.sha \}\}\n/, "the called workflow pins SHA for every job");
  assert.match(job(CAP, "gate"), /DETECT_DEPLOYED_SHA: \$\{\{ inputs\.sha \}\}/, "the gate re-detects that same SHA");
  assert.match(job(CAP, "gate"), /batches\.mjs --plan plan\.json/);
  const shoot = job(CAP, "shoot");
  assert.match(shoot, /fetch -q --depth 1 origin "\$SHA"/, "shoot checks out f1-game at that SHA");
  assert.match(shoot, /capture\.mjs [^\n]*--sha "\$SHA"/);
  const pub = job(CAP, "publish");
  assert.match(pub, /fetch -q --depth 1 origin "\$SHA"/);
  assert.match(pub, /publish\.py capture /);
});

test("schedule with the live SHA already archived: ui_changed=false without diffing, so no capture and no issue edit", async () => {
  const calls = [];
  setIo({
    fetch: async () => ({ ok: true, text: async () => `<meta name="apex-sha" content="${A}">` }),
    gh: async (u) => { calls.push(u); throw new Error("no GitHub API call expected"); },
  });
  const saved = process.env.DETECT_DEPLOYED_SHA;
  delete process.env.DETECT_DEPLOYED_SHA;  // schedule: no payload, no input
  try {
    const r = await detect({ last_captured_sha: A, snapshot_id: "2026-12-19-aaaaaaaaaa" });
    assert.equal(r.ui_changed, false);
    assert.equal(r.deployed_sha, A);
    assert.match(r.reason, /equals last captured/);
    assert.deepEqual(calls, [], "live meta tag only: cheap");
  } finally { if (saved !== undefined) process.env.DETECT_DEPLOYED_SHA = saved; }
  const detectJob = job(DETECT, "detect");
  assert.match(detectJob, /- name: Update the rolling ui-change-detected issue\n\s+if: steps\.detect\.outputs\.ui_changed == 'true'/, "no issue edit");
  assert.match(job(DETECT, "capture"), /if: needs\.detect\.outputs\.deployed_sha != '' && \(needs\.detect\.outputs\.ui_changed == 'true' \|\| inputs\.force_capture\) && needs\.detect\.outputs\.too_soon != 'true'\n/, "no capture job");
});

test("a newer scheduled run collapses an older capture like a newer dispatch does", () => {
  const runs = [{ id: 2, run_number: 11, status: "queued", event: "schedule" }];
  assert.equal(decideCaptureSkip(runs, { id: 1, run_number: 10 }).skip, true);
  assert.equal(decideCaptureSkip([{ ...runs[0], event: "push" }], { id: 1, run_number: 10 }).skip, false);
});
