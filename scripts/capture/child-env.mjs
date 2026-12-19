// child-env.mjs — the environment f1-game's tools (layout-audit, the HUD mock) run with (#37).
// An allow-list, never {...process.env}: f1-game code (possibly an unreviewed PR, via
// capture-candidate) must not see a token or any other secret this process happens to hold.
// Only what Node, Playwright and Chromium need to start and render the same way everywhere.
const NAMES = new Set([
  "PATH", "HOME", "USER", "LOGNAME", "SHELL", "CI",
  "TZ", "LANG", "LANGUAGE",
  "TMPDIR", "TMP", "TEMP",
  "DISPLAY", "WAYLAND_DISPLAY", "XDG_RUNTIME_DIR", "XDG_CACHE_HOME", "XDG_CONFIG_HOME", "XDG_DATA_HOME",
  "FONTCONFIG_PATH", "FONTCONFIG_FILE",
  "NODE_ENV", "NODE_OPTIONS", "DEBUG",
  "PLAYWRIGHT_BROWSERS_PATH", "PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD", "PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH",
]);
const PREFIXES = ["LC_"];
// Anything that looks like a credential is dropped even if a prefix or name above admits it.
const SECRET = /TOKEN|SECRET|PASSWORD|PASSWD|CREDENTIAL|_KEY$|^KEY$|AUTH/i;

/** A copy of env holding only allow-listed variables, plus `extra` (set by the archive itself). */
export function childEnv(env = process.env, extra = {}) {
  const out = {};
  for (const [k, v] of Object.entries(env)) {
    if (v == null || SECRET.test(k)) continue;
    if (NAMES.has(k) || PREFIXES.some((p) => k.startsWith(p))) out[k] = v;
  }
  return { ...out, ...extra };
}
