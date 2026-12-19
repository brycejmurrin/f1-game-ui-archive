// flow-edges.mjs — flow-map edges from f1-game's own screen catalog (archive flowmap-edges unit).
//
// f1-game's tools/ui/menu-screens.mjs SCREENS has no parent field: each screen carries an
// open(page) recipe that drives the app from the title screen to that screen. Those recipes
// ARE the navigation graph at that SHA, so this module reads each open() source as an ordered
// list of steps (clicks, door clicks, helper calls, __apex calls, shown panels) and links:
//   1. a screen to the catalog screen whose step list is its longest strict prefix (kind nav,
//      or tab when the step opens a tab); the trigger is the first step past that prefix;
//   2. screens whose steps differ only in the last step's argument (garage tabs, data hub tabs)
//      from the first such screen in catalog order (kind tab);
//   3. any other screen from the catalog's root (the screen with no steps: title).
// One route per screen, so the result is a spanning tree: nodes - 1 edges for a full catalog.
// Nothing here is vendored from f1-game; the catalog is imported from the checkout at capture time.
import path from "node:path";
import { pathToFileURL } from "node:url";

/** Drop whole-line comments and p.waitFor*(...) calls (balanced parens), which never navigate. */
export function stripNoise(src) {
  let s = src.split("\n").filter((l) => !/^\s*\/\//.test(l)).join("\n");
  for (;;) {
    const m = /\b\w+\.waitFor\w*\(/.exec(s);
    if (!m) return s;
    let i = m.index + m[0].length, depth = 1, q = null;
    for (; i < s.length && depth; i++) {
      const c = s[i];
      if (q) { if (c === "\\") i++; else if (c === q) q = null; continue; }
      if (c === '"' || c === "'" || c === "`") q = c;
      else if (c === "(") depth++;
      else if (c === ")") depth--;
    }
    s = s.slice(0, m.index) + s.slice(i);
  }
}

/** Names of functions the catalog module declares or imports (its route helpers). */
export function helperNames(moduleSrc) {
  const names = new Set();
  for (const m of moduleSrc.matchAll(/\bfunction\s+(\w+)\s*\(/g)) names.add(m[1]);
  for (const m of moduleSrc.matchAll(/^import\s*\{([^}]*)\}\s*from/gm))
    for (const n of m[1].split(",")) { const id = n.trim().split(/\s+as\s+/).pop(); if (id) names.add(id); }
  return names;
}

const STR = `["'\`]([^"'\`]+)["'\`]`;

/**
 * Ordered navigation steps of one screen's open() source.
 * opts.door(id) -> first-click selector of f1-game's menuDoor(id) (null: no click);
 * opts.helpers: helper function names; opts.view: the screen's view selector (resolves a
 * concatenated getElementById("prefix-" + v) click to the matching view id).
 */
export function openSteps(openSrc, { door = () => null, helpers = new Set(), view = null } = {}) {
  const src = stripNoise(openSrc);
  const hits = [];
  const add = (re, fn) => { for (const m of src.matchAll(re)) { const t = fn(m); if (t) hits.push([m.index, t]); } };
  add(new RegExp(`\\.click\\(\\s*${STR}`, "g"), (m) => m[1]);
  add(/\.click\(\s*menuDoor\(\s*["'](\w[\w-]*)["']\s*\)\.firstClick/g, (m) => door(m[1]) || `door:${m[1]}`);
  add(/getElementById\(\s*["']([\w-]+)["']\s*\)\??\.click\(/g, (m) => `#${m[1]}`);
  add(/getElementById\(\s*["']([\w-]+)["']\s*\+\s*\w+\s*\)\??\.click\(/g,
    (m) => { const v = view && new RegExp(`${m[1]}[\\w-]+`).exec(view); return v ? `#${v[0]}` : `#${m[1]}*`; });
  add(/getElementById\(\s*["']([\w-]+)["']\s*\)\.hidden\s*=\s*false/g, (m) => `#${m[1]}`);
  add(new RegExp(`\\.selectOption\\(\\s*${STR}\\s*,\\s*${STR}`, "g"), (m) => `${m[1]}=${m[2]}`);
  add(/\/([^/\n]+)\/i?\.test\(\s*\w+\.textContent\s*\)/g, (m) => `text:${m[1]}`);
  add(/__apex\.(\w+)\(/g, (m) => `apex.${m[1]}`);
  add(/\b([A-Z]\w+)\.(\w+)\(\s*(?:["']([^"']*)["'])?/g, (m) => (/^(Object|Math|JSON|Array|Promise|Number|String|Date)$/.test(m[1]) ? null : `${m[1]}.${m[2]}${m[3] ? `(${m[3]})` : ""}`));
  for (const h of helpers) {
    add(new RegExp(`(?<![.\\w])${h}\\(\\s*p\\b([^)]*)\\)`, "g"), (m) => {
      const arg = new RegExp(STR).exec(m[1]);
      return arg ? `${h}(${arg[1]})` : h;
    });
    add(new RegExp(`\\.evaluate\\(\\s*${h}\\b`, "g"), () => h);
  }
  hits.sort((a, b) => a[0] - b[0]);
  return hits.map(([, t]) => t);
}

const isTab = (step) => /-tab-/.test(step);
const lastArgFamily = (step) => { const m = /^(.*)\(([^)]*)\)$/.exec(step) || /^(#.*-tab-)(.*)$/.exec(step); return m ? m[1] : null; };

/**
 * Edges for a catalog given as [{ id, steps }] (catalog order). Returns
 * [{ from, to, kind, trigger, derived }]; `derived` says which rule linked it.
 */
export function deriveEdges(catalog) {
  const key = (steps) => JSON.stringify(steps);
  const root = catalog.find((s) => s.steps.length === 0) || catalog[0];
  const firstByPath = new Map();
  for (const s of catalog) if (!firstByPath.has(key(s.steps))) firstByPath.set(key(s.steps), s);
  const edges = [];
  for (const s of catalog) {
    if (s === root) continue;
    // 1. longest strict prefix
    let parent = null, at = 0;
    for (let n = s.steps.length - 1; n > 0 && !parent; n--) {
      const p = firstByPath.get(key(s.steps.slice(0, n)));
      if (p && p !== s) { parent = p; at = n; }
    }
    // 2. unless the prefix parent is the immediate one: same path but for the last step's
    //    argument (or an identical path) -> a tab of the first such sibling in catalog order
    if (!(parent && at === s.steps.length - 1)) {
      const fam = s.steps.length ? lastArgFamily(s.steps.at(-1)) : null;
      const sib = catalog.slice(0, catalog.indexOf(s)).find((o) => o !== root && o.steps.length === s.steps.length &&
        o.steps.slice(0, -1).every((t, i) => t === s.steps[i]) &&
        (key(o.steps) === key(s.steps) || (fam && lastArgFamily(o.steps.at(-1)) === fam)));
      if (sib) { edges.push({ from: sib.id, to: s.id, kind: "tab", trigger: s.steps.at(-1), derived: "sibling" }); continue; }
    }
    // 1b. no prefix screen: the first screen that shares s's first k steps and adds exactly one
    //     (it sits where s branches off: select for racesettings, both behind #mb-race)
    if (!parent) {
      for (let k = s.steps.length - 1; k > 0 && !parent; k--) {
        const o = catalog.slice(0, catalog.indexOf(s)).find((c) => c.steps.length === k + 1 && c.steps.slice(0, k).every((t, i) => t === s.steps[i]));
        if (o) { parent = o; at = k; }
      }
      if (parent) {
        edges.push({ from: parent.id, to: s.id, kind: isTab(s.steps[at]) ? "tab" : "nav", trigger: s.steps[at], derived: "branch" });
        continue;
      }
    }
    // 3. the catalog root
    const derived = parent || s.steps.length <= 1 ? "prefix" : "root";
    if (!parent) { parent = root; at = 0; }
    const trigger = s.steps[at] ?? null;
    edges.push({ from: parent.id, to: s.id, kind: trigger && isTab(trigger) ? "tab" : "nav", trigger, derived });
  }
  return edges;
}

/** Keep edges among `ids`; an edge whose source was not captured hangs off its nearest captured ancestor. */
export function restrictEdges(edges, ids) {
  const keep = new Set(ids), parentOf = new Map(edges.map((e) => [e.to, e]));
  const out = [];
  for (const e of edges) {
    if (!keep.has(e.to)) continue;
    let from = e.from, seen = new Set();
    while (from && !keep.has(from) && !seen.has(from)) { seen.add(from); from = parentOf.get(from)?.from; }
    if (from && keep.has(from)) out.push({ ...e, from });
  }
  return out;
}

/** Import the checkout's catalog and door table; returns [{ id, name, steps }]. Throws on a contract break. */
export async function loadCatalog(f1Game, fs) {
  const screensFile = path.join(f1Game, "tools/ui/menu-screens.mjs");
  const doorsFile = path.join(f1Game, "tools/ui/menu-readiness.mjs");
  const { SCREENS } = await import(pathToFileURL(screensFile).href);
  const { menuDoor } = await import(pathToFileURL(doorsFile).href);
  if (!Array.isArray(SCREENS) || typeof menuDoor !== "function") throw new Error("menu-screens SCREENS / menu-readiness menuDoor changed shape");
  const helpers = helperNames(fs.readFileSync(screensFile, "utf8"));
  const door = (id) => { try { return menuDoor(id)?.firstClick ?? null; } catch { return null; } };
  return SCREENS.map((s) => {
    if (typeof s.open !== "function") throw new Error(`screen ${s.id} has no open() route`);
    return { id: s.id, name: s.name, steps: openSteps(String(s.open), { door, helpers, view: s.view || null }) };
  });
}

/** Fail loudly when the derivation stops finding routes (e.g. open() recipes changed shape). */
export function checkEdges(edges, nodeCount, rule = {}) {
  const bad = [];
  const min = Math.ceil((rule.min_prefix_ratio ?? 0) * Math.max(0, nodeCount - 1));
  const prefix = edges.filter((e) => e.derived !== "root").length;
  if (prefix < min) bad.push(`only ${prefix} of ${nodeCount - 1} flow-map edges came from open() routes (min ${min}): f1-game's SCREENS open() recipes changed shape`);
  return bad;
}
