#!/usr/bin/env node
// pipeline_status.mjs — live capture-pipeline status for agents: site/latest/status.json (schema apex-ui-status/1).
//
//   node scripts/ops/pipeline_status.mjs --out site/latest/status.json          # deploy-pages.yml, before upload
//   node scripts/ops/pipeline_status.mjs --out status.json --refresh            # pipeline-status.yml
//
// What it reports (GitHub API with GITHUB_TOKEN: actions + issues read; nothing is written to GitHub
// except, with --refresh, one deploy-pages.yml dispatch):
//   archived      the newest snapshot: f1-game sha, snapshot id, capture time (state/last-capture.json + meta.json)
//   live          f1-game's live deploy (the detector's resolveDeployedSha + diff vs archived: ui_changed, reason)
//   capture       state idle | queued | running, plus every active detect/capture and candidate run
//   pending       the open rolling ui-change-detected issue: a live UI change not archived yet (sha, issue, since)
//   last_failure  the newest failed capture or candidate run (reason from its failed job/step, or the
//                 rolling issue's failure comment) and whether it came after the archived capture
//
// --refresh: fetch the published status.json (--published URL, default the Pages one) and dispatch
// deploy-pages.yml only when the meaningful content differs (timestamps ignored), so the scheduled job
// and the workflow_run triggers cost one API sweep and no deploy when nothing moved.
//
// Never fails the deploy: any API error is recorded under `errors` and the rest is still written.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
export const SCHEMA = "apex-ui-status/1";
export const PAGES = "https://brycejmurrin.github.io/f1-game-ui-archive/";
const REPO = process.env.GITHUB_REPOSITORY || "brycejmurrin/f1-game-ui-archive";
const TOKEN = process.env.GITHUB_TOKEN || process.env.GH_TOKEN || "";
const API = "https://api.github.com";
export const DETECT_WF = "detect-ui-changes.yml";
export const CANDIDATE_WF = "capture-candidate.yml";
const ACTIVE = new Set(["queued", "in_progress", "waiting", "pending", "requested"]);

async function ghFetch(urlPath, init = {}) {
  const headers = { Accept: "application/vnd.github+json", "User-Agent": "f1-game-ui-archive-status", "X-GitHub-Api-Version": "2022-11-28" };
  if (TOKEN) headers.Authorization = "Bearer " + TOKEN;
  const res = await fetch(urlPath.startsWith("http") ? urlPath : API + urlPath, { ...init, headers: { ...headers, ...(init.headers || {}) } });
  if (!res.ok) throw new Error("GitHub API " + res.status + " for " + urlPath.replace(/\?.*/, ""));
  return res.status === 204 ? null : res.json();
}

// Network seam for tests.
const io = { gh: ghFetch, detect: null, fetch: (...a) => fetch(...a) };
export function setIo(o) { Object.assign(io, o); }

const short = (s) => (s ? String(s).slice(0, 10) : null);

/** Capture phase of a detect run from its jobs: running | queued | detect | null (done). */
export function capturePhase(jobs) {
  const cap = (jobs || []).filter((j) => /^Capture UI/i.test(j.name || ""));
  const running = cap.find((j) => j.status === "in_progress");
  if (running) return { state: "running", phase: (running.name.split(" / ")[1] || running.name).trim() };
  if (cap.some((j) => ACTIVE.has(j.status))) return { state: "queued", phase: "waiting for capture-ui" };
  const det = (jobs || []).find((j) => !/^Capture UI/i.test(j.name || "") && ACTIVE.has(j.status));
  if (det) return { state: "detect", phase: det.status === "in_progress" ? "detect" : "detect queued" };
  return { state: null, phase: null };
}

/** "job: step" for every failed job of a run (the first failed step of each). */
export function failedSteps(jobs) {
  return (jobs || []).filter((j) => j.conclusion === "failure" || j.conclusion === "timed_out")
    .map((j) => {
      const st = (j.steps || []).find((s) => s.conclusion === "failure");
      return (j.name || "job") + (st ? ": step `" + st.name + "` failed" : j.conclusion === "timed_out" ? ": timed out" : ": failed");
    });
}

