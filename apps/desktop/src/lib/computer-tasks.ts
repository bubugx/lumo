import { t } from "./i18n";
import { useEffect, useMemo } from "react";
import { create } from "zustand";
import { taskInboxWorkspaceIds } from "@lumo/protocol/task-inbox";
import type {
  TaskInboxAction,
  TaskInboxDraft,
  TaskInboxItem,
  TaskInboxPage,
  TaskInboxProposal,
} from "@lumo/protocol/task-inbox";
import { computerObjectId, computerReference, sourceObjectId } from "./computer-identity";
import {
  computerName,
  computerRequest,
  openComputerSession,
  useComputerWorkspace,
} from "./computer-workspace";
import { devices } from "./devices";
import {
  emptyInboxPage,
  applyTaskInboxMutation,
  createTaskInboxClient,
  refreshTaskInbox,
  taskInbox,
  useTaskInbox,
  type TaskInboxClient,
} from "./task-inbox";
import { taskInboxExecutionUnavailable } from "./task-inbox-availability";
import { useHub } from "./store";
import { computerSessionSummaries } from "./computer-session-index";
import { errorText } from "./bridge";

type PageState = { page: TaskInboxPage; loading: boolean; error: string; updated: number };
export const useComputerTasks = create<{ pages: Record<string, PageState> }>(() => ({ pages: {} }));
const pending = new Map<string, Promise<TaskInboxPage>>();
const refreshAgain = new Set<string>();
const clients = new Map<string, TaskInboxClient>();
export function mapComputerDraft(deviceId: string, draft: TaskInboxDraft): TaskInboxDraft {
  return {
    ...draft,
    workspaceIds: draft.workspaceIds?.map((id) => computerObjectId(deviceId, id)),
    automation: draft.automation
      ? {
          ...draft.automation,
          roleId: draft.automation.roleId
            ? computerObjectId(deviceId, draft.automation.roleId)
            : undefined,
          dependencies: draft.automation.dependencies.map((id) => computerObjectId(deviceId, id)),
        }
      : undefined,
    ...Object.fromEntries(
      (["workspaceId", "agentId", "profileId"] as const).map((key) => [
        key,
        draft[key] ? computerObjectId(deviceId, draft[key]) : "",
      ]),
    ),
  };
}
export function mapComputerTask(deviceId: string, item: TaskInboxItem): TaskInboxItem {
  return {
    ...item,
    ...mapComputerDraft(deviceId, item),
    id: computerObjectId(deviceId, item.id),
    sessionId: item.sessionId ? computerObjectId(deviceId, item.sessionId) : undefined,
    source: {
      ...item.source,
      sessionId: item.source.sessionId
        ? computerObjectId(deviceId, item.source.sessionId)
        : undefined,
    },
    original: item.original ? mapComputerDraft(deviceId, item.original) : undefined,
    resources: item.resources?.map((resource) => ({
      ...resource,
      sessionId: computerObjectId(deviceId, resource.sessionId),
    })),
  };
}
function sourceDraft(deviceId: string, draft: TaskInboxDraft) {
  return {
    ...draft,
    workspaceIds: draft.workspaceIds?.map((id) => sourceObjectId(id, deviceId)),
    automation: draft.automation
      ? {
          ...draft.automation,
          roleId: draft.automation.roleId
            ? sourceObjectId(draft.automation.roleId, deviceId)
            : undefined,
          dependencies: draft.automation.dependencies.map((id) => sourceObjectId(id, deviceId)),
        }
      : undefined,
    ...Object.fromEntries(
      (["workspaceId", "agentId", "profileId"] as const).map((key) => [
        key,
        sourceObjectId(draft[key], deviceId),
      ]),
    ),
  };
}
function sourceTaskArgs(deviceId: string, method: string, args: Record<string, unknown> = {}) {
  const result = { ...args };
  for (const key of ["id", "sessionId"] as const)
    if (typeof result[key] === "string" && result[key])
      result[key] = sourceObjectId(result[key] as string, deviceId);
  if (result.draft) result.draft = sourceDraft(deviceId, result.draft as TaskInboxDraft);
  if (result.proposal) {
    const proposal = result.proposal as { draft: TaskInboxDraft };
    result.proposal = { ...proposal, draft: sourceDraft(deviceId, proposal.draft) };
  }
  if (result.request) {
    const request = result.request as TaskInboxAction;
    const before = computerReference(request.beforeId);
    if (request.beforeId && (!before || before.deviceId !== deviceId))
      throw Error(
        t(
          "不能通过排序把任务移动到另一台电脑。请在目标电脑范围内排序。",
          "Reorder tasks within their current computer.",
        ),
      );
    result.request = {
      ...request,
      id: sourceObjectId(request.id, deviceId),
      beforeId: before?.id,
      draft: request.draft ? sourceDraft(deviceId, request.draft) : undefined,
      note:
        (request.action === "link-session" || request.action === "reassign-role") && request.note
          ? sourceObjectId(request.note, deviceId)
          : request.note,
    };
  }
  return { method, args: result };
}

