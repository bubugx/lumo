import { timingFor, pipelineSummary } from "@lumo/team-view/pipeline";
export function consoleView(snapshot, clock = Date.now()) {
  const tasks = snapshot?.run?.tasks || [],
    messages = snapshot?.messages || [],
    latest = new Map<any, any>();
  for (const m of messages) if (m.taskId) latest.set(m.taskId, m);
  const times = timingFor(snapshot || {}, clock),
    summary = pipelineSummary(snapshot || {}, times, clock);
  const alerts = tasks.flatMap((t) => {
    const m = latest.get(t.id),
      health = m?.health;
    if (t.status === "error")
      return [
        {
          task: t,
          message: m,
          label: "执行失败",
          detail: (m?.text?.trim() || snapshot.run.detail || "执行失败，查看会话记录后继续").slice(
            -900,
          ),
        },
      ];
    if (
      t.status === "running" &&
      ["retrying", "model_wait", "tool_wait", "checkpoint"].includes(health?.state)
    )
      return [
        {
          task: t,
          message: m,
          label: {
            retrying: "模型连接故障",
            model_wait: "等待模型",
            tool_wait: "工具等待",
            checkpoint: "阶段交接",
          }[health.state],
          detail: health.detail,
        },
      ];
    return [];
  });
  const requirements = snapshot?.run?.requirements || [];
  const checks = snapshot?.run?.review?.checks || [];
  return { tasks, messages, latest, times, summary, alerts, requirements, checks };
}

const array = (value: any): any[] => (Array.isArray(value) ? value : []);
const key = (value: any) => (value === undefined || value === null ? "" : String(value));

export const taskStatusLabels: Record<string, string> = {
  pending: "等待执行",
  ready: "可以执行",
  running: "执行中",
  completed: "已完成",
  error: "执行失败",
  failed: "执行失败",
  cancelled: "已停止",
  stopped: "已停止",
  superseded: "已调整",
  paused: "已暂停",
  waiting: "等待确认",
  approval: "等待审批",
  preparing: "准备中",
  dispatching: "派发中",
  accepted: "已受理",
  uncertain: "待核对",
  stopping: "正在请求停止",
  stop_requested: "正在请求停止",
  stop_uncertain: "停止待核对",
  retrying: "连接重试中",
  model_wait: "等待模型",
  tool_wait: "工具仍在运行",
  checkpoint: "阶段交接中",
};

export const connectionLabels: Record<string, string> = {
  connected: "已连接",
  online: "在线",
  connecting: "连接中",
  waiting: "等待连接确认",
  offline: "离线",
  unknown: "能力待核实",
  local: "本机",
};

/** A bounded presentation of the same host tasks. Missing remote metadata stays
 * unknown; a v2 local task is never assigned to a remote host by its role name. */
