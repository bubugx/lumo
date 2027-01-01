import { officialPluginMetadata } from "@lumo/i18n/official-plugins";
import { t as translate, useLocale } from "../lib/i18n";
import { type ReactNode } from "react";
import { computerReference } from "../lib/computer-identity";
import { computerRequest } from "../lib/computer-workspace";
import { ConversationSourceScope } from "../lib/conversation-source";
import { ConversationSessionScope } from "../lib/conversation-scope";
import { useComputerSessionSource } from "../lib/computer-session-source";
import { ToolIconButton } from "./Tooltip";
import { SideChat } from "./SideChat";
import { LumoExecutionDetails } from "./Message";
import { LumoDiscussionPanel } from "./MessageHistory";
import { SubagentsPanel } from "./Subagents";
import { pluginContributions } from "../lib/plugin-surfaces";
import { lazyView } from "./lazy-view";
import { Button as UiButton } from "@lumo/ui";
import { TerminalWorkspace } from "./TerminalWorkspace";
export { TerminalPane } from "./TerminalPane";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Browser } from "./Browser";
import { ToolSurface } from "./ToolSurface";
import {
  Folder,
  Globe,
  Terminal,
  X,
  File,
  Plus,
  Maximize2,
  Minimize2,
  PanelRightClose,
  Bot,
  ListTodo,
  MessagesSquare,
  SquareTerminal,
} from "lucide-react";
import { desktop, errorText } from "../lib/bridge";
import { useHub, currentDirectory } from "../lib/store";
import {
  teamChatKeyFromToolContext,
  toolPanelView,
  toolTabTitle,
  useToolDock,
  type TeamFileSource,
  type ToolKind,
  type ToolTab,
} from "../lib/tool-dock";
import { PluginIcon } from "./PluginIcon";
const PluginHost = lazyView(() => import("./PluginHost").then((m) => ({ default: m.PluginHost })));
const FileWorkbench = lazyView(() =>
  import("./FileWorkbench").then((m) => ({ default: m.FileWorkbench })),
);
const TaskInboxPanel = lazyView(() =>
  import("./TaskInbox").then((m) => ({ default: m.TaskInboxPanel })),
);
import { mirrorTabs, restoreToolTab, useTerminals } from "../lib/tool-resources";
import { ToolHistory } from "./ToolHistory";
import { useToolRequest } from "../lib/tool-navigation";
import { initialFileView, useFileRequest } from "../lib/file-preview";

function BrowserTabIcon({ urls }: { urls?: string[] }) {
  const [index, setIndex] = useState(0);
  const [loaded, setLoaded] = useState(false);
  const url = urls?.[index];
  return (
    <>
      {!loaded && <Globe size={14} aria-hidden />}
      {url && (
        <img
          key={url}
          className="dock-tab-favicon"
          src={url}
          alt=""
          width={14}
          height={14}
          hidden={!loaded}
          draggable={false}
          referrerPolicy="no-referrer"
          onLoad={() => setLoaded(true)}
          onError={() => {
            setLoaded(false);
            setIndex((index) => index + 1);
          }}
        />
      )}
    </>
  );
}

function syncToolTab(tab?: ToolTab) {
  const dock = useToolDock.getState();
  const context = tab?.sessionId ?? dock.context;
  if (teamChatKeyFromToolContext(context)) {
    dock.setTeamPanelOpen(context, !!tab);
    return;
  }
  useHub.getState().update({
    tool: tab ? toolPanelView(tab.kind) : null,
    pluginId: tab?.pluginId || "",
    pluginSurface: tab?.kind === "plugin" ? "tool" : "",
  });
}

function closeToolTab(tab?: ToolTab) {
  if (
    tab?.files?.some((file) => file.dirty) &&
    !window.confirm(
      translate(
        "有未保存的文件，确定关闭文件查看器？",
        "There are unsaved files. Are you sure you want to close the file viewer?",
      ),
    )
  )
    return;
  const dock = useToolDock.getState();
  const active = tab?.id === dock.activeId;
  if (tab) dock.close(tab.id);
  const current = useToolDock.getState();
  syncToolTab(
    tab && !(active && tab.teamFileOpenedDock)
      ? current.tabs.find((next) => next.id === current.activeId)
      : undefined,
  );
  if (active && tab?.teamFile) requestAnimationFrame(tab.teamFile.restoreFocus);
}

