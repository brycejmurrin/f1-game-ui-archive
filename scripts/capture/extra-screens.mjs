// extra-screens.mjs — archive-side screens f1-game's catalog never shoots (issue #75).
//
// f1-game's tools/ui/menu-screens.mjs SCREENS is the catalog layout-audit --gallery shoots. It has
// no screen for most title doors (Daily, Time Trial, Watch, Learn, ...), the pause menu's other
// doors and folds, the select screen's chips, the career hub's doors or the live HUD a player
// reaches by pressing START. config/extra-screens.json describes those as RECIPES: a known catalog
// screen to start from (`from`), then UI clicks with selectors from f1-game's index.html and
// js/ui/*, then a readiness condition. Nothing in f1-game is edited: hook.mjs appends one SCREENS
// entry per recipe at capture time (the same way it appends extra viewports), so layout-audit
// boots, seeds, resets, lints and shoots them exactly like its own screens, in every cell.
//
// A recipe never fails a capture:
//   - static check (checkRecipes, before shooting): a selector id that is neither an id in
//     index.html nor a string in js/**, or a `from` screen gone from the catalog, drops the screen
//     with "recipe broken: ..." in capture.json `extra_screens.broken`;
//   - at run time a step or the readiness wait that times out throws "recipe broken: <id> step N
//     ...", which layout-audit records as that cell's skip reason. capture.mjs moves every extra
//     screen's skips (after the usual re-shoot pass) out of `skipped` into `extra_screens`, so a
//     game change shows up as a broken recipe in the manifest instead of a red run or a silently
//     missing screen. `only: "touch" | "fine" | "landscape" | "portrait" | "rotategate"` screens throw "n/a: ..." in other cells
//     (rotategate: a held phone in portrait, where f1-game gates the race; an iPad portrait has no gate).
//
// Schema (config/extra-screens.json `screens[]`):
//   { id, title, area, from, steps: [step], ready: { selector?, state?, apexState?, path?, timeout? },
//     root?, view?, only?, sweep?: "last", door?, note? }
//   only: touch|fine|landscape|portrait|rotategate (ONLY_MEDIA; other cells are n/a); sweep: "last" (shot after every other screen)
//   step: { click: SEL [, dispatch: true] [, ifVisible: true] (tap only while it shows) } | { open: DETAILS_SEL } (click its summary if closed)
//         | { select: SEL, value } | { wait: SEL [, state] }
//         | { pause: MS }     (every step takes an optional timeout, default 15000, and an optional
//         only: a step that runs only in cells with that pointer/orientation)
//   ready: every given condition must hold (no string eval: the game's CSP forbids it):
//     selector (+ state, default visible), apexState (__apex.info().state, e.g. "race"),
//     path (location.pathname ends with it, for a door that leaves the game page).
//   root: the screen root layout-audit measures (default: `from`'s root).
//   door: the selector the flow map names as the edge trigger (default: the first click).
// `edges[]` adds flow-map edges that need no shot (a door whose screen is already in the catalog).
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
export const DEFAULT_CONFIG = path.join(ROOT, "config/extra-screens.json");
export const BROKEN = "recipe broken";
export const NA = "n/a";
export const DEFAULT_TIMEOUT = 15000;
const ID_RE = /^[a-z][a-z0-9-]*$/;
const STEP_KINDS = ["click", "open", "select", "wait", "pause"];
const STATES = ["visible", "attached", "hidden", "detached"];
const ONLY = ["touch", "fine", "landscape", "portrait", "rotategate"];
/**
 * `only` -> the media query a cell must match. rotategate: the cells where f1-game shows its portrait
 * rotate-to-landscape race gate (css/overlays.css #rotate-device: portrait, coarse, <= 743 wide, <= 956 tall),
 * i.e. a held phone, not an iPad portrait (834x1194), which races in portrait with no gate.
 */
export const ONLY_MEDIA = {
  touch: "(pointer: coarse)", fine: "(pointer: fine)", landscape: "(orientation: landscape)", portrait: "(orientation: portrait)",
  rotategate: "(orientation: portrait) and (pointer: coarse) and (max-width: 743px) and (max-height: 956px)",
};

export function loadExtras(file = DEFAULT_CONFIG, readFile = fs.readFileSync) {
  return JSON.parse(readFile(file, "utf8"));
}

