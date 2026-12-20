// api-fixtures.mjs — the Data Hub's live F1 APIs served from committed fixtures during capture.
//
// f1-game's Data Hub (js/data/api.js -> js/data/api-transport.js) reads OpenF1
// (https://api.openf1.org/v1, 28 requests/min on the free tier, 10-20 s back-offs on a 429) and
// Jolpica (https://api.jolpi.ca/ergast/f1). A capture runs ~35 shoot jobs at once from GitHub's IP
// pool, so datalive/watch sat "loading…" past their 75 s budget and needed retry passes (runs
// 50581170512, 50497969959), and the screens showed whatever the live feed said that minute.
// With config/capture.json `api_fixtures`, every browser context routes those hosts
// (context.route) to fixtures/data-api/<host>/<key>.json, recorded once from the live APIs:
//   mode "replay" (default): a fixture hit is fulfilled from disk (no network, no rate limit,
//     same bytes every run); a miss falls back to the live API and is logged
//     ("archive hook: api fixture miss (live): <url>") so a stale fixture set shows in the job log;
//   mode "record" (scripts/capture/record-api-fixtures.mjs): every request goes live once and its
//     response is written; repeated URLs are served from the file just written.
// URLs are deterministic because the page clock is pinned (config determinism.fixed_time): the
// season, `session_key=latest` and every query string are the same each run. The key is the URL
// itself (sha256, first 20 hex), and each file keeps the URL for humans and the refresh script.
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

/** File name (no directory) for one request URL. */
export const fixtureKey = (url) => crypto.createHash("sha256").update(String(url)).digest("hex").slice(0, 20) + ".json";

/** Absolute fixture path for `url` under `dir` (per host), or null for a host not in `hosts`. */
export function fixturePath(dir, hosts, url) {
  let u;
  try { u = new URL(url); } catch { return null; }
  if (!hosts.includes(u.hostname)) return null;
  return path.join(dir, u.hostname, fixtureKey(u.href));
}

/** The archive's config block -> hook options ({ dir, hosts, mode }) or null when off. */
export function apiFixturesConfig(cfg, root, env = process.env) {
  if (!cfg || cfg.enabled === false || !Array.isArray(cfg.hosts) || !cfg.hosts.length) return null;
  const mode = env.ARCHIVE_API_FIXTURES || cfg.mode || "replay";
  if (mode === "off") return null;
  if (!["replay", "record"].includes(mode)) throw new Error(`api_fixtures mode "${mode}" is not replay|record|off`);
  return { dir: path.resolve(root, cfg.dir || "fixtures/data-api"), hosts: cfg.hosts, mode };
}

/** The capture's screens that read the live APIs: those whose layer root is in `roots` (config
 *  api_fixtures.roots, default ["#datahub"]). `rootOf`: screen id -> root selector. Routing is only
 *  switched on for a run that shoots one of them: a routed context has Playwright intercept every
 *  request and drops the HTTP cache, a cost the 3D screens of a run without the Data Hub need not pay. */
export function fixtureScreens(screens, rootOf, roots = ["#datahub"]) {
  const want = new Set(roots);
  return screens.filter((id) => want.has(rootOf[id]));
}

/** Requests the fixtures answer, as a RegExp: matched in Playwright's server, not per request in this process. */
export const hostPattern = (hosts) => new RegExp(`^https?://(?:${hosts.map((h) => h.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|")})(?::\\d+)?/`);

/** One stored response: { url, status, contentType, body } (body as text; the APIs answer JSON). */
export function readFixture(file, fsx = fs) {
  try { return JSON.parse(fsx.readFileSync(file, "utf8")); } catch { return null; }
}

export function writeFixture(file, rec, fsx = fs) {
  fsx.mkdirSync(path.dirname(file), { recursive: true });
  fsx.writeFileSync(file, JSON.stringify(rec, null, 1) + "\n");
}

/** Headers a fulfilled cross-origin response needs for the page's fetch() to read it. */
export const fulfillHeaders = (rec) => ({ "content-type": rec.contentType || "application/json", "access-control-allow-origin": "*", "cache-control": "no-store" });

/**
 * The route handler for one context. `log` gets one line per missed URL (first miss only); stats
 * counts hits/misses/recorded. A request that is not a GET (none today) always goes live.
 */
export function fixtureHandler(o, { fsx = fs, log = console.error, stats = { hit: 0, miss: 0, recorded: 0 }, recordedFiles = new Set(), missed = new Set() } = {}) {
  const handler = async (route) => {
    const req = route.request(), url = req.url(), file = fixturePath(o.dir, o.hosts, url);
    if (!file || req.method() !== "GET") return route.continue();
    // replay: the stored answer; record: only what this run already recorded (a refresh re-fetches the rest)
    const have = o.mode === "replay" || recordedFiles.has(file) ? readFixture(file, fsx) : null;
    if (have) {
      stats.hit++;
      return route.fulfill({ status: have.status ?? 200, headers: fulfillHeaders(have), body: have.body ?? "" });
    }
    if (o.mode === "record") {
      let resp;
      try { resp = await route.fetch(); } catch (e) { log(`archive hook: api fixture record failed: ${url}: ${String(e?.message || e).split("\n")[0]}`); return route.abort().catch(() => {}); }
      const rec = { url, status: resp.status(), contentType: resp.headers()["content-type"] || "application/json", body: await resp.text() };
      // a rate-limited or failed answer is not a fixture: served this once, not stored
      if (rec.status === 200) { writeFixture(file, rec, fsx); recordedFiles.add(file); stats.recorded++; }
      else log(`archive hook: api fixture not recorded (HTTP ${rec.status}): ${url}`);
      return route.fulfill({ status: rec.status, headers: fulfillHeaders(rec), body: rec.body });
    }
    stats.miss++;
    if (!missed.has(url)) { missed.add(url); log(`archive hook: api fixture miss (live): ${url}`); }
    return route.continue();
  };
  handler.stats = stats;
  return handler;
}

// shared by every context of one process: a URL recorded for one cell is replayed for the next
const RECORDED = new Set(), MISSED = new Set(), STATS = { hit: 0, miss: 0, recorded: 0 };
let SUMMARY_ON = false;

/** Route `o.hosts` on a BrowserContext (idempotent per context). */
export async function routeApiFixtures(ctx, o, opts = {}) {
  if (!o || !ctx || ctx.__archiveApiFixtures) return;
  ctx.__archiveApiFixtures = true;
  if (!SUMMARY_ON) {
    SUMMARY_ON = true;   // one line per layout-audit process, in the job log beside its cells
    process.on("exit", () => { if (STATS.hit + STATS.miss + STATS.recorded) console.error(`archive hook: api fixtures (${o.mode}): ${STATS.hit} served, ${STATS.miss} live (no fixture), ${STATS.recorded} recorded`); });
  }
  const handler = fixtureHandler(o, { recordedFiles: RECORDED, stats: STATS, missed: MISSED, ...opts });
  await ctx.route(hostPattern(o.hosts), handler);
  return handler;
}
