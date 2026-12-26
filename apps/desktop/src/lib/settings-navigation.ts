import { t } from "./i18n";

export type SettingsTab =
  | "lumo"
  | "general"
  | "shortcuts"
  | "notifications"
  | "updates"
  | "storage"
  | "archive"
  | "shares"
  | "remote"
  | "agents"
  | "models"
  | "roles"
  | "memory"
  | "mcp"
  | "skill"
  | "rule"
  | "knowledge"
  | "plugins"
  | "import";
export type SettingsTarget = { tab: SettingsTab; itemId?: string; view?: "market" };

export const settingsGroups: {
  label: string;
  tools?: boolean;
  tabs: { id: SettingsTab; label: string; description: string; keywords: string }[];
}[] = [
  {
    get label() {
      return t("应用", "App");
    },
    tabs: [
      {
        id: "general",
        get label() {
          return t("通用", "General");
        },
        get description() {
          return t(
            "外观、主题、字体、资源目录与桌面宠物",
            "Display language, appearance, resource directory, and desktop companion",
          );
        },
        keywords:
          "设置 语言 中文 英文 language locale English Chinese settings appearance theme 字号 深色 浅色 Lumo",
      },
      {
        id: "notifications",
        get label() {
          return t("消息通知", "Notifications");
        },
        get description() {
          return t("通知渠道与消息提醒", "Notification channels and alerts");
        },
        keywords: "通知配置 webhook notification",
      },
      {
        id: "updates",
        get label() {
          return t("应用更新", "Updates");
        },
        get description() {
          return t("检查客户端版本与更新", "Check the app version and look for updates");
        },
        keywords: "升级 update version",
      },
      {
        id: "storage",
        get label() {
          return t("存储空间", "Storage");
        },
        get description() {
          return t(
            "查看本机占用、定位会话与任务、清理过期数据",
            "Check disk usage, find chats and tasks, and clear expired data",
          );
        },
        keywords: "磁盘 硬盘 缓存 清理 附件 存储 storage disk cache",
      },
      {
        id: "archive",
        get label() {
          return t("归档会话", "Archived chats");
        },
        get description() {
          return t("查看和恢复已归档的会话", "Browse and restore archived chats");
        },
        keywords: "归档聊天 archive",
      },
      {
        id: "shares",
        get label() {
          return t("分享管理", "Shared chats");
        },
        get description() {
          return t(
            "查看分享链接、调整到期时间或删除分享",
            "Manage share links and update when they expire",
          );
        },
        keywords: "会话分享 分享链接 到期 share link",
      },
      {
        id: "remote",
        get label() {
          return t("设备与协作", "Devices & collaboration");
        },
        get description() {
          return t(
            "移动端连接、电脑配对与多电脑协作",
            "Connect mobile devices, pair computers, and work across computers",
          );
        },
        keywords: "remote device 远程连接 手机配对 电脑配对 多电脑 协作任务",
      },
      {
        id: "lumo",
        get label() {
          return t("Lumo 管家", "Lumo Assistant");
        },
        get description() {
          return t(
            "管家模型、协作角色与派发方式",
            "Assistant model, team roles, and task assignment",
          );
        },
        keywords: "lumo 管家 调度 执行 设置",
      },
      {
        id: "shortcuts",
        get label() {
          return t("键盘快捷键", "Keyboard shortcuts");
        },
        get description() {
          return t("查看命令并自定义快捷键", "View commands and customize keyboard shortcuts");
        },
        keywords: "快捷键 键位 按键 keyboard shortcut keybinding",
      },
    ],
  },
  {
    get label() {
      return t("Agent 与协作", "Agents & teams");
    },
    tabs: [
      {
        id: "agents",
        label: "Agents",
        get description() {
          return t("Agent 安装、账号与 CLI 配置", "Agent installation, accounts, and CLI setup");
        },
        keywords: "智能体 agent配置 codex claude acp cli",
      },
      {
        id: "models",
        get label() {
          return t("模型", "Models");
        },
        get description() {
          return t("模型供应商、API 与推理配置", "Model providers, API settings, and reasoning");
        },
        keywords: "模型配置 model provider api key",
      },
      {
        id: "roles",
        get label() {
          return t("团队角色", "Team roles");
        },
        get description() {
          return t(
            "角色身份、模型配置与团队并发设置",
            "Role identities, model settings, and team concurrency",
          );
        },
        keywords: "团队配置 role team 身份 并发 并行 调度",
      },
      {
        id: "memory",
        get label() {
          return t("会话记忆", "Chat memory");
        },
        get description() {
          return t("记忆存储、检索与压缩", "Memory storage, retrieval, and compaction");
        },
        keywords: "memory 上下文 context 聊天记忆",
      },
    ],
  },
  {
    get label() {
      return t("工具与资源", "Tools & resources");
    },
    tools: true,
    tabs: [
      {
        id: "mcp",
        get label() {
          return t("MCP 工具", "MCP tools");
        },
        get description() {
          return t("MCP 服务配置与授权", "MCP server setup and permissions");
        },
        keywords: "mcp配置 server 工具配置",
      },
      {
        id: "skill",
        label: "Skills",
        get description() {
          return t("技能配置、导入与管理", "Configure, import, and manage skills");
        },
        keywords: "skill配置 skills配置 技能",
      },
      {
        id: "rule",
        get label() {
          return t("规则", "Rules");
        },
        get description() {
          return t("项目规则与工作指引", "Project rules and instructions");
        },
        keywords: "rule rules 规则配置 instructions",
      },
      {
        id: "knowledge",
        get label() {
          return t("知识库", "Knowledge");
        },
        get description() {
          return t(
            "知识文档、来源与检索配置",
            "Knowledge documents, sources, and retrieval settings",
          );
        },
        keywords: "knowledge 文档配置",
      },
      {
        id: "plugins",
        get label() {
          return t("插件", "Plugins");
        },
        get description() {
          return t(
            "已安装插件、权限与插件配置",
            "Installed plugins, permissions, and configuration",
          );
        },
        keywords: "plugin plugins 插件配置 插件管理 扩展",
      },
    ],
  },
];
