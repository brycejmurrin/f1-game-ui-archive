// Shot times from failed or partial capture runs (#77 follow-up to the watchdog): merge.mjs --times-only and the
// publish job's TIMES_ONLY mode. One slow runner moves an estimate at most halfway (median of the last 3), and a
// part is never recorded twice for one run.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { recordTimesOnly, recordRuns, unrecordedParts, shotTimesDoc, formatShotTimes, RECORDED_RUNS } from "../scripts/capture/merge.mjs";

function tmp() { return fs.mkdtempSync(path.join(os.tmpdir(), "times-")); }
function part(root, name, cap) {
  const d = path.join(root, `capture-part-${name}`);
  fs.mkdirSync(d, { recursive: true });
  if (cap) fs.writeFileSync(path.join(d, "capture.json"), JSON.stringify(cap));
  return d;
}
const state = (screens, extra = {}) => ({ _doc: "x", sha: "aaaa", ...extra, screens });
const quiet = { log: () => {} };

test("recordTimesOnly: a failed run's parts join the history; the estimate stays the median of the last 3", () => {
  const root = tmp();
  const file = path.join(root, "shot-times.json");
  fs.writeFileSync(file, formatShotTimes(state({ garage: { s: 40, forms: { desktop: { s: 40, h: [38, 40, 42] } } } })));
  const dirs = [
    part(root, "desktop-b5", { sha: "bbbb", screen_seconds: { garage: { s: 300, boot: false } } }),   // one slow runner
    part(root, "desktop-b6", null),                                                                   // cancelled: no capture.json
  ];
  assert.equal(recordTimesOnly(dirs, { runId: 50592754504, timesState: file, ...quiet }), 0);
  const doc = JSON.parse(fs.readFileSync(file, "utf8"));
  assert.deepEqual(doc.screens.garage.forms.desktop.h, [40, 42, 300]);
  assert.equal(doc.screens.garage.forms.desktop.s, 42, "one slow run moves the median only to the next sample");
  assert.equal(doc.sha, "aaaa", "the last published SHA is kept: a failed run publishes nothing");
  assert.deepEqual(doc.runs, { 50592754504: ["desktop-b5"] });
  // the same run again (a re-run's times-only pass, or its publish): nothing added twice
  assert.equal(recordTimesOnly(dirs, { runId: 50592754504, timesState: file, ...quiet }), 0);
  assert.deepEqual(JSON.parse(fs.readFileSync(file, "utf8")).screens.garage.forms.desktop.h, [40, 42, 300]);
});

test("recordTimesOnly: heavy-lane (iso) seconds keep their own history; nothing to record is not an error", () => {
  const root = tmp();
  const file = path.join(root, "shot-times.json");
  fs.writeFileSync(file, formatShotTimes(state({ cameratuner: { s: 100, forms: { desktop: { s: 100, h: [100], iso: { s: 65, h: [64, 65, 96] } } } } })));
  const d = part(root, "desktop-b5", { sha: "bbbb", screen_seconds: { cameratuner: { s: 150, boot: false, iso: true } } });
  assert.equal(recordTimesOnly([d], { runId: 1, timesState: file, ...quiet }), 0);
  const f = JSON.parse(fs.readFileSync(file, "utf8")).screens.cameratuner.forms.desktop;
  assert.deepEqual(f.iso.h, [65, 96, 150]);
  assert.equal(f.iso.s, 96);
  assert.deepEqual(f.h, [100], "the concurrent history is untouched");
  const empty = part(tmp(), "desktop-b1", null);
  assert.equal(recordTimesOnly([empty], { runId: 2, timesState: file, ...quiet }), 0);
  assert.equal(recordTimesOnly([d], { runId: null, timesState: file, ...quiet }), 2, "a run id is required");
});

test("unrecordedParts / recordRuns: a part recorded for a run is skipped by that run's later publish; old runs age out", () => {
  const prev = { runs: { 7: ["desktop-b5"] } };
  const parts = [{ _part: "desktop-b5" }, { _part: "desktop-b1" }];
  assert.deepEqual(unrecordedParts(prev, parts, 7).map((p) => p._part), ["desktop-b1"]);
  assert.deepEqual(unrecordedParts(prev, parts, 8).map((p) => p._part), ["desktop-b5", "desktop-b1"]);
  assert.deepEqual(unrecordedParts(prev, parts, null).length, 2);
  let runs = {};
  for (let i = 1; i <= RECORDED_RUNS + 2; i++) runs = recordRuns(runs, i, [`p${i}`]);
  assert.equal(Object.keys(runs).length, RECORDED_RUNS);
  assert.ok(!("1" in runs) && String(RECORDED_RUNS + 2) in runs);
  assert.deepEqual(recordRuns({ 5: ["a"] }, 5, ["b"]), { 5: ["a", "b"] });
  // a published capture's doc names the parts it recorded
  const doc = shotTimesDoc({ screens: {} }, { sha: "cc", form_seconds: { desktop: { title: { s: 3, boot: false } } } }, { runId: 9, recorded: ["desktop-b1"] });
  assert.deepEqual(doc.runs, { 9: ["desktop-b1"] });
  assert.match(formatShotTimes(doc), /\n "runs": \{"9":\["desktop-b1"\]\},\n "screens"/);
  assert.doesNotMatch(formatShotTimes(shotTimesDoc({ screens: {} }, { sha: "cc", form_seconds: {} })), /"runs"/);
});
