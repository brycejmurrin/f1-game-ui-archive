// Readiness before each shot (scripts/capture/readiness.mjs, #74).
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import zlib from "node:zlib";
import { readinessFor, conditions, describeNotReady, decodePng, frameStats, checkStable, waitReady, readyFacts, networkTracker, sceneStats, judgeScene, revealScene } from "../scripts/capture/readiness.mjs";

// A tiny PNG encoder (RGB, filter `f` on every row) so the decoder is tested on real files.
function crc32(buf) {
  let c, crc = 0xffffffff;
  for (const b of buf) { c = (crc ^ b) & 0xff; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; crc = (crc >>> 8) ^ c; }
  return (crc ^ 0xffffffff) >>> 0;
}
function chunk(type, data) {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type, "ascii"), data]);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
}
function png(w, h, pixel, f = 0) {
  const rows = [];
  for (let y = 0; y < h; y++) {
    const raw = Buffer.alloc(w * 3);
    for (let x = 0; x < w; x++) raw.set(pixel(x, y), x * 3);
    const prev = y ? rows[y - 1].raw : Buffer.alloc(w * 3);
    const out = Buffer.alloc(w * 3);
    for (let i = 0; i < raw.length; i++) {
      const a = i >= 3 ? raw[i - 3] : 0, b = prev[i], c = i >= 3 ? prev[i - 3] : 0;
      const pa = Math.abs(b - c), pb = Math.abs(a - c), pc = Math.abs(a + b - 2 * c);
      const paeth = pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
      out[i] = (raw[i] - [0, a, b, (a + b) >> 1, paeth][f]) & 255;
    }
    rows.push({ raw, line: Buffer.concat([Buffer.from([f]), out]) });
  }
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 2;
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk("IHDR", ihdr),
    chunk("IDAT", zlib.deflateSync(Buffer.concat(rows.map((r) => r.line)))), chunk("IEND", Buffer.alloc(0))]);
}
const grad = (x, y) => [40 + x * 20 % 200, 40 + y * 30 % 200, 40 + (x + y) * 7 % 200];

test("decodePng reads every PNG row filter", () => {
  for (const f of [0, 1, 2, 3, 4]) {
    const d = decodePng(png(9, 7, grad, f));
    assert.equal(d.w, 9); assert.equal(d.h, 7); assert.equal(d.ch, 3);
    for (const [x, y] of [[0, 0], [8, 6], [4, 3]]) assert.deepEqual([...d.px.subarray((y * 9 + x) * 3, (y * 9 + x) * 3 + 3)], grad(x, y), `filter ${f} at ${x},${y}`);
  }
  assert.throws(() => decodePng(Buffer.from("not a png at all")), /not a PNG/);
});

test("frameStats: changed % between two frames and near-black % of the second", () => {
  const a = decodePng(png(10, 10, grad));
  assert.deepEqual(frameStats(a, a), { changedPct: 0, blackPct: 0 });
  const b = decodePng(png(10, 10, (x, y) => (x < 5 ? [0, 0, 0] : grad(x, y))));
  const s = frameStats(a, b);
  assert.ok(s.changedPct > 30 && s.changedPct <= 50, String(s.changedPct));
  assert.equal(s.blackPct, 50);
  assert.equal(frameStats(decodePng(png(3, 3, grad)), b).changedPct, 100, "size change: all changed");
});

test("checkStable: settled and drawn passes; moving or black frames say why", async () => {
  const spec = { stable_gap_ms: 0, stable_max_pct: 0.1, blank_max_pct: 60 };
  const lit = png(10, 10, () => [200, 120, 40]);
  assert.equal((await checkStable(async () => lit, spec, async () => {})).ok, true);
  const two = [png(10, 10, () => [40, 120, 200]), lit];
  let n = 0;
  const moving = await checkStable(async () => two[n++], spec, async () => {});
  assert.equal(moving.ok, false); assert.match(moving.why, /not settled/);
  const black = await checkStable(async () => png(10, 10, () => [0, 0, 0]), spec, async () => {});
  assert.equal(black.ok, false); assert.match(black.why, /mostly black \(100%\)/);
});

test("readinessFor: defaults, exact id, longest prefix*, retry scale", () => {
  const cfg = { default: { max_ms: 1000 }, screens: { "garage*": { max_ms: 5000, stable: true, _why: "x" }, "garagelivery": { min_ms: 100 }, "g*": { max_ms: 2 } } };
  assert.equal(readinessFor(cfg, "title").max_ms, 1000);
  assert.equal(readinessFor(cfg, "title").pattern, null);
  const g = readinessFor(cfg, "garagewheels");
  assert.equal(g.pattern, "garage*"); assert.equal(g.max_ms, 5000); assert.equal(g.stable, true); assert.equal("_why" in g, false);
  const l = readinessFor(cfg, "garagelivery", 2);
  assert.equal(l.pattern, "garagelivery"); assert.equal(l.max_ms, 2000, "exact id wins, on top of default; x2"); assert.equal(l.min_ms, 200);
  assert.equal(readinessFor({}, null).max_ms, 20000);
});

test("conditions / describeNotReady", () => {
  const spec = readinessFor({ default: { network_idle_ms: 500, min_ms: 1000, ready: "x" } });
  const facts = { busy: ["div.dh-loading"], images: ["img.a"], fonts: false, inflight: 1, idleMs: 0, custom: false };
  const c = conditions(facts, spec, 10);
  assert.deepEqual(c, { busy: false, fonts: false, images: false, network: false, ready: false, min: false });
  assert.equal(describeNotReady(c, facts, { ok: false, why: "frame mostly black (90%)" }), "loading: div.dh-loading; fonts; images: img.a; network: 1 in flight; ready signal; min time; frame mostly black (90%)");
  assert.equal(conditions({ ...facts, inflight: 0, idleMs: 499 }, spec, 0).network, false, "idle for less than network_idle_ms");
  assert.equal(conditions(facts, { ...spec, network: false }, 0).network, true, "network:false screens skip it");
});

// A fake clock: sleep advances it, evaluate returns scripted facts by poll number.
function clock() { let t = 1000; return { now: () => t, sleep: async (ms) => { t += ms; } }; }
const ready = { busy: [], images: [], fonts: true, inflight: 0, idleMs: 9999, custom: null };

