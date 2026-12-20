// scripts/capture/detect-ui-changes.mjs capture follow-up (#5 §7): burst collapse, snapshot comment, failure comment. No network.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import {
  decideCaptureSkip, extractPairs, changedScreens, captureDoneComment, captureFailureComment, pagesBaseFor,
} from "../scripts/capture/detect-ui-changes.mjs";

const run = (run_number, status, event = "repository_dispatch") => ({ id: 1000 + run_number, run_number, status, event, html_url: "u" + run_number });

test("burst of deploys: only the newest run captures", () => {
  // Runs 10..14 from a burst of 5 deploys; GitHub dropped 11-13 from the capture-ui queue
  // or they are still in detect. Each run asks the gate when its capture starts.
  const all = [run(10, "in_progress"), run(11, "completed"), run(12, "in_progress"), run(13, "queued"), run(14, "queued")];
  const captured = all.filter((r) => r.status !== "completed")
    .filter((r) => !decideCaptureSkip(all, { id: r.id, run_number: r.run_number }).skip)
    .map((r) => r.run_number);
  assert.deepEqual(captured, [14]);
  const d = decideCaptureSkip(all, { id: 1010, run_number: "10" });
  assert.equal(d.skip, true);
  assert.match(d.reason, /#14/);
  assert.deepEqual(d.newer.map((r) => r.run_number), [14, 13, 12]);
});

test("gate captures when nothing newer is active", () => {
  assert.equal(decideCaptureSkip([run(5, "completed"), run(6, "completed"), run(4, "in_progress")], { id: 1005, run_number: 5 }).skip, false);
  assert.equal(decideCaptureSkip([], { id: 1, run_number: 1 }).skip, false);
  assert.equal(decideCaptureSkip(undefined, { id: 1, run_number: 1 }).skip, false);
  // newer runs from other events (e.g. a push-triggered rerun) do not count
  assert.equal(decideCaptureSkip([run(9, "queued", "push")], { id: 1001, run_number: 1 }).skip, false);
  for (const st of ["queued", "pending", "waiting", "requested", "in_progress"])
    assert.equal(decideCaptureSkip([run(9, st, "workflow_dispatch")], { id: 1001, run_number: 1 }).skip, true, st);
});

const pair = (screen, viewport, d, b, playIndex = 0) => ({
  id: screen + "__" + viewport, screen, label: screen.toUpperCase(), viewport, playIndex,
  src: { default: "../../../assets/" + d.repeat(64) + ".webp", defaultThumb: "../../../assets/" + d.repeat(63) + "f.webp",
         bryce: "../../../assets/" + b.repeat(64) + ".webp", bryceThumb: "../../../assets/" + b.repeat(63) + "f.webp" },
});

test("extractPairs reads the pairs array from a compare page", () => {
  const pairs = [pair("title", "landscape", "a", "b"), { ...pair("hud", "desktop", "c", "d"), label: 'quote " ] } [ {' }];
  const html = '<script>var D={"meta":{"x":[1]},"linked":true,"pairs":' + JSON.stringify(pairs) + ',"singles":[]};</script>';
  assert.deepEqual(extractPairs(html), pairs);
  assert.equal(extractPairs("<html></html>"), null);
});

test("extractPairs works on a real committed snapshot", () => {
  const dir = new URL("../site/snapshots/", import.meta.url);
  const sid = fs.readdirSync(dir).sort().at(-1);
  const p = extractPairs(fs.readFileSync(new URL(sid + "/compare/index.html", dir), "utf8"));
  assert.ok(Array.isArray(p) && p.length > 10 && p.every((x) => x.id && x.src && x.src.defaultThumb));
});

test("changedScreens: only changed images, one cell per screen, landscape first", () => {
  const prev = [pair("title", "landscape", "a", "b"), pair("title", "desktop", "a", "b"), pair("hud", "landscape", "c", "d", 1), pair("hud", "desktop", "c", "d", 1)];
  const next = [pair("title", "landscape", "a", "b"), pair("title", "desktop", "a", "b"),
    pair("hud", "desktop", "c", "e", 1), pair("hud", "landscape", "c", "e", 1), pair("newscreen", "desktop", "f", "f", 2)];
  const r = changedScreens(prev, next);
  assert.equal(r.cells, 3);
  assert.deepEqual(r.screens.map((p) => p.id), ["hud__landscape", "newscreen__desktop"]);
  assert.equal(changedScreens(next, next).screens.length, 0);
  assert.equal(changedScreens(null, next).screens.length, 3);
});

test("snapshot comment: link, a few thumbnails from the Pages asset store", () => {
  const base = pagesBaseFor("BryceJMurrin/f1-game-ui-archive");
  assert.equal(base, "https://brycejmurrin.github.io/f1-game-ui-archive/");
  const prev = Array.from({ length: 8 }, (_, k) => pair("s" + k, "landscape", "a", "b", k));
  const next = prev.map((p, k) => (k % 2 ? pair(p.screen, "landscape", "c", "b", k) : p));
  const md = captureDoneComment({ sid: "2026-12-19-abc", prevSid: "2026-12-18-xyz", pagesBase: base, runUrl: "RUN", prevPairs: prev, newPairs: next, max: 3 });
  assert.match(md, /snapshots\/2026-12-19-abc\/compare\//);
  assert.match(md, /4 screen\(s\) changed since `2026-12-18-xyz`.*the first 3/);
  const imgs = md.match(/<img src="[^"]+"/g);
  assert.equal(imgs.length, 6);
  assert.ok(imgs.every((i) => i.startsWith('<img src="' + base + "assets/") && /[0-9a-f]{64}\.webp"$/.test(i)));
  assert.match(md, /S1 \(landscape\)/);
  assert.doesNotMatch(md, /S0 /);
  // no change since prev: link, no thumbnails
  const same = captureDoneComment({ sid: "x", prevSid: "y", pagesBase: base, prevPairs: prev, newPairs: prev });
  assert.match(same, /pixel-identical/);
  assert.doesNotMatch(same, /<img/);
  // no previous snapshot: still shows a few
  const first = captureDoneComment({ sid: "x", prevSid: "", pagesBase: base, prevPairs: null, newPairs: next });
  assert.equal(first.match(/<img/g).length, 8);
});

test("failure comment names the partial cells or the failed step", () => {
  const ok = { outcome: "success" }, bad = { outcome: "failure" };
  const partial = captureFailureComment({ steps: { f1game: ok, deps: ok, plan: ok, capture: bad }, capture: { layout_audit_exit: 6, skipped: ["bryce/desktop/hud", "default/landscape/garage"] }, runUrl: "RUN", sha: "b".repeat(40) });
  assert.match(partial, /`bbbbbbbbbb` did \*\*not\*\* publish: partial capture: layout-audit exit 6, 2 cell\(s\) skipped/);
  assert.match(partial, /- `bryce\/desktop\/hud`/);
  assert.match(partial, /state\/last-capture.json` did not move.*RUN/);
  const deps = captureFailureComment({ steps: { f1game: ok, deps: bad }, capture: null, runUrl: "RUN", sha: "c".repeat(40) });
  assert.match(deps, /step `deps` failed/);
  const late = captureFailureComment({ steps: { publish: ok, redeploy: bad }, capture: { skipped: [] }, sha: "d" });
  assert.match(late, /did \*\*not\*\* finish: step `redeploy` failed/);
  assert.match(late, /pushed to `main`/);
  assert.match(captureFailureComment({ steps: {}, capture: null }), /timeout/);
});
