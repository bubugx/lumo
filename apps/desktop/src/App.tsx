import {
  TeamComputer,
  teamComputer,
  useComputerTeam,
  useTeamManagementScopes,
} from "./lib/computer-teams";
import { ProjectEditor } from "./components/ProjectEditor";
import { VoiceHost } from "./components/VoiceInput";
import { SkydiveDock, SkydiveLauncher } from "./components/SkydiveDock";
import { LumoEntry } from "./components/LumoEntry";
import { useComputerTaskPage } from "./lib/computer-tasks";
import { WorkspaceCode } from "./components/WorkspaceCode";
import { createNavigationSelector } from "./lib/navigation-sessions";
import { resolvePluginSurface } from "./lib/plugin-surfaces";
import { StartupScreen } from "./components/StartupScreen";
import { PluginPages } from "./components/PluginPages";
import { PluginRuntimes } from "./components/PluginRuntimes";
import { startupPhase } from "./lib/startup";
import { lazyView } from "./components/lazy-view";
import { preparePluginOverlay } from "./lib/plugins/overlay";
import { MessageNotice, Button as UiButton, useMotion } from "@lumo/ui";
import { remoteMessage } from "@lumo/i18n/remote-messages";
import { canControlDesktop, canKeepDesktop } from "@lumo/protocol/remote-types";
import {
  ArrowLeft,
  ArrowRight,
  ChevronLeft,
  FolderOpen,
  Hash,
  Info,
  ListTree,
  MessageCircleQuestion,
  PanelLeft,
  PanelRight,
  Search,
  Settings,
  Share2,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { useShallow } from "zustand/react/shallow";
import { ActivityFloat, useExecutionFloatVisibility } from "./components/ActivityFloat";
import { SubagentsButton } from "./components/Subagents";
import { teamChatKeyFromToolContext, teamChatToolContext, useToolDock } from "./lib/tool-dock";
import { useMessageFocus } from "./lib/message-focus";
import { CheckpointRecovery } from "./components/CheckpointRecovery";
import { ClientUpdateDialog, ClientUpdateEntry } from "./components/ClientUpdates";
import { Conversation } from "./components/Conversation";
import { TeamChat, TeamChatNavigation, useTeamChatUnread } from "./components/TeamChat";
import { OpenTeamFilePreview } from "./components/TeamFilePreview";
import type { TeamChatDraft } from "@lumo/protocol/team-chat";
import { GlobalSearch } from "./components/GlobalSearch";
import {
  formatShortcut,
  keyBinding,
  recordAppShortcut,
  shortcutCommand,
  shortcutIds,
  syncAppShortcuts,
  useAppShortcuts,
  type ShortcutId,
} from "./lib/app-shortcuts";
import { listenForSearchShortcut } from "./lib/search-shortcut";
import { openConversationFind } from "./lib/conversation-find-context";
import { openSearchTarget } from "./lib/search-navigation";
import type { SearchTarget } from "./lib/global-search";
import { loadOnboardingProgress } from "./lib/onboarding";
import { watchFirstTaskProgress } from "./lib/first-task";
const Feedback = lazyView(
  () => import("./components/Feedback").then((m) => ({ default: m.Feedback })),
  null,
);
import { Modal } from "./components/Modal";
const Onboarding = lazyView(() =>
  import("./components/Onboarding").then((m) => ({ default: m.Onboarding })),
);
const FeatureTour = lazyView(() =>
  import("./components/FeatureTour").then((m) => ({ default: m.FeatureTour })),
);
const Pet = lazyView(() => import("./components/Pet").then((m) => ({ default: m.Pet })));
import { MainNavigation } from "./components/MainNavigation";
import { RemoteConsent } from "./components/RemoteSettings";
import { ResizeHandle } from "./components/ResizeHandle";
const SchedulesPage = lazyView(() =>
  import("./components/Schedules").then((m) => ({ default: m.SchedulesPage })),
);
const TaskInboxPage = lazyView(() =>
  import("./components/TaskInbox").then((m) => ({ default: m.TaskInboxPage })),
);
const TeamManagementPage = lazyView(() =>
  import("./components/TeamManagement").then((m) => ({ default: m.TeamManagementPage })),
);
import { initCollaboration, teamsWithAccess, useTeamCollaboration } from "./lib/team-collaboration";
import { initTaskInbox } from "./lib/task-inbox";
import { taskInboxNeedsAttention } from "./lib/task-inbox-attention";
import { teamTaskInbox, teamTaskNeedsAttention } from "./lib/team-task-inbox";
import { SessionDialogs } from "./components/SessionDialogs";
import type { ConversationShareTarget } from "./lib/conversation-share-mode";
import ConversationShare from "./components/ConversationShare";
import { SessionTaskDialog } from "./components/ConversationTask";
import { RoleConversationPicker } from "./components/RoleConversationPicker";
import { NewChatButton } from "./components/NewChatButton";
import { SessionList } from "./components/SessionList";
import { Menu } from "./components/Select";
import { closeActiveTool, openTeamFilePreview, ToolPanel } from "./components/Tools";
import { UsageViewer } from "./components/UsageViewer";
import { call, desktop, errorText } from "./lib/bridge";
import { openWorkspaceBrowser, useTaskBrowser } from "./lib/browser-navigation";
import { initClientUpdates, useClientUpdates } from "./lib/client-updates";
import { deviceCoordinator, devices } from "./lib/devices";
import {
  computerNavigation,
  initComputerWorkspace,
  leaveComputerSession,
  newComputerSession,
  openComputerSession,
  setComputerScope,
  useComputerConnection,
  useComputerWorkspace,
} from "./lib/computer-workspace";
import { computerObjectId, computerReference } from "./lib/computer-identity";
import { ComputerIndexStatus, ComputerScopePicker } from "./components/ComputerScopePicker";
import { RemoteDesk } from "./components/RemoteDesk";
const ComputerConversation = lazyView(() =>
  import("./components/ComputerConversation").then((module) => ({
    default: module.ComputerConversation,
  })),
);
import { useExecutionFloat } from "./lib/execution-float-state";
import { openArtifact } from "./lib/file-preview";
import { initRemote } from "./lib/remote";
import { runDueSchedules } from "./lib/schedules";
import { initScheduleToolBridge } from "./lib/schedule-tool-bridge";
import { useHub } from "./lib/store";
import { initUsageMetrics } from "./lib/usage";
import { t, useLocale } from "./lib/i18n";
const SettingsPage = lazyView(() =>
  import("./components/Management").then((m) => ({ default: m.SettingsPage })),
);
function addProject() {
  void useHub.getState().addWorkspace();
}

function selectChat(id: string) {
  const reference = computerReference(id);
  if (reference) {
    openComputerSession(reference.deviceId, reference.id);
    return;
  }
  leaveComputerSession();
  const s = useHub.getState();
  const t = s.sessions.find((t) => t.id === id);
  if (!t || t.skydive) return;
  if (t.archivedAt) s.archiveSession(id, false);
  s.update({
    activeSession: id,
    activeWorkspace: t?.workspaceId || "",
    page: "workbench",
  });
  if (s.activeWorkspace !== t.workspaceId) void s.scan();
}

const navigationSessions = createNavigationSelector();

let workbenchStartup: Promise<void> | undefined;
function startWorkbench() {
  return (workbenchStartup ??= useHub
    .getState()
    .init()
    .then(
      () => {
        initUsageMetrics();
        void import("./lib/device-conversation").then((m) => m.initDeviceConversations());
        if (desktop) {
          void initCollaboration().catch(() => {});
          void initScheduleToolBridge().catch((e) => useHub.getState().notify(errorText(e)));
          void import("./lib/device-tool-bridge")
            .then((m) => m.initDeviceToolBridge())
            .catch((e) => useHub.getState().notify(errorText(e)));
          void devices
            .restore()
            .then(async () => {
              await deviceCoordinator.restore();
              await initComputerWorkspace();
            })
            .catch(() => {});
        }
        void initRemote()
          .then(() => desktop && call("host_workbench_ready"))
          .catch((e) => useHub.getState().notify(errorText(e)));
        void initTaskInbox().catch((e) => useHub.getState().notify(errorText(e)));
      },
      (error) => {
        workbenchStartup = undefined;
        throw error;
      },
    ));
}

const getPairedComputers = () => devices.state.devices;

function RemoteDesktopMenu({
  targetId,
  onOpen,
}: {
  targetId: string;
  onOpen: (id: string) => void;
}) {
  const paired = useSyncExternalStore(devices.subscribe, getPairedComputers);
  const available = (paired ?? []).filter(({ id }) => canControlDesktop(devices.snapshotFor(id)));
  if (!available.length) return null;
  const current = available.find(({ id }) => id === targetId);
  return (
    <Menu
      label={t("更多操作", "More actions")}
      items={[
        ...(current
          ? [{ label: t("控制电脑桌面", "Control desktop"), onSelect: () => onOpen(current.id) }]
          : []),
        ...available
          .filter(({ id }) => id !== targetId)
          .map(({ id, name }) => ({
            label: t("控制桌面 · {0}", "Control desktop · {0}", name),
            onSelect: () => onOpen(id),
          })),
      ]}
    />
  );
}

export function App({ initialOnboarding }: { initialOnboarding: boolean }) {
  const locale = useLocale();
  const computerTaskPage = useComputerTaskPage();
  const taskItems = computerTaskPage.page.items;
  const teamLoaded = useTeamCollaboration((state) => state.loaded);
  const teamScopes = useTeamManagementScopes();
  const taskTeamDevice = teamComputer(computerTaskPage.scope);
  const { snapshot: taskTeam } = useComputerTeam(taskTeamDevice);
  const inboxCount = useMemo(() => {
    const { rows, byRow } = teamTaskInbox(taskItems, taskTeam, true, undefined, taskTeamDevice);
    return rows.filter((item) => {
      if (item.management?.archivedAt) return false;
      const shared = byRow.get(item.id);
      return shared
        ? teamTaskNeedsAttention(shared.task, taskTeam.memberId, shared.execution)
        : taskInboxNeedsAttention(item);
    }).length;
  }, [taskItems, taskTeam, taskTeamDevice]);
  useEffect(
    () =>
      useHub.subscribe((state, previous) => {
        if (state.activeSession !== previous.activeSession) leaveComputerSession();
      }),
    [],
  );
  const [gitDiff, setGitDiff] = useState<{
    path: string;
    original: string;
    modified: string;
  } | null>(null);
  useEffect(() => {
    const open = (event: Event) => setGitDiff((event as CustomEvent).detail);
    window.addEventListener("lumo:git-diff", open);
    return () => window.removeEventListener("lumo:git-diff", open);
  }, []);
  const [feedback, setFeedback] = useState(false);
  const feedbackButton = useRef<HTMLButtonElement>(null);
  const s = useHub(
    useShallow((state) => ({
      activeSession: state.activeSession,
      activeWorkspace: state.activeWorkspace,
      addWorkspace: state.addWorkspace,
      archiveSession: state.archiveSession,
      detecting: state.detecting,
      newSession: state.newSession,
      notice: state.notice,
      notify: state.notify,
      page: state.page,
      pluginId: state.pluginId,
      pluginSurface: state.pluginSurface,
      plugins: state.plugins,
      ready: state.ready,
      scan: state.scan,
      sessions: navigationSessions(state),
      sidebarCollapsed: state.sidebarCollapsed,
      sidebarWidth: state.sidebarWidth,
      tool: state.tool,
      toolWidth: state.toolWidth,
      update: state.update,
      workspaces: state.workspaces,
    })),
  );
  const computers = useComputerWorkspace();
  const [roleChatProject, setRoleChatProject] = useState<string>();
  const localChatCreation = ["local", "all"].includes(computers.scopes.sessions);
  const remoteTarget = computers.active;
  const lumoComputer =
    computers.computers.find(({ id }) => id === remoteTarget?.deviceId) ??
    computers.computers.find(({ id }) => id === computers.scopes.sessions);
  const remoteCanShare = useSyncExternalStore(devices.subscribe, () => {
    const source = remoteTarget && devices.snapshotFor(remoteTarget.deviceId);
    return (
      source?.status === "connected" &&
      !!source.snapshot.capabilities?.includes("conversation_share_v1")
    );
  });
  const [shareTarget, setShareTarget] = useState<ConversationShareTarget>();
  const workbench = useRef<HTMLDivElement>(null);
  const visibleNavigation = useMemo(
    () => computerNavigation(computers.scopes.sessions, s.sessions, s.workspaces, computers),
    [computers, s.sessions, s.workspaces],
  );
  const allNavigation = useMemo(
    () => computerNavigation("all", s.sessions, s.workspaces, computers),
    [computers, s.sessions, s.workspaces],
  );
  const activeSessionId = remoteTarget
    ? computerObjectId(
        remoteTarget.deviceId,
        remoteTarget.sessionId || `new:${remoteTarget.workspaceId || ""}`,
      )
    : s.activeSession;
  const remoteTitle = remoteTarget
    ? computers.indexes[remoteTarget.deviceId]?.items.find(
        (session) => session.id === remoteTarget.sessionId,
      )?.name ||
      devices
        .snapshotFor(remoteTarget.deviceId)
        ?.snapshot.sessions.find((session) => session.id === remoteTarget.sessionId)?.name ||
      (remoteTarget.sessionId ? t("远程会话", "Remote chat") : t("新会话", "New chat"))
    : "";
  const floatVisible = useExecutionFloatVisibility();
  const [search, setSearch] = useState(0);
  const openSearch = useCallback(() => {
    setSearch((value) => value + 1);
  }, []);
  const selectSearchResult = useCallback((target: SearchTarget) => {
    openSearchTarget(target);
    setSearch(0);
  }, []);
  const [onboarding, setOnboarding] = useState(initialOnboarding);
  const [featureTour, setFeatureTour] = useState(false);
  const [startupError, setStartupError] = useState("");
  const [startupAttempt, setStartupAttempt] = useState(0);
  useEffect(() => {
    const plugin = s.plugins.find((p) => p.id === s.pluginId);
    if (!plugin) return;
    const requested = s.page === "plugin" ? "sidebar" : s.pluginSurface;
    if (!requested) return;
    const surface = resolvePluginSurface(plugin, requested);
    if (surface === "sidebar" && requested === "tool")
      s.update({ page: "plugin", pluginSurface: "sidebar", tool: null });
    else if (surface === "tool" && requested === "sidebar")
      s.update({ page: "workbench", pluginSurface: "tool", tool: "files" });
  }, [s.page, s.pluginSurface, s.pluginId, s.plugins]);
  const chatPage = s.page === "workbench";
  const hasLocalChatTeams = useTeamCollaboration(
    ({ snapshot }) => teamsWithAccess(snapshot).length > 0,
  );
  const sessionScope = computers.scopes.sessions;
  const chatDevice =
    teamComputer(sessionScope) ??
    (sessionScope === "all" && !hasLocalChatTeams ? remoteTarget?.deviceId : undefined);
  const { snapshot: chatTeam, loaded: chatTeamLoaded } = useComputerTeam(chatDevice, chatPage);
  const chatTeams = useMemo(() => teamsWithAccess(chatTeam), [chatTeam]);
  const [teamChatDetails, setTeamChatDetails] = useState(false);
  const teamChatUnread = useTeamChatUnread(chatPage && chatTeams.length > 0, chatDevice);
  const [teamChatTarget, setTeamChatTarget] = useState<{
    id: string;
    sessionId: string;
    deviceId?: string;
    messageId?: string;
  }>();
  const teamChatRequest = useTeamCollaboration((state) => state.chatRequest);
  const [teamChatDrafts, setTeamChatDrafts] = useState<
    Record<string, Omit<TeamChatDraft, "commandId">>
  >({});
  useEffect(
    () =>
      useMessageFocus.subscribe(({ sessionId, messageId }) => {
        if (!messageId || sessionId !== useHub.getState().activeSession) return;
        setTeamChatTarget((target) => (target?.sessionId === sessionId ? undefined : target));
      }),
    [],
  );
  const matchingTeamChatTarget =
    teamChatTarget?.deviceId === chatDevice && teamChatTarget?.sessionId === activeSessionId
      ? teamChatTarget
      : undefined;
  const selectedTeamChat = chatTeams.find(({ id }) => id === matchingTeamChatTarget?.id);
  const selectedChatKey = selectedTeamChat && JSON.stringify([chatDevice, selectedTeamChat.id]);
  useEffect(() => {
    if (teamChatTarget && (!matchingTeamChatTarget || (chatTeamLoaded && !selectedTeamChat))) {
      setTeamChatTarget(undefined);
      setTeamChatDetails(false);
    }
  }, [teamChatTarget, matchingTeamChatTarget, chatTeamLoaded, selectedTeamChat]);
  useEffect(() => {
    const validDevices = new Set(computers.computers.map(({ id }) => id));
    const canKeep = (key: string, keepDisabled = false) => {
      const [deviceId, teamId] = JSON.parse(key) as [string | null, string];
      if (deviceId && !validDevices.has(deviceId)) return false;
      return (
        deviceId !== (chatDevice ?? null) ||
        !chatTeamLoaded ||
        (keepDisabled && !chatTeam.enabled) ||
        chatTeams.some(({ id }) => id === teamId)
      );
    };
    setTeamChatDrafts((previous) => {
      const remaining = Object.entries(previous).filter(([key]) => canKeep(key, true));
      return remaining.length === Object.keys(previous).length
        ? previous
        : Object.fromEntries(remaining);
    });
    const dock = useToolDock.getState();
    for (const tab of dock.tabs) {
      const key = teamChatKeyFromToolContext(tab.sessionId);
      if (key && !canKeep(key)) dock.close(tab.id);
    }
    for (const context of Object.keys(dock.openTeamPanels)) {
      const key = teamChatKeyFromToolContext(context);
      if (key && !canKeep(key)) dock.setTeamPanelOpen(context, false);
    }
  }, [chatDevice, chatTeam.enabled, chatTeamLoaded, chatTeams, computers.computers]);
  const [desktopTarget, setDesktopTarget] = useState<string>();
  useEffect(() => {
    if (!teamChatRequest) return;
    const { teamId, deviceId, messageId } = teamChatRequest;
    if (deviceId !== chatDevice) {
      setComputerScope("sessions", deviceId ?? "local");
      if (!deviceId) leaveComputerSession();
    }
    const remote = useComputerWorkspace.getState().active;
    const hub = useHub.getState();
    setTeamChatTarget({
      id: teamId,
      deviceId,
      messageId,
      sessionId: remote
        ? computerObjectId(remote.deviceId, remote.sessionId || `new:${remote.workspaceId || ""}`)
        : hub.activeSession,
    });
    setTeamChatDetails(false);
    setDesktopTarget(undefined);
    useTeamCollaboration.setState({ chatRequest: undefined });
    hub.update({ page: "workbench" });
  }, [chatDevice, teamChatRequest]);
  const desktopConnection = useComputerConnection(desktopTarget ?? "");
  const pairedDesktop = devices.state.devices?.find(({ id }) => id === desktopTarget);
  const desktopDevice =
    chatPage && canKeepDesktop(pairedDesktop, desktopConnection) ? pairedDesktop : undefined;
  useEffect(() => {
    if (desktopTarget && !desktopDevice) setDesktopTarget(undefined);
  }, [desktopTarget, desktopDevice]);
  const openDesktop = (id: string) => {
    const connection = devices.snapshotFor(id);
    if (canControlDesktop(connection)) setDesktopTarget(id);
  };
  const activeShare =
    chatPage &&
    !selectedTeamChat &&
    shareTarget?.sessionId === (remoteTarget ? remoteTarget.sessionId : s.activeSession) &&
    shareTarget?.deviceId === remoteTarget?.deviceId
      ? shareTarget
      : undefined;
  useEffect(() => {
    if (!activeShare) setShareTarget(undefined);
  }, [activeShare]);
  const taskBrowserSessionId = useTaskBrowser((state) => state.sessionId);
  const toolsPage = chatPage || (s.page === "inbox" && taskBrowserSessionId !== undefined);
  const visibleTeamChatKey = chatPage && !desktopDevice ? selectedChatKey : undefined;
  const teamToolContext = visibleTeamChatKey ? teamChatToolContext(visibleTeamChatKey) : undefined;
  const toolSessionId =
    teamToolContext ?? (s.page === "inbox" ? taskBrowserSessionId : undefined) ?? activeSessionId;
  const teamToolsOpen = useToolDock(
    (dock) => !!(teamToolContext && dock.openTeamPanels[teamToolContext]),
  );
  const toolsOpen = teamToolContext ? teamToolsOpen : !!s.tool;
  const [dockedContext, setDockedContext] = useState<string>();
  const animate = useMotion();
  useEffect(() => {
    if (toolsOpen) {
      setDockedContext(toolSessionId);
      return;
    }
    if (dockedContext !== toolSessionId) return;
    if (!animate || document.body.classList.contains("resizing")) {
      setDockedContext(undefined);
      return;
    }
    // Keep native tool surfaces attached until the panel finishes releasing its space.
    const timing = getComputedStyle(document.documentElement)
      .getPropertyValue("--motion-layout")
      .trim();
    const duration = parseFloat(timing) * (timing.endsWith("ms") ? 1 : 1000);
    const timer = window.setTimeout(() => setDockedContext(undefined), duration || 260);
    return () => clearTimeout(timer);
  }, [toolsOpen, toolSessionId, dockedContext, animate]);
  const dockVisible = toolsOpen || dockedContext === toolSessionId;
  const collapseTools = () => {
    if (teamToolContext) useToolDock.getState().setTeamPanelOpen(teamToolContext, false);
    else s.update({ tool: null });
  };
  const openTeamChatDetails = () => {
    setTeamChatDetails(true);
    if (teamToolsOpen) collapseTools();
  };
  const showTools = () => {
    if (teamToolContext) useToolDock.getState().setTeamPanelOpen(teamToolContext, true);
    else s.update({ page: "workbench", tool: "browser", pluginId: "", pluginSurface: "" });
  };
  const subagentsOpen = useToolDock(
    (dock) =>
      chatPage &&
      !selectedTeamChat &&
      !!s.tool &&
      !remoteTarget &&
      dock.tabs.some(
        (tab) =>
          tab.id === dock.activeId && tab.kind === "subagents" && tab.sessionId === s.activeSession,
      ),
  );
  useEffect(() => {
    if (s.page !== "inbox") useTaskBrowser.setState({ sessionId: undefined });
  }, [s.page]);
  const [chatHistory, setChatHistory] = useState<{
    ids: string[];
    index: number;
  }>({ ids: [], index: -1 });
  const historyTarget = useRef("");
  useEffect(() => {
    if (!chatPage || !activeSessionId) return;
    if (historyTarget.current === activeSessionId) {
      historyTarget.current = "";
      return;
    }
    setChatHistory((previous) =>
      previous.ids[previous.index] === activeSessionId
        ? previous
        : {
            ids: [...previous.ids.slice(0, previous.index + 1), activeSessionId],
            index: previous.index + 1,
          },
    );
  }, [chatPage, activeSessionId]);
  const navigateChat = (direction: number) => {
    const index = chatHistory.index + direction,
      id = chatHistory.ids[index];
    const session = allNavigation.sessions.find((t) => t.id === id);
    if (!session) return;
    historyTarget.current = id;
    setChatHistory({ ...chatHistory, index });
    selectChat(id);
  };
  const canOpenTeamManagement =
    teamScopes.includes("local") || teamScopes.includes(computers.scopes.teams);
  useEffect(() => {
    if (teamLoaded && !canOpenTeamManagement && s.page === "teams") s.update({ page: "inbox" });
  }, [teamLoaded, canOpenTeamManagement, s.page, s.update]);
  const [viewport, setViewport] = useState(() => ({
    width: window.innerWidth,
    height: window.innerHeight,
  }));
  useEffect(() => {
    const resize = () => setViewport({ width: window.innerWidth, height: window.innerHeight });
    window.addEventListener("resize", resize);
    return () => window.removeEventListener("resize", resize);
  }, []);
  // Keep the visible session sidebar outside the tool panel's resize range.
  const sidebarVisible = chatPage && !s.sidebarCollapsed;
  const navigationWidth = 52 + (sidebarVisible ? s.sidebarWidth || 260 : 0);
  const maxToolWidth = Math.max(240, viewport.width - navigationWidth);
  const [maximizedToolContext, setMaximizedToolContext] = useState<string>();
  const toolMaximized = maximizedToolContext === toolSessionId;
  const maxDockWidth =
    subagentsOpen || (visibleTeamChatKey && !toolMaximized)
      ? maxToolWidth - Math.min(300, Math.floor(maxToolWidth / 2))
      : maxToolWidth;
  const previousToolWidth = useRef(s.toolWidth || 480);
  const toolWidth =
    toolMaximized && !subagentsOpen ? maxDockWidth : Math.min(s.toolWidth || 480, maxDockWidth);
  const toolsExpanded = toolsPage && toolsOpen && !subagentsOpen && toolWidth >= maxToolWidth - 1;
  const toggleToolMaximize = () => {
    if (toolsExpanded) {
      setMaximizedToolContext(undefined);
      s.update({
        toolWidth:
          previousToolWidth.current < maxToolWidth - 1
            ? previousToolWidth.current
            : Math.min(480, Math.floor(maxToolWidth / 2)),
      });
    } else {
      previousToolWidth.current = toolWidth;
      setMaximizedToolContext(toolSessionId);
    }
  };
  const nativeMac = desktop && /Mac/.test(navigator.platform);
  const isPet = new URLSearchParams(location.search).has("pet");
  const visibleLocalSession =
    chatPage &&
    !selectedTeamChat &&
    !remoteTarget &&
    !desktopDevice &&
    !activeShare &&
    !toolsExpanded &&
    !isPet &&
    !onboarding
      ? s.activeSession
      : "";
  const localResult = s.sessions.find((session) => session.id === visibleLocalSession)?.result;
  const unreadLocalResultId = localResult?.viewed ? undefined : localResult?.id;
  useEffect(() => {
    if (!s.ready || !visibleLocalSession || !unreadLocalResultId) return;
    const acknowledge = () => {
      if (!document.hidden)
        useHub.getState().markSessionViewed(visibleLocalSession, unreadLocalResultId);
    };
    acknowledge();
    document.addEventListener("visibilitychange", acknowledge);
    return () => document.removeEventListener("visibilitychange", acknowledge);
  }, [s.ready, visibleLocalSession, unreadLocalResultId]);
  const searchBinding = useAppShortcuts((state) => state.bindings.search);
  const searchTitle = t(
    "全局搜索（{0} / 双击 Shift）",
    "Search everywhere ({0} / double Shift)",
    formatShortcut(searchBinding),
  );
  const runShortcut = useCallback(
    (id: ShortcutId) => {
      const hub = useHub.getState();
      switch (id) {
        case "new":
          newComputerSession();
          break;
        case "project":
          addProject();
          break;
        case "search":
          openSearch();
          break;
        case "findMessage":
          openConversationFind();
          break;
        case "settings":
          hub.update({ page: "settings" });
          break;
        case "sidebar":
          hub.update({ page: "workbench", sidebarCollapsed: !hub.sidebarCollapsed });
          break;
        case "tools": {
          const dock = useToolDock.getState();
          if (hub.page === "workbench" && teamChatKeyFromToolContext(dock.context)) {
            dock.setTeamPanelOpen(dock.context, !dock.openTeamPanels[dock.context]);
            break;
          }
          hub.update({
            page: "workbench",
            tool: hub.tool ? null : "browser",
            pluginId: "",
            pluginSurface: "",
          });
          break;
        }
        case "close": {
          const inConversation = hub.page === "workbench";
          const dock = useToolDock.getState();
          if (inConversation && teamChatKeyFromToolContext(dock.context)) {
            if (dock.openTeamPanels[dock.context]) closeActiveTool(dock.context);
            else setTeamChatTarget(undefined);
            break;
          }
          const remote = inConversation ? useComputerWorkspace.getState().active : undefined;
          const taskBrowser = useTaskBrowser.getState().sessionId;
          if (hub.tool && (inConversation || (hub.page === "inbox" && taskBrowser !== undefined))) {
            const session = remote
              ? computerObjectId(
                  remote.deviceId,
                  remote.sessionId || `new:${remote.workspaceId || ""}`,
                )
              : hub.activeSession;
            closeActiveTool(hub.page === "inbox" ? (taskBrowser ?? session) : session);
          } else if (remote) {
            leaveComputerSession();
          } else if (inConversation && hub.activeSession) {
            hub.update({ activeSession: "", activeWorkspace: "" });
          } else if (desktop) {
            void import("@tauri-apps/api/window")
              .then(({ getCurrentWindow }) => getCurrentWindow().close())
              .catch((error) => hub.notify(errorText(error)));
          }
          break;
        }
      }
    },
    [openSearch],
  );
  useEffect(() => {
    if (!desktop || isPet) return;
    let disposed = false;
    let off: (() => void) | undefined;
    void import("@tauri-apps/api/event")
      .then(({ listen }) =>
        listen<{ url: string; sessionId: string; tabId?: string }>(
          "browser-agent-open",
          ({ payload }) => {
            if (!disposed)
              openWorkspaceBrowser(payload.url, payload.tabId, payload.sessionId, "agent");
          },
          { target: "main" },
        ),
      )
      .then((stop) => {
        if (disposed) stop();
        else off = stop;
      });
    return () => {
      disposed = true;
      off?.();
    };
  }, [isPet]);
  useEffect(() => {
    if (!desktop || isPet) return;
    let disposed = false,
      off: (() => void) | undefined;
    void import("@tauri-apps/api/event")
      .then(({ listen }) =>
        listen<{ path: string; sessionId: string }>(
          "artifact-agent-open",
          ({ payload }) => {
            if (!disposed) openArtifact(payload.path, false, payload.sessionId, "agent");
          },
          { target: "main" },
        ),
      )
      .then((stop) => {
        if (disposed) stop();
        else off = stop;
      });
    return () => {
      disposed = true;
      off?.();
    };
  }, [isPet]);
  useEffect(() => {
    if (!isPet && s.ready) {
      const frame = requestAnimationFrame(() => startupPhase("content_ready"));
      return () => cancelAnimationFrame(frame);
    }
  }, [isPet, s.ready]);
  useEffect(() => {
    if (!isPet && s.ready && !onboarding) void initClientUpdates();
  }, [isPet, s.ready, onboarding]);
  useEffect(() => {
    if (isPet) return;
    let disposed = false;
    void startWorkbench().catch((e) => {
      if (!disposed)
        setStartupError(errorText(e) || t("读取会话状态失败。", "Could not load the chat state."));
    });
    return () => {
      disposed = true;
    };
  }, [isPet, startupAttempt]);
  useEffect(() => {
    const reopen = () => setOnboarding(true);
    const tour = () => setFeatureTour(true);
    window.addEventListener("lumo:onboarding", reopen);
    window.addEventListener("lumo:feature-tour", tour);
    return () => {
      window.removeEventListener("lumo:onboarding", reopen);
      window.removeEventListener("lumo:feature-tour", tour);
    };
  }, []);
  useEffect(() => {
    if (!isPet && s.ready) void loadOnboardingProgress();
  }, [isPet, s.ready]);
  useEffect(() => {
    if (!isPet && s.ready) return watchFirstTaskProgress();
  }, [isPet, s.ready]);
  useEffect(() => {
    if (!desktop || isPet || !s.ready) return;
    let disposed = false;
    let off: (() => void) | undefined;
    void import("@tauri-apps/api/event")
      .then(({ listen }) =>
        Promise.all([
          listen<string>(
            "app-menu",
            ({ payload }) => {
              const hub = useHub.getState();
              const { bindings, recording } = useAppShortcuts.getState();
              const id = shortcutIds.find((id) => id === payload);
              if (id) {
                if (recording) recording(bindings[id]);
                else runShortcut(id);
                return;
              }
              if (payload === "search-gesture" && !recording) openSearch();
              if (payload === "updates") void useClientUpdates.getState().check(true);
              if (payload === "shortcuts")
                openSearchTarget({ kind: "settings", target: { tab: "shortcuts" } });
              if (payload === "help")
                hub.notify(
                  t(
                    "从「设置 → 通用 → 开始设置」连接 Agent，或选择「了解功能」查看完整介绍。在「设置 → Agents」管理本地 CLI 或 A2A Agent。",
                    "Go to Settings → General → Start setup to connect an agent, or choose Explore features for the full tour. Manage local CLIs and A2A agents under Settings → Agents.",
                  ),
                );
            },
            { target: "main" },
          ),
          listen<string>(
            "app-shortcut-recorded",
            ({ payload }) => useAppShortcuts.getState().recording?.(payload),
            { target: "main" },
          ),
        ]),
      )
      .then((listeners) => {
        const stop = () => listeners.forEach((unlisten) => unlisten());
        if (disposed) stop();
        else {
          off = stop;
          return Promise.all([
            syncAppShortcuts(),
            recordAppShortcut(useAppShortcuts.getState().recording),
          ]);
        }
      })
      .catch((error) => {
        if (!disposed)
          useHub
            .getState()
            .notify(
              t("同步快捷键失败：{0}", "Could not sync keyboard shortcuts: {0}", errorText(error)),
            );
      });
    return () => {
      disposed = true;
      off?.();
    };
  }, [isPet, s.ready, openSearch, runShortcut]);
  useEffect(() => {
    if (isPet || !s.ready) return;
    const key = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing) return;
      const { bindings, recording } = useAppShortcuts.getState();
      const binding = keyBinding(event);
      if (recording || !binding) return;
      const id = shortcutCommand(binding, bindings);
      if (!id) return;
      if (id === "findMessage") {
        if (
          event.target instanceof Element &&
          event.target.closest(".app-tools, .monaco-editor, [role=dialog], [role=menu]")
        )
          return;
        if (!event.repeat && openConversationFind()) event.preventDefault();
        return;
      }
      event.preventDefault();
      if (!event.repeat) runShortcut(id);
    };
    const offSearch = nativeMac
      ? undefined
      : listenForSearchShortcut(
          window,
          () => {
            if (!useAppShortcuts.getState().recording) openSearch();
          },
          false,
        );
    window.addEventListener("keydown", key);
    return () => {
      window.removeEventListener("keydown", key);
      offSearch?.();
    };
  }, [isPet, nativeMac, s.ready, openSearch, runShortcut]);
  useEffect(() => {
    if (!s.notice) return;
    const timer = setTimeout(() => s.notify(""), 7000);
    return () => clearTimeout(timer);
  }, [s.notice]);
  useEffect(() => {
    if (isPet || !s.ready || s.detecting) return;
    void runDueSchedules();
    let taskTimer: number | undefined;
    const refreshTaskTimer = (state: ReturnType<typeof useHub.getState>) => {
      const needsTick = state.sessions.some(
        (session) =>
          session.queuedMessages?.[0]?.teamRequested ||
          (session.execution?.status === "active" && !session.execution.hostManaged),
      );
      if (needsTick && taskTimer === undefined)
        taskTimer = window.setInterval(() => void useHub.getState().tickExecutions(), 1000);
      else if (!needsTick && taskTimer !== undefined) {
        window.clearInterval(taskTimer);
        taskTimer = undefined;
      }
    };
    refreshTaskTimer(useHub.getState());
    const offTasks = useHub.subscribe((state, previous) => {
      if (state.sessions !== previous.sessions) refreshTaskTimer(state);
    });
    let off: (() => void) | undefined;
    let offChannels: (() => void) | undefined;
    let disposed = false;
    if (desktop) {
      void import("./lib/channel-tasks")
        .then(({ watchChannelTasks }) => {
          if (!disposed) offChannels = watchChannelTasks();
        })
        .catch((error) => useHub.getState().notify(errorText(error)));
      void import("@tauri-apps/api/event")
        .then(({ listen }) =>
          listen("scheduler-tick", () => void runDueSchedules(), { target: "main" }),
        )
        .then((fn) => {
          if (disposed) fn();
          else off = fn;
        })
        .catch((error) => useHub.getState().notify(errorText(error)));
    }
    return () => {
      disposed = true;
      clearInterval(taskTimer);
      offTasks();
      offChannels?.();
      off?.();
    };
  }, [isPet, s.ready, s.detecting]);
  if (isPet) return <Pet />;
  if (!s.ready)
    return (
      <StartupScreen
        error={startupError}
        onRetry={() => {
          setStartupError("");
          setStartupAttempt((attempt) => attempt + 1);
        }}
      />
    );
  if (onboarding && !startupError) return <Onboarding onClose={() => setOnboarding(false)} />;
  if (featureTour) return <FeatureTour onClose={() => setFeatureTour(false)} />;

  const roleChatOptions = localChatCreation
    ? [
        {
          label: t("单角色", "Single role"),
          onSelect: () => setRoleChatProject(s.activeWorkspace),
        },
        {
          label: t("角色协作", "Role collaboration"),
          onSelect: () => {
            setTeamChatTarget(undefined);
            setDesktopTarget(undefined);
            leaveComputerSession();
            s.newSession("team", s.activeWorkspace);
          },
        },
      ]
    : undefined;
  const openNewChat = () => {
    setTeamChatTarget(undefined);
    newComputerSession();
  };

  return (
    <div
      style={{ "--reserved-navigation-width": `${navigationWidth}px` } as React.CSSProperties}
      className={`app-shell ${nativeMac ? "native-mac" : ""}${toolsExpanded ? " tools-expanded" : ""}`}
    >
      <ProjectEditor />
      <div className="app-primary">
        <header className="desktop-titlebar" data-tauri-drag-region>
          <div
            className={`titlebar-navigation${chatPage ? "" : " page-navigation"}`}
            style={{
              width: sidebarVisible ? (s.sidebarWidth || 260) + 52 : "max-content",
            }}
            data-tauri-drag-region
          >
            {chatPage && (
              <>
                <UiButton
                  className="icon-button"
                  aria-label={t("返回上个会话", "Previous chat")}
                  title={t("返回上个会话", "Previous chat")}
                  disabled={
                    !allNavigation.sessions.some(
                      (t) => t.id === chatHistory.ids[chatHistory.index - 1],
                    )
                  }
                  onClick={() => navigateChat(-1)}
                >
                  <ArrowLeft size={17} />
                </UiButton>
                <UiButton
                  className="icon-button"
                  aria-label={t("前往下个会话", "Next chat")}
                  title={t("前往下个会话", "Next chat")}
                  disabled={
                    !allNavigation.sessions.some(
                      (t) => t.id === chatHistory.ids[chatHistory.index + 1],
                    )
                  }
                  onClick={() => navigateChat(1)}
                >
                  <ArrowRight size={17} />
                </UiButton>
              </>
            )}
            {chatPage && (
              <UiButton
                className="icon-button"
                title={
                  s.sidebarCollapsed
                    ? t("展开侧边栏", "Show sidebar")
                    : t("收起侧边栏", "Hide sidebar")
                }
                aria-expanded={!s.sidebarCollapsed}
                onClick={() => s.update({ sidebarCollapsed: !s.sidebarCollapsed })}
              >
                <PanelLeft size={17} />
              </UiButton>
            )}
            {chatPage && s.sidebarCollapsed && (
              <NewChatButton onClick={openNewChat} roleOptions={roleChatOptions} />
            )}
          </div>
          <div
            className="header-title"
            data-tauri-drag-region
            onMouseDown={(event) => {
              if (event.detail > 1) event.preventDefault();
            }}
            onDoubleClick={(event) => event.preventDefault()}
          >
            {chatPage ? (
              <>
                {selectedTeamChat ? <Hash size={17} /> : <FolderOpen size={17} />}
                <span>
                  {selectedTeamChat
                    ? selectedTeamChat.name
                    : remoteTarget
                      ? remoteTitle
                      : s.sessions.find((item) => item.id === s.activeSession)?.name ||
                        t("新会话", "New chat")}
                </span>
                {!remoteTarget &&
                  computers.computers.length > 0 &&
                  !["local", "all"].includes(computers.scopes.sessions) && (
                    <UiButton
                      className="plain computer-session-source"
                      onClick={() => setComputerScope("sessions", "local")}
                    >
                      {t("本机会话 · 显示所在电脑", "Local chat · Show computer")}
                    </UiButton>
                  )}
              </>
            ) : null}
          </div>
          <div className="header-tools">
            {chatPage && !sidebarVisible && <ComputerScopePicker section="sessions" />}
            {!sidebarVisible && (
              <UiButton
                className="icon-button global-search-trigger"
                title={searchTitle}
                aria-label={t("全局搜索", "Search everywhere")}
                onClick={openSearch}
              >
                <Search size={17} />
              </UiButton>
            )}
            {!selectedTeamChat && <UsageViewer showCurrentAgent remoteTarget={remoteTarget} />}
            {selectedTeamChat && (
              <UiButton
                className="icon-button"
                aria-label={t("群聊详情", "Chat details")}
                aria-expanded={teamChatDetails && !teamToolsOpen}
                onClick={() => {
                  if (teamChatDetails && !teamToolsOpen) setTeamChatDetails(false);
                  else openTeamChatDetails();
                }}
              >
                <Info size={17} />
              </UiButton>
            )}
            {chatPage && !selectedTeamChat && !remoteTarget && s.activeSession && (
              <SubagentsButton sessionId={s.activeSession} />
            )}
            {desktop &&
              chatPage &&
              !selectedTeamChat &&
              (remoteTarget ? remoteTarget.sessionId && remoteCanShare : s.activeSession) && (
                <UiButton
                  className={`icon-button${activeShare ? " selected" : ""}`}
                  title={t("分享会话", "Share chat")}
                  aria-label={t("分享会话", "Share chat")}
                  aria-pressed={!!activeShare}
                  onClick={() => {
                    if (activeShare) return setShareTarget(undefined);
                    const sessionId = remoteTarget ? remoteTarget.sessionId : s.activeSession;
                    if (!sessionId) return;
                    const scroll = Array.from(
                      workbench.current?.querySelectorAll<HTMLElement>(".conversation-scroll") ||
                        [],
                    ).find((node) => node.getClientRects().length > 0);
                    const top = scroll?.getBoundingClientRect().top ?? 0;
                    const anchorId =
                      scroll && scroll.scrollHeight - scroll.scrollTop - scroll.clientHeight > 48
                        ? Array.from(
                            scroll.querySelectorAll<HTMLElement>("article[data-message-id]"),
                          ).find((node) => node.getBoundingClientRect().bottom > top)?.dataset
                            .messageId
                        : undefined;
                    setShareTarget({
                      sessionId,
                      deviceId: remoteTarget?.deviceId,
                      title: remoteTarget
                        ? remoteTitle
                        : s.sessions.find((entry) => entry.id === sessionId)?.name,
                      anchorId,
                    });
                  }}
                >
                  <Share2 size={16} />
                </UiButton>
              )}
            {chatPage && !selectedTeamChat && !remoteTarget && (
              <UiButton
                className={`icon-button ${floatVisible ? "selected" : ""}`}
                title={
                  floatVisible
                    ? t("收起执行概览", "Hide activity overview")
                    : t("展开执行概览", "Show activity overview")
                }
                aria-label={t("执行概览浮窗", "Activity overview")}
                aria-pressed={floatVisible}
                onClick={() => {
                  const { compact } = useExecutionFloat.getState();
                  useExecutionFloat.setState({ manualOpen: !floatVisible });
                  if (!compact) s.update({ activityFloatEnabled: !floatVisible });
                }}
              >
                <ListTree size={16} />
              </UiButton>
            )}
            {chatPage && !toolsOpen && (
              <UiButton
                className="icon-button"
                title={t("展开工具面板", "Show tools panel")}
                aria-label={t("展开工具面板", "Show tools panel")}
                aria-expanded={false}
                aria-controls="workbench-tools"
                onClick={showTools}
              >
                <PanelRight size={18} />
              </UiButton>
            )}
            {chatPage && !desktopDevice && (
              <RemoteDesktopMenu
                targetId={remoteTarget?.deviceId || computers.scopes.sessions}
                onOpen={openDesktop}
              />
            )}
          </div>
        </header>
        <div className="app-body">
          <MainNavigation inboxCount={inboxCount}>
            <span className="rail-spacer" />
            <SkydiveLauncher />
            <ClientUpdateEntry />
            <CheckpointRecovery />
            <UiButton
              ref={feedbackButton}
              title={t("问题反馈", "Send feedback")}
              aria-label={t("问题反馈", "Send feedback")}
              onClick={async () => {
                await preparePluginOverlay();
                setFeedback(true);
              }}
            >
              <MessageCircleQuestion size={19} />
            </UiButton>
            <UiButton
              title={t("设置", "Settings")}
              aria-label={t("设置", "Settings")}
              aria-current={s.page === "settings" ? "page" : undefined}
              className={s.page === "settings" ? "active" : ""}
              onClick={() => s.update({ page: "settings" })}
            >
              <Settings size={19} />
            </UiButton>
          </MainNavigation>
          <div
            className="session-sidebar-slot"
            hidden={!chatPage}
            style={{ width: sidebarVisible ? s.sidebarWidth || 260 : 0 }}
          >
            <div className="session-sidebar-content" inert={!sidebarVisible}>
              <aside className="sidebar" style={{ width: s.sidebarWidth || 260 }}>
                <div className="sidebar-top">
                  <span className="wordmark" data-tauri-drag-region>
                    Lumo
                  </span>
                  <ComputerScopePicker section="sessions" />
                  <UiButton
                    className="icon-button global-search-trigger"
                    title={searchTitle}
                    aria-label={t("全局搜索", "Search everywhere")}
                    onClick={openSearch}
                  >
                    <Search size={16} />
                  </UiButton>
                </div>
                <div className="sidebar-actions">
                  <LumoEntry
                    deviceId={lumoComputer?.id}
                    active={
                      !selectedTeamChat &&
                      !desktopDevice &&
                      !remoteTarget &&
                      s.sessions.find((item) => item.id === s.activeSession)?.kind === "lumo"
                    }
                    onSelect={() => {
                      setTeamChatTarget(undefined);
                      setDesktopTarget(undefined);
                    }}
                  />
                  {chatTeams.length > 0 && (
                    <TeamChatNavigation
                      key={chatDevice ?? "local"}
                      teams={chatTeams}
                      active={selectedTeamChat?.id}
                      unread={teamChatUnread}
                      select={(id) => {
                        setDesktopTarget(undefined);
                        if (selectedTeamChat?.id !== id) setTeamChatDetails(false);
                        setTeamChatTarget({ id, sessionId: activeSessionId, deviceId: chatDevice });
                      }}
                    />
                  )}
                  <NewChatButton sidebar onClick={openNewChat} roleOptions={roleChatOptions} />
                </div>
                <ComputerIndexStatus />
                <SessionList
                  sessions={visibleNavigation.sessions}
                  workspaces={visibleNavigation.workspaces}
                  activeId={selectedTeamChat ? "" : activeSessionId}
                  onSelect={(id) => {
                    setTeamChatTarget(undefined);
                    selectChat(id);
                  }}
                  onAddProject={addProject}
                />
              </aside>
              <ResizeHandle
                label={t("调整会话侧栏宽度", "Resize chat sidebar")}
                min={200}
                max={400}
                value={s.sidebarWidth || 260}
                onChange={(sidebarWidth) => s.update({ sidebarWidth })}
                onCollapse={() => s.update({ sidebarCollapsed: true })}
              />
            </div>
          </div>
          <div
            className={`main-shell${sidebarVisible ? " beside-sidebar" : ""}${toolsPage && toolsOpen ? " beside-tools" : ""}${subagentsOpen ? " beside-subagents" : ""}`}
            inert={toolsExpanded}
          >
            {(s.page === "settings" || s.page === "tools") && (
              <>
                <div className="settings-back">
                  <UiButton className="plain" onClick={() => s.update({ page: "workbench" })}>
                    <ChevronLeft size={16} />
                    {t("返回聊天", "Back to chat")}
                  </UiButton>
                </div>
                <SettingsPage key={s.page} toolsOnly={s.page === "tools"} />
              </>
            )}
            {s.page === "schedules" && <SchedulesPage />}
            {s.page === "inbox" && <TaskInboxPage />}
            {s.page === "teams" && canOpenTeamManagement && (
              <TeamManagementPage scopes={teamScopes} />
            )}
            <PluginPages plugins={s.plugins} activeId={s.page === "plugin" ? s.pluginId : ""} />
            {desktopDevice && (
              <RemoteDesk
                key={desktopDevice.id}
                device={desktopDevice}
                returnLabel={t("返回会话", "Back to chat")}
                onClose={() => setDesktopTarget(undefined)}
              />
            )}
            <div ref={workbench} className="workbench" hidden={!chatPage || !!desktopDevice}>
              {chatPage && !desktopDevice && selectedTeamChat && selectedChatKey && (
                <TeamComputer.Provider value={chatDevice}>
                  <OpenTeamFilePreview.Provider
                    value={(file) => openTeamFilePreview(toolSessionId, file)}
                  >
                    <TeamChat
                      key={selectedChatKey}
                      team={selectedTeamChat}
                      self={chatTeam.memberId}
                      details={teamChatDetails}
                      detailsHidden={teamToolsOpen}
                      openDetails={openTeamChatDetails}
                      closeDetails={() => setTeamChatDetails(false)}
                      initialMessageId={teamChatTarget?.messageId}
                      tasks={chatTeam.tasks
                        .filter(({ teamId }) => teamId === selectedTeamChat.id)
                        .sort((a, b) => b.updatedAt - a.updatedAt)}
                      draft={teamChatDrafts[selectedChatKey]}
                      onDraft={(draft) => {
                        setTeamChatDrafts((previous) => ({
                          ...previous,
                          [selectedChatKey]: draft,
                        }));
                      }}
                    />
                  </OpenTeamFilePreview.Provider>
                </TeamComputer.Provider>
              )}
              <div className="workbench" hidden={!!selectedTeamChat}>
                <ConversationShare target={activeShare} onClose={() => setShareTarget(undefined)}>
                  <Conversation hidden={!!remoteTarget || !!selectedTeamChat} />
                  {!remoteTarget && <ActivityFloat inert={!!activeShare} />}
                  {remoteTarget && chatPage && (
                    <ComputerConversation
                      key={computerObjectId(
                        remoteTarget.deviceId,
                        remoteTarget.sessionId || `new:${remoteTarget.workspaceId || ""}`,
                      )}
                      target={remoteTarget}
                      inert={!!desktopDevice || toolsExpanded}
                    />
                  )}
                </ConversationShare>
              </div>
            </div>
          </div>
        </div>
      </div>
      <div
        className="app-tools-layout"
        hidden={!toolsPage}
        style={{ width: toolsPage && toolsOpen ? toolWidth : 0 }}
      >
        <div
          className={`app-tools ${!dockVisible ? "is-floating" : ""}`}
          hidden={!toolsPage}
          inert={dockVisible && !toolsOpen}
        >
          <div className="tool-resize-slot">
            <ResizeHandle
              label={t("调整工具面板宽度", "Resize tools panel")}
              value={toolWidth}
              min={Math.min(subagentsOpen ? 250 : 320, maxDockWidth)}
              max={maxDockWidth}
              reverse
              onChange={(toolWidth) => {
                if (toolWidth < maxToolWidth - 1) previousToolWidth.current = toolWidth;
                setMaximizedToolContext(undefined);
                s.update({ toolWidth });
              }}
              onCollapse={collapseTools}
            />
          </div>
          <div id="workbench-tools" className="tool-slot" style={{ width: toolWidth }}>
            <ToolPanel
              sessionId={toolSessionId}
              visible={toolsPage}
              floating={!dockVisible}
              dockWidth={toolWidth}
              viewportHeight={viewport.height}
              maximized={toolsExpanded}
              onToggleMaximize={subagentsOpen ? undefined : toggleToolMaximize}
              onCollapse={collapseTools}
            />
          </div>
        </div>
      </div>
      <MessageNotice content={remoteMessage(locale, s.notice)} onClose={() => s.notify("")} />
      <SessionDialogs />
      <SessionTaskDialog />
      {roleChatProject !== undefined && (
        <RoleConversationPicker
          projectId={roleChatProject}
          onClose={() => setRoleChatProject(undefined)}
          onOpened={() => {
            setTeamChatTarget(undefined);
            setDesktopTarget(undefined);
          }}
        />
      )}
      {gitDiff && (
        <Modal title={gitDiff.path} className="git-monaco-modal" onClose={() => setGitDiff(null)}>
          <WorkspaceCode
            path={gitDiff.path}
            value={gitDiff.modified}
            original={gitDiff.original}
            dark={document.documentElement.dataset.theme === "dark"}
          />
        </Modal>
      )}
      <VoiceHost />
      <SkydiveDock />
      <ClientUpdateDialog />
      {feedback && (
        <Feedback
          onClose={() => {
            setFeedback(false);
            requestAnimationFrame(() => feedbackButton.current?.focus());
          }}
        />
      )}
      {!!search && (
        <GlobalSearch
          request={search}
          sessions={s.sessions}
          onClose={() => setSearch(0)}
          onSelect={selectSearchResult}
        />
      )}
      <RemoteConsent />
      <RemoteConsent kind="mobile" />
      <PluginRuntimes plugins={s.plugins} />
    </div>
  );
}
