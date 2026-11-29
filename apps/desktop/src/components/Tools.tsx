import { SideChat } from "./SideChat";
import { pluginContributions } from "../lib/plugin-surfaces";
import { lazyView } from "./lazy-view";
import { Button as UiButton } from "@lumo/ui";
import { TerminalPane } from "./TerminalPane";
export { TerminalPane } from "./TerminalPane";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { Browser } from "./Browser";
import { ToolSurface } from "./ToolSurface";
import {
  Folder,
  Globe,
  Terminal,
  X,
  File,
  Plus,
  GitPullRequest,
} from "lucide-react";
const ForgeWorkbench = lazyView(() =>
  import("./ForgeWorkbench").then((m) => ({ default: m.ForgeWorkbench })),
);
import { call, desktop, errorText } from "../lib/bridge";
import { useHub, currentDirectory } from "../lib/store";
import { useToolDock, type ToolKind, type ToolTab } from "../lib/tool-dock";
import { PluginIcon } from "./PluginIcon";
const PluginHost = lazyView(() =>
  import("./PluginHost").then((m) => ({ default: m.PluginHost })),
);
const FileWorkbench = lazyView(() =>
  import("./FileWorkbench").then((m) => ({ default: m.FileWorkbench })),
);
const SourceWorkbench = lazyView(() =>
  import("./SourceWorkbench").then((m) => ({ default: m.SourceWorkbench })),
);
import {
  mirrorTabs,
  restoreToolTab,
  useTerminals,
} from "../lib/tool-resources";
import { ToolHistory } from "./ToolHistory";
import { useToolRequest } from "../lib/tool-navigation";
import { useFileRequest } from "../lib/file-preview";
import { useBrowserRequest } from "../lib/browser-navigation";
export function ToolPanel({
  activeTab,
  floating = false,
}: {
  activeTab: "changes" | "terminal" | "browser" | "files" | "activity";
  floating?: boolean;
}) {
  const tool = useHub((s) => s.tool),
    page = useHub((s) => s.page),
    sessionId = useHub((s) => s.activeSession),
    workspace = useHub((s) => s.activeWorkspace);
  const pluginId = useHub((s) => s.pluginId),
    pluginSurface = useHub((s) => s.pluginSurface),
    plugins = useHub((s) => s.plugins);
  const { tabs: allTabs, activeId } = useToolDock();
  const tabs = allTabs.filter((tab) => tab.sessionId === sessionId);
  const terminals = useTerminals((s) => s.items);
  useLayoutEffect(() => {
    const dock = useToolDock.getState();
    if (dock.context === sessionId) return;
    dock.activateContext(sessionId);
    let active = useToolDock
      .getState()
      .tabs.find((tab) => tab.id === useToolDock.getState().activeId);
    const hub = useHub.getState();
    if (!active) {
      const requested =
        hub.pluginSurface === "tool" &&
        hub.plugins.find(
          (p) =>
            p.id === hub.pluginId && p.enabled && pluginContributions(p)?.tool,
        );
      active = requested
        ? dock.open("plugin", {
            sessionId,
            pluginId: requested.id,
            title: pluginContributions(requested)!.tool!.label,
          })
        : dock.open("browser", { sessionId });
    }
    if (hub.tool)
      hub.update({
        tool: ["plugin", "sources", "forge", "side-chat"].includes(active.kind)
          ? "files"
          : (active.kind as "browser" | "files" | "terminal" | "activity"),
        pluginId: active.pluginId || "",
        pluginSurface: active.kind === "plugin" ? "tool" : "",
      });
  }, [sessionId]);
  const mirrorHost = useRef<HTMLDivElement>(null);
  const mirrors = mirrorTabs(tabs, sessionId, activeId, terminals);
  const [surfaceSize, setSurfaceSize] = useState({ width: 960, height: 640 });
  useEffect(() => {
    const host = mirrorHost.current?.closest(".app-tools");
    if (!host) return;
    const observer = new ResizeObserver(([entry]) => {
      if (
        !floating &&
        entry.contentRect.width > 0 &&
        mirrorHost.current?.clientHeight
      )
        setSurfaceSize({
          width: entry.contentRect.width,
          height: mirrorHost.current.clientHeight,
        });
    });
    observer.observe(host);
    return () => observer.disconnect();
  }, [floating]);
  const [cwd, setCwd] = useState("");
  const [directoryReady,setDirectoryReady] = useState(false);
  const [error, setError] = useState("");
  const request = useToolRequest(),
    files = useFileRequest(),
    browser = useBrowserRequest();
  const pluginTools = plugins.filter(
    (p) => p.enabled && pluginContributions(p)?.tool && p.manifest.panel,
  );
  useEffect(() => {
    let live = true;
    setCwd("");
    setDirectoryReady(false);
    void currentDirectory()
      .then((path) => {
        if (live) {
          setCwd(path);
          setDirectoryReady(true);
          setError("");
        }
      })
      .catch((e) => {if(live){setError(errorText(e));setDirectoryReady(true);}});
    return () => {
      live = false;
    };
  }, [sessionId, workspace]);
  const sync = (tab: ToolTab) =>
    useHub.getState().update({
      tool: ["plugin", "sources", "forge", "side-chat"].includes(tab.kind)
        ? "files"
        : (tab.kind as "browser" | "files" | "terminal" | "activity"),
      pluginId: tab.pluginId || "",
      pluginSurface: tab.kind === "plugin" ? "tool" : "",
    });
  const add = (kind: ToolKind, extra: Partial<ToolTab> = {}) => {
    const tab = useToolDock.getState().open(kind, { cwd, sessionId, ...extra });
    sync(tab);
    return tab;
  };
  const launch = (id: string, kind: ToolKind, extra: Partial<ToolTab> = {}) => {
    const previous = useToolDock.getState().tabs.find((t) => t.id === id);
    if (previous?.kind === "terminal" && previous.shell && desktop)
      void call("terminal_close", {
        id: previous.terminalId || previous.id,
      }).catch((e) => useHub.getState().notify(errorText(e)));
    const tab = useToolDock
      .getState()
      .replace(id, kind, { cwd, sessionId, ...extra });
    if (tab) sync(tab);
  };
  useEffect(() => {
    if (!tool || useHub.getState().tool !== tool) return;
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
      const p = pluginTools.find((p) => p.id === pluginId);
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
    if (
      selected?.kind === kind ||
      (["sources", "forge", "side-chat"].includes(selected?.kind || "") && kind === "files")
    )
      return;
    const prior = dock.tabs
      .filter((t) => t.sessionId === sessionId)
      .find((t) => t.kind === kind && (kind === "browser" || t.cwd === cwd));
    if (!prior && (kind === "files" || kind === "terminal") && !cwd) return;
    if (prior) dock.select(prior.id);
    else dock.open(kind, { cwd, sessionId });
  }, [activeTab, tool, pluginId, pluginSurface, cwd, sessionId]);
  useEffect(() => {
    if (!directoryReady || !files.path || files.sessionId !== sessionId || (!cwd && !/^(?:[a-z]:[\\/]|\/)/i.test(files.path))) return;
    const dock = useToolDock.getState();
    const prior = dock.tabs
      .filter((t) => t.sessionId === sessionId)
      .find(
        (t) => t.kind === "files" && t.cwd === cwd && t.path === files.path,
      );
    const empty = dock.tabs
      .filter((t) => t.sessionId === sessionId)
      .find((t) => t.kind === "files" && t.cwd === cwd && !t.path);
    dock.open(
      "files",
      {
        cwd,
        sessionId,
        path: files.path,
        diff: files.diff,
        title: files.path.split(/[\\/]/).pop(),
      },
      prior?.id || empty?.id,
    );
  }, [files.revision, cwd, directoryReady]);
  useEffect(() => {
    if (!browser.url) return;
    const targetSession = browser.sessionId || sessionId;
    const dock = useToolDock.getState();
    const prior = browser.tabId
      ? dock.tabs
          .filter((t) => t.sessionId === targetSession)
          .find((t) => t.browserId === browser.tabId)
      : dock.tabs
          .filter((t) => t.sessionId === targetSession)
          .find((t) => t.kind === "browser" && t.url === browser.url);
    // An explicit Agent tab id keeps its browser separate from other running tasks.
    if (browser.tabId && !prior) {
      dock.open(
        "browser",
        {
          sessionId: targetSession,
          cwd,
          browserId: browser.tabId,
          url: browser.url,
          title: new URL(browser.url).host,
        },
        dock.tabs
          .filter((t) => t.sessionId === targetSession)
          .find((t) => t.kind === "browser" && !t.url)?.id,
      );
    } else
      dock.open(
        "browser",
        {
          sessionId: targetSession,
          cwd,
          url: browser.url,
          title: new URL(browser.url).host,
        },
        prior?.id ||
          dock.tabs
            .filter((t) => t.sessionId === targetSession)
            .find((t) => t.kind === "browser" && !t.url)?.id,
      );
  }, [browser.revision]);
  useEffect(() => {
    const dock = useToolDock.getState();
    const selected = dock.tabs
      .filter((t) => t.sessionId === sessionId)
      .find((t) => t.id === dock.activeId);
    const kind =
      tool === "terminal"
        ? "terminal"
        : tool === "activity"
          ? "activity"
          : null;
    if (!request.revision || request.sessionId !== sessionId || !kind) return;
    if (
      selected?.kind === kind &&
      !selected.shell &&
      selected.sessionId === sessionId
    )
      return;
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
      if (t.kind === "plugin" && !pluginTools.some((p) => p.id === t.pluginId))
        dock.close(t.id);
  }, [plugins]);
  const select = (tab: ToolTab) => {
    useToolDock.getState().select(tab.id);
    sync(tab);
  };
  const close = (tab: ToolTab) => {
    if (tab.dirty && !window.confirm("此文件有未保存修改，确定关闭标签页？"))
      return;
    const dock = useToolDock.getState();
    if (tab.kind === "terminal" && tab.shell && desktop)
      void call("terminal_close", { id: tab.terminalId || tab.id }).catch((e) =>
        useHub.getState().notify(errorText(e)),
      );
    dock.close(tab.id);
    const next = useToolDock
      .getState()
      .tabs.find((t) => t.id === useToolDock.getState().activeId);
    if (next) sync(next);
    else
      useHub.getState().update({ tool: null, pluginId: "", pluginSurface: "" });
  };
  const quickTools: Array<{
    kind: ToolKind;
    label: string;
    icon: typeof Globe;
  }> = [
    { kind: "browser", label: "浏览器", icon: Globe },
    { kind: "files", label: "文件与变更", icon: Folder },
    { kind: "terminal", label: "终端", icon: Terminal },
    { kind: "activity", label: "执行记录", icon: File },
    { kind: "sources", label: "来源", icon: File },
    { kind: "forge", label: "代码托管", icon: GitPullRequest },
  ];
  const launcher = (tab: ToolTab) => (
    <section className="browser-tools" aria-label="工具">
      <h3>工具</h3>
      <div className="browser-tool-grid">
        {quickTools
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
                          "终端 " +
                          (tabs.filter((t) => t.kind === "terminal").length +
                            1),
                      }
                    : {},
                )
              }
            >
              <Icon size={19} />
              <span>{label}</span>
            </UiButton>
          ))}
        {pluginTools.map((p) => (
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
            <span>{pluginContributions(p)!.tool!.label}</span>
          </UiButton>
        ))}
      </div>
    </section>
  );
  const tabRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    tabRef.current
      ?.querySelector('[aria-selected="true"]')
      ?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [activeId]);
  return (
    <section
      className={`tool-panel ${floating ? "tool-mirrors" : ""}`}
      aria-label={floating ? "工具实时预览" : "工具面板"}
    >
      <div className="dock-header" data-tauri-drag-region="deep">
        <div
          ref={tabRef}
          role="tablist"
          aria-label="工具标签页"
          className="dock-tabs"
          onKeyDown={(e) => {
            if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(e.key))
              return;
            e.preventDefault();
            const i = tabs.findIndex((t) => t.id === activeId);
            const n =
              e.key === "Home"
                ? 0
                : e.key === "End"
                  ? tabs.length - 1
                  : (i + (e.key === "ArrowRight" ? 1 : -1) + tabs.length) %
                    tabs.length;
            if (tabs[n]) {
              select(tabs[n]);
              tabRef.current
                ?.querySelectorAll<HTMLButtonElement>('[role="tab"]')
                [n]?.focus();
            }
          }}
        >
          {tabs.map((tab) => {
            const Icon =
              tab.kind === "browser"
                ? Globe
                : tab.kind === "forge"
                  ? GitPullRequest
                  : tab.kind === "files"
                    ? tab.path
                      ? File
                      : Folder
                    : Terminal;
            return (
              <div
                key={tab.id}
                className={"dock-tab " + (tab.id === activeId ? "active" : "")}
              >
                <UiButton
                  role="tab"
                  id={"tab-" + tab.id}
                  aria-controls={"pane-" + tab.id}
                  aria-selected={tab.id === activeId}
                  tabIndex={tab.id === activeId ? 0 : -1}
                  onClick={() => select(tab)}
                  title={tab.path || tab.url || tab.title}
                >
                  {tab.kind === "plugin" &&
                  pluginTools.some((p) => p.id === tab.pluginId) ? (
                    <PluginIcon
                      plugin={pluginTools.find((p) => p.id === tab.pluginId)!}
                      size={14}
                    />
                  ) : (
                    <Icon size={14} />
                  )}
                  <span>
                    {tab.title}
                    {tab.dirty ? " ·" : ""}
                  </span>
                </UiButton>
                <UiButton
                  className="dock-tab-close"
                  aria-label={"关闭标签页：" + tab.title}
                  onClick={() => close(tab)}
                >
                  <X size={12} />
                </UiButton>
              </div>
            );
          })}
        </div>
        <UiButton
          className="icon-button"
          aria-label="新建标签页"
          title="新建标签页"
          onClick={() => add("browser")}
        >
          <Plus size={18} />
        </UiButton>
      </div>
      <div className="tool-content" ref={mirrorHost}>
        {allTabs.map((tab) => {
          const active = activeId === tab.id && tab.sessionId === sessionId;
          const mirrored = floating && mirrors.some((t) => t.id === tab.id);
          const visible =
            page === "workbench" && (floating ? mirrored : active && !!tool);
          const plugin = pluginTools.find((p) => p.id === tab.pluginId);
          return (
            <div
              className={`tool-pane ${mirrored ? "tool-mirror-card" : ""}`}
              style={
                mirrored
                  ? { order: mirrors.findIndex((t) => t.id === tab.id) }
                  : undefined
              }
              key={tab.id}
              id={"pane-" + tab.id}
              role="tabpanel"
              aria-labelledby={"tab-" + tab.id}
              hidden={floating ? !mirrored : !active}
            >
              {mirrored && (
                <header className="tool-mirror-heading">
                  <span>{tab.title}</span>
                  <UiButton
                    className="icon-button"
                    aria-label={`展开${tab.title}`}
                    onClick={() => restoreToolTab(tab)}
                  >
                    <Plus size={13} />
                  </UiButton>
                  <UiButton
                    className="icon-button"
                    aria-label={`关闭 ${tab.title}`}
                    onClick={() => close(tab)}
                  >
                    <X size={13} />
                  </UiButton>
                </header>
              )}
              <ToolSurface
                mirrored={mirrored && tab.kind !== "browser"}
                surfaceSize={surfaceSize}
                fit={tab.kind === "plugin" ? "contain" : "cover"}
              >
                {tab.kind === "browser" ? (
                  <Browser
                    tab={tab}
                    visible={visible}
                    mirror={mirrored}
                    surfaceSize={surfaceSize}
                    startTools={launcher(tab)}
                  />
                ) : tab.kind === "plugin" ? (
                  plugin && <PluginHost plugin={plugin} visible={visible} mirrored={mirrored} />
                ) : tab.kind === "forge" ? (
                  <ForgeWorkbench
                    sessionId={tab.sessionId || sessionId}
                    visible={visible}
                  />
                ) : tab.kind === "side-chat" ? (
                  <SideChat tab={tab} visible={visible} />
                ) : tab.kind === "sources" ? (
                  <SourceWorkbench tab={tab} />
                ) : tab.kind === "activity" ? (
                  <ToolHistory sessionId={tab.sessionId} />
                ) : tab.cwd || (tab.kind === "files" && !!tab.path) ? (
                  tab.kind === "terminal" ? (
                    <TerminalWorkspace
                      visible={visible && !mirrored}
                      terminalId={tab.terminalId || tab.id}
                      cwd={tab.cwd || ""}
                      sessionId={tab.sessionId}
                      shell={tab.shell}
                    />
                  ) : (
                    <FileWorkbench
                      cwd={tab.cwd || ""}
                      tab={tab}
                      visible={visible}
                      onOpen={(path, diff) => {
                        const dock = useToolDock.getState();
                        const prior = dock.tabs
                          .filter((t) => t.sessionId === sessionId)
                          .find(
                            (t) =>
                              t.kind === "files" &&
                              t.cwd === tab.cwd &&
                              t.path === path,
                          );
                        dock.open(
                          "files",
                          {
                            cwd: tab.cwd,
                            sessionId: tab.sessionId,
                            path,
                            diff,
                            title: path.split(/[\\/]/).pop(),
                          },
                          prior?.id ||
                            (!tab.path && !tab.dirty ? tab.id : undefined),
                        );
                      }}
                    />
                  )
                ) : (
                  <div className="tool-empty">
                    {error || "请先关联项目，再打开文件或终端"}
                  </div>
                )}
              </ToolSurface>
              {mirrored && (
                <UiButton
                  className="tool-mirror-restore"
                  aria-label={`恢复工具：${tab.title}`}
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

function TerminalWorkspace({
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
  const [view, setView] = useState<"history" | "shell">(
    shell ? "shell" : "history",
  );
  const [opened, setOpened] = useState(shell);
  return (
    <div className="terminal-workspace">
      <div className="terminal-view-tabs">
        <UiButton
          aria-pressed={view === "history"}
          onClick={() => setView("history")}
        >
          执行历史
        </UiButton>
        <UiButton
          aria-pressed={view === "shell"}
          onClick={() => {
            setOpened(true);
            setView("shell");
          }}
        >
          交互终端
        </UiButton>
      </div>
      <div hidden={view !== "history"} className="terminal-subview">
        <ToolHistory terminalOnly sessionId={sessionId} />
      </div>
      {opened && (
        <div hidden={view !== "shell"} className="terminal-subview">
          <TerminalPane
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
