import { officialPluginMetadata } from "@lumo/i18n/official-plugins";
import { computerReference } from "./computer-identity";
import { create } from "zustand";
import { getLocale, t } from "./i18n";
import type { GitDiff } from "./file-workbench-git";
import type { TeamChatFile } from "@lumo/protocol/team-chat";

export type ToolKind =
  | "browser"
  | "files"
  | "terminal"
  | "activity"
  | "lumo-execution"
  | "lumo-discussion"
  | "plugin"
  | "sources"
  | "side-chat"
  | "subagents"
  | "task";
export interface FileTab {
  id: string;
  path: string;
  artifactMessageId?: string;
  diff?: boolean;
  diffRunId?: string;
  gitDiff?: GitDiff;
  dirty?: boolean;
  view?: "code" | "diff" | "preview";
  reveal?: { line: number; id: string };
}

export type TeamFileSource = TeamChatFile & {
  id: string;
  readAsset: () => Promise<{ data: string }>;
  restoreFocus: () => void;
};

function gitDiffKey(diff?: GitDiff) {
  if (diff) return `${diff.repositoryId}:${"section" in diff ? diff.section : diff.target}`;
}

export interface ToolTab {
  id: string;
  kind: ToolKind;
  title: string;
  usesDefaultTitle?: boolean;
  cwd?: string;
  sessionId?: string;
  pluginId?: string;
  files?: FileTab[];
  activeFileId?: string;
  teamFile?: TeamFileSource;
  teamFileOpenedDock?: boolean;
  url?: string;
  faviconUrls?: string[];
  browserId?: string;
  revision?: number;
  shell?: boolean;
  terminalId?: string;
  attachmentId?: string;
  sourceRevision?: number;
  artifactMessageId?: string;
  artifactRevision?: number;
  textReferences?: import("./text-references").TextReference[];
  sideSessionId?: string;
  taskId?: string;
  messageId?: string;
  subagentId?: string;
}
const names: Record<ToolKind, string> = {
  browser: "新标签页",
  files: "文件查看器",
  terminal: "终端",
  activity: "执行记录",
  "lumo-execution": "执行详情",
  "lumo-discussion": "相关对话",
  plugin: "插件",
  sources: "来源",
  "side-chat": "侧边聊天",
  subagents: "子智能体",
  task: "任务详情",
};

const englishNames: Record<ToolKind, string> = {
  browser: "New tab",
  files: "File viewer",
  terminal: "Terminal",
  activity: "Activity log",
  "lumo-execution": "Execution details",
  "lumo-discussion": "Related chats",
  plugin: "Plugin",
  sources: "Sources",
  "side-chat": "Side chat",
  subagents: "Subagents",
  task: "Task details",
};

export function toolTabTitle(tab: ToolTab) {
  if (tab.usesDefaultTitle) return t(names[tab.kind], englishNames[tab.kind]);
  return tab.kind === "plugin" && tab.pluginId
    ? officialPluginMetadata(getLocale(), tab.pluginId, { name: tab.title }).name
    : tab.title;
}

export function toolPanelView(kind: ToolKind) {
  return kind === "browser" || kind === "terminal" || kind === "activity" ? kind : "files";
}

const teamChatPrefix = "team-chat/";

export function teamChatToolContext(chatKey: string) {
  return teamChatPrefix + chatKey;
}

export function teamChatKeyFromToolContext(context?: string) {
  return context?.startsWith(teamChatPrefix) ? context.slice(teamChatPrefix.length) : undefined;
}

export function isActiveSideChat(sessionId: string) {
  const { tabs, activeId } = useToolDock.getState();
  return tabs.some(
    (tab) => tab.id === activeId && tab.kind === "side-chat" && tab.sideSessionId === sessionId,
  );
}

