#!/usr/bin/env node
// capture-request.mjs — turn a `capture-request` issue into a candidate capture (capture-candidate.yml).
// Run by .github/workflows/capture-request.yml on `issues: labeled`; reads the event from GITHUB_EVENT_PATH.
//
// Issue body (one key per line; anything else is ignored):
//   ref: <40-hex f1-game sha, or a branch of brycejmurrin/f1-game>     (also accepted: sha: / branch:)
//   screens: changed | all | id,id        (optional, default changed)
//   cells: all | profile/form,form,...    (optional, default all)
// A body with no key but exactly one 40-hex sha uses that sha.
//
// Checks, in order: label is capture-request; author is the owner or a collaborator (author_association
// OWNER/COLLABORATOR/MEMBER); the ref is a 40-hex commit that exists in f1-game, or a branch that exists
// there (resolved to its tip sha now, so the capture is of a fixed commit). Then it dispatches
// capture-candidate.yml with ref=<sha> and request=<issue>, comments the run link, and leaves the issue
// open; capture-candidate.yml's report job comments the result and closes it. On a bad request it
// comments why and removes the label (fix the body, re-add the label to retry).
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const LABEL = "capture-request";
export const SOURCE = "brycejmurrin/f1-game";
const TRUSTED = new Set(["OWNER", "COLLABORATOR", "MEMBER"]);
const REPO = process.env.GITHUB_REPOSITORY || "brycejmurrin/f1-game-ui-archive";
const API = "https://api.github.com";

async function ghFetch(urlPath, init = {}) {
  const res = await fetch(API + urlPath, {
    ...init,
    headers: { Accept: "application/vnd.github+json", "User-Agent": "f1-game-ui-archive-capture-request", "X-GitHub-Api-Version": "2022-11-28",
      Authorization: "Bearer " + (process.env.GITHUB_TOKEN || ""), ...(init.body ? { "Content-Type": "application/json" } : {}) },
  });
  if (!res.ok) { const e = new Error("GitHub API " + res.status + " for " + urlPath.replace(/\?.*/, "")); e.status = res.status; throw e; }
  return res.status === 204 ? null : res.json();
}
const io = { gh: ghFetch, sleep: (ms) => new Promise((r) => setTimeout(r, ms)), now: () => Date.now() };
export function setIo(o) { Object.assign(io, o); }

const BRANCH_RE = /^(?!-)(?!.*\.\.)(?!.*\/\/)(?!.*@\{)[A-Za-z0-9._\/-]{1,200}(?<![./])$/;
const LIST_RE = /^[A-Za-z0-9][A-Za-z0-9,\/_.-]{0,499}$/;

/** { ref, kind: "sha"|"branch", screens, cells } or { error }. Pure. */
export function parseBody(body) {
  const text = String(body || "").replace(/\r/g, "");
  const kv = {};
  for (const line of text.split("\n")) {
    const m = line.match(/^\s*(?:[-*]\s*)?`?(ref|sha|branch|screens|cells)`?\s*[:=]\s*`?([^`\s]+)`?\s*$/i);
    if (m && !(m[1].toLowerCase() in kv)) kv[m[1].toLowerCase()] = m[2];
  }
  let ref = kv.ref || kv.sha || kv.branch;
  if (!ref) {
    const shas = [...new Set(text.match(/\b[0-9a-f]{40}\b/gi) || [])];
    if (shas.length === 1) ref = shas[0];
    else return { error: shas.length ? "the body names several shas; put the one to capture on a `ref: <sha>` line" : "no `ref: <f1-game sha or branch>` line in the issue body" };
  }
  const out = { screens: kv.screens || "changed", cells: kv.cells || "all" };
  for (const k of ["screens", "cells"]) if (!LIST_RE.test(out[k])) return { error: `\`${k}\` must be a comma-separated list of ids (letters, digits, / _ . -)` };
  if (/^[0-9a-f]{40}$/i.test(ref)) return { ref: ref.toLowerCase(), kind: "sha", ...out };
  if (kv.sha) return { error: "`sha:` must be a full 40-hex commit sha" };
  if (/^[0-9a-f]{7,39}$/i.test(ref)) return { error: "short shas are not accepted: give the full 40-hex sha (or a branch)" };
  if (!BRANCH_RE.test(ref)) return { error: "the ref is neither a 40-hex sha nor a valid branch name" };
  return { ref, kind: "branch", ...out };
}

