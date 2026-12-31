// flow-edges.mjs — flow-map edges from f1-game's own screen catalog (archive flowmap-edges unit).
//
// f1-game's tools/ui/menu-screens.mjs SCREENS has no parent field: each screen carries an
// open(page) recipe that drives the app from the title screen to that screen. This module reads
// each open() source as an ordered list of steps and links the screens:
//   - UI steps are what a player does: clicks (`#id`, a selector), door clicks, option picks
//     (`#sel=value`), text finds (`text:RE`), route helpers that stay opaque (pickCircuit).
//   - hook steps are test entry points a player never takes: `enterMonza`, `apex.*` (__apex),
//     `Module.method` page APIs (SurveyHud.*, LoadingScreen.*, SettingsNav.showDirect, ...),
//     in-page helpers (prepareCareerOffers, clickCareerOffersGo) and `show:#id` (hidden = false).
//   - route helpers declared in the catalog module (openVisualTuner, openGarageTab,
//     openPhotoStudio, openFieldFold) are expanded by parsing their own bodies, with the call's
//     string arguments bound to their parameters; hook steps inside a helper are setup, dropped.
// Rules, per screen (catalog order):
//   1. parent = the catalog screen whose step list is the longest strict prefix of this one's,
//      provided the prefix holds a UI step or the rest of the route does: a hook-only prefix
//      never picks a parent on its own (issue #75: pause -> hudtouch ran backwards);
//   2. screens whose steps differ only in the last step's argument (garage tabs, data hub tabs)
//      hang off the first such screen in catalog order (kind tab);
//   1b. else the first screen sharing this one's first k steps plus exactly one more, when
//      those k steps hold a UI step (select for racesettings, both behind #mb-race);
//   3. else the catalog root (the screen with no steps: title).
// Each edge carries `path` (the residual steps past the parent), `trigger` (the LAST UI step of
// that path: the action the player takes, not the first step after the prefix) and `entry`
// ("ui" when every step of the path is a UI step, "hook" otherwise).
// config/flow-overrides.json (applyOverrides) then fixes the parents of hook-reached screens,
// adds shortcut/back edges and folds variant screens; it is validated against the catalog on
// every capture. Nothing here is vendored from f1-game; the catalog is imported at capture time.
import path from "node:path";
import { readCatalog } from "./f1-catalog.mjs";