test("waitReady: polls until every condition holds; ready time is from open()", async () => {
  const k = clock();
  const seq = [{ ...ready, busy: ["div.dh-loading"] }, { ...ready, inflight: 1, idleMs: 0 }, ready];
  let i = 0;
  const r = await waitReady({ evaluate: async () => seq[Math.min(i++, seq.length - 1)], root: "#datahub",
    spec: readinessFor({ default: { poll_ms: 100 } }), openAt: 500, now: k.now, sleep: k.sleep });
  assert.equal(r.ok, true);
  assert.equal(r.wait_ms, 200);
  assert.equal(r.ready_ms, 700);
  assert.equal(r.first.busy, 600);
  assert.equal(r.first.network, 500);
});

test("waitReady: past max_ms it reports what is still not ready (no shot)", async () => {
  const k = clock();
  const r = await waitReady({ evaluate: async () => ({ ...ready, busy: ["div.dh-loading"] }), root: "#x",
    spec: readinessFor({ default: { max_ms: 1000, poll_ms: 100 } }), openAt: null, now: k.now, sleep: k.sleep });
  assert.equal(r.ok, false);
  assert.equal(r.ready_ms, null);
  assert.match(r.why, /^loading: div\.dh-loading$/);
  assert.ok(r.wait_ms >= 1000);
});

test("waitReady: stable screens also need two settled, drawn frames", async () => {
  const k = clock();
  let shots = 0;
  const frames = [png(8, 8, () => [0, 0, 0]), png(8, 8, () => [0, 0, 0]), png(8, 8, grad), png(8, 8, grad)];
  const r = await waitReady({ evaluate: async () => ready, shoot: async () => frames[Math.min(shots++, 3)], root: "#carsetup",
    spec: readinessFor({ default: { poll_ms: 50, stable: true, stable_gap_ms: 10 } }), openAt: 1000, now: k.now, sleep: k.sleep });
  assert.equal(r.ok, true);
  assert.equal(shots, 4, "the black pair failed, the drawn pair passed");
  assert.deepEqual(Object.keys(r.stable), ["changedPct", "blackPct"]);
  assert.equal(r.first.stable, r.ready_ms);
});

test("readyFacts: reads spinners, loading selects, undecoded images, the ready expression and the network counter", () => {
  const el = (o) => ({ id: "", tagName: "DIV", className: "", getBoundingClientRect: () => ({ width: 10, height: 10 }), checkVisibility: () => true, getAttribute: () => "x", ...o });
  const root = { querySelectorAll: (q) => q === "select" ? [el({ id: "dh-gp", selectedOptions: [{ textContent: " loading… " }] })]
    : q === "img" ? [el({ tagName: "IMG", className: "flag", complete: false, naturalWidth: 0, currentSrc: "https://x/flags/it.png" }), el({ tagName: "IMG", complete: true, naturalWidth: 5 })]
    : [el({ className: "dh-loading" })] };
  const saved = { document: globalThis.document, net: globalThis.__archiveNet };
  globalThis.document = { querySelector: () => root, body: root, fonts: { status: "loaded" } };
  globalThis.__archiveNet = { inflight: 2, last: performance.now() };
  globalThis.__probe = 1;
  try {
    const f = readyFacts({ root: "#datahub", ready: "globalThis.__probe === 1" });
    assert.deepEqual(f.busy, ["div.dh-loading", '#dh-gp "loading…"']);
    assert.deepEqual(f.images, ["img.flag it.png"]);
    assert.equal(f.fonts, true); assert.equal(f.inflight, 2); assert.equal(f.custom, true);
    assert.match(readyFacts({ root: "#datahub", ready: "nope(" }).custom, /^error: /);
  } finally {
    globalThis.document = saved.document; globalThis.__archiveNet = saved.net; delete globalThis.__probe;
  }
});

test("networkTracker counts fetches in flight", async () => {
  const saved = { fetch: globalThis.fetch, net: globalThis.__archiveNet, X: globalThis.XMLHttpRequest };
  delete globalThis.__archiveNet;
  let release;
  globalThis.fetch = () => new Promise((r) => { release = r; });
  globalThis.XMLHttpRequest = undefined;
  try {
    networkTracker();
    const p = fetch("x");
    assert.equal(globalThis.__archiveNet.inflight, 1);
    release("ok"); await p;
    assert.equal(globalThis.__archiveNet.inflight, 0);
    globalThis.fetch = () => Promise.reject(new Error("down"));
    delete globalThis.__archiveNet; networkTracker();
    await assert.rejects(fetch("y"), /down/);
    assert.equal(globalThis.__archiveNet.inflight, 0, "a failed fetch is not left in flight");
  } finally {
    globalThis.fetch = saved.fetch; globalThis.__archiveNet = saved.net; globalThis.XMLHttpRequest = saved.X;
  }
});

// ---- 3D scene drawn (scene: true, #74 row 4) ------------------------------------------------------
// A 20x10 frame: left half = the 3D canvas, right half = a lit UI panel. A black scene behind the panel
// is only ~50% black over the whole frame (passes blank_max_pct 60) but 100% black at the scene points.
const panel = (scene) => (x, y) => (x >= 10 ? [60, 60, 70] : scene(x, y));
const scenePts = [];
for (let y = 1; y < 10; y += 2) for (let x = 1; x < 10; x += 2) scenePts.push([x, y]);

test("sceneStats / judgeScene: black and dim scenes fail, lit ones pass, too few points pass", () => {
  const black = decodePng(png(20, 10, panel(() => [0, 0, 0])));
  const lit = decodePng(png(20, 10, panel(grad)));
  const spec = readinessFor({}, null);
  assert.deepEqual(sceneStats(black, scenePts), { points: 25, blackPct: 100, luma: 0 });
  assert.equal(sceneStats(lit, scenePts).blackPct, 0);
  assert.equal(sceneStats(lit, [[99, 99]]), null, "points off the frame are ignored");
  assert.equal(frameStats(black, black).blackPct, 50, "the whole-frame check alone would pass");
  const bad = judgeScene(sceneStats(black, scenePts), spec);
  assert.equal(bad.ok, false); assert.match(bad.why, /3D scene not drawn \(100% of 25 scene points black, luma 0\)/);
  assert.equal(judgeScene(sceneStats(lit, scenePts), spec).ok, true);
  const dim = decodePng(png(20, 10, panel(() => [9, 9, 9])));
  assert.equal(judgeScene(sceneStats(dim, scenePts), { ...spec, scene_black_max_pct: 100 }).ok, false, "mean luma under scene_min_luma");
  assert.equal(judgeScene(sceneStats(black, scenePts.slice(0, 5)), spec).ok, true, "under scene_min_points: UI covers the scene");
  assert.equal(judgeScene(null, spec).ok, true);
});