export const useToolDock = create<{
  context: string;
  selected: Record<string, string>;
  openTeamPanels: Record<string, true>;
  setTeamPanelOpen: (context: string, open: boolean) => void;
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
  openSource: (source: Pick<ToolTab, "cwd" | "sessionId" | "attachmentId">) => ToolTab;
  openFile: (
    file: Omit<FileTab, "id" | "dirty"> & Pick<ToolTab, "cwd" | "sessionId">,
    foreground?: boolean,
  ) => void;
  selectFile: (viewerId: string, fileId: string) => void;
  markFileDirty: (viewerId: string, fileId: string, dirty: boolean) => void;
  closeFile: (viewerId: string, fileId: string) => void;
  patch: (id: string, patch: Partial<ToolTab>) => void;
  close: (id: string) => void;
}>((set, get) => ({
  context: "",
  selected: {},
  openTeamPanels: {},
  setTeamPanelOpen(context, open) {
    set((state) => {
      if (!!state.openTeamPanels[context] === open) return state;
      const openTeamPanels = { ...state.openTeamPanels };
      if (open) openTeamPanels[context] = true;
      else delete openTeamPanels[context];
      return { openTeamPanels };
    });
  },
  activateContext(context) {
    if (get().context === context) return;
    set((s) => ({
      context,
      selected: { ...s.selected, [s.context]: s.activeId },
      activeId:
        s.tabs.find((t) => t.id === s.selected[context] && t.sessionId === context)?.id ||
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
        usesDefaultTitle: options.title === undefined ? existing.usesDefaultTitle : false,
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
      usesDefaultTitle: !options.title,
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
      usesDefaultTitle: !options.title,
      revision: (previous.revision || 0) + 1,
    };
    set((state) => ({
      tabs: state.tabs.map((item) => (item.id === id ? tab : item)),
      activeId: id,
    }));
    return tab;
  },
  select(id) {
    if (get().tabs.some((t) => t.id === id && t.sessionId === get().context)) set({ activeId: id });
  },
  openSource({ cwd, sessionId, attachmentId }) {
    const state = get();
    const viewer = state.tabs.find(
      (tab) =>
        tab.sessionId === sessionId &&
        !tab.teamFile &&
        (tab.kind === "files" || tab.kind === "sources") &&
        (!cwd || !tab.cwd || tab.cwd === cwd),
    );
    const tab: ToolTab = {
      ...viewer,
      id: viewer?.id || crypto.randomUUID(),
      kind: "files",
      title: names.files,
      sessionId,
      cwd: cwd || viewer?.cwd,
      attachmentId: attachmentId || viewer?.attachmentId,
      sourceRevision: (viewer?.sourceRevision || 0) + 1,
    };
    set({
      tabs: viewer
        ? state.tabs.map((item) => (item.id === viewer.id ? tab : item))
        : [...state.tabs, tab],
      activeId: state.context === sessionId ? tab.id : state.activeId,
    });
    return tab;
  },
  openFile(
    { cwd, sessionId, path, diff, diffRunId, gitDiff, reveal, view, artifactMessageId },
    foreground = true,
  ) {
    set((state) => {
      const viewer = state.tabs.find(
        (tab) =>
          (tab.kind === "files" || tab.kind === "sources") &&
          !tab.teamFile &&
          tab.sessionId === sessionId &&
          (tab.cwd === cwd ||
            (!tab.cwd && (!!tab.sourceRevision || !!computerReference(sessionId)))),
      );
      const files = viewer?.files ?? [];
      const existing = files.find(
        (file) =>
          file.path === path &&
          file.diffRunId === diffRunId &&
          gitDiffKey(file.gitDiff) === gitDiffKey(gitDiff),
      );
      const file = existing
        ? foreground
          ? { ...existing, diff, gitDiff, reveal, view, artifactMessageId }
          : existing
        : {
            id: crypto.randomUUID(),
            path,
            diff,
            diffRunId,
            gitDiff,
            reveal,
            view,
            artifactMessageId,
          };
      const next: ToolTab = {
        ...viewer,
        id: viewer?.id ?? crypto.randomUUID(),
        kind: "files",
        title: names.files,
        cwd,
        sessionId,
        artifactMessageId:
          foreground || !viewer
            ? artifactMessageId || viewer?.artifactMessageId
            : viewer.artifactMessageId,
        artifactRevision:
          (viewer?.artifactRevision || 0) + (foreground && artifactMessageId ? 1 : 0),
        files: existing
          ? files.map((item) => (item.id === file.id ? file : item))
          : [...files, file],
        activeFileId: foreground ? file.id : (viewer?.activeFileId ?? file.id),
      };
      return {
        tabs: viewer
          ? state.tabs.map((tab) => (tab.id === viewer.id ? next : tab))
          : [...state.tabs, next],
        activeId: foreground && state.context === sessionId ? next.id : state.activeId,
      };
    });
  },
  selectFile(viewerId, fileId) {
    const viewer = get().tabs.find((tab) => tab.id === viewerId);
    if (viewer?.files?.some((file) => file.id === fileId))
      get().patch(viewerId, { activeFileId: fileId });
  },
  markFileDirty(viewerId, fileId, dirty) {
    const viewer = get().tabs.find((tab) => tab.id === viewerId);
    const files = viewer?.files;
    const file = files?.find((item) => item.id === fileId);
    if (file && !!file.dirty !== dirty)
      get().patch(viewerId, {
        files: files?.map((item) => (item.id === fileId ? { ...item, dirty } : item)),
      });
  },
  closeFile(viewerId, fileId) {
    const viewer = get().tabs.find((tab) => tab.id === viewerId);
    const files = viewer?.files;
    const index = files?.findIndex((file) => file.id === fileId) ?? -1;
    if (!files || index < 0) return;
    const remaining = files.filter((file) => file.id !== fileId);
    get().patch(viewerId, {
      files: remaining,
      activeFileId:
        viewer?.activeFileId === fileId
          ? (remaining[index] ?? remaining[index - 1])?.id
          : viewer?.activeFileId,
    });
  },
  patch(id, patch) {
    set((s) => ({
      tabs: s.tabs.map((tab) =>
        tab.id === id
          ? {
              ...tab,
              ...patch,
              id: tab.id,
              kind: tab.kind,
              usesDefaultTitle: patch.title === undefined ? tab.usesDefaultTitle : false,
            }
          : tab,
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
