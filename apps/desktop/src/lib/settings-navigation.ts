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
    label: "应用",
    tabs: [
      {
        id: "general",
        label: "通用",
        description: "外观、主题、字体、资源目录与桌面宠物",
        keywords: "设置 settings appearance theme 字号 深色 浅色 Lumo",
      },
      {
        id: "notifications",
        label: "消息通知",
        description: "通知渠道与消息提醒",
        keywords: "通知配置 webhook notification",
      },
      {
        id: "updates",
        label: "应用更新",
        description: "检查客户端版本与更新",
        keywords: "升级 update version",
      },
      {
        id: "storage",
        label: "存储空间",
        description: "查看本机占用、定位会话与任务、清理过期数据",
        keywords: "磁盘 硬盘 缓存 清理 附件 存储 storage disk cache",
      },
      {
        id: "archive",
        label: "归档会话",
        description: "查看和恢复已归档的会话",
        keywords: "归档聊天 archive",
      },
      {
        id: "shares",
        label: "分享管理",
        description: "查看分享链接、调整到期时间或删除分享",
        keywords: "会话分享 分享链接 到期 share link",
      },
      {
        id: "remote",
        label: "设备与协作",
        description: "远程电脑、设备连接与外部任务接口",
        keywords: "remote device 远程连接 多电脑 外部接口 自定义任务 HTTP OAuth",
      },
      {
        id: "lumo",
        label: "Lumo 管家",
        description: "管家模型、协作角色与派发方式",
        keywords: "lumo 管家 调度 执行 设置",
      },
      {
        id: "shortcuts",
        label: "键盘快捷键",
        description: "查看命令并自定义快捷键",
        keywords: "快捷键 键位 按键 keyboard shortcut keybinding",
      },
    ],
  },
  {
    label: "Agent 与协作",
    tabs: [
      {
        id: "agents",
        label: "Agents",
        description: "Agent 安装、账号与 CLI 配置",
        keywords: "智能体 agent配置 codex claude acp cli",
      },
      {
        id: "models",
        label: "模型",
        description: "模型供应商、API 与推理配置",
        keywords: "模型配置 model provider api key",
      },
      {
        id: "roles",
        label: "团队角色",
        description: "角色身份、模型配置与团队并发设置",
        keywords: "团队配置 role team 身份 并发 并行 调度",
      },
      {
        id: "memory",
        label: "会话记忆",
        description: "记忆存储、检索与压缩",
        keywords: "memory 上下文 context 聊天记忆",
      },
    ],
  },
  {
    label: "工具与资源",
    tools: true,
    tabs: [
      {
        id: "mcp",
        label: "MCP 工具",
        description: "MCP 服务配置与授权",
        keywords: "mcp配置 server 工具配置",
      },
      {
        id: "skill",
        label: "Skills",
        description: "技能配置、导入与管理",
        keywords: "skill配置 skills配置 技能",
      },
      {
        id: "rule",
        label: "规则",
        description: "项目规则与工作指引",
        keywords: "rule rules 规则配置 instructions",
      },
      {
        id: "knowledge",
        label: "知识库",
        description: "知识文档、来源与检索配置",
        keywords: "knowledge 文档配置",
      },
      {
        id: "plugins",
        label: "插件",
        description: "已安装插件、权限与插件配置",
        keywords: "plugin plugins 插件配置 插件管理 扩展",
      },
    ],
  },
];
