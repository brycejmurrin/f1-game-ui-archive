// node --test tests/*.test.mjs  — scripts/capture/detect-ui-changes.mjs: UI path rules and the SHA override. No network.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import {
  isUiPath, classifyPath, ownerPathsFromBaseline, resolveDeployedSha, changedFiles, compareFileList, COMPARE_FILE_CAP, detect, setIo,
} from "../scripts/capture/detect-ui-changes.mjs";
import { buildOwnersDoc } from "../scripts/capture/sync-dom-owners.mjs";
import { detectorFullReason, plan } from "../scripts/capture/plan.mjs";

// Real f1-game paths (tree at claude/f1-game-project-26h3ng, Dec 18 2026).
const UI = [
  "index.html", "css/hud.css", "js/ui/hud.js", "js/garage/arrival.js", "js/overlay/feed.js",
  "js/career/career-ui.js", "js/career/season-ui.js", "js/career/career-guide.js", "js/core/menu-sheet-gate.js",
  "js/input/pad-menu.js", "js/xr/xr-ui.js", "js/audio/panel.js", "js/camera/flyby-panel.js", "js/lighting/tuner-panel.js",
  "js/data/settings-defaults.js", "js/race/race-settings.js", "js/net/phone-pairing-ui.js",
  // DOM-building UI modules the old substring patterns missed:
  "js/data/hub.js", "js/data/schedule.js", "js/data/teams.js", "js/data/telemetry-view.js",
  "js/race/ceremony.js", "js/race/retired-card.js", "js/race/parc-ferme.js", "js/race/podium-beat.js",
  "js/career/custom-team.js", "js/career/badges.js", "js/net/lobby.js", "js/learn-drills/drill-card.js",
  "js/learn-drills/aero.js", "js/input/touch-button-actions.js", "js/camera/cam-picker.js", "js/camera/flyby-editor.js",
  // #46: DOM owners in f1-game's dom-ownership baseline whose names carry no UI word (config/dom-owners.json):
  "js/camera/cockpit-opts.js", "js/input/steer-tuning.js", "js/audio/spotify.js", "js/xr/xr-opts.js",
  "js/race/driving-coach-boot.js", "js/race/driving-coach.js", "js/camera/cam-tuner-boot.js", "js/lighting/tuner-boot.js",
  "js/audio/music-lib.js", "js/audio/driving-cues.js", "js/perf/quality-preset.js", "js/race/lap-retry.js",
  "js/input/input.js", "js/input/pedal-travel.js", "js/camera/mode-switch.js", "js/career/experience.js",
  "js/race/replay-broadcast.js", "js/fx/visor-optics.js", "js/camera/cockpit-preview.js", "js/camera/feel.js",
  "js/render/renderer-boot.js",
  // #46: track hero stills (select + career screens) and the controller page's script:
  "assets/stills/monza.webp", "js/input/phone-pad-page.js",
];
const NOT_UI = [
  // engine files whose names merely contain "ui" (b-ui-ld, circ-ui-t), "theme" or "select":
  "js/track/build-client.js", "js/track/build-worker.js", "js/track/core/build-run.js", "js/track/scenery/build-props.js",
  "js/track/scenery/circuit-kit.js", "js/track/scenery/themes.js", "js/track/circuit-elevations.js",
  "js/data/circuit-lore.js", "js/render/shared/lod-select.js", "js/perf/menu-teardown.js", "js/perf/title-warm.js",
  "js/physics/tyre-model.js", "js/circuits/monza.js", "js/race/pit-lane.js", "js/race/marshal-panels.js", "js/agent/apex-lobby.js",
  "tests/unit/hud-arrange-create.test.mjs", "tools/ui/layout-audit.mjs", "docs/ARCHITECTURE.md", "js/circuits/AGENTS.md",
  // #46: never shipped (f1-game STAGE_EXCLUDE), and harness-only or canvas-only DOM owners:
  "assets/atlases/atlas-arch-albedo.png", "assets/icons/lucide-LICENSE.txt", "js/agent/apex.js", "js/perf/bench-run.js",
  "js/perf/soak-run.js", "js/car/car-draw.js", "js/fx/droplets.js",
];

