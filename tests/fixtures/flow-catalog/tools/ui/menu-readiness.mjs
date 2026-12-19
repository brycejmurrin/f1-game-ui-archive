// Fixture: a cut-down f1-game tools/ui/menu-readiness.mjs (door table) for tests/flow-edges.test.mjs.
const DOORS = [{ id: "settings", firstClick: "#mb-settings" }, { id: "select", firstClick: "#mb-race" }];
export function menuDoor(id) {
  const d = DOORS.find((x) => x.id === id);
  if (!d) throw new Error(`unknown menu door: ${id}`);
  return d;
}
