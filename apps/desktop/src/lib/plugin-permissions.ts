import { lt, valid } from "semver";
import { version as clientVersion } from "../../package.json";
import contract from "@lumo/protocol/plugin-contract";
import { isLumoDesktop } from "./desktop-surface";
import type { Plugin } from "./types";

// A browser can manage a different host. Only describe the local desktop here.
const withoutSkydiveExecutor = isLumoDesktop() && /^(Win|Linux)/i.test(navigator.platform);
const skydiveAccess =
  "启用后，从 Skydive 发出的指令默认使用完全访问权限。所选 Agent 可以访问本机文件、运行命令和操作桌面应用，Lumo 不会逐次弹出权限审批。";
export const skydivePermissionNotice = withoutSkydiveExecutor
  ? "当前客户端未内置 Skydive 桌面执行器。安装插件后仍无法在本机使用 Skydive 浮层和桌面操作。如需使用，请在 macOS 客户端启用。" +
    skydiveAccess
  : skydiveAccess + "麦克风、语音识别、辅助功能和屏幕录制仍由 macOS 授权。";

export const permissionNames: Record<string, string> = {
  "computer.control": withoutSkydiveExecutor
    ? "请求操作电脑应用，受会话授权和系统权限限制。当前客户端不支持 Skydive 桌面操作"
    : "优先使用 Skydive 操作电脑应用；仍遵守会话授权与系统辅助功能权限",
  "tools.read": "通过统一网关读取客户端和当前会话已授权的插件工具能力",
  "tools.call":
    "通过统一网关调用客户端与插件工具，含资源、任务、计划、会话等写入；仍受来源调用链及会话授权限制",
  "agent.tools": "向 Agent 提供插件工具，执行时仍需通过会话授权",
  "git.read": "查看项目 Git 状态、历史、差异、远程仓库与合并请求",
  "git.write": "管理 Git 仓库与托管账号，记录 Agent 执行历史",
  "deploy.read": "查看全局服务器、部署环境和当前会话的执行记录",
  "deploy.manage": "管理 SSH 连接及凭据，在所选环境执行远端命令、管理服务和传输文件",
  "execution.read": "读取本机所有 Agent 的执行轨迹元数据",
  "execution.history": "读取本机编程工具历史记录（仅在选择工具历史时读取）",
  "execution.projects": "访问并经项目授权修改智能体配置文件",
  "workspace.read": "读取项目文件",
  "composer.write": "填写对话草稿",
  "tasks.propose": "向任务收件箱提交提案或登记任务进度和交付",
  "notifications.send": "以插件名义发送本机系统通知",
  "concierge.push": "向 Lumo 管家推送消息或唤醒管家处理事件（仍受管家派发确认与执行权限约束）",
  "design.read": "读取本机设计项目、图层与设计系统",
  "design.write": "创建、修改本机设计项目并导出设计文件",
  "requirements.read": "查看需求文档、评论和处理活动",
  "requirements.write": "创建和编辑需求、评论、状态及会话关联",
  "editor.ai": "使用客户端配置的模型与角色辅助编辑文档（仅在主动生成时发送内容）",
  "session.read": "读取当前会话标识、参与角色、执行状态与文字输出",
  "figma.read": "连接 Figma 并读取设计稿、图层及预览",
  storage: "保存插件数据",
  "knowledge.read": "检索知识库",
  "knowledge.write": "导入和编辑知识库",
};
export function unsupportedPluginPermissions(manifest: Plugin["manifest"]): string[] {
  return manifest.permissions.filter((p) => !contract.permissions.includes(p));
}

export function pluginCompatibilityIssue(manifest: Plugin["manifest"]): string | undefined {
  if (manifest.contributes?.agentTools) {
    return "此插件使用旧版工具注册协议（contributes.agentTools），请升级插件到统一工具网关版本后再启用。";
  }
  const minimum = manifest.minimumClientVersion;
  if (minimum && (!valid(minimum) || lt(clientVersion, minimum)))
    return `需要客户端 ${minimum} 或更高版本，当前为 ${clientVersion}。请先在“应用更新”中更新客户端。`;
  const unsupported = unsupportedPluginPermissions(manifest);
  if (unsupported.length) return `当前客户端尚不支持 ${unsupported.join("、")}，请先更新客户端。`;
}
