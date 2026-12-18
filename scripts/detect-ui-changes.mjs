#!/usr/bin/env node
// Detect whether the live-deployed brycejmurrin/f1-game build changed UI files
// since the last archived snapshot. Zero npm dependencies (Node 20+).
//
// Usage: node scripts/detect-ui-changes.mjs [--json-only]
// Env:   GITHUB_TOKEN or GH_TOKEN (optional, raises API rate limits)
//        GITHUB_OUTPUT (optional, GitHub Actions step outputs)
//        DETECT_DEPLOYED_SHA (optional, override the deployed SHA, for testing)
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

async function resolveDeployedSha() {
  if (process.env.DETECT_DEPLOYED_SHA) {
    return { sha: process.env.DETECT_DEPLOYED_SHA, source: "DETECT_DEPLOYED_SHA override" };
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
function globToRegExp(glob) {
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
function isUiPath(p) {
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

main().catch((e) => {
  console.error("detect-ui-changes failed: " + e.message);
  process.exit(1);
});