export function refreshComputerTasks(deviceId: string): Promise<TaskInboxPage> {
  const active = pending.get(deviceId);
  if (active) {
    refreshAgain.add(deviceId);
    return active;
  }
  const previous = useComputerTasks.getState().pages[deviceId];
  const publish = (state: PageState) => {
    if (useComputerWorkspace.getState().computers.some((computer) => computer.id === deviceId))
      useComputerTasks.setState((current) => ({ pages: { ...current.pages, [deviceId]: state } }));
  };
  publish({
    page: previous?.page || emptyInboxPage,
    loading: true,
    error: "",
    updated: previous?.updated || 0,
  });
  const request = (async () => {
    try {
      let page: TaskInboxPage;
      do {
        refreshAgain.delete(deviceId);
        let offset = 0;
        const items = new Map<string, TaskInboxItem>();
        let counts = { ...emptyInboxPage.counts };
        for (;;) {
          const result = await computerRequest<TaskInboxPage>(deviceId, "task_inbox_list", {
            offset,
            limit: 100,
          });
          counts = result.counts;
          for (const item of result.items)
            if (item.state !== "dismissed") items.set(item.id, mapComputerTask(deviceId, item));
          offset += result.items.length;
          if (offset >= result.total) break;
          if (!result.items.length)
            throw Error(
              t("任务列表未取回完整，请刷新。", "The task list is incomplete. Refresh it."),
            );
        }
        page = { items: [...items.values()], total: items.size, counts };
        // A snapshot notification can arrive while the previous read is in
        // flight. Finish a fresh read before resolving either caller.
      } while (refreshAgain.has(deviceId));
      publish({ page, loading: false, error: "", updated: Date.now() });
      return page;
    } catch (error) {
      const latest = useComputerTasks.getState().pages[deviceId] || previous;
      publish({
        page: latest?.page || emptyInboxPage,
        loading: false,
        error: errorText(error),
        updated: latest?.updated || 0,
      });
      if (latest && (previous || latest.updated)) return latest.page;
      throw error;
    }
  })().finally(() => {
    pending.delete(deviceId);
    refreshAgain.delete(deviceId);
  });
  pending.set(deviceId, request);
  return request;
}

export function computerTaskDraft(deviceId: string, item?: TaskInboxItem): TaskInboxDraft {
  if (item)
    return {
      automation: item.automation ? structuredClone(item.automation) : undefined,
      manualDispatch: item.manualDispatch || undefined,
      title: item.title,
      instruction: item.instruction,
      note: item.note,
      mentionIds: item.mentionIds ? [...item.mentionIds] : undefined,
      attachments: item.attachments ? [...item.attachments] : undefined,
      workspaceId: item.workspaceId,
      workspaceIds: item.workspaceIds ? [...item.workspaceIds] : undefined,
      workspaceMode: item.workspaceMode,
      workspacePath: item.workspacePath,
      agentId: item.agentId,
      profileId: item.profileId,
      nativeModel: item.nativeModel,
      reasoningEffort: item.reasoningEffort,
      permissionMode: item.permissionMode,
      parameters: { ...item.parameters },
    };
  const snapshot = devices.snapshotFor(deviceId)?.snapshot;
  const agent = snapshot?.agents[0];
  return {
    title: "",
    instruction: "",
    note: "",
    workspaceId: "",
    agentId: agent ? computerObjectId(deviceId, agent.id) : "",
    profileId: "",
    permissionMode: snapshot?.capabilities?.includes("task_default_permission_v1")
      ? "default"
      : "ask",
    parameters: {},
  };
}

