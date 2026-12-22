// watchdog.mjs, its hook.mjs wiring and capture.mjs's job deadline (#77; run 50592754504's cancelled desktop b5).
import test from "node:test";
import assert from "node:assert/strict";
import { cellBudgetMs, createWatchdog, isWatchdog, stepLabel, watchdogConfig, withTimeout, WatchdogError, WATCHDOG_DEFAULTS } from "../scripts/capture/watchdog.mjs";
import { patchPage, prepareShot, tagScreenOpens } from "../scripts/capture/hook.mjs";
import { readinessFor, waitReady } from "../scripts/capture/readiness.mjs";
import { deadlineSkips, jobDeadline, runNode } from "../scripts/capture/capture.mjs";
import fs from "node:fs";

const never = () => new Promise(() => {});
/** assert.rejects matcher on the message (what layout-audit records as the skip reason). */
const m = (re) => (e) => { assert.match(e.message, re); return true; };
const tick = (ms) => new Promise((r) => setTimeout(r, ms));
const fast = (o = {}) => watchdogConfig({ open_ms: 40, margin_ms: 20, grace_ms: 30, probe_ms: 20, heartbeat_ms: 0, ...o });

test("cellBudgetMs: open budget (open_timeout_ms floor, else open_ms) + max_ms + margin, scaled on the retry pass", () => {
  const wd = watchdogConfig({});
  assert.equal(cellBudgetMs(wd, { open_timeout_ms: 0, max_ms: 30000 }), 270000);          // cameratuner
  assert.equal(cellBudgetMs(wd, { open_timeout_ms: 180000, max_ms: 60000 }), 360000);    // photostudio*
  assert.equal(cellBudgetMs(wd, null), 240000);                                           // no readiness spec
  // retry pass: readinessFor already doubled the spec; open_ms and margin_ms double here
  assert.equal(cellBudgetMs(wd, { open_timeout_ms: 0, max_ms: 60000 }, 2), 540000);
  assert.deepEqual(watchdogConfig({ _why: "x", margin_ms: 5 }), { ...WATCHDOG_DEFAULTS, margin_ms: 5 });
});

test("config/capture.json watchdog: every cell's budget fits well inside the 15-min shoot job", () => {
  const cfg = JSON.parse(fs.readFileSync(new URL("../config/capture.json", import.meta.url), "utf8"));
  const wd = watchdogConfig(cfg.watchdog);
  assert.equal(wd.enabled, true);
  for (const id of ["cameratuner", "photostudio", "photostudiocircuit", "garage", "garagewheels", "title"]) {
    const ms = cellBudgetMs(wd, readinessFor(cfg.readiness, id, 1));
    assert.ok(ms <= 6 * 60000, `${id}: ${ms} ms`);
    assert.ok(ms >= 4 * 60000, `${id}: ${ms} ms is under the slow cells seen on CI`);
  }
});

test("a never-resolving step is cut at the cell budget with 'watchdog: <step>', and the next cell starts clean", async () => {
  const logs = [];
  const wd = createWatchdog({ cfg: fast(), budgetFor: () => 60, log: (m) => logs.push(m), label: () => "1280x800" });
  await wd.start();
  wd.screen("cameratuner");
  const t0 = Date.now();
  await assert.rejects(wd.run("readiness reveal + freeze_scene (awaitPresent)", never),
    (e) => e instanceof WatchdogError && /^watchdog: readiness reveal \+ freeze_scene \(awaitPresent\) \(cell over its 0s budget\)$/.test(e.message));
  assert.ok(Date.now() - t0 < 1000);
  assert.match(logs.join("\n"), /archive hook: watchdog: readiness reveal .* cameratuner 1280x800 after 0s/);
  // later steps of the expired cell fail at once
  await assert.rejects(wd.run("screenshot", async () => "png"), m(/^watchdog: screenshot/));
  // the next cell: the page answers the probe, so it runs normally
  await wd.start();
  assert.equal(await wd.run("evaluate(fn x)", async () => 7), 7);
  wd.finish();
});

