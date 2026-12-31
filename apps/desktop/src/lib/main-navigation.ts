import { officialPluginMetadata } from "@lumo/i18n/official-plugins";
import { Clock3, Home, Inbox, SlidersHorizontal, UsersRound } from "lucide-react";
import { create } from "zustand";
import { useShallow } from "zustand/react/shallow";
import { desktop } from "./bridge";
import { t, useLocale } from "./i18n";
import { pluginContributions } from "./plugin-surfaces";
import { manualOrder, moveVisibleIds } from "./sidebar-order";
import { useHub } from "./store";
import { useTeamCollaboration } from "./team-collaboration";

const storageKey = "lumo:main-navigation-order";

function loadOrder(): string[] {
  try {
    const stored: unknown = JSON.parse(localStorage.getItem(storageKey) || "[]");
    return Array.isArray(stored)
      ? [...new Set(stored.filter((id): id is string => typeof id === "string"))]
      : [];
  } catch {
    return [];
  }
}

const useNavigationOrder = create<{
  order: string[];
  save: (order: string[]) => void;
}>((set) => ({
  order: loadOrder(),
  save(order) {
    localStorage.setItem(storageKey, JSON.stringify(order));
    set({ order });
  },
}));

export function useMainNavigation() {
  const locale = useLocale();
  const localTeamsEnabled = useTeamCollaboration((state) => state.snapshot.enabled);
  const plugins = useHub(useShallow((state) => state.plugins));
  const order = useNavigationOrder((state) => state.order);
  const entries = [
    { id: "workbench", page: "workbench", label: t("会话", "Chats"), icon: Home },
    { id: "schedules", page: "schedules", label: t("定时任务", "Schedules"), icon: Clock3 },
    { id: "inbox", page: "inbox", label: t("任务", "Tasks"), icon: Inbox },
    {
      id: "teams",
      page: "teams",
      label: t("团队管理", "Team management"),
      icon: UsersRound,
      hidden: !desktop || !localTeamsEnabled,
    },
    { id: "tools", page: "tools", label: t("工具配置", "Tools setup"), icon: SlidersHorizontal },
  ] as const;
  const sidebarPlugins = plugins.flatMap((plugin) => {
    const sidebar = pluginContributions(plugin)?.sidebar;
    if (!sidebar || !plugin.manifest.panel) return [];
    return [
      {
        id: `plugin:${plugin.id}`,
        page: "plugin" as const,
        plugin,
        label: officialPluginMetadata(locale, plugin.id, { name: sidebar.label }).name,
        hidden: !plugin.enabled,
      },
    ];
  });
  const ordered = manualOrder([...entries, ...sidebarPlugins], (entry) => entry.id, order);
  const visible = ordered.filter((entry) => !("hidden" in entry) || !entry.hidden);
  return {
    entries: visible,
    move(source: string, target: string) {
      const visibleIds = visible.map((entry) => entry.id);
      const from = visibleIds.indexOf(source);
      const to = visibleIds.indexOf(target);
      const ids = [...new Set([...order, ...ordered.map((entry) => entry.id)])];
      const next = moveVisibleIds(ids, visibleIds, from, to);
      if (next !== ids) useNavigationOrder.getState().save(next);
    },
  };
}