export function computerTaskClient(deviceId?: string): TaskInboxClient {
  if (!deviceId || deviceId === "local" || deviceId === "all") return taskInbox;
  const old = clients.get(deviceId);
  if (old) return old;
  const supportsPlacement = () =>
    devices.snapshotFor(deviceId)?.snapshot.capabilities?.includes("task_board_placement_v1") ===
    true;
  const client = createTaskInboxClient({
    supportsPlacement,
    async request<T>(method: string, args: Record<string, unknown> = {}): Promise<T> {
      const capabilities = devices.snapshotFor(deviceId)?.snapshot.capabilities;
      if (
        !capabilities?.some(
          (capability) => capability === "desktop_workspace_v1" || capability === "task_inbox_v1",
        )
      )
        throw Error(
          t(
            "请更新 {0} 上的 Lumo，以管理完整任务看板。",
            "Update Lumo on {0} to manage the full task board.",
            computerName(deviceId),
          ),
        );
      const request = sourceTaskArgs(deviceId, method, args);
      if (method === "task_inbox_submit" && !capabilities?.includes("task_global_automation_v1")) {
        const proposal = request.args.proposal as TaskInboxProposal;
        proposal.draft.automation = {
          roleMode: "auto",
          dependencies: [],
          rules: "",
          ...proposal.draft.automation,
          enabled: true,
        };
      }
      const value = await computerRequest<TaskInboxItem | TaskInboxPage>(
        deviceId,
        request.method,
        request.args,
      );
      return (
        "items" in value
          ? { ...value, items: value.items.map((item) => mapComputerTask(deviceId, item)) }
          : mapComputerTask(deviceId, value)
      ) as T;
    },
    applyMutation(item, previous, deleted) {
      useComputerTasks.setState((state) => {
        const current = state.pages[deviceId];
        if (!current) return state;
        const page = applyTaskInboxMutation(current.page, item, previous, deleted);
        if (page === current.page) return state;
        if (pending.has(deviceId)) refreshAgain.add(deviceId);
        return {
          pages: {
            ...state.pages,
            [deviceId]: { ...current, page, updated: Date.now(), error: "" },
          },
        };
      });
      // Older hosts could renumber the other cards during an ordinary move.
      if (!useComputerTasks.getState().pages[deviceId] || !supportsPlacement())
        void refreshComputerTasks(deviceId).catch(() => {});
    },
    refresh: () => refreshComputerTasks(deviceId),
    listAll: () => refreshComputerTasks(deviceId),
    draft: (item) => computerTaskDraft(deviceId, item),
    openSession(item) {
      const session = computerReference(item.sessionId);
      if (!session) throw Error(t("任务尚无执行会话。", "This task has no run chat yet."));
      openComputerSession(session.deviceId, session.id);
    },
  });
  clients.set(deviceId, client);
  return client;
}

export function computerTaskClientFor(item: TaskInboxItem | string) {
  return computerTaskClient(computerReference(typeof item === "string" ? item : item.id)?.deviceId);
}

/** Per-item dispatch means an open detail remains bound even when its browsing filter changes. */
export const routedTaskInbox: TaskInboxClient = {
  ...taskInbox,
  get: (id) => computerTaskClientFor(id).get(id),
  resource: (item, resource, remove) =>
    computerTaskClientFor(item).resource(item, resource, remove),
  action: (item, action) => {
    if (
      action.action === "link-session" &&
      computerReference(item.id)?.deviceId !== computerReference(action.note)?.deviceId
    )
      return Promise.reject(
        Error(t("请选择任务所在电脑上的会话。", "Choose a chat on the computer hosting the task.")),
      );
    return computerTaskClientFor(item).action(item, action);
  },
  move: (item, stage, beforeId, note) => {
    // A mixed board may place another computer's card next to this card. Stage
    // changes stay on the owner; cross-computer ordering has no source meaning.
    const owner = computerReference(item.id)?.deviceId;
    const beforeOwner = computerReference(beforeId)?.deviceId;
    return computerTaskClientFor(item).move(
      item,
      stage,
      owner === beforeOwner && !computerReference(beforeId)?.id.startsWith("view-session/")
        ? beforeId
        : undefined,
      note,
    );
  },
  review: (item, verdict, note) => computerTaskClientFor(item).review(item, verdict, note),
  reorder: (item, beforeId) => computerTaskClientFor(item).reorder(item, beforeId),
  update: (item, action, draft) => computerTaskClientFor(item).update(item, action, draft),
  start: (item, draft) => computerTaskClientFor(item).start(item, draft),
  openSession: (item) => computerTaskClientFor(item).openSession(item),
  remove: async (items) => {
    for (const item of items) await computerTaskClientFor(item).remove([item]);
  },
};

