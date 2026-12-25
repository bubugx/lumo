import { createResourceScopeLookup } from "./resource-scope";
import type { NavigationSession } from "./navigation-sessions";
import { pluginContributions, resolvePluginSurface } from "./plugin-surfaces";
import { settingsGroups, type SettingsTarget } from "./settings-navigation";
import type { Plugin, Resource, ScheduledTask, Workspace } from "./types";

export const searchCategories = [
  { id: "all", label: "全部" },
  { id: "session", label: "会话" },
  { id: "feature", label: "功能" },
  { id: "plugin", label: "插件" },
  { id: "resource", label: "资源" },
  { id: "schedule", label: "定时任务" },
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
      keywords: `${tab.keywords} 配置 设置`,
      category: "feature",
      target: { kind: "settings", target: { tab: tab.id } },
    })),
  );
  entries.push(
    {
      id: "task-inbox",
      title: "任务收件箱",
      description: "审阅、补充和执行待处理任务",
      keywords: "等待队列 待办 inbox queue 提案",
      category: "feature",
      target: { kind: "inbox" },
    },
    {
      id: "new-chat",
      title: "新建会话",
      description: "开始新的聊天",
      keywords: "新聊天 new chat",
      category: "feature",
      target: { kind: "new-chat" },
    },
    {
      id: "schedules",
      title: "定时任务",
      description: "查看与管理自动执行的任务",
      keywords: "自动化 schedule cron 计划任务",
      category: "feature",
      target: { kind: "schedule" },
    },
    {
      id: "marketplace",
      title: "插件市场",
      description: "发现和安装客户端插件",
      keywords: "plugin marketplace 扩展 商店",
      category: "feature",
      target: { kind: "settings", target: { tab: "plugins", view: "market" } },
    },
    {
      id: "import",
      title: "从 Agent 导入",
      description: "导入 MCP、Skills 与规则",
      keywords: "import 配置 迁移",
      category: "feature",
      target: { kind: "settings", target: { tab: "import" } },
    },
  );
  for (const [tool, title, keywords] of [
    ["browser", "内置浏览器", "browser 网页 网站"],
    ["files", "文件查看器", "file 编辑器 文件搜索"],
    ["terminal", "终端", "terminal shell 命令行"],
    ["activity", "执行记录", "activity 日志 工具调用"],
    ["changes", "文件变更", "diff changes 修改"],
  ] as const)
    entries.push({
      id: `tool:${tool}`,
      title,
      description: "在工作台中打开",
      keywords,
      category: "feature",
      target: { kind: "tool", tool },
    });
  for (const plugin of plugins) {
    const contribution = pluginContributions(plugin);
    const opens = !!resolvePluginSurface(plugin, "sidebar");
    entries.push({
      id: `plugin:${plugin.id}`,
      title: plugin.manifest.name,
      description: `${!plugin.enabled ? "已停用 · 配置插件" : opens ? "打开插件" : "配置插件"} · ${plugin.manifest.description || plugin.id}`,
      keywords: `${plugin.id} ${contribution?.sidebar?.label || ""} ${contribution?.tool?.label || ""} 插件 plugin`,
      category: "plugin",
      target: { kind: "plugin", id: plugin.id },
    });
  }
  const resourceScope = createResourceScopeLookup(libraryRoot, workspaces);
  for (const resource of resources) {
    if (resource.kind === "map") continue;
    const label = { skill: "Skill", mcp: "MCP", rule: "规则", knowledge: "知识库" }[resource.kind];
    const scope = resourceScope(resource);
    const workspace = scope.workspace?.name ?? (scope.kind === "global" ? "全局" : "未关联项目");
    entries.push({
      id: `resource:${resource.id}`,
      title: resource.name,
      description: `${label} · ${workspace}${resource.enabled ? "" : " · 已停用"}`,
      keywords: `${label} ${resource.path} 配置`,
      category: "resource",
      target: { kind: "settings", target: { tab: resource.kind, itemId: resource.id } },
    });
  }
  for (const task of schedules || [])
    entries.push({
      id: `schedule:${task.id}`,
      title: task.name,
      description: `${task.enabled ? "已启用" : "已暂停"} · ${task.prompt.replace(/\s+/g, " ").slice(0, 120)}`,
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
    description: `${session.mode === "team" ? "团队会话" : "会话"} · ${workspaces.find((item) => item.id === session.workspaceId)?.name || "未关联项目"}`,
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