/** Schema problems of the config doc itself (archive-side typos). Empty = valid. */
export function validateConfig(doc) {
  const bad = [];
  if (!doc || !Array.isArray(doc.screens)) return ["extra-screens: no screens[] array"];
  const seen = new Set();
  doc.screens.forEach((r, i) => {
    const at = `extra-screens screens[${i}]${r && r.id ? ` (${r.id})` : ""}`;
    if (!r || typeof r !== "object") { bad.push(`${at}: not an object`); return; }
    if (!ID_RE.test(r.id || "")) bad.push(`${at}: id must match ${ID_RE}`);
    if (seen.has(r.id)) bad.push(`${at}: duplicate id`);
    seen.add(r.id);
    for (const k of ["title", "area", "from"]) if (typeof r[k] !== "string" || !r[k]) bad.push(`${at}: ${k} is required`);
    if (!Array.isArray(r.steps) || !r.steps.length) bad.push(`${at}: steps[] is required`);
    (r.steps || []).forEach((s, j) => {
      const kinds = STEP_KINDS.filter((k) => s && k in s);
      if (kinds.length !== 1) { bad.push(`${at} step ${j + 1}: exactly one of ${STEP_KINDS.join("|")}`); return; }
      if (kinds[0] === "pause" ? !(s.pause > 0 && s.pause <= 5000) : typeof s[kinds[0]] !== "string" || !s[kinds[0]]) bad.push(`${at} step ${j + 1}: bad ${kinds[0]}`);
      if (kinds[0] === "select" && typeof s.value !== "string") bad.push(`${at} step ${j + 1}: select needs a value`);
      if (s.state && !STATES.includes(s.state)) bad.push(`${at} step ${j + 1}: state must be ${STATES.join("|")}`);
      if (s.only && !ONLY.includes(s.only)) bad.push(`${at} step ${j + 1}: only must be ${ONLY.join("|")}`);
    });
    const rd = r.ready;
    if (!rd || (!rd.selector && !rd.apexState && !rd.path)) bad.push(`${at}: ready needs a selector, apexState or path`);
    for (const k of Object.keys(rd || {})) if (!["selector", "state", "apexState", "path", "timeout"].includes(k)) bad.push(`${at}: unknown ready key ${k}`);
    if (rd?.state && !STATES.includes(rd.state)) bad.push(`${at}: ready.state must be ${STATES.join("|")}`);
    if (r.only && !ONLY.includes(r.only)) bad.push(`${at}: only must be ${ONLY.join("|")}`);
    if (r.sweep && r.sweep !== "last") bad.push(`${at}: sweep must be "last"`);
  });
  (doc.edges || []).forEach((e, i) => {
    if (!e || !e.from || !e.to || !e.trigger) bad.push(`extra-screens edges[${i}]: from, to and trigger are required`);
  });
  return bad;
}

/** Every selector a recipe uses (steps, then readiness). */
export function recipeSelectors(r) {
  const out = [];
  for (const s of r.steps || []) for (const k of ["click", "open", "select", "wait"]) if (typeof s[k] === "string") out.push(s[k]);
  if (r.ready?.selector) out.push(r.ready.selector);
  return out;
}

