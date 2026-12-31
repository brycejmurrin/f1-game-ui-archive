// scripts/ops/health_check.mjs + .github/workflows/health.yml (review #77 finding 8).
// Every check gets a passing and a failing fixture; gather() runs end to end over a fake
// network (no network in tests/); the rolling-issue plan is pinned (one issue, edits, a
// comment only on a state change, close on all-pass).
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  LIMITS, FOOTER, MARKER, manifestImageUrls, sample, checkSite, checkDegraded, checkRepeats, checkFreshness, checkCaptures, checkLand,
  checkStorage, checkRetention, checkFlakes, checkDispatch, checkLint, checkDomOwners, renderSummary, renderIssueBody, failingIdsFromBody, planIssue,
  gather, setIo, applyIssuePlan,
} from "../scripts/ops/health_check.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const H = 3600e3;
const NOW = Date.parse("2026-12-19T13:23:00Z");
const iso = (hoursAgo) => new Date(NOW - hoursAgo * H).toISOString();
const A = "a".repeat(40), B = "b".repeat(40);
const BASE = "https://example.test/archive/";

const MANIFEST = {
  schema: 1,
  sha: { full: A, short: A.slice(0, 10) },
  screens: [
    { id: "title", cells: { "default/landscape": { url: BASE + "assets/1.webp" }, "bryce/portrait": { url: "../assets/2.webp" } } },
    { id: "garage", cells: { "default/landscape": { url: BASE + "assets/1.webp" } } },
  ],
  hud: [{ id: "hudmock-shipped-chase", cells: { "default/desktop": { url: BASE + "assets/3.webp" } } }],
};

// ---------------------------------------------------------------- site

test("manifestImageUrls: screens + hud, resolved against the manifest URL, unique", () => {
  assert.deepEqual(manifestImageUrls(MANIFEST, BASE + "latest/index.json"),
    [BASE + "assets/1.webp", BASE + "assets/2.webp", BASE + "assets/3.webp"]);
  assert.deepEqual(manifestImageUrls({}, BASE), []);
});

test("sample is deterministic per seed, bounded, and a subset", () => {
  const xs = Array.from({ length: 100 }, (_, i) => i);
  const a = sample(xs, 20, "2026-12-19"), b = sample(xs, 20, "2026-12-19");
  assert.deepEqual(a, b);
  assert.equal(new Set(a).size, 20);
  assert.ok(a.every((x) => xs.includes(x)));
  assert.notDeepEqual(a, sample(xs, 20, "2026-12-20"));
  assert.equal(sample([1, 2], 20, "x").length, 2);
});

test("site: pass when latest/, index.json and sampled images are 200", () => {
  const r = checkSite({ latest: { status: 200 }, manifest: { status: 200 }, imageCount: 3,
    images: [{ url: "u1", status: 200 }, { url: "u2", status: 200 }] });
  assert.equal(r.status, "pass");
  assert.match(r.detail, /2\/2 sampled of 3 images/);
});

test("site: fail on a 404 manifest, a missing latest/, a broken image or an empty manifest", () => {
  const r = checkSite({ latest: { status: 404 }, manifest: { status: 404 }, imageCount: 0, images: [] });
  assert.equal(r.status, "fail");
  assert.deepEqual(r.items, ["latest/ returned 404", "latest/index.json returned 404"]);
  const img = checkSite({ latest: { status: 200 }, manifest: { status: 200 }, imageCount: 5, images: [{ url: "u", status: 404 }, { url: "v", status: null }] });
  assert.equal(img.status, "fail");
  assert.deepEqual(img.items, ["u returned 404", "v returned no response"]);
  assert.equal(checkSite({ latest: { status: 200 }, manifest: { status: 200 }, imageCount: 0, images: [] }).status, "fail");
  assert.equal(checkSite({ latest: { status: 200 }, manifest: { status: 200, error: "not JSON" }, imageCount: 0 }).status, "fail");
});

// ---------------------------------------------------------------- freshness

