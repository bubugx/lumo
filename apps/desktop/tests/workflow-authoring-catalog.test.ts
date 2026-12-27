import { expect, it } from "vitest";
import { workflowAuthoringData } from "../src/lib/workflow-authoring";
import type { Hub } from "../src/lib/hub-types";

function render(names: string[]) {
  const state = {
    agents: [{ id: "agent", name: "Agent" }],
    detections: [{ id: "agent", installed: true }],
    roles: [{ id: "r", name: "Reviewer", agentId: "agent" }],
    workspaces: [],
    libraryRoot: "/lib",
    resources: names.map((name, i) => ({
      kind: "knowledge",
      id: String(i),
      path: "/lib/" + i,
      name,
    })),
  } as Hub;
  const text = workflowAuthoringData(
    state,
    undefined,
    [{ id: "child", name: "Child" }],
    "transcript",
  );
  const [, json, , header, body] = text.split("\n");
  expect([header, body]).toEqual(["来源会话记录", "transcript"]);
  expect(json.length).toBeLessThanOrEqual(18000);
  return JSON.parse(json);
}
it("preserves small catalogs without extra fields", () => {
  const data = render(["small"]);
  expect(Object.keys(data)).toEqual(["agents", "roles", "resources", "workflows"]);
  expect(data.resources).toEqual([{ id: "0", name: "small", kind: "knowledge" }]);
});
it("keeps complete entries from each group and reports omitted counts", () => {
  const names = Array.from({ length: 500 }, (_, i) => '文档"\\\n' + i + "📄".repeat(30));
  const data = render(names);
  expect(data.workflows).toEqual([{ id: "child", name: "Child" }]);
  expect(data.roles).toHaveLength(1);
  expect(data.agents).toHaveLength(1);
  expect(data.resources.length).toBeGreaterThan(0);
  expect(data.omitted.resources).toBe(500 - data.resources.length);
  for (const entry of data.resources) expect(entry.name).toBe(names[+entry.id]);
});
it("skips an oversized entry without losing later entries", () => {
  const data = render(["x".repeat(20000), "next"]);
  expect(data.resources.map((r) => r.name)).toEqual(["next"]);
  expect(data.omitted.resources).toBe(1);
});
it("keeps a child workflow when one resource would consume almost the whole budget", () => {
  const data = render(["x".repeat(17_743), "tiny", "small"]);
  expect(data.workflows).toEqual([{ id: "child", name: "Child" }]);
  expect(data.resources.map((r) => r.name)).toEqual(["tiny", "small"]);
  expect(data.omitted.resources).toBe(1);
});