export function computerTaskUnavailable(
  draft: Parameters<typeof taskInboxExecutionUnavailable>[0],
  hub: Parameters<typeof taskInboxExecutionUnavailable>[1],
) {
  const reference =
    computerReference("id" in draft ? draft.id : draft.agentId) || computerReference(draft.agentId);
  if (!reference) return taskInboxExecutionUnavailable(draft, hub);
  const state = devices.snapshotFor(reference.deviceId);
  if (state?.status !== "connected")
    return t(
      "执行电脑暂时无法连接，请重新连接后操作。",
      "Reconnect the host computer to continue.",
    );
  if (
    !state.snapshot.capabilities?.some(
      (capability) => capability === "desktop_workspace_v1" || capability === "task_inbox_v1",
    )
  )
    return t("请更新执行电脑上的 Lumo。", "Update Lumo on the host computer.");
  if (draft.controlPending)
    return t(
      "停止尚未确认，请先核对原执行。",
      "The stop is still unconfirmed. Check the original run first.",
    );
  if (!state.snapshot.agents.some((agent) => agent.id === computerReference(draft.agentId)?.id))
    return t(
      "执行电脑上的执行器不可用，请重新选择。",
      "The host agent is unavailable. Select another agent.",
    );
  if (
    taskInboxWorkspaceIds(draft).some(
      (id) =>
        !state.snapshot.workspaces.some((workspace) => workspace.id === computerReference(id)?.id),
    )
  )
    return t(
      "执行电脑上的项目尚未同步或已移除。",
      "The project on the host computer is unsynced or has been removed.",
    );
  return "";
}

export function useComputerTaskPage(scopeOverride?: string) {
  const selectedScope = useComputerWorkspace((state) => state.scopes.tasks);
  const scope = scopeOverride ?? selectedScope;
  const computers = useComputerWorkspace((state) => state.computers);
  const pages = useComputerTasks((state) => state.pages);
  const local = useTaskInbox((state) => state.page);
  const indexes = useComputerWorkspace((state) => state.indexes);
  // Only the combined task page with other computers includes synthetic
  // execution rows from local conversations.
  const localSessions = useHub((state) =>
    scope === "all" && computers.length ? state.sessions : undefined,
  );
  useEffect(() => {
    if (scope === "local") return;
    const selected = computers.filter((computer) => scope === "all" || computer.id === scope);
    const versions = new Map<string, string | undefined>();
    const refresh = () => {
      for (const computer of selected) {
        const connection = devices.snapshotFor(computer.id);
        if (connection?.status !== "connected") continue;
        const version = connection.snapshot.taskCenterVersion;
        if (!versions.has(computer.id) || versions.get(computer.id) !== version) {
          versions.set(computer.id, version);
          void refreshComputerTasks(computer.id).catch(() => {});
        }
      }
    };
    refresh();
    return devices.subscribe(refresh);
  }, [scope, computers]);
  const page = useMemo(
    () => computerTaskPageSnapshot(scope),
    [scope, computers, pages, local, indexes, localSessions],
  );
  const read = async () => {
    if (scope === "local") {
      await refreshTaskInbox();
      const { error } = useTaskInbox.getState();
      if (error) throw Error(error);
      return;
    }
    const requests: Promise<unknown>[] = [];
    if (scope === "all") requests.push(refreshTaskInbox());
    for (const computer of computers)
      if ((scope === "all" || computer.id === scope) && computer.status === "connected")
        requests.push(refreshComputerTasks(computer.id));
    await Promise.allSettled(requests);
  };
  return { scope, page, pages, refresh: read };
}

