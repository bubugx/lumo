import { expect, test } from "vitest";
import {
  nominateTeam,
  asksForTeamwork,
  teamTaskKind,
} from "../src/lib/team-governance";
import type { Role } from "../src/lib/types";
const role = (id: string, name: string, identity = ""): Role => ({
  id,
  name,
  identity,
  agentId: "codex",
  profileId: "",
  color: "gray",
});
test("nomination uses identity and picks an independent reviewer instead of array order", () => {
  const roles = [
    role("dev", "开发"),
    role("lead", "交付专员", "协调团队，管理团队并分配任务"),
    role("qa", "质量测试"),
  ];
  expect(nominateTeam(roles).manager.id).toBe("lead");
  expect(nominateTeam(roles).reviewer?.id).toBe("qa");
});
test("direct questions stay scoped while explicit team leadership permits collaboration", () => {
  expect(asksForTeamwork("@架构师 请直接回答团队协作怎么设计")).toBe(false);
  expect(asksForTeamwork("@产品经理 请组织团队完成这个开发需求")).toBe(true);
  expect(asksForTeamwork("@负责人 安排各个角色分工，一起制作 PPT")).toBe(true);
});
test("explicit deliverable type cannot be silently reduced to a generic answer", () => {
  expect(teamTaskKind("帮我制作一个xxx ppt")).toBe("presentation");
  expect(teamTaskKind("开发一个本地待办清单")).toBe("development");
  expect(teamTaskKind("解释一下这个术语")).toBe("general");
});
