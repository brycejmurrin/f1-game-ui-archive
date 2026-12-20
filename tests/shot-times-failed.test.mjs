// Shot times from failed or partial capture runs (#77 follow-up to the watchdog): merge.mjs --times-only and the
// publish job's TIMES_ONLY mode. One slow runner moves an estimate at most halfway (median of the last 3), and a
// part is never recorded twice for one run.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { recordTimesOnly, readPartTimes, recordRuns, unrecordedParts, shotTimesDoc, formatShotTimes, RECORDED_RUNS } from "../scripts/capture/merge.mjs";

function tmp() { return fs.mkdtempSync(path.join(os.tmpdir(), "times-")); }
function part(root, name, cap) {
  const d = path.join(root, `capture-part-${name}`);
  fs.mkdirSync(d, { recursive: true });
  if (cap) fs.writeFileSync(path.join(d, "capture.json"), JSON.stringify(cap));
  return d;
}
const state = (screens, extra = {}) => ({ _doc: "x", sha: "aaaa", ...extra, screens });
const quiet = { log: () => {}, forms: new Set(["desktop", "landscape", "portrait", "ipadportrait", "ipadlandscape"]), maxSeconds: 900 };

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

test("recordTimesOnly: a hostile capture.json (huge/NaN/negative seconds, path-like or unknown keys, oversized, symlinked) records nothing bad", () => {
  const root = tmp();
  const file = path.join(root, "shot-times.json");
  const before = state({ garage: { s: 40, forms: { desktop: { s: 40, h: [38, 40, 42] } } }, title: { s: 2, forms: { desktop: { s: 2, h: [2] } } } });
  fs.writeFileSync(file, formatShotTimes(before));
  const logs = [];
  const hostile = part(root, "desktop-b1", {
    sha: "../../etc", extra: { anything: "ignored" },
    screen_seconds: {
      garage: { s: 1e308, boot: "yes" },                 // huge
      title: { s: Number.NaN },                            // NaN (JSON: null)
      "../../state/last-capture": { s: 10 },               // path-like key
      __proto__: { s: 10 },                                // prototype key
      constructor: { s: 10 },
      brandnew: { s: 10 },                                 // unknown screen: recorded on the next publish, not here
      "Title": { s: 10 },                                  // not a safe id
    },
  });
  // JSON.stringify drops NaN to null and keeps "__proto__" only when written as a literal key: write raw text too
  fs.writeFileSync(path.join(hostile, "capture.json"), fs.readFileSync(path.join(hostile, "capture.json"), "utf8")
    .replace('"screen_seconds":{', '"screen_seconds":{"__proto__":{"s":10},"garage ":{"s":10},"title":{"s":-5},'));
  const big = part(root, "desktop-b2", null);
  fs.writeFileSync(path.join(big, "capture.json"), JSON.stringify({ screen_seconds: { garage: { s: 50 } }, pad: "x".repeat(3 * 1024 * 1024) }));
  const linked = part(root, "desktop-b3", null);
  const target = path.join(root, "elsewhere.json");
  fs.writeFileSync(target, JSON.stringify({ screen_seconds: { garage: { s: 50 } } }));
  fs.symlinkSync(target, path.join(linked, "capture.json"));
  const badName = part(root, "desktop-b4;rm -rf", { screen_seconds: { garage: { s: 50 } } });
  const badForm = part(root, "watch-b1", { screen_seconds: { garage: { s: 50 } } });
  const notJson = part(root, "desktop-b5", null);
  fs.writeFileSync(path.join(notJson, "capture.json"), "{not json");
  const arr = part(root, "desktop-b6", { screen_seconds: [{ s: 1 }] });
  const many = part(root, "desktop-b7", { screen_seconds: Object.fromEntries(Array.from({ length: 600 }, (_, i) => [`s${i}`, { s: 1 }])) });
  assert.equal(recordTimesOnly([hostile, big, linked, badName, badForm, notJson, arr, many], { runId: 3, timesState: file, ...quiet, log: (m) => logs.push(m) }), 0);
  assert.deepEqual(JSON.parse(fs.readFileSync(file, "utf8")).screens, JSON.parse(formatShotTimes(before)).screens, "nothing recorded");
  const text = logs.join("\n");
  assert.match(text, /desktop-b1: ignored \d+ entries/);
  assert.match(text, /desktop-b2: skipped \(capture\.json is \d+ bytes \(cap 2097152\)\)/);
  assert.match(text, /desktop-b3: skipped \(capture\.json is not a regular file\)/);
  assert.match(text, /desktop-b4;rm -rf: skipped \(not a planned part name\)/);
  assert.match(text, /watch-b1: skipped \(not a planned part name\)/);
  assert.match(text, /desktop-b5: skipped \(capture\.json is not JSON\)/);
  assert.match(text, /desktop-b6: skipped \(no screen_seconds\)/);
  assert.match(text, /desktop-b7: skipped \(600 screens \(cap 500\)\)/);
  assert.match(text, /no new part to record/);
  // the valid entries of a part are kept, the rest ignored, and only s/boot/iso survive
  const ok = part(root, "desktop-b8", { sha: "abcdef1", screen_seconds: { garage: { s: 55, boot: true, iso: "yes", evil: "x" }, title: { s: 900 } } });
  const r = readPartTimes(ok, { known: before.screens, forms: quiet.forms, maxSeconds: 900 });
  assert.deepEqual(r.screen_seconds, { garage: { s: 55, boot: true } });
  assert.deepEqual(r.rejected, ["title: seconds out of range"]);
  assert.equal(r.sha, "abcdef1");
  assert.equal(recordTimesOnly([ok], { runId: "1; echo", timesState: file, ...quiet, log: () => {} }), 2, "a non-numeric run id is refused");
  assert.equal(recordTimesOnly([ok], { runId: 4, timesState: file, log: () => {}, forms: quiet.forms }), 2, "--max-seconds is required");
});
