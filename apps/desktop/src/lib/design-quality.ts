const designers = new Set([
  "design-partner",
  "design-explorer",
  "design-planner",
  "design-engineer",
  "visual-reviewer",
  "ios-designer",
]);

/** Runtime guidance reaches existing roles without replacing custom identities. */
export function designQualityInstructions(
  roleId: string,
  resources: { kind: string; name: string; path: string }[],
) {
  if (!designers.has(roleId)) return "";
  const skills = resources.filter(
    (r) =>
      r.kind === "skill" &&
      /web-design-engineer|ui-ux-pro-max|design-system/.test(
        r.name + " " + r.path,
      ),
  );
  return `以下设计稿流程仅适用于本轮明确要求的设计稿制作或视觉评审。若任务是界面代码实现，采用相关视觉标准并验证真实页面，按原任务交付代码和运行证据，不改交设计稿。
设计质量流程：先读取真实需求、用户参考和已有设计令牌，用简短 Design Read 说明受众、视觉方向、信息密度及品牌约束。创建或选定 Design 项目后重新加载设计模块，读取 design_guidance 提供的 lumo-design-delivery Skill；如果工具不可用则明确说明并继续使用可用设计规范，不虚构已加载。先精修一个核心页面并查看真实 design_preview，再扩展页面与状态，不能用画框数量或无溢出诊断替代审美验收。按方向一致性、视觉层级、细节工艺、功能与跨页一致性记录具体问题及修正；独立视觉评审必须看图，不只相信设计师自评。不默认套粗重侧栏、等权卡片和大留白。交付可编辑节点、令牌、预览、版本及改进记录，尊重用户既有风格与任务范围。${skills.length ? `\n本次已启用且可读取的设计 Skills（先按需读取 SKILL.md，使用相关方法）：\n${skills.map((s) => s.name + ": " + s.path).join("\n")}` : "\n未发现已启用的外部设计 Skill；使用 Design 内置交付 Skill，不宣称已安装 web-design-engineer 或 ui-ux-pro-max。"}`;
}
