#!/usr/bin/env node
// rebuild-flow-map.mjs — re-derive a published snapshot's flow map offline (no browser, no shots).
//
//   node scripts/capture/rebuild-flow-map.mjs --f1-game ../f1-game --snapshot site/snapshots/<id> --out DIR [--png]
//
// The f1-game checkout must be at the snapshot's SHA (its catalog is the route source). Nodes,
// labels' captured viewports and thumbnails come from the snapshot's own flow-map JSON and compare
// page; edges, areas, overrides, ghosts and reach are recomputed with the current code and
// config/flow-overrides.json. Writes DIR/ui-flow-map.* (build-flow-map.py) and prints before/after
// stats as JSON. Never writes into the snapshot unless --out points there.
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { loadCatalog, flowGraph, loadOverrides, restrictEdges } from "./flow-edges.mjs";
import { areaFor } from "./capture.mjs";
import { withBackEdges, recipeRoots } from "./flow-back.mjs";
import { dropGhosts } from "./extra-screens.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

/** Edge/node stats of a flow-map JSON, old or new shape. */
export function flowStats(flow) {
  const count = (xs, f) => xs.reduce((o, x) => { const k = f(x); o[k] = (o[k] || 0) + 1; return o; }, {});
  const parent = new Map(flow.edges.filter((e) => !["back", "shortcut"].includes(e.kind)).map((e) => [e.to, e]));
  const ids = flow.nodes.map((n) => n.id);
  const orphans = ids.filter((id) => id !== "title" && !parent.has(id));
  const hookOnly = ids.filter((id) => {
    let n = id, seen = new Set(), hook = false;
    while (parent.has(n) && !seen.has(n)) { seen.add(n); const e = parent.get(n); if (e.entry === "hook" || /^(enterMonza|apex\.|SurveyHud|LoadingScreen|SettingsNav|prepareCareer|#pausemenu|#spotifypanel)/.test(e.trigger || "")) hook = true; n = e.from; }
    return hook && parent.get(id)?.kind !== "variant";
  });
  return {
    nodes: flow.nodes.length, edges: flow.edges.length, byKind: count(flow.edges, (e) => e.kind || "nav"),
    byDerived: count(flow.edges, (e) => e.derived || "?"), byEntry: count(flow.edges, (e) => e.entry || "(none)"),
    orphans: orphans.length, hookOnlyRoutes: hookOnly.length, ghosts: (flow.ghosts || []).length,
    byCategory: count(flow.nodes, (n) => n.category),
  };
}

export async function rebuild({ f1Game, snapshot, out, png = false, config = path.join(ROOT, "config/capture.json") }) {
  const before = JSON.parse(fs.readFileSync(path.join(snapshot, "flow-map/ui-flow-map.json"), "utf8"));
  const cfg = JSON.parse(fs.readFileSync(config, "utf8"));
  const rule = cfg.tool_contract?.flow_edges || {};
  const catalog = await loadCatalog(f1Game, fs);
  const ids = before.nodes.map((n) => n.id);
  const extraIds = ids.filter((id) => !catalog.some((s) => s.id === id));
  const overrides = rule.overrides ? loadOverrides(path.resolve(ROOT, rule.overrides), fs) : null;
  const g = flowGraph({ catalog, f1Game, fs, overrides, extraIds, rule });
  if (g.errors.length) throw new Error(`flow graph:\n  - ${g.errors.join("\n  - ")}`);
  const names = new Map(catalog.map((s) => [s.id, s.name]));
  const base = {
    ...before,
    nodes: before.nodes.map(({ reach, thumb, compare, ...n }) => ({ ...n, label: names.get(n.id) || n.label, category: areaFor(n.id), ...(g.nodes[n.id] || {}) })),
    // recipe screens' edges (config/extra-screens.json) are not in the catalog graph: keep the snapshot's
    edges: [...restrictEdges(g.edges, ids), ...before.edges.filter((e) => e.derived === "recipe")], nodeMeta: g.nodes,
    ghosts: dropGhosts(g.ghosts, before.edges.filter((e) => e.derived === "recipe")),
  };
  const recipes = JSON.parse(fs.readFileSync(path.join(ROOT, "config/extra-screens.json"), "utf8")).screens;
  const withBack = withBackEdges(base, { f1Game, roots: { ...g.roots, ...recipeRoots(recipes) }, stacks: g.backStacks });
  base.nodes = withBack.nodes;
  base.edges = withBack.edges.filter((e) => ids.includes(e.from) && ids.includes(e.to));
  fs.mkdirSync(out, { recursive: true });
  const baseFile = path.join(out, "ui-flow-map.base.json");
  fs.writeFileSync(baseFile, JSON.stringify(base));
  const r = spawnSync("python3", [path.join(ROOT, "scripts/site/build-flow-map.py"), "--base", baseFile, "--out", out,
    "--compare", path.join(snapshot, "compare/index.html"), ...(png ? ["--png"] : [])], { encoding: "utf8" });
  if (r.status !== 0) throw new Error(`build-flow-map.py failed:\n${r.stderr}`);
  fs.rmSync(baseFile);
  const after = JSON.parse(fs.readFileSync(path.join(out, "ui-flow-map.json"), "utf8"));
  return { before: flowStats(before), after: { ...flowStats(after), maxDepth: after.stats.maxDepth, thumbs: after.nodes.filter((n) => n.thumb).length }, warnings: g.warnings };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const a = process.argv.slice(2), opt = (k) => { const i = a.indexOf(`--${k}`); return i >= 0 ? a[i + 1] : null; };
  if (!opt("f1-game") || !opt("snapshot") || !opt("out")) {
    console.error("usage: rebuild-flow-map.mjs --f1-game DIR --snapshot SNAPDIR --out DIR [--png]");
    process.exit(2);
  }
  const res = await rebuild({ f1Game: path.resolve(opt("f1-game")), snapshot: path.resolve(opt("snapshot")), out: path.resolve(opt("out")), png: a.includes("--png") });
  for (const w of res.warnings) console.error(`warning: ${w}`);
  console.log(JSON.stringify({ before: res.before, after: res.after }, null, 1));
}
