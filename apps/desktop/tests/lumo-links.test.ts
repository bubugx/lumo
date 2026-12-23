import { describe, expect, it } from "vitest";
import { parseLumoLink } from "@lumo/protocol/lumo-links";

describe("Lumo links", () => {
  it("preserves the exact resource identity across percent encoding", () => {
    expect(parseLumoLink("lumo://open/task/qa%2F12%23%E9%AA%8C%E6%94%B6")).toEqual({
      kind: "task",
      id: "qa/12#验收",
    });
    expect(parseLumoLink("lumo://open/settings/skill/qa-skill")).toEqual({
      kind: "settings",
      tab: "skill",
      id: "qa-skill",
    });
    expect(parseLumoLink("lumo://open/task-defaults")).toEqual({ kind: "task-defaults" });
    expect(parseLumoLink("lumo://open/schedule")).toEqual({ kind: "schedule" });
  });

  it.each([
    "lumo://pair?room=123",
    "lumo://open@elsewhere/task/12",
    "lumo://open/task/12/run",
    "lumo://open/task/12?execute=1",
    "lumo://open/task/%00",
    "lumo://open/task/%E6",
    "lumo://open/session",
    "lumo://open/project/",
  ])("ignores an invalid app destination %s", (link) => {
    expect(parseLumoLink(link)).toBeUndefined();
  });
});
