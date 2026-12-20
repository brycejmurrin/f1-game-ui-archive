#!/usr/bin/env node
// apex-shot.mjs: get one f1-game screen's screenshot (and DOM outline) from the f1-game UI archive,
// and say whether it is current. No dependencies: Node 18+ only (global fetch).
//
//   curl -sO https://brycejmurrin.github.io/f1-game-ui-archive/latest/apex-shot.mjs
//   node apex-shot.mjs <screen> [profile/form] [--sha <f1-game sha>] [--out dir] [--dom]
//   curl -s https://brycejmurrin.github.io/f1-game-ui-archive/latest/apex-shot.mjs | node --input-type=module - settings --dom
//
//   <screen>       gallery id (tools/ui/menu-screens.mjs), e.g. title, settings, garage, hudmock-shipped-chase
//   profile/form   default|bryce|light / portrait|landscape|desktop|ipadportrait|ipadlandscape. Default bryce/landscape (Bryce's phone).
//                  A bare form (landscape) means bryce/<form>; a bare profile (default) means <profile>/landscape (light: light/portrait).
//                  light = the LIGHT theme on default settings: menus, settings, Data Hub, pause/results; portrait + desktop only.
//   --form F / --profile P   that half of the cell, e.g. --form ipadlandscape (= bryce/ipadlandscape).
//   --sha SHA      the f1-game commit you care about (7-40 hex; a short sha is expanded via the GitHub API).
//                  Default: what is live now (apex-sha meta).
//   --ref BRANCH   an f1-game branch (or tag) instead of --sha: its tip commit now (GitHub API).
//   --out DIR      where to save files (default artifacts/apex-shot)
//   --dom          also save the DOM/a11y outline (JSON) when the archive has one for this cell
//   --candidate ID read a candidate capture (candidates/<ID>/index.json, same schema; list: candidates/index.json)
//                  instead of the latest snapshot. Fresh when it shows --sha (default: the candidate's own sha).
//   --no-download  report only
//   --base URL     archive site (default https://brycejmurrin.github.io/f1-game-ui-archive/, env APEX_ARCHIVE_URL)
//
// Prints one JSON object. `state` is exactly one of:
//   fresh    the image shows that commit, or nothing UI-affecting changed between it and the archived one
//   stale    UI-affecting files changed (reason lists them), or freshness could not be verified
//   pending  a capture of that commit is running or queued (status.json); the image is the older one
//   missing  the archive has no such screen or cell
// Exit code: 0 fresh, 3 stale, 4 pending, 5 missing, 1 error/usage.
// GitHub API (compare; commits for --ref / a short --sha) is used only when needed; set GITHUB_TOKEN or GH_TOKEN to lift the
// 60/hour anonymous limit (env APEX_GH_API overrides the API root, for tests).
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";

const DEFAULT_BASE = "https://brycejmurrin.github.io/f1-game-ui-archive/";
const ARCHIVE_REPO = "brycejmurrin/f1-game-ui-archive";
const EXIT = { fresh: 0, stale: 3, pending: 4, missing: 5 };
const FORMS = ["portrait", "landscape", "desktop", "ipadportrait", "ipadlandscape"];
// light: the light theme on default settings, a subset of screens in portrait + desktop only (#129 W12)
const PROFILES = ["default", "bryce", "light"];
const BARE_FORM = { light: "portrait" };

const HELP = `apex-shot.mjs <screen> [profile/form] [--form F] [--profile P] [--sha SHA | --ref BRANCH] [--candidate ID] [--out DIR] [--dom] [--no-download] [--base URL]
  forms: ${FORMS.join(", ")} (ipadportrait / ipadlandscape: iPad Pro 11, 834x1194 @1x)
  state: fresh | stale | pending | missing (exit 0 | 3 | 4 | 5; 1 = error)
  docs:  ${DEFAULT_BASE}latest/AGENTS.md`;

function usage(msg) {
  if (msg) process.stderr.write("apex-shot: " + msg + "\n");
  process.stderr.write("usage: node apex-shot.mjs <screen> [profile/form] [--sha SHA | --ref BRANCH] [--candidate ID] [--out DIR] [--dom] [--no-download] [--base URL]\n");
  process.exit(1);
}

