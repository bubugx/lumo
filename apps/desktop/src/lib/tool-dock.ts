import { create } from "zustand";

export type ToolKind =
  | "browser"
  | "files"
  | "terminal"
  | "activity"
  | "plugin"
  | "sources"
  | "forge"
  | "side-chat";
export interface ToolTab {
  id: string;
  kind: ToolKind;
  title: string;
  cwd?: string;
  sessionId?: string;
  pluginId?: string;
  path?: string;
  diff?: boolean;
  url?: string;
  browserId?: string;
  revision?: number;
  dirty?: boolean;
  shell?: boolean;
  terminalId?: string;
  attachmentId?: string;
  textReferences?: import("./text-references").TextReference[];
  sideSessionId?: string;
}
const names: Record<ToolKind, string> = {
  browser: "新标签页",
  files: "文件与变更",
  terminal: "终端",
  activity: "执行记录",
  plugin: "插件",
  sources: "来源",
  forge: "代码托管",
  "side-chat": "侧边聊天",
};
export const useToolDock = create<{
  context: string;
  selected: Record<string, string>;
  activateContext: (sessionId: string) => void;
  tabs: ToolTab[];
  activeId: string;
  open: (
    kind: ToolKind,
    options?: Partial<Omit<ToolTab, "id" | "kind">>,
    reuse?: string,
    activate?: boolean,
  ) => ToolTab;
  replace: (
    id: string,
    kind: ToolKind,
    options?: Partial<Omit<ToolTab, "id" | "kind">>,
  ) => ToolTab | undefined;
  select: (id: string) => void;
  patch: (id: string, patch: Partial<ToolTab>) => void;
  close: (id: string) => void;
}>((set, get) => ({
  context: "",
  selected: {},
  activateContext(context) {
    if (get().context === context) return;
    set((s) => ({
      context,
      selected: { ...s.selected, [s.context]: s.activeId },
      activeId:
        s.tabs.find(
          (t) => t.id === s.selected[context] && t.sessionId === context,
        )?.id ||
        s.tabs.find((t) => t.sessionId === context)?.id ||
        "",
    }));
  },
  tabs: [],
  activeId: "",
  open(kind, options = {}, reuse, activate = true) {
    options = { sessionId: get().context, ...options };
    const existing = reuse ? get().tabs.find((t) => t.id === reuse) : undefined;
    if (existing) {
      const next = {
        ...existing,
        ...options,
        revision: (existing.revision || 0) + 1,
      };
      set((s) => ({
        tabs: s.tabs.map((t) => (t.id === existing.id ? next : t)),
        activeId: activate && next.sessionId === s.context ? existing.id : s.activeId,
      }));
      return next;
    }
    const tab: ToolTab = {
      ...options,
      id: crypto.randomUUID(),
      kind,
      title: options.title || names[kind],
      revision: 1,
    };
    set((s) => ({
      tabs: [...s.tabs, tab],
      activeId: activate && tab.sessionId === s.context ? tab.id : s.activeId,
    }));
    return tab;
  },
  replace(id, kind, options = {}) {
    const previous = get().tabs.find((tab) => tab.id === id);
    if (!previous) return;
    // A launcher changes this slot's tool, so browser/file state must not leak
    // into the replacement. Other tabs keep their identities and resources.
    const tab: ToolTab = {
      sessionId: get().context,
      ...options,
      id,
      kind,
      title: options.title || names[kind],
      revision: (previous.revision || 0) + 1,
    };
    set((state) => ({
      tabs: state.tabs.map((item) => (item.id === id ? tab : item)),
      activeId: id,
    }));
    return tab;
  },
  select(id) {
    if (get().tabs.some((t) => t.id === id && t.sessionId === get().context))
      set({ activeId: id });
  },
  patch(id, patch) {
    set((s) => ({
      tabs: s.tabs.map((t) =>
        t.id === id ? { ...t, ...patch, id: t.id, kind: t.kind } : t,
      ),
    }));
  },
  close(id) {
    set((s) => {
      const i = s.tabs.findIndex((t) => t.id === id);
      if (i < 0) return s;
      const tabs = s.tabs.filter((t) => t.id !== id);
      return {
        tabs,
        activeId:
          s.activeId === id
            ? tabs.filter((t) => t.sessionId === s.context).at(-1)?.id || ""
            : s.activeId,
      };
    });
  },
}));
