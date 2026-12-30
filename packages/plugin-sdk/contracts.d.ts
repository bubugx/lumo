import type {
  TaskInboxDraft,
  TaskInboxItem,
  TaskInboxProposal,
  TaskInboxStage,
} from "@lumo/protocol/task-inbox";

export type KnowledgeSource = {
  kind: "text" | "files" | "directory" | "website";
  paths?: string[];
  text?: string;
  url?: string;
  maxPages?: number;
};
export interface KnowledgeResource {
  id: string;
  name: string;
  path: string;
  content: string;
  enabled: boolean;
  kind: "knowledge";
}
export interface KnowledgeHit {
  id: string;
  title: string;
  source: string;
  text: string;
  collection: string;
  retrieval: string[];
  score: number;
}
export type TaskProposalRequest = Omit<TaskInboxProposal, "draft"> & {
  draft: Pick<TaskInboxDraft, "title" | "instruction"> & Partial<TaskInboxDraft>;
  stage?: TaskInboxStage;
  evidence?: string;
};
export type NotificationRequest = {
  title: string;
  text: string;
};
export type ConciergePushMode = "notify" | "wake";
export type ConciergePushSourceRef = {
  label: string;
  url?: string;
};
export type ConciergePushRequest = {
  /** Stable idempotency key unique within the plugin; retries must reuse it. */
  idempotencyKey: string;
  /** notify: write to Lumo concierge stream (zero tokens); wake: enqueue to wake Lumo concierge. */
  mode: ConciergePushMode;
  /** Optional short title (max 160 chars) for card header and system notification title. */
  title?: string;
  /** Markdown message body (max 32 KiB). */
  text: string;
  /** Optional external source summary/link displayed in the card metadata area. */
  sourceRef?: ConciergePushSourceRef;
  /** Optional suggested project workspaceIds (hint only; does not expand authorization). */
  workspaceIds?: string[];
  /** Whether to show a desktop notification when user is not viewing concierge (default true). */
  desktopNotify?: boolean;
};
export type ConciergePushReceipt = {
  sessionId: string;
  messageId: string;
  mode: ConciergePushMode;
  /** Enqueued runId (present only in wake mode). */
  runId?: string;
  /** True when replaying an existing idempotent push. */
  deduplicated: boolean;
  status: "delivered" | "queued";
};
export function invoke(method: "notifications.send", args: NotificationRequest): Promise<null>;
export function invoke(method: "sidebar.setBadge", args: { count: number }): Promise<null>;
export function invoke(
  method: "concierge.push",
  args: ConciergePushRequest,
): Promise<ConciergePushReceipt>;
export function invoke(method: "tasks.propose", args: TaskProposalRequest): Promise<TaskInboxItem>;
export function invoke<T = unknown>(method: string, args?: Record<string, unknown>): Promise<T>;
export const knowledge: {
  list(): Promise<KnowledgeResource[]>;
  save(name: string, sources: KnowledgeSource[], path?: string): Promise<KnowledgeResource>;
  search(
    paths: string[],
    query: string,
  ): Promise<{ results: KnowledgeHit[]; mode: string; notice?: string }>;
  pickSources(directory?: boolean): Promise<string[]>;
};
export type StorageListOptions = {
  collection?: string;
  prefix?: string;
  offset?: number;
  limit?: number;
  includeValues?: boolean;
};
export type StoragePage = {
  items: {
    key: string | null;
    recordId: string;
    bytes: number;
    updatedAt: number;
    value?: unknown;
  }[];
  total: number;
};
export type StorageOperation = {
  type: "set" | "delete";
  collection?: string;
  key: string;
  value?: unknown;
};
export interface StorageCollection {
  get<T>(key: string): Promise<T | null>;
  set(key: string, value: unknown): Promise<{ ok: boolean }>;
  delete(key: string): Promise<{ ok: boolean }>;
  list(options?: Omit<StorageListOptions, "collection">): Promise<StoragePage>;
}
export const storage: {
  get<T>(key: string): Promise<T | null>;
  set(key: string, value: unknown): Promise<{ ok: boolean }>;
  delete(key: string, collection?: string): Promise<{ ok: boolean }>;
  list(options?: StorageListOptions): Promise<StoragePage>;
  batch(operations: StorageOperation[]): Promise<{ ok: boolean }>;
  stats(): Promise<{ records: number; bytes: number; quota: number }>;
  collection(name: string): StorageCollection;
};
export const composer: {
  write(
    text: string,
    options?: {
      mode?: "append" | "replace";
      mentionIds?: string[];
      references?: { sourceId: string; itemId: string }[];
      files?: { name: string; data: string }[];
    },
  ): Promise<{ ok: boolean }>;
};
export const notifications: {
  /** Submit a desktop system notification. Requires notifications.send permission. */
  send(args: NotificationRequest): Promise<null>;
};
export const sidebar: {
  /** Update this plugin's sidebar badge. Zero clears it. Requires sidebar.badge permission. */
  setBadge(count: number): Promise<null>;
};
export const concierge: {
  /** Push a message to Lumo concierge or wake concierge to process an event. Requires concierge.push permission. */
  push(args: ConciergePushRequest): Promise<ConciergePushReceipt>;
};
export interface BackgroundProcessStatus {
  state: "running" | "stopped";
  pid: number | null;
  exitCode: number | null;
  outputBase64: string;
  outputOffset: number;
}
/** Manage the plugin's bundled program with the user's process.background grant. */
export const backgroundProcess: {
  start(): Promise<BackgroundProcessStatus>;
  status(): Promise<BackgroundProcessStatus>;
  stop(): Promise<BackgroundProcessStatus>;
  write(text: string): Promise<null>;
};
export const figma: {
  status(): Promise<{ connected: boolean; name?: string }>;
  connect(token: string): Promise<{ connected: boolean; name: string }>;
  disconnect(): Promise<{ connected: false }>;
  file(fileKey: string): Promise<Record<string, unknown>>;
  nodes(fileKey: string, ids: string[]): Promise<Record<string, unknown>>;
  render(
    fileKey: string,
    nodeId: string,
    format?: "png" | "svg",
  ): Promise<{ data: string; mime: string; nodeId: string; format: string }>;
};