export function parseArgs(argv) {
  const o = { pos: [], out: "artifacts/apex-shot", dom: false, download: true, sha: null, ref: null, candidate: null, base: process.env.APEX_ARCHIVE_URL || DEFAULT_BASE };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const val = () => { const v = a.includes("=") ? a.slice(a.indexOf("=") + 1) : argv[++i]; if (!v) usage(a + " needs a value"); return v; };
    const k = a.startsWith("--") ? a.slice(2).split("=")[0] : null;
    if (k === null) o.pos.push(a);
    else if (k === "sha") o.sha = val().toLowerCase();
    else if (k === "ref") o.ref = val();
    else if (k === "out") o.out = val();
    else if (k === "base") o.base = val();
    else if (k === "candidate") o.candidate = val();
    else if (k === "form") o.form = val();
    else if (k === "profile") o.profile = val();
    else if (k === "dom") o.dom = true;
    else if (k === "no-download") o.download = false;
    else if (k === "help" || k === "h") o.help = true;
    else usage("unknown flag " + a);
  }
  if (o.help) return o;
  if (!o.pos.length || o.pos.length > 2) usage("give a screen id and optionally profile/form");
  if (o.sha && !/^[0-9a-f]{7,40}$/.test(o.sha)) usage("--sha must be 7-40 hex characters");
  if (o.ref && o.sha) usage("give --sha or --ref, not both");
  if (o.ref && !/^(?!-)(?!.*\.\.)[A-Za-z0-9._\/-]{1,200}$/.test(o.ref)) usage("--ref must be a branch or tag name of f1-game");
  if (o.candidate && !/^[A-Za-z0-9._-]+$/.test(o.candidate)) usage("--candidate must be a candidate id (candidates/index.json [].id)");
  if (!o.base.endsWith("/")) o.base += "/";
  if (o.form && !FORMS.includes(o.form)) usage("--form must be one of " + FORMS.join(", "));
  if (o.profile && !PROFILES.includes(o.profile)) usage("--profile must be one of " + PROFILES.join(", "));
  o.screen = o.pos[0];
  o.cell = cellKey(o.pos[1]);
  // --form / --profile override that half of the cell (positional or default bryce/landscape)
  if (o.form || o.profile) { const [p, f] = o.cell.split("/"); o.cell = (o.profile || p) + "/" + (o.form || (o.pos[1] ? f : BARE_FORM[o.profile] || f)); }
  const f = o.cell.split("/")[1];
  if (o.cell.includes("/") && !FORMS.includes(f)) usage("unknown form " + f + " (forms: " + FORMS.join(", ") + ")");
  return o;
}

export function cellKey(spec) {
  if (!spec) return "bryce/landscape";
  if (spec.includes("/")) return spec;
  if (FORMS.includes(spec)) return "bryce/" + spec;
  if (PROFILES.includes(spec)) return spec + "/" + (BARE_FORM[spec] || "landscape");
  return spec;
}

// Same glob dialect as the archive's detector (scripts/detect-ui-changes.mjs globToRegExp).
export function globToRegExp(glob) {
  let re = "";
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i];
    if (c === "*") {
      if (glob[i + 1] === "*") { i++; if (glob[i + 1] === "/") { i++; re += "(?:.*/)?"; } else re += ".*"; }
      else re += "[^/]*";
    } else if (c === "?") re += "[^/]";
    else if (c === "{") re += "(?:";
    else if (c === "}") re += ")";
    else if (c === ",") re += "|";
    else re += c.replace(/[.+^$()|[\]\\]/g, "\\$&");
  }
  return new RegExp("^" + re + "$");
}

/** (path) => "capture_input" | "ui" | null, from latest/ui-rules.json. */
export function classifier(rules) {
  const inc = (rules.include || []).map(globToRegExp), exc = (rules.exclude || []).map(globToRegExp);
  const cap = (rules.capture_inputs || []).map(globToRegExp), owners = new Set(rules.dom_owners || []);
  return (p) => {
    if (cap.some((r) => r.test(p))) return "capture_input";
    if (exc.some((r) => r.test(p))) return null;
    return owners.has(p) || inc.some((r) => r.test(p)) ? "ui" : null;
  };
}

const same = (a, b) => !!a && !!b && (a.startsWith(b) || b.startsWith(a));

async function getJson(url, headers = {}) {
  const res = await fetch(url, { headers: { "User-Agent": "apex-shot", ...headers } });
  if (!res.ok) throw new Error("HTTP " + res.status + " for " + url.replace(/\?.*/, ""));
  return res.json();
}
const bust = (u) => u + (u.includes("?") ? "&" : "?") + "t=" + Date.now();

async function liveSha(url, meta = "apex-sha") {
  const res = await fetch(bust(url), { headers: { "User-Agent": "apex-shot", "Cache-Control": "no-cache" } });
  if (!res.ok) throw new Error("HTTP " + res.status + " for " + url);
  const m = (await res.text()).match(new RegExp('<meta\\s+name="' + meta + '"\\s+content="([0-9a-f]{40})"', "i"));
  if (!m) throw new Error("no " + meta + " meta in " + url);
  return m[1].toLowerCase();
}

