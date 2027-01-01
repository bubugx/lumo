import type { Pairing } from "./index.ts";
import { chineseCopy, type Translate } from "./localization.ts";
export type RemoteAvailability = {
  settings: {
    onPower: boolean;
    duringTasks: boolean;
    launchAtLogin: boolean;
    wakeBridge: boolean;
    wakeMac: string;
    wakeBroadcast: string;
  };
  platform: string;
  supported: boolean;
  powerSource: "ac" | "battery" | "unknown";
  preventingSleep: boolean;
  activeTasks: number;
  error: string;
  loginRecovery: boolean;
  unattendedLogout: boolean;
  nativeTasks: boolean;
  checkedAt: number;
};
export type BackgroundMode = "single" | "assistant" | "team";
export type BackgroundConversation = {
  mode: BackgroundMode;
  executionKind?: "goal" | "loop";
  agentId: string;
  profileId?: string | null;
  nativeModel?: string | null;
  providerInstanceId?: string | null;
  reasoningEffort?: string | null;
};
export type BackgroundWork = { id: string; title: string; status: string; stage?: string };
export type NativeRemoteTask = {
  id: string;
  sessionId: string;
  runId: string;
  project?: { id: string; name: string } | null;
  conversation?: BackgroundConversation | null;
  execution?: {
    id: string;
    kind: "goal" | "loop";
    status: string;
    iterations: number;
    nextRun?: number | null;
    detail?: string | null;
  } | null;
  team?: {
    id: string;
    status: string;
    detail?: string;
    tasks: { id: string; title: string; roleId: string; phase: string; status: string }[];
    interaction?: {
      id: string;
      kind: string;
      question: string;
      options?: string[];
      truncated?: boolean;
    } | null;
  } | null;
  text: string;
  createdAt: number;
  status: string;
  result: { text: string; status: string; truncated?: boolean } | null;
  approvals: { id: string; runId?: string; data: Record<string, unknown> }[];
};
export type MobileAttachment = {
  id: string;
  name: string;
  size: number;
  mime: string;
};
export type RemoteModelOptions = {
  reasoningEfforts?: import("./reasoning-effort").ReasoningEffort[];
  native: {
    id: string;
    name: string;
    isDefault?: boolean;
    supportedReasoningEfforts?: import("./reasoning-effort").ReasoningEffort[];
    defaultReasoningEffort?: string;
  }[];
  profiles: { id: string; name: string }[];
  error?: string;
};
export type RemoteSessionEnvironment = {
  computer?: { id: string; name: string };
  sessionId: string;
  project: { id: string; name: string; directory: string };
  executor: { id: string; name: string; model: string };
  run: { token: string; status: string; busy: boolean };
  permissionMode: import("./native-wire").PermissionMode;
  authorized: boolean;
  checkedAt: number;
};
export type RemoteAgentSelection = {
  agentId: string;
  providerInstanceId?: string;
  nativeModel?: string;
  profileId?: string;
  reasoningEffort?: string;
};
export type RemoteSessionView = {
  sessionId: string;
  version: string;
  unchanged: boolean;
  snapshot?: Snapshot;
};
export const sessionResultReadCapability = "session_result_read_v1";
export type SessionResult = {
  id: string;
  kind: "completed" | "error";
  at: number;
  viewed?: true;
};
export type MobileSession = {
  kind?: "lumo";
  inboxId?: string;
  needsReview?: boolean;
  /** Latest execution identity, independent of the retained transcript window. */
  resultRunId?: string;
  result?: SessionResult;
  lumoDelegation?: {
    parentSessionId: string;
    sourceRunId: string;
    kind: "task" | "session";
    roleId?: string;
    reason?: string;
    teamId?: string;
  };
  /** Source revision and fidelity of the last received transcript window. */
  detailVersion?: string;
  messageView?: "full" | "preview";
  /** Local revision of the retained complete transcript. Never sent as authority. */
  historyVersion?: string;
  executionToken?: string;
  scheduleId?: string;
  deviceTask?: {
    id: string;
    error?: string;
    commandId?: string;
    attemptId?: string;
    contextDigest?: string;
    revision?: number;
    eventSeq?: number;
    state?: import("./context-sharing").ContextState;
  };
  providerInstanceId?: string;
  nativeModel?: string;
  reasoningEffort?: string;
  profileId?: string;
  contextIds?: string[];
  pinnedAt?: number;
  archivedAt?: number;
  roleIds?: string[];
  busy?: boolean;
  permissionMode?: import("./native-wire").PermissionMode;
  pendingApprovals?: { messageId: string; approval: RemoteApproval }[];
  queuePaused?: boolean;
  queueDetail?: string;
  queueCount?: number;
  queuedMessages?: {
    id: string;
    text: string;
    revision: number;
    pluginPush?: import("./lumo").LumoPluginSource;
    attachments?: MobileAttachment[];
  }[];
  teamRun?: {
    interaction?: {
      id: string;
      kind: string;
      question: string;
      options: string[];
      roleIds: string[];
      draft?: { name: string; identity: string };
      requestedBy: string;
    } | null;
    id: string;
    hostManaged: boolean;
    status: string;
    detail?: string;
    taskCount: number;
    completedCount: number;
    tasks: {
      id: string;
      title: string;
      name: string;
      status: string;
      phase?: string;
      waitingReason?: string;
    }[];
    members?: {
      roleId: string;
      name: string;
      state: string;
      label: string;
      detail: string;
      taskId?: string;
      messageId?: string;
      completed: number;
      total: number;
    }[];
    review?: { verdict: string; evidence: string[] };
    reworkRounds?: number;
    maxReworkRounds?: number;
  };
  execution?: { kind: "goal" | "loop"; status: string; objective: string };
  id: string;
  name: string;
  status: string;
  mode: "single" | "team";
  modeLocked?: boolean;
  agentId: string;
  workspaceId: string;
  created: number;
  messageTotal?: number;
  messages: {
    lumoWorkIds?: string[];
    lumoReplyTo?: string;
    lumoRelatedMessageId?: string;
    lumoProgress?: boolean;
    pluginPush?: import("./lumo").LumoPluginSource;
    runId?: string;
    agentId?: string;
    roleId?: string;
    avatar?: string;
    finishedAt?: number;
    agentReadyAt?: number;
    segmentClosed?: boolean;
    teamRunId?: string;
    teamTaskId?: string;
    teamTaskTitle?: string;
    agentHealth?: { state: string; detail: string; at: number; idleMs: number };
    agentConfiguration?: { model?: string; provider?: string; reasoningEffort?: string };
    id: string;
    name: string;
    role: string;
    text: string;
    blocks?: (import("./activity").ToolBlock & {
      truncated?: boolean;
      contentVersion?: string;
      textReference?: { sessionId: string; messageId?: string };
    })[];
    time: number;
    status?: string;
    sendError?: string;
    mentionNames?: string[];
    failed?: boolean;
    executionKind?: "goal" | "loop";
    fileChanges?: import("./message-files").FileChange[];
    fileChangeCount?: number;
    fileChangeSummary?: import("./message-files").FileChangeSummary;
    artifacts?: { path: string; name: string; extension: string }[];
    attachments?: MobileAttachment[];
    approval?: RemoteApproval;
  }[];
};
export type RemoteApproval = {
  id?: string;
  title?: string;
  description?: string;
  command?: string;
  question?: boolean;
  localOnly?: boolean;
  input?: {
    command?: string | string[];
    questions?: unknown[];
    lumo?: import("./approval-details").LumoApproval;
  };
};
export type RemoteScope = "approval" | "screen" | "collaboration" | "collaboration_screen";
export const combinedRemoteScopeCapability = "collaboration_screen";

