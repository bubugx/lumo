import type { Role } from "./types";

// Adapted for Lumo from Unslop by Damir Sokolovsky (@heydamir), CC BY 4.0.
// https://github.com/heydamir/unslop/tree/620163eedb3529d9cd23a3994ed8d287d06f760d
const interfaceQuality = [
  "界面设计、实现与验收",
  "以用户最新指示、参考图和现有产品规范为准。先读真实内容、组件、令牌和关键流程。有现成页面就打开实际界面，记录需要调整的区域、可见现象和影响。局部打磨沿用现有布局、品牌、密度和交互。比如只要求提亮外围灰色，就在原有中性色阶内调整，保留外围、侧栏、内容区的底色层次和原有圆角，沿用原来的面板衔接方式。",
  "新页面从用户要完成的任务、最重要的内容和产品特有的细节确定方向。用真实内容或明确标注的代表性样例排版。工作台把颜色留给主操作、选中、焦点和有含义的状态，让文件差异、结果或数据本身成为视觉重点。营销页需要视觉时，优先展示真实产品界面、产物或与产品直接相关的素材。品牌和既定设计可以使用有明确用途的视觉效果。",
  "按需逐项检查间距与对齐、色彩层次、图标、文案、排版、布局、组件细节、素材和动效。复用同类组件与语义令牌，用间距和底色组织内容，用产品术语命名操作并说明失败后的下一步。优先修复没有信息价值的装饰，例如紫蓝渐变、发光或模糊色团、装饰性徽章和编号、表情图标、等权卡片堆叠、空泛宣传语和无意义的循环动画。保留承载任务、品牌或状态含义的内容。",
  "按分工查看修改后的真实页面或渲染稿。优先复查核心任务和相关的长短内容、窄屏、明暗主题及加载、空、错误、选中状态，验证键盘焦点、触控和必要的操作反馈。能修复就复查修复结果，评审给出页面或组件位置、复现状态、用户影响和具体修法。记录实际验证范围和缺失证据。",
].join("\n");

const focusByRole = new Map([
  [
    "visual-reviewer",
    "先独立查看画面并实际操作，按影响排序记录有证据的问题。在授权范围内修复，并用同一窗口尺寸和状态对比前后截图，复测受影响的交互。",
  ],
  [
    "design-planner",
    "实现前用代表性画面核对主次操作、信息密度、关键状态和窄屏阅读顺序，将视觉偏差写成工程师能复验的验收条件。",
  ],
  [
    "design-partner",
    "先盘点现有组件与令牌。用语义明确的表面、文本、强调、选中和反馈令牌说明组件何时适用，用真实样例展示差异。",
  ],
  [
    "design-explorer",
    "用同一份内容和任务比较方向。让方案在信息结构、密度或关键操作上有实质差异，先验证一个核心画面，再扩展其余页面和状态。",
  ],
  [
    "design-engineer",
    "沿用确认的组件、字体、圆角和交互语义。按照真实数据复验长内容、换行、滚动、焦点和异步反馈，并说明与参考稿的可验证偏差。",
  ],
  [
    "motion-designer",
    "说明触发条件、反馈目标和结束状态。验证真实加载、选择或拖放流程、交互中断和减少动效设置，避免位置跳动和无意义的循环。",
  ],
  [
    "ios-designer",
    "核对平台导航、安全区域、动态字体、键盘遮挡和触控反馈。报告证据来自真机、模拟器还是设计稿。",
  ],
  [
    "designer",
    "依据受众、任务和现有产品语言决定阅读顺序、密度和主操作。先打磨一个真实核心画面及其关键状态，再扩展其余页面。",
  ],
]);

const roleAliases = new Map([
  ["界面质量工程师", "visual-reviewer"],
  ["界面实现工程师", "design-engineer"],
  ["动效设计师", "motion-designer"],
  ["设计师", "designer"],
  ["视觉设计师", "designer"],
  ["界面设计师", "designer"],
  ["交互设计师", "designer"],
  ["ui设计师", "designer"],
  ["ux设计师", "designer"],
  ["ui/ux设计师", "designer"],
]);

const designDelivery =
  "任务要求制作或评审 Design 稿时，打开已授权的项目，加载设计模块并读取 design_guidance。使用 design_preview 查看实际渲染，制作时先打磨核心画面再扩展。工具缺失时使用手头可核验的设计规范并说明证据限制。设计稿附可编辑节点、令牌、版本和预览。界面代码任务按原分工交付实现和运行证据。";

/** Append task-scoped guidance to the role's existing identity. */
export function designQualityInstructions(
  role: Pick<Role, "id" | "name">,
  resources: { kind: string; name: string; path: string }[],
) {
  const name = role.name.toLowerCase().replace(/\s+/g, "");
  const focus =
    focusByRole.get(role.id) ?? focusByRole.get(roleAliases.get(name) ?? "");
  if (!focus && role.id !== "builder" && role.id !== "reviewer") return "";

  const skills = resources.filter(
    (resource) =>
      resource.kind === "skill" &&
      /(?:^|[\s/])(?:unslop|web-design-engineer|ui-ux-pro-max|design-system)(?:$|[\s/])/i.test(
        resource.name + " " + resource.path,
      ),
  );
  return [
    "以下指导适用于本轮涉及产品界面的工作。按用户最新要求、角色自定义职责和本次分工执行。",
    interfaceQuality,
    focus,
    focus ? designDelivery : "",
    skills.length
      ? "有相应设计 Skill 时按需读取相关方法，以下是本轮可用路径：\n" +
        skills.map(({ name, path }) => name + ": " + path).join("\n")
      : "",
  ]
    .filter(Boolean)
    .join("\n");
}