function ghApi(p) {
  const api = (process.env.APEX_GH_API || "https://api.github.com").replace(/\/$/, "");
  const tok = process.env.GITHUB_TOKEN || process.env.GH_TOKEN;
  return getJson(api + p, { Accept: "application/vnd.github+json", ...(tok ? { Authorization: "Bearer " + tok } : {}) });
}

async function compare(repo, base, head) {
  return ghApi(`/repos/${repo}/compare/${base}...${head}?per_page=300`);
}

/** The full 40-hex sha of an f1-game commit-ish (short sha, branch or tag), via the GitHub commits API. */
export async function resolveCommit(repo, ref) {
  const c = await ghApi(`/repos/${repo}/commits/${String(ref).split("/").map(encodeURIComponent).join("/")}`);
  const sha = String(c.sha || "").toLowerCase();
  if (!/^[0-9a-f]{40}$/.test(sha)) throw new Error(`no commit sha for ${ref}`);
  return sha;
}

/**
 * Freshness of the archived image for `target` (an f1-game sha or null). Pure apart from `deps`
 * ({ compare(base, head), rules() }), so tests can stub the network.
 */
export async function freshness({ manifest, status, target, targetSource, deps }) {
  const archivedSha = manifest.sha?.full;
  const runs = status?.capture?.runs || [];
  const failure = status?.last_failure?.after_last_capture ? status.last_failure : null;
  const failNote = failure ? `; the last capture failed at ${failure.at}: ${failure.reason} (${failure.url})` : "";
  if (!target) return { state: "stale", reason: `could not tell which f1-game commit you mean (${targetSource}); the image shows ${manifest.sha?.short}. Pass --sha.` };
  if (same(archivedSha, target)) return { state: "fresh", reason: `the archive shows f1-game ${manifest.sha.short} (${targetSource})` };
  const active = runs.find((r) => (r.state === "running" || r.state === "queued") &&
    ((r.kind === "snapshot" && same(r.sha, target)) || (r.kind === "candidate" && same(r.ref, target))));
  if (active) {
    return { state: "pending", run: active.url,
      reason: `a ${active.kind === "candidate" ? "candidate" : "snapshot"} capture of ${target.slice(0, 10)} is ${active.state} (${active.phase || active.state}); the image is the older ${manifest.sha.short}` };
  }
  if (status?.live && same(status.live.sha, target) && same(status.archived?.sha, archivedSha) && status.live.ui_changed === false) {
    return { state: "fresh", reason: `live ${target.slice(0, 10)} has no UI-affecting change since the archived ${manifest.sha.short} (${status.live.reason})` };
  }
  let cmp, rules;
  try { [cmp, rules] = await Promise.all([deps.compare(archivedSha, target), deps.rules()]); }
  catch (e) { return { state: "stale", reason: `could not compare the archived ${manifest.sha.short} with ${target.slice(0, 10)} (${e.message}); treat the image as possibly outdated${failNote}` }; }
  if (cmp.status === "identical") return { state: "fresh", reason: `${target.slice(0, 10)} is identical to the archived ${manifest.sha.short}` };
  const cls = classifier(rules);
  const files = cmp.files || [];
  const ui = files.filter((f) => cls(f.filename)).map((f) => f.filename);
  const dir = cmp.status === "ahead" ? `is ${cmp.ahead_by} commit(s) newer than` : cmp.status === "behind" ? `is ${cmp.behind_by} commit(s) older than` : `has diverged from`;
  if (!ui.length && files.length < 300) {
    return { state: "fresh", reason: `${target.slice(0, 10)} ${dir} the archived ${manifest.sha.short}, but none of the ${files.length} changed file(s) is UI-affecting` };
  }
  const list = ui.slice(0, 6).join(", ") + (ui.length > 6 ? `, +${ui.length - 6} more` : "");
  const why = ui.length ? `${ui.length} UI-affecting file(s) changed (${list})` : `the diff has 300+ files, too many to verify`;
  let pend = "";
  if (status?.pending && same(status.pending.sha, target)) pend = `; the live change is known (issue #${status.pending.issue}) but no capture is running`;
  return { state: "stale", reason: `${target.slice(0, 10)} ${dir} the archived ${manifest.sha.short}: ${why}${pend}${failNote}` };
}