test("UI path rules match real f1-game UI modules", () => {
  assert.deepEqual(UI.filter((p) => !isUiPath(p)), []);
});

test("UI path rules do not flag track-engine files as UI", () => {
  assert.deepEqual(NOT_UI.filter((p) => isUiPath(p)), []);
});

test("SHA override must be a full 40-hex commit id", async () => {
  const saved = process.env.DETECT_DEPLOYED_SHA;
  try {
    process.env.DETECT_DEPLOYED_SHA = "ABCDEF0123".repeat(4);
    assert.equal((await resolveDeployedSha()).sha, "abcdef0123".repeat(4));
    for (const bad of ["abcdef0123", "main", "claude/f1-game-project-26h3ng", "g".repeat(40), " " + "a".repeat(40)]) {
      process.env.DETECT_DEPLOYED_SHA = bad;
      await assert.rejects(resolveDeployedSha(), /40/, `accepted ${JSON.stringify(bad)}`);
    }
  } finally {
    if (saved === undefined) delete process.env.DETECT_DEPLOYED_SHA; else process.env.DETECT_DEPLOYED_SHA = saved;
  }
});

// ---- #46: DOM owners generated from f1-game's baseline (fixture = baseline at deploy tip b6020dde34) ----
const BASELINE = JSON.parse(fs.readFileSync(new URL("./fixtures/dom-ownership-baseline.json", import.meta.url), "utf8"));
const OWNERS_DOC = JSON.parse(fs.readFileSync(new URL("../config/dom-owners.json", import.meta.url), "utf8"));

test("config/dom-owners.json is generated from the baseline (sync-dom-owners.mjs is a no-op on the fixture)", () => {
  assert.deepEqual(buildOwnersDoc(OWNERS_DOC, BASELINE, OWNERS_DOC.source).owners, OWNERS_DOC.owners);
  assert.ok(OWNERS_DOC.owners.length > 100, "owner list unexpectedly small");
});

test("every owner of a player-visible container is a UI path; skipped containers and harness owners are not", () => {
  assert.deepEqual(ownerPathsFromBaseline(BASELINE).filter((p) => !isUiPath(p)), []);
  const all = new Set(Object.values(BASELINE.owners).flat());
  const left = [...all].filter((p) => !isUiPath(p)).sort();
  // Only harness files, files that own nothing but the canvas host, and build-client (reads a setting):
  for (const p of left) assert.match(p, /^js\/(agent\/|perf\/(bench|soak)-run|perf\/(menu|title)-|track\/build-client|car\/car-draw|fx\/droplets)/, p);
});

test("sync keeps owners that drop out of the shrink-only baseline", () => {
  const doc = buildOwnersDoc({ owners: ["js/race/old-owner.js"] }, { owners: { hud: ["js/race/new.js"], game: ["js/x/canvas.js"] } }, {});
  assert.deepEqual(doc.owners, ["js/race/new.js", "js/race/old-owner.js"]);
});

// ---- #47: capture inputs ----
test("capture inputs classify separately from UI paths", () => {
  for (const p of ["tests/data/settings-live-export-2026-12-17.json", "tools/ui/menu-screens.mjs", "tools/ui/layout-audit.mjs",
    "tools/ui/ui-reset.mjs", "tools/ui/theme-axis.mjs", "tools/lib/bryce-phone.mjs", "tools/lib/harness.mjs", "tools/shot/hud-mock.mjs"]) {
    assert.equal(classifyPath(p), "capture_input", p);
  }
  for (const p of ["tools/ui/layout-audit-timings.mjs", "tests/unit/hud.test.mjs", "tests/data/dom-ownership-baseline.json", "js/track/build-client.js"]) {
    assert.equal(classifyPath(p), null, p);
  }
  assert.equal(classifyPath("js/ui/hud.js"), "ui");
});

