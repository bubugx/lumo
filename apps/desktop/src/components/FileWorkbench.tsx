import { t as translate } from "../lib/i18n";
import { useConversationSource } from "../lib/conversation-source";
import { projectBrowseDirectories, projectRoots } from "../lib/projects";
import { Select } from "./Select";
import { PagedFilePreview } from "./PagedFilePreview";
import { ErrorState, MessageFeedback, Button as UiButton, Input as UiInput } from "@lumo/ui";
import {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from "react";
import {
  ChevronDown,
  ChevronRight,
  Folder,
  Blocks,
  LoaderCircle,
  Search,
  PanelLeft,
  PanelRight,
  PanelsTopLeft,
  Save,
  Terminal,
  X,
} from "lucide-react";
import { call, desktop, errorText } from "../lib/bridge";
import { useHub } from "../lib/store";
import { watchGitChanges } from "../lib/run-file-changes";
import { sameArtifactPath, useSessionArtifacts } from "../lib/session-artifacts";
import { executionSources } from "../lib/execution-overview";
import { SourcePreview } from "./SourceWorkbench";
import { TeamFilePreview } from "./TeamFilePreview";
import { sessionBusy } from "../lib/sessions";
import { syncPluginState } from "../lib/plugin-state-sync";
import {
  initialFileView,
  isDelimitedSpreadsheet,
  previewKind,
  type CheckpointFilePreview,
} from "../lib/file-preview";
import { WorkspaceCode } from "./WorkspaceCode";
import { ArtifactPreview } from "./ArtifactPreview";
import { ResizeHandle } from "./ResizeHandle";
import { RevealFileButton } from "./RevealFileButton";
import { FileClipboardMenu, FileReferenceButton, FileReferenceMenu } from "./FileReferenceMenu";
import { RefreshButton } from "./RefreshButton";
import { TerminalWorkspace } from "./TerminalWorkspace";
import { ToolIconButton } from "./Tooltip";
import { FileToolbar, FileToolbarHeader, FileToolbarProvider } from "./FileWorkbenchToolbar";
import {
  readFileWorkbenchLayout,
  saveFileWorkbenchLayout,
  type FileWorkbenchLayout,
} from "../lib/file-workbench-layout";
import { FileWorkbenchLayoutEditor } from "./FileWorkbenchLayout";
import { FileTypeIcon } from "./FileTypeIcon";
import { FileGitChanges, gitDiffLabel } from "./FileGitChanges";
import { FileGitDiff } from "./FileGitDiff";
import { FileGitStatus } from "./FileGitStatus";
import { ExtensionPreparationTooltip } from "./ExtensionPreparationTooltip";
import "../file-workbench.less";
import { useToolDock, type FileTab, type ToolTab } from "../lib/tool-dock";
import {
  workbenchGit,
  type GitCheckout,
  type GitDiff,
  type GitRepository,
} from "../lib/file-workbench-git";

import {
  editorAction,
  editorExtensionsEnabled,
  extensionEditorFile,
  setEditorExtensionsEnabled,
  type ExtensionEditorState,
  type ExtensionPanel,
  type CodeLocationReader,
} from "../lib/editor-extensions";
const ExtensionWorkbench = lazy(() =>
  import("./ExtensionWorkbench").then((module) => ({ default: module.ExtensionWorkbench })),
);

type Entry = { name: string; path: string; directory: boolean };
type Changed = { path: string; status: string };
const refreshPriority = { files: 0, observed: 1, cached: 2, fresh: 3 } as const;
type RefreshMode = keyof typeof refreshPriority;
const emptyChanges: Changed[] = [];
export function FileWorkbench({
  cwd,
  visible = true,
  tab,
  onClose,
}: {
  cwd: string;
  visible?: boolean;
  tab: ToolTab;
  onClose?: () => void;
}) {
  if (tab.teamFile && onClose)
    return (
      <TeamFilePreview
        key={tab.teamFile.id}
        file={tab.teamFile}
        visible={visible}
        close={onClose}
      />
    );
  return <WorkspaceFileWorkbench cwd={cwd} visible={visible} tab={tab} />;
}

function WorkspaceFileWorkbench({
  cwd,
  visible = true,
  tab,
}: {
  cwd: string;
  visible?: boolean;
  tab: ToolTab;
}) {
  const source = useConversationSource();
  const invoke = source?.call || call;
  const [layout, setLayout] = useState(readFileWorkbenchLayout);
  const changeLayout = (patch: Partial<FileWorkbenchLayout>) =>
    setLayout((previous) => {
      const next = { ...previous, ...patch };
      saveFileWorkbenchLayout(next);
      return next;
    });
  const [editingLayout, setEditingLayout] = useState(false);
  const layoutToggle = useRef<HTMLButtonElement>(null);
  const layoutButton = (
    <ToolIconButton
      ref={layoutToggle}
      className="icon-button"
      tooltip={translate("调整查看器布局", "Adjust viewer layout")}
      aria-pressed={editingLayout}
      onClick={() => setEditingLayout((value) => !value)}
    >
      <PanelsTopLeft size={15} />
    </ToolIconButton>
  );
  const [extensionRetry, setExtensionRetry] = useState(0);
  const [extensionState, setExtensionState] = useState<ExtensionEditorState>();
  const [connectedHost, setConnectedHost] = useState<{ id: string; document: string }>();
  const shownHost = useRef<string>(undefined);
  const [basicBlocked, setBasicBlocked] = useState(false);
  const basicBlocks = useRef(new Set<string>());
  const basicDrafts = useRef(new Set<string>());
  const [unsavedBasic, setUnsavedBasic] = useState(false);
  const locations = useRef(new Map<string, CodeLocationReader>());
  const [interacting, setInteracting] = useState(false);
  const idleTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const pointerHeld = useRef(false);
  const composing = useRef(false);
  const reportBasicBlock = useCallback((id: string, blocked: boolean, dirty: boolean) => {
    if (blocked) basicBlocks.current.add(id);
    else basicBlocks.current.delete(id);
    setBasicBlocked(basicBlocks.current.size > 0);
    if (dirty) basicDrafts.current.add(id);
    else basicDrafts.current.delete(id);
    setUnsavedBasic(basicDrafts.current.size > 0);
  }, []);
  const reportLocation = useCallback((path: string, read: CodeLocationReader | undefined) => {
    if (read) locations.current.set(path, read);
    else locations.current.delete(path);
  }, []);
  const getLocation = useCallback((path: string) => {
    const location = locations.current.get(path)?.();
    if (
      !location ||
      (!location.focused &&
        location.line === 1 &&
        location.column === 1 &&
        location.anchorLine === 1 &&
        location.anchorColumn === 1 &&
        location.topLine === 1)
    )
      return undefined;
    return { ...location, focused: location.focused && document.hasFocus() };
  }, []);
  const idle = () => {
    clearTimeout(idleTimer.current);
    if (!pointerHeld.current && !composing.current)
      idleTimer.current = setTimeout(() => setInteracting(false), 400);
  };
  useEffect(() => {
    const release = () => {
      if (!pointerHeld.current) return;
      pointerHeld.current = false;
      idle();
    };
    window.addEventListener("pointerup", release);
    window.addEventListener("pointercancel", release);
    window.addEventListener("blur", release);
    return () => {
      clearTimeout(idleTimer.current);
      window.removeEventListener("pointerup", release);
      window.removeEventListener("pointercancel", release);
      window.removeEventListener("blur", release);
    };
  }, []);
  const [toolsPanel, setToolsPanel] = useState<ExtensionPanel>();
  const [panelLayout, setPanelLayout] = useState<{
    panel?: ExtensionPanel;
    pending: boolean;
    keepFiles: boolean;
  }>({ pending: false, keepFiles: false });
  const reportPanelLayout = useCallback((panel: ExtensionPanel | undefined, pending: boolean) => {
    setPanelLayout((previous) => {
      const keepFiles = pending && (previous.keepFiles || !previous.panel);
      return previous.panel === panel &&
        previous.pending === pending &&
        previous.keepFiles === keepFiles
        ? previous
        : { panel, pending, keepFiles };
    });
  }, []);
  const [extensionEnabled, setExtensionEnabled] = useState(
    () => !source && desktop && editorExtensionsEnabled(cwd),
  );
  const [extensionStarted, setExtensionStarted] = useState(
    () => !source && desktop && visible && editorExtensionsEnabled(cwd),
  );
  useEffect(() => {
    let valid = true;
    if (desktop && !source)
      void call<{ installed: boolean }>("editor_extensions_status")
        .then((status) => {
          if (valid && status.installed) {
            setEditorExtensionsEnabled(cwd, true);
            setExtensionEnabled(true);
          }
        })
        .catch(() => {});
    return () => {
      valid = false;
    };
  }, [cwd]);
  useEffect(() => {
    if (extensionEnabled && visible) setExtensionStarted(true);
  }, [extensionEnabled, visible]);
  const [filesCollapsed, setFilesCollapsed] = useState(false);
  const sidebarId = useId();
  const [preferredFilesWidth, setFilesWidth] = useState(230);
  const [workbenchWidth, setWorkbenchWidth] = useState(window.innerWidth);
  const sidebarMax = Math.min(480, Math.max(130, workbenchWidth * 0.65));
  const [terminalId, setTerminalId] = useState<string>();
  const [terminalVisible, setTerminalVisible] = useState(false);
  const editorArea = useRef<HTMLDivElement>(null);
  const [editorAreaHeight, setEditorAreaHeight] = useState(window.innerHeight);
  const [preferredTerminalHeight, setPreferredTerminalHeight] = useState<number>();
  const terminalMaxHeight = Math.max(0, editorAreaHeight - Math.min(120, editorAreaHeight / 2));
  const terminalMinHeight = Math.min(100, terminalMaxHeight);
  const terminalHeight = Math.min(
    terminalMaxHeight,
    Math.max(
      terminalMinHeight,
      preferredTerminalHeight ?? Math.min(300, Math.max(132, window.innerHeight * 0.3)),
    ),
  );
  useLayoutEffect(() => {
    const node = editorArea.current;
    if (!node) return;
    const measure = () => {
      if (node.clientHeight > 0) setEditorAreaHeight(node.clientHeight);
      const width = node.closest<HTMLElement>(".file-workbench")?.clientWidth;
      if (width) setWorkbenchWidth(width);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    if (node.closest(".file-workbench")) observer.observe(node.closest(".file-workbench")!);
    return () => observer.disconnect();
  }, []);
  const terminalRegion = useId();
  const terminalToggle = useRef<HTMLButtonElement>(null);
  const sessionId = tab.sessionId;
  const browseSession = useHub((state) => state.sessions.find((item) => item.id === sessionId));
  const browseProject = useHub((state) =>
    state.workspaces.find((item) => item.id === browseSession?.workspaceId),
  );
  const browseDirectory = (path: string, title?: string) => {
    const dock = useToolDock.getState();
    const existing = dock.tabs.find(
      (entry) => entry.kind === "files" && entry.sessionId === sessionId && entry.cwd === path,
    );
    if (existing) dock.select(existing.id);
    else dock.open("files", { cwd: path, sessionId, title });
  };
  const browseDirectories =
    !source && browseProject ? projectBrowseDirectories(browseProject, browseSession) : [];
  if (browseDirectories.length && !browseDirectories.some((entry) => entry.path === cwd))
    browseDirectories.unshift({
      id: "execution",
      name: translate("当前执行目录", "Current working directory"),
      path: cwd,
    });
  const localBusy = useHub((state) => {
    const workspaceIds = new Set(
      state.workspaces
        .filter(
          (workspace) =>
            workspace.path === cwd || projectRoots(workspace).some((root) => root.path === cwd),
        )
        .map((workspace) => workspace.id),
    );
    return state.sessions.some(
      (session) =>
        !session.archivedAt &&
        sessionBusy(session) &&
        (session.id === sessionId || workspaceIds.has(session.workspaceId)),
    );
  });
  const busy = source ? sessionBusy(source.session) : localBusy;
  const [refreshVersion, setRefreshVersion] = useState(0);
  const [tree, setTree] = useState<Record<string, Entry[]>>({});
  const [expanded, setExpanded] = useState(new Set<string>());
  const worktree = JSON.stringify([source?.deviceId, cwd]);
  const [gitState, setGitState] = useState<{
    worktree: string;
    files: Changed[];
    branch: string;
  }>();
  const changes = gitState?.worktree === worktree ? gitState.files : emptyChanges;
  const branch = gitState?.worktree === worktree ? gitState.branch : "";
  const [filter, setFilter] = useState("");
  const [list, setList] = useState<"files" | "changes" | "artifacts" | "sources">(
    tab.sourceRevision || tab.kind === "sources"
      ? "sources"
      : tab.artifactMessageId
        ? "artifacts"
        : "files",
  );
  const sourceMode = list === "sources";
  const [sourceRevision, setSourceRevision] = useState(0);
  const localGit = desktop && !source && !!cwd;
  const localChanges = list === "changes" && localGit;
  const [gitRead, setGitRead] = useState<{
    worktree: string;
    value?: GitRepository | null;
    error?: string;
  }>();
  const git = gitRead?.worktree === worktree ? gitRead : undefined;
  const [checkoutRead, setCheckoutRead] = useState<{ scope: string; value: GitCheckout | null }>();
  const checkout = checkoutRead?.scope === worktree ? checkoutRead.value : undefined;
  const showGit = list === "files" || list === "changes";
  const localSourceSession = useHub((state) =>
    state.sessions.find((item) => item.id === sessionId),
  );
  const sourceSession = source?.session || localSourceSession;
  const sources = useMemo(
    () => [...executionSources(sourceSession)].sort((a, b) => b.time - a.time),
    [sourceSession?.messages],
  );
  const selectedSource = sources.find((source) => source.id === tab.attachmentId) || sources[0];
  const filteredSources = sources.filter((source) =>
    source.name.toLocaleLowerCase().includes(filter.toLocaleLowerCase()),
  );
  const artifacts = useSessionArtifacts(sessionId, cwd, visible && list === "artifacts", source);
  useEffect(() => {
    if (tab.artifactMessageId) {
      setList("artifacts");
      setToolsPanel((panel) => (panel === "gitlens" ? undefined : panel));
      setFilesCollapsed(false);
      setFilter("");
    }
  }, [tab.artifactRevision]);
  useEffect(() => {
    if (tab.sourceRevision) {
      setList("sources");
      setFilesCollapsed(false);
      setFilter("");
      setToolsPanel(undefined);
    }
  }, [tab.sourceRevision]);
  const listModes = [
    { id: "files", label: translate("文件", "Files") },
    {
      id: "changes",
      label: translate("变更 {0}", "Changes {0}", git?.value?.files.length ?? changes.length),
    },
    { id: "artifacts", label: translate("产物", "Artifacts") },
    { id: "sources", label: translate("来源", "Sources") },
  ] as const;
  const listPanel = useId();
  const [searchResults, setSearchResults] = useState<Entry[]>([]);
  const [searching, setSearching] = useState(false);
  useEffect(() => {
    let active = true;
    setSearchResults([]);
    if (!filter.trim() || list !== "files" || !cwd) {
      setSearching(false);
      return;
    }
    setSearching(true);
    const timer = setTimeout(() => {
      void invoke<Entry[]>("search_workspace_files", { cwd, query: filter.trim() })
        .then((entries) => {
          if (active) {
            setSearchResults(entries);
            setListError("");
          }
        })
        .catch((e) => {
          if (active) setListError(errorText(e));
        })
        .finally(() => {
          if (active) setSearching(false);
        });
    }, 180);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [cwd, filter, list, refreshVersion]);

  const [listError, setListError] = useState("");
  const files = tab.files ?? [];
  const active = files.find((file) => file.id === tab.activeFileId);
  const [fileActivation, setFileActivation] = useState(0);
  const documentKey = JSON.stringify([active?.id, active?.diff, active?.view, fileActivation]);
  const selected = active?.path ?? "";
  const activeWantsPreview =
    !!active && initialFileView(selected, active.diff, active.view) === "preview";
  const extensionWanted =
    extensionEnabled &&
    !sourceMode &&
    (!!toolsPanel ||
      !!panelLayout.panel ||
      panelLayout.pending ||
      (!!active &&
        !active.gitDiff &&
        !activeWantsPreview &&
        extensionEditorFile(active.path, active.diff)));
  const extensionActive =
    extensionWanted &&
    connectedHost?.id === extensionState?.id &&
    (connectedHost?.document === documentKey ||
      (!!active && !!connectedHost && shownHost.current === connectedHost.id));
  useLayoutEffect(() => {
    // Once the native editor owns the view, navigate in place without another handoff.
    shownHost.current = extensionActive ? connectedHost?.id : undefined;
  }, [extensionActive, connectedHost?.id]);
  const backgroundExtensions = extensionEnabled && !extensionActive;
  const retainPreview = !!toolsPanel || !!panelLayout.panel || panelLayout.pending;
  const nativeSidebar = extensionActive && !!panelLayout.panel;
  const fixedNativeLayout = !source && desktop && /Mac/.test(navigator.platform);
  const nativeDockSidebar = fixedNativeLayout && !!panelLayout.panel;
  const sidebarShown = !filesCollapsed || nativeSidebar || nativeDockSidebar;
  const collapseSidebar = () => {
    setFilesCollapsed(true);
    setToolsPanel(undefined);
  };
  const SidebarIcon = layout.files === "right" ? PanelRight : PanelLeft;
  const inlineGitLens =
    fixedNativeLayout && (toolsPanel === "gitlens" || panelLayout.panel === "gitlens");
  const sidebarMin = Math.min(170, sidebarMax);
  const filesWidth = Math.min(Math.max(preferredFilesWidth, sidebarMin), sidebarMax);
  // The native layout needs its regions before it can acknowledge the handoff.
  const nativeEditorTarget = !(
    inlineGitLens &&
    (unsavedBasic ||
      !active ||
      active.gitDiff ||
      activeWantsPreview ||
      active.diff ||
      !extensionEditorFile(active.path))
  );
  const nativeEditorVisible = extensionActive && nativeEditorTarget;
  const nativeDock = useMemo(
    () =>
      fixedNativeLayout
        ? {
            side: layout.files,
            width: filesCollapsed && !nativeDockSidebar ? 0 : filesWidth,
            visible: nativeDockSidebar,
            inlineSidebar: inlineGitLens,
            editor: nativeEditorTarget,
            terminal: terminalVisible ? layout.terminal : undefined,
            terminalHeight,
          }
        : undefined,
    [
      fixedNativeLayout,
      layout.files,
      layout.terminal,
      filesWidth,
      filesCollapsed,
      inlineGitLens,
      nativeEditorTarget,
      nativeDockSidebar,
      terminalVisible,
      terminalHeight,
    ],
  );
  const nativeTerminal = useMemo(
    () =>
      /Mac/.test(navigator.platform) &&
      nativeSidebar &&
      terminalVisible &&
      layout.terminal === "bottom"
        ? { height: terminalHeight, sidebar: filesWidth }
        : undefined,
    [nativeSidebar, terminalVisible, layout.terminal, terminalHeight, filesWidth],
  );
  const activity = () => {
    if (!backgroundExtensions) return;
    setInteracting(true);
    idle();
  };
  const restartExtensions = () => {
    if (extensionState?.phase === "ready" && (unsavedBasic || extensionState.dirty?.length)) {
      useHub
        .getState()
        .notify(
          translate(
            "请先保存修改，再重新连接扩展",
            "Please save your changes and reconnect the extension first.",
          ),
        );
      return;
    }
    const close = extensionState?.id
      ? call("editor_extensions_close", { id: extensionState.id })
      : Promise.resolve();
    void close
      .catch(() => {})
      .then(() => {
        setConnectedHost(undefined);
        setExtensionRetry((value) => value + 1);
        setExtensionEnabled(true);
        setExtensionStarted(true);
      });
  };
  const startExtensions = () => {
    if (["stopped", "unresponsive", "paused"].includes(extensionState?.phase || ""))
      restartExtensions();
    setExtensionEnabled(true);
    setExtensionStarted(true);
  };
  useEffect(() => {
    if (extensionState?.phase === "ready") setEditorExtensionsEnabled(cwd, true);
  }, [cwd, extensionState?.phase]);
  const togglePanel = (panel: ExtensionPanel) => {
    if (toolsPanel === panel && !extensionState?.message) setToolsPanel(undefined);
    else {
      startExtensions();
      setToolsPanel(panel);
    }
  };
  const refreshGitLens = () => {
    if (extensionState?.phase !== "ready" || !extensionActive) return restartExtensions();
    return editorAction(tab.id, "gitlensRefresh").then(() => {});
  };
  const preparingExtensions =
    extensionStarted && (!extensionState || extensionState.phase === "starting");
  const gitLensOpen = toolsPanel === "gitlens";
  const manageExtensions = translate(
    "安装和管理 VS Code 扩展",
    "Install and manage VS Code extensions",
  );
  const closeGitLens = translate("收起 GitLens", "Close GitLens");
  const extensionButton =
    desktop && !source && cwd ? (
      <ToolIconButton
        className="icon-button"
        aria-label={gitLensOpen ? closeGitLens : manageExtensions}
        aria-pressed={toolsPanel === "extensions" || gitLensOpen}
        aria-busy={preparingExtensions || undefined}
        tooltipContent={
          preparingExtensions ? <ExtensionPreparationTooltip state={extensionState} /> : undefined
        }
        tooltip={
          extensionState?.message ||
          (gitLensOpen
            ? closeGitLens
            : toolsPanel === "extensions" && !extensionActive
              ? translate(
                  "正在连接 VS Code 扩展管理，文件可继续编辑",
                  "Connecting VS Code extension management, files can continue editing",
                )
              : toolsPanel === "extensions"
                ? translate("收起扩展管理", "Collapse extension management.")
                : manageExtensions)
        }
        onClick={() => (gitLensOpen ? setToolsPanel(undefined) : togglePanel("extensions"))}
      >
        {preparingExtensions ||
        (toolsPanel === "extensions" && !extensionActive && !extensionState?.message) ? (
          <LoaderCircle size={15} className="spin" aria-hidden="true" />
        ) : (
          <Blocks size={15} />
        )}
      </ToolIconButton>
    ) : null;
  const searchButton =
    desktop && !source && cwd ? (
      <ToolIconButton
        className="icon-button"
        aria-label={translate("搜索项目内容", "Search project content")}
        aria-pressed={toolsPanel === "search"}
        tooltip={
          toolsPanel === "search" && !extensionActive
            ? extensionState?.message ||
              translate(
                "正在连接 VS Code 项目搜索，文件可继续编辑",
                "Connecting to VS Code search, files can continue editing",
              )
            : toolsPanel === "search"
              ? translate("收起项目搜索", "Collapse project search")
              : translate("搜索项目内容", "Search project content")
        }
        onClick={() => togglePanel("search")}
      >
        <Search size={15} />
      </ToolIconButton>
    ) : null;
  const fileTabs = useRef<HTMLDivElement>(null);
  const open = (path: string, diff = false) => {
    useToolDock.getState().openFile({ cwd, sessionId, path, diff });
    if (active?.path === path && extensionActive) setFileActivation((value) => value + 1);
    if (diff) setList("changes");
  };
  const openGitDiff = useCallback(
    ({ path, gitDiff }: { path: string; gitDiff: GitDiff }) => {
      setToolsPanel(undefined);
      useToolDock.getState().openFile({ cwd, sessionId, path, diff: true, gitDiff });
      setList("changes");
    },
    [cwd, sessionId],
  );
  useLayoutEffect(() => {
    const strip = fileTabs.current;
    const selectedTab = strip?.querySelector('.workspace-file-tab[data-selected="true"]');
    if (!visible || !strip || !selectedTab) return;
    const viewport = strip.getBoundingClientRect();
    const item = selectedTab.getBoundingClientRect();
    const offset =
      item.left < viewport.left || item.width > viewport.width
        ? item.left - viewport.left
        : Math.max(0, item.right - viewport.right);
    if (offset) strip.scrollLeft += offset;
  }, [active?.id, visible]);
  useLayoutEffect(() => {
    const strip = fileTabs.current;
    if (!visible || !strip) return;
    const updateShadow = () => {
      const { scrollLeft, scrollWidth, clientWidth } = strip;
      const hasHiddenTabsOnRight = scrollWidth - clientWidth - scrollLeft > 1;
      strip.toggleAttribute("data-scroll-shadow", scrollLeft > 1 && hasHiddenTabsOnRight);
    };
    const resize = new ResizeObserver(updateShadow);
    resize.observe(strip);
    strip.addEventListener("scroll", updateShadow, { passive: true });
    updateShadow();
    return () => {
      resize.disconnect();
      strip.removeEventListener("scroll", updateShadow);
    };
  }, [tab.files, visible]);
  useEffect(() => {
    if (active?.diff) setList("changes");
  }, [active?.id, active?.diff]);
  async function directory(path: string) {
    const entries = await invoke<Entry[]>("list_workspace_files", { cwd, path });
    setTree((t) => ({ ...t, [path]: entries }));
  }
  const refreshing = useRef<Promise<void> | null>(null);
  const refreshPending = useRef<RefreshMode | undefined>(undefined);
  const latestRefresh = useRef(refresh);
  latestRefresh.current = refresh;
  function refresh(mode: RefreshMode = "fresh") {
    if (!visible || !cwd || source?.online === false) return;
    if (refreshing.current) {
      if (
        !refreshPending.current ||
        refreshPriority[mode] > refreshPriority[refreshPending.current]
      )
        refreshPending.current = mode;
      return refreshing.current;
    }
    setRefreshVersion((version) => version + 1);
    setListError("");
    const reads: Promise<void>[] = ["", ...expanded].map(directory);
    if (mode !== "files") {
      reads.push(
        invoke<{ files: Changed[]; branch: string } | null>("git_changes", {
          cwd,
          ...(mode === "fresh" ? { fresh: true } : {}),
          ...(mode === "observed" ? { cachedOnly: true } : {}),
        }).then((result) => {
          if (result) setGitState({ ...result, worktree });
        }),
      );
    }
    if (localGit && (mode !== "files" || checkout === undefined)) {
      reads.push(
        workbenchGit<GitCheckout | null>(cwd, "context").then(
          (value) => {
            setCheckoutRead({ scope: worktree, value });
          },
          () => {},
        ),
      );
    }
    if (localChanges) {
      reads.push(
        workbenchGit<GitRepository | null>(cwd, "status").then(
          (value) => setGitRead({ worktree, value }),
          (error) =>
            setGitRead((previous) => ({
              worktree,
              value: previous?.worktree === worktree ? previous.value : undefined,
              error: errorText(error),
            })),
        ),
      );
    }
    refreshing.current = Promise.allSettled(reads)
      .then((results) => {
        const failed = results.find((result) => result.status === "rejected");
        if (failed) setListError(errorText(failed.reason));
      })
      .finally(() => {
        refreshing.current = null;
        if (refreshPending.current) {
          const pending = refreshPending.current;
          refreshPending.current = undefined;
          return latestRefresh.current(pending);
        }
      });
    return refreshing.current;
  }
  function refreshSidebar() {
    if (list === "artifacts") return artifacts.refresh();
    if (list === "sources") return setSourceRevision((value) => value + 1);
    if (list === "changes") return refresh("fresh");
    return refresh(localGit ? "cached" : "files");
  }
  const priorBusy = useRef(busy);
  const remoteChange = source?.session.messages.findLast((message) => message.fileChanges);
  const remoteReceipt =
    remoteChange &&
    JSON.stringify([remoteChange.id, remoteChange.fileChangeCount, remoteChange.fileChanges]);
  const priorRemoteReceipt = useRef(remoteReceipt);
  useEffect(() => {
    if (visible && !document.hidden) {
      if (showGit && remoteReceipt && remoteReceipt !== priorRemoteReceipt.current)
        void latestRefresh.current("observed");
      else if (priorBusy.current && !busy)
        void latestRefresh.current(source && showGit ? "fresh" : "files");
    }
    priorBusy.current = busy;
    priorRemoteReceipt.current = remoteReceipt;
  }, [busy, visible, showGit, source?.deviceId, remoteReceipt]);
  useEffect(() => {
    if (visible && !document.hidden)
      void latestRefresh.current(!showGit ? "files" : source ? "fresh" : "cached");
  }, [worktree, visible, showGit, source?.online]);
  const priorList = useRef(list);
  useEffect(() => {
    if (priorList.current === "files" && list === "changes" && visible && !document.hidden)
      void latestRefresh.current("fresh");
    priorList.current = list;
  }, [list, visible]);
  useEffect(() => {
    if (!visible || !showGit || !cwd || source) return;
    let disposed = false;
    let stop: (() => void) | undefined;
    void watchGitChanges(cwd, ({ files, branch }) => {
      if (disposed || document.hidden) return;
      setGitState({ worktree, files, branch: branch || "" });
      void latestRefresh.current("files");
    }).then((unsubscribe) => {
      if (disposed) unsubscribe?.();
      else stop = unsubscribe;
    });
    return () => {
      disposed = true;
      stop?.();
    };
  }, [cwd, worktree, visible, showGit]);
  useEffect(() => {
    if (!visible) return;
    const refreshVisible = (mode: RefreshMode) => {
      if (!document.hidden) void latestRefresh.current(mode);
    };
    let lastFocus = -Infinity;
    const focused = () => {
      if (document.hidden || performance.now() - lastFocus < 1000) return;
      lastFocus = performance.now();
      refreshVisible(showGit ? "fresh" : "files");
    };
    const changed = (event: Event) => {
      const {
        cwd: directory,
        sessionId: owner,
        gitReady,
        worktreeChanged,
      } = (
        event as CustomEvent<{
          sessionId?: string;
          cwd?: string;
          gitReady?: boolean;
          worktreeChanged?: boolean;
        }>
      ).detail ?? {};
      if (worktreeChanged === false) return;
      if (directory ? directory !== cwd || !!source : owner && owner !== sessionId) return;
      refreshVisible(
        !showGit && event.type !== "lumo:project-git-change"
          ? "files"
          : gitReady
            ? "observed"
            : "fresh",
      );
    };
    window.addEventListener("lumo:files-changed", changed);
    window.addEventListener("lumo:project-git-change", changed);
    window.addEventListener("focus", focused);
    document.addEventListener("visibilitychange", focused);
    return () => {
      window.removeEventListener("lumo:files-changed", changed);
      window.removeEventListener("lumo:project-git-change", changed);
      window.removeEventListener("focus", focused);
      document.removeEventListener("visibilitychange", focused);
    };
  }, [cwd, sessionId, source?.deviceId, visible, showGit]);
  useEffect(() => {
    if (!visible) return;
    const timer = setInterval(
      () => {
        if (!document.hidden) void latestRefresh.current("files");
      },
      busy ? 4000 : 30000,
    );
    return () => clearInterval(timer);
  }, [visible, busy]);
  const matches = (entry: Entry) =>
    !filter || entry.directory || entry.path.toLowerCase().includes(filter.toLowerCase());
  const changedPaths = useMemo(() => new Map(changes.map((c) => [c.path, c])), [changes]);
  const activeHasChanges =
    !!active && (changedPaths.has(active.path) || !!active.dirty || !!active.diffRunId);
  const selectFile = (file: FileTab) => {
    if (sourceMode) setList(tab.artifactMessageId ? "artifacts" : "files");
    useToolDock.getState().selectFile(tab.id, file.id);
    // Selecting the current tab must also bring it back from native extension details.
    if (file.id === active?.id && extensionActive) {
      if (file.reveal)
        useToolDock.getState().patch(tab.id, {
          files: files.map((item) => (item.id === file.id ? { ...item, reveal: undefined } : item)),
        });
      setFileActivation((value) => value + 1);
    }
  };
  const changeView = (file: FileTab, view: "code" | "diff" | "preview") => {
    useToolDock.getState().patch(tab.id, {
      files: files.map((item) =>
        item.id === file.id ? { ...item, view, diff: view === "diff", reveal: undefined } : item,
      ),
    });
    if (view === "code" && extensionActive) setFileActivation((value) => value + 1);
  };
  const renderTree = (path: string, depth = 0): React.ReactNode =>
    (tree[path] || []).filter(matches).map((entry) => (
      <div key={entry.path}>
        <FileClipboardMenu
          target={{ cwd, path: entry.path, directory: entry.directory, sessionId }}
        >
          <UiButton
            className={`workspace-file-row ${selected === entry.path ? "selected" : ""}`}
            style={{ paddingLeft: 8 + depth * 12 }}
            title={entry.path}
            aria-expanded={entry.directory ? expanded.has(entry.path) : undefined}
            onClick={() => {
              if (!entry.directory) {
                open(entry.path);
                return;
              }
              if (!expanded.has(entry.path))
                void directory(entry.path).catch((e) => setListError(errorText(e)));
              setExpanded((previous) => {
                const next = new Set(previous);
                if (next.has(entry.path)) next.delete(entry.path);
                else next.add(entry.path);
                return next;
              });
            }}
          >
            {entry.directory ? (
              expanded.has(entry.path) ? (
                <ChevronDown size={12} />
              ) : (
                <ChevronRight size={12} />
              )
            ) : (
              <span className="file-indent" />
            )}
            <FileTypeIcon
              path={entry.path}
              directory={entry.directory}
              expanded={expanded.has(entry.path)}
            />
            <span>{entry.name}</span>
            {changedPaths.get(entry.path) && (
              <b className="file-status">{changedPaths.get(entry.path)!.status}</b>
            )}
          </UiButton>
        </FileClipboardMenu>
        {entry.directory && expanded.has(entry.path) && renderTree(entry.path, depth + 1)}
      </div>
    ));
  const terminalButton =
    desktop && !source && cwd ? (
      <ToolIconButton
        ref={terminalToggle}
        className="icon-button"
        tooltip={
          terminalVisible
            ? translate("收起项目终端", "Collapse project terminal")
            : translate("打开项目终端", "Open project terminal.")
        }
        aria-expanded={terminalVisible}
        aria-controls={terminalId ? terminalRegion : undefined}
        onClick={() => {
          if (!terminalId) setTerminalId(crypto.randomUUID());
          setTerminalVisible((value) => !value);
        }}
      >
        <Terminal size={15} aria-hidden="true" />
      </ToolIconButton>
    ) : null;
  return (
    <div
      className="file-workbench"
      data-files-side={layout.files}
      onKeyDownCapture={activity}
      onWheelCapture={activity}
      onPointerDownCapture={() => {
        if (backgroundExtensions) {
          pointerHeld.current = true;
          activity();
        }
      }}
      onCompositionStartCapture={() => {
        composing.current = true;
        activity();
      }}
      onCompositionEndCapture={() => {
        composing.current = false;
        idle();
      }}
    >
      {editingLayout && (
        <FileWorkbenchLayoutEditor
          layout={layout}
          onChange={changeLayout}
          onClose={() => {
            setEditingLayout(false);
            layoutToggle.current?.focus();
          }}
        />
      )}

      <FileToolbarProvider>
        <header className="workspace-file-header">
          {browseDirectories.length > 1 && (
            <Select
              label={translate("查看项目目录", "View Item Directory")}
              className="workspace-directory-switch"
              value={cwd}
              options={browseDirectories.map((root) => ({ value: root.path, label: root.name }))}
              onValueChange={(path) =>
                browseDirectory(path, browseDirectories.find((root) => root.path === path)?.name)
              }
            />
          )}
          {files.length > 0 && (
            <div
              ref={fileTabs}
              className="workspace-file-tabs"
              role="tablist"
              aria-label={translate("已打开文件", "Open File")}
              onKeyDown={(event) => {
                if (
                  !["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key) ||
                  (event.target as HTMLElement).getAttribute("role") !== "tab"
                )
                  return;
                event.preventDefault();
                const index = files.findIndex((file) => file.id === active?.id);
                const next =
                  event.key === "Home"
                    ? 0
                    : event.key === "End"
                      ? files.length - 1
                      : (index + (event.key === "ArrowRight" ? 1 : -1) + files.length) %
                        files.length;
                selectFile(files[next]);
                document
                  .getElementById("file-tab-" + files[next].id)
                  ?.focus({ preventScroll: true });
              }}
            >
              {files.map((file) => {
                const name = file.path.split(/[\\/]/).pop();
                const current = file.id === active?.id;
                return (
                  <div className="workspace-file-tab" key={file.id} data-selected={current}>
                    <UiButton
                      role="tab"
                      id={"file-tab-" + file.id}
                      aria-controls={"file-pane-" + file.id}
                      aria-selected={current && !sourceMode}
                      tabIndex={current ? 0 : -1}
                      title={file.path}
                      onClick={() => selectFile(file)}
                    >
                      <FileTypeIcon path={file.path} />
                      <span>
                        {name}
                        {file.diffRunId
                          ? translate(" · 执行前后", " :: Before and after implementation")
                          : file.gitDiff
                            ? ` · ${gitDiffLabel(file.gitDiff)}`
                            : ""}
                      </span>
                    </UiButton>
                    <ToolIconButton
                      className="workspace-file-tab-close"
                      data-dirty={file.dirty || undefined}
                      tooltip={translate("关闭标签页：{0}", "Close Tab: {0}", name)}
                      onClick={async () => {
                        if (
                          file.dirty &&
                          !window.confirm(
                            translate(
                              "此文件有未保存修改，确定关闭标签页？",
                              "This file has unsaved changes, are you sure to close the tab?",
                            ),
                          )
                        )
                          return;
                        if (
                          !file.gitDiff &&
                          extensionEnabled &&
                          extensionState?.phase === "ready" &&
                          extensionStarted &&
                          extensionEditorFile(file.path)
                        ) {
                          try {
                            if (
                              !(
                                await editorAction<{ closed: boolean }>(tab.id, "close", {
                                  path: file.path,
                                  discard: !!file.dirty,
                                })
                              ).closed
                            )
                              return;
                          } catch (error) {
                            useHub.getState().notify(errorText(error));
                            return;
                          }
                        }
                        useToolDock.getState().closeFile(tab.id, file.id);
                        const next = useToolDock
                          .getState()
                          .tabs.find((viewer) => viewer.id === tab.id)?.activeFileId;
                        if (next)
                          document
                            .getElementById("file-tab-" + next)
                            ?.focus({ preventScroll: true });
                      }}
                    >
                      {file.dirty && (
                        <i
                          className="workspace-file-dirty"
                          role="img"
                          aria-label={translate(
                            "有未保存的修改",
                            "There are unsaved modifications.",
                          )}
                        />
                      )}
                      <X className="workspace-file-close-icon" size={13} aria-hidden="true" />
                    </ToolIconButton>
                  </div>
                );
              })}
            </div>
          )}
          <div className="workspace-toolbar-slot">
            <FileToolbarHeader>
              <div className="workspace-layout-actions">
                {layoutButton}
                <ToolIconButton
                  className="icon-button workspace-files-toggle"
                  tooltip={
                    sidebarShown
                      ? translate("折叠文件列表", "Collapse file list")
                      : translate("展开文件列表", "Expand file list")
                  }
                  aria-expanded={sidebarShown}
                  aria-controls={sidebarId}
                  onClick={() => (sidebarShown ? collapseSidebar() : setFilesCollapsed(false))}
                >
                  <SidebarIcon size={15} aria-hidden="true" />
                </ToolIconButton>
              </div>
            </FileToolbarHeader>
          </div>
        </header>
        <div className="workspace-file-body" data-native-dock={fixedNativeLayout || undefined}>
          <div
            ref={editorArea}
            className="workspace-editor-area"
            data-terminal-position={layout.terminal}
            data-native-sidebar={(!fixedNativeLayout && nativeSidebar) || undefined}
            style={{ "--native-sidebar-width": `${filesWidth}px` } as CSSProperties}
          >
            <section
              className="workspace-viewer"
              aria-label={translate("文件查看器", "File viewer")}
              aria-busy={
                (extensionActive &&
                  (connectedHost?.document !== documentKey ||
                    panelLayout.pending ||
                    toolsPanel !== panelLayout.panel)) ||
                undefined
              }
              data-native-tools={desktop || undefined}
              data-terminal-cutout={!!nativeTerminal || undefined}
            >
              {(!nativeEditorVisible ||
                (retainPreview &&
                  !!active &&
                  (activeWantsPreview || !extensionEditorFile(active.path, active.diff)))) &&
                files
                  .filter((file) => !file.gitDiff)
                  .map((file) => (
                    <FileEditor
                      key={file.id}
                      file={file}
                      viewerId={tab.id}
                      cwd={cwd}
                      sessionId={sessionId}
                      active={!nativeEditorVisible && !sourceMode && file.id === active?.id}
                      visible={
                        visible && !sourceMode && !nativeEditorVisible && file.id === active?.id
                      }
                      refresh={refresh}
                      refreshVersion={refreshVersion}
                      terminalButton={file.id === active?.id ? terminalButton : null}
                      extensionButton={extensionButton}
                      searchButton={searchButton}
                      nativeDirty={!!extensionState?.dirty?.includes(file.path)}
                      knownChanges={changedPaths.has(file.path)}
                      retainPreview={retainPreview && file.id === active?.id}
                      onBasicBlock={reportBasicBlock}
                      onLocationReady={reportLocation}
                    />
                  ))}
              {!sourceMode && !nativeEditorVisible && active?.gitDiff && (
                <FileGitDiff
                  key={active.id}
                  id={active.id}
                  cwd={cwd}
                  path={active.path}
                  diff={active.gitDiff}
                  revision={refreshVersion}
                  toolbar={
                    <FileToolbar
                      extensions={extensionButton}
                      search={searchButton}
                      terminal={terminalButton}
                      refresh={
                        <RefreshButton
                          title={translate("刷新差异", "Refresh diff")}
                          onRefresh={refresh}
                        />
                      }
                    />
                  }
                />
              )}
              {extensionEnabled && extensionStarted && (
                <Suspense fallback={null}>
                  <ExtensionWorkbench
                    key={extensionRetry}
                    cwd={cwd}
                    tab={tab}
                    visible={visible}
                    active={extensionWanted}
                    shown={extensionActive}
                    allowActivation={
                      (fixedNativeLayout && toolsPanel === "gitlens") ||
                      (!unsavedBasic && !interacting && (!!toolsPanel || !basicBlocked))
                    }
                    warmGitLens={
                      fixedNativeLayout && visible && !filesCollapsed && showGit && !!checkout
                    }
                    panel={toolsPanel}
                    documentKey={documentKey}
                    onPanelChange={setToolsPanel}
                    onPanelLayout={reportPanelLayout}
                    sidebarWidth={filesWidth}
                    onSidebarWidth={setFilesWidth}
                    trackSidebar={
                      !inlineGitLens &&
                      (fixedNativeLayout || (terminalVisible && layout.terminal === "bottom"))
                    }
                    terminal={nativeTerminal}
                    dock={nativeDock}
                    getLocation={getLocation}
                    onStateChange={setExtensionState}
                    onPrepared={setConnectedHost}
                    toolbar={
                      nativeEditorVisible && (
                        <FileToolbar
                          modes={
                            active &&
                            !active.gitDiff && (
                              <>
                                {(activeHasChanges || previewKind(active.path) !== "code") && (
                                  <UiButton
                                    aria-pressed={!active.diff}
                                    onClick={() => changeView(active, "code")}
                                  >
                                    {translate("代码", "Code")}
                                  </UiButton>
                                )}
                                {activeHasChanges && (
                                  <UiButton
                                    aria-pressed={!!active.diff}
                                    onClick={() => changeView(active, "diff")}
                                  >
                                    {translate("差异", "Diff")}
                                  </UiButton>
                                )}
                                {previewKind(active.path) !== "code" && (
                                  <UiButton
                                    disabled={active.dirty}
                                    onClick={() => changeView(active, "preview")}
                                  >
                                    {translate("预览", "Preview")}
                                  </UiButton>
                                )}
                              </>
                            )
                          }
                          extensions={extensionButton}
                          search={searchButton}
                          reveal={
                            active &&
                            !active.gitDiff && <RevealFileButton cwd={cwd} path={active.path} />
                          }
                          terminal={terminalButton}
                          reference={
                            active &&
                            !active.gitDiff &&
                            sessionId && (
                              <FileReferenceButton target={{ cwd, path: active.path, sessionId }} />
                            )
                          }
                          refresh={
                            <RefreshButton
                              title={translate("刷新文件与变更", "Refresh files and changes")}
                              onRefresh={refresh}
                            />
                          }
                          save={
                            <ToolIconButton
                              className="icon-button"
                              tooltip={translate("保存全部文件", "Save All Files")}
                              disabled={!files.some((file) => file.dirty)}
                              onClick={() =>
                                void editorAction(tab.id, "save").catch((error) =>
                                  useHub.getState().notify(errorText(error)),
                                )
                              }
                            >
                              <Save size={15} />
                            </ToolIconButton>
                          }
                          empty={!active}
                        />
                      )
                    }
                    onFallback={() => {
                      reportPanelLayout(undefined, false);
                      setConnectedHost(undefined);
                      setExtensionStarted(false);
                      void refresh("files");
                    }}
                  />
                </Suspense>
              )}
              {sourceMode && (
                <SourcePreview
                  key={sourceRevision}
                  sessionId={sessionId}
                  selected={selectedSource}
                  visible={visible}
                />
              )}
              {!sourceMode && !active && !nativeEditorVisible && (
                <>
                  <FileToolbar
                    empty
                    terminal={terminalButton}
                    extensions={extensionButton}
                    search={searchButton}
                    refresh={
                      <RefreshButton
                        title={translate("刷新文件与变更", "Refresh files and changes")}
                        onRefresh={refresh}
                      />
                    }
                  />
                  <div className="tool-empty workspace-file-empty">
                    <Folder size={30} />
                    <strong>{translate("选择文件查看", "Select file to view.")}</strong>
                    <span>
                      {translate(
                        "从文件列表打开代码、差异或任务产物",
                        "Open code, discrepancy or task product from file list",
                      )}
                    </span>
                  </div>
                </>
              )}
            </section>
            {terminalId && (
              <section
                id={terminalRegion}
                className="workspace-inline-terminal"
                aria-label={translate("项目终端", "Project terminal")}
                hidden={!terminalVisible}
                style={layout.terminal === "bottom" ? { height: terminalHeight } : undefined}
              >
                {terminalVisible && layout.terminal === "bottom" && (
                  <ResizeHandle
                    label={translate("调整项目终端高度", "Adjust project terminal height")}
                    orientation="horizontal"
                    value={terminalHeight}
                    min={terminalMinHeight}
                    max={terminalMaxHeight}
                    reverse
                    onChange={setPreferredTerminalHeight}
                  />
                )}
                <div className="workspace-inline-terminal-body">
                  <TerminalWorkspace
                    cwd={cwd}
                    sessionId={sessionId}
                    terminalId={terminalId}
                    visible={visible && terminalVisible}
                    heading={translate("项目终端", "Project terminal")}
                    onCollapse={() => {
                      setTerminalVisible(false);
                      terminalToggle.current?.focus();
                    }}
                  />
                </div>
              </section>
            )}
          </div>
          {sidebarShown && (fixedNativeLayout || !nativeSidebar) && (
            <ResizeHandle
              label={translate(
                "调整产物与来源列表宽度",
                "Adjust the width of the list of products and sources",
              )}
              value={filesWidth}
              min={sidebarMin}
              max={sidebarMax}
              reverse={layout.files === "right"}
              onChange={setFilesWidth}
              onCollapse={collapseSidebar}
            />
          )}
          <aside
            id={sidebarId}
            className="workspace-file-sidebar"
            hidden={
              !sidebarShown || (!fixedNativeLayout && nativeSidebar && !panelLayout.keepFiles)
            }
            data-native-placeholder={
              (fixedNativeLayout && nativeSidebar && !inlineGitLens) || undefined
            }
            data-panel-overlay={
              (nativeSidebar && panelLayout.keepFiles && !inlineGitLens) || undefined
            }
            style={{ width: filesWidth }}
            aria-label={translate("文件列表", "File List")}
          >
            {!filesCollapsed && (
              <div className="workspace-file-sidebar-header">
                <div
                  className="workspace-list-modes"
                  role="tablist"
                  aria-label={translate("文件列表范围", "File list range.")}
                  onKeyDown={(event) => {
                    if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
                    event.preventDefault();
                    const current = listModes.findIndex((mode) => mode.id === list);
                    const index =
                      event.key === "Home"
                        ? 0
                        : event.key === "End"
                          ? listModes.length - 1
                          : (current + (event.key === "ArrowRight" ? 1 : -1) + listModes.length) %
                            listModes.length;
                    const mode = listModes[index].id;
                    if (mode !== "changes" && toolsPanel === "gitlens") setToolsPanel(undefined);
                    setList(mode);
                    setFilter("");
                    document.getElementById(`${listPanel}-${mode}`)?.focus({ preventScroll: true });
                  }}
                >
                  {listModes.map((mode) => (
                    <UiButton
                      key={mode.id}
                      role="tab"
                      id={`${listPanel}-${mode.id}`}
                      aria-controls={listPanel}
                      aria-selected={list === mode.id}
                      tabIndex={list === mode.id ? 0 : -1}
                      onClick={() => {
                        if (mode.id !== "changes" && toolsPanel === "gitlens")
                          setToolsPanel(undefined);
                        setList(mode.id);
                        setFilter("");
                      }}
                    >
                      {mode.label}
                    </UiButton>
                  ))}
                </div>
                <RefreshButton
                  title={translate(
                    "刷新{0}",
                    "Refresh {0}",
                    list === "changes"
                      ? translate("变更", "Changes")
                      : listModes.find((mode) => mode.id === list)?.label,
                  )}
                  loading={list === "artifacts" && artifacts.loading}
                  onRefresh={refreshSidebar}
                />
              </div>
            )}
            {!filesCollapsed && !localChanges && (
              <>
                <UiInput
                  aria-label={
                    list === "artifacts"
                      ? translate("搜索会话产物", "Search for Session Products")
                      : sourceMode
                        ? translate("搜索来源", "Searching Sources")
                        : translate("筛选文件", "Filtering Files")
                  }
                  placeholder={
                    list === "artifacts"
                      ? translate(
                          "搜索产物或本轮需求…",
                          "Search product or current round demand...",
                        )
                      : sourceMode
                        ? translate("搜索来源文件…", "Search for Source File...")
                        : translate("筛选文件…", "Filter File...")
                  }
                  value={filter}
                  onChange={(e) => setFilter(e.target.value)}
                />
                <div
                  className="workspace-file-tree"
                  role="tabpanel"
                  id={listPanel}
                  aria-labelledby={`${listPanel}-${list}`}
                >
                  {listError && list !== "artifacts" && !sourceMode && (
                    <>
                      <MessageFeedback>{listError}</MessageFeedback>
                      <p className="workspace-list-empty">
                        {translate(
                          "暂时无法读取目录，请刷新重试。",
                          "Could not read the directory. Refresh to try again.",
                        )}
                      </p>
                    </>
                  )}
                  {list === "files" ? (
                    filter.trim() ? (
                      <>
                        {searching && (
                          <p className="workspace-list-empty" role="status">
                            {translate("正在搜索…", "Searching…")}
                          </p>
                        )}
                        {!searching && !searchResults.length && !listError && (
                          <p className="workspace-list-empty">
                            {translate("没有匹配的文件", "No matching file")}
                          </p>
                        )}
                        {searchResults.map((entry) => (
                          <FileClipboardMenu
                            key={entry.path}
                            target={{
                              cwd,
                              path: entry.path,
                              directory: entry.directory,
                              sessionId,
                            }}
                          >
                            <UiButton
                              className={`workspace-file-row ${selected === entry.path ? "selected" : ""}`}
                              title={entry.path}
                              onClick={() => open(entry.path)}
                            >
                              <FileTypeIcon path={entry.path} directory={entry.directory} />
                              <span>{entry.path}</span>
                            </UiButton>
                          </FileClipboardMenu>
                        ))}
                      </>
                    ) : (
                      renderTree("")
                    )
                  ) : list === "artifacts" ? (
                    <div
                      className="conversation-artifact-list"
                      aria-label={translate("按对话轮次分组的产物", "Products by dialogue cycle")}
                    >
                      {artifacts.loading && (
                        <p className="workspace-list-empty" role="status">
                          {translate("正在读取会话产物…", "Reading Session Product...")}
                        </p>
                      )}
                      {artifacts.error && (
                        <MessageFeedback>
                          {translate(
                            "部分产物暂时无法读取，请重新打开产物列表重试。",
                            "Some products are temporarily unreadable. Please re-open the list of products and try again.",
                          )}
                        </MessageFeedback>
                      )}
                      {artifacts.groups.map((group) => {
                        const files = group.files.filter((file) =>
                          `${file.name} ${file.path} ${group.title}`
                            .toLocaleLowerCase()
                            .includes(filter.toLocaleLowerCase()),
                        );
                        if (!files.length) return null;
                        return (
                          <section
                            key={group.id}
                            aria-label={translate(
                              "第 {0} 轮产物",
                              "Deliverable for round {0}.",
                              group.round,
                            )}
                          >
                            <header title={group.title}>
                              <strong>
                                {translate("第 ", "Article ")}
                                {group.round}
                                {translate(" 轮", " Wheel")}
                              </strong>
                              <span>
                                {files.length}
                                {translate(" 个产物", " A product.")}
                              </span>
                              <small>{group.title}</small>
                            </header>
                            {files.map((file) => (
                              <UiButton
                                key={file.path}
                                className="workspace-artifact-row"
                                title={file.path}
                                aria-pressed={
                                  sameArtifactPath(selected, file.path, cwd) &&
                                  active?.artifactMessageId === file.messageId
                                }
                                onClick={() => {
                                  useToolDock.getState().openFile({
                                    cwd,
                                    sessionId,
                                    path: file.path,
                                    view: initialFileView(file.path, false, "preview"),
                                    artifactMessageId: file.messageId,
                                  });
                                }}
                              >
                                <FileTypeIcon path={file.path} />
                                <span>
                                  <strong>{file.name}</strong>
                                  <small>{file.extension}</small>
                                </span>
                              </UiButton>
                            ))}
                          </section>
                        );
                      })}
                      {!artifacts.loading &&
                        !artifacts.groups.some((group) =>
                          group.files.some((file) =>
                            `${file.name} ${file.path} ${group.title}`
                              .toLocaleLowerCase()
                              .includes(filter.toLocaleLowerCase()),
                          ),
                        ) && (
                          <p className="workspace-list-empty">
                            {filter
                              ? translate("没有匹配的产物", "There's no match.")
                              : translate("本会话暂无交付产物", "No deliverables for this session")}
                          </p>
                        )}
                    </div>
                  ) : sourceMode ? (
                    <div
                      className="conversation-source-list"
                      aria-label={translate("来源列表", "Source List")}
                    >
                      {filteredSources.map((source) => (
                        <UiButton
                          key={source.id}
                          className="workspace-artifact-row"
                          title={source.name}
                          aria-pressed={source.id === selectedSource?.id}
                          onClick={() =>
                            useToolDock.getState().patch(tab.id, { attachmentId: source.id })
                          }
                        >
                          {source.preview ? (
                            <img
                              className="workspace-source-thumbnail"
                              src={source.preview}
                              alt=""
                            />
                          ) : (
                            <FileTypeIcon path={source.name} />
                          )}
                          <span>
                            <strong>{source.name}</strong>
                            <small>{(source.size / 1024).toFixed(1)} KB</small>
                          </span>
                        </UiButton>
                      ))}
                      {!filteredSources.length && (
                        <p className="workspace-list-empty">
                          {filter
                            ? translate("没有匹配的来源", "No matching source")
                            : translate("本会话暂无来源文件", "No source files for this session")}
                        </p>
                      )}
                    </div>
                  ) : (
                    changes
                      .filter((file) => file.path.toLowerCase().includes(filter.toLowerCase()))
                      .map((file) => (
                        <UiButton
                          key={file.path}
                          className={`workspace-file-row status-${file.status} ${selected === file.path ? "selected" : ""}`}
                          title={file.path}
                          onClick={() => open(file.path, true)}
                        >
                          <FileTypeIcon path={file.path} />
                          <span>{file.path}</span>
                          <b className="file-status">{file.status}</b>
                        </UiButton>
                      ))
                  )}
                  {list === "changes" && !changes.length && (
                    <p className="workspace-list-empty">
                      {translate("没有文件变更", "No file changes")}
                    </p>
                  )}
                </div>
              </>
            )}
            {localGit && (
              <FileGitChanges
                key={worktree}
                id={localChanges ? listPanel : `${listPanel}-git`}
                cwd={cwd}
                sessionId={sessionId}
                visible={
                  visible && localChanges && !filesCollapsed && (!nativeSidebar || inlineGitLens)
                }
                result={git}
                filter={filter}
                onFilter={setFilter}
                selected={active}
                refresh={refresh}
                onDiff={openGitDiff}
                gitLensOpen={gitLensOpen}
                gitLensInline={fixedNativeLayout}
                gitLensReady={
                  nativeSidebar && panelLayout.panel === "gitlens" && !panelLayout.pending
                }
                gitLensError={extensionState?.message}
                refreshGitLens={refreshGitLens}
                onGitLens={() => (gitLensOpen ? setToolsPanel(undefined) : togglePanel("gitlens"))}
              />
            )}
          </aside>
        </div>
        <FileGitStatus
          key={worktree}
          anchor={editorArea}
          cwd={cwd}
          sessionId={sessionId}
          project={browseProject?.name || checkout?.name || ""}
          checkout={checkout}
          branch={branch}
          busy={
            busy ||
            unsavedBasic ||
            !!extensionState?.dirty?.length ||
            files.some((file) => file.dirty)
          }
          onWorktree={browseDirectory}
          onBranch={() => {
            if (active && nativeEditorVisible && !active.diff)
              void editorAction(tab.id, "open", { path: active.path, refresh: true }).catch(
                () => {},
              );
            window.dispatchEvent(
              new CustomEvent("lumo:project-git-change", {
                detail: { cwd, sessionId: sessionId || "" },
              }),
            );
          }}
        />
      </FileToolbarProvider>
    </div>
  );
}

function FileEditor({
  file,
  viewerId,
  cwd,
  sessionId,
  active,
  visible,
  refresh,
  refreshVersion,
  terminalButton,
  extensionButton,
  searchButton,
  nativeDirty,
  knownChanges,
  retainPreview,
  onBasicBlock,
  onLocationReady,
}: {
  file: FileTab;
  viewerId: string;
  cwd: string;
  sessionId?: string;
  active: boolean;
  visible: boolean;
  refresh: () => void | Promise<void>;
  refreshVersion: number;
  terminalButton: ReactNode;
  extensionButton?: ReactNode;
  searchButton?: ReactNode;
  nativeDirty: boolean;
  knownChanges: boolean;
  retainPreview: boolean;
  onBasicBlock: (id: string, blocked: boolean, dirty: boolean) => void;
  onLocationReady: (path: string, read: CodeLocationReader | undefined) => void;
}) {
  const source = useConversationSource();
  const invoke = source?.call || call;
  const selected = file.path;
  const artifactMessageId = source ? file.artifactMessageId : undefined;
  const permission = useHub(
    (s) => s.sessions.find((item) => item.id === sessionId)?.permissionMode,
  );
  const [editable, setEditable] = useState(false);
  const [paged, setPaged] = useState(false);
  const [content, setContent] = useState("");
  const [saved, setSaved] = useState("");
  const [original, setOriginal] = useState("");
  const [diffError, setDiffError] = useState("");
  const [checkpointDiff, setCheckpointDiff] = useState<CheckpointFilePreview>();
  const requestedView = initialFileView(selected, file.diff, file.view);
  const [view, setView] = useState(requestedView);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [previewVersion, setPreviewVersion] = useState(0);
  const [dark, setDark] = useState(document.documentElement.dataset.theme === "dark");
  const revision = useRef(0);
  const dirty = content !== saved;
  const latest = useRef({ content, dirty, saving });
  latest.current = { content, dirty, saving };
  const lastAutoRefresh = useRef(-1);
  const assetStamp = useRef("");
  const kind = previewKind(selected);
  useEffect(() => {
    if (
      !source &&
      active &&
      visible &&
      !loading &&
      !error &&
      kind === "markdown" &&
      view === "preview"
    )
      window.dispatchEvent(
        new CustomEvent("lumo:file-preview-ready", { detail: { sessionId, path: selected, cwd } }),
      );
  }, [source, active, visible, loading, error, kind, view, sessionId, selected, cwd]);
  const delimited = isDelimitedSpreadsheet(kind);
  const text = delimited || ["code", "markdown", "html"].includes(kind);
  const tableView = delimited && view === "preview";
  const previewable = kind !== "code";
  const hasChanges = loading
    ? knownChanges || !!file.diff || !!file.diffRunId
    : checkpointDiff
      ? checkpointDiff.binary || (checkpointDiff.before ?? "") !== (checkpointDiff.after ?? "")
      : !paged && !diffError && content !== original;
  const showingCheckpoint = view === "diff" && !!checkpointDiff;
  const fileReference = selected && sessionId ? { cwd, path: selected, sessionId } : undefined;
  const changeView = useCallback(
    (view: "code" | "diff" | "preview") => {
      setView(view);
      const viewer = useToolDock.getState().tabs.find((tab) => tab.id === viewerId);
      useToolDock.getState().patch(viewerId, {
        files: viewer?.files?.map((item) =>
          item.id === file.id ? { ...item, view, diff: view === "diff" } : item,
        ),
      });
    },
    [viewerId, file.id],
  );

  async function readText(path: string) {
    const [working, base] = await Promise.allSettled([
      invoke<string>("read_preview_file", { cwd, path, artifactMessageId }),
      invoke<string | null>("git_file_original", { cwd, path }),
    ]);
    if (working.status === "rejected") {
      if (base.status !== "fulfilled" || base.value == null) throw working.reason;
      const exists = await invoke<number>("read_preview_size", {
        cwd,
        path,
        artifactMessageId,
      }).then(
        () => true,
        () => false,
      );
      if (exists) throw working.reason;
    }
    return {
      value: working.status === "fulfilled" ? working.value : "",
      original: base.status === "fulfilled" ? (base.value ?? "") : "",
      diffError: base.status === "rejected" ? errorText(base.reason) : "",
      removed: working.status === "rejected",
    };
  }
  async function readAssetStamp() {
    const page = await invoke<{ bytes: number; revision?: string }>("read_preview_page", {
      cwd,
      path: selected,
      artifactMessageId,
      offset: 0,
      maxBytes: 1,
      workspaceOnly: false,
      text: false,
    });
    return JSON.stringify([page.revision, page.bytes]);
  }
  async function reloadFile(silent = false) {
    if (!selected || saving) return;
    if (
      dirty &&
      (silent ||
        !window.confirm(
          translate(
            "当前文件有未保存的修改，是否放弃修改并重新读取文件？",
            "Does the current file have unsaved changes, discard and reread the file?",
          ),
        ))
    )
      return;
    const current = ++revision.current;
    let changed = false;
    if (text && !paged) {
      const next = await readText(selected).catch((reason) => {
        if (!tableView) throw reason;
        if (revision.current === current) {
          setError(errorText(reason));
          setPreviewVersion((version) => version + 1);
        }
        return undefined;
      });
      if (!next) return;
      if (revision.current !== current) return;
      // A user may start editing or saving while the filesystem read is pending.
      if (
        silent &&
        (latest.current.dirty || latest.current.saving || latest.current.content !== content)
      )
        return;
      changed = next.value !== content;
      setSaved(next.value);
      if (latest.current.content === content) setContent(next.value);
      setOriginal(next.original);
      setDiffError(next.diffError);
      if (next.removed) setView("diff");
    } else {
      const stamp = await readAssetStamp();
      if (revision.current !== current) return;
      changed = stamp !== assetStamp.current;
      assetStamp.current = stamp;
    }
    setError("");
    if (!silent || changed) setPreviewVersion((version) => version + 1);
  }
  useEffect(() => {
    const path = selected;
    const diffRunId = file.diffRunId;
    async function load() {
      const current = ++revision.current;
      lastAutoRefresh.current = refreshVersion;
      setLoading(true);
      setError("");
      const isText = text;
      try {
        if (isText) {
          const [size, snapshot] = await Promise.all([
            invoke<number>("read_preview_size", { cwd, path, artifactMessageId }).catch(() => 0),
            diffRunId && sessionId
              ? invoke<CheckpointFilePreview>("task_checkpoint_file", {
                  sessionId,
                  runId: diffRunId,
                  path,
                }).catch(() => undefined)
              : undefined,
          ]);
          if (revision.current !== current) return;
          if (snapshot && (snapshot.binary || snapshot.before != null || snapshot.after != null)) {
            setCheckpointDiff(snapshot);
          }
          if (size > (kind === "html" ? 3.5 : 4) * 1024 * 1024) {
            setPaged(true);
            assetStamp.current = await readAssetStamp();
            return;
          }
          const next = await readText(path);
          if (revision.current !== current) return;
          setContent(next.value);
          setSaved(next.value);
          setOriginal(next.original);
          setDiffError(next.diffError);
          if (next.removed) setView("diff");
        } else assetStamp.current = await readAssetStamp();
      } catch (e) {
        if (revision.current === current) setError(errorText(e));
      } finally {
        if (revision.current === current) setLoading(false);
      }
    }
    void load();
    return () => {
      revision.current++;
    };
  }, [cwd, selected, file.diffRunId, sessionId, kind, text, artifactMessageId]);
  useEffect(() => {
    if (!visible) {
      lastAutoRefresh.current = -1;
      return;
    }
    if (loading || saving || dirty || lastAutoRefresh.current === refreshVersion) return;
    lastAutoRefresh.current = refreshVersion;
    // Keep the editor mounted and its current contents visible during reads.
    // A transient read failure is retried by the next refresh.
    void reloadFile(true).catch(() => {});
  }, [refreshVersion, visible, loading, saving, dirty]);
  useEffect(() => {
    if (text) setView(requestedView);
  }, [file.diff, file.view, selected, text, requestedView]);
  useEffect(() => {
    if (text && !loading && !error && !paged && !diffError && !hasChanges && view === "diff")
      changeView("code");
  }, [text, loading, error, paged, diffError, hasChanges, view, changeView]);
  useLayoutEffect(() => {
    onBasicBlock(
      file.id,
      dirty || (active && (loading || saving || paged || view !== "code")),
      dirty,
    );
    useToolDock.getState().markFileDirty(viewerId, file.id, dirty || nativeDirty);
  }, [viewerId, file.id, dirty, nativeDirty, active, loading, saving, paged, view, onBasicBlock]);
  useEffect(() => () => onBasicBlock(file.id, false, false), [file.id, onBasicBlock]);
  useEffect(() => {
    const theme = () => setDark(document.documentElement.dataset.theme === "dark");
    window.addEventListener("lumo:theme-change", theme);
    return () => window.removeEventListener("lumo:theme-change", theme);
  }, []);
  useEffect(() => {
    let active = true;
    setEditable(false);
    if (selected && text)
      void (sessionId && !source ? syncPluginState(useHub.getState()) : Promise.resolve())
        .then(() =>
          invoke<{ editable: boolean }>("file_preview_access", { cwd, path: selected, sessionId }),
        )
        .then((result) => {
          if (active) setEditable(result.editable);
        })
        .catch(() => {});
    return () => {
      active = false;
    };
  }, [cwd, selected, sessionId, permission, text]);
  async function saveFile() {
    if (loading || paged || !editable || !latest.current.dirty || latest.current.saving) return;
    const path = selected,
      value = latest.current.content;
    revision.current++;
    latest.current.saving = true;
    setSaving(true);
    try {
      if (sessionId && !source) await syncPluginState(useHub.getState());
      await invoke("write_workspace_file", { sessionId, cwd, path, content: value });
      setSaved(value);
      useHub.getState().notify(translate("文件已保存", "File Saved"));
      void refresh();
    } catch (e) {
      useHub.getState().notify(errorText(e));
    } finally {
      latest.current.saving = false;
      setSaving(false);
    }
  }
  return (
    <div className="workspace-file-editor" hidden={!active}>
      {active && (
        <FileToolbar
          extensions={extensionButton}
          search={searchButton}
          modes={
            <>
              {text && (hasChanges || previewable) && (
                <UiButton
                  disabled={paged && !delimited}
                  aria-pressed={view === "code"}
                  onClick={() => changeView("code")}
                >
                  {translate("代码", "Code")}
                </UiButton>
              )}
              {text && hasChanges && (
                <UiButton
                  disabled={paged && !checkpointDiff}
                  aria-pressed={view === "diff"}
                  onClick={() => changeView("diff")}
                >
                  {translate("差异", "Diff")}
                </UiButton>
              )}
              {previewable && (
                <UiButton
                  disabled={paged && !delimited}
                  aria-pressed={view === "preview"}
                  onClick={() => changeView("preview")}
                >
                  {translate("预览", "Preview")}
                </UiButton>
              )}
            </>
          }
          reveal={
            desktop && !source && cwd && selected ? (
              <RevealFileButton cwd={cwd} path={selected} />
            ) : undefined
          }
          terminal={terminalButton}
          reference={
            fileReference && (
              <FileReferenceButton
                target={fileReference}
                disabled={loading || !!error || showingCheckpoint}
              />
            )
          }
          save={
            text && (
              <ToolIconButton
                className="icon-button"
                aria-label={translate("保存文件", "Save File")}
                tooltip={
                  editable
                    ? translate("保存文件", "Save File")
                    : translate("只读文件", "Read-only files")
                }
                disabled={loading || paged || !editable || !dirty || saving}
                onClick={() => void saveFile()}
              >
                <Save size={14} aria-hidden="true" />
              </ToolIconButton>
            )
          }
          refresh={
            <RefreshButton
              title={translate("刷新文件与变更", "Refresh files and changes")}
              disabled={loading || saving}
              onRefresh={() => Promise.all([refresh(), reloadFile(false)])}
            />
          }
        />
      )}
      <div
        className="workspace-file-pane"
        id={"file-pane-" + file.id}
        role="tabpanel"
        aria-labelledby={"file-tab-" + file.id}
      >
        {/* Editable code stays mounted to retain Monaco's undo history. */}
        {!visible && !dirty && !retainPreview && (view !== "code" || !editable) ? null : error &&
          !showingCheckpoint &&
          !tableView ? (
          <ErrorState error={error} title={translate("无法打开文件", "Could not open file")} />
        ) : loading ? (
          <div className="tool-empty" role="status">
            {translate("正在打开文件…", "Opening file…")}
          </div>
        ) : showingCheckpoint && checkpointDiff.binary ? (
          <div className="tool-empty">
            {checkpointDiff.reason ||
              translate("此文件没有可显示的文本差异", "This file has no visible text differences.")}
          </div>
        ) : view === "diff" && !showingCheckpoint && diffError ? (
          <ErrorState
            error={diffError}
            title={translate("无法读取文件差异", "Could not read file difference")}
          />
        ) : paged && !showingCheckpoint && !tableView ? (
          <FileReferenceMenu target={fileReference} key={selected}>
            <PagedFilePreview
              cwd={cwd}
              path={selected}
              artifactMessageId={artifactMessageId}
              key={previewVersion}
            />
          </FileReferenceMenu>
        ) : view === "preview" ? (
          <FileReferenceMenu target={fileReference} key={selected}>
            <ArtifactPreview
              cwd={cwd}
              path={selected}
              artifactMessageId={artifactMessageId}
              content={content}
              spreadsheetText={tableView && !paged && !error ? content : undefined}
              revision={previewVersion}
              fileReferenceEnabled={!!fileReference}
              imageSessionId={sessionId}
            />
          </FileReferenceMenu>
        ) : (
          <WorkspaceCode
            onSave={() => void saveFile()}
            reveal={file.reveal}
            onLocationReady={(read) => onLocationReady(selected, read)}
            path={selected}
            value={showingCheckpoint ? (checkpointDiff.after ?? "") : content}
            original={
              showingCheckpoint
                ? (checkpointDiff.before ?? "")
                : view === "diff"
                  ? original
                  : undefined
            }
            onChange={
              view === "code" && editable
                ? (value) => {
                    // Monaco can emit an edit before React commits the next render.
                    latest.current = { ...latest.current, content: value, dirty: value !== saved };
                    setContent(value);
                  }
                : undefined
            }
            dark={dark}
            fileReference={showingCheckpoint ? undefined : fileReference}
          />
        )}
      </div>
    </div>
  );
}
