import type { CoordinationRun, DeviceTask } from "@lumo/protocol/coordination";
import type { ExecutionSite } from "@lumo/protocol/execution-site";
import type { Message, Role, Session } from "./types";
import { visibleTeamText } from "./team-control";
import { t } from "./i18n";

export interface CollaborationAttempt {
  id: string;
  taskId: string;
  roleId?: string;
  deviceId: string;
  deviceName: string;
  workspaceId?: string;
  cwd?: string;
  executionSite?: ExecutionSite;
  branch?: string;
  baseRevision?: string;
  sessionId?: string;
  agentId?: string;
  model?: string;
  reasoningEffort?: string;
  roleVersion?: number;
  status: string;
  acceptanceStatus?: string;
  stopStatus?: string;
  startedAt?: number;
  endedAt?: number;
  sourceAttemptId?: string;
}
export interface CollaborationDevice {
  id: string;
  name: string;
  status: string;
  workspaceId?: string;
  workspaceName?: string;
  projectPath?: string;
  enabled?: boolean;
  agentNames?: string[];
}
export interface NativeCollaboration {
  summary?: {
    canPrepareIntegration: boolean;
    prepareBlockedReason?: string;
    canFinalize: boolean;
    finalizeBlockedReason?: string;
    targetChecked: boolean;
  };
  policy: string;
  sourceRoot: string;
  baseCommit?: string;
  repositoryId?: string;
  attempts: {
    attemptId: string;
    taskId: string;
    roleId: string;
    sourceAttemptId?: string;
    deviceId: string;
    workingDirectory: string;
    workcopyId: string;
    inputCommit?: string;
    inputManifestIds: string[];
    contextSources: string[];
    state: string;
    resultStatus?: string;
    createdAt: number;
    finishedAt?: number;
  }[];
  remoteExecutions?: {
    localAttemptId: string;
    localTaskId: string;
    deviceTaskId: string;
    deviceId: string;
    remoteSessionId?: string;
    confirmationReceivedAt?: number;
    confirmation?: {
      taskId: string;
      sessionId: string;
      terminalState: "failed" | "cancelled" | "completed";
      quiescent: boolean;
      receiptId: string;
    };
  }[];
  manifests: {
    id: string;
    taskId: string;
    attemptId: string;
    workcopyId: string;
    inputCommit: string;
    commit: string;
    tree: string;
    files: { path: string; objectId?: string; mode?: string }[];
    succeeded: boolean;
    checkpoint: boolean;
    createdAt: number;
  }[];
  imports?: {
    id: string;
    taskId: string;
    source: {
      deviceId: string;
      workflowId: string;
      taskId: string;
      attemptId: string;
      sessionId: string;
      localTaskId: string;
      localAttemptId: string;
      deviceTaskId?: string;
    };
    manifest: NativeCollaboration["manifests"][number];
    importedAt: number;
    workingDirectory: string;
  }[];
  integration?: {
    id: string;
    manifestIds: string[];
    baseCommit: string;
    commit: string;
    tree: string;
    workingDirectory: string;
    state: string;
    finalizedAt?: number;
  };
}
export interface CollaborationProjectionContext {
  devices?: CollaborationDevice[];
  deviceRuns?: CoordinationRun[];
  workspaceName?: string;
  projectPath?: string;
}

export type CollaborationRequest = {
  id: string;
  kind: "question" | "permission" | "confirmation" | "approval" | "reconcile";
  title: string;
  roleId?: string;
  roleName?: string;
  taskId?: string;
  taskTitle?: string;
  attemptId?: string;
  deviceId: string;
  deviceName: string;
  status: "pending";
  messageId?: string;
};

function deviceTaskTitle(task: DeviceTask) {
  return (
    task.instruction
      .split("\n")
      .find((line) => line.trim())
      ?.slice(0, 100) || t("远端任务", "Remote task")
  );
}

export function collaborationDeviceTasks(session: Session, runs: readonly CoordinationRun[] = []) {
  return runs.filter((run) => run.origin?.sessionId === session.id).flatMap((run) => run.tasks);
}