export function openTeamFilePreview(sessionId: string, file: TeamFileSource) {
  const dock = useToolDock.getState();
  if (dock.context !== sessionId) return;
  const viewer = dock.tabs.find((tab) => tab.sessionId === sessionId && tab.teamFile);
  const teamFileOpenedDock =
    !dock.openTeamPanels[sessionId] || (viewer?.id === dock.activeId && viewer.teamFileOpenedDock);
  syncToolTab(dock.open("files", { sessionId, teamFile: file, teamFileOpenedDock }, viewer?.id));
}

export function closeActiveTool(sessionId: string) {
  const dock = useToolDock.getState();
  closeToolTab(dock.tabs.find((tab) => tab.id === dock.activeId && tab.sessionId === sessionId));
}

export function ToolPanel({
  sessionId: requestedSessionId,
  visible: panelVisible = true,
  floating = false,
  dockWidth,
  viewportHeight,
  maximized,
  onToggleMaximize,
  onCollapse,
}: {
  sessionId?: string;
  visible?: boolean;
  floating?: boolean;
  dockWidth: number;
  viewportHeight: number;
  maximized: boolean;
  onToggleMaximize?: () => void;
  onCollapse: () => void;
}) {
  const locale = useLocale();
  const tool = useHub((s) => s.tool),
    page = useHub((s) => s.page),
    localSessionId = useHub((s) => s.activeSession),
    workspace = useHub((s) => s.activeWorkspace);
  const sessionId = requestedSessionId ?? localSessionId;
  const teamChat = !!teamChatKeyFromToolContext(sessionId);
  const remote = computerReference(sessionId);
  const pluginId = useHub((s) => s.pluginId),
    pluginSurface = useHub((s) => s.pluginSurface),
    plugins = useHub((s) => s.plugins);
  const { tabs: allTabs, activeId, openTeamPanels } = useToolDock();
  const tabs = allTabs.filter((tab) => tab.sessionId === sessionId);
  const terminals = useTerminals((s) => s.items);
  useLayoutEffect(() => {
    const dock = useToolDock.getState();
    if (dock.context === sessionId) return;
    dock.activateContext(sessionId);
    if (teamChat) return;
    let active = useToolDock
      .getState()
      .tabs.find((tab) => tab.id === useToolDock.getState().activeId);
    const hub = useHub.getState();
    if (!active) {
      const requested =
        hub.tool &&
        hub.pluginSurface === "tool" &&
        hub.plugins.find((p) => p.id === hub.pluginId && p.enabled && pluginContributions(p)?.tool);
      active = requested
        ? dock.open("plugin", {
            sessionId,
            pluginId: requested.id,
            title: pluginContributions(requested)!.tool!.label,
          })
        : dock.open(remote ? "files" : "browser", { sessionId });
    }
    if (hub.tool)
      hub.update({
        tool: toolPanelView(active.kind),
        pluginId: active.pluginId || "",
        pluginSurface: active.kind === "plugin" ? "tool" : "",
      });
  }, [sessionId]);
  useLayoutEffect(() => {
    if (teamChat && openTeamPanels[sessionId] && !tabs.length)
      useToolDock.getState().open("browser", { sessionId });
  }, [sessionId, teamChat, openTeamPanels, tabs.length]);
  const mirrors = mirrorTabs(tabs, sessionId, activeId, terminals);
  const surfaceSize = useMemo(() => {
    const style = getComputedStyle(document.documentElement);
    const size = (property: string) => parseFloat(style.getPropertyValue(property));
    return {
      width: Math.max(1, dockWidth - size("--tool-dock-border") - size("--tool-dock-padding")),
      height: Math.max(1, viewportHeight - size("--tool-dock-header-height")),
    };
  }, [dockWidth, viewportHeight]);
  const [cwd, setCwd] = useState("");
  const [directoryReady, setDirectoryReady] = useState(false);
  const [directorySessionId, setDirectorySessionId] = useState("");
  const appliedFileRequests = useRef(new Map<string, number>());
  const [error, setError] = useState("");
  const request = useToolRequest(),
    files = useFileRequest();
  const pluginTools = plugins.filter(
    (p) => p.enabled && pluginContributions(p)?.tool && p.manifest.panel,
  );
  useEffect(() => {
    setCwd("");
    setDirectoryReady(false);
    if (teamChat) return;
    let live = true;
    void (
      remote
        ? computerRequest<string>(remote.deviceId, "desktop_workspace", {
            sessionId: remote.id,
            command: "directory",
            args: {},
          })
        : currentDirectory()
    )
      .then((path) => {
        if (live) {
          setCwd(path);
          setDirectorySessionId(sessionId);
          setDirectoryReady(true);
          setError("");
        }
      })
      .catch((e) => {
        if (live) {
          setError(errorText(e));
          setDirectorySessionId(sessionId);
          setDirectoryReady(true);
        }
      });
    return () => {
      live = false;
    };
  }, [sessionId, teamChat, workspace]);
  const add = (kind: ToolKind, extra: Partial<ToolTab> = {}) => {
    const tab = useToolDock.getState().open(kind, { cwd, sessionId, ...extra });
    syncToolTab(tab);
    return tab;
  };
  const launch = (id: string, kind: ToolKind, extra: Partial<ToolTab> = {}) => {
    const dock = useToolDock.getState();
    if (kind === "sources") {
      const tab = dock.openSource({ cwd, sessionId, attachmentId: extra.attachmentId });
      dock.close(id);
      syncToolTab(tab);
      return;
    }
    const viewer =
      kind === "files" &&
      dock.tabs.find(
        (tab) =>
          tab.kind === "files" && !tab.teamFile && tab.cwd === cwd && tab.sessionId === sessionId,
      );
    if (viewer) {
      dock.close(id);
      dock.select(viewer.id);
      syncToolTab(viewer);
      return;
    }
    const tab = dock.replace(id, kind, { cwd, sessionId, ...extra });
    if (tab) syncToolTab(tab);
  };
  useEffect(() => {
    if (teamChat || !tool || useHub.getState().tool !== tool) return;
    const dock = useToolDock.getState(),
      kind = tool === "changes" ? "files" : tool;
    const selected = dock.tabs
      .filter((t) => t.sessionId === sessionId)
      .find((t) => t.id === dock.activeId);
    if (pluginSurface === "tool" && pluginId) {
      if (selected?.kind === "plugin" && selected.pluginId === pluginId) return;
      const prior = dock.tabs
        .filter((t) => t.sessionId === sessionId)
        .find((t) => t.kind === "plugin" && t.pluginId === pluginId);
      const p = !remote && pluginTools.find((p) => p.id === pluginId);
      if (p)
        dock.open(
          "plugin",
          {
            sessionId,
            cwd,
            pluginId,
            title: pluginContributions(p)!.tool!.label,
          },
          prior?.id,
        );
      return;
    }
    if (selected && selected.kind !== "plugin" && toolPanelView(selected.kind) === kind) return;
    const prior = dock.tabs
      .filter((t) => t.sessionId === sessionId)
      .find((t) => !t.teamFile && t.kind === kind && (kind === "browser" || t.cwd === cwd));
    if (!prior && (kind === "files" || kind === "terminal") && !cwd) return;
    if (prior) dock.select(prior.id);
    else dock.open(kind, { cwd, sessionId });
  }, [tool, pluginId, pluginSurface, cwd, sessionId]);
  useEffect(() => {
    if (
      !directoryReady ||
      directorySessionId !== sessionId ||
      !files.path ||
      files.sessionId !== sessionId ||
      appliedFileRequests.current.get(sessionId) === files.revision ||
      (!cwd && !remote && !/^(?:[a-z]:[\\/]|\/)/i.test(files.path))
    )
      return;
    useToolDock.getState().openFile(
      {
        cwd,
        sessionId,
        path: files.path,
        diff: files.diff,
        diffRunId: files.diffRunId,
        artifactMessageId: files.artifactMessageId,
        view:
          !files.diff && files.artifactMessageId
            ? initialFileView(files.path, false, "preview")
            : undefined,
      },
      files.foreground && page === "workbench",
    );
    appliedFileRequests.current.set(sessionId, files.revision);
  }, [files.revision, cwd, directoryReady, directorySessionId, sessionId]);
  useEffect(() => {
    const dock = useToolDock.getState();
    const selected = dock.tabs
      .filter((t) => t.sessionId === sessionId)
      .find((t) => t.id === dock.activeId);
    const kind = tool === "terminal" ? "terminal" : tool === "activity" ? "activity" : null;
    if (teamChat || !request.revision || request.sessionId !== sessionId || !kind) return;
    if (selected?.kind === kind && !selected.shell && selected.sessionId === sessionId) return;
    if (request.revision) {
      const history = dock.tabs
        .filter((t) => t.sessionId === sessionId)
        .find((t) => t.kind === kind && !t.shell && t.sessionId === sessionId);
      if (history) dock.select(history.id);
      else if (cwd || kind === "activity") dock.open(kind, { cwd, sessionId });
    }
  }, [request.revision, cwd]);
  useEffect(() => {
    const dock = useToolDock.getState();
    for (const t of dock.tabs)
      if (t.kind === "plugin" && !pluginTools.some((p) => p.id === t.pluginId)) dock.close(t.id);
  }, [plugins]);
  const select = (tab: ToolTab) => {
    useToolDock.getState().select(tab.id);
    syncToolTab(tab);
  };
  const quickTools: Array<{
    kind: ToolKind;
    label: string;
    icon: typeof Globe;
  }> = [
    { kind: "browser", label: translate("浏览器", "Browser"), icon: Globe },
    { kind: "files", label: translate("文件与变更", "Documentation and changes"), icon: Folder },
    { kind: "terminal", label: translate("终端", "Terminal"), icon: Terminal },
    { kind: "activity", label: translate("执行记录", "Execute records"), icon: File },
    { kind: "sources", label: translate("来源", "Source"), icon: File },
  ];
  const launcher = (tab: ToolTab) => (
    <section className="browser-tools" aria-label={translate("工具", "Tool History")}>
      <h3>{translate("工具", "Tool History")}</h3>
      <div className="browser-tool-grid">
        {(teamChatKeyFromToolContext(tab.sessionId) ? [] : quickTools)
          .filter((t) => t.kind !== "browser")
          .map(({ kind, label, icon: Icon }) => (
            <UiButton
              key={kind}
              onClick={() =>
                launch(
                  tab.id,
                  kind,
                  kind === "terminal"
                    ? {
                        shell: true,
                        title:
                          translate("终端 ", "Terminal ") +
                          (tabs.filter((t) => t.kind === "terminal").length + 1),
                      }
                    : {},
                )
              }
            >
              <Icon size={19} />
              <span>{label}</span>
            </UiButton>
          ))}
        {!computerReference(tab.sessionId) &&
          pluginTools.map((p) => (
            <UiButton
              key={p.id}
              onClick={() =>
                launch(tab.id, "plugin", {
                  pluginId: p.id,
                  title: pluginContributions(p)!.tool!.label,
                })
              }
            >
              <PluginIcon plugin={p} size={19} />
              <span>
                {
                  officialPluginMetadata(locale, p.id, {
                    name: pluginContributions(p)!.tool!.label,
                  }).name
                }
              </span>
            </UiButton>
          ))}
      </div>
    </section>
  );
  const tabRef = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    tabRef.current
      ?.querySelector('[aria-selected="true"]')
      ?.closest(".dock-tab")
      ?.scrollIntoView({ block: "nearest", inline: "nearest", behavior: "instant" });
  }, [activeId, floating, maximized, surfaceSize.width]);
  return (
    <section
      className={`tool-panel ${floating ? "tool-mirrors" : ""}`}
      aria-label={
        floating
          ? translate("工具实时预览", "Real-time preview of tools")
          : translate("工具面板", "Tool Panel")
      }
    >
      <div className="dock-header" data-tauri-drag-region="deep">
        <div className="dock-tab-area">
          <div
            ref={tabRef}
            role="tablist"
            aria-label={translate("工具标签页", "Tools Tab")}
            className="dock-tabs"
            onKeyDown={(e) => {
              if (
                !(e.target instanceof HTMLElement) ||
                e.target.getAttribute("role") !== "tab" ||
                !["ArrowLeft", "ArrowRight", "Home", "End"].includes(e.key)
              )
                return;
              e.preventDefault();
              const i = tabs.findIndex((t) => t.id === activeId);
              const n =
                e.key === "Home"
                  ? 0
                  : e.key === "End"
                    ? tabs.length - 1
                    : (i + (e.key === "ArrowRight" ? 1 : -1) + tabs.length) % tabs.length;
              if (tabs[n]) {
                select(tabs[n]);
                tabRef.current?.querySelectorAll<HTMLButtonElement>('[role="tab"]')[n]?.focus();
              }
            }}
          >
            {tabs.map((tab) => {
              const Icon =
                tab.kind === "files"
                  ? Folder
                  : tab.kind === "task"
                    ? ListTodo
                    : tab.kind === "lumo-execution"
                      ? SquareTerminal
                      : tab.kind === "lumo-discussion"
                        ? MessagesSquare
                        : tab.kind === "subagents"
                          ? Bot
                          : Terminal;
              return (
                <div key={tab.id} className={"dock-tab " + (tab.id === activeId ? "active" : "")}>
                  <UiButton
                    role="tab"
                    id={"tab-" + tab.id}
                    aria-controls={"pane-" + tab.id}
                    aria-selected={tab.id === activeId}
                    tabIndex={tab.id === activeId ? 0 : -1}
                    onClick={() => select(tab)}
                    title={tab.url || toolTabTitle(tab)}
                  >
                    {tab.kind === "browser" ? (
                      <BrowserTabIcon key={tab.faviconUrls?.join("\n")} urls={tab.faviconUrls} />
                    ) : tab.kind === "plugin" && pluginTools.some((p) => p.id === tab.pluginId) ? (
                      <PluginIcon
                        plugin={pluginTools.find((p) => p.id === tab.pluginId)!}
                        size={14}
                      />
                    ) : (
                      <Icon size={14} />
                    )}
                    <span>{toolTabTitle(tab)}</span>
                  </UiButton>
                  <ToolIconButton
                    className="dock-tab-close"
                    tooltip={translate("关闭标签页：{0}", "Close tab: {0}", toolTabTitle(tab))}
                    onClick={() => closeToolTab(tab)}
                  >
                    <X size={12} />
                  </ToolIconButton>
                </div>
              );
            })}
          </div>
          <ToolIconButton
            className="icon-button dock-tab-add"
            tooltip={translate("新建标签页", "New Tab")}
            onClick={() => add("browser")}
          >
            <Plus size={18} />
          </ToolIconButton>
        </div>
        <div
          className="dock-actions"
          role="group"
          aria-label={translate("工具面板窗口操作", "Tool Panel Window Operation")}
        >
          {onToggleMaximize && (
            <ToolIconButton
              className={`icon-button dock-maximize${maximized ? " is-maximized" : ""}`}
              tooltip={
                maximized
                  ? translate("退出最大化", "Exit Maximise")
                  : translate("最大化工具面板", "Maximize Tool Panel")
              }
              aria-pressed={maximized}
              onClick={onToggleMaximize}
            >
              {maximized ? <Minimize2 size={16} /> : <Maximize2 size={16} />}
              {maximized && <span>{translate("退出最大化", "Exit Maximise")}</span>}
            </ToolIconButton>
          )}
          <ToolIconButton
            className="icon-button"
            tooltip={translate("收起工具面板", "Collapse Tool Panel")}
            aria-controls="workbench-tools"
            aria-expanded
            onClick={onCollapse}
          >
            <PanelRightClose size={18} />
          </ToolIconButton>
        </div>
      </div>
      <div className="tool-content">
        {allTabs.map((tab) => {
          const active = activeId === tab.id && tab.sessionId === sessionId;
          const mirrored = floating && mirrors.some((t) => t.id === tab.id);
          const visible =
            panelVisible &&
            (page === "workbench" || page === "inbox") &&
            (floating ? mirrored : active);
          const plugin = pluginTools.find((p) => p.id === tab.pluginId);
          return (
            <div
              className={`tool-pane ${mirrored ? "tool-mirror-card" : ""}`}
              style={mirrored ? { order: mirrors.findIndex((t) => t.id === tab.id) } : undefined}
              key={tab.id}
              id={"pane-" + tab.id}
              role="tabpanel"
              aria-labelledby={"tab-" + tab.id}
              hidden={floating ? !mirrored : !active}
            >
              {mirrored && (
                <header className="tool-mirror-heading">
                  <span>{toolTabTitle(tab)}</span>
                  <ToolIconButton
                    className="icon-button"
                    tooltip={translate("展开{0}", "Expand {0}", toolTabTitle(tab))}
                    onClick={() => restoreToolTab(tab)}
                  >
                    <Plus size={13} />
                  </ToolIconButton>
                  <ToolIconButton
                    className="icon-button"
                    tooltip={translate("关闭 {0}", "Close {0}", toolTabTitle(tab))}
                    onClick={() => closeToolTab(tab)}
                  >
                    <X size={13} />
                  </ToolIconButton>
                </header>
              )}
              <ToolSurface
                mirrored={mirrored}
                surfaceSize={surfaceSize}
                fitMirror={
                  desktop &&
                  /Mac/i.test(navigator.platform) &&
                  (tab.kind === "browser" || tab.kind === "plugin")
                }
              >
                {(mirrorViewport) => (
                  <ToolConversationScope sessionId={tab.teamFile ? undefined : tab.sessionId}>
                    {tab.kind === "browser" ? (
                      <Browser
                        tab={tab}
                        visible={visible}
                        mirror={mirrored}
                        surfaceSize={surfaceSize}
                        mirrorViewport={mirrorViewport}
                        startTools={
                          teamChatKeyFromToolContext(tab.sessionId) && !pluginTools.length
                            ? undefined
                            : launcher(tab)
                        }
                      />
                    ) : tab.kind === "plugin" ? (
                      plugin && (
                        <PluginHost
                          plugin={plugin}
                          sessionId={tab.sessionId}
                          visible={visible}
                          mirrored={mirrored}
                          mirrorViewport={mirrorViewport}
                        />
                      )
                    ) : tab.kind === "side-chat" ? (
                      <SideChat tab={tab} visible={visible} />
                    ) : tab.kind === "sources" ? (
                      <FileWorkbench
                        cwd={tab.cwd || (tab.sessionId === sessionId ? cwd : "")}
                        tab={tab}
                        visible={visible}
                      />
                    ) : tab.kind === "subagents" ? (
                      <SubagentsPanel tab={tab} visible={visible} />
                    ) : tab.kind === "activity" ? (
                      <ToolHistory sessionId={tab.sessionId} />
                    ) : tab.kind === "lumo-execution" ? (
                      visible && (
                        <LumoExecutionDetails sessionId={tab.sessionId} messageId={tab.messageId} />
                      )
                    ) : tab.kind === "lumo-discussion" ? (
                      visible && (
                        <LumoDiscussionPanel
                          sessionId={tab.sessionId}
                          messageId={tab.messageId}
                          beforeReply={maximized ? onToggleMaximize : undefined}
                        />
                      )
                    ) : tab.kind === "task" && tab.taskId ? (
                      <TaskInboxPanel
                        taskId={tab.taskId}
                        sessionId={tab.sessionId}
                        openRevision={tab.revision}
                        visible={visible}
                        onClose={() => closeToolTab(tab)}
                      />
                    ) : tab.cwd || tab.kind === "files" ? (
                      tab.kind === "terminal" && computerReference(tab.sessionId) ? (
                        <ToolHistory sessionId={tab.sessionId} terminalOnly />
                      ) : tab.kind === "terminal" ? (
                        <TerminalTool
                          visible={visible && !mirrored}
                          terminalId={tab.terminalId || tab.id}
                          cwd={tab.cwd || ""}
                          sessionId={tab.sessionId}
                          shell={tab.shell}
                        />
                      ) : (
                        <FileWorkbench
                          cwd={tab.cwd || (tab.sessionId === sessionId ? cwd : "")}
                          tab={tab}
                          visible={visible}
                          onClose={() => closeToolTab(tab)}
                        />
                      )
                    ) : (
                      <div className="tool-empty">
                        {error ||
                          translate(
                            "请先关联项目，再打开文件或终端",
                            "Please connect to the item and open the file or terminal.",
                          )}
                      </div>
                    )}
                  </ToolConversationScope>
                )}
              </ToolSurface>
              {mirrored && (
                <UiButton
                  className="tool-mirror-restore"
                  aria-label={translate("恢复工具：{0}", "Restore tool: {0}", toolTabTitle(tab))}
                  onClick={() => restoreToolTab(tab)}
                />
              )}
            </div>
          );
        })}
      </div>
    </section>
  );
}

