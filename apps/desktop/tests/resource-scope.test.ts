import { describe, expect, it } from "vitest";
import { resourceScope, workspaceResourceFilter } from "../src/lib/resource-scope";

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

describe("workspace resource visibility", () => {
  it("recognizes every mount and keeps managed homes private even under a broad mount", () => {
    const workspaces = [
      {
        id: "p",
        name: "Project",
        path: "/web",
        roots: [
          { id: "web", name: "Web", path: "/web" },
          { id: "api", name: "API", path: "/api/" },
          { id: "data", name: "Data", path: "/data" },
        ],
      },
      { id: "other", name: "Other", path: "/other", homePath: "/data/projects/other" },
    ];
    const paths = [
      "/web/a",
      "/api/b",
      "/api-old/b",
      "/data/projects/other/rules/c",
      "/data/common",
      "/other/d",
    ].map((path) => ({ path }));
    expect(
      paths.filter(workspaceResourceFilter(workspaces, "/data", "p")).map((r) => r.path),
    ).toEqual(["/web/a", "/api/b", "/data/common"]);
    expect(
      paths.filter(workspaceResourceFilter(workspaces, "/data", "", "/api")).map((r) => r.path),
    ).toEqual(["/api/b", "/data/common"]);
  });
  it("does not use the launch path of a virtual project as a mount", () => {
    const scope = workspaceResourceFilter(
      [{ id: "v", name: "Virtual", path: "/legacy", roots: [], homePath: "/data/projects/v" }],
      "/data",
      "v",
    );
    expect(scope({ path: "/legacy/AGENTS.md" })).toBe(false);
    expect(scope({ path: "/data/projects/v/rules/r.md" })).toBe(true);
  });
});

it("matches extended UNC paths in both directions without changing the displayed spelling", () => {
  for (const [root, path] of [
    ["\\\\server\\share\\Team", "\\\\?\\UNC\\server\\share\\Team\\Rules\\A.md"],
    ["\\\\?\\UNC\\server\\share\\Team", "\\\\SERVER\\share\\Team\\Rules\\A.md"],
    ["D:/Team", "\\\\?\\d:\\team\\Rules\\A.md"],
  ]) {
    const workspace = { id: "p", name: "Team", path: root };
    const filter = workspaceResourceFilter([workspace], "", "p");
    expect(filter({ path })).toBe(true);
    expect(filter({ path: root + "-old/file" })).toBe(false);
    expect(filter({ path: root + "/../file" })).toBe(false);
    expect(resourceScope({ path }, "", [workspace])).toMatchObject({
      workspace,
      relativePath: "Rules/A.md",
    });
  }
});

it("keeps distinct host roots and POSIX names separate", () => {
  const roots = [
    { id: "a", name: "A", path: "D:/Code" },
    { id: "b", name: "B", path: "D:/code" },
    { id: "unix", name: "Unix", path: "/Code" },
  ];
  expect(workspaceResourceFilter(roots, "", "a")({ path: "D:/code/doc" })).toBe(false);
  expect(resourceScope({ path: "D:/code/doc" }, "", roots).workspace?.id).toBe("b");
  expect(workspaceResourceFilter(roots, "", "unix")({ path: "/code/doc" })).toBe(false);
  expect(workspaceResourceFilter(roots, "", "unix")({ path: "/Code\\doc" })).toBe(false);
});
