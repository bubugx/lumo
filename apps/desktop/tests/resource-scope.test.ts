import { describe, expect, it } from "vitest";
import { resourceScope } from "../src/lib/resource-scope";

const projects = [
  { id: "a", name: "同名项目", path: "/work/app" },
  { id: "b", name: "同名项目", path: "/work/app-two" },
  { id: "nested", name: "子项目", path: "/work/app/packages/plugin/" },
];

describe("rule ownership in management", () => {
  it("keeps managed project resources out of the global library and recognizes every mount", () => {
    const project = {
      id: "p",
      name: "商城",
      path: "/web",
      homePath: "/data/projects/p",
      roots: [
        { id: "web", name: "web", path: "/web" },
        { id: "api", name: "api", path: "/api" },
      ],
    };
    expect(
      resourceScope({ path: "/data/projects/p/.lumo/rules/local.md" }, "/data", [project]),
    ).toMatchObject({ kind: "project", workspace: { id: "p" }, root: "/data/projects/p" });
    expect(resourceScope({ path: "/api/.lumo/rules/api.md" }, "/data", [project])).toMatchObject({
      kind: "project",
      workspace: { id: "p" },
      root: "/api",
    });
    expect(resourceScope({ path: "/data/rules/common.md" }, "/data", [project]).kind).toBe(
      "global",
    );
  });
  it("keeps the global store separate even if it is inside a project", () => {
    expect(
      resourceScope({ path: "/work/app/.shared/rules/common.md" }, "/work/app/.shared/", projects),
    ).toMatchObject({
      kind: "global",
      root: "/work/app/.shared/",
      relativePath: "rules/common.md",
    });
  });
  it("uses path boundaries and project ids to distinguish identical project and rule names", () => {
    expect(resourceScope({ path: "/work/app-two/AGENTS.md" }, "/global", projects)).toMatchObject({
      kind: "project",
      workspace: { id: "b" },
      relativePath: "AGENTS.md",
    });
    expect(resourceScope({ path: "/work/application/AGENTS.md" }, "/global", projects).kind).toBe(
      "unassigned",
    );
  });
  it("assigns a nested project's rules to the closest registered project", () => {
    expect(
      resourceScope(
        { path: "/work/app/packages/plugin/.lumo/rules/check.md" },
        "/global",
        projects,
      ),
    ).toMatchObject({
      kind: "project",
      workspace: { id: "nested" },
      relativePath: ".lumo/rules/check.md",
    });
  });
  it("does not label unassociated rules as global when the library root is not yet loaded", () => {
    expect(resourceScope({ path: "/old/project/CLAUDE.md" }, "", projects)).toEqual({
      kind: "unassigned",
      relativePath: "/old/project/CLAUDE.md",
    });
  });
  it("accepts Windows device prefixes, mixed separators and trailing slashes", () => {
    expect(
      resourceScope({ path: "\\\\?\\C:\\work\\app\\.lumo/rules/check.md" }, "C:\\global\\", [
        { id: "win", name: "Windows 项目", path: "C:\\work\\app\\" },
      ]),
    ).toMatchObject({
      kind: "project",
      workspace: { id: "win" },
      relativePath: ".lumo/rules/check.md",
    });
  });
});
