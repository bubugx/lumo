import { describe, expect, it } from "vitest";
import source from "./fixtures/gstack-catalog.json";
import {
  builtInRoles,
  CORE_ROLE_IDS,
  GSTACK_REVISION,
  migrateRoleCatalog,
  ROLE_CATALOG_VERSION,
  ROLE_PRESETS,
} from "../src/lib/role-catalog";

describe("Chinese specialist catalog", () => {
  it("covers the pinned upstream specialists and every top-level skill with explicit responsibility boundaries", () => {
    expect(GSTACK_REVISION).toBe(source.revision);
    const mapped = new Set(ROLE_PRESETS.flatMap((r) => r.skills));
    expect(
      [...source.specialistSkills, ...source.skills.map((s) => s.skill)].filter(
        (id) => !mapped.has(id),
      ),
    ).toEqual([]);
    const roles = builtInRoles();
    expect(new Set(roles.map((r) => r.id)).size).toBe(roles.length);
    expect(roles.slice(0, 3).map((r) => r.id)).toEqual(CORE_ROLE_IDS);
    for (const role of roles) {
      expect(role.name).toMatch(/[\u4e00-\u9fff]/);
      expect(role.identity).toMatch(/职责：.+\n交付：.+\n边界：.+\n协作：/);
    }
  });
  it("upgrades only untouched legacy prompts and preserves custom bindings, identities and session references", () => {
    const legacy = {
      id: "architect",
      name: "我的架构师",
      agentId: "claude",
      profileId: "custom",
      color: "red",
      avatar: "local-avatar",
      identity:
        "你是团队架构师。澄清需求，分析边界，提出有依据的架构与分工。阅读其他成员发言并推进共识。",
    };
    const customized = { ...legacy, id: "reviewer", identity: "我的专属评审规则" };
    const custom = { ...legacy, id: "my-role", identity: "用户自定义职责" };
    const saved = {
      roles: [legacy, customized, custom],
      sessions: [{ roleIds: ["architect", "my-role"] }],
    };
    const next = migrateRoleCatalog(saved);
    expect(next.roles[0]).toEqual({ ...legacy, identity: builtInRoles()[0].identity });
    expect(next.roles.slice(1, 3)).toEqual([customized, custom]);
    expect(next.sessions).toBe(saved.sessions);
    expect(next.roles.some((r) => r.id === "builder")).toBe(false); // user deleted core role
    expect(saved.roles[0].identity).toBe(legacy.identity);
  });
  it("persists migration completion without resurrecting user deletions or duplicating upgrades", () => {
    const migrated = migrateRoleCatalog({ roles: [] });
    const deleted = { ...migrated, roles: migrated.roles.filter((r) => r.id !== "qa-lead") };
    expect(migrateRoleCatalog(deleted)).toBe(deleted);
    expect(deleted.roleCatalogVersion).toBe(ROLE_CATALOG_VERSION);
    expect(migrateRoleCatalog(migrated).roles).toBe(migrated.roles);
    const future = { roles: [], roleCatalogVersion: 999 };
    expect(migrateRoleCatalog(future)).toBe(future);
  });
  it("upgrades untouched v1 specialists while keeping deleted roles and customized prompts intact", () => {
    const identity =
      "你是团队中的需求规格专家。\n职责：先说明动机、范围与非目标，再阅读代码校准技术约束；定义用户流程、错误边界、接口与可测试验收条件。\n交付：与实际代码一致的规格、验收场景和待决策项。\n边界：没有依据的实现细节标为假设；不自动创建外部工单。\n协作：先阅读当前任务、项目约定与相关成员的交接，尊重用户最新补充和宿主分配的权限、文件范围、预算与依赖。只调用实际提供的工具；缺失能力须说明。结论区分事实、推断与未验证项，给出可核查证据。只确认自己负责的工作，整体完成由协调者复核。用中文简洁汇报结果、风险和下一步。";
    const role = {
      ...builtInRoles().find((r) => r.id === "spec-author")!,
      name: "产品负责人",
      identity,
      agentId: "claude",
      profileId: "my-model",
    };
    const custom = { ...role, id: "publisher", identity: "保留我的自定义排版流程" };
    const saved = {
      roleCatalogVersion: 1,
      roles: [role, custom],
      sessions: [{ roleIds: [role.id, custom.id] }],
    };
    const next = migrateRoleCatalog(saved);
    expect(next.roles).toHaveLength(2);
    expect(next.roles[0]).toEqual({
      ...role,
      identity: builtInRoles().find((r) => r.id === role.id)!.identity,
    });
    expect(next.roles[1]).toBe(custom);
    expect(next.sessions).toBe(saved.sessions);
    expect(saved.roles[0].identity).toBe(identity);
    expect(migrateRoleCatalog(next)).toBe(next);
  });
});