/** Drop whole-line comments and p.waitFor*(...) calls (balanced parens), which never navigate. */
export function stripNoise(src) {
  let s = src.split("\n").filter((l) => !/^\s*\/\//.test(l)).join("\n");
  for (;;) {
    const m = /\b\w+\.waitFor\w*\(/.exec(s);
    if (!m) return s;
    const end = closeOf(s, m.index + m[0].length - 1, "(", ")");
    s = s.slice(0, m.index) + s.slice(end + 1);
  }
}

/** Index of the bracket closing the one at `open` (strings skipped); s.length - 1 when unbalanced. */
function closeOf(s, open, a, b) {
  let depth = 0, q = null;
  for (let i = open; i < s.length; i++) {
    const c = s[i];
    if (q) { if (c === "\\") i++; else if (c === q) q = null; continue; }
    if (c === '"' || c === "'" || c === "`") q = c;
    else if (c === a) depth++;
    else if (c === b && --depth === 0) return i;
  }
  return s.length - 1;
}

/** Names of functions the catalog module declares or imports (its route helpers). */
export function helperNames(moduleSrc) {
  const names = new Set();
  for (const m of moduleSrc.matchAll(/\bfunction\s+(\w+)\s*\(/g)) names.add(m[1]);
  for (const m of moduleSrc.matchAll(/^import\s*\{([^}]*)\}\s*from/gm))
    for (const n of m[1].split(",")) { const id = n.trim().split(/\s+as\s+/).pop(); if (id) names.add(id); }
  return names;
}

/** Bodies of the functions the module declares: name -> { params, body }. */
export function helperBodies(moduleSrc) {
  const out = new Map();
  for (const m of moduleSrc.matchAll(/\bfunction\s+(\w+)\s*\(([^)]*)\)\s*\{/g)) {
    const open = m.index + m[0].length - 1;
    const body = moduleSrc.slice(open + 1, closeOf(moduleSrc, open, "{", "}"));
    out.set(m[1], { params: m[2].split(",").map((p) => p.trim().split(/\s*=/)[0]).filter(Boolean), body });
  }
  return out;
}

/** In-page helpers and setup that only tests use: never expanded, always hooks. */
export const HOOK_HELPERS = new Set(["enterMonza", "prepareCareerOffers", "clickCareerOffersGo", "monzaLive", "settle", "seedStoreInPage"]);

/** A step a player never takes (a test entry point) rather than a tap. */
export function isHook(step) {
  if (typeof step !== "string") return false;
  if (/^(apex\.|show:)/.test(step)) return true;
  if (HOOK_HELPERS.has(step.replace(/\(.*$/, ""))) return true;
  return /^[A-Z]\w*\.\w+/.test(step); // SurveyHud.apply, LoadingScreen.create, SettingsNav.showDirect(...)
}

const STR = `["'\`]([^"'\`]+)["'\`]`;
const ARG = "(\"[^\"]*\"|'[^']*'|`[^`]*`|\\w+)";

/** A call argument's value: a string literal, a template with ${param}, or a bound parameter. */
function argValue(raw, args) {
  if (!raw) return null;
  const q = raw[0];
  if (q === '"' || q === "'") return raw.slice(1, -1);
  if (q === "`") return raw.slice(1, -1).replace(/\$\{\s*(\w+)\s*\}/g, (_, n) => args[n] ?? `{${n}}`);
  return args[raw] ?? null;
}

/** Drop `if (param === "x") { ... }` blocks whose bound parameter has another value. */
function pruneBranches(src, args) {
  for (let from = 0; ;) {
    const m = /\bif\s*\(\s*(\w+)\s*===\s*["']([^"']*)["']\s*\)\s*\{/g;
    m.lastIndex = from;
    const hit = m.exec(src);
    if (!hit) return src;
    const end = closeOf(src, hit.index + hit[0].length - 1, "{", "}");
    if (hit[1] in args && args[hit[1]] !== hit[2]) src = src.slice(0, hit.index) + src.slice(end + 1);
    else from = hit.index + hit[0].length;
  }
}

/**
 * Ordered navigation steps of one screen's open() source.
 * opts.door(id) -> first-click selector of f1-game's menuDoor(id) (null: no click);
 * opts.helpers: helper function names; opts.bodies: helperBodies() of the catalog module (route
 * helpers found there are expanded); opts.view: the screen's view selector (resolves a
 * concatenated getElementById("prefix-" + v) click to the matching view id); opts.args: bound
 * parameter values (inside an expanded helper); opts.memo: a Map shared by calls with the same
 * door, helpers and bodies, so that a helper many routes reach is expanded once per set of arguments
 * (loadCatalog passes one: without it this took 14 s of every capture job, #88).
 */
export function openSteps(openSrc, { door = () => null, helpers = new Set(), bodies = new Map(), view = null, args = {}, depth = 0, memo = new Map() } = {}) {
  const src = pruneBranches(stripNoise(openSrc), args);
  const hits = [];
  const add = (re, fn) => { for (const m of src.matchAll(re)) { const t = fn(m); if (t) for (const [k, x] of [t].flat().entries()) hits.push([m.index, k, x]); } };
  add(new RegExp(`\\.click\\(\\s*${STR}`, "g"), (m) => m[1].replace(/\$\{\s*(\w+)\s*\}/g, (_, n) => args[n] ?? `{${n}}`));
  add(/\.click\(\s*menuDoor\(\s*["'](\w[\w-]*)["']\s*\)\.firstClick/g, (m) => door(m[1]) || `door:${m[1]}`);
  add(/getElementById\(\s*["']([\w-]+)["']\s*\)\??\.click\(/g, (m) => `#${m[1]}`);
  add(new RegExp(`querySelector\\(\\s*${STR}\\s*\\)\\??\\.click\\(`, "g"), (m) => m[1]);
  add(/getElementById\(\s*["']([\w-]+)["']\s*\+\s*\w+\s*\)\??\.click\(/g,
    (m) => { const v = view && new RegExp(`${m[1]}[\\w-]+`).exec(view); return v ? `#${v[0]}` : `#${m[1]}*`; });
  // p.evaluate((id) => document.getElementById(id)?.click(), tunerId | `cs-tab-${tab}`)
  add(new RegExp(`\\.evaluate\\(\\s*\\(?\\s*(\\w+)\\s*\\)?\\s*=>\\s*[^;]*?getElementById\\(\\s*\\1\\s*\\)\\??\\.click\\(\\)\\s*,\\s*${ARG}\\s*\\)`, "g"),
    (m) => { const v = argValue(m[2], args); return v ? `#${v}` : null; });
  add(/getElementById\(\s*["']([\w-]+)["']\s*\)\.hidden\s*=\s*false/g, (m) => `show:#${m[1]}`);
  add(new RegExp(`\\.selectOption\\(\\s*${STR}\\s*,\\s*${STR}`, "g"), (m) => `${m[1]}=${m[2]}`);
  add(/\/([^/\n]+)\/i?\.test\(\s*\w+\.textContent\s*\)/g, (m) => `text:${m[1]}`);
  add(/__apex\.(\w+)\(/g, (m) => `apex.${m[1]}`);
  add(/\b([A-Z]\w+)\.(\w+)\(\s*(?:["']([^"']*)["'])?/g, (m) => (/^(Object|Math|JSON|Array|Promise|Number|String|Date)$/.test(m[1]) ? null : `${m[1]}.${m[2]}${m[3] ? `(${m[3]})` : ""}`));
  for (const h of helpers) {
    add(new RegExp(`(?<![.\\w])${h}\\(\\s*p\\b([^)]*)\\)`, "g"), (m) => {
      const callArgs = [...m[1].matchAll(new RegExp(`,\\s*${ARG}`, "g"))].map((a) => argValue(a[1], args));
      const def = bodies.get(h);
      if (def && !HOOK_HELPERS.has(h) && depth < 4) {
        const bound = Object.fromEntries(def.params.slice(1).map((p, i) => [p, callArgs[i] ?? undefined]).filter(([, v]) => v != null));
        const id = JSON.stringify([h, view, depth + 1, bound]);
        if (!memo.has(id)) memo.set(id, openSteps(def.body, { door, helpers, bodies, view, args: bound, depth: depth + 1, memo }).filter((t) => !isHook(t)));
        const inner = memo.get(id);
        if (inner.length) return inner;
      }
      return callArgs[0] != null ? `${h}(${callArgs[0]})` : h;
    });
    add(new RegExp(`\\.evaluate\\(\\s*${h}\\b`, "g"), () => h);
  }
  hits.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  return hits.map(([, , t]) => t);
}

const isTab = (step) => /-tab-/.test(step || "");
const lastArgFamily = (step) => { const m = /^(.*)\(([^)]*)\)$/.exec(step) || /^(#.*-tab-)(.*)$/.exec(step); return m ? m[1] : null; };
/** The action the player takes along `path`: its last UI step (else its last step). */
export const triggerOf = (path) => [...path].reverse().find((t) => !isHook(t)) ?? path.at(-1) ?? null;

function edgeFor(from, s, at, derived, kind = null) {
  const p = s.steps.slice(at);
  const trigger = triggerOf(p);
  return { from: from.id, to: s.id, kind: kind || (isTab(trigger) && p.length === 1 ? "tab" : "nav"), trigger, derived,
    path: p, entry: p.some(isHook) ? "hook" : "ui" };
}

/**
 * Edges for a catalog given as [{ id, steps }] (catalog order). Returns
 * [{ from, to, kind, trigger, path, entry, derived }]; `derived` says which rule linked it
 * (prefix | sibling | branch | path: a pure-UI route from the root | root: no readable route).
 */
export function deriveEdges(catalog) {
  const root = catalog.find((s) => s.steps.length === 0) || catalog[0];
  // Every route in one tree, a step per level: a node's `screen` is the first screen whose route ends
  // there. Routes run to tens of thousands of steps (helpers that call helpers), so each is walked
  // once here; serialising every prefix instead took a minute of every capture job (#88).
  const tree = { next: new Map(), screen: null };
  for (const s of catalog) {
    let node = tree;
    for (const step of s.steps) {
      if (!node.next.has(step)) node.next.set(step, { next: new Map(), screen: null });
      node = node.next.get(step);
    }
    node.screen ??= s;
  }
  const edges = [];
  for (const [order, s] of catalog.entries()) {
    if (s === root) continue;
    const firstUi = s.steps.findIndex((t) => !isHook(t)), lastUi = s.steps.findLastIndex((t) => !isHook(t));
    const uiBefore = (n) => firstUi >= 0 && firstUi < n;
    // 1. longest strict prefix that is a real parent (not a hook-only prefix with a hook-only rest)
    let parent = null, at = 0;
    for (let n = 1, node = tree; n < s.steps.length; n++) {
      node = node.next.get(s.steps[n - 1]);
      if (node.screen && (uiBefore(n) || lastUi >= n)) { parent = node.screen; at = n; }
    }
    // 2. unless the prefix parent is the immediate one: same path but for the last step's
    //    argument (or an identical path) -> a tab of the first such sibling in catalog order
    if (!(parent && at === s.steps.length - 1)) {
      const fam = s.steps.length ? lastArgFamily(s.steps.at(-1)) : null;
      const sib = catalog.slice(0, order).find((o) => o !== root && o.steps.length === s.steps.length &&
        o.steps.slice(0, -1).every((t, i) => t === s.steps[i]) &&
        (o.steps.at(-1) === s.steps.at(-1) || (fam && lastArgFamily(o.steps.at(-1)) === fam)));
      if (sib) { edges.push(edgeFor(sib, s, s.steps.length - 1, "sibling", "tab")); continue; }
    }
    // 1b. no prefix screen: the first screen that shares s's first k steps (holding a UI step)
    //     and adds exactly one (it sits where s branches off)
    if (!parent) {
      for (const o of catalog.slice(0, order)) {
        const k = o.steps.length - 1;
        if (k > at && k < s.steps.length && uiBefore(k) && o.steps.slice(0, k).every((t, i) => t === s.steps[i])) { parent = o; at = k; }
      }
      if (parent) { edges.push(edgeFor(parent, s, at, "branch")); continue; }
    }
    // 3. the catalog root
    if (parent) { edges.push(edgeFor(parent, s, at, "prefix")); continue; }
    const uiRoute = s.steps.length > 0 && !s.steps.some(isHook);
    edges.push(edgeFor(root, s, 0, uiRoute ? (s.steps.length === 1 ? "prefix" : "path") : "root"));
  }
  return edges;
}

/** Tree edges (one per screen: nav, tab, variant) vs extra edges (shortcut, back). */
export const isTreeEdge = (e) => !["shortcut", "back"].includes(e.kind);

/** Keep edges among `ids`; a tree edge whose source was not captured hangs off its nearest
 *  captured ancestor; a shortcut/back edge needs both ends captured. */
export function restrictEdges(edges, ids) {
  const keep = new Set(ids), parentOf = new Map(edges.filter(isTreeEdge).map((e) => [e.to, e]));
  const out = [];
  for (const e of edges) {
    if (!keep.has(e.to)) continue;
    if (!isTreeEdge(e)) { if (keep.has(e.from)) out.push(e); continue; }
    let from = e.from, seen = new Set();
    while (from && !keep.has(from) && !seen.has(from)) { seen.add(from); from = parentOf.get(from)?.from; }
    if (from && keep.has(from)) out.push({ ...e, from });
  }
  return out;
}

/** Read the checkout's catalog and door table (in a sandboxed child, f1-catalog.mjs: f1-game code never runs in this process, #37); returns [{ id, name, root, steps }] (root: the screen's layer selector, flow-back.mjs). Throws on a contract break. */
export async function loadCatalog(f1Game, fs) {
  const screensFile = path.join(f1Game, "tools/ui/menu-screens.mjs");
  const { screens: SCREENS, doors } = readCatalog(f1Game, { doors: true });
  const moduleSrc = fs.readFileSync(screensFile, "utf8");
  const helpers = helperNames(moduleSrc), bodies = helperBodies(moduleSrc);
  const door = (id) => (Object.hasOwn(doors, id) ? doors[id] : null);
  const memo = new Map();
  return SCREENS.map((s) => {
    if (s.open == null) throw new Error(`screen ${s.id} has no open() route`);
    return { id: s.id, name: s.name, root: s.root, steps: openSteps(s.open, { door, helpers, bodies, view: s.view || null, memo }) };
  });
}

const ENT = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", hellip: "…", nbsp: " ", rsaquo: "›", lsaquo: "‹", middot: "·" };
const decode = (s) => s.replace(/&(#\d+|#x[\da-f]+|\w+);/gi, (m, e) => e[0] === "#" ? String.fromCodePoint(e[1] === "x" || e[1] === "X" ? parseInt(e.slice(2), 16) : Number(e.slice(1))) : ENT[e.toLowerCase()] ?? m);

/** Visible label of every button-like element with an id in f1-game's index.html: id -> text
 *  (aria-label up to its " — " gloss when it has one, else its first text run, so a door's
 *  subtitle is left out), plus "selectId=value" -> option text for every <select>. */
export function buttonTexts(indexHtml) {
  const out = {};
  const runs = (html) => html.replace(/<svg[\s\S]*?<\/svg>/gi, "").split(/<[^>]+>/).map((t) => decode(t).replace(/\s+/g, " ").trim()).filter(Boolean);
  for (const m of indexHtml.matchAll(/<(button|a|summary|option)\b([^>]*)>/gi)) {
    const id = /\bid="([^"]+)"/.exec(m[2])?.[1];
    if (!id || out[id]) continue;
    const start = m.index + m[0].length, end = indexHtml.indexOf(`</${m[1]}`, start);
    const aria = /\baria-label="([^"]+)"/.exec(m[2])?.[1];
    const r = runs(end < 0 ? "" : indexHtml.slice(start, end));
    let text = r[0] || "";
    if (text.length < 3 && r[1]) text = `${text} ${r[1]}`;
    if (aria) text = decode(aria).split(" — ")[0];
    if (text) out[id] = text;
  }
  for (const m of indexHtml.matchAll(/<select\b[^>]*\bid="([^"]+)"[^>]*>([\s\S]*?)<\/select>/gi))
    for (const o of m[2].matchAll(/<option\b[^>]*\bvalue="([^"]*)"[^>]*>([\s\S]*?)<\/option>/gi)) {
      const t = runs(o[2]).join(" ");
      if (t) out[`${m[1]}=${o[1]}`] = t;
    }
  return out;
}

/** Title-screen doors (`#mb-*` buttons) in index.html order, with their destination group from
 *  title-menu.js DESTINATION_GROUPS ("Home" for the hero doors outside the groups). */
export function titleDoors(indexHtml, titleMenuJs = "") {
  const group = new Map();
  for (const m of titleMenuJs.matchAll(/\[\s*"menu-[\w-]+"\s*,\s*"([^"]+)"\s*,\s*\[([^\]]*)\]\s*\]/g))
    for (const id of m[2].matchAll(/"([\w-]+)"/g)) group.set(id[1], m[1]);
  const texts = buttonTexts(indexHtml), seen = new Set(), out = [];
  for (const m of indexHtml.matchAll(/<button\b[^>]*\bid="(mb-[\w-]+)"/g)) {
    if (seen.has(m[1])) continue;
    seen.add(m[1]);
    out.push({ id: m[1], text: texts[m[1]] || m[1], group: group.get(m[1]) || "Home" });
  }
  return out;
}

/** Readable text of one step: the button's label for `#id`, the option for `#sel=value`, the
 *  pattern for `text:RE`; null for hooks and unresolvable selectors. */
export function stepText(step, texts = {}) {
  if (!step || isHook(step)) return null;
  if (Object.hasOwn(texts, step)) return texts[step];
  const idOf = (sel) => /^#([\w-]+)$/.exec(sel.trim())?.[1] ?? /#([\w-]+)(?:[^#]*)$/.exec(sel)?.[1];
  if (step.startsWith("text:")) return step.slice(5).replace(/\(([^|)]*)\|[^)]*\)/g, "$1");
  const sel = /^(.*)=([^=\]]+)$/.exec(step);
  if (sel && !/\[[^\]]*$/.test(sel[1])) { const id = idOf(sel[1]); return (id && texts[`${id}=${sel[2]}`]) || sel[2].toUpperCase(); }
  const id = idOf(step);
  if (id && texts[id]) return texts[id];
  if (/summary$/.test(step)) return "▸ fold";
  const tab = /-tab-([\w-]+)$/.exec(step);
  return tab ? tab[1].toUpperCase() : null;
}

/** Add `triggerText` and `pathText` (button text per step) to edges. */
export function labelEdges(edges, texts) {
  return edges.map((e) => ({ ...e, triggerText: e.triggerText ?? stepText(e.trigger, texts),
    ...(e.path ? { pathText: e.path.map((t) => stepText(t, texts)) } : {}) }));
}

const OVERRIDE_KEYS = new Set(["_doc", "parents", "edges", "back", "backStacks", "variants", "labels", "texts", "ghosts"]);
const ENTRIES = new Set(["ui", "hook", "synthetic"]);
const globIds = (pat, ids) => (pat.includes("*") ? ids.filter((id) => new RegExp(`^${pat.split("*").map((x) => x.replace(/[.+?^${}()|[\]\\]/g, "\\$&")).join(".*")}$`).test(id)) : ids.includes(pat) ? [pat] : []);

/**
 * Errors in an overrides doc against the known screen ids (the full catalog plus mock ids): an
 * unknown screen id, key, kind or entry, a variant pattern matching nothing. Empty: valid.
 * opts.selectors (index.html ids) adds warnings for trigger ids missing from the page.
 */
export function validateOverrides(ov, ids, { selectors = null } = {}) {
  const errors = [], warnings = [], known = new Set(ids), list = [...ids];
  const where = (k, i) => `flow-overrides ${k}${i == null ? "" : `[${i}]`}`;
  const need = (id, at) => { if (!known.has(id)) errors.push(`${at}: unknown screen id "${id}" (not in this SHA's catalog)`); };
  const sel = (t, at) => {
    const id = /^#([\w-]+)/.exec(t || "")?.[1];
    if (selectors && id && !selectors.has(id)) warnings.push(`${at}: trigger ${t} is not an id in index.html (built at runtime?)`);
  };
  for (const k of Object.keys(ov || {})) if (!OVERRIDE_KEYS.has(k)) errors.push(`flow-overrides: unknown key "${k}"`);
  for (const [to, p] of Object.entries(ov?.parents || {})) {
    if (to.startsWith("_")) continue;
    need(to, where("parents", to)); need(p.from, where("parents", to));
    if (p.entry && !ENTRIES.has(p.entry)) errors.push(`${where("parents", to)}: entry "${p.entry}" is not ui|hook|synthetic`);
    if (!p.trigger) errors.push(`${where("parents", to)}: no trigger`);
    sel(p.trigger, where("parents", to));
  }
  for (const k of ["edges", "back"]) (ov?.[k] || []).forEach((e, i) => {
    need(e.from, where(k, i)); need(e.to, where(k, i));
    if (k === "edges" && e.kind && !["shortcut", "nav", "tab"].includes(e.kind)) errors.push(`${where(k, i)}: kind "${e.kind}" is not shortcut|nav|tab`);
    if (!e.trigger) errors.push(`${where(k, i)}: no trigger`);
    sel(e.trigger, where(k, i));
  });
  for (const [base, groups] of Object.entries(ov?.variants || {})) {
    if (base.startsWith("_")) continue;
    need(base, where("variants", base));
    for (const v of [].concat(groups)) {
      if (v.entry && !ENTRIES.has(v.entry)) errors.push(`${where("variants", base)}: entry "${v.entry}" is not ui|hook|synthetic`);
      for (const pat of v.of || []) if (!globIds(pat, list).length) errors.push(`${where("variants", base)}: "${pat}" matches no screen id`);
      for (const id of Object.keys(v.triggers || {})) need(id, where("variants", base));
    }
  }
  for (const id of Object.keys(ov?.labels || {})) if (!id.startsWith("_")) need(id, where("labels", id));
  if (ov?.backStacks != null && (!Array.isArray(ov.backStacks) || ov.backStacks.some((l) => !/^#[\w-]+$/.test(l))))
    errors.push(`flow-overrides backStacks: a list of layer ids ("#pmsettings")`);
  for (const l of Array.isArray(ov?.backStacks) ? ov.backStacks : []) sel(l, where("backStacks"));
  return { errors, warnings };
}

/**
 * Apply a validated overrides doc to derived edges. Returns { edges, nodes } where nodes maps a
 * screen id to extra node fields (label, kind: "variant", variantOf). A parent override replaces
 * the derived tree edge (kept as `testRoute`); variants become kind "variant" edges off their base.
 */
export function applyOverrides(edges, ov, ids) {
  if (!ov) return { edges, nodes: {} };
  const byTo = new Map(edges.filter(isTreeEdge).map((e) => [e.to, e]));
  const out = edges.filter((e) => !isTreeEdge(e));
  const nodes = {}, tree = new Map(byTo);
  const fromDerived = (to) => { const d = byTo.get(to); return d ? { testRoute: d.path ?? (d.trigger ? [d.trigger] : []), testEntry: d.entry ?? null } : {}; };
  for (const [to, p] of Object.entries(ov.parents || {})) {
    if (to.startsWith("_")) continue;
    tree.set(to, { from: p.from, to, kind: p.kind || "nav", trigger: p.trigger, path: p.path || [p.trigger],
      entry: p.entry || "ui", derived: "override", ...(p.text ? { triggerText: p.text } : {}), ...(p.note ? { note: p.note } : {}), ...fromDerived(to) });
  }
  for (const [base, groups] of Object.entries(ov.variants || {})) {
    if (base.startsWith("_")) continue;
    for (const v of [].concat(groups)) for (const pat of v.of || []) for (const id of globIds(pat, ids)) {
      if (id === base) continue;
      const trigger = v.triggers?.[id] ?? v.trigger ?? null;
      tree.set(id, { from: base, to: id, kind: "variant", trigger, path: trigger ? [trigger] : [],
        entry: v.entry || "hook", derived: "override", ...(v.note ? { note: v.note } : {}), ...fromDerived(id) });
      nodes[id] = { ...(nodes[id] || {}), kind: "variant", variantOf: base, ...(v.group ? { variantGroup: v.group } : {}) };
    }
  }
  for (const [id, label] of Object.entries(ov.labels || {})) if (!id.startsWith("_")) nodes[id] = { ...(nodes[id] || {}), label };
  const extra = [...(ov.edges || []).map((e) => ({ kind: "shortcut", ...e })), ...(ov.back || []).map((e) => ({ ...e, kind: "back" }))]
    .map(({ from, to, kind, trigger, text, entry, note }) => ({ from, to, kind, trigger, path: [trigger], entry: entry || "ui", derived: "override",
      ...(text ? { triggerText: text } : {}), ...(note ? { note } : {}) }));
  return { edges: [...edges.filter(isTreeEdge).map((e) => tree.get(e.to)), ...[...tree.values()].filter((e) => !byTo.has(e.to)), ...out, ...extra], nodes };
}

/** Load config/flow-overrides.json (null when the file is absent). */
export function loadOverrides(file, fs) {
  if (!fs.existsSync(file)) return null;
  return JSON.parse(fs.readFileSync(file, "utf8"));
}

/** Title doors that open no catalog screen: ghost nodes for the map ("not captured"). */
export function ghostDoors(doors, edges, { exclude = [] } = {}) {
  const used = new Set();
  for (const e of edges) for (const t of [e.trigger, ...(e.path || [])]) { const m = /^#(mb-[\w-]+)$/.exec(t || ""); if (m) used.add(m[1]); }
  const skip = new Set(exclude);
  return doors.filter((d) => !used.has(d.id) && !skip.has(d.id)).map((d) => ({ id: `ghost:${d.id}`, door: `#${d.id}`, label: d.text, group: d.group, from: "title" }));
}

/** Fail loudly when the derivation stops finding routes (e.g. open() recipes changed shape). */
export function checkEdges(edges, nodeCount, rule = {}) {
  const bad = [];
  const min = Math.ceil((rule.min_prefix_ratio ?? 0) * Math.max(0, nodeCount - 1));
  const prefix = edges.filter((e) => e.derived !== "root").length;
  if (prefix < min) bad.push(`only ${prefix} of ${nodeCount - 1} flow-map edges came from open() routes (min ${min}): f1-game's SCREENS open() recipes changed shape`);
  return bad;
}

/**
 * Warnings (printed, not fatal): screens whose route from the root still crosses a hook edge
 * after overrides (more than rule.max_hook_only of them: an override is missing), screens
 * whose catalog step lists are identical (one shot can probably go), tree cycles.
 */
export function edgeWarnings(edges, catalog, rule = {}) {
  const warn = [];
  const parent = new Map(edges.filter(isTreeEdge).map((e) => [e.to, e]));
  const hookOnly = [];
  for (const { id } of catalog) {
    let n = id, hook = false;
    const seen = new Set();
    while (parent.has(n) && !seen.has(n)) { seen.add(n); const e = parent.get(n); if (e.entry === "hook") hook = true; n = e.from; }
    if (seen.has(n)) warn.push(`flow-map: ${id} sits on a parent cycle through ${n}`);
    else if (hook && parent.get(id)?.kind !== "variant") hookOnly.push(id);
  }
  const max = rule.max_hook_only ?? 0;
  if (hookOnly.length > max) warn.push(`flow-map: ${hookOnly.length} screens are reachable only through test hooks (max ${max}): ${hookOnly.join(", ")}`);
  const byKey = new Map();
  for (const s of catalog) if (s.steps.length) { const k = JSON.stringify(s.steps); byKey.set(k, [...(byKey.get(k) || []), s.id]); }
  for (const ids of byKey.values()) if (ids.length > 1) warn.push(`flow-map: identical open() routes: ${ids.join(", ")}`);
  return warn;
}

/** Read a checkout file, "" when it is missing (button text and title doors are best effort). */
const readOr = (fs, file) => { try { return fs.readFileSync(file, "utf8"); } catch { return ""; } };

/**
 * The whole flow graph for one f1-game checkout: derived edges, overrides applied and labelled
 * with button text, ghost title doors. `extraIds` are non-catalog node ids (the HUD mocks).
 * Returns { edges, derived, nodes, ghosts, errors, warnings, roots, backStacks }: errors fail the capture
 * (contract changed, overrides name an unknown screen), warnings are printed.
 */
export function flowGraph({ catalog, f1Game, fs, overrides = null, extraIds = [], rule = {} }) {
  const derived = deriveEdges(catalog);
  const errors = checkEdges(derived, catalog.length, rule);
  const html = readOr(fs, path.join(f1Game, "index.html"));
  const ids = [...catalog.map((s) => s.id), ...extraIds];
  const pageIds = html ? new Set([...html.matchAll(/\bid="([\w-]+)"/g)].map((m) => m[1])) : null;
  const v = overrides ? validateOverrides(overrides, ids, { selectors: pageIds }) : { errors: [], warnings: [] };
  errors.push(...v.errors);
  if (v.errors.length) return { edges: derived, derived, nodes: {}, ghosts: [], errors, warnings: v.warnings };
  const { edges, nodes } = applyOverrides(derived, overrides, ids);
  const texts = { ...buttonTexts(html), ...Object.fromEntries(Object.entries(overrides?.texts || {}).filter(([k]) => !k.startsWith("_"))) };
  const doors = html ? titleDoors(html, readOr(fs, path.join(f1Game, "js/ui/title-menu.js"))) : [];
  const ghosts = ghostDoors(doors, edges, overrides?.ghosts || {});
  return { edges: labelEdges(edges, texts), derived, nodes, ghosts, errors, warnings: [...v.warnings, ...edgeWarnings(edges, catalog, rule)],
    roots: Object.fromEntries(catalog.filter((s) => s.root).map((s) => [s.id, s.root])), backStacks: overrides?.backStacks || [] };
}
