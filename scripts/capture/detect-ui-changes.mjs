#!/usr/bin/env node
// Detect whether the live-deployed brycejmurrin/f1-game build changed UI files
// since the last archived snapshot. Zero npm dependencies (Node 20+).
//
// Usage: node scripts/capture/detect-ui-changes.mjs [--json-only]
//        node scripts/capture/detect-ui-changes.mjs --issue <result.json> [--dry-run [--issues-json <file>]]
//        node scripts/capture/detect-ui-changes.mjs --self-test
//        node scripts/capture/detect-ui-changes.mjs --should-capture          (capture job: skip if a newer run is queued)
//        node scripts/capture/detect-ui-changes.mjs --pace                    (detect + gate: too soon after the last capture? pace.mjs)
//        node scripts/capture/detect-ui-changes.mjs --capture-comment <sid> [--prev <sid>]   (markdown, stdout)
//        node scripts/capture/detect-ui-changes.mjs --capture-failed [--capture-json <file>] (markdown, stdout; env STEPS_JSON)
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
//   4. latest commit on the deploy branch -- UNVERIFIED: the tip is usually ahead of what is
//      live (or red), so this reports ui_changed=false and only a force_capture shoots it.
//      Errors of steps 1-3 are listed in deployed_sha_errors.
//
// Never wedges on the diff: a failing compare call is not fatal (the tree diff does the
// work), and a last_captured_sha that is no longer reachable, or a diff that cannot be
// computed at all, reports ui_changed=true with full_capture=true so the next capture
// re-bases state/last-capture.json instead of every run failing.

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { catalogDiff } from "./catalog-diff.mjs";
import { decidePace, isAutomatic, paceFacts } from "./pace.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const cfg = JSON.parse(fs.readFileSync(path.join(ROOT, "config/ui-paths.json"), "utf8"));
const state = JSON.parse(fs.readFileSync(path.join(ROOT, "state/last-capture.json"), "utf8"));

const REPO = cfg.sourceRepo;
const BRANCH = cfg.deployBranch;
const TOKEN = process.env.GITHUB_TOKEN || process.env.GH_TOKEN || "";
const API = "https://api.github.com";