export interface PluginContribution {
  id: string;
  label: string;
  description?: string;
}
export interface PluginManifest {
  apiVersion: 1;
  id: string;
  name: string;
  version: string;
  description: string;
  permissions: string[];
  backgroundProcess?: Partial<
    Record<"macos-aarch64" | "macos-x86_64" | "linux-aarch64" | "linux-x86_64", string>
  >;
  icon?: string;
  entry?: string;
  panel?: string;
  minimumClientVersion?: string;
  contributes?: {
    sidebar?: PluginContribution;
    tool?: PluginContribution;
    tools?: {
      /** session: available without a resource reference; default: reference. Shared by Agent and plugin callers. */
      scope?: "session" | "reference";
      name: string;
      description: string;
      method:
        | "figma.nodes"
        | "figma.render"
        | "storage.get"
        | "design.document"
        | "design.preview"
        | "design.edit"
        | "design.history"
        | "requirements.list"
        | "requirements.get"
        | "requirements.bound"
        | "requirements.create"
        | "requirements.edit"
        | "requirements.comment"
        | "requirements.resolve"
        | "requirements.status"
        | "requirements.bind"
        | "requirements.archive"
        | "plugin.command";
      command?: string;
      inputSchema?: Record<string, unknown>;
      readOnly?: boolean;
    }[];
  };
}
export function on(event: "knowledge.changed", callback: () => void): () => void;
export function on(
  event: "surface.changed",
  callback: (detail: { visible: boolean }) => void,
): () => void;
export const agent: {
  attachContext(context: {
    label: string;
    scope: {
      fileKey?: string;
      nodeId?: string;
      kind?: "plugin";
      resourceId?: string;
      projectId?: string;
      access?: "read" | "write";
    };
    dataKey: string;
  }): Promise<{
    id: string;
    pluginId: string;
    label: string;
    scope: {
      fileKey: string;
      nodeId: string;
      projectId?: string;
      access?: "read" | "write";
    };
    dataKey: string;
  }>;
};