async function download(url, file, sha256) {
  if (sha256 && fs.existsSync(file) && crypto.createHash("sha256").update(fs.readFileSync(file)).digest("hex") === sha256) return { path: file, cached: true };
  const res = await fetch(url, { headers: { "User-Agent": "apex-shot" } });
  if (!res.ok) throw new Error("HTTP " + res.status + " for " + url);
  const buf = Buffer.from(await res.arrayBuffer());
  const got = crypto.createHash("sha256").update(buf).digest("hex");
  if (sha256 && got !== sha256) throw new Error(`sha256 mismatch for ${url}: ${got}`);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, buf);
  return { path: file, cached: false };
}

/**
 * A ready capture request for `ref`: a 40-hex sha or a branch (capture-request.mjs parseBody accepts both).
 * A short sha is rejected there, so it is never put in the body (expand it first: resolveCommit).
 */
export function requestHint(ref) {
  const hex = /^[0-9a-f]+$/i.test(ref || "");
  const ok = ref && (!hex || ref.length === 40);
  const body = `ref: ${ok ? ref : ref ? `<full 40-hex sha of ${ref}>` : "<f1-game sha or branch>"}`;
  const label = ref ? (hex ? ref.slice(0, 10) : ref) : "<ref>";
  return {
    issue_url: `https://github.com/${ARCHIVE_REPO}/issues/new?labels=capture-request&title=${encodeURIComponent("Capture " + label)}&body=${encodeURIComponent(body)}`,
    gh: `gh api repos/${ARCHIVE_REPO}/issues -f title='Capture ${label}' -f body='${body}' -f 'labels[]=capture-request'`,
    ...(ok || !ref ? {} : { note: `${ref} is a short sha and could not be expanded (GitHub API): put the full 40-hex sha in the body` }),
  };
}

/** candidates/index.json ids; a missing list (404: no candidate captured yet) is an empty list. */
export async function candidateIds(base) {
  try {
    const res = await fetch(bust(base + "candidates/index.json"), { headers: { "User-Agent": "apex-shot" } });
    if (res.status === 404) return [];
    if (!res.ok) return null;
    const doc = await res.json();
    return Array.isArray(doc) ? doc.map((c) => c && c.id).filter(Boolean) : [];
  } catch { return null; }
}

/** Freshness of a candidate capture: it shows one fixed commit, so only --sha can make it stale. */
export function candidateFreshness(manifest, target) {
  const c = manifest.candidate || {};
  const what = `candidate ${manifest.snapshot} (${c.ref || "?"} @ ${manifest.sha?.short}${c.dirty ? " +uncommitted edits" : ""}, baseline ${c.base_snapshot || "?"})`;
  if (!target || same(manifest.sha?.full, target)) return { state: "fresh", reason: `the image is ${what}` };
  return { state: "stale", reason: `the image is ${what}, not ${target.slice(0, 10)}` };
}

export function manifestUrl(o) {
  return o.base + (o.candidate ? `candidates/${o.candidate}/index.json` : "latest/index.json");
}

