// node --test tests/*.test.mjs — capture retry tails (#129 follow-up): Data Hub API fixtures
// (scripts/capture/api-fixtures.mjs) and the two-phase recipe click (hook.mjs twoPhaseClick). No browser.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { fixtureKey, fixturePath, apiFixturesConfig, fixtureHandler, readFixture, writeFixture, fixtureScreens, hostPattern } from "../scripts/capture/api-fixtures.mjs";
import { twoPhaseClick } from "../scripts/capture/hook.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const HOSTS = ["api.openf1.org", "api.jolpi.ca"];

/** A Playwright Route stand-in: records what the handler did. */
function fakeRoute(url, method = "GET", live = { status: 200, body: '{"live":1}' }) {
  const did = [];
  return {
    did,
    request: () => ({ url: () => url, method: () => method }),
    continue: async () => { did.push(["continue"]); },
    abort: async () => { did.push(["abort"]); },
    fulfill: async (o) => { did.push(["fulfill", o]); },
    fetch: async () => ({ status: () => live.status, headers: () => ({ "content-type": "application/json" }), text: async () => live.body }),
  };
}

test("fixturePath: per host, keyed by the full URL; other hosts are not routed", () => {
  const a = fixturePath("/fx", HOSTS, "https://api.openf1.org/v1/laps?session_key=1");
  assert.equal(a, path.join("/fx", "api.openf1.org", fixtureKey("https://api.openf1.org/v1/laps?session_key=1")));
  assert.notEqual(a, fixturePath("/fx", HOSTS, "https://api.openf1.org/v1/laps?session_key=2"));
  assert.equal(fixturePath("/fx", HOSTS, "https://example.com/x"), null);
  assert.equal(fixturePath("/fx", HOSTS, "not a url"), null);
});

test("hostPattern matches only the configured hosts; fixtureScreens picks the Data Hub screens of a run", () => {
  const re = hostPattern(HOSTS);
  assert.ok(re.test("https://api.openf1.org/v1/laps?session_key=1"));
  assert.ok(re.test("https://api.jolpi.ca/ergast/f1/2026.json"));
  assert.ok(!re.test("https://api.openf1.org.evil.example/v1"));
  assert.ok(!re.test("http://localhost:8080/api.openf1.org/x"));
  const rootOf = { title: "#overlay", datalive: "#datahub", watch: "#datahub", hudmanual: "#hud" };
  assert.deepEqual(fixtureScreens(["title", "datalive", "hudmanual", "watch"], rootOf), ["datalive", "watch"]);
  assert.deepEqual(fixtureScreens(["title", "hudmanual"], rootOf), [], "no Data Hub screen: no routing");
});

test("apiFixturesConfig: on by config, mode from env, off/invalid", () => {
  const cfg = { hosts: HOSTS, dir: "fixtures/data-api", mode: "replay" };
  assert.deepEqual(apiFixturesConfig(cfg, "/r", {}), { dir: path.resolve("/r", "fixtures/data-api"), hosts: HOSTS, mode: "replay" });
  assert.equal(apiFixturesConfig(cfg, "/r", { ARCHIVE_API_FIXTURES: "record" }).mode, "record");
  assert.equal(apiFixturesConfig(cfg, "/r", { ARCHIVE_API_FIXTURES: "off" }), null);
  assert.equal(apiFixturesConfig({ ...cfg, enabled: false }, "/r", {}), null);
  assert.equal(apiFixturesConfig(null, "/r", {}), null);
  assert.throws(() => apiFixturesConfig(cfg, "/r", { ARCHIVE_API_FIXTURES: "nope" }), /replay\|record\|off/);
});

test("replay: a fixture is served with CORS; a miss goes live and is logged once", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "fx-")), o = { dir, hosts: HOSTS, mode: "replay" };
  const url = "https://api.openf1.org/v1/weather?session_key=11436";
  writeFixture(fixturePath(dir, HOSTS, url), { url, status: 200, contentType: "application/json", body: '[{"air":25.4}]' });
  const logs = [], h = fixtureHandler(o, { log: (l) => logs.push(l) });
  const hit = fakeRoute(url);
  await h(hit);
  assert.equal(hit.did[0][0], "fulfill");
  assert.equal(hit.did[0][1].body, '[{"air":25.4}]');
  assert.equal(hit.did[0][1].headers["access-control-allow-origin"], "*");
  const miss = "https://api.openf1.org/v1/laps?session_key=11436";
  for (let i = 0; i < 2; i++) { const r = fakeRoute(miss); await h(r); assert.deepEqual(r.did, [["continue"]]); }
  assert.deepEqual(logs, [`archive hook: api fixture miss (live): ${miss}`]);
  assert.deepEqual(h.stats, { hit: 1, miss: 2, recorded: 0 });
  const post = fakeRoute(url, "POST");
  await h(post);
  assert.deepEqual(post.did, [["continue"]], "only GETs are fixtures");
});