async function ghFetch(urlPath) {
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

// Network seam: tests swap these with setIo() (no network in tests/).
const io = { gh: ghFetch, fetch: (...a) => fetch(...a) };
export function setIo(o) { Object.assign(io, o); }
const gh = (urlPath) => io.gh(urlPath);
const errMsg = (e) => (e && e.message) || String(e);

export async function resolveDeployedSha() {
  const override = process.env.DETECT_DEPLOYED_SHA;
  if (override) {
    // The capture job fetches this exact object and state/last-capture.json compares it verbatim:
    // a short SHA or a branch name would never equal last_captured_sha and fails `git fetch`.
    if (!/^[0-9a-f]{40}$/i.test(override)) throw new Error("DETECT_DEPLOYED_SHA must be a full 40-hex commit SHA, got " + JSON.stringify(override));
    return { sha: override.toLowerCase(), source: "DETECT_DEPLOYED_SHA override" };
  }
  const errors = [];
  // 1. live shell meta tag
  try {
    const res = await io.fetch(cfg.liveUrl + "?detector=" + Date.now(), {
      headers: { "Cache-Control": "no-cache", "User-Agent": "f1-game-ui-archive-detector" },
    });
    if (res.ok) {
      const html = await res.text();
      const name = cfg.liveShaMeta || "apex-sha";
      const m = html.match(new RegExp('<meta\\s+name="' + name + '"\\s+content="([0-9a-f]{40})"', "i"));
      if (m) return { sha: m[1].toLowerCase(), source: "live site meta " + name, verified: true, errors };
      errors.push("live meta: no " + name + " meta tag in " + cfg.liveUrl);
    } else errors.push("live meta: HTTP " + res.status + " for " + cfg.liveUrl);
  } catch (e) { errors.push("live meta: " + errMsg(e)); }
  // 2. latest github-pages deployment
  try {
    const deps = await gh("/repos/" + REPO + "/deployments?environment=github-pages&per_page=10");
    for (const d of deps) {
      const st = await gh("/repos/" + REPO + "/deployments/" + d.id + "/statuses?per_page=1");
      if (st[0] && st[0].state === "success") return { sha: d.sha, source: "latest successful github-pages deployment", verified: true, errors };
    }
    errors.push("deployments: no successful github-pages deployment in the latest " + deps.length);
  } catch (e) { errors.push("deployments: " + errMsg(e)); }
  // 3. latest successful pages.yml run on the deploy branch
  try {
    const wf = cfg.pagesWorkflow || "pages.yml";
    const runs = await gh(
      "/repos/" + REPO + "/actions/workflows/" + wf + "/runs?branch=" + encodeURIComponent(BRANCH) +
        "&status=success&per_page=1"
    );
    if (runs.workflow_runs && runs.workflow_runs[0]) {
      return { sha: runs.workflow_runs[0].head_sha, source: "latest successful " + wf + " run", verified: true, errors };
    }
    errors.push(wf + ": no successful run on " + BRANCH);
  } catch (e) { errors.push((cfg.pagesWorkflow || "pages.yml") + ": " + errMsg(e)); }
  // 4. branch tip: never verified live (see header)
  const c = await gh("/repos/" + REPO + "/commits/" + encodeURIComponent(BRANCH));
  return { sha: c.sha, source: "latest commit on " + BRANCH + " (unverified)", verified: false, errors };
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
const captureInputRes = (cfg.captureInputs || []).map(globToRegExp);
const domCfg = cfg.domOwners || {};
const domOwnersFile = domCfg.file ? path.join(ROOT, domCfg.file) : "";
// Missing only while bootstrapping scripts/capture/sync-dom-owners.mjs; tests/detect.test.mjs pins it.
const domOwners = new Set(domOwnersFile && fs.existsSync(domOwnersFile) ? JSON.parse(fs.readFileSync(domOwnersFile, "utf8")).owners : []);

// f1-game's dom-ownership baseline -> the owner files that count as UI: every file that names
// an id inside a player-visible shell container, minus domOwners.skipContainers (canvas host,
// harness) and minus files matching the global exclude or domOwners.exclude. Sorted, unique.
export function ownerPathsFromBaseline(baseline, opt = domCfg) {
  const skip = new Set(opt.skipContainers || []);
  const ex = [...(cfg.exclude || []), ...(opt.exclude || [])].map(globToRegExp);
  const out = new Set();
  for (const [container, files] of Object.entries((baseline && baseline.owners) || {})) {
    if (skip.has(container)) continue;
    for (const f of files || []) if (!ex.some((r) => r.test(f))) out.add(f);
  }
  return [...out].sort();
}

export function isUiPath(p) {
  if (excludeRes.some((r) => r.test(p))) return false;
  return domOwners.has(p) || includeRes.some((r) => r.test(p));
}

// "ui" (changes the live site's UI), "capture_input" (an f1-game file the capture reads:
// changes what the archive shoots, not what the site ships), or null.
export function classifyPath(p) {
  if (captureInputRes.some((r) => r.test(p))) return "capture_input";
  return isUiPath(p) ? "ui" : null;
}

// Net file changes between base and head: the compare file list when it is complete (see
// compareFileList), else recursive git trees (blob SHA comparison). The tree diff is exact even when hundreds of commits separate the two,
// unlike the compare endpoint (file list capped at 300) or a commit walk
// (counts files later reverted).
async function treeBlobs(sha) {
  const t = await gh("/repos/" + REPO + "/git/trees/" + sha + "?recursive=1");
  if (t.truncated) throw new Error("tree truncated");
  const m = new Map();
  for (const e of t.tree) if (e.type !== "tree") m.set(e.path, e.sha);
  return m;
}

// #90 E: the compare response already lists the changed files. When head is strictly ahead of
// base (base is the merge base, so the three-dot list is the net diff) and the list is under the
// 300-file cap, use it and skip both recursive trees (about 1.2 s and 3.6 MB a run). Statuses match
// the tree diff's: a rename is its old path removed plus its new path added. Else null.
export const COMPARE_FILE_CAP = 300;
export function compareFileList(cmp) {
  if (!cmp || cmp.status !== "ahead" || !Array.isArray(cmp.files) || cmp.files.length >= COMPARE_FILE_CAP) return null;
  const files = new Map();
  for (const f of cmp.files) {
    if (!f || typeof f.filename !== "string") return null;
    if (f.status === "unchanged") continue;
    if (f.status === "renamed" || f.status === "copied") {
      if (f.status === "renamed" && f.previous_filename) files.set(f.previous_filename, "removed");
      files.set(f.filename, "added");
    } else files.set(f.filename, f.status === "added" || f.status === "removed" ? f.status : "modified");
  }
  return files;
}

// Never throws: { info, files, method } on success, else { info, unreachable | failed, error }.
// The compare call only adds status/ahead_by (its failure is recorded, not fatal); a 404/422
// on the BASE tree means last_captured_sha is gone (force-push, deleted branch, GC).
export async function changedFiles(base, head) {
  const compare_url = "https://github.com/" + REPO + "/compare/" + base + "..." + head;
  let info = { status: "unknown", compare_url };
  let cmp = null;
  try {
    // per_page=1 pages the commits only: page 1 still lists the changed files (up to 300).
    cmp = await gh("/repos/" + REPO + "/compare/" + base + "..." + head + "?per_page=1");
    info = { status: cmp.status, ahead_by: cmp.ahead_by, behind_by: cmp.behind_by, compare_url };
  } catch (e) {
    info.compare_error = errMsg(e);
  }
  const listed = compareFileList(cmp);
  if (listed) return { info, files: listed, method: "compare file list" };
  const files = new Map();
  const [a, b] = await Promise.allSettled([treeBlobs(base), treeBlobs(head)]);
  if (a.status === "rejected" && (a.reason.status === 404 || a.reason.status === 422)) {
    return { info, unreachable: true, error: "base tree: " + errMsg(a.reason) };
  }
  if (a.status === "fulfilled" && b.status === "fulfilled") {
    for (const p of new Set([...a.value.keys(), ...b.value.keys()])) {
      if (a.value.get(p) === b.value.get(p)) continue;
      files.set(p, !a.value.has(p) ? "added" : !b.value.has(p) ? "removed" : "modified");
    }
    return { info, files, method: "git tree diff" };
  }
  const treeErr = errMsg((a.status === "rejected" ? a : b).reason);
  try {
    const full = await gh("/repos/" + REPO + "/compare/" + base + "..." + head);
    for (const f of full.files || []) files.set(f.filename, f.status);
    return { info, files, method: "compare (tree diff unavailable: " + treeErr + "; capped at 300 files)" };
  } catch (e) {
    return { info, failed: true, error: "tree diff: " + treeErr + "; compare: " + errMsg(e) };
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

// A file's text at a commit (contents API; base64). Throws on any API error or a non-file.
async function fileAt(file, sha) {
  const j = await gh("/repos/" + REPO + "/contents/" + file.split("/").map(encodeURIComponent).join("/") + "?ref=" + sha);
  if (!j || j.type !== "file" || j.encoding !== "base64" || typeof j.content !== "string") throw new Error(file + "@" + String(sha).slice(0, 10) + ": not a base64 file");
  return Buffer.from(j.content, "base64").toString("utf8");
}

// Catalog-aware capture inputs (#77): when the only capture input that changed is the screen
// catalog (cfg.catalog.file, modified), diff its recipes at the two SHAs (catalog-diff.mjs).
// Returns null when the rule does not apply, else { full: reason } or the diff
// ({ screens, added, removed, edited, helpers }). Never throws: a fetch error means full.
export async function catalogInputDiff(inputs, last, deployed, c = cfg.catalog) {
  if (!c || !c.file || !inputs.length || !inputs.every((f) => f.filename === c.file && f.status === "modified")) return null;
  try {
    const [oldSrc, newSrc, ...shooters] = await Promise.all([fileAt(c.file, last), fileAt(c.file, deployed),
      ...(c.shooters || []).map((f) => fileAt(f, deployed))]);
    return catalogDiff(oldSrc, newSrc, { shooters: c.shooters ? shooters : null });
  } catch (e) {
    return { full: "could not read " + c.file + " at both SHAs (" + errMsg(e) + "); full capture" };
  }
}

// The detector's decision (no printing). Exported for tests (stub the network with setIo).
export async function detect(st = state) {
  const last = st.last_captured_sha;
  const dep = await resolveDeployedSha();
  const deployed = dep.sha;
  const base = {
    deployed_sha: deployed,
    short_sha: deployed.slice(0, 10),
    deployed_sha_source: dep.source,
    ...(dep.errors && dep.errors.length ? { deployed_sha_errors: dep.errors } : {}),
    last_sha: last,
    last_snapshot_id: st.snapshot_id,
  };
  const none = (reason, extra = {}) => ({ uiChanged: false, ui_changed: false, reason, ...base, ...extra, matched_count: 0, matched_files: [] });
  const full = (reason, extra = {}) => ({ uiChanged: true, ui_changed: true, full_capture: true, reason, ...base, ...extra, matched_count: 0, matched_files: [] });

  if (dep.verified === false) {
    return none("deployed SHA unverifiable: live meta, Pages deployment and " + (cfg.pagesWorkflow || "pages.yml") +
      " lookups all failed; the " + BRANCH + " tip may never have been live, so it is not captured (dispatch with force_capture to shoot it anyway)");
  }
  if (deployed === last) return none("deployed SHA equals last captured SHA");

  const d = await changedFiles(last, deployed);
  const cmp = { compare_status: d.info.status, ...(d.info.compare_error ? { compare_error: d.info.compare_error } : {}), compare_url: d.info.compare_url };
  if (d.unreachable) {
    return full("last captured SHA " + String(last).slice(0, 10) + " is unreachable in " + REPO + " (" + d.error + "); full capture re-bases the state", cmp);
  }
  if (d.failed) return full("could not diff against the last capture (" + d.error + "); full capture", cmp);
  if (d.info.status === "behind" || d.info.status === "identical") {
    return none("deployed SHA is " + d.info.status + " relative to last capture (possible rollback)", { compare_url: d.info.compare_url });
  }
  const all = [...d.files.entries()].map(([filename, status]) => ({ filename, status })).sort((a, b) => a.filename.localeCompare(b.filename));
  const matched = all.filter((f) => classifyPath(f.filename) === "ui");
  const inputs = all.filter((f) => classifyPath(f.filename) === "capture_input");
  // Only the screen catalog changed: re-shoot the recipes that changed, not everything (#77).
  const cat = await catalogInputDiff(inputs, last, deployed);
  const catSel = cat && !cat.full ? cat : null;
  const fullInputs = inputs.length > 0 && !catSel;
  const catNeeds = !!catSel && (catSel.screens.length > 0 || catSel.removed.length > 0);
  const uiChanged = matched.length > 0 || fullInputs || catNeeds;
  const why = [];
  if (matched.length) why.push(matched.length + " UI-affecting file(s) changed");
  if (fullInputs) why.push(inputs.length + " capture input(s) changed (capture_inputs_changed; " + (cat && cat.full ? cat.full : "full capture") + ")");
  if (catSel) why.push("screen catalog changed: " + (catSel.screens.length ? "re-shoot " + catSel.screens.join(", ") : "no recipe changed") +
    (catSel.removed.length ? "; removed " + catSel.removed.join(", ") : "") + " (catalog_diff)");
  return {
    uiChanged,
    ui_changed: uiChanged,
    ...(fullInputs ? { full_capture: true } : {}),
    ...(catSel ? { catalog_diff: { file: cfg.catalog.file, ...catSel } } : {}),
    reason: why.length ? why.join("; ") : "deployed SHA moved but no UI-affecting files changed",
    ...base,
    ...cmp,
    commits_ahead: d.info.ahead_by,
    changed_files_total: all.length,
    file_list_method: d.method,
    matched_count: matched.length,
    matched_files: matched,
    capture_input_files: inputs,
  };
}

async function main() {
  const r = await detect();
  console.log(JSON.stringify(r, null, 2));
  setOutputs({
    ui_changed: String(r.ui_changed),
    deployed_sha: r.deployed_sha,
    short_sha: r.short_sha,
    last_sha: r.last_sha,
    matched_count: String(r.matched_count),
    compare_url: r.compare_url || "",
    matched_files: JSON.stringify(r.matched_files),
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
  const inputs = r.capture_input_files || [];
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
    "- Reason: " + (r.reason || ""),
    "- Matched UI files: " + (r.matched_count ?? files.length),
    "",
    ...lines,
    ...(inputs.length ? ["", "Capture inputs changed (files the capture reads; full capture):", ...inputs.slice(0, MAX_LISTED_FILES).map((f) => "- `" + f.status + "` `" + f.filename + "`")] : []),
    "",
    "Next step: capture a fresh Default vs Bryce screenshot set and UI flow map for `" + r.short_sha + "`, add it under `site/snapshots/`, update `state/last-capture.json`, rebuild the index with `python3 scripts/site/build-archive-index.py`, and close this issue.",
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

// ---- Capture follow-up (#5 §7): burst collapse, snapshot comment, failure comment ----

const ACTIVE_RUN = new Set(["queued", "pending", "waiting", "requested", "in_progress"]);

// Pure: should this run's capture be skipped because a newer run of the same
// workflow is already queued or running? That newer run re-resolves the live SHA
// and diffs it against last_captured_sha, so it captures everything this run
// would have, at a newer SHA. `runs` is the workflow-runs API list; `self` is
// { id, run_number, event, attempt } of the current run. A run started by hand never steps aside: the
// newer run may be a deploy's, which pacing then ends without a capture (pace.mjs, #88).
export function decideCaptureSkip(runs, self) {
  if (self && self.event && !isAutomatic(self)) return { skip: false, reason: "started by hand: captures", newer: [] };
  const me = Number(self && self.run_number);
  const newer = (runs || [])
    .filter((r) => r && Number(r.id) !== Number(self && self.id) && ACTIVE_RUN.has(r.status))
    .filter((r) => r.event === "repository_dispatch" || r.event === "workflow_dispatch" || r.event === "schedule")
    .filter((r) => Number(r.run_number) > me)
    .sort((a, b) => b.run_number - a.run_number);
  if (!newer.length) return { skip: false, reason: "no newer run queued", newer: [] };
  return {
    skip: true,
    reason: "newer run #" + newer[0].run_number + " (" + newer[0].status + ") will capture the newest deployed SHA",
    newer: newer.map((r) => ({ id: r.id, run_number: r.run_number, status: r.status, html_url: r.html_url })),
  };
}

// The `"pairs":[...]` array embedded in a linked compare index.html.
export function extractPairs(html) {
  const i = (html || "").indexOf('"pairs":[');
  if (i < 0) return null;
  const start = i + '"pairs":'.length;
  let depth = 0, inStr = false;
  for (let k = start; k < html.length; k++) {
    const c = html[k];
    if (inStr) { if (c === "\\") k++; else if (c === '"') inStr = false; continue; }
    if (c === '"') inStr = true;
    else if (c === "[" || c === "{") depth++;
    else if (c === "]" || c === "}") { if (--depth === 0) { try { return JSON.parse(html.slice(start, k + 1)); } catch { return null; } } }
  }
  return null;
}

const assetName = (u) => { const m = /([0-9a-f]{64}\.[A-Za-z0-9]+)$/.exec(u || ""); return m ? m[1] : null; };
const VP_PREF = ["landscape", "desktop", "portrait", "ipadlandscape", "ipadportrait"];

// Pure: screens whose Default or Bryce image changed since the previous snapshot
// (content-addressed assets, so equal hash == identical pixels). One cell per
// screen, landscape preferred. prevPairs null -> no baseline, every screen counts.
export function changedScreens(prevPairs, newPairs) {
  const prev = new Map((prevPairs || []).map((p) => [p.id, p]));
  const key = (p) => ["default", "bryce"].map((k) => assetName(p.src && p.src[k])).join("|");
  const cells = (newPairs || []).filter((p) => !prevPairs || !prev.has(p.id) || key(prev.get(p.id)) !== key(p));
  const byScreen = new Map();
  for (const p of cells) {
    const cur = byScreen.get(p.screen);
    if (!cur || VP_PREF.indexOf(p.viewport) < VP_PREF.indexOf(cur.viewport)) byScreen.set(p.screen, p);
  }
  const screens = [...byScreen.values()].sort((a, b) => (a.playIndex ?? a.order ?? 0) - (b.playIndex ?? b.order ?? 0));
  return { cells: cells.length, screens };
}

export function pagesBaseFor(repo) {
  const [owner, name] = String(repo || "brycejmurrin/f1-game-ui-archive").split("/");
  return "https://" + owner.toLowerCase() + ".github.io/" + name + "/";
}

// Pure: markdown for the rolling issue when a capture publishes.
export function captureDoneComment({ sid, prevSid, pagesBase, runUrl, prevPairs, newPairs, notCaptured = [], max = 4 }) {
  const compare = pagesBase + "snapshots/" + sid + "/compare/";
  const flow = pagesBase + "snapshots/" + sid + "/flow-map/ui-flow-map.html";
  const { cells, screens } = changedScreens(prevPairs, newPairs);
  const lines = [
    "Captured automatically as snapshot `" + sid + "`: [compare site](" + compare + ") · [UI flow map](" + flow + ")" + (runUrl ? " · [run](" + runUrl + ")" : "") + ".",
    "",
  ];
  if (!prevPairs) lines.push("No previous snapshot to diff against" + (prevSid ? " (`" + prevSid + "` not found)" : "") + "; a few screens:");
  else lines.push(screens.length
    ? screens.length + " screen(s) changed since `" + prevSid + "` (" + cells + " cell(s) across viewports)" + (screens.length > max ? "; the first " + max + ":" : ":")
    : "No screenshot changed since `" + prevSid + "` (pixel-identical).");
  const shown = (screens.length || prevPairs ? screens : (newPairs || [])).slice(0, max);
  if (shown.length) {
    lines.push("", "| Screen | Default | Bryce |", "|---|---|---|");
    for (const p of shown) {
      const img = (k) => { const a = assetName(p.src && (p.src[k + "Thumb"] || p.src[k])); return a ? '<img src="' + pagesBase + "assets/" + a + '" width="220" alt="' + (p.label || p.screen) + " " + k + '">' : "—"; };
      lines.push("| " + (p.label || p.screen) + " (" + p.viewport + ") | " + img("default") + " | " + img("bryce") + " |");
    }
    lines.push("", "_Thumbnails load from GitHub Pages, which redeploys a minute or two after this comment._");
  }
  // carried forward (carry.mjs): not shot at this SHA, never silent
  const stale = (newPairs || []).filter((p) => p && p.stale);
  if (stale.length) {
    lines.push("", "**" + stale.reduce((n, p) => n + ((p.stale.cells || []).length || 1), 0) + " stale cell(s)**: they were cut or timed out, so they show an earlier snapshot's image (marked stale; re-shot by the next capture): "
      + stale.map((p) => "`" + p.screen + "` " + p.viewport + " (" + (p.stale.cells || []).join(", ") + ", from `" + p.stale.from + "`)").join(", ") + ".");
  }
  // cut with no previous image to carry (publish.py, run 50955881798): published without them, never silent
  if (notCaptured.length) {
    lines.push("", "**" + notCaptured.length + " cell(s) not captured**: they were cut or timed out and no earlier snapshot has their image (new screens), so this snapshot lacks them (the next capture re-shoots them): "
      + notCaptured.map((c) => "`" + c.screen + "` " + c.profile + "/" + c.form).join(", ") + ".");
  }
  lines.push("", "Closing; the next UI change opens a new issue.");
  return lines.join("\n");
}

// Pure: markdown for the rolling issue when the capture job fails or is partial.
// `steps` is toJSON(steps) from the workflow; `capture` is capture/capture.json or null.
export function captureFailureComment({ steps, capture, runUrl, sha }) {
  const order = ["f1game", "deps", "plan", "capture", "publish", "redeploy", "close"];
  const failed = order.find((id) => steps && steps[id] && steps[id].outcome === "failure");
  const skipped = (capture && capture.skipped) || [];
  const partial = capture && ((capture.layout_audit_exit ?? 0) !== 0 || skipped.length);
  let reason;
  if (partial) {
    reason = "partial capture: layout-audit exit " + (capture.layout_audit_exit ?? 0) + ", " + skipped.length + " cell(s) skipped";
    const list = skipped.slice(0, 20).map((c) => "- `" + (typeof c === "string" ? c : JSON.stringify(c)).slice(0, 200) + "`");
    if (skipped.length > 20) list.push("- ... and " + (skipped.length - 20) + " more");
    if (list.length) reason += "\n\n" + list.join("\n");
  } else if (failed) reason = "step `" + failed + "` failed";
  else reason = "the job failed or was cancelled outside a tracked step (timeout?)";
  const stale = (capture && capture.stale) || [];
  if (stale.length) reason += "\n\n" + stale.length + " cut or timed-out cell(s) were to be carried forward (stale; capped by config/capture.json carry_forward): "
    + stale.slice(0, 20).map((c) => "`" + c.screen + " " + c.profile + "/" + c.form + "`").join(", ") + (stale.length > 20 ? ", ..." : "");
  const published = steps && steps.publish && steps.publish.outcome === "success";
  return [
    "Automatic capture of `" + String(sha || "").slice(0, 10) + "` did **not** " + (published ? "finish" : "publish") + ": " + reason,
    "",
    published
      ? "The snapshot was pushed to `main`; only a later step failed. See " + (runUrl || "the run") + "."
      : "Nothing was published and `state/last-capture.json` did not move, so the next deploy (or a manual `workflow_dispatch`) retries. Details: " + (runUrl || "the run") + ".",
  ].join("\n");
}

async function captureCli(argv) {
  const repo = process.env.GITHUB_REPOSITORY || "brycejmurrin/f1-game-ui-archive";
  const opt = (name) => (argv.includes(name) ? argv[argv.indexOf(name) + 1] : "");
  if (argv.includes("--should-capture")) {
    const self = { id: process.env.GITHUB_RUN_ID, run_number: process.env.GITHUB_RUN_NUMBER, event: process.env.GITHUB_EVENT_NAME, attempt: process.env.GITHUB_RUN_ATTEMPT };
    let d;
    try {
      const wf = (process.env.GITHUB_WORKFLOW_REF || "").replace(/^.*\/workflows\/|@.*$/g, "") || "detect-ui-changes.yml";
      const runs = await gh("/repos/" + repo + "/actions/workflows/" + wf + "/runs?per_page=30");
      d = decideCaptureSkip(runs.workflow_runs, self);
    } catch (e) {
      d = { skip: false, reason: "could not list runs (" + e.message + "); capturing", newer: [] };
    }
    console.log(JSON.stringify(d, null, 2));
    setOutputs({ skip: String(d.skip), reason: d.reason });
    return;
  }
  if (argv.includes("--pace")) {
    const minHours = JSON.parse(fs.readFileSync(path.join(ROOT, "config/capture.json"), "utf8")).pace.min_hours;
    const me = { event: process.env.GITHUB_EVENT_NAME, attempt: process.env.GITHUB_RUN_ATTEMPT || 1, minHours, now: Date.now() };
    let d;
    try {
      d = decidePace({ ...me, ...(await paceFacts(gh, repo, { ...me, selfId: process.env.GITHUB_RUN_ID })) });
    } catch (e) {
      d = { too_soon: false, reason: "could not read earlier captures (" + e.message + "); not paced" };
    }
    console.log(JSON.stringify(d, null, 2));
    setOutputs({ too_soon: String(d.too_soon), reason: d.reason });
    return;
  }
  if (argv.includes("--capture-comment")) {
    const sid = opt("--capture-comment");
    const prevSid = opt("--prev");
    const read = (id) => { try { return extractPairs(fs.readFileSync(path.join(ROOT, "site/snapshots", id, "compare/index.html"), "utf8")); } catch { return null; } };
    const newPairs = read(sid) || [];
    const prevPairs = prevSid && prevSid !== sid ? read(prevSid) : null;
    let notCaptured = [];
    try { notCaptured = JSON.parse(fs.readFileSync(path.join(ROOT, "site/snapshots", sid, "meta.json"), "utf8")).capture?.not_captured || []; } catch {}
    process.stdout.write(captureDoneComment({ sid, prevSid, pagesBase: pagesBaseFor(repo), runUrl: process.env.CAPTURE_RUN_URL || "", prevPairs, newPairs, notCaptured }) + "\n");
    return;
  }
  // --capture-failed [--capture-json capture/capture.json]
  let steps = {}, capture = null;
  try { steps = JSON.parse(process.env.STEPS_JSON || "{}"); } catch {}
  try { capture = JSON.parse(fs.readFileSync(opt("--capture-json") || "capture/capture.json", "utf8")); } catch {}
  process.stdout.write(captureFailureComment({ steps, capture, runUrl: process.env.CAPTURE_RUN_URL || "", sha: process.env.SHA || "" }) + "\n");
}

// Imported by tests/: run only as a script.
const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
const argv = isMain ? process.argv.slice(2) : [];
let run;
if (argv.includes("--self-test")) run = async () => selfTest();
else if (["--should-capture", "--pace", "--capture-comment", "--capture-failed"].some((f) => argv.includes(f))) run = () => captureCli(argv);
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