export function computerTaskPageSnapshot(scope: string): TaskInboxPage {
  const local = useTaskInbox.getState().page;
  const computers = useComputerWorkspace.getState().computers;
  const pages = useComputerTasks.getState().pages;
  if (scope === "local" || !computers.length) return local;
  const items = scope === "all" ? [...local.items] : [];
  const counts = scope === "all" ? { ...local.counts } : { ...emptyInboxPage.counts };
  for (const computer of computers)
    if (scope === "all" || computer.id === scope) {
      const page = pages[computer.id]?.page;
      if (!page) continue;
      items.push(...page.items);
      for (const key of ["pending", "started", "dismissed"] as const)
        counts[key] += page.counts[key];
    }
  const linked = new Set(
    items.flatMap((item) => [item.sessionId, item.source.sessionId]).filter(Boolean),
  );
  const sources = [
    ...(scope === "all"
      ? [{ deviceId: undefined, sessions: computerSessionSummaries(useHub.getState().sessions) }]
      : []),
    ...computers
      .filter((computer) => scope === "all" || computer.id === scope)
      .map((computer) => ({
        deviceId: computer.id,
        sessions: useComputerWorkspace.getState().indexes[computer.id]?.items || [],
      })),
  ];
  for (const source of sources)
    for (const session of source.sessions) {
      const sessionId = source.deviceId
        ? computerObjectId(source.deviceId, session.id)
        : session.id;
      if (
        session.archivedAt ||
        session.scheduleId ||
        linked.has(sessionId) ||
        (!session.busy && session.status !== "approval")
      )
        continue;
      const mapId = (id: string) =>
        source.deviceId && id ? computerObjectId(source.deviceId, id) : id;
      items.push({
        id: source.deviceId
          ? computerObjectId(source.deviceId, `view-session/${session.id}`)
          : `view-session/${session.id}`,
        title: t("会话执行 · {0}", "Chat run · {0}", session.name),
        instruction: t(
          "在原会话查看执行、回答问题或处理审批。",
          "Open the original chat to view the run, answer questions, or handle approvals.",
        ),
        note: "",
        parameters: {},
        revision: 0,
        source: {
          kind: "agent",
          id: "computer-session-execution",
          name: t("会话执行", "Chat run"),
          eventId: session.id,
          sessionId,
        },
        sessionId,
        workspaceId: mapId(session.workspaceId || ""),
        agentId: mapId(session.agentId || ""),
        profileId: mapId(session.profileId || ""),
        permissionMode: session.permissionMode || "ask",
        state: "started",
        stage: "running",
        executionStatus: session.status,
        executionWaiting: session.status === "approval" ? "permission" : undefined,
        projectRequired: false,
        requiredParameters: [],
        createdAt: session.created,
        updatedAt: session.activity,
      });
      counts.started++;
    }
  return { items, total: items.length, counts };
}

export function computerTaskCatalog(hub: ReturnType<typeof useHub.getState>, scope: string) {
  if (scope === "local") return hub;
  const workspaces = scope === "all" ? [...hub.workspaces] : [];
  const agents = scope === "all" ? [...hub.agents] : [];
  for (const computer of useComputerWorkspace.getState().computers)
    if (scope === "all" || computer.id === scope) {
      const snapshot = devices.snapshotFor(computer.id)?.snapshot;
      for (const workspace of snapshot?.workspaces || [])
        workspaces.push({
          ...workspace,
          id: computerObjectId(computer.id, workspace.id),
          name: scope === "all" ? `${workspace.name} · ${computer.name}` : workspace.name,
          path: "",
        });
      for (const agent of snapshot?.agents || [])
        agents.push({
          ...hub.agents[0],
          ...agent,
          id: computerObjectId(computer.id, agent.id),
          name: scope === "all" ? `${agent.name} · ${computer.name}` : agent.name,
        });
    }
  return { ...hub, workspaces, agents };
}

useComputerWorkspace.subscribe((state) => {
  const ids = new Set(state.computers.map((computer) => computer.id));
  const pages = useComputerTasks.getState().pages;
  if (Object.keys(pages).some((id) => !ids.has(id)))
    useComputerTasks.setState({
      pages: Object.fromEntries(Object.entries(pages).filter(([id]) => ids.has(id))),
    });
});

/** A view of an unlinked original conversation; never a second native task. */
export const isComputerSessionExecution = (item: TaskInboxItem) =>
  item.revision === 0 && item.source.id === "computer-session-execution";