/** Resolve to a commit sha that exists in f1-game, or { error }. */
export async function resolveRef(p) {
  try {
    if (p.kind === "sha") {
      const c = await io.gh(`/repos/${SOURCE}/commits/${p.ref}`);
      if ((c.sha || "").toLowerCase() !== p.ref) return { error: `${p.ref} is not a commit of ${SOURCE}` };
      return { sha: p.ref, label: p.ref.slice(0, 10) };
    }
    const b = await io.gh(`/repos/${SOURCE}/branches/${p.ref.split("/").map(encodeURIComponent).join("/")}`);
    if (!/^[0-9a-f]{40}$/.test(b?.commit?.sha || "")) return { error: `could not read the tip of branch ${p.ref}` };
    return { sha: b.commit.sha, label: `${p.ref} @ ${b.commit.sha.slice(0, 10)}` };
  } catch (e) {
    if (e.status === 404 || e.status === 422) return { error: p.kind === "sha" ? `${p.ref} is not a commit of ${SOURCE}` : `branch ${p.ref} does not exist in ${SOURCE}` };
    throw e;
  }
}

/** Why this event must be ignored (string), or null to proceed. Pure. */
export function gate(ev) {
  if (ev?.action !== "labeled" || ev?.label?.name !== LABEL) return "not a capture-request label event";
  const i = ev.issue || {};
  if (i.pull_request) return "pull requests are not capture requests";
  if (i.state !== "open") return "issue is not open";
  if (!TRUSTED.has(i.author_association)) return `author association ${i.author_association} is not owner/collaborator`;
  return null;
}

async function comment(n, body) { await io.gh(`/repos/${REPO}/issues/${n}/comments`, { method: "POST", body: JSON.stringify({ body }) }); }

/** Find the run dispatched for issue n (its run-name ends "(request #n)"); null after ~60 s. */
export async function findRun(n, since) {
  for (let i = 0; i < 12; i++) {
    const r = await io.gh(`/repos/${REPO}/actions/workflows/capture-candidate.yml/runs?event=workflow_dispatch&per_page=20`);
    const hit = (r.workflow_runs || []).find((x) => String(x.display_title || "").endsWith(`(request #${n})`) && Date.parse(x.created_at) >= since - 60e3);
    if (hit) return hit;
    await io.sleep(5000);
  }
  return null;
}

export async function handle(ev) {
  const skip = gate(ev);
  if (skip) { console.log("ignored: " + skip); return { action: "ignored", reason: skip }; }
  const n = ev.issue.number;
  const p = parseBody(ev.issue.body);
  const r = p.error ? p : await resolveRef(p);
  if (r.error) {
    await comment(n, `Capture request not started: ${r.error}.\n\nExpected body:\n\n    ref: <40-hex f1-game sha, or a branch of ${SOURCE}>\n    screens: changed        (optional: all, or id,id)\n    cells: all              (optional: bryce/landscape,desktop,...)\n\nFix the body, then re-add the \`${LABEL}\` label.`);
    try { await io.gh(`/repos/${REPO}/issues/${n}/labels/${LABEL}`, { method: "DELETE" }); } catch {}
    console.log("rejected: " + r.error);
    return { action: "rejected", reason: r.error };
  }
  const since = io.now();
  await io.gh(`/repos/${REPO}/actions/workflows/capture-candidate.yml/dispatches`, { method: "POST",
    body: JSON.stringify({ ref: "main", inputs: { ref: r.sha, screens: p.screens, cells: p.cells, request: String(n) } }) });
  const run = await findRun(n, since);
  await comment(n, `Started a candidate capture of f1-game \`${r.label}\` (screens: \`${p.screens}\`, cells: \`${p.cells}\`).\n\n` +
    `Run: ${run ? run.html_url : `https://github.com/${REPO}/actions/workflows/capture-candidate.yml`}\n\n` +
    `The result link is commented here when it finishes (about 5-15 min), and this issue is closed. ` +
    `Progress is also in https://brycejmurrin.github.io/f1-game-ui-archive/latest/status.json (capture.runs).`);
  console.log(`dispatched capture-candidate.yml for ${r.sha} (issue #${n})${run ? ": " + run.html_url : ""}`);
  return { action: "dispatched", sha: r.sha, run: run?.html_url || null };
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const ev = JSON.parse(fs.readFileSync(process.env.GITHUB_EVENT_PATH, "utf8"));
  handle(ev).catch((e) => { console.error("capture-request: " + e.message); process.exit(1); });
}
