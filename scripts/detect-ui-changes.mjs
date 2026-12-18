#!/usr/bin/env node
// Detect whether the live-deployed brycejmurrin/f1-game build changed UI files
// since the last archived snapshot. Zero npm dependencies (Node 20+).
//
// Usage: node scripts/detect-ui-changes.mjs [--json-only]
//        node scripts/detect-ui-changes.mjs --issue <result.json> [--dry-run [--issues-json <file>]]
//        node scripts/detect-ui-changes.mjs --self-test
// Env:   GITHUB_TOKEN or GH_TOKEN (optional, raises API rate limits; required
//        for --issue without --dry-run)
//        GITHUB_OUTPUT (optional, GitHub Actions step outputs)
//        GITHUB_REPOSITORY (optional, archive repo for --issue; default below)
//        DETECT_DEPLOYED_SHA (optional, override the deployed SHA, for testing)
//
// --issue keeps ONE rolling open `ui-change-detected` issue: it edits the open
// one (whatever SHA it was tracking) to the newest deployed SHA, and opens a new
// issue only when none is open. The detector always diffs against
// last_captured_sha, so once one UI change is uncaptured every later deploy
// reports ui_changed=true; keying the issue on the deployed SHA would open one
// issue per deploy.
//
// Deployed SHA resolution order:
//   1. <meta name="apex-sha"> in the live https://brycejmurrin.github.io/f1-game/ shell
//      (exactly what visitors get right now)
//   2. latest successful pages.yml deployment (github-pages environment)
//   3. latest successful pages.yml workflow run on the deploy branch
//   4. latest commit on the deploy branch

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const cfg = JSON.parse(fs.readFileSync(path.join(ROOT, "config/ui-paths.json"), "utf8"));
const state = JSON.parse(fs.readFileSync(path.join(ROOT, "state/last-capture.json"), "utf8"));

const REPO = cfg.sourceRepo;
const BRANCH = cfg.deployBranch;
const TOKEN = process.env.GITHUB_TOKEN || process.env.GH_TOKEN || "";
const API = "https://api.github.com";

async function gh(urlPath) {
  const headers = {
    Accept: "application/vnd.github+json",
    "User-Agent": "f1-game-ui-archive-detector",
    "X-GitHub-Api-Version": "2022-11-28",
  };
  if (TOKEN) headers.Authorization = "Bearer " + TOKEN;
  const res = await fetch(urlPath.startsWith("http") ? urlPath : API + urlPath, { headers });
  if (!res.ok) {
    const err = new Error("GitHub API " + res.status + " for " + urlPath);
    err.status = res.status;
    throw err;
  }
  return res.json();
}

export async function resolveDeployedSha() {
  const override = process.env.DETECT_DEPLOYED_SHA;
  if (override) {
    // The capture job fetches this exact object and state/last-capture.json compares it verbatim:
    // a short SHA or a branch name would never equal last_captured_sha and fails `git fetch`.
    if (!/^[0-9a-f]{40}$/i.test(override)) throw new Error("DETECT_DEPLOYED_SHA must be a full 40-hex commit SHA, got " + JSON.stringify(override));
    return { sha: override.toLowerCase(), source: "DETECT_DEPLOYED_SHA override" };
  }
  // 1. live shell meta tag
  try {
    const res = await fetch(cfg.liveUrl + "?detector=" + Date.now(), {
      headers: { "Cache-Control": "no-cache", "User-Agent": "f1-game-ui-archive-detector" },
    });
    if (res.ok) {
      const html = await res.text();
      const name = cfg.liveShaMeta || "apex-sha";
      const m = html.match(new RegExp('<meta\\s+name="' + name + '"\\s+content="([0-9a-f]{40})"', "i"));
      if (m) return { sha: m[1].toLowerCase(), source: "live site meta " + name };
    }
  } catch {}
  // 2. latest github-pages deployment
  try {
    const deps = await gh("/repos/" + REPO + "/deployments?environment=github-pages&per_page=10");
    for (const d of deps) {
      const st = await gh("/repos/" + REPO + "/deployments/" + d.id + "/statuses?per_page=1");
      if (st[0] && st[0].state === "success") return { sha: d.sha, source: "latest successful github-pages deployment" };
    }
  } catch {}
  // 3. latest successful pages.yml run on the deploy branch
  try {
    const wf = cfg.pagesWorkflow || "pages.yml";
    const runs = await gh(
      "/repos/" + REPO + "/actions/workflows/" + wf + "/runs?branch=" + encodeURIComponent(BRANCH) +
        "&status=success&per_page=1"
    );
    if (runs.workflow_runs && runs.workflow_runs[0]) {
      return { sha: runs.workflow_runs[0].head_sha, source: "latest successful " + wf + " run" };
    }
  } catch {}
  // 4. branch tip
  const c = await gh("/repos/" + REPO + "/commits/" + encodeURIComponent(BRANCH));
  return { sha: c.sha, source: "latest commit on " + BRANCH };
}

