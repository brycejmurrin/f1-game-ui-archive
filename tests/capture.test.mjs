// node --test tests/  — pure-function tests for scripts/capture (no browser, no f1-game checkout).
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { parseArgs, checkContract, parseScreenList, normalise, areaFor } from "../scripts/capture/capture.mjs";
import { pageDeterminism } from "../scripts/capture/hook.mjs";

test("parseArgs takes both --k v and --k=v", () => {
  const o = parseArgs(["--f1-game", "/x", "--out=/y", "--screens", "title,settings", "--jobs=3"]);
  assert.equal(o.f1Game, "/x");
  assert.equal(o.out, "/y");
  assert.equal(o.screens, "title,settings");
  assert.equal(o.jobs, 3);
  assert.throws(() => parseArgs(["--nope"]), /unknown flag/);
});

test("parseScreenList reads layout-audit --list", () => {
  const txt = "\nscreens: title, select, garage\n\nviewports:\n  a  b\n";
  assert.deepEqual(parseScreenList(txt), ["title", "select", "garage"]);
  assert.deepEqual(parseScreenList("nothing"), []);
});

test("checkContract reports missing files, flags and exports", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "contract-"));
  fs.mkdirSync(path.join(dir, "tools/ui"), { recursive: true });
  fs.writeFileSync(path.join(dir, "tools/ui/menu-screens.mjs"), "export const SCREENS = [];\nexport async function seedOwnerProfile() {}\n");
  const contract = {
    files: ["tools/ui/menu-screens.mjs", "tools/ui/layout-audit.mjs"],
    flags: ["--gallery", "--out="],
    exports: { "tools/ui/menu-screens.mjs": ["SCREENS", "VIEWPORTS", "seedOwnerProfile"] },
  };
  const bad = checkContract(dir, contract, "  --gallery   fast PNG\n");
  assert.deepEqual(bad.sort(), [
    "layout-audit --help no longer lists --out=",
    "missing file tools/ui/layout-audit.mjs",
    "tools/ui/menu-screens.mjs no longer exports VIEWPORTS",
  ]);
  assert.deepEqual(checkContract(dir, { files: ["tools/ui/menu-screens.mjs"] }, ""), []);
});

test("normalise maps viewports to archive slots and keeps skips", () => {
  const cells = [
    { profile: "default", form: "landscape", viewport: "ios-iphone-landscape" },
    { profile: "bryce", form: "desktop", viewport: "archive-bryce-desktop-1280x800" },
  ];
  const manifest = { cells: [
    { screen: "title", viewport: "ios-iphone-landscape", shot: "shots/a.png", skipped: null },
    { screen: "garage", viewport: "archive-bryce-desktop-1280x800", shot: null, skipped: "Timeout" },
    { screen: "title", viewport: "not-ours", shot: "shots/b.png", skipped: null },
  ] };
  const { shots, skipped } = normalise(manifest, cells);
  assert.deepEqual(shots, [{ screen: "title", profile: "default", form: "landscape", src: "shots/a.png" }]);
  assert.deepEqual(skipped, [{ screen: "garage", profile: "bryce", form: "desktop", reason: "Timeout" }]);
});

test("areaFor buckets screen ids", () => {
  assert.equal(areaFor("title"), "Main Menus");
  assert.equal(areaFor("settingsdisplay"), "Settings");
  assert.equal(areaFor("garagelivery"), "Garage & Studio");
  assert.equal(areaFor("hudtouch"), "In-Race / Post-Race");
  assert.equal(areaFor("vsfriend"), "Mode Flows");
});

test("pageDeterminism fixes the clock and seeds Math.random", () => {
  const saved = { Date: globalThis.Date, random: Math.random };
  try {
    delete globalThis.__archiveDeterminism;
    pageDeterminism({ t0: Date.UTC(2026, 11, 18), seed: 26, freeze: false });
    assert.ok(Math.abs(Date.now() - Date.UTC(2026, 11, 18)) < 5000);
    assert.equal(new Date(0).getTime(), 0, "explicit dates are untouched");
    const a = [Math.random(), Math.random()];
    delete globalThis.__archiveDeterminism;
    pageDeterminism({ seed: 26, freeze: false });
    assert.deepEqual([Math.random(), Math.random()], a);
  } finally {
    globalThis.Date = saved.Date;
    Math.random = saved.random;
    delete globalThis.__archiveDeterminism;
  }
});