export function workspaceView(snapshot: any, clock = Date.now()) {
  const safe = snapshot || { roles: [], messages: [], run: null };
  const base = consoleView(safe, clock);
  const attempts = array(safe.attempts);
  const manifestFiles = array(safe.manifests).flatMap((manifest) =>
    array(manifest.files).map((file) => ({
      ...file,
      id: `${manifest.id}:${file.path}`,
      manifestId: manifest.id,
      taskId: manifest.taskId,
      attemptId: manifest.attemptId,
      version: manifest.commit,
      baseRevision: manifest.inputCommit,
      checkpoint: Boolean(manifest.checkpoint),
      summary: manifest.checkpoint ? "阶段成果，尚未形成最终交付。" : undefined,
    })),
  );
  const roles = array(safe.roles);
  const roleById = new Map<string, any>(roles.map((role) => [key(role.id), role]));
  const devices = array(safe.devices).map((device) => ({
    ...device,
    id: key(device.id ?? device.deviceId),
  }));
  const deviceById = new Map<string, any>(devices.map((device) => [device.id, device]));
  const tasks = base.tasks.map((task) => {
    const history = attempts
      .filter((attempt) => key(attempt.taskId) === key(task.id))
      .map((attempt) => ({
        ...attempt,
        artifacts: manifestFiles.filter((artifact) => key(artifact.attemptId) === key(attempt.id)),
      }));
    const attempt = history.find((item) => key(item.id) === key(task.attemptId)) || history.at(-1);
    const remote = Boolean(task.deviceId || attempt?.deviceId);
    const deviceId = key(attempt?.deviceId || task.deviceId) || "local";
    const device = deviceById.get(deviceId);
    const message = base.latest.get(task.id);
    const taskArtifacts = array(safe.run?.artifacts).filter(
      (artifact) => key(artifact.taskId) === key(task.id),
    );
    const manifests = [...array(safe.artifactManifests || safe.artifacts), ...manifestFiles].filter(
      (artifact) =>
        key(artifact.taskId) === key(task.id) &&
        (!artifact.attemptId || key(artifact.attemptId) === key(attempt?.id)),
    );
    const projected = {
      ...task,
      roleName: roleById.get(key(task.roleId))?.name || task.roleName || "未记录角色",
      deviceId,
      deviceName:
        attempt?.deviceName ||
        task.deviceName ||
        device?.name ||
        (remote ? "电脑名称未记录" : "本机"),
      device,
      attempt,
      attempts: history,
      message,
      timing: base.times.get(task.id),
      artifacts: manifests.length ? manifests : taskArtifacts,
      resources: array(safe.resources).filter(
        (resource) => key(resource.createdByTaskId) === key(task.id),
      ),
    };
    const presentation = taskPresentation(projected, safe.run);
    return {
      ...projected,
      ...presentation,
      canSupplement:
        safe.run?.status === "active" &&
        Boolean(attempt?.id) &&
        ["pending", "running"].includes(task.status) &&
        !["uncertain", "stopping", "cancelled"].includes(presentation.state) &&
        !attempt?.stopStatus &&
        (deviceId === "local" || device?.status === "connected" || device?.status === "online"),
    };
  });
  const activeTasks = tasks.filter((task) => task.status !== "superseded");
  const taskById = new Map<string, any>(tasks.map((task) => [key(task.id), task]));
  const participants = roles.filter(
    (role) =>
      tasks.some((task) => key(task.roleId) === key(role.id)) ||
      key(role.id) === key(safe.run?.coordinatorId),
  );
  for (const task of tasks) {
    if (!participants.some((role) => key(role.id) === key(task.roleId))) {
      participants.push({ id: task.roleId, name: task.roleName });
    }
    if (!deviceById.has(task.deviceId)) {
      const device = {
        id: task.deviceId,
        name: task.deviceName,
        status: task.deviceId === "local" ? "local" : "unknown",
      };
      devices.push(device);
      deviceById.set(device.id, device);
    }
  }
  const roleGroups = participants.map((role) => ({
    ...role,
    coordinator: key(role.id) === key(safe.run?.coordinatorId),
    tasks: activeTasks.filter((task) => key(task.roleId) === key(role.id)),
  }));
  const deviceGroups = devices.map((device) => ({
    ...device,
    tasks: activeTasks.filter((task) => task.deviceId === device.id),
  }));
  const requests = array(safe.actionRequests).filter(
    (request) =>
      !["resolved", "dismissed", "completed", "cancelled", "expired"].includes(request.status),
  );
  // v2 contains approval state but no write capability. Keep it visible and
  // navigable without manufacturing an approval decision or a new request.
  if (!safe.actionRequests) {
    for (const task of tasks.filter((task) => task.message?.status === "approval")) {
      requests.push({
        id: "approval:" + task.message.id,
        kind: "approval",
        title: "需要审批",
        detail: task.title,
        taskId: task.id,
      });
    }
  }
  const handoffs = array(safe.handoffs).length
    ? array(safe.handoffs).map((handoff) => ({
        ...handoff,
        task: taskById.get(key(handoff.taskId)),
      }))
    : tasks.flatMap((consumer) =>
        array(consumer.handoffFrom).map((sourceId) => {
          const source = taskById.get(key(sourceId));
          return {
            id: `${sourceId}:${consumer.id}`,
            taskId: sourceId,
            task: source,
            fromRoleId: source?.roleId,
            title: source?.title || "交接来源未包含在当前记录中",
            summary: source?.message?.text || "已记录任务交接，可查看来源任务的公开结论。",
            toTaskIds: [consumer.id],
            contextSources: consumer.contextSources || [],
            partial: source?.status !== "completed",
          };
        }),
      );
  return {
    ...base,
    tasks,
    activeTasks,
    taskById,
    roleById,
    roleGroups,
    deviceGroups,
    requests,
    handoffs,
    capabilities: new Set<string>(array(safe.capabilities?.actions)),
    completed: activeTasks.filter((task) => task.status === "completed").length,
    running: activeTasks.filter((task) =>
      ["running", "retrying", "model_wait", "tool_wait", "checkpoint"].includes(task.state),
    ).length,
  };
}

