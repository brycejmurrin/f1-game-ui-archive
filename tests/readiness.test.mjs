// Readiness before each shot (scripts/capture/readiness.mjs, #74).
import test from "node:test";
import assert from "node:assert/strict";
import zlib from "node:zlib";
import { readinessFor, conditions, describeNotReady, decodePng, frameStats, checkStable, waitReady, readyFacts, networkTracker } from "../scripts/capture/readiness.mjs";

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
