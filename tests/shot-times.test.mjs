// scripts/capture/shot-times.mjs: per-screen shoot seconds for time-balanced batches (#77).
import test from "node:test";
import assert from "node:assert/strict";
import { shotClock, mergeParts, updateState, secondsOf } from "../scripts/capture/shot-times.mjs";
import { shotTimesDoc, mergeSummaries } from "../scripts/capture/merge.mjs";

const at = (s) => 1_000_000 + s * 1000;

test("shotClock: gap since the viewport's previous cell line; the first carries the boot; skips count on their own screen", () => {
  const clock = shotClock();
  const h = clock.run(at(0));
  h("title         vp-a   shot shots/title__vp-a.png  dom dom/x", at(20));
  h("title         vp-b   shot shots/title__vp-b.png  dom dom/x", at(25));
  h("photo         vp-a   SKIPPED: awaitSoftPresent timeout after 30000 ms", at(60));
  h("photo         vp-b   shot shots/photo__vp-b.png", at(35));
  h("some other log line", at(70));
  h("settings      vp-a   shot shots/settings__vp-a.png", at(62));
  // retry pass: its own run, the screen's time on that viewport adds up
  const r = clock.run(at(100));
  r("photo         vp-a   shot shots/photo__vp-a.png", at(150));
  assert.deepEqual(clock.screens(), {
    title: { s: 25, boot: true },
    photo: { s: 90, boot: true }, // vp-a: 40 s to the skip + 50 s retry (with a boot)
    settings: { s: 2, boot: false },
  });
});

test("mergeParts: per screen the slowest form; a boot-free value beats a boot-inclusive one", () => {
  assert.deepEqual(mergeParts([{ a: { s: 10, boot: false }, b: { s: 40, boot: true } }, { a: { s: 12 }, b: { s: 15 } }, null]),
    { a: { s: 12, boot: false }, b: { s: 15, boot: false } });
});

test("updateState: fresh values replace recorded ones, except a boot-inclusive one over a boot-free record", () => {
  const prev = { a: { s: 10, boot: false }, b: { s: 5, boot: false }, z: { s: 1, boot: false } };
  const next = updateState(prev, { a: { s: 50, boot: true }, b: { s: 7, boot: false }, c: { s: 30, boot: true } });
  assert.deepEqual(next, { a: { s: 10, boot: false }, b: { s: 7, boot: false }, c: { s: 30, boot: true }, z: { s: 1, boot: false } });
  assert.deepEqual(Object.keys(next), ["a", "b", "c", "z"], "sorted, so the committed file diffs cleanly");
});

test("secondsOf reads state docs (objects or bare numbers) and ignores junk", () => {
  assert.deepEqual(secondsOf({ screens: { a: { s: 3 }, b: 4, c: { s: "x" }, d: -1 } }), { a: 3, b: 4 });
  assert.deepEqual(secondsOf(null), {});
});

test("merge.mjs: capture.json gets screen_seconds over the parts; shotTimesDoc updates the recorded state", () => {
  const part = (form, ss) => ({ sha: "abc", screens: Object.keys(ss), cells: [], shots: 1, skipped: [], screen_seconds: ss, _form: form, _part: `${form}-b1` });
  const sum = mergeSummaries([part("landscape", { a: { s: 4, boot: true }, b: { s: 9, boot: false } }), part("desktop", { a: { s: 6, boot: true } })]);
  assert.deepEqual(sum.screen_seconds, { a: { s: 6, boot: true }, b: { s: 9, boot: false } });
  const doc = shotTimesDoc({ screens: { a: { s: 2, boot: false }, old: { s: 1, boot: false } } }, sum);
  assert.equal(doc.sha, "abc");
  assert.deepEqual(doc.screens, { a: { s: 2, boot: false }, b: { s: 9, boot: false }, old: { s: 1, boot: false } });
});