test("record: 200s are written and then replayed in the same run; a 429 is served but not stored", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "fx-")), o = { dir, hosts: HOSTS, mode: "record" };
  const logs = [], h = fixtureHandler(o, { log: (l) => logs.push(l) });
  const url = "https://api.jolpi.ca/ergast/f1/2026.json?limit=100";
  const r1 = fakeRoute(url, "GET", { status: 200, body: '{"MRData":{}}' });
  await h(r1);
  assert.equal(r1.did[0][1].body, '{"MRData":{}}');
  assert.deepEqual(readFixture(fixturePath(dir, HOSTS, url)), { url, status: 200, contentType: "application/json", body: '{"MRData":{}}' });
  const r2 = fakeRoute(url, "GET", { status: 500, body: "should not be fetched" });
  await h(r2);
  assert.equal(r2.did[0][1].body, '{"MRData":{}}', "recorded this run: served from the file");
  const limited = "https://api.openf1.org/v1/intervals?session_key=1";
  const r3 = fakeRoute(limited, "GET", { status: 429, body: "slow down" });
  await h(r3);
  assert.equal(r3.did[0][1].status, 429);
  assert.equal(fs.existsSync(fixturePath(dir, HOSTS, limited)), false);
  assert.match(logs.join("\n"), /not recorded \(HTTP 429\)/);
});

test("committed fixtures: every file is a 200 for a configured host and its name matches its URL", () => {
  const cfg = JSON.parse(fs.readFileSync(path.join(ROOT, "config/capture.json"), "utf8")).api_fixtures;
  const o = apiFixturesConfig(cfg, ROOT, {});
  let n = 0;
  for (const host of fs.readdirSync(o.dir)) {
    assert.ok(o.hosts.includes(host), `${host} is not in api_fixtures.hosts`);
    for (const f of fs.readdirSync(path.join(o.dir, host))) {
      const rec = readFixture(path.join(o.dir, host, f));
      assert.equal(rec.status, 200, f);
      assert.equal(fixturePath(o.dir, o.hosts, rec.url), path.join(o.dir, host, f), `${f} is not the key of ${rec.url}`);
      JSON.parse(rec.body);
      n++;
    }
  }
  assert.ok(n > 0, "no fixtures committed");
});

test("twoPhaseClick: trial on the recipe deadline, then the dispatch budget; passthroughs", async () => {
  const calls = [], click = async (...a) => { calls.push(a); return "ok"; };
  assert.equal(await twoPhaseClick(click, ["#mb-garage"], 60000, { log: () => {} }), "ok");
  assert.deepEqual(calls, [["#mb-garage", { trial: true }], ["#mb-garage", { timeout: 60000 }]]);
  calls.length = 0;
  await twoPhaseClick(click, ["#pm-resume", { timeout: 15000 }], 60000);
  assert.deepEqual(calls, [["#pm-resume", { timeout: 15000, trial: true }], ["#pm-resume", { timeout: 60000 }]]);
  calls.length = 0;
  await twoPhaseClick(click, ["#x", { timeout: 90000 }], 60000);
  assert.equal(calls[1][1].timeout, 90000, "a longer recipe timeout is kept");
  for (const args of [["#x"], ["#x", { trial: true }], ["#x", { timeout: 0 }]]) {
    calls.length = 0;
    await twoPhaseClick(click, args, args.length === 1 ? 0 : 60000);
    assert.equal(calls.length, 1, `one plain call for ${JSON.stringify(args)}`);
  }
  // an unactionable control still fails on the trial (its own deadline), and nothing is clicked
  calls.length = 0;
  const failing = async (sel, o) => { calls.push(o); if (o.trial) throw new Error("page.click: Timeout 12000ms exceeded."); };
  await assert.rejects(twoPhaseClick(failing, ["#gone"], 60000), /Timeout 12000ms/);
  assert.equal(calls.length, 1);
  // a slow handler is logged
  const logs = [], t0 = Date.now();
  await twoPhaseClick(async () => {}, ["#mb-garage"], 60000, { log: (l) => logs.push(l), slowMs: -1 });
  assert.match(logs[0], /click\(#mb-garage\) took \d+\.\d s to dispatch/);
  assert.ok(Date.now() - t0 < 1000);
});
