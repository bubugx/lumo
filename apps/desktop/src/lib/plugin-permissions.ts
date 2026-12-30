import { lt, valid } from "semver";
import { version as clientVersion } from "../../package.json";
import contract from "@lumo/protocol/plugin-contract";
import { isLumoDesktop } from "./desktop-surface";
import type { Plugin } from "./types";
import { t } from "./i18n";

// A browser may manage a different host. Only infer capabilities for a local desktop.
function withoutSkydiveExecutor() {
  return isLumoDesktop() && /^(Win|Linux)/i.test(navigator.platform);
}

export function skydivePermissionNotice() {
  if (withoutSkydiveExecutor())
    return t(
      "当前客户端未内置 Skydive 桌面执行器。安装插件后仍无法在本机使用 Skydive 浮层和桌面操作。如需使用，请在 macOS 客户端启用。启用后，Skydive 指令默认使用完全访问权限，所选 Agent 可访问本机文件、运行命令和操作桌面应用，Lumo 不会逐次审批。",
      "This client has no built-in Skydive desktop executor. Installing the plugin will not enable the overlay or desktop control here. To use these features, enable Skydive in the macOS app. Skydive commands use full access by default. The selected agent can access local files, run commands, and control desktop apps without individual approval prompts from Lumo.",
    );
  return t(
    "启用后，从 Skydive 发出的指令默认使用完全访问权限。所选 Agent 可以访问本机文件、运行命令和操作桌面应用，Lumo 不会逐次弹出权限审批。麦克风、语音识别、辅助功能和屏幕录制仍由 macOS 授权。",
    "When enabled, Skydive commands use full access by default. The selected agent can access local files, run commands, and control desktop apps without individual approval prompts from Lumo. macOS still manages microphone, speech recognition, accessibility, and screen recording permissions.",
  );
}

export function skydiveVoiceSupported(manifest: Plugin["manifest"]) {
  return (
    manifest.id === "lumo.skydive" &&
    manifest.permissions.includes("computer.control") &&
    manifest.permissions.includes("skydive.voice") &&
    !pluginCompatibilityIssue(manifest)
  );
}