test("checkStable with scene points: a settled frame with a black scene is not ready", async () => {
  const spec = { ...readinessFor({}, null), stable_gap_ms: 0 };
  const black = png(20, 10, panel(() => [0, 0, 0]));
  const r = await checkStable(async () => black, spec, async () => {}, scenePts);
  assert.equal(r.ok, false); assert.match(r.why, /3D scene not drawn/);
  assert.deepEqual(r.scene, { points: 25, blackPct: 100, luma: 0 });
  assert.equal((await checkStable(async () => black, spec, async () => {})).ok, true, "without scene points only the whole frame is judged");
});

test("waitReady: scene screens wait for the 3D scene to draw, record it, and report it when it never does", async () => {
  const facts = { ...ready, scenePts };
  const k = clock();
  let shots = 0;
  const frames = [panel(() => [0, 0, 0]), panel(() => [0, 0, 0]), panel(grad), panel(grad)].map((f) => png(20, 10, f));
  const spec = readinessFor({ default: { poll_ms: 50, stable_gap_ms: 10 }, screens: { lightingtunerfly: { scene: true } } }, "lightingtunerfly");
  let src = "";
  const r = await waitReady({ evaluate: async (s) => { src = s; return facts; }, shoot: async () => frames[Math.min(shots++, 3)], root: "#x",
    spec, openAt: 1000, now: k.now, sleep: k.sleep });
  assert.match(src, /"scene":24/, "readyFacts is asked for a 24x24 scene grid");
  assert.equal(r.ok, true); assert.equal(shots, 4);
  assert.deepEqual(r.scene, { points: 25, blackPct: 0, luma: r.scene.luma });
  assert.ok(r.scene.luma > 12);
  const k2 = clock();
  const never = await waitReady({ evaluate: async () => facts, shoot: async () => frames[0], root: "#x",
    spec: { ...spec, max_ms: 500 }, openAt: null, now: k2.now, sleep: k2.sleep });
  assert.equal(never.ok, false); assert.match(never.why, /^3D scene not drawn \(100% of 25 scene points black, luma 0\)$/);
  assert.equal(readinessFor({ default: {} }, "x").scene, false, "off unless configured");
});

test("readyFacts: scene points are the grid points whose topmost element is a canvas", () => {
  const saved = { document: globalThis.document, iw: globalThis.innerWidth, ih: globalThis.innerHeight };
  const root = { querySelectorAll: () => [] };
  globalThis.innerWidth = 100; globalThis.innerHeight = 50;
  globalThis.document = { querySelector: () => root, body: root, fonts: { status: "loaded" },
    elementFromPoint: (x) => ({ tagName: x < 60 ? "CANVAS" : "DIV" }) };
  try {
    const f = readyFacts({ root: "#x", scene: 10 });
    assert.equal(f.scenePts.length, 60, "6 columns left of x=60, 10 rows");
    assert.ok(f.scenePts.every(([x]) => x < 60));
    assert.equal(readyFacts({ root: "#x" }).scenePts, null);
  } finally {
    globalThis.document = saved.document; globalThis.innerWidth = saved.iw; globalThis.innerHeight = saved.ih;
  }
});

test("config: every 3D tuner / studio screen checks the scene; the garage is revealed and proven by its own first frame", () => {
  const cfg = JSON.parse(fs.readFileSync(new URL("../config/capture.json", import.meta.url), "utf8")).readiness;
  for (const s of ["lightingtuner", "lightingtunerfly", "photocontrols", "cameratuner", "flybyeditor", "photostudio"]) {
    const spec = readinessFor(cfg, s);
    assert.equal(spec.scene, true, s); assert.equal(spec.stable, true, s);
  }
  for (const s of ["garage", "garagewheels"]) {   // #74 / run 50490410050: headless, firstFrame never came
    const spec = readinessFor(cfg, s);
    assert.equal(spec.reveal_scene, true, s); assert.equal(spec.stable, true, s);
    assert.match(spec.ready, /firstFrame/, s); assert.match(spec.ready_why, /firstFrame null/, s);
  }
  assert.equal(readinessFor(cfg, "settings").scene, false);
});

test("waitReady: a reveal_scene screen whose ready signal needs a drawn frame is painted while it waits (garage firstFrame)", async () => {
  const k = clock();
  const srcs = [];
  let drawn = false, paints = 0;
  const lit = png(20, 10, panel(grad));
  const spec = readinessFor({ default: { poll_ms: 50, stable_gap_ms: 10 }, screens: { "garage*": { ready: "G.firstFrame", stable: true, reveal_scene: true } } }, "garage");
  const r = await waitReady({
    evaluate: async (s) => {
      srcs.push(s);
      if (s.includes("revealScene")) { if (++paints >= 2) drawn = true; return { revealed: true, frames: 3, ms: 40, was: "hidden" }; }
      return { ...ready, custom: drawn };
    },
    shoot: async () => lit, root: "#carsetup", spec, openAt: 1000, now: k.now, sleep: k.sleep });
  assert.equal(r.ok, true);
  const order = srcs.map((s) => (s.includes("revealScene") ? "reveal" : "facts")).filter((x, i, a) => x !== a[i - 1]);
  assert.deepEqual(order, ["facts", "reveal", "facts", "reveal", "facts"],
    "painted while the signal is false, polled between paints; already painted, so not again before the stability check");
  assert.equal(paints, 2);
  assert.ok(r.first.ready >= 1000, "the second paint waited reveal_every_ms (1 s), not every poll");
});

test("waitReady present_scene: paints until ready, then once more AFTER ready, each paint awaiting the soft present; two-shot settle kept (#129)", async () => {
  const k = clock();
  const srcs = [];
  let paints = 0, shots = 0;
  const lit = png(20, 10, panel(grad));
  const spec = readinessFor({ default: { poll_ms: 50, stable_gap_ms: 10, max_ms: 5000 },
    screens: { careergarage: { ready: "G.firstFrame", stable: true, reveal_scene: true, present_scene: true } } }, "careergarage");
  assert.equal(spec.present_scene, true); assert.equal(spec.freeze_scene, false);
  const r = await waitReady({
    evaluate: async (s) => {
      srcs.push(s);
      if (s.includes("revealScene")) { paints++; return { revealed: true, frames: 3, frozen: null, presented: 4 + paints }; }
      return { ...ready, custom: paints >= 1 };   // the first paint stamps the ready signal
    },
    shoot: async () => { shots++; return lit; }, root: "#carsetup", spec, openAt: 1000, now: k.now, sleep: k.sleep });
  assert.equal(r.ok, true);
  assert.equal(paints, 2, "the paint that made `ready` true predates it, so the scene is painted (and presented) again");
  const reveals = srcs.filter((s) => s.includes("revealScene"));
  for (const s of reveals) { assert.match(s, /"present_ms":5000/); assert.doesNotMatch(s, /"freeze"/); }
  assert.equal(r.reveal.presented, 6);
  assert.equal(shots, 2, "not frozen: two shots that must match");
});