function TerminalTool({
  cwd,
  sessionId,
  terminalId,
  shell = false,
  visible = true,
}: {
  cwd: string;
  sessionId?: string;
  terminalId: string;
  shell?: boolean;
  visible?: boolean;
}) {
  const [view, setView] = useState<"history" | "shell">(shell ? "shell" : "history");
  const [opened, setOpened] = useState(shell);
  return (
    <div className="terminal-workspace">
      <div className="terminal-view-tabs">
        <UiButton aria-pressed={view === "history"} onClick={() => setView("history")}>
          {translate("执行历史", "Execution history")}
        </UiButton>
        <UiButton
          aria-pressed={view === "shell"}
          onClick={() => {
            setOpened(true);
            setView("shell");
          }}
        >
          {translate("交互终端", "Interactive Terminal")}
        </UiButton>
      </div>
      <div hidden={view !== "history"} className="terminal-subview">
        <ToolHistory terminalOnly sessionId={sessionId} />
      </div>
      {opened && (
        <div hidden={view !== "shell"} className="terminal-subview">
          <TerminalWorkspace
            cwd={cwd}
            terminalId={terminalId}
            sessionId={sessionId}
            visible={visible && view === "shell"}
          />
        </div>
      )}
    </div>
  );
}

function ToolConversationScope({
  sessionId,
  children,
}: {
  sessionId?: string;
  children: ReactNode;
}) {
  const remote = computerReference(sessionId);
  return remote ? (
    <ComputerToolScope deviceId={remote.deviceId} sessionId={remote.id}>
      {children}
    </ComputerToolScope>
  ) : (
    <ConversationSessionScope.Provider value={sessionId}>
      {children}
    </ConversationSessionScope.Provider>
  );
}
function ComputerToolScope({
  deviceId,
  sessionId,
  children,
}: {
  deviceId: string;
  sessionId: string;
  children: ReactNode;
}) {
  const source = useComputerSessionSource(deviceId, sessionId);
  return source ? (
    <ConversationSessionScope.Provider value={source.session.id}>
      <ConversationSourceScope.Provider value={source}>{children}</ConversationSourceScope.Provider>
    </ConversationSessionScope.Provider>
  ) : (
    <div className="tool-empty">
      {translate(
        "连接执行电脑后可查看此会话的内容。",
        "Connect to the execution computer to read this session.",
      )}
    </div>
  );
}
