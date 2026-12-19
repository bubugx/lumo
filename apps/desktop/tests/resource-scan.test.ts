import { describe, expect, it, test, vi } from "vitest";
import { createResourceScanner, mergeScannedResources } from "../src/lib/resource-scan";
import { mentionGroup, mentionMatches, resourceMentions } from "../src/lib/mention-suggestions";
import type { Resource } from "../src/lib/types";

const resource = (id: string, path: string, content = "rule"): Resource => ({
  id,
  path,
  content,
  name: id,
  kind: "rule",
  enabled: true,
});

describe("resource scan during navigation", () => {
  it("preserves other project homes while replacing the global library and selected project resources", () => {
    const own = resource("own", "/data/projects/a/.lumo/rules/a.md");
    const other = resource("other", "/data/projects/b/.lumo/rules/b.md");
    const global = resource("global", "/data/rules/global.md");
    const result = mergeScannedResources(
      [own, other, global],
      ["/data", "/data/projects/a"],
      [global],
      ["/data/projects/b"],
    );
    expect(result).toEqual([other, global]);
  });
  it("shares concurrent reads but a subsequent refresh reads the filesystem again", async () => {
    let finish!: (resources: Resource[]) => void;
    const read = vi.fn(
      () =>
        new Promise<Resource[]>((resolve) => {
          finish = resolve;
        }),
    );
    const scan = createResourceScanner(read);
    const first = scan("/a"),
      second = scan("/a");
    expect(first).toBe(second);
    expect(read).toHaveBeenCalledTimes(1);
    finish([]);
    await first;
    const third = scan("/a");
    expect(read).toHaveBeenCalledTimes(2);
    finish([]);
    await third;
  });
  it("allows retry after a failed read", async () => {
    const read = vi.fn().mockRejectedValueOnce(Error("unavailable")).mockResolvedValueOnce([]);
    const scan = createResourceScanner(read);
    await expect(scan("/a")).rejects.toThrow("unavailable");
    await expect(scan("/a")).resolves.toEqual([]);
  });
  it("keeps the snapshot reference for unchanged results and preserves enablement", () => {
    const current = [{ ...resource("a", "/a/rule"), enabled: false }];
    expect(mergeScannedResources(current, ["/a"], [resource("a", "/a/rule")])).toBe(current);
  });
  it("keeps concurrent workspace results and toggles, replaces changed content, removes missing resources", () => {
    const other = resource("b", "/b/rule");
    const current = [
      other,
      { ...resource("a", "/a/rule"), enabled: false },
      resource("removed", "/a/missing"),
    ];
    const next = mergeScannedResources(current, ["/a"], [resource("a", "/a/rule", "changed")]);
    expect(next).toHaveLength(2);
    expect(next[0]).toBe(other);
    expect(next[1]).toMatchObject({ content: "changed", enabled: false });
  });
});

test("mention search finds a skill by its folder and a MCP config by its server name", () => {
  const root = "/work/project";
  const skill = {
    id: "s",
    name: "代码评审",
    kind: "skill" as const,
    path: root + "/skills/engineering/Gongfeng/SKILL.md",
    content: "",
    enabled: true,
  };
  const mcp = {
    id: "m",
    name: "内网服务",
    kind: "mcp" as const,
    path: root + "/mcp/config.json",
    content: JSON.stringify({ mcpServers: { gongfeng: { url: "https://example.test" } } }),
    enabled: true,
  };
  const rows = resourceMentions(
    [skill, mcp, { ...skill, id: "outside", path: root + "-other/skills/SKILL.md" }],
    root,
  );
  expect(
    rows.filter((row) => mentionMatches(row, "ＧＯＮＧＦＥＮＧ")).map((row) => row.id),
  ).toEqual(["resource:s", "resource:m"]);
  expect(mentionGroup(rows[1])).toBe("MCP");
});