test("waitReady: a ready signal that never comes names the in-page diagnosis (ready_why) and does not paint plain screens", async () => {
  const k = clock();
  const srcs = [];
  const spec = readinessFor({ default: { poll_ms: 50, max_ms: 600 }, screens: { s: { ready: "false", ready_why: "why()" } } }, "s");
  const r = await waitReady({ evaluate: async (s) => { srcs.push(s); return { ...ready, custom: false, readyWhy: "firstFrame null, cover down" }; },
    root: "#x", spec, openAt: null, now: k.now, sleep: k.sleep });
  assert.equal(r.ok, false);
  assert.equal(r.why, "ready signal: firstFrame null, cover down");
  assert.equal(srcs.some((s) => s.includes("revealScene")), false, "no reveal_scene: never painted");
  assert.match(srcs[0], /"why":"why\(\)"/);
});

test("revealScene: shows #game, paints frames with headless off, then holds the frame (headless on); undo info kept", async () => {
  const saved = { document: globalThis.document, apex: globalThis.__apex, raf: globalThis.requestAnimationFrame, undo: globalThis.__archiveShotUndo };
  const game = { style: { visibility: "hidden" } };
  const calls = [];
  globalThis.document = { getElementById: (id) => (id === "game" ? game : null) };
  globalThis.__apex = { headless: (v) => calls.push(v) };
  globalThis.requestAnimationFrame = (f) => setTimeout(f, 1);
  delete globalThis.__archiveShotUndo;
  try {
    const r = await revealScene({ frames: 3 });
    assert.equal(r.revealed, true); assert.equal(r.frames, 3); assert.equal(r.was, "hidden");
    assert.equal(game.style.visibility, "visible");
    assert.deepEqual(calls, [false, true], "render on for the frames, then frozen");
    await revealScene({ frames: 1 });
    assert.equal(globalThis.__archiveShotUndo.scene.vis, "hidden", "the first call's state is what undo restores");
    globalThis.__apex = {};
    assert.deepEqual(await revealScene(), { revealed: false, why: "no #game or __apex.headless()" });
  } finally {
    Object.assign(globalThis, { document: saved.document, __apex: saved.apex, requestAnimationFrame: saved.raf });
    if (saved.undo === undefined) delete globalThis.__archiveShotUndo; else globalThis.__archiveShotUndo = saved.undo;
  }
});

test("waitReady: reveal_scene screens paint the scene before each stability check and record it", async () => {
  const k = clock();
  const srcs = [];
  let shots = 0;
  const lit = png(20, 10, panel(grad));
  const spec = readinessFor({ default: { poll_ms: 50, stable_gap_ms: 10 }, screens: { cameratuner: { stable: true, scene: true, reveal_scene: true } } }, "cameratuner");
  assert.equal(spec.reveal_frames, 3);
  const r = await waitReady({
    evaluate: async (s) => { srcs.push(s); return s.startsWith("(async function revealScene") || s.includes("function revealScene") ? { revealed: true, frames: 3, ms: 40, was: "hidden" } : { ...ready, scenePts }; },
    shoot: async () => { shots++; return lit; }, root: "#camtune", spec, openAt: 1000, now: k.now, sleep: k.sleep });
  assert.equal(r.ok, true);
  assert.deepEqual(r.reveal, { revealed: true, frames: 3, ms: 40, was: "hidden" });
  const order = srcs.map((s) => (s.includes("revealScene") ? "reveal" : "facts"));
  assert.deepEqual(order, ["facts", "reveal", "facts"], "facts, then paint, then fresh scene points with #game shown");
  assert.match(srcs[1], /\{"frames":3\}/);
  assert.equal(r.scene.blackPct, 0);
});

test("waitReady: a revealed scene is repainted only after a black / undrawn check, never after 'not settled' (run 50491581768)", async () => {
  const lit = png(20, 10, panel(grad)), lit2 = png(20, 10, (x, y) => (x < 10 ? [200, 200, 200] : grad(x, y)));
  const spec = readinessFor({ default: { poll_ms: 50, stable_gap_ms: 10, max_ms: 5000 }, screens: { s: { stable: true, reveal_scene: true } } }, "s");
  const run = async (frame) => {   // frame(shot index, paints so far)
    const k = clock();
    let shots = 0, paints = 0, paintAt = [];
    const r = await waitReady({ evaluate: async (s) => { if (s.includes("revealScene")) { paints++; paintAt.push(k.now()); return { revealed: true, frames: 3 }; } return ready; },
      shoot: async () => frame(shots++, paints), root: "#x", spec, openAt: null, now: k.now, sleep: k.sleep });
    return { r, paints, paintAt };
  };
  const moving = await run((i) => [lit, lit2, lit, lit][Math.min(i, 3)]);   // first check: changed; second: settled
  assert.equal(moving.r.ok, true); assert.equal(moving.paints, 1, "a frame still landing is waited for, not repainted");
  const blk = png(20, 10, () => [0, 0, 0]);
  const black = await run((i, paints) => (paints < 2 ? blk : lit));   // black until painted again
  assert.equal(black.r.ok, true); assert.equal(black.paints, 2, "a black scene is painted again");
  assert.ok(black.paintAt[1] - black.paintAt[0] >= 1000, "at most every reveal_every_ms");
});

test("checkStable / waitReady: a screenshot that fails is a failed check with its reason, and the shots get shot_timeout_ms", async () => {
  const spec = readinessFor({ default: { poll_ms: 50, stable_gap_ms: 10, max_ms: 400 }, screens: { s: { stable: true } } }, "s");
  assert.equal(spec.shot_timeout_ms, 60000);
  const timeouts = [];
  const st = await checkStable(async (t) => { timeouts.push(t); throw new Error("page.screenshot: Timeout 12000ms exceeded.\nCall log"); }, spec, async () => {});
  assert.equal(st.ok, false); assert.equal(st.why, "screenshot failed: page.screenshot: Timeout 12000ms exceeded.");
  assert.deepEqual(timeouts, [60000]);
  const k = clock();
  let n = 0;
  const lit = png(20, 10, panel(grad));
  const r = await waitReady({ evaluate: async () => ready, shoot: async () => { if (n++ < 1) throw new Error("Timeout"); return lit; }, root: "#x", spec, openAt: null, now: k.now, sleep: k.sleep });
  assert.equal(r.ok, true, "one slow shot does not skip the cell; the wait goes on");
  const k2 = clock();
  const never = await waitReady({ evaluate: async () => ready, shoot: async () => { throw new Error("Timeout 60000ms exceeded."); }, root: "#x", spec, openAt: null, now: k2.now, sleep: k2.sleep });
  assert.equal(never.ok, false); assert.match(never.why, /screenshot failed: Timeout 60000ms exceeded/);
});