// gitignore-style glob -> RegExp. Supports **, *, ?, and {a,b,c}.
export function globToRegExp(glob) {
  let re = "";
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i];
    if (c === "*") {
      if (glob[i + 1] === "*") {
        i++;
        if (glob[i + 1] === "/") { i++; re += "(?:.*/)?"; }
        else re += ".*";
      } else re += "[^/]*";
    } else if (c === "?") re += "[^/]";
    else if (c === "{") re += "(?:";
    else if (c === "}") re += ")";
    else if (c === ",") re += "|";
    else re += c.replace(/[.+^$()|[\]\\]/g, "\\$&");
  }
  return new RegExp("^" + re + "$");
}

const includeRes = (cfg.include || []).map(globToRegExp);
const excludeRes = (cfg.exclude || []).map(globToRegExp);
export function isUiPath(p) {
  if (excludeRes.some((r) => r.test(p))) return false;
  return includeRes.some((r) => r.test(p));
}

// Net file changes between base and head, via recursive git trees (blob SHA
// comparison). This is exact even when hundreds of commits separate the two,
// unlike the compare endpoint (file list capped at 300) or a commit walk
// (counts files later reverted).
async function treeBlobs(sha) {
  const t = await gh("/repos/" + REPO + "/git/trees/" + sha + "?recursive=1");
  if (t.truncated) throw new Error("tree truncated");
  const m = new Map();
  for (const e of t.tree) if (e.type !== "tree") m.set(e.path, e.sha);
  return m;
}

async function changedFiles(base, head) {
  const cmp = await gh("/repos/" + REPO + "/compare/" + base + "..." + head + "?per_page=1");
  const info = {
    status: cmp.status,
    ahead_by: cmp.ahead_by,
    behind_by: cmp.behind_by,
    compare_url: "https://github.com/" + REPO + "/compare/" + base + "..." + head,
  };
  const files = new Map();
  try {
    const [a, b] = await Promise.all([treeBlobs(base), treeBlobs(head)]);
    for (const p of new Set([...a.keys(), ...b.keys()])) {
      if (a.get(p) === b.get(p)) continue;
      files.set(p, !a.has(p) ? "added" : !b.has(p) ? "removed" : "modified");
    }
    return { info, files, method: "git tree diff" };
  } catch (e) {
    const full = await gh("/repos/" + REPO + "/compare/" + base + "..." + head);
    for (const f of full.files || []) files.set(f.filename, f.status);
    return { info, files, method: "compare (tree diff unavailable: " + e.message + "; capped at 300 files)" };
  }
}

function setOutputs(obj) {
  if (!process.env.GITHUB_OUTPUT) return;
  let out = "";
  for (const [k, v] of Object.entries(obj)) {
    const s = typeof v === "string" ? v : JSON.stringify(v);
    if (s.includes("\n")) {
      const d = "EOF_" + Math.random().toString(36).slice(2);
      out += k + "<<" + d + "\n" + s + "\n" + d + "\n";
    } else out += k + "=" + s + "\n";
  }
  fs.appendFileSync(process.env.GITHUB_OUTPUT, out);
}