test("the screen's own budget applies from the cell start (open() tags it)", async () => {
  const wd = createWatchdog({ cfg: fast(), budgetFor: (id) => (id === "slow" ? 400 : 30), log: () => {} });
  await wd.start();
  wd.screen("slow");
  assert.equal(await wd.run("click(#a)", () => tick(80).then(() => "ok")), "ok");
  wd.finish();
  await wd.start();
  wd.screen("quick");
  await assert.rejects(wd.run("click(#a)", () => tick(200)), m(/^watchdog: click\(#a\)/));
});

test("job deadline: no cell starts after it, and a running cell's steps stop at it", async () => {
  const logs = [];
  let t = 1000;
  const past = createWatchdog({ cfg: fast(), budgetFor: () => 1e6, deadlineAt: 500, now: () => t, log: (m) => logs.push(m) });
  await assert.rejects(past.start(), (e) => isWatchdog(e) && e.message === "watchdog: cell start (job deadline)" && e.watchdog.job);
  // An injected clock and timers, so the deadline wins without a race: the step's limit fires "early", while now() is
  // still a millisecond short of its deadline, as setTimeout can against Date.now() (main run 50675208476 read a job
  // deadline cut as "cell over its 1000s budget"). The label comes from which deadline the limit was armed for.
  const fake = () => {
    const f = { clock: 0, timers: [] };
    f.opts = { now: () => f.clock, setTimer: (fn, ms) => { const t = { fn, ms, at: f.clock + ms }; f.timers.push(t); return t; }, clearTimer: () => {} };
    f.fireEarly = (ms) => { const t = f.timers.find((x) => x.ms === ms); assert.ok(t, `a timer armed for ${ms} ms`); f.clock = t.at - 1; t.fn(); };
    return f;
  };
  const j = fake();
  const wd = createWatchdog({ cfg: fast(), budgetFor: () => 1e6, deadlineAt: 50, log: () => {}, ...j.opts });
  await wd.start();
  const jobCut = wd.run("waitForFunction(() => window.__apex.race)", never);
  j.fireEarly(50);
  await assert.rejects(jobCut, (e) => isWatchdog(e) && e.message === "watchdog: waitForFunction(() => window.__apex.race) (job deadline)" && e.watchdog.job);
  // the same early timer on a cell budget that ends before the job deadline is still a budget cut
  const b = fake();
  const cellCut = createWatchdog({ cfg: fast(), budgetFor: () => 20, deadlineAt: 1e6, log: () => {}, ...b.opts });
  await cellCut.start();
  const budgetCut = cellCut.run("click(#a)", never);
  b.fireEarly(20);
  await assert.rejects(budgetCut, (e) => e.message === "watchdog: click(#a) (cell over its 0s budget)" && !e.watchdog.job);
});

test("after an expiry a page that no longer answers is closed; its later cells skip at once", async () => {
  let closed = 0;
  const wd = createWatchdog({ cfg: fast(), budgetFor: () => 20, log: () => {}, probe: async () => false, close: async () => { closed++; } });
  await wd.start();
  await assert.rejects(wd.run("evaluate(fn busy)", never), m(/^watchdog: evaluate\(fn busy\)/));
  await assert.rejects(wd.start(), m(/^watchdog: page closed \(page did not answer in 0s after a watchdog expiry\)$/));
  assert.equal(closed, 1);
  await assert.rejects(wd.start(), m(/^watchdog: page closed/));
  await assert.rejects(wd.run("click(#mb-garage)", async () => 1), m(/^watchdog: page closed/));
});

test("backstop: a cell stuck in a call the hook does not wrap has its page closed grace_ms after the deadline", async () => {
  let closed = 0;
  const logs = [];
  const wd = createWatchdog({ cfg: fast({ grace_ms: 20 }), budgetFor: () => 20, log: (m) => logs.push(m), close: async () => { closed++; } });
  await wd.start();
  wd.screen("cameratuner");
  wd.run("keyboard.press(Escape)", async () => 1);   // the last named step; then something unwrapped hangs
  await tick(150);
  assert.equal(closed, 1);
  assert.match(logs.join("\n"), /cameratuner stuck in keyboard\.press\(Escape\) 0s past its deadline: closing the page/);
  // a cell that shot in time is never closed
  let closed2 = 0;
  const ok = createWatchdog({ cfg: fast({ grace_ms: 10 }), budgetFor: () => 20, log: () => {}, close: async () => { closed2++; } });
  await ok.start();
  ok.finish();
  await tick(100);
  assert.equal(closed2, 0);
});

test("heartbeat: a long cell names the step it is in", async () => {
  const logs = [];
  const wd = createWatchdog({ cfg: fast({ heartbeat_ms: 25 }), budgetFor: () => 1000, log: (m) => logs.push(m) });
  await wd.start();
  wd.screen("garage");
  await wd.run("readiness facts (settle)", () => tick(90));
  wd.finish();
  assert.match(logs.join("\n"), /watchdog: garage still in readiness facts \(settle\) \(0s of 1s\)/);
});

test("withTimeout and stepLabel", async () => {
  assert.equal(await withTimeout("x", 50, Promise.resolve(3)), 3);
  assert.equal(await withTimeout("x", 0, Promise.resolve(4)), 4);
  await assert.rejects(withTimeout("present", 20, never()), m(/^watchdog: present \(no answer in 0s\)$/));
  await assert.rejects(withTimeout("x", 50, Promise.reject(new Error("boom"))), /boom/);
  assert.equal(stepLabel("click", "#mb-garage"), "click(#mb-garage)");
  assert.equal(stepLabel("evaluate", function resetOverlays() {}), "evaluate(fn resetOverlays)");
  assert.equal(stepLabel("evaluate", () => window.__apex.headless(true)), "evaluate(() => window.__apex.headless(true))");
});

test("waitReady: a reveal whose awaitPresent never settles ends the wait as 'watchdog: readiness reveal + present_scene (awaitPresent)'", async () => {
  const spec = readinessFor({ screens: { garage: { stable: true, reveal_scene: true, present_scene: true, ready: "READY", max_ms: 60 } } }, "garage");
  const evaluate = async (src) => (String(src).includes("revealScene") || String(src).includes("headless(false)") ? never() : { busy: [], fonts: true, images: [], inflight: 0, idleMs: 1e6, custom: false });
  const asked = {};
  // the hook adds step_slack_ms to `ms`; here the step is simply cut after 50 ms
  const guard = (step, fn, ms) => { asked[step] = ms; return withTimeout(step, 50, fn()); };
  await assert.rejects(waitReady({ evaluate, shoot: async () => null, root: "#carsetup", spec, openAt: Date.now(), guard }),
    m(/^watchdog: readiness reveal \+ present_scene \(awaitPresent\) \(no answer in 0s\)$/));
  // a paint may take its own present wait (at least 1 s) plus revealScene's 6 s frame cap, even past max_ms
  assert.equal(asked["readiness reveal + present_scene (awaitPresent)"], 7000);
  assert.ok(asked["readiness facts"] <= 60);
});

test("prepareShot: a watchdog expiry in the rotate gate is not swallowed", async () => {
  const evaluate = async () => { throw new WatchdogError("watchdog: evaluate(fn passRotateGate) (cell over its 1s budget)"); };
  await assert.rejects(prepareShot(evaluate, "#x", {}, {}), m(/^watchdog: evaluate\(fn passRotateGate\)/));
});

/** A Playwright-shaped page whose recipe calls can be made to hang. */
function fakePage({ hang = new Set() } = {}) {
  const st = { closed: 0, onClose: null };
  const page = {
    evaluate: async (fn) => (hang.has(typeof fn === "function" ? fn.name : fn) ? never() : {}),
    screenshot: async () => Buffer.alloc(0),
    click: async (sel) => (hang.has(sel) ? never() : undefined),
    waitForFunction: async () => true,
    viewportSize: () => ({ width: 1280, height: 800 }),
    on: (ev, f) => { if (ev === "close") st.onClose = f; },
    close: async () => { st.closed++; st.onClose?.(); },
  };
  return { page, st };
}

test("patchPage: a recipe click that never resolves skips the cell as 'watchdog: click(...)'; the next cell runs", async () => {
  const { page } = fakePage({ hang: new Set(["#mb-hang"]) });
  const logs = [];
  const orig = console.error; console.error = (m) => logs.push(String(m));
  try {
    patchPage({ watchdog: { open_ms: 40, margin_ms: 20, grace_ms: 1000, probe_ms: 50, heartbeat_ms: 0 } }, page);
    const [screen] = tagScreenOpens([{ id: "hangs", open: (p) => p.click("#mb-hang") }]);
    await page.evaluate(function resetOverlays() {});
    await assert.rejects(screen.open(page), m(/^watchdog: click\(#mb-hang\) \(cell over its 0s budget\)$/));
    await page.evaluate(function resetOverlays() {});
    const [ok] = tagScreenOpens([{ id: "fine", open: (p) => p.click("#mb-ok") }]);
    await ok.open(page);
    await page.screenshot({ path: "/tmp/none/shots/fine__x.png" });
  } finally { console.error = orig; }
  assert.match(logs.join("\n"), /watchdog: click\(#mb-hang\) .*: hangs 1280x800/);
});

test("patchPage: a page that stops answering after an expiry is closed; its later cells fail fast", async () => {
  const hang = new Set(["#mb-hang"]);
  const { page, st } = fakePage({ hang });
  const orig = console.error; console.error = () => {};
  try {
    patchPage({ watchdog: { open_ms: 30, margin_ms: 10, grace_ms: 1000, probe_ms: 30, heartbeat_ms: 0 } }, page);
    await page.evaluate(function resetOverlays() {});
    await assert.rejects(page.click("#mb-hang"), m(/^watchdog: click/));
    hang.add("");   // the probe (an anonymous arrow) gets no answer either: the renderer is wedged
    const raw = page.evaluate;
    await assert.rejects(raw(function resetOverlays() {}), m(/^watchdog: page closed/));
    assert.equal(st.closed, 1);
  } finally { console.error = orig; }
});

test("patchPage: past the job deadline every new cell skips at its reset", async () => {
  const { page } = fakePage();
  const orig = console.error; console.error = () => {};
  try {
    patchPage({ deadlineAt: Date.now() - 1, watchdog: { heartbeat_ms: 0 } }, page);
    await assert.rejects(page.evaluate(function resetOverlays() {}), m(/^watchdog: cell start \(job deadline\)$/));
  } finally { console.error = orig; }
});

test("capture.mjs job deadline: passed(), the not-started skips, and runNode kills a child still running past it", async () => {
  const d = jobDeadline(1000, () => 999000);
  assert.equal(d.at, 1000000);
  assert.equal(d.passed(), false);
  assert.equal(jobDeadline(1000, () => 1000000).passed(), true);
  assert.equal(jobDeadline(undefined).passed(), false);
  assert.deepEqual(deadlineSkips(["garage"], [{ profile: "bryce", form: "desktop" }], "heavy lane"),
    [{ screen: "garage", profile: "bryce", form: "desktop", reason: "watchdog: job deadline (heavy lane not started)" }]);
  const logs = [];
  const t0 = Date.now();
  const code = await runNode(process.cwd(), ["-e", "setInterval(() => {}, 1000)"], process.env, null, { killAt: Date.now() + 100, log: (m) => logs.push(m) });
  assert.notEqual(code, 0);
  assert.ok(Date.now() - t0 < 5000);
  assert.match(logs[0], /still running past the job deadline: killing it/);
});

test("patchPage: #138's two-phase recipe click (click_dispatch_ms 60 s) is bounded by the cell watchdog", async () => {
  const calls = [];
  const { page } = fakePage();
  page.click = async (sel, o) => { calls.push(o); return o?.trial ? undefined : never(); };   // the handler never returns
  const orig = console.error; console.error = () => {};
  try {
    patchPage({ shotState: { clickDispatchMs: 60000 }, watchdog: { open_ms: 40, margin_ms: 20, grace_ms: 1000, heartbeat_ms: 0 } }, page);
    const [screen] = tagScreenOpens([{ id: "dispatch", open: (p) => p.click("#mb-garage") }]);
    await page.evaluate(function resetOverlays() {});
    const t0 = Date.now();
    await assert.rejects(screen.open(page), m(/^watchdog: click\(#mb-garage\) \(cell over its 0s budget\)$/));
    assert.ok(Date.now() - t0 < 2000);
  } finally { console.error = orig; }
  assert.equal(calls[0].trial, true);
  assert.equal(calls[1].timeout, 60000);
});

// Run 50954606673 (desktop b1) and archive-61: a desktop garagelivery-* reveal + awaitPresent takes ~145 s even alone;
// garage*'s 60 s max_ms + the default 60 s step slack cut it at "no answer in 120s" every run.
test("stepSlackMs: a readiness step_slack_ms override, capped by max_step_slack_ms; the cell budget grows by the extra", async () => {
  const { stepSlackMs } = await import("../scripts/capture/watchdog.mjs");
  const CFG = JSON.parse(fs.readFileSync(new URL("../config/capture.json", import.meta.url), "utf8"));
  const wd = watchdogConfig(CFG.watchdog);
  const garage = readinessFor(CFG.readiness, "garagelivery-wings");
  assert.equal(garage.pattern, "garage*");
  assert.equal(stepSlackMs(wd, garage), 120000);
  assert.ok(garage.max_ms + stepSlackMs(wd, garage) >= 145000 + 30000, "the measured 145 s step fits with room");
  assert.equal(stepSlackMs(wd, garage, 2), 240000, "the retry pass scales it");
  assert.equal(stepSlackMs(wd, readinessFor(CFG.readiness, "title")), wd.step_slack_ms, "no override: the default");
  assert.equal(stepSlackMs(wd, null), wd.step_slack_ms);
  assert.equal(stepSlackMs({ ...wd, max_step_slack_ms: 300000 }, { step_slack_ms: 900000 }), 300000, "hard upper bound");
  assert.equal(cellBudgetMs(wd, garage) - cellBudgetMs(wd, { ...garage, step_slack_ms: 0 }), 60000);
  assert.equal(cellBudgetMs(wd, readinessFor(CFG.readiness, "title")), wd.open_ms + 15000 + wd.margin_ms, "unchanged without an override");
});