// ---- freeze_scene (run 50497969959: the race-view tuners never settled on CI) ---------------

test("revealScene freeze: freezes the live race, waits for f1-game's soft present, then holds the frame; undo keeps the prior freeze", async () => {
  const saved = { document: globalThis.document, apex: globalThis.__apex, raf: globalThis.requestAnimationFrame, undo: globalThis.__archiveShotUndo, glx: globalThis.GLX };
  const game = { style: { visibility: "hidden" } };
  const calls = [];
  let frozen = false;
  globalThis.document = { getElementById: (id) => (id === "game" ? game : null) };
  globalThis.__apex = {
    headless: (v) => calls.push(`headless ${v}`),
    info: () => ({ track: "monza", state: "race" }),
    freeze: (v) => { if (v === undefined) return frozen; calls.push(`freeze ${v}`); frozen = v; return v; },
    awaitPresent: async (ms) => { calls.push(`present ${ms}`); return 7; },
  };
  globalThis.GLX = { softPresentState: () => ({ on: true, gen: 6 }) };
  globalThis.requestAnimationFrame = (f) => setTimeout(f, 1);
  delete globalThis.__archiveShotUndo;
  try {
    const r = await revealScene({ frames: 2, freeze: true, present_ms: 5000 });
    assert.equal(r.revealed, true); assert.equal(r.frozen, true); assert.equal(r.presented, 7);
    assert.deepEqual(calls, ["freeze true", "headless false", "present 5000", "headless true"], "frozen first, rendered, presented, then held");
    assert.equal(globalThis.__archiveShotUndo.scene.frozen, false, "the race was running before: undo unfreezes it");
    calls.length = 0;
    await revealScene({ frames: 1, freeze: true, present_ms: 5000 });
    assert.equal(globalThis.__archiveShotUndo.scene.frozen, false, "a repaint does not overwrite the first state");

    // no soft present (headed / old tree): nothing awaited, said why, render still goes off again
    globalThis.GLX = { softPresentState: () => ({ on: false }) };
    calls.length = 0;
    const off = await revealScene({ frames: 1, freeze: true, present_ms: 5000 });
    assert.equal(off.presented, null); assert.equal(off.present_why, "soft present off");
    assert.equal(calls.includes("headless true"), true);
    // a present that times out: null + the error, render off again
    globalThis.GLX = { softPresentState: () => ({ on: true }) };
    globalThis.__apex.awaitPresent = async () => { throw new Error("awaitSoftPresent timeout after 5000 ms"); };
    calls.length = 0;
    const late = await revealScene({ frames: 1, freeze: true, present_ms: 5000 });
    assert.equal(late.presented, null); assert.match(late.present_why, /timeout/); assert.equal(calls.at(-1), "headless true");
    // off-race (garage, menus): never frozen
    globalThis.__apex.info = () => ({ track: null, state: "menu" });
    delete globalThis.__archiveShotUndo;
    calls.length = 0;
    const menu = await revealScene({ frames: 1, freeze: true, present_ms: 5000 });
    assert.equal(menu.frozen, null); assert.equal(calls.some((c) => c.startsWith("freeze")), false);
    assert.equal("frozen" in globalThis.__archiveShotUndo.scene, false);
    // without freeze the record keeps its old shape
    assert.deepEqual(Object.keys(await revealScene({ frames: 1 })).sort(), ["frames", "ms", "revealed", "was"]);
  } finally {
    Object.assign(globalThis, { document: saved.document, __apex: saved.apex, requestAnimationFrame: saved.raf });
    if (saved.undo === undefined) delete globalThis.__archiveShotUndo; else globalThis.__archiveShotUndo = saved.undo;
    if (saved.glx === undefined) delete globalThis.GLX; else globalThis.GLX = saved.glx;
  }
});

test("checkStable single: one shot, judged only for drawn (no settle diff)", async () => {
  const lit = png(20, 10, panel(grad)), blk = png(20, 10, () => [0, 0, 0]);
  const spec = readinessFor({ default: { stable_gap_ms: 10 } }, "x");
  let shots = 0;
  const r = await checkStable(async () => { shots++; return lit; }, spec, async () => { throw new Error("no gap sleep in single mode"); }, null, { single: true });
  assert.equal(r.ok, true); assert.equal(r.changedPct, null); assert.equal(shots, 1);
  const black = await checkStable(async () => blk, spec, async () => {}, null, { single: true });
  assert.equal(black.ok, false); assert.match(black.why, /mostly black/);
});

test("waitReady freeze_scene: a presented frame is checked with ONE shot; an unpresented one falls back to the two-shot settle", async () => {
  const lit = png(20, 10, panel(grad)), lit2 = png(20, 10, (x, y) => (x < 10 ? [200, 200, 200] : grad(x, y)));
  const spec = readinessFor({ default: { poll_ms: 50, stable_gap_ms: 10, max_ms: 5000 }, screens: { cameratuner: { stable: true, scene: true, reveal_scene: true, freeze_scene: true } } }, "cameratuner");
  assert.equal(spec.freeze_scene, true); assert.equal(spec.present_timeout_ms, 45000);
  const run = async (presented, frames) => {
    const k = clock(), srcs = [];
    let shots = 0;
    const r = await waitReady({ evaluate: async (s) => { srcs.push(s); return s.includes("revealScene") ? { revealed: true, frames: 3, frozen: true, presented } : { ...ready, scenePts }; },
      shoot: async () => frames[Math.min(shots++, frames.length - 1)], root: "#camtune", spec, openAt: 1000, now: k.now, sleep: k.sleep });
    return { r, shots, srcs };
  };
  // presented: a moving pair would fail a settle check, but the frame is finished, so one shot decides
  const one = await run(12, [lit, lit2]);
  assert.equal(one.r.ok, true); assert.equal(one.shots, 1); assert.equal(one.r.stable.changedPct, null);
  assert.equal(one.r.reveal.presented, 12);
  assert.match(one.srcs.find((s) => s.includes("revealScene")), /"freeze":true,"present_ms":5000/, "present wait capped by what is left of max_ms");
  // not presented (no soft present): two shots that must match, as before
  const two = await run(null, [lit, lit2, lit, lit]);
  assert.equal(two.r.ok, true); assert.ok(two.shots >= 4, String(two.shots));
});

