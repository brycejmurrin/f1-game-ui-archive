// pre-shot.mjs — re-assert a screen's UI state right before it is measured and shot (#117).
//
// Some screens show a state the game drops on its own clock or on an unrelated repaint, and the
// gallery measures and shoots a screen tens of seconds after its recipe reached that state
// (readiness, the in-race HUD pose, collectDomInfo, lint):
//   - pauserestart / pausequit: the armed "TAP AGAIN" confirm. f1-game js/ui/pause-opts.js drops
//     the arm after ARM_MAX_MS = 5000 (Dom.armSlot), so every cell showed the disarmed sheet.
//   - pauseinputs: REVIEW INPUTS (details.input-review). hud.mjs poseRaceHud's __apex.refreshHud(true)
//     runs GameHud's updateHud, whose HudInputs.frame() -> reset() closes the fold whenever the
//     INPUTS HUD is off (js/ui/hud-inputs.js); a paused race runs no HUD tick of its own.
// A screen's readiness entry (config/capture.json readiness.screens.<id>.pre_shot) lists steps;
// hook.mjs runs them after readiness (before collectDomInfo, so the DOM outline and lint see the
// state) and again right before the screenshot itself. Each step:
//   { "selector": CSS (click: the first match; open / scroll_top: every match),
//     "action": "click" | "open" | "scroll_top",
//     "unless": CSS the element already matches when it is in the state (required for click:
//               a click is only ever made to ENTER the state, never to leave or confirm it),
//     "guard": JS expression that must be truthy before acting (e.g. the game would read the
//              click as something else otherwise); evaluated as a string, like readiness `ready`,
//     "expect": CSS the element must match afterwards (default: `unless`, or the action's own
//               end state: open / scrollTop 0) }
// The check and the action run in ONE page.evaluate (one task), so a timer cannot fire between
// "not armed" and the click. A step whose element is missing, whose guard is false, or whose
// expect does not hold is not ok: at the measuring stage hook.mjs skips the cell ("pre_shot: ...")
// rather than shoot the wrong state (readiness.enforce false only records).

export const ACTIONS = new Set(["click", "open", "scroll_top"]);

/** Validated steps of a readiness spec's pre_shot (an array, or one step), [] when none. Throws on a bad step. */
export function preShotSteps(spec) {
  const raw = spec?.pre_shot;
  if (raw == null) return [];
  const list = Array.isArray(raw) ? raw : [raw];
  return list.map((s, i) => {
    const where = `pre_shot[${i}]`;
    if (!s || typeof s !== "object") throw new Error(`${where}: not an object`);
    if (typeof s.selector !== "string" || !s.selector.trim()) throw new Error(`${where}: selector missing`);
    if (!ACTIONS.has(s.action)) throw new Error(`${where}: action must be one of ${[...ACTIONS].join(", ")}`);
    if (s.action === "click" && (typeof s.unless !== "string" || !s.unless.trim())) {
      throw new Error(`${where}: a click needs "unless" (the state it enters), or it would click every time`);
    }
    for (const k of ["unless", "guard", "expect"]) {
      if (s[k] != null && typeof s[k] !== "string") throw new Error(`${where}: ${k} must be a string`);
    }
    const out = { selector: s.selector, action: s.action };
    for (const k of ["unless", "guard", "expect"]) if (s[k]) out[k] = s[k];
    return out;
  });
}

/** In-page, self-contained: one task per call. steps[i].guardOk is the node-side guard result. */
export function preShotInPage(steps) {
  const out = [];
  for (const s of steps) {
    const r = { selector: s.selector, action: s.action, did: false };
    const els = s.action === "click" ? [document.querySelector(s.selector)].filter(Boolean) : [...document.querySelectorAll(s.selector)];
    if (!els.length) { r.ok = false; r.why = "no element"; out.push(r); continue; }
    const inState = (e) => (s.unless ? e.matches(s.unless)
      : s.action === "open" ? e.open === true
      : s.action === "scroll_top" ? e.scrollTop === 0 : false);
    for (const e of els) {
      if (inState(e)) continue;
      if (s.guardOk === false) { r.why = s.guardWhy || "guard false"; continue; }
      if (s.action === "click") e.click();
      else if (s.action === "open") e.open = true;
      else if (s.action === "scroll_top") { r.from = Math.max(r.from || 0, Math.round(e.scrollTop)); e.scrollTop = 0; }
      r.did = true;
    }
    r.ok = els.every((e) => (s.expect ? e.matches(s.expect) : inState(e)));
    if (!r.ok && !r.why) r.why = s.expect ? `not ${s.expect}` : "state not reached";
    out.push(r);
  }
  return out;
}

/** Node side: run the steps (guards first, as page expressions), then the in-page pass.
 *  Returns { stage, ok, steps } or null when there are none. Never throws. */
export async function applyPreShot(evaluate, steps, stage) {
  if (!steps?.length) return null;
  const msg = (e) => String(e?.message || e).split("\n")[0].slice(0, 160);
  const ready = [];
  for (const s of steps) {
    const { guard, ...rest } = s;
    if (!guard) { ready.push(rest); continue; }
    let ok = false, why = null;
    try {
      ok = (await evaluate(`(() => { try { return !!(${guard}); } catch (e) { return "threw: " + e.message; } })()`)) === true;
      if (!ok) why = "guard false";
    } catch (e) { why = `guard: ${msg(e)}`; }
    ready.push({ ...rest, guardOk: ok, ...(why ? { guardWhy: why } : {}) });
  }
  let res;
  try { res = await evaluate(preShotInPage, ready); } catch (e) { return { stage, ok: false, error: msg(e), steps: [] }; }
  return { stage, ok: res.every((r) => r.ok), steps: res };
}

/** One line for a skip reason / log: the first step that is not ok. */
export function preShotWhy(r) {
  if (!r || r.ok) return "";
  if (r.error) return `pre_shot: ${r.error}`;
  const bad = r.steps.find((s) => !s.ok);
  return bad ? `pre_shot: ${bad.action} ${bad.selector}: ${bad.why}` : "pre_shot: failed";
}
