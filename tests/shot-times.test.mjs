// scripts/capture/shot-times.mjs: per-screen shoot seconds for time-balanced batches (#77).
import test from "node:test";
import assert from "node:assert/strict";
import { shotClock, mergeParts, formParts, updateState, secondsOf, formSecondsOf, BOOT_S } from "../scripts/capture/shot-times.mjs";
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

test("updateState: per form a history of boot-free seconds, its median the estimate, the screen's s the slowest form", () => {
  const prev = { a: { s: 10, boot: false }, z: { s: 1, boot: false } }; // legacy records
  const one = updateState(prev, { desktop: { a: { s: 50 + BOOT_S, boot: true }, c: { s: 30 } }, landscape: { a: { s: 20 } } });
  assert.deepEqual(one.a, { s: 50, forms: { desktop: { s: 50, h: [50] }, landscape: { s: 20, h: [20] } } },
    "a boot-inclusive measurement counts without its boot; it replaces the legacy record (#77: photostudiocircuit stayed 85 s)");
  assert.deepEqual(one.z, { s: 1, boot: false }, "unmeasured screens keep their record");
  assert.deepEqual(Object.keys(one), ["a", "c", "z"], "sorted, so the committed file diffs cleanly");
  // an outlier (skip timeout + retry) moves the estimate halfway, then is outvoted
  const two = updateState(one, { desktop: { a: { s: 250 } } });
  assert.deepEqual(two.a.forms.desktop, { s: 150, h: [50, 250] });
  const three = updateState(two, { desktop: { a: { s: 52 } } });
  assert.deepEqual(three.a.forms.desktop, { s: 52, h: [50, 250, 52] });
  const four = updateState(three, { desktop: { a: { s: 54 } } });
  assert.deepEqual(four.a.forms.desktop.h, [250, 52, 54], "the last three are kept");
  assert.equal(four.a.s, 54);
  assert.deepEqual(formSecondsOf({ screens: four }), { desktop: { a: 54, c: 30 }, landscape: { a: 20 } });
  assert.deepEqual(secondsOf({ screens: four }), { a: 54, c: 30, z: 1 });
});

test("formParts: per form, from the parts' screen_seconds", () => {
  assert.deepEqual(formParts([{ _form: "desktop", screen_seconds: { a: { s: 3, boot: true } } }, { _form: "desktop", screen_seconds: { b: { s: 4 } } },
    { _form: "portrait", screen_seconds: { a: { s: 9 } } }, { screen_seconds: { x: { s: 1 } } }, null]),
  { desktop: { a: { s: 3, boot: true }, b: { s: 4, boot: false } }, portrait: { a: { s: 9, boot: false } } });
});

test("secondsOf reads state docs (objects or bare numbers) and ignores junk", () => {
  assert.deepEqual(secondsOf({ screens: { a: { s: 3 }, b: 4, c: { s: "x" }, d: -1 } }), { a: 3, b: 4 });
  assert.deepEqual(secondsOf(null), {});
});

test("merge.mjs: capture.json gets screen_seconds and form_seconds over the parts; shotTimesDoc updates the recorded state", () => {
  const part = (form, ss) => ({ sha: "abc", screens: Object.keys(ss), cells: [], shots: 1, skipped: [], screen_seconds: ss, _form: form, _part: `${form}-b1` });
  const sum = mergeSummaries([part("landscape", { a: { s: 4 + BOOT_S, boot: true }, b: { s: 9, boot: false } }), part("desktop", { a: { s: 6, boot: false } })]);
  assert.deepEqual(sum.screen_seconds, { a: { s: 6, boot: false }, b: { s: 9, boot: false } });
  assert.deepEqual(sum.form_seconds, { landscape: { a: { s: 4 + BOOT_S, boot: true }, b: { s: 9, boot: false } }, desktop: { a: { s: 6, boot: false } } });
  const doc = shotTimesDoc({ screens: { a: { s: 2, boot: false }, old: { s: 1, boot: false } } }, sum);
  assert.equal(doc.sha, "abc");
  assert.deepEqual(doc.screens, {
    a: { s: 6, forms: { desktop: { s: 6, h: [6] }, landscape: { s: 4, h: [4] } } },
    b: { s: 9, forms: { landscape: { s: 9, h: [9] } } },
    old: { s: 1, boot: false },
  });
});
