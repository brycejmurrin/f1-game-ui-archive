// Shared fixture: a two-snapshot archive site (tests/agent-manifest.test.mjs, tests/agent-tools.test.mjs).
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export const sha = (b) => crypto.createHash("sha256").update(b).digest("hex");

export /** A minimal valid VP8X WebP header of the given size, made unique by tag. */
function webp(w, h, tag) {
  const body = Buffer.concat([Buffer.from("WEBP"), Buffer.from("VP8X"), Buffer.from([10, 0, 0, 0, 0, 0, 0, 0]),
    Buffer.from([(w - 1) & 255, ((w - 1) >> 8) & 255, 0, (h - 1) & 255, ((h - 1) >> 8) & 255, 0]), Buffer.from(tag)]);
  const head = Buffer.alloc(8);
  head.write("RIFF", 0);
  head.writeUInt32LE(body.length, 4);
  return Buffer.concat([head, body]);
}

export /** Two snapshots; the newer one has a digest, a flow map, a HUD screen and a screen without portrait. */
function fixtureSite({ ipad = false } = {}) {
  const site = fs.mkdtempSync(path.join(os.tmpdir(), "agentman-"));
  fs.mkdirSync(path.join(site, "assets"), { recursive: true });
  const put = (buf) => {
    const h = sha(buf);
    fs.writeFileSync(path.join(site, "assets", h + ".webp"), buf);
    return { rel: "../../../assets/" + h + ".webp", h };
  };
  const snaps = [
    { sid: "2026-12-18-aaaaaaaaaa", commit: "a", ver: "1" },
    { sid: "2026-12-19-bbbbbbbbbb", commit: "b", ver: "2" },
  ];
  const hashes = {};
  for (const s of snaps) {
    const dir = path.join(site, "snapshots", s.sid);
    fs.mkdirSync(path.join(dir, "compare"), { recursive: true });
    fs.writeFileSync(path.join(dir, "meta.json"), JSON.stringify({
      snapshot_id: s.sid, sha: s.commit.repeat(40), short_sha: s.commit.repeat(10), captured_at_pt: "Sat Dec 19, 2026, 2:00 AM PT",
      commit_date_utc: "2026-12-19T09:39:29Z", live_url: "https://brycejmurrin.github.io/f1-game/", compare: { path: "compare/" },
      capture: { skipped: s.ver === "2" ? [{ screen: "garage", profile: "bryce", form: "portrait" }] : [] },
    }));
    const pairs = [];
    const add = (screen, vp, w, h, area, changeTag) => {
      const img = {};
      for (const prof of ["default", "bryce"]) {
        // title bryce/landscape changes between snapshots; everything else stays the same
        const tag = `${screen}-${vp}-${prof}-${changeTag && prof === "bryce" && vp === "landscape" ? s.ver : "0"}`;
        const f = put(webp(w, h, tag));
        const t = put(webp(36, 20, tag + "-thumb"));
        img[prof] = f.rel;
        img[prof + "Thumb"] = t.rel;
        hashes[`${s.sid}|${screen}|${prof}/${vp}`] = f.h;
      }
      pairs.push({ id: `${screen}__${vp}`, screen, viewport: vp, label: screen.toUpperCase(), area, img, src: img });
    };
    for (const vp of ["portrait", "landscape", "desktop"]) add("title", vp, vp === "portrait" ? 1179 : 2556, vp === "portrait" ? 2556 : 1179, "Main Menus", true);
    // ipad: the newer snapshot also has the iPad forms (f1-game ios-ipad-*, 834x1194 at DPR 1) for title only
    if (ipad && s.ver === "2") for (const vp of ["ipadportrait", "ipadlandscape"]) add("title", vp, vp === "ipadportrait" ? 834 : 1194, vp === "ipadportrait" ? 1194 : 834, "Main Menus");
    for (const vp of ["landscape", "desktop"]) add("garage", vp, 1280, 800, "Garage & Studio");
    for (const vp of ["landscape", "desktop"]) add("hudmock-shipped-cockpit", vp, 852, 393, "In-Race / Post-Race");
    fs.writeFileSync(path.join(dir, "compare", "index.html"),
      `<html><script id="apex-data" type="application/json">${JSON.stringify({ pairs, singles: [], generatedAt: "2026-12-19T10:00:58+00:00", viewportDesc: { portrait: "Portrait 393x852 @3x" } })}</script></html>`);
    if (s.ver === "2") {
      fs.mkdirSync(path.join(dir, "flow-map"));
      fs.writeFileSync(path.join(dir, "flow-map", "ui-flow-map.json"), JSON.stringify({ nodes: [], edges: [{ from: "title", to: "garage" }] }));
      fs.mkdirSync(path.join(dir, "digest"));
      const cells = {};
      for (const c of ["default/landscape", "bryce/landscape"]) cells[c] = { status: c === "bryce/landscape" ? "changed" : "same" };
      fs.writeFileSync(path.join(dir, "digest", "digest.json"), JSON.stringify({ previous: snaps[0].sid, screens: { title: { cells } }, cells_not_captured: [] }));
    }
  }
  return { site, hashes };
}

export /** A candidate capture (capture-candidate.mjs --publish layout) in <site>/candidates/<id>/: title only,
 * bryce/landscape + bryce/desktop shot, images in the candidate's own asset store. Returns the image hashes. */
function addCandidate(site, id = "20261219-0102-cccccccccc-pr13801", { sha: commit = "c".repeat(40) } = {}) {
  const dir = path.join(site, "candidates", id);
  fs.mkdirSync(path.join(dir, "compare"), { recursive: true });
  fs.mkdirSync(path.join(dir, "assets"), { recursive: true });
  const hashes = {};
  const put = (buf) => { const h = sha(buf); fs.writeFileSync(path.join(dir, "assets", h + ".webp"), buf); return { rel: "../assets/" + h + ".webp", h }; };
  const pairs = [];
  for (const vp of ["landscape", "desktop"]) {
    const f = put(webp(2556, 1179, `cand-title-${vp}`));
    hashes[`title|bryce/${vp}`] = f.h;
    pairs.push({ id: `title__${vp}`, screen: "title", viewport: vp, label: "TITLE", area: "Main Menus", single: "bryce", img: { bryce: f.rel }, src: { bryce: f.rel } });
  }
  fs.writeFileSync(path.join(dir, "compare", "index.html"),
    `<html><script id="apex-data" type="application/json">${JSON.stringify({ pairs, singles: [], generatedAt: "2026-12-19T11:00:00+00:00" })}</script></html>`);
  fs.writeFileSync(path.join(dir, "meta.json"), JSON.stringify({
    snapshot_id: id, sha: commit, short_sha: commit.slice(0, 10), captured_at_pt: "Sat Dec 19, 2026, 3:00 AM PT",
    compare: { path: "compare/", asset_store: "assets/" },
    capture: { skipped: [], cells: [{ profile: "bryce", form: "landscape" }, { profile: "bryce", form: "desktop" }] },
    candidate: { ref: "#13801", sha: commit, dirty: false, base_snapshot: "2026-12-19-bbbbbbbbbb", base_sha: "b".repeat(40),
      changed_files: ["css/menu.css"], screen_selection: { spec: "changed", mode: "changed", screens: ["title"] } },
  }));
  fs.writeFileSync(path.join(site, "candidates", "index.json"), JSON.stringify([{ id, ref: "#13801", sha: commit, path: `${id}/` }]));
  return { id, dir, hashes };
}
