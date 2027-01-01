import { computerReference } from "./computer-identity";
import { openComputerSession } from "./computer-workspace";
import { create } from "zustand";
import { shallow } from "zustand/shallow";
import { call, desktop, errorText } from "./bridge";
import { useHub } from "./store";
import { teamChatKeyFromToolContext, toolPanelView, useToolDock, type ToolTab } from "./tool-dock";
import { listen } from "@tauri-apps/api/event";
import { sessionSubagents, type Subagent } from "./subagents";
import type { TaskInboxItem } from "@lumo/protocol/task-inbox";
import { useTaskBrowser } from "./browser-navigation";

export interface TerminalResource {
  id: string;
  cwd: string;
  title: string;
  sessionId: string;
  running: boolean;
  exitSuccess?: boolean | null;
  startedAt: number;
  runId?: string;
}
export const useTerminals = create<{
  items: TerminalResource[];
  error: string;
}>(() => ({ items: [], error: "" }));
let references = 0,
  dispose: (() => void) | undefined;
export function watchTerminals() {
  references++;
  if (references === 1 && desktop) {
    let active = true,
      inFlight = false,
      dirty = false;
    const refresh = async () => {
      if (!active) return;
      if (inFlight) {
        dirty = true;
        return;
      }
      inFlight = true;
      try {
        const items = await call<TerminalResource[]>("terminal_list");
        if (active) {
          const previousItems = useTerminals.getState().items;
          const unchanged =
            previousItems.length === items.length &&
            items.every((item, index) => shallow(item, previousItems[index]));
          if (!unchanged || useTerminals.getState().error)
            useTerminals.setState({ items, error: "" });
          const dock = useToolDock.getState(),
            previous = dock.activeId;
          for (const item of items.filter((t) => t.runId && t.running)) {
            if (!useToolDock.getState().tabs.some((t) => (t.terminalId || t.id) === item.id))
              dock.open("terminal", {
                terminalId: item.id,
                sessionId: item.sessionId,
                cwd: item.cwd,
                title: item.title,
                shell: true,
              });
          }
          if (previous && useToolDock.getState().activeId !== previous) dock.select(previous);
        }
      } catch (error) {
        if (active) useTerminals.setState({ error: errorText(error) });
      } finally {
        inFlight = false;
        if (dirty) {
          dirty = false;
          void refresh();
        }
      }
    };
    const off = listen("terminal-state", () => void refresh());
    void off
      .catch((error) => {
        if (active) useTerminals.setState({ error: errorText(error) });
      })
      .then(refresh);
    const refreshVisible = () => {
      if (!document.hidden) void refresh();
    };
    window.addEventListener("focus", refreshVisible);
    const timer = setInterval(refreshVisible, 30000);
    dispose = () => {
      active = false;
      clearInterval(timer);
      window.removeEventListener("focus", refreshVisible);
      void off.then(
        (fn) => fn(),
        () => {},
      );
    };
  }
  return () => {
    if (--references === 0) {
      dispose?.();
      dispose = undefined;
    }
  };
}
export function restoreToolTab(tab: ToolTab) {
  const hub = useHub.getState();
  const dock = useToolDock.getState();
  if (tab.sessionId && teamChatKeyFromToolContext(tab.sessionId)) {
    if (tab.sessionId === dock.context) {
      dock.select(tab.id);
      dock.setTeamPanelOpen(tab.sessionId, true);
    }
    return;
  }
  const taskPage =
    hub.page === "inbox" &&
    tab.kind === "browser" &&
    useTaskBrowser.getState().sessionId === tab.sessionId;
  dock.select(tab.id);
  hub.update({
    tool: toolPanelView(tab.kind),
    pluginId: tab.pluginId || "",
    pluginSurface: tab.kind === "plugin" ? "tool" : "",
    page: taskPage ? "inbox" : "workbench",
  });
}

export function openLumoMessageTool(
  kind: "lumo-discussion" | "lumo-execution",
  sessionId: string,
  messageId: string,
) {
  const dock = useToolDock.getState();
  const existing = dock.tabs.find((tab) => tab.kind === kind && tab.sessionId === sessionId);
  dock.activateContext(sessionId);
  restoreToolTab(dock.open(kind, { sessionId, messageId }, existing?.id));
}

export function openLiveTerminal(terminal: TerminalResource) {
  const dock = useToolDock.getState();
  const existing = dock.tabs.find(
    (tab) => tab.kind === "terminal" && (tab.terminalId || tab.id) === terminal.id,
  );
  const tab =
    existing ||
    dock.open("terminal", {
      terminalId: terminal.id,
      cwd: terminal.cwd,
      sessionId: terminal.sessionId,
      title: terminal.title,
      shell: true,
    });
  restoreToolTab(tab);
}
export function openSources(sessionId: string, attachmentId?: string) {
  const dock = useToolDock.getState();
  const hub = useHub.getState();
  const session = hub.sessions.find((item) => item.id === sessionId);
  const cwd =
    session?.directory || hub.workspaces.find((item) => item.id === session?.workspaceId)?.path;
  const remote = computerReference(sessionId);
  if (remote) {
    openComputerSession(remote.deviceId, remote.id);
    dock.activateContext(sessionId);
  }
  const tab = dock.openSource({ sessionId, cwd, attachmentId });
  restoreToolTab(tab);
}
export function openConversationTask(sessionId: string, task: Pick<TaskInboxItem, "id" | "title">) {
  const hub = useHub.getState();
  const session = hub.sessions.find((item) => item.id === sessionId && !item.archivedAt);
  if (!session) return;
  const dock = useToolDock.getState();
  dock.activateContext(sessionId);
  const tab = dock.open(
    "task",
    { sessionId, taskId: task.id, title: task.title },
    dock.tabs.find(
      (tab) => tab.kind === "task" && tab.sessionId === sessionId && tab.taskId === task.id,
    )?.id,
  );
  if (hub.activeSession !== sessionId)
    hub.update({ activeSession: sessionId, activeWorkspace: session.workspaceId });
  restoreToolTab(tab);
}
export function openSubagents(
  sessionId: string,
  detected?: ReadonlyArray<Pick<Subagent, "id" | "state">>,
) {
  const hub = useHub.getState();
  const session = hub.sessions.find((s) => s.id === sessionId);
  if (!session || sessionId !== hub.activeSession) return;
  const agents = detected ?? sessionSubagents(session);
  if (!agents.length) return;
  const dock = useToolDock.getState();
  const existing = dock.tabs.find((t) => t.kind === "subagents" && t.sessionId === sessionId);
  const agent =
    agents.find(({ id }) => id === existing?.subagentId) ||
    agents.find(({ state }) => state === "running") ||
    agents[0];
  const tab = dock.open("subagents", { sessionId, subagentId: agent.id }, existing?.id);
  restoreToolTab(tab);
}
export function mirrorTabs(
  tabs: ToolTab[],
  sessionId: string,
  activeId: string,
  terminals: TerminalResource[] = useTerminals.getState().items,
) {
  const eligible = tabs.filter(
    (tab) =>
      tab.sessionId === sessionId &&
      ((tab.kind === "browser" && !!tab.url) ||
        (tab.kind === "terminal" &&
          tab.shell &&
          terminals.some((t) => t.id === (tab.terminalId || tab.id) && t.running)) ||
        tab.kind === "plugin"),
  );
  // Keep the current tool first; bound the number of native surfaces on small displays.
  return eligible.filter((t) => t.id === activeId);
}
