import { officialPluginMetadata } from "@lumo/i18n/official-plugins";
import { getLocale, t } from "./i18n";
import { createResourceScopeLookup } from "./resource-scope";
import type { NavigationSession } from "./navigation-sessions";
import { pluginContributions, resolvePluginSurface } from "./plugin-surfaces";
import { settingsGroups, type SettingsTarget } from "./settings-navigation";
import type { Plugin, Resource, ScheduledTask, Workspace } from "./types";

export const searchCategories = [
  {
    id: "all",
    get label() {
      return t("全部", "All");
    },
  },
  {
    id: "session",
    get label() {
      return t("会话", "Chats");
    },
  },
  {
    id: "feature",
    get label() {
      return t("功能", "Features");
    },
  },
  {
    id: "plugin",
    get label() {
      return t("插件", "Plugins");
    },
  },
  {
    id: "resource",
    get label() {
      return t("资源", "Resources");
    },
  },
  {
    id: "schedule",
    get label() {
      return t("定时任务", "Schedules");
    },
  },
] as const;
export type SearchCategory = (typeof searchCategories)[number]["id"];
export type SearchTarget =
  | { kind: "session"; id: string }
  | { kind: "settings"; target: SettingsTarget }
  | { kind: "plugin"; id: string }
  | { kind: "schedule"; id?: string }
  | { kind: "inbox"; id?: string }
  | { kind: "tool"; tool: "browser" | "files" | "terminal" | "activity" | "changes" }
  | { kind: "new-chat" };
export type SearchEntry = {
  id: string;
  title: string;
  description: string;
  keywords?: string;
  category: Exclude<SearchCategory, "all">;
  target: SearchTarget;
};