export function remoteScope(value: unknown): RemoteScope {
  if (value === undefined) return "collaboration";
  if (value === "collaboration" || value === "screen" || value === "collaboration_screen")
    return value;
  return "approval";
}

export function allowsCollaboration(scope: RemoteScope) {
  return scope === "collaboration" || scope === "collaboration_screen";
}

export function allowsDesktopControl(scope: RemoteScope) {
  return scope === "screen" || scope === "collaboration_screen";
}

export function canControlDesktop(state?: ConnectionState) {
  return (
    state?.status === "connected" &&
    state.authorization === "authorized" &&
    state.snapshot.capabilities?.includes("remote_screen_v1") === true
  );
}
export function canKeepDesktop(device?: SavedDevice, state?: ConnectionState) {
  return (
    !!device &&
    !device.paused &&
    !!state?.pairing &&
    !state.replaced &&
    state.authorization !== "revoked" &&
    (state.status !== "connected" || canControlDesktop(state))
  );
}

export const positionedScrollCapability = "remote_screen_positioned_scroll";
export const remoteScreenTimeout = (method: string) =>
  method === "remote_screen_input" ? 4500 : 8000;
export const screenKeys = {
  Enter: "回车",
  Backspace: "退格",
  Escape: "Esc",
  Tab: "Tab",
  SwitchApp: "切换应用",
  ArrowUp: "↑",
  ArrowDown: "↓",
  ArrowLeft: "←",
  ArrowRight: "→",
  Space: "空格",
  Copy: "复制",
  Paste: "粘贴",
  SelectAll: "全选",
  Undo: "撤销",
} as const;
export function screenKeyLabel(key: keyof typeof screenKeys, translate: Translate = chineseCopy) {
  const english: Partial<Record<keyof typeof screenKeys, string>> = {
    Enter: "Enter",
    Backspace: "Backspace",
    SwitchApp: "Switch app",
    Space: "Space",
    Copy: "Copy",
    Paste: "Paste",
    SelectAll: "Select all",
    Undo: "Undo",
  };
  return translate(screenKeys[key], english[key] ?? screenKeys[key]);
}
export type RemoteScreenInput =
  | { kind: "click" | "double" | "right" | "move"; x: number; y: number }
  | { kind: "drag"; x: number; y: number; toX: number; toY: number }
  | { kind: "scroll"; delta: number; x?: number; y?: number }
  | { kind: "text"; text: string }
  | { kind: "key"; key: keyof typeof screenKeys };