/** `#id` tokens of a CSS selector (attribute values and pseudo-classes ignored). */
export function selectorIds(sel) {
  const bare = String(sel).replace(/\[[^\]]*\]/g, "").replace(/"[^"]*"|'[^']*'/g, "");
  return [...bare.matchAll(/#([A-Za-z][\w-]*)/g)].map((m) => m[1]);
}

/** Every `id="..."` in index.html and every quoted string in js/**: where a recipe's ids must appear. */
export function knownIds(f1Game, fsx = fs) {
  const ids = new Set();
  const html = (() => { try { return fsx.readFileSync(path.join(f1Game, "index.html"), "utf8"); } catch { return ""; } })();
  for (const m of html.matchAll(/\bid="([\w-]+)"/g)) ids.add(m[1]);
  const walk = (dir) => {
    let ents = [];
    try { ents = fsx.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of ents) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) walk(p);
      else if (e.name.endsWith(".js")) for (const m of fsx.readFileSync(p, "utf8").matchAll(/["'`]([A-Za-z][\w-]*)["'`]/g)) ids.add(m[1]);
    }
  };
  walk(path.join(f1Game, "js"));
  return ids;
}

/**
 * Split the recipes into those this checkout can run and those it cannot.
 * catalog: f1-game screen ids at this SHA; ids: knownIds(). Pure.
 * @returns {{ ok: object[], broken: {screen, reason}[] }}
 */
export function checkRecipes(recipes, { catalog, ids }) {
  const ok = [], broken = [], have = new Set(catalog);
  for (const r of recipes) {
    if (have.has(r.id)) { broken.push({ screen: r.id, reason: `${BROKEN}: f1-game's catalog now has a screen ${r.id} (retire the recipe or rename it)` }); continue; }
    if (!have.has(r.from)) { broken.push({ screen: r.id, reason: `${BROKEN}: start screen ${r.from} is not in this SHA's catalog` }); continue; }
    const missing = [...new Set(recipeSelectors(r).flatMap(selectorIds))].filter((id) => !ids.has(id));
    if (missing.length) { broken.push({ screen: r.id, reason: `${BROKEN}: ${missing.map((m) => `#${m}`).join(", ")} not in index.html or js/` }); continue; }
    ok.push(r);
  }
  return { ok, broken };
}

/** Error thrown by a recipe; the first line is what layout-audit keeps as the cell's skip reason. */
export function recipeError(id, what, e) {
  const first = String(e?.message || e).split("\n")[0];
  return new Error(`${BROKEN}: ${id} ${what}: ${first}`);
}

const stepLabel = (s, i) => {
  const k = STEP_KINDS.find((x) => x in s);
  return `step ${i + 1} (${k}${k === "pause" ? ` ${s.pause}ms` : ` ${s[k]}`})`;
};

/** Run one step on a Playwright page. */
export async function runStep(page, s, timeout = DEFAULT_TIMEOUT) {
  const t = s.timeout || timeout;
  if ("click" in s) {
    if (s.ifVisible && !(await page.isVisible(s.click))) return;
    if (s.dispatch) {
      await page.waitForSelector(s.click, { state: "attached", timeout: t });
      await page.evaluate((sel) => document.querySelector(sel).click(), s.click);
    } else await page.click(s.click, { timeout: t });
  } else if ("open" in s) {
    await page.waitForSelector(s.open, { state: "attached", timeout: t });
    if (!(await page.evaluate((sel) => document.querySelector(sel).open, s.open))) {
      await page.click(`${s.open} > summary`, { timeout: t });
      await page.waitForFunction((sel) => document.querySelector(sel)?.open, s.open, { polling: 100, timeout: t });
    }
  } else if ("select" in s) await page.selectOption(s.select, s.value, { timeout: t });
  else if ("wait" in s) await page.waitForSelector(s.wait, { state: s.state || "visible", timeout: t });
  else if ("pause" in s) await page.waitForTimeout(s.pause);
}

/** Wait for a recipe's readiness condition. */
export async function waitReady(page, ready, timeout = DEFAULT_TIMEOUT) {
  const t = ready.timeout || timeout;
  if (ready.selector) await page.waitForSelector(ready.selector, { state: ready.state || "visible", timeout: t });
  if (ready.apexState) await page.waitForFunction((st) => window.__apex?.info?.()?.state === st, ready.apexState, { polling: 100, timeout: t });
  if (ready.path) await page.waitForFunction((p) => location.pathname.endsWith(p), ready.path, { polling: 100, timeout: t });
}

/** In-page: does this cell match the recipe's `only` media query (ONLY_MEDIA[want])? Self-contained (page.evaluate). */
export const pointerIs = (query) => matchMedia(query).matches;

/**
 * The SCREENS entry for one recipe, built on its parent catalog entry. open() runs the parent's
 * own open() first (its route and readiness), then the recipe. Errors from the recipe say
 * "recipe broken", errors from the parent route say so, an inapplicable cell says "n/a".
 */
export function buildScreen(r, parent) {
  const race = r.sweep === "last" ? "tail" : parent.race;
  return {
    id: r.id, name: r.title, root: r.root || parent.root, ...(r.view ? { view: r.view } : {}),
    ...(race ? { race } : {}), archiveRecipe: true,
    open: async (p, circuit) => {
      if (r.only && !(await p.evaluate(pointerIs, ONLY_MEDIA[r.only]))) throw new Error(`${NA}: ${r.id} needs a ${r.only} ${["touch", "fine"].includes(r.only) ? "pointer" : "viewport"} (not shown in this cell)`);
      try { await parent.open(p, circuit ?? parent.circuit); } catch (e) { throw new Error(`parent ${parent.id} failed for ${r.id}: ${String(e?.message || e).split("\n")[0]}`); }
      for (const [i, s] of r.steps.entries()) {
        if (s.only && !(await p.evaluate(pointerIs, ONLY_MEDIA[s.only]))) continue;
        try { await runStep(p, s); } catch (e) { throw recipeError(r.id, stepLabel(s, i), e); }
      }
      try { await waitReady(p, r.ready); } catch (e) { throw recipeError(r.id, "ready", e); }
    },
  };
}

/**
 * hook.mjs entry: append the recipes to f1-game's SCREENS (in place, as for VIEWPORTS). A recipe
 * whose parent is not in SCREENS, or whose id already is, is left out (checkRecipes reported it).
 * Returns the ids added.
 */
export function injectScreens(SCREENS, recipes) {
  const added = [];
  for (const r of recipes || []) {
    if (SCREENS.some((s) => s.id === r.id)) continue;
    const parent = SCREENS.find((s) => s.id === r.from);
    if (!parent) continue;
    SCREENS.push(buildScreen(r, parent));
    added.push(r.id);
  }
  return added;
}

/** What kind of skip this is: "broken" (the recipe no longer matches the game), "na", or "error". */
export function skipKind(reason) {
  const r = String(reason || "");
  if (r.startsWith(BROKEN)) return "broken";
  if (r.startsWith(NA)) return "na";
  return "error";
}

/**
 * Take the extra screens' cells out of capture.mjs's skip list: they are reported, never fatal.
 * @returns {{ skipped: object[] (catalog skips only), extra: {broken, na, error} }}
 */
export function splitSkips(skipped, extraIds) {
  const ids = new Set(extraIds), keep = [], extra = { broken: [], na: [], error: [] };
  for (const s of skipped) {
    if (!ids.has(s.screen)) { keep.push(s); continue; }
    extra[skipKind(s.reason)].push({ screen: s.screen, profile: s.profile, form: s.form, reason: s.reason });
  }
  return { skipped: keep, extra };
}

/** The selector the flow map names for a recipe (its door): `door`, else the first click. */
export function doorOf(r) {
  return r.door || (r.steps || []).find((s) => s.click)?.click || null;
}

/** Flow-map edges: parent -> extra screen (trigger = the door, path = every click) and config edges[]. */
export function flowEdges(recipes, extraEdges = []) {
  const edges = recipes.map((r) => ({
    from: r.from, to: r.id, kind: "nav", trigger: doorOf(r), derived: "recipe", entry: "ui",
    path: r.steps.map((s) => s.click || s.open || (s.select ? `${s.select}=${s.value}` : null)).filter(Boolean),
  }));
  // edges[] reach screens that already have a parent (the catalog's or a recipe's): non-tree shortcuts.
  for (const e of extraEdges) edges.push({ kind: "shortcut", derived: "recipe", entry: "ui", ...e });
  return edges;
}

/** Flow map v2 ghost doors (flow-edges.mjs ghostDoors: { id: "ghost:mb-x", door: "#mb-x" }) minus the
 *  doors a recipe edge now names (trigger or path): those are captured screens now. */
export function dropGhosts(ghosts, edges) {
  const used = new Set(edges.flatMap((e) => [e.trigger, ...(e.path || [])]));
  return (ghosts || []).filter((g) => !used.has(g.door));
}

/** Flow-map node fields for an extra screen (merged over capture.mjs's defaults). */
export function nodeFor(r) {
  return { id: r.id, label: r.title, category: r.area, bryceShaped: false, source: "archive-recipe", recipeFrom: r.from };
}

/** plan.mjs: {id, root} per recipe, roots resolved through the parent's root. */
export function planScreens(recipes, screens) {
  const byId = new Map(screens.map((s) => [s.id, s]));
  return recipes.filter((r) => byId.has(r.from) && !byId.has(r.id)).map((r) => ({ id: r.id, root: r.root || byId.get(r.from).root }));
}

/** capture.json `extra_screens` from the static check and the shot/skip split. */
export function summarise({ config, recipes = null, attempted, staticBroken, split, shots }) {
  const shotCells = shots.filter((s) => attempted.includes(s.screen));
  return {
    config,
    recipes: recipes ?? attempted.length + staticBroken.length,
    attempted,
    shot: [...new Set(shotCells.map((s) => s.screen))],
    shot_cells: shotCells.length,
    broken: [...staticBroken.map((b) => ({ ...b, cells: "all" })), ...split.broken],
    not_applicable: split.na,
    errors: split.error,
  };
}

/** One extra_screens block from several capture parts (merge.mjs). */
export function mergeExtra(list) {
  const xs = list.filter(Boolean);
  if (!xs.length) return null;
  const uniq = (a) => [...new Map(a.map((x) => [JSON.stringify(x), x])).values()];
  return {
    config: xs[0].config,
    recipes: Math.max(...xs.map((x) => x.recipes || 0)),
    attempted: [...new Set(xs.flatMap((x) => x.attempted || []))],
    shot: [...new Set(xs.flatMap((x) => x.shot || []))],
    shot_cells: xs.reduce((n, x) => n + (x.shot_cells || 0), 0),
    broken: uniq(xs.flatMap((x) => x.broken || [])),
    not_applicable: uniq(xs.flatMap((x) => x.not_applicable || [])),
    errors: uniq(xs.flatMap((x) => x.errors || [])),
  };
}

/**
 * The recipes as f1-game SCREENS entries (tools/ui/menu-screens.mjs style), for moving them into
 * f1-game's own catalog: `node scripts/capture/extra-screens.mjs --suggest`. Pure.
 */
export function catalogSuggestion(doc) {
  const q = (v) => JSON.stringify(v);
  const line = (s) => {
    const t = s.timeout || DEFAULT_TIMEOUT;
    const call = (() => {
      if ("click" in s) return s.dispatch
        ? `await p.evaluate((sel) => document.querySelector(sel).click(), ${q(s.click)});`
        : `await p.click(${q(s.click)}${s.timeout ? `, { timeout: ${t} }` : ""});`;
      if ("open" in s) return `if (!(await p.evaluate((sel) => document.querySelector(sel).open, ${q(s.open)}))) await p.click(${q(`${s.open} > summary`)});`;
      if ("select" in s) return `await p.selectOption(${q(s.select)}, ${q(s.value)});`;
      if ("wait" in s) return `await p.waitForSelector(${q(s.wait)}, { state: ${q(s.state || "visible")}, timeout: ${t} });`;
      return `await p.waitForTimeout(${s.pause});`;
    })();
    const gated = s.ifVisible ? `if (await p.isVisible(${q(s.click)})) ${call}` : call;
    return s.only ? `if (await p.evaluate(() => matchMedia(${q(ONLY_MEDIA[s.only])}).matches)) ${gated}` : gated;
  };
  const out = [
    "// Screens the archive shoots from UI-click recipes (f1-game-ui-archive config/extra-screens.json, #75).",
    "// Each starts on a catalog screen's own route. Paste into SCREENS (after the screens they start from).",
    "const openFrom = (p, id, circuit) => SCREENS.find((s) => s.id === id).open(p, circuit);",
  ];
  for (const r of doc.screens) {
    const rd = r.ready || {}, t = rd.timeout || DEFAULT_TIMEOUT;
    const body = [];
    if (r.only) body.push(`// ${r.only === "touch" || r.only === "fine" ? `the door shows on ${r.only} pointers only` : `${r.only} only`}: other cells skip`);
    body.push(r.from === "title" ? null : `await openFrom(p, ${q(r.from)});`);
    body.push(...r.steps.map(line));
    if (rd.apexState) body.push(`await p.waitForFunction((st) => window.__apex.info().state === st, ${q(rd.apexState)}, { polling: 100, timeout: ${t} });`);
    if (rd.path) body.push(`await p.waitForFunction((x) => location.pathname.endsWith(x), ${q(rd.path)}, { polling: 100, timeout: ${t} });`);
    if (rd.selector) body.push(`await p.waitForSelector(${q(rd.selector)}, { state: ${q(rd.state || "visible")}, timeout: ${t} });`);
    const race = r.sweep === "last" ? `race: "tail", ` : ["pause"].includes(r.from) ? `race: "live", ` : "";
    out.push(`{ id: ${q(r.id)}, ${race}name: ${q(r.title)}, root: ${q(r.root || "(parent root)")}, open: async (p) => {`
      + body.filter(Boolean).map((b) => `\n    ${b}`).join("") + " } },");
  }
  return out.join("\n");
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (process.argv.includes("--suggest")) process.stdout.write(catalogSuggestion(loadExtras()) + "\n");
  else { console.error("usage: node scripts/capture/extra-screens.mjs --suggest   (f1-game SCREENS entries for the recipes)"); process.exit(2); }
}