test("ready_selector: a positive done signal that must match (datalive), named when it does not", async () => {
  const k = clock();
  const spec = readinessFor({ default: { poll_ms: 50, max_ms: 400 }, screens: { datalive: { ready_selector: "#datahub .dh-tabbody[data-state]" } } }, "datalive");
  assert.equal(conditions({ ...ready, selected: true }, spec, 0).ready, true);
  assert.equal(conditions({ ...ready, selected: false }, spec, 0).ready, false);
  assert.equal(conditions({ ...ready }, readinessFor({}, "x"), 0).ready, true, "no selector configured: not required");
  let src = null;
  const r = await waitReady({ evaluate: async (s) => { src = s; return { ...ready, selected: false }; }, root: "#datahub", spec, openAt: null, now: k.now, sleep: k.sleep });
  assert.equal(r.ok, false); assert.equal(r.why, "ready selector not matched");
  assert.match(src, /"sel":"#datahub \.dh-tabbody\[data-state\]"/);
  // in the page: querySelector decides; a bad selector is reported, not thrown
  const saved = globalThis.document;
  globalThis.document = { querySelector: (q) => { if (q === "#x") return null; if (q === "bad[") throw new Error("not a valid selector"); return q === "#ok" ? {} : null; },
    querySelectorAll: () => [], body: { querySelectorAll: () => [] }, fonts: { status: "loaded" } };
  try {
    assert.equal(readyFacts({ root: "#x", sel: "#ok" }).selected, true);
    assert.equal(readyFacts({ root: "#x", sel: "#missing" }).selected, false);
    assert.match(readyFacts({ root: "#x", sel: "bad[" }).selected, /^error: not a valid selector/);
    assert.equal("selected" in readyFacts({ root: "#x" }), false);
  } finally { globalThis.document = saved; }
});