// ---- #48 / #49.1: network failures degrade instead of aborting ----
const A = "a".repeat(40), B = "b".repeat(40);
const httpErr = (status) => Object.assign(new Error("GitHub API " + status), { status });
const tree = (files) => ({ truncated: false, tree: Object.entries(files).map(([p, sha]) => ({ path: p, type: "blob", sha })) });
// routes: [regex, value | Error] — first match wins; unmatched -> 500.
function stubGh(routes) {
  return async (url) => {
    for (const [re, v] of routes) if (re.test(url)) { if (v instanceof Error) throw v; return v; }
    throw httpErr(500);
  };
}
async function withSha(sha, fn) {
  const saved = process.env.DETECT_DEPLOYED_SHA;
  process.env.DETECT_DEPLOYED_SHA = sha;
  try { return await fn(); } finally { if (saved === undefined) delete process.env.DETECT_DEPLOYED_SHA; else process.env.DETECT_DEPLOYED_SHA = saved; }
}
const ST = { last_captured_sha: A, snapshot_id: "2026-12-18-aaaaaaaaaa" };

test("a failing compare call is not fatal: the tree diff still runs", async () => {
  for (const status of [404, 500]) {
    setIo({ gh: stubGh([[/\/compare\//, httpErr(status)], [new RegExp("trees/" + A), tree({ "js/ui/hud.js": "1", "README.md": "1" })],
      [new RegExp("trees/" + B), tree({ "js/ui/hud.js": "2", "README.md": "2", "tools/ui/menu-screens.mjs": "3" })]]) });
    const d = await changedFiles(A, B);
    assert.equal(d.info.status, "unknown");
    assert.match(d.info.compare_error, new RegExp(String(status)));
    assert.equal(d.method, "git tree diff");
    const r = await withSha(B, () => detect(ST));
    assert.equal(r.ui_changed, true);
    assert.deepEqual(r.matched_files, [{ filename: "js/ui/hud.js", status: "modified" }]);
    assert.deepEqual(r.capture_input_files, [{ filename: "tools/ui/menu-screens.mjs", status: "added" }]);
    assert.equal(r.full_capture, true, "a capture-input change asks for a full capture");
    assert.equal(r.compare_status, "unknown");
  }
});

test("an unreachable last_captured_sha asks for a full capture instead of throwing", async () => {
  setIo({ gh: stubGh([[/\/compare\//, httpErr(404)], [new RegExp("trees/" + A), httpErr(404)], [new RegExp("trees/" + B), tree({ "x.js": "1" })]]) });
  const r = await withSha(B, () => detect(ST));
  assert.equal(r.ui_changed, true);
  assert.equal(r.full_capture, true);
  assert.match(r.reason, /unreachable.*full capture/);
  assert.match(detectorFullReason(JSON.stringify(r)), /^detector: last captured SHA/);
  assert.equal(plan([], [{ id: "title", root: "#overlay" }], { owners: {} }, { full: detectorFullReason(JSON.stringify(r)) }).mode, "all");
});

test("no diff at all (trees and compare 5xx) degrades to a full capture", async () => {
  setIo({ gh: stubGh([]) });
  const r = await withSha(B, () => detect(ST));
  assert.equal(r.ui_changed, true);
  assert.equal(r.full_capture, true);
  assert.match(r.reason, /could not diff/);
});

test("a plain UI-only diff does not ask for a full capture; non-UI diff captures nothing", async () => {
  setIo({ gh: stubGh([[/\/compare\//, { status: "ahead", ahead_by: 3, behind_by: 0 }], [new RegExp("trees/" + A), tree({ "js/ui/hud.js": "1", "README.md": "1" })],
    [new RegExp("trees/" + B), tree({ "js/ui/hud.js": "2", "README.md": "1" })]]) });
  let r = await withSha(B, () => detect(ST));
  assert.equal(r.ui_changed, true);
  assert.equal(r.full_capture, undefined);
  assert.equal(detectorFullReason(JSON.stringify(r)), null);
  setIo({ gh: stubGh([[/\/compare\//, { status: "ahead", ahead_by: 3, behind_by: 0 }], [/trees\//, tree({ "README.md": "1" })]]) });
  r = await withSha(B, () => detect(ST));
  assert.equal(r.ui_changed, false);
});

// ---- #90 E: the compare file list replaces both recursive trees when it is complete ----
test("an 'ahead' compare under 300 files is used as is: no tree fetch", async () => {
  const urls = [];
  const cmp = { status: "ahead", ahead_by: 2, behind_by: 0, files: [
    { filename: "js/ui/hud.js", status: "modified" },
    { filename: "css/new.css", status: "added" },
    { filename: "js/ui/old.js", status: "removed" },
    { filename: "js/ui/moved.js", previous_filename: "js/ui/was.js", status: "renamed" },
    { filename: "js/ui/mode.js", status: "changed" },
    { filename: "README.md", status: "modified" },
    { filename: "tools/ui/menu-screens.mjs", status: "modified" }] };
  const gh = stubGh([[/\/compare\//, cmp]]);
  setIo({ gh: async (u) => { urls.push(u); return gh(u); } });
  const d = await changedFiles(A, B);
  assert.equal(d.method, "compare file list");
  assert.ok(!urls.some((u) => /git\/trees/.test(u)), "no recursive tree fetch: " + urls.join(", "));
  assert.deepEqual(Object.fromEntries(d.files), { "js/ui/hud.js": "modified", "css/new.css": "added", "js/ui/old.js": "removed",
    "js/ui/was.js": "removed", "js/ui/moved.js": "added", "js/ui/mode.js": "modified", "README.md": "modified", "tools/ui/menu-screens.mjs": "modified" });
  const r = await withSha(B, () => detect(ST));
  assert.equal(r.file_list_method, "compare file list");
  assert.equal(r.matched_count, 6);
  assert.deepEqual(r.capture_input_files, [{ filename: "tools/ui/menu-screens.mjs", status: "modified" }]);
});

test("the tree diff still runs when the compare list may be incomplete or is not a net diff", async () => {
  const many = Array.from({ length: COMPARE_FILE_CAP }, (_, i) => ({ filename: "x/" + i + ".js", status: "modified" }));
  assert.equal(compareFileList({ status: "ahead", files: many }), null, "300 files: the list may be capped");
  assert.equal(compareFileList({ status: "ahead", files: many.slice(1) }).size, COMPARE_FILE_CAP - 1, "299 files: complete");
  assert.equal(compareFileList({ status: "diverged", files: many.slice(0, 2) }), null, "diverged: three-dot list is not base..head");
  assert.equal(compareFileList({ status: "ahead" }), null, "no files array");
  assert.equal(compareFileList(null), null, "compare call failed");
  assert.equal(compareFileList({ status: "ahead", files: [{ status: "modified" }] }), null, "malformed entry");
  assert.deepEqual(compareFileList({ status: "ahead", files: [] }), new Map(), "ahead with no file changes: empty, no trees");
  for (const status of ["diverged", "ahead"]) {
    const urls = [];
    const files = status === "ahead" ? many : [{ filename: "js/ui/hud.js", status: "modified" }];
    const gh = stubGh([[/\/compare\//, { status, ahead_by: 1, behind_by: status === "ahead" ? 0 : 1, files }],
      [new RegExp("trees/" + A), tree({ "js/ui/hud.js": "1" })], [new RegExp("trees/" + B), tree({ "js/ui/hud.js": "2" })]]);
    setIo({ gh: async (u) => { urls.push(u); return gh(u); } });
    const d = await changedFiles(A, B);
    assert.equal(d.method, "git tree diff", status);
    assert.equal(urls.filter((u) => /git\/trees/.test(u)).length, 2, status);
  }
});

test("branch-tip fallback is unverified: no capture, and the swallowed errors are listed", async () => {
  setIo({
    fetch: async () => { throw new Error("ECONNRESET"); },
    gh: stubGh([[/\/deployments/, httpErr(503)], [/\/actions\/workflows\//, httpErr(503)], [/\/commits\//, { sha: B }]]),
  });
  const dep = await withSha("", () => resolveDeployedSha());
  assert.equal(dep.verified, false);
  assert.equal(dep.errors.length, 3);
  const r = await withSha("", () => detect(ST));
  assert.equal(r.ui_changed, false);
  assert.equal(r.deployed_sha, B, "still reported, so a force_capture dispatch can shoot it");
  assert.match(r.reason, /unverifiable/);
  assert.deepEqual(r.deployed_sha_errors.map((e) => e.split(":")[0]), ["live meta", "deployments", "pages.yml"]);
});