async function main() {
  const last = state.last_captured_sha;
  const dep = await resolveDeployedSha();
  const deployed = dep.sha;
  const short = deployed.slice(0, 10);
  const base = {
    deployed_sha: deployed,
    short_sha: short,
    deployed_sha_source: dep.source,
    last_sha: last,
    last_snapshot_id: state.snapshot_id,
  };

  if (deployed === last) {
    const result = { uiChanged: false, ui_changed: false, reason: "deployed SHA equals last captured SHA", ...base, matched_count: 0, matched_files: [] };
    console.log(JSON.stringify(result, null, 2));
    setOutputs({ ui_changed: "false", deployed_sha: deployed, short_sha: short, last_sha: last, matched_count: "0", compare_url: "", matched_files: "[]" });
    return;
  }

  const { info, files, method } = await changedFiles(last, deployed);
  if (info.status === "behind" || info.status === "identical") {
    const result = { uiChanged: false, ui_changed: false, reason: "deployed SHA is " + info.status + " relative to last capture (possible rollback)", ...base, compare_url: info.compare_url, matched_count: 0, matched_files: [] };
    console.log(JSON.stringify(result, null, 2));
    setOutputs({ ui_changed: "false", deployed_sha: deployed, short_sha: short, last_sha: last, matched_count: "0", compare_url: info.compare_url, matched_files: "[]" });
    return;
  }
  const all = [...files.entries()].map(([filename, status]) => ({ filename, status })).sort((a, b) => a.filename.localeCompare(b.filename));
  const matched = all.filter((f) => isUiPath(f.filename));
  const uiChanged = matched.length > 0;
  const result = {
    uiChanged,
    ui_changed: uiChanged,
    reason: uiChanged ? matched.length + " UI-affecting file(s) changed" : "deployed SHA moved but no UI-affecting files changed",
    ...base,
    compare_status: info.status,
    commits_ahead: info.ahead_by,
    compare_url: info.compare_url,
    changed_files_total: all.length,
    file_list_method: method,
    matched_count: matched.length,
    matched_files: matched,
  };
  console.log(JSON.stringify(result, null, 2));
  setOutputs({
    ui_changed: String(uiChanged),
    deployed_sha: deployed,
    short_sha: short,
    last_sha: last,
    matched_count: String(matched.length),
    compare_url: info.compare_url,
    matched_files: JSON.stringify(matched),
  });
}

// ---- Rolling ui-change-detected issue ------------------------------------

const ISSUE_LABEL = "ui-change-detected";
const ROLLING_MARKER = "<!-- ui-change-rolling -->";
const MAX_LISTED_FILES = 300;

function issueTitle(r) {
  return "UI change detected: f1-game " + r.short_sha;
}

function issueBody(r) {
  const files = r.matched_files || [];
  const lines = files.slice(0, MAX_LISTED_FILES).map((f) => "- `" + f.status + "` `" + f.filename + "`");
  if (files.length > MAX_LISTED_FILES) lines.push("- ... and " + (files.length - MAX_LISTED_FILES) + " more (see the compare link)");
  return [
    ROLLING_MARKER,
    "<!-- ui-change-sha: " + r.deployed_sha + " -->",
    "The live deploy of **brycejmurrin/f1-game** changed UI-affecting files since the last archived snapshot.",
    "",
    "This is the single rolling issue: each later deploy with uncaptured UI changes edits it to the newest deployed SHA instead of opening another one.",
    "",
    "- New deployed SHA: `" + r.deployed_sha + "`",
    "- Last captured SHA: `" + r.last_sha + "`",
    "- Compare: " + (r.compare_url || ""),
    "- Matched UI files: " + (r.matched_count ?? files.length),
    "",
    ...lines,
    "",
    "Next step: capture a fresh Default vs Bryce screenshot set and UI flow map for `" + r.short_sha + "`, add it under `site/snapshots/`, update `state/last-capture.json`, rebuild the index with `python3 scripts/build-archive-index.py`, and close this issue.",
    "",
  ].join("\n");
}

