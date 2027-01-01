import { requestsTeam } from "./team-mention";
import type { Role, Session } from "./types";

export const directAssignmentTaskTitle = "处理当前指派";

/** A saved workflow must belong to an actual request in this conversation. */
export function conversationTeamRun(session?: Session) {
  const run = session?.mode === "team" ? session.teamRun : undefined;
  return run && session?.messages.some((m) => m.id === run.userMessageId && m.role === "user")
    ? run
    : undefined;
}

export function teamTaskKind(text: string): "presentation" | "development" | "general" {
  if (/\bpptx?\b|演示文稿|幻灯片/i.test(text)) return "presentation";
  if (
    /开发(?:一个|一套|.{0,12}(?:功能|系统|应用|页面))|(?:实现|制作).{0,16}(?:应用|网站|前端|后端)|build.{0,20}(?:app|website)/i.test(
      text,
    )
  )
    return "development";
  return "general";
}
export function asksForTeamwork(text: string) {
  if (requestsTeam(text)) return true;
  if (
    /直接(?:回答|回复)|仅(?:由|让).{0,10}(?:回答|回复)|不要.{0,8}(?:其他角色|其他成员)/.test(text)
  )
    return false;
  return /(?:组织|带领|协调|安排|分配).{0,16}(?:团队|成员|大家|角色|分工)|(?:团队|大家|各位|所有成员).{0,10}(?:协作|一起|共同).{0,8}(?:完成|执行|开发|制作)|(?:团队|各位|所有成员).{0,6}(?:参与执行|进行分工)|(?:一起|协作).{0,10}(?:完成|执行|开发|制作)/.test(
    text,
  );
}

/** Identity drives the initial nomination; the planning turn can elect a
 * different manager/reviewer from the confirmed roster with a visible reason. */
export function nominateTeam(roles: Role[]) {
  const leadership = (r: Role) => {
    const name = r.name.toLowerCase(),
      identity = r.identity.toLowerCase();
    return (
      (/负责人|项目经理|团队管理|统筹|协调|lead|coordinator/.test(name) ? 100 : 0) +
      (/产品经理|产品负责人|product manager/.test(name) ? 80 : 0) +
      (/分配任务|管理团队|协调团队|任务规划|项目管理/.test(identity) ? 30 : 0) +
      (/架构|architect/.test(name) ? 20 : 0)
    );
  };
  const manager = [...roles].sort((a, b) => leadership(b) - leadership(a))[0];
  if (!manager) throw Error("请先创建可用角色");
  const reviewScore = (r: Role) =>
    (/测试|质量|审核|审查|复核|qa|review|test/i.test(r.name) ? 100 : 0) +
    (/独立复核|质量验收|测试验收|代码审查|审核产物/.test(r.identity) ? 30 : 0);
  const reviewer = roles
    .filter((r) => r.id !== manager.id)
    .sort((a, b) => reviewScore(b) - reviewScore(a))[0];
  return {
    manager,
    reviewer,
    reason: `根据角色身份提名${manager.name}统筹${reviewer ? `，由${reviewer.name}独立复核` : "；当前只有一个角色，可执行一般任务并明确自查范围"}`,
  };
}
export const teamStageLabels: Record<string, string> = {
  research: "资料搜集",
  design: "设计",
  visual_design: "视觉设计基线",
  ui_implementation: "界面实现",
  visual_review: "视觉验收",
  integration: "整合制作",
  validation: "产物验证",
  requirements: "需求梳理",
  architecture: "架构设计",
  technical_review: "技术评审",
  implementation: "开发实现",
  testing: "测试验收",
  code_review: "代码审核",
  documentation: "运行与交付文档",
};