const detect = (o = {}) => ({ deployed_sha: B, deployed_sha_source: "live site meta apex-sha", ui_changed: true, last_sha: A, reason: "3 UI files changed", ...o });

const lostCell = (id, n, state = "carried") => ({ id, cell: "bryce/desktop", state, from: state === "carried" ? "2026-12-23-aaaaaaaaaa" : null, reason: "page.click: Timeout 30000ms exceeded.", in_a_row: n });

test("degraded: every carried or missing cell of the latest snapshot is listed; none passes, also for older manifests", () => {
  assert.equal(checkDegraded({ snapshot: "s" }).status, "pass");
  assert.equal(checkDegraded({ snapshot: "s", degraded: null }).status, "pass");
  assert.equal(checkDegraded(null).status, "warn");
  const r = checkDegraded({ snapshot: "s", degraded: { limit: 20, report_after: 3, cells: [lostCell("garage", 1), lostCell("newone", 2, "missing")] } });
  assert.equal(r.status, "fail");
  assert.match(r.detail, /2 cell\(s\) not shot at its SHA \(1 carried, 1 missing; limit 20\)/);
  assert.match(r.items[0], /`garage` bryce\/desktop: older image, from `2026-12-23-aaaaaaaaaa` \(page\.click/);
  assert.match(r.items[1], /`newone` bryce\/desktop: missing, no image, 2 snapshots in a row/);
  assert.match(renderIssueBody([r]), /`garage`[\s\S]*`newone`/, "the issue lists them");
});

test("repeats: a cell lost in 3 snapshots in a row is named, and that comments on the open issue", () => {
  const m = (n) => ({ snapshot: "s", degraded: { limit: 20, report_after: 3, cells: [lostCell("garage", n), lostCell("title", 1)] } });
  assert.equal(checkRepeats(m(2)).status, "pass");
  assert.equal(checkRepeats({ snapshot: "s" }).status, "pass");
  const r = checkRepeats(m(3));
  assert.equal(r.status, "fail");
  assert.match(r.detail, /^garage bryce\/desktop: not shot in 3 or more/);
  assert.equal(r.items.length, 1);
  const open = [{ number: 88, body: renderIssueBody([checkDegraded(m(2)), checkRepeats(m(2))]) }];
  assert.match(planIssue(open, [checkDegraded(m(3)), r]).comment, /Now failing: Repeatedly lost cells/);
});

test("freshness: pass when the archive is at the live sha", () => {
  assert.equal(checkFreshness({ archivedSha: B, detect: detect(), now: NOW }).status, "pass");
});

test("freshness: a non-UI deploy is fine however old", () => {
  const r = checkFreshness({ archivedSha: A, detect: detect({ ui_changed: false, reason: "no UI files changed" }), liveSince: iso(30), now: NOW });
  assert.equal(r.status, "pass");
  assert.match(r.detail, /non-UI deploy/);
});

test("freshness: normal pacing (2 h pause + 2 h 15 to the next scheduled run + 80 min capture) stays green, longer fails", () => {
  const f = { archivedSha: A, detect: detect(), now: NOW, paceHours: 2 };
  assert.equal(checkFreshness({ ...f, liveSince: iso(5.6) }).status, "pass");
  const r = checkFreshness({ ...f, liveSince: iso(6.1) });
  assert.equal(r.status, "fail");
  assert.match(r.detail, /> 6 h without a capture/);
});

test("freshness: without pacing a UI change live < 4 h passes (capture in flight), > 4 h fails", () => {
  assert.equal(checkFreshness({ archivedSha: A, detect: detect(), liveSince: iso(2.5), now: NOW }).status, "pass");
  const r = checkFreshness({ archivedSha: A, detect: detect({ ui_changed: "true" }), liveSince: iso(4.5), now: NOW });
  assert.equal(r.status, "fail");
  assert.match(r.detail, /live for 4\.5 h/);
});

test("freshness: detector failure fails; unverified live sha and unknown deploy time warn", () => {
  assert.equal(checkFreshness({ archivedSha: A, detect: { error: "boom" }, now: NOW }).status, "fail");
  assert.equal(checkFreshness({ archivedSha: A, detect: null, now: NOW }).status, "fail");
  assert.equal(checkFreshness({ archivedSha: null, detect: detect(), now: NOW }).status, "fail");
  assert.equal(checkFreshness({ archivedSha: A, detect: detect({ deployed_sha_source: "latest commit on x (unverified)" }), liveSince: iso(9), now: NOW }).status, "warn");
  assert.equal(checkFreshness({ archivedSha: A, detect: detect(), liveSince: null, now: NOW }).status, "warn");
});

// ---------------------------------------------------------------- captures

const run = (o) => ({ workflow: "detect-ui-changes.yml", id: 1, conclusion: "success", created_at: iso(1), html_url: "https://gh/run/1", ...o });

test("captures: pass with no failures in 24 h and a recent capture", () => {
  const r = checkCaptures({ runs: [run({}), run({ conclusion: "cancelled" }), run({ conclusion: "failure", created_at: iso(30) })], lastSuccess: iso(5), detect: detect(), now: NOW });
  assert.equal(r.status, "pass", r.items.join("; "));
});

test("captures: each failed run in 24 h is listed with its reason", () => {
  const r = checkCaptures({ runs: [run({ id: 7, conclusion: "failure", reason: "gate › Split into shoot batches" }), run({ id: 8, conclusion: "startup_failure", reason: "startup failure (no jobs ran)" })], lastSuccess: iso(5), detect: detect(), now: NOW });
  assert.equal(r.status, "fail");
  assert.equal(r.items.length, 2);
  assert.match(r.items[0], /run 7.*failure: gate › Split into shoot batches/);
  assert.match(r.items[1], /startup_failure: startup failure/);
});

test("captures: an old last capture fails only when the UI changed since", () => {
  const old = { runs: [], lastSuccess: iso(8 * 24), now: NOW };
  const r = checkCaptures({ ...old, detect: detect() });
  assert.equal(r.status, "fail");
  assert.match(r.items[0], /8\.0 d old/);
  assert.equal(checkCaptures({ ...old, detect: detect({ ui_changed: false }) }).status, "pass");
  assert.equal(checkCaptures({ runs: [], lastSuccess: null, detect: detect(), now: NOW }).status, "fail");
});

// ---------------------------------------------------------------- land

const pr = (o) => ({ number: 5, title: "t", html_url: "https://gh/pr/5", draft: false, labels: ["land"], checksGreen: true, labeledAt: iso(3), greenSince: iso(2.5), ...o });

test("land: pass with healthy runs and PRs that are young, red, held or drafts", () => {
  const r = checkLand({ runs: [run({ workflow: "land.yml" }), run({ conclusion: "failure", created_at: iso(25) })],
    prs: [pr({ greenSince: iso(1) }), pr({ checksGreen: false }), pr({ labels: ["land", "hold"] }), pr({ draft: true })], now: NOW });
  assert.equal(r.status, "pass", r.items.join("; "));
});

test("land: fail on a crashed Land run and on a PR green with `land` for > 2 h", () => {
  const r = checkLand({ runs: [run({ id: 9, conclusion: "startup_failure", reason: "startup failure (no jobs ran)" })], prs: [pr({})], now: NOW });
  assert.equal(r.status, "fail");
  assert.equal(r.items.length, 2);
  assert.match(r.items[0], /Land \[run 9\]/);
  assert.match(r.items[1], /#5 green with `land` for 2\.5 h/);
  // labelled late: the clock starts at the label
  assert.equal(checkLand({ runs: [], prs: [pr({ labeledAt: iso(1), greenSince: iso(10) })], now: NOW }).status, "pass");
});

// ---------------------------------------------------------------- storage, retention, flakes

test("storage: under 700 MiB passes, at or over fails, missing report fails", () => {
  assert.equal(checkStorage({ artifactMiB: 81.06 }).status, "pass");
  assert.equal(checkStorage({ artifactMiB: 700 }).status, "fail");
  assert.equal(checkStorage({ error: "no file" }).status, "fail");
  assert.equal(checkStorage(null).status, "fail");
});

test("retention: exactly keep_snapshots passes, more or fewer fails", () => {
  assert.equal(checkRetention({ keep: 1, ids: ["2026-12-19-aaaaaaaaaa"] }).status, "pass");
  const r = checkRetention({ keep: 1, ids: ["2026-12-19-aaaaaaaaaa", "2026-12-19-bbbbbbbbbb"] });
  assert.equal(r.status, "fail");
  assert.equal(r.items.length, 2);
  assert.equal(checkRetention({ keep: 1, ids: [] }).status, "fail");
});

test("retention: candidate count and oldest age; past candidate_ttl_days warns, never masks a fail", () => {
  const cands = [{ id: "c-new", capturedAt: iso(30) }, { id: "c-old", capturedAt: iso(9 * 24) }, { id: "c-undated", capturedAt: null }];
  const ok = checkRetention({ keep: 1, ids: ["s"], ttlDays: 7, candidates: [cands[0]], now: NOW });
  assert.equal(ok.status, "pass");
  assert.match(ok.detail, /1 candidate\(s\), oldest 30\.0 h/);
  const w = checkRetention({ keep: 1, ids: ["s"], ttlDays: 7, candidates: cands, now: NOW });
  assert.equal(w.status, "warn");
  assert.match(w.detail, /3 candidate\(s\), oldest 9\.0 d \(1 past the 7 d candidate TTL/);
  assert.deepEqual(w.items, ["`site/candidates/c-old` 9.0 d old"]);
  assert.equal(checkRetention({ keep: 1, ids: [], ttlDays: 7, candidates: cands, now: NOW }).status, "fail");
  assert.match(checkRetention({ keep: 1, ids: ["s"], candidates: [], now: NOW }).detail, /no candidates/);
});

test("dispatch: a repository_dispatch run in 7 d passes; none fails unless f1-game did not deploy", () => {
  assert.equal(checkDispatch({ lastDispatch: iso(30), now: NOW }).status, "pass");
  const dead = checkDispatch({ lastDispatch: iso(8 * 24), lastDeploy: iso(5), now: NOW });
  assert.equal(dead.status, "fail");
  assert.match(dead.detail, /8\.0 d ago .*f1-game deployed 5\.0 h ago.*dispatch token/);
  assert.equal(checkDispatch({ lastDispatch: null, lastDeploy: iso(1), now: NOW }).status, "fail");
  assert.equal(checkDispatch({ lastDispatch: iso(8 * 24), lastDeploy: undefined, now: NOW }).status, "fail");
  const quiet = checkDispatch({ lastDispatch: iso(10 * 24), lastDeploy: iso(9 * 24), now: NOW });
  assert.equal(quiet.status, "pass");
  assert.match(quiet.detail, /no Pages deploy in 7 d/);
  assert.equal(checkDispatch({ lastDispatch: null, lastDeploy: null, now: NOW }).status, "pass");
});

test("lint: every cell linted passes; lint.off in a part or no lint page fails; other gaps warn", () => {
  const meta = { lint: { path: "lint/" }, stats: { lint_total: 509 } };
  const ok = checkLint({ id: "s", meta, lint: { not_linted: [], cells_without_lint: 0 } });
  assert.equal(ok.status, "pass");
  assert.match(ok.detail, /509 findings/);
  const off = checkLint({ id: "s", meta, lint: { cells_without_lint: 22,
    not_linted: [{ part: "desktop-b3", cells: 22, reason: "lint off: probe missing" }] } });
  assert.equal(off.status, "fail");
  assert.match(off.detail, /lint was off in 1 part/);
  assert.deepEqual(off.items, ["desktop-b3: 22 cell(s), lint off: probe missing"]);
  assert.equal(checkLint({ id: "s", meta: { stats: {} }, lint: null }).status, "fail");
  assert.equal(checkLint({ id: "s", meta, lint: null }).status, "fail");
  assert.equal(checkLint({ id: "s", meta, lint: { cells_without_lint: 2, not_linted: [{ part: "p", cells: 2, reason: "no lint.json" }] } }).status, "warn");
  assert.equal(checkLint({ id: null }).status, "warn");
});

test("domowners: --check exit 0 passes, out of date fails, a fetch error warns", () => {
  assert.equal(checkDomOwners({ status: 0, output: "dom-owners.json up to date\n" }).status, "pass");
  const stale = checkDomOwners({ status: 1, output: "dom-owners.json is out of date: run node scripts/capture/sync-dom-owners.mjs\n" });
  assert.equal(stale.status, "fail");
  assert.match(stale.detail, /sync-dom-owners\.mjs/);
  const net = checkDomOwners({ status: 1, output: "sync-dom-owners failed: HTTP 503 for https://raw..." });
  assert.equal(net.status, "warn");
  assert.match(net.detail, /HTTP 503/);
});

test("flakes: rate over judged runs; warn > 20 %, fail >= 50 % with >= 4 runs", () => {
  const runs = (ok, bad, other = 0) => [
    ...Array.from({ length: bad }, (_, i) => ({ id: i, html_url: "u", conclusion: "failure" })),
    ...Array.from({ length: ok }, (_, i) => ({ id: 100 + i, html_url: "u", conclusion: "success" })),
    ...Array.from({ length: other }, (_, i) => ({ id: 200 + i, html_url: "u", conclusion: "cancelled" })),
  ];
  const pass = checkFlakes(runs(19, 1, 5));
  assert.equal(pass.status, "pass");
  assert.match(pass.detail, /1\/20 .* \(5%\)/);
  assert.equal(checkFlakes(runs(15, 5)).status, "warn");
  const fail = checkFlakes(runs(10, 10));
  assert.equal(fail.status, "fail");
  assert.equal(fail.items.length, 10);
  assert.equal(checkFlakes(runs(1, 2)).status, "warn", "too few runs to fail");
  assert.equal(checkFlakes([]).status, "warn");
});

// ---------------------------------------------------------------- summary + issue plan

const R = (id, status) => ({ id, title: id.toUpperCase(), status, detail: id + " detail", items: status === "fail" ? [id + " item"] : [] });
const ALL_PASS = ["site", "freshness", "captures"].map((id) => R(id, "pass"));

test("summary: one table row per check, failing items listed", () => {
  const s = renderSummary([R("site", "fail"), R("storage", "pass"), R("flakes", "warn")], { when: "now" });
  assert.match(s, /\| SITE \| ❌ fail \| site detail \|/);
  assert.match(s, /\| STORAGE \| ✅ pass \|/);
  assert.match(s, /\| FLAKES \| ⚠️ warn \|/);
  assert.match(s, /### SITE\n- site item/);
});

test("issue body: marker, failing ids, footer", () => {
  const body = renderIssueBody([R("site", "fail"), R("land", "fail"), R("storage", "pass")], { when: "now", runUrl: "https://run" });
  assert.ok(body.startsWith(MARKER));
  assert.deepEqual(failingIdsFromBody(body), ["site", "land"]);
  assert.ok(body.endsWith(FOOTER));
  assert.match(body, /\[run\]\(https:\/\/run\)/);
  assert.equal(failingIdsFromBody("no marker"), null);
});

test("issue plan: all pass and no issue -> nothing", () => {
  assert.deepEqual(planIssue([], ALL_PASS), { action: "none" });
});

test("issue plan: first failure opens ONE issue", () => {
  const p = planIssue([], [R("site", "fail"), ...ALL_PASS.slice(1)]);
  assert.equal(p.action, "create");
  assert.match(p.body, /archive-health-failing: site -->/);
});

test("issue plan: same failures -> edit body, no comment; identical body -> no edit", () => {
  const results = [R("site", "fail"), ...ALL_PASS.slice(1)];
  const old = renderIssueBody(results, { when: "yesterday" });
  const p = planIssue([{ number: 4, body: old }], results, { when: "today" });
  assert.equal(p.action, "edit");
  assert.equal(p.number, 4);
  assert.equal(p.comment, null, "no daily comment");
  assert.match(p.body, /today/);
  const same = planIssue([{ number: 4, body: renderIssueBody(results, { when: "today" }) }], results, { when: "today" });
  assert.equal(same.body, null);
  assert.equal(same.comment, null);
});

test("issue plan: changed failing set -> edit plus one short comment", () => {
  const old = renderIssueBody([R("site", "fail"), R("land", "fail")], {});
  const p = planIssue([{ number: 4, body: old }], [R("site", "fail"), R("land", "pass"), R("storage", "fail")]);
  assert.equal(p.action, "edit");
  assert.equal(p.comment, "Now failing: STORAGE. Recovered: LAND." + FOOTER);
});

test("issue plan: all pass with an open issue -> comment and close; oldest issue wins, PRs ignored", () => {
  const p = planIssue([{ number: 9, body: "" }, { number: 3, body: "" }, { number: 1, body: "", pull_request: {} }], ALL_PASS);
  assert.equal(p.action, "close");
  assert.equal(p.number, 3);
  assert.ok(p.comment.endsWith(FOOTER));
});

test("applyIssuePlan: create adds the label then the issue; close comments then closes", async () => {
  const calls = [];
  setIo({ ghWrite: async (m, p, b) => { calls.push([m, p, b]); if (p.endsWith("/labels")) { const e = new Error("exists"); e.status = 422; throw e; } return { number: 12 }; } });
  assert.equal(await applyIssuePlan({ action: "create", title: "t", body: "b" }, { repo: "o/r" }), "issue: opened #12");
  assert.deepEqual(calls.map((c) => c[0] + " " + c[1]), ["POST /repos/o/r/labels", "POST /repos/o/r/issues"]);
  assert.deepEqual(calls[1][2].labels, ["archive-health"]);
  calls.length = 0;
  await applyIssuePlan({ action: "close", number: 3, comment: "c" }, { repo: "o/r" });
  assert.deepEqual(calls.map((c) => c[0] + " " + c[1]), ["POST /repos/o/r/issues/3/comments", "PATCH /repos/o/r/issues/3"]);
  calls.length = 0;
  await applyIssuePlan({ action: "edit", number: 3, body: null, comment: null }, { repo: "o/r" });
  assert.equal(calls.length, 0, "unchanged issue: no API write");
  assert.match(await applyIssuePlan({ action: "edit", number: 3, body: "x" }, { dryRun: true }), /dry run/);
  assert.equal(calls.length, 0);
});

// ---------------------------------------------------------------- gather end to end (fake network)

function fakeRoot(snapshots, { lintOff = false, candidates = [] } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "health-"));
  fs.mkdirSync(path.join(dir, "config"));
  fs.copyFileSync(path.join(ROOT, "config/ui-paths.json"), path.join(dir, "config/ui-paths.json"));
  fs.copyFileSync(path.join(ROOT, "config/capture.json"), path.join(dir, "config/capture.json"));
  fs.writeFileSync(path.join(dir, "config/retention.json"), JSON.stringify({ keep_snapshots: 1, candidate_ttl_days: 7 }));
  for (const s of snapshots) {
    const d = path.join(dir, "site/snapshots", s);
    fs.mkdirSync(path.join(d, "lint"), { recursive: true });
    fs.writeFileSync(path.join(d, "meta.json"), JSON.stringify({ lint: { path: "lint/" }, stats: { lint_total: 3 } }));
    fs.writeFileSync(path.join(d, "lint/lint.json"), JSON.stringify(lintOff
      ? { cells_without_lint: 4, not_linted: [{ part: "landscape-b1", cells: 4, reason: "lint off: no PROBE" }] }
      : { cells_without_lint: 0, not_linted: [] }));
  }
  for (const [id, h] of candidates) {
    fs.mkdirSync(path.join(dir, "site/candidates", id), { recursive: true });
    fs.writeFileSync(path.join(dir, "site/candidates", id, "meta.json"), JSON.stringify({ captured_at_utc: iso(h) }));
  }
  return dir;
}

function fakeNet({ manifest = MANIFEST, failedDetect = false, imageStatus = 200, dispatchHoursAgo = 20, domOwners = 0 } = {}) {
  const resp = (status, body = "", headers = {}) => ({ status, ok: status < 400, text: async () => body, headers: { get: (k) => headers[k.toLowerCase()] ?? null } });
  return {
    fetch: async (url, opt = {}) => {
      if (url.startsWith(BASE + "latest/index.json")) return manifest ? resp(200, JSON.stringify(manifest)) : resp(404);
      if (url === BASE + "latest/") return resp(200, "<html>");
      if (url.startsWith(BASE + "assets/")) return resp(imageStatus);
      if (url.startsWith("https://brycejmurrin.github.io/f1-game/")) return resp(200, "", { "last-modified": new Date(NOW - 7 * H).toUTCString() });
      throw new Error("unexpected fetch " + url + " " + opt.method);
    },
    run: () => (domOwners === 0
      ? { status: 0, output: "dom-owners.json up to date\n" }
      : { status: 1, output: "dom-owners.json is out of date: run node scripts/capture/sync-dom-owners.mjs\n" }),
    gh: async (p) => {
      if (/detect-ui-changes\.yml\/runs\?event=repository_dispatch/.test(p)) {
        return { workflow_runs: dispatchHoursAgo == null ? [] : [{ id: 5, created_at: iso(dispatchHoursAgo) }] };
      }
      if (/\/repos\/brycejmurrin\/f1-game\/deployments\?environment=github-pages/.test(p)) return [{ created_at: iso(5) }];
      if (/\/workflows\/detect-ui-changes\.yml\/runs/.test(p)) {
        return { workflow_runs: failedDetect ? [{ id: 77, conclusion: "failure", created_at: iso(2), html_url: "https://gh/77" }] : [] };
      }
      if (/\/workflows\/(capture-snapshot|land)\.yml\/runs/.test(p)) return { workflow_runs: [] };
      if (/\/runs\/77\/jobs/.test(p)) return { jobs: [{ name: "detect", conclusion: "failure", steps: [{ name: "Run detector", conclusion: "failure" }] }] };
      if (/commits\?path=state\/last-capture\.json/.test(p)) return [{ commit: { committer: { date: iso(6) } } }];
      if (/\/pulls\?state=open/.test(p)) return [{ number: 1, labels: [{ name: "bug" }] }];
      if (/\/workflows\/test\.yml\/runs/.test(p)) return { workflow_runs: [{ id: 1, html_url: "u1" }, { id: 2, html_url: "u2" }] };
      if (/\/runs\/[12]\/jobs/.test(p)) return { jobs: [{ name: "Unit tests (no browser)", conclusion: "success" }, { name: "Capture self-test (real browser, same SHA twice)", conclusion: "success" }] };
      throw new Error("unexpected gh " + p);
    },
  };
}

test("gather: a healthy archive passes every check", async () => {
  setIo(fakeNet());
  const root = fakeRoot(["2026-12-19-aaaaaaaaaa"]);
  const res = await gather({ detect: detect({ deployed_sha: A }), storage: { artifactMiB: 81 }, now: NOW, siteUrl: BASE, root });
  assert.deepEqual(res.map((r) => r.id), ["site", "degraded", "repeats", "freshness", "captures", "land", "storage", "retention", "dispatch", "lint", "domowners", "flakes"]);
  assert.deepEqual(res.filter((r) => r.status !== "pass").map((r) => `${r.id}: ${r.detail}`), []);
  assert.match(res[0].detail, /3\/3 sampled of 3 images/);
});

test("gather: a broken archive fails site, freshness, captures, storage, retention, dispatch, lint, domowners", async () => {
  setIo(fakeNet({ failedDetect: true, imageStatus: 404, dispatchHoursAgo: 8 * 24, domOwners: 1 }));
  const root = fakeRoot(["2026-12-18-aaaaaaaaaa", "2026-12-19-bbbbbbbbbb"], { lintOff: true, candidates: [["old", 9 * 24]] });
  const res = await gather({ detect: detect(), storage: { error: "missing" }, now: NOW, siteUrl: BASE, root });
  const byId = Object.fromEntries(res.map((r) => [r.id, r]));
  assert.equal(byId.site.status, "fail");
  assert.equal(byId.freshness.status, "fail", byId.freshness.detail); // live 7 h (Last-Modified), UI changed
  assert.match(byId.freshness.detail, /live for 7\.0 h/);
  assert.equal(byId.captures.status, "fail");
  assert.match(byId.captures.items[0], /run 77.*detect › Run detector/);
  assert.equal(byId.land.status, "pass");
  assert.equal(byId.storage.status, "fail");
  assert.equal(byId.retention.status, "fail");
  assert.match(byId.retention.detail, /1 candidate\(s\), oldest 9\.0 d/);
  assert.equal(byId.dispatch.status, "fail", byId.dispatch.detail);
  assert.match(byId.dispatch.detail, /f1-game deployed 5\.0 h ago/);
  assert.equal(byId.lint.status, "fail");
  assert.match(byId.lint.detail, /2026-12-19-bbbbbbbbbb: lint was off/); // newest snapshot (no state file)
  assert.equal(byId.domowners.status, "fail");
  assert.equal(byId.flakes.status, "pass");
});

test("gather: a check that throws is reported as failing, the others still run", async () => {
  const net = fakeNet();
  setIo({ ...net, gh: async (p) => { if (/pulls\?state=open/.test(p)) throw new Error("API down"); return net.gh(p); } });
  const res = await gather({ detect: detect({ deployed_sha: A }), storage: { artifactMiB: 1 }, now: NOW, siteUrl: BASE, root: fakeRoot(["x"]) });
  const land = res.find((r) => r.id === "land");
  assert.equal(land.status, "fail");
  assert.match(land.detail, /check crashed: API down/);
  assert.equal(res.length, 12);
});

// ---------------------------------------------------------------- workflow shape

test("health.yml: daily ~13:23 UTC + dispatch, read-only token except issues: write, runs the checker", () => {
  const wf = fs.readFileSync(path.join(ROOT, ".github/workflows/health.yml"), "utf8");
  assert.match(wf, /^ {2}schedule:\n {4}- cron: "23 13 \* \* \*"$/m);
  assert.match(wf, /^ {2}workflow_dispatch:\s*$/m);
  const perms = wf.match(/^permissions:\n((?: {2}.*\n)+)/m)[1];
  const writes = [...perms.matchAll(/^ {2}([\w-]+): write$/gm)].map((m) => m[1]);
  assert.deepEqual(writes, ["issues"]);
  assert.doesNotMatch(wf.replace(/^permissions:[\s\S]*?\n(?=\S)/m, ""), /permissions:/, "no job widens the token");
  assert.match(wf, /persist-credentials: false/);
  assert.doesNotMatch(wf, /git push|git commit|secrets\./, "never pushes, no secrets");
  assert.match(wf, /detect-ui-changes\.mjs --json-only/);
  assert.match(wf, /storage_report\.py "\$pages" --json-out storage\.json/);
  assert.match(wf, /health_check\.mjs --detect detect\.json --storage storage\.json [^\n]*--issue/);
  assert.match(wf, /sync-dom-owners\.mjs --check/, "the header names the dom-owners check");
  assert.equal(LIMITS.storageWarnMiB, 700);
});