/** Only current human decisions. A bare status is insufficient to open a local request. */
export function collaborationRequests(
  session: Session,
  roles: Role[],
  remoteTasks: readonly DeviceTask[] = [],
): CollaborationRequest[] {
  if (session.archivedAt) return [];
  const run = session.teamRun;
  const tasks = new Map(run?.tasks.map((task) => [task.id, task]));
  const rolesById = new Map(roles.map((role) => [role.id, role.name]));
  const messagesById = new Map(session.messages.map((message) => [message.id, message]));
  const active = new Map<string, CollaborationRequest>();
  const local = t("本机", "This computer");
  for (const message of session.messages) {
    if (
      message.role !== "assistant" ||
      message.status !== "approval" ||
      !message.approval?.id ||
      !message.runId ||
      message.segmentClosed ||
      message.finishedAt != null ||
      message.deviceExecution
    )
      continue;
    const task = message.teamTaskId ? tasks.get(message.teamTaskId) : undefined;
    if (message.teamRunId) {
      if (
        message.teamRunId !== run?.id ||
        (run.status !== "active" && run.status !== "waiting") ||
        !task ||
        task.status !== "running"
      )
        continue;
      const current = task.messageId ? messagesById.get(task.messageId)?.runId : undefined;
      if (current && current !== message.runId) continue;
    }
    const id = `approval:${message.id}:${message.approval.id}`;
    const roleId = message.roleId || task?.roleId;
    const question = message.approval.question;
    active.set(message.runId, {
      id,
      kind: question ? "question" : "permission",
      title: question ? t("等待回答", "Awaiting an answer") : t("等待授权", "Awaiting permission"),
      roleId,
      roleName: (roleId && rolesById.get(roleId)) || message.name,
      taskId: task?.id,
      taskTitle: task?.title,
      attemptId: message.runId,
      deviceId: "local",
      deviceName: local,
      status: "pending",
      messageId: message.id,
    });
  }
  const requests = [...active.values()];
  const interaction = run?.status === "waiting" ? run.governance?.interaction : undefined;
  if (interaction) {
    const question = interaction.kind === "question";
    requests.push({
      id: interaction.id,
      kind: question ? "question" : "confirmation",
      title: question
        ? t("等待回答", "Awaiting an answer")
        : t("等待确认", "Awaiting confirmation"),
      roleId: interaction.requestedBy,
      roleName: rolesById.get(interaction.requestedBy),
      deviceId: "local",
      deviceName: local,
      status: "pending",
    });
  }
  for (const task of remoteTasks) {
    const reconcile = task.status === "uncertain" || task.stopStatus === "uncertain";
    if (!reconcile && (task.status !== "approval" || !task.sessionId || task.stopStatus)) continue;
    const roleId = task.execution?.roleId || `device:${task.deviceId}`;
    requests.push({
      id: `${reconcile ? "reconcile" : "remote-approval"}:${task.id}`,
      kind: reconcile ? "reconcile" : "approval",
      title: reconcile
        ? t("远端执行状态待核对", "Remote execution needs verification")
        : t("等待执行电脑确认", "Awaiting confirmation on the execution computer"),
      roleId,
      roleName: task.execution?.roleName || rolesById.get(roleId),
      taskId: task.id,
      taskTitle: deviceTaskTitle(task),
      attemptId: task.id,
      deviceId: task.deviceId,
      deviceName: task.deviceName,
      status: "pending",
    });
  }
  return requests;
}

function collaborationExecutionSite(
  attempt: NativeCollaboration["attempts"][number],
): ExecutionSite {
  const location = attempt.workcopyId?.startsWith("source-readonly-")
    ? "project"
    : attempt.workcopyId?.startsWith("workcopy-")
      ? "worktree"
      : "unknown";
  return {
    runId: attempt.attemptId,
    directory: attempt.workingDirectory || undefined,
    additionalDirectories: [],
    isolation: location,
    locationSource: attempt.workingDirectory ? "workspace" : undefined,
    verification:
      attempt.finishedAt !== undefined && attempt.resultStatus
        ? {
            status: attempt.state === "not-started" ? "not-started" : attempt.resultStatus,
            at: attempt.finishedAt,
            source: "run",
          }
        : { status: "preparing", at: attempt.createdAt, source: "queue" },
  };
}

function confirmedRemoteSite(
  task: DeviceTask,
  remote: NonNullable<NativeCollaboration["remoteExecutions"]>[number] | undefined,
  workflowId?: string,
): ExecutionSite | undefined {
  const confirmation = remote?.confirmation;
  if (
    !remote ||
    !confirmation?.quiescent ||
    !confirmation.receiptId ||
    remote.confirmationReceivedAt === undefined ||
    !task.sessionId ||
    !task.execution?.sourceAttemptId ||
    task.execution.workflowId !== workflowId ||
    remote.deviceId !== task.deviceId ||
    remote.remoteSessionId !== task.sessionId ||
    remote.localTaskId !== task.execution.taskId ||
    remote.localAttemptId !== task.execution.sourceAttemptId ||
    confirmation.taskId !== task.id ||
    confirmation.sessionId !== task.sessionId
  )
    return;
  return {
    runId: confirmation.receiptId,
    additionalDirectories: [],
    isolation: "unknown",
    verification: {
      status: confirmation.terminalState,
      at: remote.confirmationReceivedAt,
      source: "control",
    },
  };
}