/** Revisioned local design store, shared by the canvas and Agent tools. */
export const design: {
  list(): Promise<{ id: string; name: string; revision: number; pageCount: number }[]>;
  get(projectId: string): Promise<Record<string, unknown>>;
  create(args: {
    projectId: string;
    commandId: string;
    document?: Record<string, unknown>;
    name?: string;
  }): Promise<Record<string, unknown>>;
  edit(args: DesignEditRequest): Promise<Record<string, unknown>>;
  undo(args: {
    projectId: string;
    expectedRevision: number;
    commandId: string;
  }): Promise<Record<string, unknown>>;
  redo(args: {
    projectId: string;
    expectedRevision: number;
    commandId: string;
  }): Promise<Record<string, unknown>>;
  invoke(action: string, args: Record<string, unknown>): Promise<unknown>;
};

export type DesignNodeType =
  | "PAGE"
  | "FRAME"
  | "GROUP"
  | "RECTANGLE"
  | "ELLIPSE"
  | "TEXT"
  | "LINE"
  | "VECTOR"
  | "IMAGE"
  | "COMPONENT"
  | "INSTANCE";
export type DesignOperation =
  | {
      op: "create";
      id: string;
      type: DesignNodeType;
      parentId?: string;
      props?: Record<string, unknown>;
    }
  | { op: "update"; id: string; props: Record<string, unknown> }
  | { op: "move"; id: string; parentId: string; index?: number }
  | { op: "delete" | "component"; id: string }
  | { op: "rename"; name: string }
  | { op: "tokens"; tokens: { name: string; type: string; value: unknown }[] }
  | {
      op: "assets";
      assets: Record<
        string,
        {
          mime: "image/png" | "image/jpeg" | "image/webp" | "image/gif";
          data: string;
        }
      >;
    };
export interface DesignEditRequest {
  projectId: string;
  expectedRevision: number;
  commandId: string;
  operations: DesignOperation[];
}

export type ToolResult<T = unknown> = {
  content: ({ type: "text"; text: string } | { type: "image"; mimeType: string; data: string })[];
  isError?: boolean;
  structuredContent?: T;
};
export type ToolInvocation = {
  module: string;
  tool: string;
  arguments: Record<string, unknown>;
  /** Reuse on uncertain results. A new ID is a new operation. */
  commandId: string;
};
export type ToolGraph = {
  total: number;
  nodes: { id: string; kind: "consumer" | "provider" | "tool" }[];
  edges: {
    from: string;
    to: string;
    callId: string;
    parentId?: string | null;
    traceId?: string;
    status?: string;
    kind?: string;
  }[];
  items: {
    id: string;
    traceId: string;
    parentId: string | null;
    caller: string;
    provider: string;
    module: string;
    tool: string;
    status: "running" | "succeeded" | "failed";
    startedAt: number;
    durationMs: number | null;
  }[];
};
export const tools: {
  /** tools.read or tools.call permission; returns module summaries, not schemas or resource bodies. */
  search(options?: { query?: string; offset?: number; limit?: number }): Promise<ToolResult>;
  load(options: {
    module?: string;
    tools?: string[];
    action?: "load" | "unload" | "reset" | "status";
  }): Promise<ToolResult>;
  read<T = unknown>(options: ToolInvocation): Promise<ToolResult<T>>;
  /** Requires tools.call. A readonly provider call cannot delegate a write. */
  call<T = unknown>(options: ToolInvocation): Promise<ToolResult<T>>;
  graph(options?: { traceId?: string; offset?: number; limit?: number }): Promise<ToolGraph>;
  readonly isRuntime: boolean;
  handle(
    command: string,
    handler: (
      input: Record<string, unknown>,
      context: {
        scope: Record<string, unknown>;
        reference: string;
        sessionId: string;
        commandId: string;
      },
    ) => unknown | Promise<unknown>,
  ): () => void;
};
export interface DesignLayoutProperties {
  layout?: "none" | "horizontal" | "vertical";
  layoutWrap?: boolean;
  justify?: "start" | "center" | "end" | "space-between";
  align?: "start" | "center" | "end" | "stretch";
  widthSizing?: "fixed" | "fill" | "hug";
  heightSizing?: "fixed" | "fill" | "hug";
  paddingTop?: number;
  paddingRight?: number;
  paddingBottom?: number;
  paddingLeft?: number;
  gap?: number;
  counterGap?: number;
  minWidth?: number;
  minHeight?: number;
  maxWidth?: number;
  maxHeight?: number;
  layoutPositioning?: "auto" | "absolute";
}