export function clientSearchEntries({
  libraryRoot = "",
  plugins,
  resources,
  schedules,
  workspaces,
}: {
  libraryRoot?: string;
  plugins: Plugin[];
  resources: Resource[];
  schedules?: ScheduledTask[];
  workspaces: Workspace[];
}): SearchEntry[] {
  const entries: SearchEntry[] = settingsGroups.flatMap((group) =>
    group.tabs.map((tab) => ({
      id: `settings:${tab.id}`,
      title: tab.label,
      description: `${group.label} · ${tab.description}`,
      keywords: `${tab.keywords} 配置 设置 configuration settings`,
      category: "feature",
      target: { kind: "settings", target: { tab: tab.id } },
    })),
  );
  entries.push(
    {
      id: "task-inbox",
      title: t("任务收件箱", "Task inbox"),
      description: t("审阅、补充和执行待处理任务", "Review, update, and run pending tasks"),
      keywords: "等待队列 待办 inbox queue 提案",
      category: "feature",
      target: { kind: "inbox" },
    },
    {
      id: "new-chat",
      title: t("新建会话", "New chat"),
      description: t("开始新的聊天", "Start a new chat"),
      keywords: "新聊天 new chat",
      category: "feature",
      target: { kind: "new-chat" },
    },
    {
      id: "schedules",
      title: t("定时任务", "Schedules"),
      description: t("查看与管理自动执行的任务", "View and manage scheduled tasks"),
      keywords: "自动化 schedule cron 计划任务",
      category: "feature",
      target: { kind: "schedule" },
    },
    {
      id: "marketplace",
      title: t("插件市场", "Plugin marketplace"),
      description: t("发现和安装客户端插件", "Find and install desktop plugins"),
      keywords: "plugin marketplace 扩展 商店",
      category: "feature",
      target: { kind: "settings", target: { tab: "plugins", view: "market" } },
    },
    {
      id: "import",
      title: t("从 Agent 导入", "Import from Agent"),
      description: t("导入 MCP、Skills 与规则", "Import MCP servers, skills, and rules"),
      keywords: "import 配置 迁移",
      category: "feature",
      target: { kind: "settings", target: { tab: "import" } },
    },
  );
  for (const [tool, title, keywords] of [
    ["browser", t("内置浏览器", "Browser"), "browser 网页 网站"],
    ["files", t("文件查看器", "File viewer"), "file 编辑器 文件搜索"],
    ["terminal", t("终端", "Terminal"), "terminal shell 命令行"],
    ["activity", t("执行记录", "Activity log"), "activity 日志 工具调用"],
    ["changes", t("文件变更", "File changes"), "diff changes 修改"],
  ] as const)
    entries.push({
      id: `tool:${tool}`,
      title,
      description: t("在工作台中打开", "Open in the workbench"),
      keywords,
      category: "feature",
      target: { kind: "tool", tool },
    });
  for (const plugin of plugins) {
    const contribution = pluginContributions(plugin);
    const opens = !!resolvePluginSurface(plugin, "sidebar");
    const metadata = officialPluginMetadata(getLocale(), plugin.id, plugin.manifest);
    entries.push({
      id: `plugin:${plugin.id}`,
      title: metadata.name,
      description: `${!plugin.enabled ? t("已停用 · 配置插件", "Disabled · Configure plugin") : opens ? t("打开插件", "Open plugin") : t("配置插件", "Configure plugin")} · ${metadata.description || plugin.id}`,
      keywords: `${plugin.id} ${plugin.manifest.name} ${contribution?.sidebar?.label || ""} ${contribution?.tool?.label || ""} 插件 plugin`,
      category: "plugin",
      target: { kind: "plugin", id: plugin.id },
    });
  }
  const resourceScope = createResourceScopeLookup(libraryRoot, workspaces);
  for (const resource of resources) {
    if (resource.kind === "map") continue;
    const label = {
      skill: "Skill",
      mcp: "MCP",
      rule: t("规则", "Rule"),
      knowledge: t("知识库", "Knowledge"),
    }[resource.kind];
    const scope = resourceScope(resource);
    const workspace =
      scope.workspace?.name ??
      (scope.kind === "global" ? t("全局", "Global") : t("未关联项目", "No linked project"));
    entries.push({
      id: `resource:${resource.id}`,
      title: resource.name,
      description: `${label} · ${workspace}${resource.enabled ? "" : t(" · 已停用", " \u00b7 Disabled")}`,
      keywords: `${label} ${resource.path} 配置`,
      category: "resource",
      target: { kind: "settings", target: { tab: resource.kind, itemId: resource.id } },
    });
  }
  for (const task of schedules || [])
    entries.push({
      id: `schedule:${task.id}`,
      title: task.name,
      description: `${task.enabled ? t("已启用", "Enabled") : t("已暂停", "Paused")} · ${task.prompt.replace(/\s+/g, " ").slice(0, 120)}`,
      keywords: task.prompt,
      category: "schedule",
      target: { kind: "schedule", id: task.id },
    });
  return entries;
}

export function sessionSearchEntry(
  session: NavigationSession,
  workspaces: Workspace[],
): SearchEntry {
  return {
    id: `session:${session.id}`,
    title: session.name,
    description: `${session.mode === "team" ? t("团队会话", "Team chat") : t("会话", "Chat")} · ${workspaces.find((item) => item.id === session.workspaceId)?.name || t("未关联项目", "No linked project")}`,
    category: "session",
    target: { kind: "session", id: session.id },
  };
}

const normalized = (text: string) => text.normalize("NFKC").toLocaleLowerCase().trim();
export function searchClientEntries(entries: SearchEntry[], query: string): SearchEntry[] {
  const term = normalized(query),
    tokens = term.split(/\s+/);
  if (!term) return entries;
  return entries
    .map((entry) => {
      const title = normalized(entry.title),
        text = normalized(`${entry.title} ${entry.description} ${entry.keywords || ""}`);
      return {
        entry,
        rank: !tokens.every((token) => text.includes(token))
          ? -1
          : title === term
            ? 0
            : title.startsWith(term)
              ? 1
              : title.includes(term)
                ? 2
                : 3,
      };
    })
    .filter((item) => item.rank >= 0)
    .sort((a, b) => a.rank - b.rank)
    .map((item) => item.entry);
}