/** Public, session-scoped projection. Never export role prompts, credentials or
 * unrelated device conversations to a read-only plugin. */
export function executionProjection(
  session: Session,
  roles: Role[],
  context: CollaborationProjectionContext = {},
) {
  const native = session.teamRun?.collaboration;
  const messagesByRun = new Map<string, { message: Message; startedAt: number }>();
  for (const message of session.messages) {
    if (
      message.role !== "assistant" ||
      !message.teamTaskId ||
      !message.runId ||
      message.teamRunId !== session.teamRun?.id
    )
      continue;
    const original = messagesByRun.get(message.runId);
    if (!original || !message.segmentClosed)
      messagesByRun.set(message.runId, { message, startedAt: original?.startedAt ?? message.time });
  }
  const attempts: CollaborationAttempt[] = (native?.attempts || []).map((attempt) => {
    const message = messagesByRun.get(attempt.attemptId)?.message;
    return {
      id: attempt.attemptId,
      taskId: attempt.taskId,
      roleId: attempt.roleId,
      deviceId: "local",
      deviceName: "本机",
      workspaceId: session.workspaceId,
      cwd: attempt.workingDirectory,
      executionSite: collaborationExecutionSite(attempt),
      baseRevision: attempt.inputCommit,
      sessionId: session.id,
      status: attempt.resultStatus || (attempt.state === "prepared" ? "running" : attempt.state),
      acceptanceStatus: "accepted",
      startedAt: attempt.createdAt,
      endedAt: attempt.finishedAt,
      sourceAttemptId: attempt.sourceAttemptId,
      agentId: message?.agentId,
      model: message?.agentConfiguration?.model,
      reasoningEffort: message?.agentConfiguration?.reasoningEffort,
      roleVersion: message?.roleExecution?.configurationVersion,
    };
  });
  // Older local runs still have real message/run identities, but no evidence
  // of isolation or a baseline. Keep those fields unknown.
  const nativeAttemptIds = new Set(attempts.map((attempt) => attempt.id));
  for (const [id, { message, startedAt }] of messagesByRun) {
    const taskId = message.teamTaskId;
    if (!taskId || nativeAttemptIds.has(id)) continue;
    const executionSite =
      message.teamExecutionSite?.runId === id ? message.teamExecutionSite : undefined;
    attempts.push({
      id,
      taskId,
      roleId: message.roleId,
      deviceId: "local",
      deviceName: "本机",
      workspaceId: session.workspaceId,
      cwd: executionSite?.directory,
      executionSite,
      sessionId: session.id,
      status: message.status || "unknown",
      acceptanceStatus: "accepted",
      startedAt,
      endedAt: message.finishedAt,
      agentId: message.agentId,
      model: message.agentConfiguration?.model,
      reasoningEffort: message.agentConfiguration?.reasoningEffort,
      roleVersion: message.roleExecution?.configurationVersion,
    });
  }
  const localAttempts = new Map<string, CollaborationAttempt>();
  const attemptsById = new Map(attempts.map((attempt) => [attempt.id, attempt]));
  const messagesById = new Map(session.messages.map((message) => [message.id, message]));
  for (const attempt of attempts) {
    const previous = localAttempts.get(attempt.taskId);
    if (!previous || (attempt.startedAt ?? -Infinity) >= (previous.startedAt ?? -Infinity))
      localAttempts.set(attempt.taskId, attempt);
  }
  for (const task of session.teamRun?.tasks || []) {
    const message = task.messageId ? messagesById.get(task.messageId) : undefined;
    const attempt = message?.runId ? attemptsById.get(message.runId) : undefined;
    if (attempt?.taskId === task.id) localAttempts.set(task.id, attempt);
  }
  const runs = (context.deviceRuns || []).filter((r) => r.origin?.sessionId === session.id);
  const remoteExecutions = new Map(
    (native?.remoteExecutions || []).map((execution) => [execution.deviceTaskId, execution]),
  );
  const remoteTasks = runs.flatMap((run) =>
    run.tasks.map((task) => {
      const message = session.messages.find((m) => m.deviceExecution?.taskId === task.id);
      const roleId = task.execution?.roleId || `device:${task.deviceId}`;
      attempts.push({
        id: task.id,
        taskId: task.id,
        roleId,
        deviceId: task.deviceId,
        deviceName: task.deviceName,
        workspaceId: task.workspaceId,
        executionSite: confirmedRemoteSite(
          task,
          remoteExecutions.get(task.id),
          session.teamRun?.id,
        ),
        sessionId: task.sessionId,
        agentId: task.agentId,
        status: task.status,
        acceptanceStatus:
          task.status === "dispatching"
            ? "dispatching"
            : task.status === "uncertain"
              ? "uncertain"
              : "accepted",
        stopStatus: task.stopStatus,
        sourceAttemptId: task.execution?.sourceAttemptId,
        roleVersion: session.messages.find((m) => m.runId === task.execution?.sourceAttemptId)
          ?.roleExecution?.configurationVersion,
        startedAt: run.created,
        endedAt: message?.finishedAt,
      });
      return {
        id: task.id,
        roleId,
        title: deviceTaskTitle(task),
        instruction: task.instruction,
        phase: "work",
        status:
          task.status === "completed"
            ? "completed"
            : task.status === "error"
              ? "error"
              : task.status === "dispatching"
                ? "pending"
                : "running",
        waitingReason:
          task.status === "uncertain"
            ? "派发结果待核对，尚未重复执行"
            : task.status === "approval"
              ? "等待执行电脑审批"
              : undefined,
        dependsOn: [],
        handoffFrom: [],
        messageId: message?.id,
        attemptId: task.id,
        deviceId: task.deviceId,
        deviceName: task.deviceName,
      };
    }),
  );
  const deviceIds = new Set(attempts.map((a) => a.deviceId));
  const devices: CollaborationDevice[] = (context.devices || []).filter(
    (d) => d.enabled || deviceIds.has(d.id),
  );
  if (deviceIds.has("local") || session.teamRun)
    devices.unshift({
      id: "local",
      name: "本机",
      status: "connected",
      workspaceId: session.workspaceId,
      workspaceName: context.workspaceName,
      projectPath: context.projectPath,
      enabled: true,
    });
  for (const attempt of attempts)
    if (!devices.some((d) => d.id === attempt.deviceId))
      devices.push({
        id: attempt.deviceId,
        name: attempt.deviceName,
        status: "unknown",
        workspaceId: attempt.workspaceId,
      });
  const remoteRoles = [...new Set(remoteTasks.map((t) => t.roleId))]
    .filter((id) => !roles.some((r) => r.id === id))
    .map((id) => {
      const task = remoteTasks.find((t) => t.roleId === id)!;
      return { id, name: task.deviceName, color: "#747474" };
    });
  const actionRequests = collaborationRequests(
    session,
    roles,
    runs.flatMap((run) => run.tasks),
  );
  const handoffs = (session.teamRun?.tasks || [])
    .filter((t) => t.status === "completed")
    .map((task) => {
      const message = session.messages.find((m) => m.id === task.messageId);
      const manifest = native?.manifests.filter((m) => m.taskId === task.id && m.succeeded).at(-1);
      const outcome = session.teamRun?.context?.outcomes
        ?.filter((item) => item.taskId === task.id && item.succeeded && !item.checkpoint)
        .at(-1);
      return {
        id: outcome?.id || `task-result:${task.id}`,
        title: task.title,
        summary:
          visibleTeamText(
            message?.blocks
              .filter((b) => b.type === "text")
              .map((b) => b.text)
              .join("\n") || "",
          ).slice(0, 2400) || "查看任务公开结果",
        taskId: task.id,
        fromRoleId: task.roleId,
        attemptId: localAttempts.get(task.id)?.id,
        artifactVersion: manifest?.commit,
        at: message?.finishedAt,
        toTaskIds:
          session.teamRun?.tasks.filter((t) => t.handoffFrom?.includes(task.id)).map((t) => t.id) ||
          [],
        providedToTaskIds:
          session.teamRun?.tasks
            .filter((t) => outcome && t.contextSources?.includes(outcome.id))
            .map((t) => t.id) || [],
      };
    });
  return {
    attempts,
    localAttempts,
    devices,
    remoteTasks,
    remoteRoles,
    actionRequests,
    handoffs,
    manifests: [
      ...(native?.manifests || []),
      ...(native?.imports || []).map((item) => ({
        ...item.manifest,
        id: item.manifest.id,
        importId: item.id,
        taskId: item.source.deviceTaskId || item.taskId,
        attemptId: item.source.deviceTaskId || item.source.attemptId,
      })),
    ],
    integration: native?.integration,
  };
}
