import { describe, expect, it } from "vitest";
import { availableRoles, callableRoles, roleReadiness } from "../src/lib/role-mode";
import type { Role } from "../src/lib/types";

const role = (id: string, extra: Partial<Role> = {}): Role => ({
  id,
  name: id,
  identity: "职责",
  agentId: "codex",
  profileId: "",
  color: "#747474",
  ...extra,
});
const detections = [{ id: "codex", installed: true }];

describe("role lifecycle and dispatch admission", () => {
  it("excludes paused roles from automatic dispatch while preserving explicit callable identities", () => {
    const active = role("active");
    const paused = role("paused", { automaticPaused: true });
    const archived = role("archived", { archivedAt: 1 });
    const uninstalled = role("uninstalled", { agentId: "missing" });
    const original = [active, paused, archived, uninstalled];
    expect(availableRoles(original, detections)).toEqual([active]);
    expect(callableRoles(original, detections)).toEqual([active, paused]);
    expect(availableRoles(original, detections, ["paused", "archived", "uninstalled"])).toEqual([
      active,
      paused,
    ]);
    expect(original).toEqual([active, paused, archived, uninstalled]);
    expect(callableRoles(original, detections)[1]).toBe(paused);
    expect(original[2]).toBe(archived);
  });

  it("restores an archived role's existing identity without treating resume as stopping work", () => {
    const archived = role("engineer", { archivedAt: 1, automaticPaused: true });
    expect(callableRoles([archived], detections)).toEqual([]);
    const restored = { ...archived, archivedAt: undefined };
    expect(callableRoles([restored], detections)).toEqual([restored]);
    expect(availableRoles([restored], detections)).toEqual([]);
    expect(availableRoles([restored], detections, [restored.id])).toEqual([restored]);
    expect(restored.id).toBe(archived.id);
    expect(archived.archivedAt).toBe(1);
  });

  it("reports installed, paused, archived and unknown agent states separately", () => {
    expect(roleReadiness(role("active"), detections)).toBe("本机 Agent 已配置");
    expect(roleReadiness(role("paused", { automaticPaused: true }), detections)).toContain(
      "自动调用已暂停",
    );
    expect(roleReadiness(role("archived", { archivedAt: 1 }), [])).toBe("已归档");
    expect(roleReadiness(role("missing"), [])).toBe("Agent 待配置");
    expect(roleReadiness(role("unknown"), [{ ...detections[0], readiness: "unknown" }])).toBe(
      "Agent 状态待核对",
    );
  });
});