test("config: the race-view tuners freeze their scene; datalive has a done selector and a longer budget; photostudio recipes get a timeout floor", () => {
  const cfg = JSON.parse(fs.readFileSync(new URL("../config/capture.json", import.meta.url), "utf8")).readiness;
  for (const s of ["cameratuner", "lightingtuner", "lightingtunerfly", "flybyeditor", "photocontrols"]) {
    const spec = readinessFor(cfg, s);
    assert.equal(spec.freeze_scene, true, s); assert.equal(spec.reveal_scene, true, s); assert.equal(spec.scene, true, s);
  }
  for (const s of ["garage", "garagewheels", "settings"]) assert.equal(readinessFor(cfg, s).freeze_scene, false, `${s}: not a live race view`);
  // the studios: painted by the hook and presented by f1-game, not the recipe's last present (run 50536461902)
  for (const s of ["photostudio", "photostudiocircuit"]) { const spec = readinessFor(cfg, s); assert.equal(spec.freeze_scene, true, s); assert.equal(spec.reveal_scene, true, s); }
  const dl = readinessFor(cfg, "datalive");
  assert.match(dl.ready_selector, /dh-tabbody\[data-state\]/); assert.match(dl.ready_selector, /^#dh-panel:not\(\[aria-busy="true"\]\) /, "f1-game #13936 panel flag, absent on older deploys"); assert.ok(dl.max_ms >= 60000, String(dl.max_ms));
  assert.equal(readinessFor(cfg, "datastandings").ready_selector, null, "other Data Hub tabs keep data*");
  assert.equal(readinessFor(cfg, "dataresults").ready_selector, '#dh-panel:not([aria-busy="true"])', "RESULTS waits on OpenF1 like LIVE (run 50526332090)");
  assert.equal(readinessFor(cfg, "photostudiocircuit").open_timeout_ms, 180000);
  assert.equal(readinessFor(cfg, "photostudiocircuit", 2).open_timeout_ms, 360000, "the retry pass scales it like every budget");
  assert.equal(readinessFor(cfg, "title").open_timeout_ms, 0);
});

test("freeze_scene screens: a visor outline over a black world (scene luma 15-20) is not drawn; real frames are (run 50502125592)", () => {
  const cfg = JSON.parse(fs.readFileSync(new URL("../config/capture.json", import.meta.url), "utf8")).readiness;
  for (const s of ["cameratuner", "lightingtuner", "lightingtunerfly", "flybyeditor", "photocontrols", "pausephoto"]) {
    const spec = readinessFor(cfg, s);
    assert.equal(spec.freeze_scene, true, s);
    for (const [blackPct, luma] of [[71.3, 16.4], [73.7, 15.1], [53.2, 18.3], [65.6, 19.5]]) assert.equal(judgeScene({ points: 400, blackPct, luma }, spec).ok, false, `${s} ${luma}`);
    for (const [blackPct, luma] of [[10.6, 45.7], [31.7, 45.9], [24.7, 64.8]]) assert.equal(judgeScene({ points: 400, blackPct, luma }, spec).ok, true, `${s} ${luma}`);
  }
  assert.equal(readinessFor(cfg, "photostudiocircuit").scene_min_luma, 12, "not a frozen race view: default");
  const w = readinessFor(cfg, "watch");
  assert.equal(w.ready_selector, '#dh-panel:not([aria-busy="true"])'); assert.ok(w.max_ms >= 60000);
});

test("readyFacts fonts: the faces' own status, not the set's (the set lags behind long frames)", () => {
  const root = { querySelectorAll: () => [] };
  const set = (status, faces) => Object.assign([...faces], { status });
  const face = (family, status, weight = "400", style = "normal") => ({ family, status, weight, style });
  const saved = globalThis.document;
  try {
    // run 50518424193 desktop b7: the face is in, the set still says "loading" (no layout since)
    globalThis.document = { querySelector: () => root, body: root, fonts: set("loading", [face("Titillium Web", "loaded", "600")]) };
    assert.equal(readyFacts({ root: "#garage" }).fonts, true);
    globalThis.document.fonts = set("loading", [face("Titillium Web", "loaded", "600"), face("Titillium Web", "loading", "700", "italic"), face("Saira Wordmark", "unloaded")]);
    const f = readyFacts({ root: "#garage" });
    assert.equal(f.fonts, false);
    assert.deepEqual(f.fontsLoading, ["Titillium Web 700 italic"]);
    const c = conditions({ ...f, busy: [], images: [], inflight: 0, idleMs: 1e9 }, { network: false, min_ms: 0 }, 0);
    assert.equal(describeNotReady(c, f, null), "fonts: Titillium Web 700 italic loading");
    globalThis.document.fonts = set("loaded", [face("X", "error")]);
    assert.equal(readyFacts({ root: "#garage" }).fonts, true, "a failed face is not loading (the set says loaded too)");
    globalThis.document.fonts = { status: "loading" };   // no iterable FontFaceSet: the set's status
    assert.deepEqual([readyFacts({ root: "#garage" }).fonts, readyFacts({ root: "#garage" }).fontsLoading], [false, ["document.fonts loading"]]);
    globalThis.document.fonts = undefined;
    assert.equal(readyFacts({ root: "#garage" }).fonts, true);
  } finally { globalThis.document = saved; }
});

// ---- settle (photostudio*: the garage exterior, run 50536461902) ---------------------------------

test("conditions / describeNotReady: settle is its own condition, named with settle_why", () => {
  const spec = readinessFor({ screens: { s: { settle: "x.done", settle_why: "why()" } } }, "s");
  assert.equal(spec.settle, "x.done");
  const facts = { ...ready, settled: false, settleWhy: "garage exterior loading" };
  const c = conditions(facts, spec, 0);
  assert.equal(c.settle, false); assert.equal(c.ready, true, "the frame-stamped signal is apart from settle");
  assert.equal(describeNotReady(c, facts, null), "settling: garage exterior loading");
  assert.equal(conditions({ ...facts, settled: true }, spec, 0).settle, true);
  assert.equal("settle" in conditions(ready, readinessFor({}), 0), false, "screens without settle: no condition");
  assert.equal(describeNotReady({ busy: true, fonts: true, images: true, network: true, ready: true, min: true }, ready, null), "", "old-shape conds");
});

test("readyFacts: evaluates settle and, while it does not hold, settle_why", () => {
  const root = { querySelectorAll: () => [] };
  const saved = globalThis.document;
  globalThis.document = { querySelector: () => root, body: root, fonts: { status: "loaded" } };
  globalThis.__ext = "loading";
  try {
    const f = readyFacts({ root: "#photo-studio", settle: "globalThis.__ext !== 'loading'", settleWhy: "'garage exterior ' + globalThis.__ext" });
    assert.equal(f.settled, false); assert.equal(f.settleWhy, "garage exterior loading");
    globalThis.__ext = "ready";
    const g = readyFacts({ root: "#photo-studio", settle: "globalThis.__ext !== 'loading'", settleWhy: "'x'" });
    assert.equal(g.settled, true); assert.equal("settleWhy" in g, false);
    assert.match(readyFacts({ root: "#x", settle: "nope(" }).settled, /^error: /);
    assert.equal("settled" in readyFacts({ root: "#x" }), false, "no settle: no field");
  } finally { globalThis.document = saved; delete globalThis.__ext; }
});

// The studio's run: the recipe's frame is up (ready holds), the exterior loads headless (settle false), and
// the frame to shoot is one painted AFTER it loaded. `ext`: polls until the exterior is ready.
async function studioRun({ ext = 4, homeReadyDropsAt = null, frames = null, max_ms = 60000 } = {}) {
  const k = clock(), srcs = [];
  let polls = 0, paints = 0, settledAtPaint = [];
  const lit = png(20, 10, panel(grad));
  const spec = readinessFor({ default: { poll_ms: 50, stable_gap_ms: 10 }, screens: { "photostudio*": {
    ready: "home()", settle: "ext()", settle_why: "why()", stable: true, scene: true, reveal_scene: true, freeze_scene: true, max_ms } } }, "photostudio");
  const settled = () => polls > ext;
  const r = await waitReady({
    evaluate: async (s) => {
      srcs.push(s);
      if (s.includes("revealScene")) { paints++; settledAtPaint.push(settled()); return { revealed: true, frames: 3, ms: 40, was: "", frozen: null, presented: paints + 1 }; }
      polls++;
      // the home scene clears homeReady when the exterior arrives; only a painted frame sets it again
      const home = homeReadyDropsAt == null || polls < homeReadyDropsAt || paints > 0;
      return { ...ready, scenePts, custom: home, settled: settled(), ...(settled() ? {} : { settleWhy: "garage exterior loading" }) };
    },
    shoot: async () => (frames ? frames(settledAtPaint) : lit), root: "#photo-studio", spec, openAt: 1000, now: k.now, sleep: k.sleep });
  return { r, srcs, paints, settledAtPaint };
}

test("waitReady settle: nothing is painted while the exterior loads; the shot is a frame painted after it settled", async () => {
  const { r, paints, settledAtPaint, srcs } = await studioRun({ ext: 4 });
  assert.equal(r.ok, true);
  assert.equal(paints, 1, "one paint, made once settle held");
  assert.deepEqual(settledAtPaint, [true]);
  assert.ok(r.first.settle > r.first.ready, "ready (the recipe's frame) held first, settle later");
  const order = srcs.map((s) => (s.includes("revealScene") ? "reveal" : "facts")).filter((x, i, a) => x !== a[i - 1]);
  assert.deepEqual(order, ["facts", "reveal", "facts"], "polls while loading, then paint, then fresh scene points");
  assert.match(srcs[0], /"settle":"ext\(\)","settleWhy":"why\(\)"/);
});

test("waitReady settle: homeReady cleared when the exterior arrives is painted for only after settle (no paint while loading)", async () => {
  const { r, paints, settledAtPaint } = await studioRun({ ext: 6, homeReadyDropsAt: 3 });
  assert.equal(r.ok, true);
  assert.ok(settledAtPaint.every(Boolean), `every paint after the exterior loaded: ${settledAtPaint}`);
  assert.equal(paints, 1, "the paint for homeReady came after settle, so no second paint before the check");
});

test("waitReady settle: if settle drops after a paint (the exterior reloads), the scene is painted again once it holds", async () => {
  const k = clock(), srcs = [];
  let polls = 0, paints = 0;
  const paintPolls = [], shotAfter = [];
  const spec = readinessFor({ default: { poll_ms: 50, stable_gap_ms: 10 }, screens: { s: { ready: "home()", settle: "ext()", stable: true, scene: true, reveal_scene: true, freeze_scene: true } } }, "s");
  const lit = png(20, 10, panel(grad));
  const r = await waitReady({
    evaluate: async (s) => {
      srcs.push(s);
      if (s.includes("revealScene")) { paints++; paintPolls.push(polls); return { revealed: true, presented: paints + 1 }; }
      polls++;
      // settled on poll 1 (painted for homeReady), then a reload (failed -> loading) on polls 2-3, settled again from poll 4
      return { ...ready, scenePts, custom: paints > 0, settled: polls === 1 || polls >= 4 };
    },
    shoot: async () => { shotAfter.push(paintPolls.at(-1)); return lit; }, root: "#photo-studio", spec, openAt: 1000, now: k.now, sleep: k.sleep });
  assert.equal(r.ok, true);
  assert.deepEqual(paintPolls, [1, 4], "painted for homeReady while settled, then again after the reload settled");
  assert.deepEqual(shotAfter, [4], "the one (presented) shot is of the second paint");
});

// The garage (present_scene, #199): the painted frame itself can ask for another outside (a career team's circuit
// after free play's), so `settle` held before the paint and not after it. That frame shows the bay without its
// outside: it must not be shot.
async function garageRun({ loadPolls = 3, max_ms = 60000, paintMs = 0 } = {}) {
  const k = clock();
  let polls = 0, paints = 0, dropAt = Infinity;
  const paintedLoaded = [], shotAfter = [];
  const cfg = JSON.parse(fs.readFileSync(new URL("../config/capture.json", import.meta.url), "utf8")).readiness;
  const spec = { ...readinessFor(cfg, "careergarage"), poll_ms: 50, stable_gap_ms: 10, max_ms };
  const loaded = () => polls < dropAt || polls >= dropAt + loadPolls;
  const r = await waitReady({
    evaluate: async (s) => {
      if (s.includes("revealScene")) {
        paints++; if (paints === 1) dropAt = polls + 1; else paintedLoaded.push(loaded());
        await k.sleep(paintMs);
        return { revealed: true, frames: 3, ms: 40, was: "", frozen: null, presented: paints + 1 };
      }
      polls++;
      return { ...ready, custom: true, settled: loaded(), ...(loaded() ? {} : { settleWhy: "garage exterior loading" }) };
    },
    shoot: async () => { shotAfter.push(paints); return png(20, 10, panel(grad)); },
    root: "#carsetup", spec, openAt: 1000, now: k.now, sleep: k.sleep });
  return { r, paints, paintedLoaded, shotAfter };
}

test("waitReady settle: an outside the painted frame itself asked for is waited for, then painted, before any shot (#199)", async () => {
  const { r, paints, paintedLoaded, shotAfter } = await garageRun();
  assert.equal(r.ok, true);
  assert.equal(paints, 2, "one paint that started the load, one after it");
  assert.deepEqual(paintedLoaded, [true]);
  assert.deepEqual([...new Set(shotAfter)], [2], "both stability shots are of the second paint");
});

test("waitReady settle: an outside that drops with the paint and never loads is reported by name, never shot (#199)", async () => {
  for (const paintMs of [0, 5000]) {   // still inside the budget, and a paint that used it up
    const { r, shotAfter } = await garageRun({ loadPolls: 1e9, max_ms: 2000, paintMs });
    assert.equal(r.ok, false);
    assert.equal(r.why, "settling: garage exterior loading");
    assert.deepEqual(shotAfter, []);
  }
});

test("config garage*, selectcar, careergarage: wait for the outside exactly as photostudio* does (#199)", () => {
  const cfg = JSON.parse(fs.readFileSync(new URL("../config/capture.json", import.meta.url), "utf8"));
  const ps = readinessFor(cfg.readiness, "photostudio");
  for (const s of ["garage", "garageteam", "garagelivery-body", "garage-camera", "selectcar", "careergarage"]) {
    const spec = readinessFor(cfg.readiness, s);
    assert.equal(spec.settle, ps.settle, s); assert.equal(spec.settle_why, ps.settle_why, s);
    assert.equal(spec.present_scene, true, `${s}: the settled scene is painted and presented`);
  }
  // an outside that never loads: "not ready after Ns", carried like the studio's instead of failing the capture
  assert.ok(cfg.carry_forward.timeout_reasons.some((x) => new RegExp(x).test("not ready after 60s (settling: garage exterior loading)")));
  // the exterior states f1-game reports: only a load under way or a failed one holds the shot
  const at = (status) => { globalThis.window = { __apex: 1 }; globalThis.__apex = { garagePrebuild: () => ({ exterior: { status } }) }; return (0, eval)(ps.settle); };
  const saved = [globalThis.window, globalThis.__apex];
  try { assert.deepEqual(["loading", "failed", "ready", "unsupported", "idle"].map(at), [false, false, true, true, true]); }
  finally { [globalThis.window, globalThis.__apex] = saved; if (!saved[0]) delete globalThis.window; if (!saved[1]) delete globalThis.__apex; }
});

test("waitReady settle: an exterior that never loads skips the cell naming it, without painting", async () => {
  const { r, paints } = await studioRun({ ext: 1e9, max_ms: 2000 });
  assert.equal(r.ok, false);
  assert.equal(paints, 0);
  assert.equal(r.why, "settling: garage exterior loading");
});

test("config photostudio*: waits for the garage exterior; dark settled studio frames pass, undrawn ones do not (measured, f1-game 966c1a554b)", () => {
  const cfg = JSON.parse(fs.readFileSync(new URL("../config/capture.json", import.meta.url), "utf8")).readiness;
  const ps = readinessFor(cfg, "photostudio");
  assert.match(ps.settle, /garagePrebuild\(\)/); assert.match(ps.settle, /'loading', 'failed'/); assert.match(ps.settle_why, /garage exterior/);
  assert.equal(ps.reveal_scene, true); assert.equal(ps.freeze_scene, true); assert.ok(ps.max_ms >= 60000);
  assert.match(ps.ready, /homeReady === '1'/, "the frame-stamped studio signal stays `ready`");
  // drawn, exterior settled, all 6 cells: [whole-frame black %, scene black %, scene luma]
  const drawn = [[62.7, 82.4, 9.3], [63.3, 82.2, 10.1], [46.4, 78.9, 9.0], [59.3, 76.9, 14.8], [56.4, 75, 16.6], [47.1, 66.9, 26.4], [41.7, 68.8, 20.7], [60.2, 78, 14.9]];
  // the same frames with #game / #game-soft hidden
  const undrawn = [[75.1, 100, 12.1], [59.6, 100, 12.2], [76.7, 100, 12.4], [67.7, 100, 11.9], [77.6, 100, 12.4]];
  for (const [whole, blackPct, luma] of drawn) {
    assert.ok(whole <= ps.blank_max_pct, `drawn ${whole}`);
    assert.equal(judgeScene({ points: 400, blackPct, luma }, ps).ok, true, `drawn scene ${blackPct}/${luma}`);
  }
  for (const [, blackPct, luma] of undrawn) assert.equal(judgeScene({ points: 400, blackPct, luma }, ps).ok, false, `undrawn scene ${blackPct}/${luma}`);
  assert.ok(63.2 <= ps.blank_max_pct, "run 50536461902's drawn frame (63.2 %) is no longer 'mostly black'");
  assert.equal(judgeScene({ points: 400, blackPct: 100, luma: 0 }, ps).ok, false, "a black clear");
});