export type RemoteDisplay = { id: string; primary: boolean };
export type RemoteWindowFrame = {
  displayId?: string;
  displays?: RemoteDisplay[];
  id: string;
  revision: string;
  image?: string;
  width: number;
  height: number;
};
export type Snapshot = {
  selectedSessionId?: string;
  lumoAppearanceVersion?: string;
  sessionIndexVersion?: string;
  sessionIndexTotal?: number;
  taskInboxCounts?: Record<"pending" | "started" | "dismissed", number>;
  taskCenterVersion?: string;
  teamCollaborationEnabled?: boolean;
  teamCollaborationVersion?: number;
  scheduleCount?: number;
  providerInstances?: { id: string; agentId: string; name: string }[];
  device?: { id: string; name: string };
  capabilities?: string[];
  teamCollaborationHasTeams?: boolean;
  roles?: { id: string; name: string; agentId: string }[];
  sessions: MobileSession[];
  agents: { id: string; name: string; customModels?: boolean }[];
  workspaces: { id: string; name: string; pinnedAt?: number }[];
  updated: number;
};
export type RemoteTaskCenterBootstrap = {
  teamsEnabled: boolean;
  teamVersion: number;
};
export type ConnectionState = {
  connectionEpoch?: number;
  snapshotReady?: boolean;
  taskCenterBootstrap?: RemoteTaskCenterBootstrap;
  replaced?: true;
  authorization?: "authorized" | "revoked";
  pairingRequest?: {
    requestId: string;
    deviceName: string;
    fingerprint: string;
    expiresAt: number;
    targetDeviceName: string;
  };
  availability?: RemoteAvailability;
  devices?: SavedDevice[];
  activeDeviceId?: string;
  status: "offline" | "connecting" | "waiting" | "connected";
  pairing?: Pairing;
  snapshot: Snapshot;
  error: string;
};
export type SavedDevice = {
  authorized?: boolean;
  paused?: true;
  availability?: RemoteAvailability;
  id: string;
  name: string;
  customName?: boolean;
  computerId?: string;
  status: ConnectionState["status"];
};

export type RemoteSessionSummary = Omit<MobileSession, "messages"> & {
  activity: number;
  completedAt?: number;
  messages?: never;
};
export type RemoteSessionIndex = {
  items: RemoteSessionSummary[];
  total: number;
  version: string;
};

export type RemoteComposerItem = {
  id: string;
  name: string;
  kind?: string;
  description?: string;
};
export type RemoteComposerCommand = {
  id: string;
  name: string;
  description: string;
  native?: boolean;
};
export type RemoteComposerCatalog = {
  mentions: RemoteComposerItem[];
  commands: RemoteComposerCommand[];
};
