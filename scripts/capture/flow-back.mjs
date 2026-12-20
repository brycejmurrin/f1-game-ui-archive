// flow-back.mjs — flow-map BACK edges from f1-game's own close/escape wiring (issue #129 W8, #75 §6.4).
//
// The flow map's tree edges say how a player reaches a screen; this module adds how they leave it.
// f1-game centralises Escape (js/ui/modal.js): the top UiLayers layer names its door in
// `data-esc-close="<button id>"`, and Escape, the browser's back gesture and pad B press that
// button. `data-esc="none"` makes a layer swallow Escape with no door (loading, results).
// Sources, read-only from the f1-game checkout:
//   1. index.html: `data-esc-close` / `data-esc` on the element whose id is a screen's root;
//   2. js/**: doors set at runtime (`setAttribute("data-esc-close", "x")`, or an el()/object literal
//      with `id: "root"` and `"data-esc-close": "x"`) for layers built in JS (#photo-studio, #learn);
//   3. no door: a visible close button inside the layer (id ending -close/-back/-done/-cancel/-exit).
// Target of a back edge: where closing the layer lands, i.e. the parent of the first screen up the
// tree that was entered from another layer. Screens whose parent shares their layer (garage tabs, the
// pause sheet's armed/expanded states, careerhub inside #career) are states of that one layer: they
// inherit its exit (`via`) and get no edge of their own, so the map has no duplicates. A layer listed
// in the overrides' `backStacks` is a page stack instead (#pmsettings: a sub-page's BACK returns to the
// page it was opened from), so each of its screens gets an edge to its own parent.
// Hand-written `back` overrides (config/flow-overrides.json) win: a derived edge with the same
// from + to or from + trigger is dropped. Dead ends (no route back to the title) are computed by
// scripts/site/build-flow-map.py over the final edge set, which also covers screens on other pages
// (controller.html), which have no root in index.html at all.
import fs from "node:fs";
import path from "node:path";
import { buttonTexts, labelEdges } from "./flow-edges.mjs";

const CLOSE_ID = /^[\w-]+-(?:close|back|done|cancel|exit)(?:-btn)?$/;

/** The source of the element `<tag ... id="id" ...>` through its matching close tag ("" if absent). */
export function elementSlice(html, id) {
  const m = new RegExp(`<([a-z][\\w-]*)\\b[^>]*\\bid="${id.replace(/[-]/g, "\\-")}"[^>]*>`, "i").exec(html);
  if (!m) return "";
  const tag = m[1].toLowerCase(), re = new RegExp(`<(/?)${tag}\\b[^>]*>`, "gi");
  re.lastIndex = m.index + m[0].length;
  let depth = 1, x;
  while (depth && (x = re.exec(html))) depth += x[1] ? -1 : 1;
  return html.slice(m.index, x ? x.index + x[0].length : html.length);
}

/** Escape wiring of one layer in index.html: { door, escNone, closeButtons } or null when absent. */
export function layerWiring(html, id) {
  const slice = elementSlice(html, id);
  if (!slice) return null;
  const open = /^<[^>]*>/.exec(slice)[0];
  const door = /\bdata-esc-close="([\w-]+)"/.exec(open)?.[1] || null;
  const escNone = /\bdata-esc="none"/.test(open);
  const closeButtons = [...slice.matchAll(/<(?:button|a)\b[^>]*\bid="([\w-]+)"/gi)].map((m) => m[1]).filter((b) => CLOSE_ID.test(b));
  return { door, escNone, closeButtons: [...new Set(closeButtons)] };
}

/** Doors set from JS: root id -> door id, for the given root ids. Literal patterns only. */
export function jsDoors(sources, rootIds) {
  const roots = new Set(rootIds), out = {};
  for (const src of sources) {
    // el("div", { id: "thumb-trainer", ..., "data-esc-close": "tt-back" })
    for (const m of src.matchAll(/\{[^{}]*\bid:\s*"([\w-]+)"[^{}]*"data-esc-close":\s*"([\w-]+)"[^{}]*\}/g))
      if (roots.has(m[1]) && !out[m[1]]) out[m[1]] = m[2];
    // x.setAttribute("data-esc-close", "door"): the layer is what `x` was last bound to above the call,
    // `x = byId("root")` / `const x = G.$("root")` or `x.id = "root"`; anything else (els.results) is unknown
    for (const m of src.matchAll(/\b([A-Za-z_$][\w$]*)\.setAttribute\(\s*"data-esc-close"\s*,\s*"([\w-]+)"\s*\)/g)) {
      if (src[m.index - 1] === ".") continue;
      const before = src.slice(0, m.index), v = m[1].replace(/\$/g, "\\$");
      let id = null, at = -1;
      for (const re of [new RegExp(`\\b${v}\\s*=\\s*[^;\\n=]*?\\(\\s*"([\\w-]+)"\\s*\\)`, "g"), new RegExp(`\\b${v}\\.id\\s*=\\s*"([\\w-]+)"`, "g")])
        for (const b of before.matchAll(re)) if (b.index > at) { at = b.index; id = b[1]; }
      if (id && roots.has(id) && !out[id]) out[id] = m[2];
    }
  }
  return out;
}

/** Labels of doors built in JS (no index.html text): the last upper-case string literal in the 200
 *  characters before the door's id literal (`button("DONE", ..., "ps-close")`, `el("button", c, "BACK");
 *  close.id = "learn-close"`). id -> text. */