export interface EditorContext {
  profileId: string | null;
  profiles: { id: string; name: string }[];
  roles: { id: string; name: string }[];
}
export interface EditorAssist {
  profileId: string;
  roleId?: string;
  prompt: string;
  text: string;
  title?: string;
  history?: { role: "user" | "assistant"; content: string }[];
}
export type EditorAsset =
  | { action: "put"; name: string; mime: string; data: string }
  | { action: "read"; id: string }
  | { action: "import"; url: string; name?: string };
export const editor: {
  context(): Promise<EditorContext>;
  assist(args: EditorAssist): Promise<{ text: string; profileId: string; usage: unknown }>;
  asset(
    args: EditorAsset,
  ): Promise<{ id: string; name: string; mime: string; data?: string; bytes?: number }>;
};

export interface CollaborationTask {
  id: string;
  roleId: string;
  title: string;
  instruction?: string;
  phase: string;
  status: string;
  dependsOn: string[];
  handoffFrom?: string[];
  waitingReason?: string;
  messageId?: string;
}
export interface CollaborationFrame {
  id: string;
  at: number;
  taskId: string;
  roleId: string;
  title: string;
  phase: string;
  status: string;
  dependsOn: string[];
  handoffFrom?: string[];
}
export interface CollaborationSnapshot {
  capabilities?: { actions: string[] };
  devices?: {
    id: string;
    name: string;
    status: string;
    workspaceId?: string;
    workspaceName?: string;
    projectPath?: string;
    enabled?: boolean;
    agentNames?: string[];
  }[];
  attempts?: {
    id: string;
    taskId: string;
    deviceId: string;
    deviceName: string;
    cwd?: string;
    baseRevision?: string;
    status: string;
    sessionId?: string;
    startedAt?: number;
    endedAt?: number;
  }[];
  actionRequests?: {
    id: string;
    kind: string;
    title: string;
    status: string;
    taskId?: string;
    attemptId?: string;
    deviceId?: string;
  }[];
  handoffs?: {
    id: string;
    title: string;
    summary: string;
    taskId: string;
    fromRoleId: string;
    attemptId?: string;
    artifactVersion?: string;
    at?: number;
    toTaskIds?: string[];
    providedToTaskIds?: string[];
  }[];
  version: number;
  session: { id: string; name: string };
  roles: { id: string; name: string; color: string }[];
  run: null | {
    id: string;
    status: string;
    coordinatorId: string;
    detail?: string;
    tasks: CollaborationTask[];
    timeline: CollaborationFrame[];
    artifacts: { path: string; title: string; summary: string; taskId: string; roleId: string }[];
  };
  activities: {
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
  messages: {
    id: string;
    roleId?: string;
    role: string;
    name: string;
    taskId?: string;
    time: number;
    finishedAt?: number;
    status?: string;
    mentionIds: string[];
    text: string;
    tools: { id: string; name: string; status?: string }[];
  }[];
}
export const collaboration: {
  action(args: {
    action: "focus" | "supplement" | "reconcile" | "source-session" | "changes" | "artifact";
    taskId?: string;
    attemptId?: string;
    requestId?: string;
    deviceId?: string;
    sessionId?: string;
    path?: string;
  }): Promise<unknown>;
  openResource(key: string): Promise<unknown>;
  snapshot(): Promise<CollaborationSnapshot | null>;
  onChanged(callback: () => void): () => void;
};

export function on(event: "collaboration.changed", callback: () => void): () => void;

export function on(
  event: "workflow.generation.delta",
  callback: (detail: {
    requestId: string;
    active?: boolean;
    type?: string;
    text?: string;
    question?: string;
    options?: string[];
  }) => void,
): () => void;
