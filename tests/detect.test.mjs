// node --test tests/  — scripts/detect-ui-changes.mjs: UI path rules and the SHA override. No network.
import test from "node:test";
import assert from "node:assert/strict";
import { isUiPath, resolveDeployedSha } from "../scripts/detect-ui-changes.mjs";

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
];
const NOT_UI = [
  // engine files whose names merely contain "ui" (b-ui-ld, circ-ui-t), "theme" or "select":
  "js/track/build-client.js", "js/track/build-worker.js", "js/track/core/build-run.js", "js/track/scenery/build-props.js",
  "js/track/scenery/circuit-kit.js", "js/track/scenery/themes.js", "js/track/circuit-elevations.js",
  "js/data/circuit-lore.js", "js/render/shared/lod-select.js", "js/perf/menu-teardown.js", "js/perf/title-warm.js",
  "js/physics/tyre-model.js", "js/circuits/monza.js", "js/race/pit-lane.js", "js/race/marshal-panels.js", "js/agent/apex-lobby.js",
  "tests/unit/hud-arrange-create.test.mjs", "tools/ui/layout-audit.mjs", "docs/ARCHITECTURE.md", "js/circuits/AGENTS.md",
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