export async function run(o) {
  const murl = manifestUrl(o);
  let manifest;
  try { manifest = await getJson(bust(murl)); }
  catch (e) {
    if (!o.candidate) throw e;
    const ids = await candidateIds(o.base);
    const have = ids === null ? "" : ids.length ? ` (have: ${ids.slice(0, 10).join(", ")}${ids.length > 10 ? ", ..." : ""})` : " (there are no candidate captures)";
    throw new Error(`no manifest for candidate ${o.candidate} (${e.message}); candidates: ${o.base}candidates/index.json${have}`);
  }
  let status = null;
  if (!o.candidate) try { status = await getJson(bust(manifest.status_url || o.base + "latest/status.json")); } catch {}
  const all = [...(manifest.screens || []), ...(manifest.hud || [])];
  const out = { state: null, reason: null, screen: o.screen, cell: o.cell, snapshot: manifest.snapshot,
    archived_sha: manifest.sha?.full, target_sha: null, target_source: null, image: null, dom: null,
    review_url: manifest.catalog_url, manifest_url: murl, status_url: o.base + "latest/status.json",
    ...(o.candidate ? { candidate: manifest.candidate || null } : {}),
    ...(o.ref ? { target_ref: o.ref } : {}),
    capture: status ? { state: status.capture?.state, pending: status.pending, last_failure: status.last_failure } : null };
  // --ref and a short --sha become a full sha (a capture request needs one; a branch moves). Not for candidates:
  // their freshness is a prefix match on their own sha.
  let resolveNote = null;
  if (!o.candidate && (o.ref || (o.sha && o.sha.length < 40))) {
    const want = o.ref || o.sha;
    try { o.sha = await resolveCommit(manifest.source_repo || "brycejmurrin/f1-game", want); }
    catch (e) { resolveNote = `could not resolve ${o.ref ? "--ref" : "--sha"} ${want} to a commit (${e.message})`; }
  }
  const screen = all.find((s) => s.id === o.screen);
  const cell = screen?.cells?.[o.cell];
  if (!cell) {
    out.state = "missing";
    if (!screen) {
      const near = all.map((s) => s.id).filter((id) => id.includes(o.screen) || o.screen.includes(id)).slice(0, 8);
      out.reason = `no screen "${o.screen}" in ${o.candidate ? "candidate" : "snapshot"} ${manifest.snapshot}${near.length ? `; similar: ${near.join(", ")}` : ""} (ids: ${manifest.manifest_url || "index.json"} screens[].id)` +
        (o.candidate ? "; a candidate holds only the screens it shot: drop --candidate for the latest snapshot" : "");
    } else {
      const nc = (manifest.not_captured || []).find((x) => x.id === o.screen && x.cells.includes(o.cell));
      out.reason = `screen ${o.screen} has no ${o.cell} image${nc ? " (expected but not captured)" : ""}; cells: ${Object.keys(screen.cells).join(", ") || "none"}`;
    }
    out.request_capture = requestHint(o.sha || o.ref);
    if (resolveNote) out.resolve_error = resolveNote;
    return out;
  }
  let target = o.sha, src = o.ref ? `--ref ${o.ref}` : "--sha";
  if (o.ref && !o.sha) { target = null; src = resolveNote; }
  if (o.candidate) {
    out.target_sha = target || manifest.sha?.full; out.target_source = target ? "--sha" : "candidate";
    Object.assign(out, candidateFreshness(manifest, target));
    out.image = { url: cell.url, sha256: cell.sha256, width: cell.width, height: cell.height, changed_since_previous: cell.changed_since_previous, path: null };
    await fetchFiles(o, cell, out, `--cand-${o.candidate}`);
    return out;
  }
  if (!target && !o.ref) {
    src = "live";
    try { target = await liveSha(manifest.live_url || "https://brycejmurrin.github.io/f1-game/"); }
    catch (e) { target = status?.live?.sha || null; src = target ? `live per status.json at ${status.live.checked_at} (${e.message})` : `live sha unknown: ${e.message}`; }
  }
  out.target_sha = target; out.target_source = src;
  let rulesDoc = null;
  const f = await freshness({ manifest, status, target, targetSource: src, deps: {
    compare: (a, b) => compare(manifest.source_repo || "brycejmurrin/f1-game", a, b),
    rules: async () => (rulesDoc ||= await getJson(manifest.ui_rules_url || o.base + "latest/ui-rules.json")),
  } });
  Object.assign(out, { state: f.state, reason: f.reason }, f.run ? { run_url: f.run } : {});
  if (f.state === "stale") out.request_capture = requestHint(target || o.ref);
  if (resolveNote) out.resolve_error = resolveNote;
  out.image = { url: cell.url, sha256: cell.sha256, width: cell.width, height: cell.height, changed_since_previous: cell.changed_since_previous, path: null };
  await fetchFiles(o, cell, out, "");
  return out;
}

async function fetchFiles(o, cell, out, suffix) {
  const stem = path.join(o.out, `${o.screen}--${o.cell.replace("/", "-")}${suffix}`);
  if (o.download) out.image.path = (await download(cell.url, stem + ".webp", cell.sha256)).path;
  if (o.dom) {
    if (cell.dom_url) {
      out.dom = { url: cell.dom_url, sha256: cell.dom_sha256, nodes: cell.dom_nodes, path: null };
      if (o.download) out.dom.path = (await download(cell.dom_url, stem + ".dom.json", cell.dom_sha256)).path;
    } else out.dom = { url: null, note: "this snapshot has no DOM outline for this cell" };
  }
}

// Runs as a CLI unless imported by the archive's tests (APEX_SHOT_LIB=1). Works from a file or stdin ("-").
if (!process.env.APEX_SHOT_LIB) {
  const argv = process.argv.slice(2);
  const o = parseArgs(argv);
  if (o.help) { process.stdout.write(HELP + "\n"); process.exit(0); }
  run(o).then((r) => { process.stdout.write(JSON.stringify(r, null, 1) + "\n"); process.exit(EXIT[r.state] ?? 1); },
    (e) => { process.stdout.write(JSON.stringify({ state: "error", reason: e.message }) + "\n"); process.exit(1); });
}