const permissionCopy: Record<string, [chinese: string, english: string]> = {
  "agent.run": [
    "在后台调用已配置的 Agent 和模型，向所选服务发送任务内容并消耗模型额度",
    "Run a configured Agent and model in the background, sending task content to the selected provider and using its quota.",
  ],
  "sidebar.badge": [
    "更新此插件在左侧导航中的未读徽标",
    "Update this plugin’s unread badge in the left navigation.",
  ],
  "process.background": [
    "允许在本机运行插件随附的程序。程序在 Lumo 沙箱外运行，拥有当前系统用户的权限。",
    "Run a program bundled with this plugin on this device. It runs outside the Lumo sandbox with your operating-system account's access.",
  ],
  "computer.control": [
    "优先使用 Skydive 操作电脑应用；仍遵守会话授权与系统辅助功能权限",
    "Prioritize Skydive for computer control. Session and system accessibility permissions still apply.",
  ],
  "skydive.voice": [
    "启用语音指令浮层与执行历史，指令默认使用完全访问权限",
    "Enable the voice command overlay and execution history. Commands use full access by default.",
  ],
  "tools.read": [
    "通过统一网关读取客户端和当前会话已授权的插件工具能力",
    "Read information about client tools and plugin tools authorized for the current session through the tool gateway.",
  ],
  "tools.call": [
    "通过统一网关调用客户端与插件工具，含资源、任务、计划、会话等写入；仍受来源调用链及会话授权限制",
    "Call client and plugin tools through the tool gateway, including tools that write resources, tasks, schedules, and sessions. Caller and session permissions apply.",
  ],
  "agent.tools": [
    "向 Agent 提供插件工具，执行时仍需通过会话授权",
    "Provide plugin tools to agents. Tool calls still require session authorization.",
  ],
  "git.read": [
    "查看项目 Git 状态、历史、差异、远程仓库与合并请求",
    "View project Git status, history, diffs, remotes, and merge requests.",
  ],
  "git.write": [
    "管理 Git 仓库与托管账号，记录 Agent 执行历史",
    "Manage Git repositories and hosting accounts and record agent runs.",
  ],
  "deploy.read": [
    "查看全局服务器、部署环境和当前会话的执行记录",
    "View shared servers, deployment environments, and run records for the current session.",
  ],
  "deploy.manage": [
    "管理 SSH 连接及凭据，在所选环境执行远端命令、管理服务和传输文件",
    "Manage SSH connections and credentials, run commands in selected environments, manage services, and transfer files.",
  ],
  "execution.read": [
    "读取本机所有 Agent 的执行轨迹元数据",
    "Read run metadata for all local agents.",
  ],
  "execution.history": [
    "读取本机编程工具历史记录（仅在选择工具历史时读取）",
    "Read local coding tool history when a tool history is selected.",
  ],
  "execution.projects": [
    "访问并经项目授权修改智能体配置文件",
    "Access agent configuration files and modify them with project authorization.",
  ],
  "workspace.read": ["读取项目文件", "Read project files."],
  "composer.write": ["填写对话草稿", "Fill in the conversation draft."],
  "tasks.propose": [
    "向任务收件箱提交提案或登记任务进度和交付",
    "Submit proposals to the task inbox or record task progress and delivery.",
  ],
  "notifications.send": [
    "以插件名义发送本机系统通知",
    "Send system notifications in the plugin’s name.",
  ],
  "concierge.push": [
    "向 Lumo 管家推送消息或唤醒管家处理事件（仍受管家派发确认与执行权限约束）",
    "Send messages to Lumo Assistant or wake it for events. Dispatch confirmation and execution permissions still apply.",
  ],
  "design.read": [
    "读取本机设计项目、图层与设计系统",
    "Read local design projects, layers, and design systems.",
  ],
  "design.write": [
    "创建、修改本机设计项目并导出设计文件",
    "Create and edit local design projects and export design files.",
  ],
  "requirements.read": [
    "查看需求文档、评论和处理活动",
    "View requirements documents, comments, and activity.",
  ],
  "requirements.write": [
    "创建和编辑需求、评论、状态及会话关联",
    "Create and edit requirements, comments, status, and linked sessions.",
  ],
  "editor.ai": [
    "使用客户端配置的模型与角色辅助编辑文档（仅在主动生成时发送内容）",
    "Use models and roles configured in the client to help edit documents. Content is sent only when you request generation.",
  ],
  "session.read": [
    "读取当前会话标识、参与角色、执行状态与文字输出",
    "Read the current session ID, participant roles, run status, and text output.",
  ],
  "figma.read": [
    "连接 Figma 并读取设计稿、图层及预览",
    "Connect to Figma and read designs, layers, and previews.",
  ],
  storage: ["保存插件数据", "Store plugin data."],
  "knowledge.read": ["检索知识库", "Search knowledge bases."],
  "knowledge.write": ["导入和编辑知识库", "Import and edit knowledge bases."],
};

export function permissionName(permission: string): string {
  if (withoutSkydiveExecutor()) {
    if (permission === "computer.control")
      return t(
        "请求操作电脑应用，受会话授权和系统权限限制。当前客户端不支持 Skydive 桌面操作。",
        "Request desktop control, subject to session and system permissions. Skydive desktop control is unavailable on this client.",
      );
    if (permission === "skydive.voice")
      return t(
        "当前客户端不支持 Skydive 语音指令浮层。支持该功能的客户端默认使用完全访问权限。",
        "The Skydive voice overlay is unavailable on this client. Commands use full access by default on supported clients.",
      );
  }
  return Object.hasOwn(permissionCopy, permission) ? t(...permissionCopy[permission]) : permission;
}

export function unsupportedPluginPermissions(manifest: Plugin["manifest"]): string[] {
  return manifest.permissions.filter((p) => !contract.permissions.includes(p));
}

export function pluginCompatibilityIssue(manifest: Plugin["manifest"]): string | undefined {
  if (manifest.contributes?.agentTools) {
    return t(
      "此插件使用旧版工具注册协议（contributes.agentTools），请升级插件到统一工具网关版本后再启用。",
      "This plugin uses the legacy tool registration protocol (contributes.agentTools). Upgrade it to the tool gateway version before enabling it.",
    );
  }
  const minimum = manifest.minimumClientVersion;
  if (minimum && (!valid(minimum) || lt(clientVersion, minimum)))
    return t(
      "需要客户端 {0} 或更高版本，当前为 {1}。请先在“应用更新”中更新客户端。",
      "This plugin requires Lumo {0} or later. You’re using {1}. Update Lumo in Settings → Updates.",
      minimum,
      clientVersion,
    );
  const unsupported = unsupportedPluginPermissions(manifest);
  if (unsupported.length)
    return t(
      "当前客户端尚不支持 {0}，请先更新客户端。",
      "This version of Lumo does not support {0}. Update Lumo to continue.",
      unsupported.join(t("、", ", ")),
    );
}