export function taskPresentation(task: any, run?: any) {
  const attempt = task.attempt;
  const acceptance = attempt?.acceptanceStatus || task.acceptanceStatus;
  const stop = attempt?.stopStatus || task.stopStatus;
  const status = attempt?.status;
  if (["stop_uncertain", "uncertain"].includes(stop) || ["stop_uncertain"].includes(status))
    return {
      state: "uncertain",
      label: "停止待核对",
      detail: "尚未收到原执行的停止回执，不能确认已经停止。",
    };
  if (
    ["requested", "stopping", "stop_requested"].includes(stop) ||
    ["stopping", "stop_requested"].includes(status)
  )
    return {
      state: "stopping",
      label: "正在请求停止",
      detail: "等待目标电脑确认；在途执行可能仍在继续。",
    };
  if (["uncertain", "unknown"].includes(acceptance) || status === "uncertain")
    return {
      state: "uncertain",
      label: "待核对",
      detail: "执行情况尚未核实，设备离线不代表任务已经停止。",
    };
  if (["stopped", "cancelled"].includes(status))
    return {
      state: "cancelled",
      label: "已停止",
      detail: task.waitingReason || "本次执行已经结束，原现场保留。",
    };
  if (["preparing", "dispatching"].includes(acceptance))
    return {
      state: acceptance,
      label: taskStatusLabels[acceptance],
      detail: task.waitingReason || "等待目标电脑的接纳回执。",
    };
  if (task.message?.status === "approval" || status === "approval")
    return {
      state: "approval",
      label: "等待审批",
      detail: task.waitingReason || "需要处理对应执行中的权限请求。",
    };
  const health = task.message?.health;
  if (task.status === "running" && taskStatusLabels[health?.state])
    return {
      state: health.state,
      label: taskStatusLabels[health.state],
      detail: health.detail || task.waitingReason || "",
    };
  if (run?.status === "paused" && task.status === "pending")
    return {
      state: "paused",
      label: "调度已暂停",
      detail: "暂停后不再派发新任务；已运行的执行以各自回执为准。",
    };
  if (task.status === "pending" && task.dependsOn?.length)
    return {
      state: "pending",
      label: "等待前置任务",
      detail: task.waitingReason || `依赖 ${task.dependsOn.length} 项任务，完成后继续调度。`,
    };
  return {
    state: task.status || "pending",
    label: taskStatusLabels[task.status] || "状态未记录",
    detail:
      task.waitingReason ||
      (task.status === "error" ? task.message?.text || run?.detail || "查看执行记录后恢复。" : ""),
  };
}

export function canOfferRecovery(task: any, attempt: any, historical = false) {
  if (historical || (attempt?.deviceId || task.deviceId) === "local") return false;
  const statuses = [task.state, task.status, attempt?.status];
  if (
    statuses.some((status) =>
      ["error", "failed", "cancelled", "stopped", "uncertain", "stop_uncertain"].includes(status),
    )
  )
    return true;
  if (attempt?.stopStatus === "confirmed") return true;
  return task.device?.status === "offline" && !statuses.includes("completed");
}