export function jsDoorTexts(sources, doorIds) {
  const out = {};
  for (const id of doorIds) for (const src of sources) {
    for (let i = src.indexOf(`"${id}"`); i >= 0 && !out[id]; i = src.indexOf(`"${id}"`, i + 1)) {
      const caps = [...src.slice(Math.max(0, i - 200), i).matchAll(/"([A-Z][A-Z0-9 ‹›✕&'-]{1,30})"/g)];
      if (caps.length) out[id] = caps[caps.length - 1][1];
    }
  }
  return out;
}

/** Every .js source under the checkout's js/ ("" list when absent). */
export function readJsSources(f1Game, fsx = fs) {
  const out = [], walk = (d) => {
    let ents = [];
    try { ents = fsx.readdirSync(d, { withFileTypes: true }); } catch { return; }
    for (const e of ents) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p); else if (e.name.endsWith(".js")) { try { out.push(fsx.readFileSync(p, "utf8")); } catch { /* unreadable */ } }
    }
  };
  walk(path.join(f1Game, "js"));
  return out;
}

const rootId = (sel) => /^#([\w-]+)$/.exec(String(sel || "").trim())?.[1] ?? null;

/**
 * Back edges plus per-screen exit info.
 *   edges: the map's edges so far (tree edges give each screen's parent; existing back edges win)
 *   roots: { screenId: "#rootId" }   (catalog `root`, recipe `root`; a screen on another page: omit)
 *   html:  f1-game index.html;  js: JS sources (readJsSources);  stacks: ["#layer"] page-stack layers
 * Returns { edges: [derived back edges], exits: { screenId: { layer, door, escape, closeButtons, via } } }
 * where escape is "door" (Escape presses the door), "swallowed" (data-esc="none", nothing pressed),
 * or "none" (the layer does not own Escape); via names the base screen whose exit a tab inherits.
 */
export function backEdges({ edges, roots, html, js = [], stacks = [] }) {
  const tree = new Map(edges.filter((e) => !["back", "shortcut"].includes(e.kind)).map((e) => [e.to, e]));
  const have = edges.filter((e) => e.kind === "back");
  const layerOf = (id) => rootId(roots[id]);
  const ids = Object.keys(roots).filter(layerOf);
  const jsDoor = jsDoors(js, [...new Set(ids.map(layerOf))]);
  const wiring = new Map();
  const wire = (layer) => {
    if (!wiring.has(layer)) {
      const w = layerWiring(html, layer) || { door: null, escNone: false, closeButtons: [], missing: true };
      // a static data-esc="none" gate is the layer's resting state: a door JS names later is conditional
      if (!w.door && !w.escNone && jsDoor[layer]) w.door = jsDoor[layer], w.js = true;
      wiring.set(layer, w);
    }
    return wiring.get(layer);
  };
  const out = [], exits = {}, stack_ = new Set(stacks.map(rootId).filter(Boolean));
  for (const id of ids) {
    const layer = layerOf(id), w = wire(layer), p = tree.get(id);
    const exit = { layer: `#${layer}`, door: w.door ? `#${w.door}` : null, escape: w.door ? "door" : w.escNone ? "swallowed" : "none",
      ...(w.closeButtons.length ? { closeButtons: w.closeButtons.map((b) => `#${b}`) } : {}) };
    const stack = stack_.has(layer);
    if (p && layerOf(p.from) === layer && !(stack && p.kind === "nav")) { exits[id] = { ...exit, via: p.from }; continue; }
    exits[id] = exit;
    const to = p?.from;
    if (!to || to === id) continue;
    const trigger = w.door || (w.closeButtons.length === 1 ? w.closeButtons[0] : null);
    if (!trigger) continue;
    const t = `#${trigger}`;
    if (have.some((h) => h.from === id && (h.to === to || h.trigger === t))) continue;
    out.push({ from: id, to, kind: "back", trigger: t, path: [t], entry: "ui", derived: w.door ? "esc-close" : "close-button",
      escape: !!w.door, ...(w.js ? { note: "door set at runtime (js)" } : {}) });
  }
  return { edges: out, exits };
}

/** backEdges for an f1-game checkout: reads index.html and js/. Missing files: no edges. */
export function backEdgesFor({ f1Game, edges, roots, stacks = [], fsx = fs }) {
  let html = "";
  try { html = fsx.readFileSync(path.join(f1Game, "index.html"), "utf8"); } catch { return { edges: [], exits: {} }; }
  const js = readJsSources(f1Game, fsx), r = backEdges({ edges, roots, html, js, stacks });
  const texts = buttonTexts(html), missing = r.edges.map((e) => e.trigger.slice(1)).filter((id) => !texts[id]);
  return { ...r, edges: labelEdges(r.edges, { ...jsDoorTexts(js, missing), ...texts }) };
}

/**
 * A flow-map doc ({ nodes, edges }) with derived back edges appended and each node's `exit`
 * (its layer's Escape wiring) set. `roots` maps screen id -> layer selector (catalog + recipes);
 * a screen with no root in index.html (controller.html) gets no exit and no edge.
 */
export function withBackEdges(flow, { f1Game, roots, stacks = [], fsx = fs }) {
  // flow.edges already spans the capture's whole universe (a part's edges reach screens other parts
  // shoot; merge.mjs unions them), so back edges are derived for every screen with a root.
  const r = backEdgesFor({ f1Game, edges: flow.edges, roots, stacks, fsx });
  return { ...flow, nodes: flow.nodes.map((n) => (r.exits[n.id] ? { ...n, exit: r.exits[n.id] } : n)), edges: [...flow.edges, ...r.edges] };
}

/** Layer roots of archive recipe screens (config/extra-screens.json) that live in index.html. */
export const recipeRoots = (recipes) => Object.fromEntries((recipes || []).filter((r) => r.id && r.root && !r.ready?.path).map((r) => [r.id, r.root]));
