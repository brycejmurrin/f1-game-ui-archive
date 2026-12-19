// Fixture: a cut-down f1-game tools/ui/menu-screens.mjs SCREENS catalog (same open() shapes) for tests/flow-edges.test.mjs.
import { menuDoor } from "./menu-readiness.mjs";
async function pickCircuit(p, circuit) { await p.click(`#c-${circuit}`); }
export async function openGarageTab(p, tab) {
  await p.click("#mb-garage");
  await p.waitForSelector(`#cs-tab-${tab}`, { state: "attached", timeout: 15000 });
  await p.evaluate(id => document.getElementById(id).click(), `cs-tab-${tab}`);
}
export const SCREENS = [
  { id: "title", name: "Title", root: "#overlay", open: async () => {} },
  { id: "select", name: "Circuit select", root: "#select", open: async (p, circuit) => {
      await p.click(menuDoor("select").firstClick); await p.waitForSelector("#select:not([hidden])", { timeout: 15000 });
      await pickCircuit(p, circuit); } },
  { id: "garage", name: "Garage", root: "#carsetup", open: async (p) => { await openGarageTab(p, "engine"); } },
  { id: "settings", name: "Settings", root: "#pmsettings", open: async (p) => {
      await p.click(menuDoor("settings").firstClick); await p.waitForSelector("#pmsettings:not([hidden])", { timeout: 15000 }); } },
  { id: "settingscontrols", name: "Settings — controls", root: "#pmsettings", open: async (p) => {
      await p.click("#mb-settings"); await p.waitForSelector("#pmsettings:not([hidden])", { timeout: 15000 });
      // a comment with p.click("#not-a-step")
      await p.click("#pm-open-controls");
      await p.waitForFunction(() => !document.getElementById("pm-panel-controls").hidden, null, { polling: 100, timeout: 15000 }); } },
  { id: "advanced", name: "Advanced", root: "#advanced", open: async (p) => {
      await p.click("#mb-settings");
      await p.click("#pm-open-controls");
      await p.click("#pm-advanced"); } },
  { id: "racesettings", name: "Race settings", root: "#race-settings", open: async (p) => {
      await p.click("#mb-race"); await p.click("#sel-go"); } },
  { id: "garageteam", name: "Garage — team", root: "#carsetup", open: async (p) => { await openGarageTab(p, "team"); } },
  { id: "teampicker", name: "Team picker", root: "#teampicker", open: async (p) => {
      await openGarageTab(p, "team");
      await p.evaluate(() => document.getElementById("cs-team-card")?.click()); } },
  ...["standings", "live"].map((tab) => ({ id: "data" + tab, view: "#dh-tab-" + tab, name: "Data — " + tab, root: "#datahub",
    open: async (p) => { await p.click("#mb-data"); await p.evaluate((t) => document.getElementById("dh-tab-" + t)?.click(), tab); } })),
  { id: "pause", name: "Pause", root: "#pausemenu", open: async (p) => {
      await p.evaluate(async () => { await window.__apex.race("monza"); });
      await p.evaluate(() => { document.getElementById("pausemenu").hidden = false; }); } },
  { id: "standings", name: "Standings", root: "#standings", open: async (p) => {
      await p.evaluate(async () => { await window.__apex.race("monza"); });
      await p.evaluate(() => { document.getElementById("pausemenu").hidden = false; });
      await p.evaluate(() => document.getElementById("pm-standings")?.click()); } },
];
