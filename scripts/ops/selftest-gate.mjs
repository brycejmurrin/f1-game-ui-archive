#!/usr/bin/env node
// selftest-gate.mjs — does this test.yml run need the slow real-browser capture self-test? (#77, #63)
//
//   node scripts/ops/selftest-gate.mjs     (in test.yml's `changes` job; writes selftest=true|false to GITHUB_OUTPUT)
//
// Env: GITHUB_EVENT_NAME, GITHUB_REPOSITORY, GITHUB_SHA, GH_TOKEN; PR (pull request number);
//      FORCE ("true": workflow_dispatch input force_selftest).
//
//   pull_request       when the PR changes capture code (its file list);
//   schedule           always (the nightly run);
//   workflow_dispatch  with force_selftest, always;
//   push / dispatch    on main (Land merges and snapshot commits, dispatched by land-deploy.yml and
//                      the capture publish job): when capture code changed between the last main
//                      commit whose self-test passed and this one. Not just this commit's own diff:
//                      land-deploy dispatches only main's tip, so a merge followed quickly by another
//                      commit is never tested on its own. No such earlier run found (or any API
//                      error): run it.
// Capture code: scripts/capture/ (shoot path), scripts/ops/install-chromium.sh, scripts/publish/{publish.py,publish_gate.py,merge.mjs}, config/capture.json, config/ui-paths.json, test.yml itself.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

// (#77 restructure: the same files as before the move. publish.py, publish_gate.py and merge.mjs moved to
// scripts/publish/ and still count; the detector and candidate scripts that moved into scripts/capture/ still do not.)
export const CAPTURE_CODE_RE = /^(scripts\/capture\/(?!(detect-ui-changes|sync-dom-owners|capture-candidate|candidate-safety|capture-request)\.mjs$)|scripts\/publish\/(publish\.py|publish_gate\.py|merge\.mjs)$|scripts\/ops\/install-chromium\.sh$|config\/capture\.json$|config\/ui-paths\.json$|\.github\/workflows\/test\.yml$)/;
export const SELFTEST_JOB = /^Capture self-test/;

export const touchesCapture = (files) => files.filter((f) => CAPTURE_CODE_RE.test(f));

/**
 * Decide. `api(path)` returns parsed JSON for a GitHub REST path (throws on errors).
 * Returns { selftest: bool, reason }.
 */
export async function decide({ event, repo, sha, pr, force, api }) {
  if (event === "schedule") return { selftest: true, reason: "nightly self-test" };
  if (event === "workflow_dispatch" && force) return { selftest: true, reason: "force_selftest" };
  if (event === "pull_request") {
    const files = [];
    for (let page = 1; page <= 30; page++) {
      const batch = await api(`repos/${repo}/pulls/${pr}/files?per_page=100&page=${page}`);
      files.push(...batch.map((f) => f.filename));
      if (batch.length < 100) break;
    }
    const hit = touchesCapture(files);
    return hit.length ? { selftest: true, reason: `the PR changes capture code (${hit.slice(0, 5).join(", ")})` }
      : { selftest: false, reason: "no capture code changed: the capture self-test is skipped" };
  }
  // main: since the last commit whose self-test passed.
  const base = await lastSelftested({ repo, api, sha });
  if (!base) return { selftest: true, reason: "no earlier passing self-test on main found" };
  if (base === sha) return { selftest: false, reason: `${sha.slice(0, 7)} already passed the self-test` };
  const cmp = await api(`repos/${repo}/compare/${base}...${sha}`);
  if (!Array.isArray(cmp.files) || cmp.files.length >= 300) return { selftest: true, reason: `cannot list the files since ${base.slice(0, 7)}` };
  const hit = touchesCapture(cmp.files.map((f) => f.filename));
  return hit.length ? { selftest: true, reason: `capture code changed since the last self-tested commit ${base.slice(0, 7)} (${hit.slice(0, 5).join(", ")})` }
    : { selftest: false, reason: `no capture code changed since the last self-tested commit ${base.slice(0, 7)}: skipped (nightly run still covers it)` };
}

/** head_sha of the newest test.yml run on main whose capture self-test job succeeded, or null. */
export async function lastSelftested({ repo, api, sha, maxRuns = 15 }) {
  const runs = await api(`repos/${repo}/actions/workflows/test.yml/runs?branch=main&status=success&per_page=${maxRuns}`);
  for (const run of runs.workflow_runs || []) {
    if (run.event === "pull_request") continue;
    const jobs = await api(`repos/${repo}/actions/runs/${run.id}/jobs?per_page=50`);
    if ((jobs.jobs || []).some((j) => SELFTEST_JOB.test(j.name) && j.conclusion === "success")) return run.head_sha;
  }
  return null;
}

async function main() {
  const env = process.env;
  const token = env.GH_TOKEN || env.GITHUB_TOKEN || "";
  const api = async (p) => {
    const res = await fetch(`https://api.github.com/${p}`, { headers: { Accept: "application/vnd.github+json", "X-GitHub-Api-Version": "2022-11-28",
      "User-Agent": "f1-game-ui-archive-selftest-gate", ...(token ? { Authorization: `Bearer ${token}` } : {}) } });
    if (!res.ok) throw new Error(`GitHub API ${res.status} for ${p}`);
    return res.json();
  };
  let r;
  try {
    r = await decide({ event: env.GITHUB_EVENT_NAME, repo: env.GITHUB_REPOSITORY, sha: env.GITHUB_SHA, pr: env.PR, force: env.FORCE === "true", api });
  } catch (e) {
    r = { selftest: true, reason: `could not decide (${e.message}): running the self-test` };
  }
  console.log(r.reason);
  if (env.GITHUB_OUTPUT) fs.appendFileSync(env.GITHUB_OUTPUT, `selftest=${r.selftest}\n`);
  if (env.GITHUB_STEP_SUMMARY) fs.appendFileSync(env.GITHUB_STEP_SUMMARY, `Capture self-test: ${r.selftest ? "runs" : "skipped"}: ${r.reason}\n`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