// Pure: decide what to do given the open issues and a detector result.
// Returns { action: "create" | "update" | "noop" | "skip", number?, title?, body?, duplicates? }.
function planIssueUpsert(openIssues, r) {
  if (!r || !(r.ui_changed === true || r.ui_changed === "true")) return { action: "skip", reason: "ui_changed is not true" };
  const title = issueTitle(r);
  const body = issueBody(r);
  const ours = (openIssues || [])
    .filter((i) => !i.pull_request && (i.state || "open") === "open")
    .filter((i) => (i.labels || []).some((l) => (typeof l === "string" ? l : l.name) === ISSUE_LABEL))
    .sort((a, b) => a.number - b.number);
  if (!ours.length) return { action: "create", title, body };
  const target = ours.find((i) => (i.body || "").includes(ROLLING_MARKER)) || ours[0];
  const duplicates = ours.filter((i) => i.number !== target.number).map((i) => i.number);
  if (target.title === title && (target.body || "") === body) return { action: "noop", number: target.number, duplicates };
  return { action: "update", number: target.number, title, body, duplicates };
}

async function ghSend(method, urlPath, payload) {
  const res = await fetch(API + urlPath, {
    method,
    headers: {
      Accept: "application/vnd.github+json",
      "User-Agent": "f1-game-ui-archive-detector",
      "X-GitHub-Api-Version": "2022-11-28",
      Authorization: "Bearer " + TOKEN,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(payload),
  });
  if (!res.ok) {
    const err = new Error("GitHub API " + method + " " + res.status + " for " + urlPath + ": " + (await res.text()).slice(0, 300));
    err.status = res.status;
    throw err;
  }
  return res.json();
}

async function upsertIssue(resultPath, dryRun, issuesJson) {
  const r = JSON.parse(fs.readFileSync(resultPath, "utf8"));
  const repo = process.env.GITHUB_REPOSITORY || "brycejmurrin/f1-game-ui-archive";
  // --issues-json (dry-run only): plan against a saved open-issue listing
  // (e.g. `gh api 'repos/<repo>/issues?state=open&labels=ui-change-detected'`).
  const open = dryRun && issuesJson
    ? JSON.parse(fs.readFileSync(issuesJson, "utf8"))
    : await gh("/repos/" + repo + "/issues?state=open&labels=" + ISSUE_LABEL + "&per_page=100");
  const plan = planIssueUpsert(open, r);
  const summary = { repo, dry_run: dryRun, open_labeled: open.filter((i) => !i.pull_request).map((i) => i.number), action: plan.action, number: plan.number ?? null, title: plan.title ?? null, duplicates: plan.duplicates || [] };
  if (dryRun || plan.action === "skip" || plan.action === "noop") {
    console.log(JSON.stringify(dryRun ? { ...summary, body: plan.body ?? null } : summary, null, 2));
    return;
  }
  if (!TOKEN) throw new Error("--issue needs GITHUB_TOKEN or GH_TOKEN (or pass --dry-run)");
  if (plan.action === "create") {
    try {
      await ghSend("POST", "/repos/" + repo + "/labels", { name: ISSUE_LABEL, color: "FBCA04", description: "Live f1-game deploy changed UI files since the last archived snapshot" });
    } catch (e) {
      if (e.status !== 422) throw e; // 422 = label already exists
    }
    const made = await ghSend("POST", "/repos/" + repo + "/issues", { title: plan.title, body: plan.body, labels: [ISSUE_LABEL] });
    summary.number = made.number;
  } else {
    await ghSend("PATCH", "/repos/" + repo + "/issues/" + plan.number, { title: plan.title, body: plan.body });
  }
  console.log(JSON.stringify(summary, null, 2));
}

function selfTest() {
  const assert = (cond, msg) => { if (!cond) throw new Error("self-test failed: " + msg); };
  const label = [{ name: ISSUE_LABEL }];
  const res = (sha, files = [{ status: "modified", filename: "css/app.css" }]) => ({
    ui_changed: true, deployed_sha: sha, short_sha: sha.slice(0, 10), last_sha: "a".repeat(40),
    compare_url: "https://example.invalid/compare", matched_count: files.length, matched_files: files,
  });
  const shaB = "b".repeat(40), shaC = "c".repeat(40);
  let n = 0;

  // no open issue -> create
  let p = planIssueUpsert([], res(shaB));
  assert(p.action === "create" && p.body.includes(ROLLING_MARKER) && p.body.includes(shaB), "create when none open"); n++;

  // legacy per-SHA issue (no rolling marker) for an older SHA -> adopt and update it
  const legacy = { number: 1, state: "open", labels: label, title: "UI change detected: f1-game eeeeeeeeee", body: "<!-- ui-change-sha: " + "e".repeat(40) + " -->\nold" };
  p = planIssueUpsert([legacy], res(shaB));
  assert(p.action === "update" && p.number === 1, "adopt legacy issue"); n++;

  // simulate 44 deploys, each a new SHA: only ever one issue
  let issues = [];
  let created = 0, updated = 0;
  for (let k = 0; k < 44; k++) {
    const sha = k.toString(16).padStart(40, "0");
    const q = planIssueUpsert(issues, res(sha));
    if (q.action === "create") { created++; issues.push({ number: 7, state: "open", labels: label, title: q.title, body: q.body }); }
    else if (q.action === "update") { updated++; Object.assign(issues.find((i) => i.number === q.number), { title: q.title, body: q.body }); }
  }
  assert(created === 1 && updated === 43 && issues.length === 1, "44 deploys -> 1 create + 43 updates (got " + created + "/" + updated + ")"); n++;
  assert(issues[0].body.includes((43).toString(16).padStart(40, "0")), "rolling issue tracks newest SHA"); n++;

  // same SHA again -> noop
  p = planIssueUpsert(issues, res((43).toString(16).padStart(40, "0")));
  assert(p.action === "noop" && p.number === 7, "same SHA is a noop"); n++;

  // rolling issue preferred over an older legacy one; legacy reported as duplicate
  p = planIssueUpsert([legacy, ...issues], res(shaC));
  assert(p.action === "update" && p.number === 7 && p.duplicates.join() === "1", "prefer rolling-marked issue"); n++;

  // closed issues, PRs and unlabeled issues are ignored
  p = planIssueUpsert([
    { ...legacy, state: "closed" },
    { number: 3, state: "open", labels: label, pull_request: {}, title: "", body: ROLLING_MARKER },
    { number: 4, state: "open", labels: [{ name: "other" }], title: "", body: ROLLING_MARKER },
  ], res(shaC));
  assert(p.action === "create", "ignore closed, PR and unlabeled"); n++;

  // ui_changed false -> skip
  assert(planIssueUpsert([], { ...res(shaC), ui_changed: false }).action === "skip", "skip when no UI change"); n++;
  assert(planIssueUpsert([], { ...res(shaC), ui_changed: "true" }).action === "create", "string 'true' accepted"); n++;

  // body stays under GitHub's 65536-char limit with a huge file list
  const many = Array.from({ length: 5000 }, (_, k) => ({ status: "modified", filename: "js/ui/file-" + k + "-" + "x".repeat(60) + ".js" }));
  p = planIssueUpsert([], res(shaC, many));
  assert(p.body.length < 65536 && p.body.includes("and 4700 more"), "body capped (" + p.body.length + ")"); n++;

  console.log("detect-ui-changes self-test: " + n + " checks passed");
}

// Imported by tests/: run only as a script.
const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
const argv = isMain ? process.argv.slice(2) : [];
let run;
if (argv.includes("--self-test")) run = async () => selfTest();
else if (argv.includes("--issue")) {
  const file = argv[argv.indexOf("--issue") + 1];
  if (!file || file.startsWith("--")) { console.error("usage: --issue <result.json> [--dry-run]"); process.exit(2); }
  const ij = argv.includes("--issues-json") ? argv[argv.indexOf("--issues-json") + 1] : "";
  run = () => upsertIssue(file, argv.includes("--dry-run"), ij);
} else run = main;

if (isMain) run().catch((e) => {
  console.error("detect-ui-changes failed: " + e.message);
  process.exit(1);
});
