// catalog-diff.mjs — which screen recipes changed between two versions of f1-game's screen
// catalog (tools/ui/menu-screens.mjs), so a catalog edit re-shoots only those screens (#77
// finding 7.4) instead of forcing a full capture. Source text only: nothing from f1-game runs.
//
// The file is split into top-level statements (a statement starts on a column-0 line at bracket
// depth 0; comments right above it belong to it) and the `export const SCREENS = [...]` array
// into its elements (one screen recipe each, keyed by its `id: "..."`). Then:
//   - a recipe added or edited (any byte of its text, comments included) re-shoots that screen;
//     a removed recipe drops out of the catalog by itself;
//   - an edited top-level helper that is NOT exported (openPhotoStudio, openFieldFold, ...)
//     re-shoots the screens whose recipe names it, directly or through other private helpers;
//   - anything else is shared and asks for a full capture: an exported declaration (VIEWPORTS,
//     settle, enterMonza, seedOwnerProfile, ... — the gallery itself may use those), an import,
//     an unnamed statement, a private helper no recipe reaches, a recipe without a unique id, or
//     a file that does not parse the way this expects.
// Conservative by construction: when in doubt, { full: reason }.

const NAME_RE = /^(?:export\s+)?(?:default\s+)?(?:async\s+)?(?:function\*?|const|let|var|class)\s+([A-Za-z_$][\w$]*)/;
const ID_RE = /\bid\s*:\s*(["'])([^"'\n]+)\1\s*[,}]/;
const REGEX_PREV = new Set(["(", ",", "=", ":", "[", "!", "&", "|", "?", "{", "}", ";", "+", "-", "*", "%", "<", ">", "~", "^", ""]);

/**
 * Walk JS source; for every character outside strings, template text, comments and regex literals
 * call visit(i, ch, depth) with the bracket depth before it. Returns false when brackets do not
 * balance (the caller then gives up and asks for a full capture).
 */
function scan(src, visit) {
  let depth = 0, i = 0, prev = "";
  const tmpl = []; // bracket depth outside each open template literal's ${ }
  const n = src.length;
  // Template text from i (just past "`" or the "}" closing a ${ }): to the closing "`" (returns
  // the index after it) or into the next ${ (returns the index after "${", depth pushed).
  const templateText = (j) => {
    while (j < n) {
      if (src[j] === "\\") { j += 2; continue; }
      if (src[j] === "`") { prev = "a"; return j + 1; }
      if (src[j] === "$" && src[j + 1] === "{") { tmpl.push(depth); depth++; prev = "{"; return j + 2; }
      j++;
    }
    return -1;
  };
  while (i < n) {
    const c = src[i], d = src[i + 1];
    if (c === "/" && d === "/") { while (i < n && src[i] !== "\n") i++; continue; }
    if (c === "/" && d === "*") { const e = src.indexOf("*/", i + 2); if (e < 0) return false; i = e + 2; continue; }
    if (c === '"' || c === "'") {
      i++;
      while (i < n && src[i] !== c) { if (src[i] === "\\") i++; if (src[i] === "\n") return false; i++; }
      i++; prev = "a"; continue;
    }
    if (c === "`") { i = templateText(i + 1); if (i < 0) return false; continue; }
    if (c === "}" && tmpl.length && tmpl[tmpl.length - 1] === depth - 1) {
      tmpl.pop(); depth--;
      i = templateText(i + 1); if (i < 0) return false; continue;
    }
    if (c === "/" && (REGEX_PREV.has(prev) || /\b(?:return|typeof|case|do|else|in|of|void|yield|await)$/.test(src.slice(Math.max(0, i - 8), i).trimEnd()))) {
      i++;
      let cls = false;
      while (i < n && (cls || src[i] !== "/")) {
        if (src[i] === "\\") i++;
        else if (src[i] === "[") cls = true;
        else if (src[i] === "]") cls = false;
        if (src[i] === "\n") return false;
        i++;
      }
      i++;
      while (i < n && /[a-z]/i.test(src[i])) i++;
      prev = "a"; continue;
    }
    if (c === "(" || c === "[" || c === "{") { visit(i, c, depth); depth++; }
    else if (c === ")" || c === "]" || c === "}") { depth--; if (depth < 0) return false; visit(i, c, depth); }
    else visit(i, c, depth);
    if (!/\s/.test(c)) prev = /[\w$]/.test(c) ? "a" : c;
    i++;
  }
  return depth === 0 && !tmpl.length;
}

/** { statements: [{ name, exported, text }], screens: Map(id -> text), dynamic: [text] } or { error }.
 *  dynamic: entries whose id is computed (a spread over a map, `id: "hud" + mode`): compared as text. */
export function parseCatalog(src) {
  src = String(src).replace(/\r\n/g, "\n");
  const depthAt = new Int32Array(src.length + 1).fill(-1);
  const significant = []; // [index, ch, depth] outside strings/comments
  const ok = scan(src, (i, ch, depth) => { depthAt[i] = depth; if (!/\s/.test(ch)) significant.push([i, ch, depth]); });
  if (!ok) return { error: "unbalanced brackets or an unterminated literal" };
  // Statements: a line whose first code char sits at column 0 and bracket depth 0 starts one;
  // blank and comment-only lines between statements wait for (and belong to) the next one.
  const lineStarts = [0];
  for (let i = 0; i < src.length; i++) if (src[i] === "\n") lineStarts.push(i + 1);
  const statements = [];
  let cur = null, pending = "", k = 0, depthNow = 0;
  for (let li = 0; li < lineStarts.length; li++) {
    const s = lineStarts[li], e = li + 1 < lineStarts.length ? lineStarts[li + 1] : src.length;
    const line = src.slice(s, e);
    const startDepth = depthNow;
    let first = null;
    while (k < significant.length && significant[k][0] < e) {
      const [i, ch, d] = significant[k++];
      if (!first) first = [i, ch, d];
      depthNow = "([{".includes(ch) ? d + 1 : d;
    }
    if (first && first[2] === 0 && first[0] === s && !")]}".includes(first[1])) {
      cur = { text: pending + line };
      pending = "";
      statements.push(cur);
    } else if (!first && startDepth === 0) {
      pending += line;
    } else if (cur) {
      cur.text += pending + line;
      pending = "";
    } else {
      pending += line;
    }
  }
  if (pending.trim()) statements.push({ text: pending });
  for (const st of statements) {
    const body = st.text.replace(/^(?:\s|\/\/[^\n]*|\/\*[\s\S]*?\*\/)*/, "");
    const m = NAME_RE.exec(body);
    st.name = m ? m[1] : null;
    st.exported = /^export\b/.test(body);
  }
  // SCREENS elements: split the array body on commas at the array's own depth.
  const at = src.search(/^export\s+const\s+SCREENS\s*=\s*\[/m);
  if (at < 0) return { error: "no `export const SCREENS = [` in the catalog" };
  const open = src.indexOf("[", at);
  const arrDepth = depthAt[open];
  const screens = new Map(), dynamic = [];
  let start = open + 1, close = -1;
  const pieces = [];
  for (const [i, ch, depth] of significant) {
    if (i <= open) continue;
    if (depth === arrDepth && ch === "]") { close = i; break; }
    if (depth === arrDepth + 1 && ch === ",") { pieces.push(src.slice(start, i)); start = i + 1; }
  }
  if (close < 0) return { error: "SCREENS array does not close" };
  pieces.push(src.slice(start, close));
  for (const p of pieces) {
    const body = p.replace(/(\/\/[^\n]*|\/\*[\s\S]*?\*\/)/g, "").trim();
    if (!body) continue;
    const m = /^\{/.test(body) && ID_RE.exec(body);
    if (!m) { dynamic.push(p.trim()); continue; }
    if (screens.has(m[2])) return { error: `duplicate screen id ${m[2]}` };
    screens.set(m[2], p.trim());
  }
  return { statements, screens, dynamic };
}

const norm = (t) => String(t).replace(/[ \t]+$/gm, "").trim();
const mentions = (text, name) => new RegExp(`(^|[^\\w$.])${name.replace(/\$/g, "\\$")}(?![\\w$])`).test(text);

/** Declarations of a parsed catalog: { decls: Map(name -> { text, exported }), other: [text] }.
 *  An import declares one name per binding (so adding an import changes only the new names); a
 *  comment-only block declares nothing and is ignored; SCREENS is compared entry by entry instead. */
function declarations(p) {
  const decls = new Map(), other = [];
  const put = (name, text, exported) => { if (!decls.has(name)) decls.set(name, { text: norm(text), exported }); else other.push(norm(text)); };
  for (const st of p.statements) {
    const body = st.text.replace(/^(?:\s|\/\/[^\n]*|\/\*[\s\S]*?\*\/)*/, "");
    if (!body.trim() || st.name === "SCREENS") continue;
    const imp = /^import\s+([\s\S]*?)\s+from\s+(["'][^"']+["'])\s*;?\s*$/.exec(body.trim());
    if (imp) {
      const [, clause, from] = imp;
      const named = /\{([^}]*)\}/.exec(clause);
      const rest = clause.replace(/\{[^}]*\}/, "").split(",").map((x) => x.trim()).filter(Boolean);
      for (const r of rest) {
        const ns = /^\*\s*as\s+([\w$]+)$/.exec(r);
        if (ns) put(ns[1], `import * as ${ns[1]} from ${from}`, false);
        else if (/^[\w$]+$/.test(r)) put(r, `import ${r} from ${from}`, false);
        else other.push(norm(body));
      }
      for (const b of named ? named[1].split(",").map((x) => x.trim()).filter(Boolean) : []) {
        const m = /^([\w$]+)(?:\s+as\s+([\w$]+))?$/.exec(b);
        if (m) put(m[2] || m[1], `import { ${b} } from ${from}`, false);
        else other.push(norm(body));
      }
      continue;
    }
    if (st.name) { put(st.name, st.text, st.exported); continue; }
    const des = /^(export\s+)?(?:const|let|var)\s*\{([^}]*)\}\s*=/.exec(body);
    if (des) {
      for (const part of des[2].split(",").map((x) => x.trim()).filter(Boolean)) {
        const m = /^(?:[\w$]+\s*:\s*)?([\w$]+)/.exec(part);
        if (m) put(m[1], st.text, !!des[1]);
      }
      continue;
    }
    other.push(norm(st.text));
  }
  return { decls, other };
}

/**
 * What a change from `oldSrc` to `newSrc` re-shoots: { full: null, screens: [ids], removed, added,
 * edited, helpers } or { full: "reason" } when it must be a full capture.
 * opts.shooters: source texts of the f1-game files that drive the shoot (layout-audit, menu-capture,
 * ui-reset at the new SHA). An exported helper counts as shared only when one of them names it;
 * without them every exported helper is shared.
 */
export function catalogDiff(oldSrc, newSrc, { shooters = null } = {}) {
  const a = parseCatalog(oldSrc), b = parseCatalog(newSrc);
  if (a.error || b.error) return { full: `catalog not understood (${a.error || b.error}); full capture` };
  const da = declarations(a), db = declarations(b);
  if (da.other.join("\n") !== db.other.join("\n")) return { full: "an unnamed top-level statement of the catalog changed; full capture" };
  const changed = new Set();
  for (const name of new Set([...da.decls.keys(), ...db.decls.keys()])) {
    const x = da.decls.get(name), y = db.decls.get(name);
    if (!x || !y || x.text !== y.text || x.exported !== y.exported) changed.add(name);
  }
  // Helpers reach screens through other helpers: close over the new file's references.
  const own = (name, t) => t.replace(new RegExp(`^[\\s\\S]*?\\b${name.replace(/\$/g, "\\$")}\\b`), "");
  const affected = new Set(changed);
  for (let grew = true; grew;) {
    grew = false;
    for (const [name, d] of db.decls) {
      if (affected.has(name)) continue;
      if ([...affected].some((h) => mentions(own(name, d.text), h))) { affected.add(name); grew = true; }
    }
  }
  if (shooters && shooters.some((t) => /import\s*\*\s*as\s+[\w$]+\s+from\s+["'][^"']*menu-screens/.test(t))) shooters = null;
  const isShared = (n) => {
    const d = db.decls.get(n) || da.decls.get(n);
    return d.exported && (!shooters || shooters.some((t) => new RegExp(`\\b${n.replace(/\$/g, "\\$")}\\b`).test(t)));
  };
  const shared = [...affected].filter(isShared);
  if (shared.length) return { full: `shared catalog code changed (${shared.sort().join(", ")}); full capture` };
  if (a.dynamic.map(norm).join("\n") !== b.dynamic.map(norm).join("\n")) return { full: "a generated SCREENS entry (computed id) changed; full capture" };
  const dynHit = [...affected].filter((h) => b.dynamic.some((t) => mentions(t, h)));
  if (dynHit.length) return { full: `catalog helper(s) ${dynHit.sort().join(", ")} used by a generated SCREENS entry changed; full capture` };
  const helperHits = new Map();
  for (const h of affected) helperHits.set(h, [...b.screens].filter(([, t]) => mentions(t, h)).map(([id]) => id));
  const added = [...b.screens.keys()].filter((id) => !a.screens.has(id));
  const removed = [...a.screens.keys()].filter((id) => !b.screens.has(id));
  const edited = [...b.screens.keys()].filter((id) => a.screens.has(id) && norm(a.screens.get(id)) !== norm(b.screens.get(id)));
  const pick = new Set([...added, ...edited, ...[...helperHits.values()].flat()]);
  const order = [...b.screens.keys()];
  return {
    full: null,
    screens: order.filter((id) => pick.has(id)),
    added, removed, edited,
    helpers: Object.fromEntries([...affected].sort().map((h) => [h, helperHits.get(h)])),
  };
}
