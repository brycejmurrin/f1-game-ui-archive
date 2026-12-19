// capture.mjs --retry-skipped (#57): a flaky cell is re-shot once in a fresh layout-audit
// process instead of sinking the whole capture (and the Capture self-test).
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { foldRetry, parseArgs } from "../scripts/capture/capture.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

test("foldRetry: skipped pairs shot on the re-shoot are recovered; others stay skipped with the new reason", () => {
  const skipped = [
    { screen: "garage", profile: "bryce", form: "landscape", reason: "page.click: Timeout" },
    { screen: "hudmanual", profile: "default", form: "landscape", reason: "Race start settings changed" },
  ];
  const again = {
    shots: [
      { screen: "garage", profile: "bryce", form: "landscape", src: "shots/g.png" },
      { screen: "garage", profile: "default", form: "landscape", src: "shots/g2.png" },  // was fine: ignored
    ],
    skipped: [{ screen: "hudmanual", profile: "default", form: "landscape", reason: "again" }],
  };
  const f = foldRetry(skipped, again);
  assert.deepEqual(f.recovered, [again.shots[0]]);
  assert.deepEqual(f.skipped, [again.skipped[0]]);
});

test("--retry-skipped defaults to 1 and takes a number", () => {
  assert.equal(parseArgs([]).retrySkipped, 1);
  assert.equal(parseArgs(["--retry-skipped", "0"]).retrySkipped, 0);
});

// layout-audit stand-in: the first run skips `garage` (exit 1), later runs shoot everything asked.
function flakyF1Game() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "flaky-f1-"));
  fs.mkdirSync(path.join(dir, "tools/ui"), { recursive: true });
  for (const f of ["menu-screens.mjs", "menu-readiness.mjs"])
    fs.copyFileSync(path.join(ROOT, "tests/fixtures/flow-catalog/tools/ui", f), path.join(dir, "tools/ui", f));
  fs.writeFileSync(path.join(dir, "tools/ui/layout-audit.mjs"), `
import fs from "node:fs"; import path from "node:path";
const a = process.argv.slice(2);
if (a.includes("--help")) { console.log("--gallery --screens= --viewports= --jobs= --out= --list"); process.exit(0); }
if (a.includes("--list")) { console.log("screens: title, garage"); process.exit(0); }
const n = path.join(${JSON.stringify(dir)}, "runs");
const run = (fs.existsSync(n) ? Number(fs.readFileSync(n, "utf8")) : 0) + 1;
fs.writeFileSync(n, String(run));
const out = a.find((x) => x.startsWith("--out=")).slice(6);
const screens = a.find((x) => x.startsWith("--screens=")).slice(10).split(",");
fs.mkdirSync(path.join(out, "shots"), { recursive: true });
const cells = screens.map((s) => {
  if (s === "garage" && run === 1) return { screen: s, viewport: "vp", shot: null, skipped: "page.click: Timeout 12000ms exceeded." };
  fs.writeFileSync(path.join(out, "shots", s + ".png"), s + run);
  return { screen: s, viewport: "vp", shot: "shots/" + s + ".png", skipped: null };
});
fs.writeFileSync(path.join(out, "manifest.json"), JSON.stringify({ build: "b", screens: [], cells }));
process.exit(cells.some((c) => c.skipped) ? 1 : 0);
`);
  const cfg = path.join(dir, "capture-config.json");
  fs.writeFileSync(cfg, JSON.stringify({ cells: [{ profile: "default", form: "landscape", viewport: "vp" }], screens: "all",
    tool_contract: { files: ["tools/ui/layout-audit.mjs"], flags: ["--gallery"] } }));
  return { dir, cfg };
}

const capture = (dir, cfg, ...extra) => spawnSync(process.execPath, [path.join(ROOT, "scripts/capture/capture.mjs"), "--f1-game", dir,
  "--out", path.join(dir, "out"), "--config", cfg, "--no-hook", "--sha", "a".repeat(40), ...extra], { encoding: "utf8" });

test("a cell skipped once is re-shot in a fresh layout-audit run and the capture completes", () => {
  const { dir, cfg } = flakyF1Game();
  const r = capture(dir, cfg);
  assert.equal(r.status, 0, r.stderr);
  const cap = JSON.parse(fs.readFileSync(path.join(dir, "out/capture.json"), "utf8"));
  assert.deepEqual(cap.skipped, []);
  assert.equal(cap.layout_audit_exit, 0);
  assert.equal(cap.shots, 2);
  assert.deepEqual(cap.retried, [{ pass: 1, cells: 1, recovered: 1, exit: 0 }]);
  assert.equal(fs.readFileSync(path.join(dir, "runs"), "utf8"), "2", "one re-run only");
  assert.equal(fs.readFileSync(path.join(dir, "out/images/default/landscape/garage.png"), "utf8"), "garage2");
  assert.equal(fs.readFileSync(path.join(dir, "out/images/default/landscape/title.png"), "utf8"), "title1", "a good image is never replaced");
});

test("--retry-skipped 0 keeps the old fail-closed behaviour", () => {
  const { dir, cfg } = flakyF1Game();
  const r = capture(dir, cfg, "--retry-skipped", "0");
  assert.equal(r.status, 6, r.stderr);
  assert.equal(JSON.parse(fs.readFileSync(path.join(dir, "out/capture.json"), "utf8")).skipped.length, 1);
});