/** Pending rolling issue from the open ui-change-detected issues (detect-ui-changes.mjs markers). */
export function pendingFromIssues(issues) {
  const open = (issues || []).filter((i) => !i.pull_request && (i.labels || []).some((l) => (l.name || l) === "ui-change-detected"))
    .sort((a, b) => a.number - b.number);
  const i = open.find((x) => (x.body || "").includes("<!-- ui-change-rolling -->")) || open[0];
  if (!i) return null;
  const m = (i.body || "").match(/<!-- ui-change-sha: ([0-9a-f]{40}) -->/);
  return { sha: m ? m[1] : null, short: m ? short(m[1]) : null, issue: i.number, issue_url: i.html_url, since: i.created_at, updated_at: i.updated_at };
}

/** Candidate ref and request issue from a capture-candidate run's display title (its run-name). */
export function candidateTitle(title) {
  const m = String(title || "").match(/^Capture candidate (\S+)(?: \(request #(\d+)\))?/);
  return m ? { ref: m[1], request: m[2] ? Number(m[2]) : null } : { ref: null, request: null };
}

function archived() {
  let st = {};
  try { st = JSON.parse(fs.readFileSync(path.join(ROOT, "state/last-capture.json"), "utf8")); } catch {}
  let meta = {};
  if (st.snapshot_id) {
    try { meta = JSON.parse(fs.readFileSync(path.join(ROOT, "site/snapshots", st.snapshot_id, "meta.json"), "utf8")); } catch {}
  }
  let utc = meta.captured_at_utc || null;
  if (!utc && st.snapshot_id) {
    // Same source as latest/index.json captured_at.utc: the compare page's apex-data generatedAt.
    try {
      const html = fs.readFileSync(path.join(ROOT, "site/snapshots", st.snapshot_id, "compare/index.html"), "utf8");
      utc = (html.match(/"generatedAt":\s*"([^"]+)"/) || [])[1] || null;
    } catch {}
  }
  return { sha: st.last_captured_sha || null, short: st.short_sha || short(st.last_captured_sha), snapshot: st.snapshot_id || null,
    captured_at_utc: utc, captured_at_pt: st.captured_at_pt || meta.captured_at_pt || null };
}

export async function buildStatus({ now = new Date() } = {}) {
  const errors = [];
  const out = { schema: SCHEMA, generated_at: now.toISOString(), repo: REPO, archived: archived(), live: null,
    capture: { state: "idle", runs: [] }, pending: null, last_failure: null, docs: PAGES + "latest/AGENTS.md" };

  // live: the detector's own verdict (resolve live sha, diff vs archived) — exactly what a capture would see.
  try {
    const detect = io.detect || (await import("../capture/detect-ui-changes.mjs")).detect;
    const r = await detect();
    out.live = { sha: r.deployed_sha, short: r.short_sha, source: r.deployed_sha_source, checked_at: now.toISOString(),
      ui_changed: !!r.ui_changed, reason: r.reason, matched_count: r.matched_count ?? 0, compare_url: r.compare_url || null };
  } catch (e) { errors.push("live: " + e.message); }

  // rolling issue
  let issueComments = [];
  try {
    out.pending = pendingFromIssues(await io.gh(`/repos/${REPO}/issues?state=open&labels=ui-change-detected&per_page=10`));
    if (out.pending) issueComments = await io.gh(`/repos/${REPO}/issues/${out.pending.issue}/comments?per_page=100`);
  } catch (e) { errors.push("issues: " + e.message); }

  const failures = [];
  for (const [wf, kind] of [[DETECT_WF, "snapshot"], [CANDIDATE_WF, "candidate"]]) {
    let runs = [];
    try { runs = (await io.gh(`/repos/${REPO}/actions/workflows/${wf}/runs?per_page=30`)).workflow_runs || []; }
    catch (e) { errors.push(wf + ": " + e.message); continue; }
    for (const r of runs) {
      const base = { kind, run_id: r.id, url: r.html_url, created_at: r.created_at, started_at: r.run_started_at || null };
      if (kind === "candidate") Object.assign(base, candidateTitle(r.display_title));
      if (ACTIVE.has(r.status)) {
        if (kind === "candidate") {
          out.capture.runs.push({ ...base, state: r.status === "in_progress" ? "running" : "queued", phase: r.status });
          continue;
        }
        let jobs = [];
        try { jobs = (await io.gh(`/repos/${REPO}/actions/runs/${r.id}/jobs?per_page=100`)).jobs || []; } catch (e) { errors.push("jobs: " + e.message); }
        const p = capturePhase(jobs);
        out.capture.runs.push({ ...base, state: p.state || (r.status === "in_progress" ? "detect" : "queued"), phase: p.phase || r.status,
          sha: out.pending?.sha || null });
      } else if (r.conclusion === "failure" || r.conclusion === "timed_out") {
        failures.push({ kind, r, base });
      }
    }
  }
  const states = out.capture.runs.map((r) => r.state);
  out.capture.state = states.includes("running") ? "running" : states.includes("queued") ? "queued" : "idle";

  failures.sort((a, b) => String(b.r.updated_at).localeCompare(String(a.r.updated_at)));
  const f = failures[0];
  if (f) {
    let reason = null;
    const fc = [...issueComments].reverse().find((c) => /^Automatic capture of `[0-9a-f]+` did \*\*not\*\*/.test(c.body || ""));
    if (f.kind === "snapshot" && fc && Math.abs(Date.parse(fc.created_at) - Date.parse(f.r.updated_at)) < 30 * 60e3) {
      reason = fc.body.split("\n")[0].replace(/\*\*/g, "");
    }
    if (!reason) {
      try { reason = failedSteps((await io.gh(`/repos/${REPO}/actions/runs/${f.r.id}/jobs?per_page=100`)).jobs).join("; ") || null; }
      catch (e) { errors.push("failure jobs: " + e.message); }
    }
    const at = f.r.updated_at;
    const cap = out.archived.captured_at_utc;
    out.last_failure = { ...f.base, at, reason: reason || "run " + f.r.conclusion,
      after_last_capture: cap ? Date.parse(at) > Date.parse(cap) : null };
  }
  if (errors.length) out.errors = errors;
  return out;
}

/** The fields whose change is worth a Pages deploy (no timestamps of the check itself). */
export function signature(s) {
  if (!s || s.schema !== SCHEMA) return null;
  return JSON.stringify({
    archived: s.archived?.sha, live: s.live && [s.live.sha, s.live.ui_changed], state: s.capture?.state,
    runs: (s.capture?.runs || []).map((r) => [r.run_id, r.state, r.phase]),
    pending: s.pending && [s.pending.sha, s.pending.issue], failure: s.last_failure && [s.last_failure.run_id, s.last_failure.after_last_capture],
  });
}

async function main(argv) {
  const opt = (n, d) => (argv.includes(n) ? argv[argv.indexOf(n) + 1] : d);
  const outFile = opt("--out", path.join(ROOT, "site/latest/status.json"));
  const s = await buildStatus();
  fs.mkdirSync(path.dirname(path.resolve(outFile)), { recursive: true });
  fs.writeFileSync(outFile, JSON.stringify(s, null, 1) + "\n");
  console.log(`status: capture ${s.capture.state}, archived ${s.archived.short}, live ${s.live?.short ?? "?"}` +
    `${s.pending ? `, pending #${s.pending.issue}` : ""}${s.last_failure ? `, last failure ${s.last_failure.at}` : ""}${s.errors ? `, ${s.errors.length} error(s)` : ""}`);
  if (!argv.includes("--refresh")) return;
  let published = null;
  try {
    const res = await io.fetch(opt("--published", PAGES + "latest/status.json") + "?t=" + Date.now(), { headers: { "Cache-Control": "no-cache" } });
    if (res.ok) published = await res.json();
  } catch {}
  if (signature(published) === signature(s)) { console.log("published status.json is current: no deploy"); return; }
  if (argv.includes("--dry-run")) { console.log("would dispatch deploy-pages.yml"); return; }
  await io.gh(`/repos/${REPO}/actions/workflows/deploy-pages.yml/dispatches`, { method: "POST", body: JSON.stringify({ ref: "main" }) });
  console.log("status changed: dispatched deploy-pages.yml");
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) main(process.argv.slice(2)).catch((e) => { console.error("pipeline_status: " + e.message); process.exit(1); });
