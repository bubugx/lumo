import { uiText } from "@lumo/ui/locale";
import { timingFor, pipelineSummary } from "@lumo/team-view/pipeline";
export function consoleView(snapshot, clock = Date.now()) {
  const tasks = snapshot?.run?.tasks || [],
    messages = snapshot?.messages || [],
    latest = new Map<any, any>();
  const currentAttempts = new Map<string, string>();
  for (const attempt of array(snapshot?.attempts))
    currentAttempts.set(key(attempt.taskId), key(attempt.id));
  for (const task of tasks)
    if (task.attemptId) currentAttempts.set(key(task.id), key(task.attemptId));
  for (const message of messages) {
    if (!message.taskId) continue;
    const current = currentAttempts.get(key(message.taskId));
    if (current && message.attemptId && key(message.attemptId) !== current) continue;
    latest.set(message.taskId, message);
  }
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
          label: uiText("执行失败", "Execution failed"),
          detail: (
            m?.text?.trim() ||
            snapshot.run.detail ||
            uiText(
              "执行失败，查看会话记录后继续",
              "Execution failed. Review the session before continuing.",
            )
          ).slice(-900),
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
            retrying: uiText("模型连接故障", "Model connection failed"),
            model_wait: uiText("等待模型", "Waiting for model"),
            tool_wait: uiText("工具等待", "Waiting for tool"),
            checkpoint: uiText("阶段交接", "Stage handoff"),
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
const computerName = (id: string, name?: string) =>
  id === "local" && (name === "本机" || name === "Local computer")
    ? uiText("本机", "Local computer")
    : name;

export const taskStatusLabels: Record<string, string> = {
  get pending() {
    return uiText("等待执行", "Waiting to run");
  },
  get ready() {
    return uiText("可以执行", "Ready to run");
  },
  get running() {
    return uiText("执行中", "Running");
  },
  get completed() {
    return uiText("已完成", "Completed");
  },
  get error() {
    return uiText("执行失败", "Execution failed");
  },
  get failed() {
    return uiText("执行失败", "Execution failed");
  },
  get cancelled() {
    return uiText("已停止", "Stopped");
  },
  get stopped() {
    return uiText("已停止", "Stopped");
  },
  get superseded() {
    return uiText("已调整", "Revised");
  },
  get paused() {
    return uiText("已暂停", "Paused");
  },
  get waiting() {
    return uiText("等待确认", "Awaiting confirmation");
  },
  get approval() {
    return uiText("等待审批", "Awaiting approval");
  },
  get preparing() {
    return uiText("准备中", "Preparing");
  },
  get dispatching() {
    return uiText("派发中", "Dispatching");
  },
  get accepted() {
    return uiText("已受理", "Accepted");
  },
  get uncertain() {
    return uiText("待核对", "Needs verification");
  },
  get stopping() {
    return uiText("正在请求停止", "Stop requested");
  },
  get stop_requested() {
    return uiText("正在请求停止", "Stop requested");
  },
  get stop_uncertain() {
    return uiText("停止待核对", "Stop unconfirmed");
  },
  get retrying() {
    return uiText("连接重试中", "Retrying connection");
  },
  get model_wait() {
    return uiText("等待模型", "Waiting for model");
  },
  get tool_wait() {
    return uiText("工具仍在运行", "Tool running");
  },
  get checkpoint() {
    return uiText("阶段交接中", "Handing off stage");
  },
};

export const connectionLabels: Record<string, string> = {
  get connected() {
    return uiText("已连接", "Connected");
  },
  get online() {
    return uiText("在线", "Online");
  },
  get connecting() {
    return uiText("连接中", "Connecting");
  },
  get waiting() {
    return uiText("等待连接确认", "Awaiting connection approval");
  },
  get offline() {
    return uiText("离线", "Offline");
  },
  get unknown() {
    return uiText("能力待核实", "Capabilities unverified");
  },
  get local() {
    return uiText("本机", "Local computer");
  },
};

/** A bounded presentation of the same host tasks. Missing remote metadata stays
 * unknown; a v2 local task is never assigned to a remote host by its role name. */
export function workspaceView(snapshot: any, clock = Date.now()) {
  const safe = snapshot || { roles: [], messages: [], run: null };
  const base = consoleView(safe, clock);
  const attempts = array(safe.attempts);
  const actionRequests = array(safe.actionRequests).filter(
    (request) => request.id && (request.status == null || request.status === "pending"),
  );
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
      summary: manifest.checkpoint
        ? uiText("阶段成果，尚未形成最终交付。", "Interim result. Final delivery is pending.")
        : undefined,
    })),
  );
  const roles = array(safe.roles);
  const roleById = new Map<string, any>(roles.map((role) => [key(role.id), role]));
  const devices = array(safe.devices).map((device) => {
    const id = key(device.id ?? device.deviceId);
    return { ...device, id, name: computerName(id, device.name) };
  });
  const deviceById = new Map<string, any>(devices.map((device) => [device.id, device]));
  const tasks = base.tasks.map((task) => {
    const history = attempts
      .filter((attempt) => key(attempt.taskId) === key(task.id))
      .map((attempt) => ({
        ...attempt,
        deviceName: computerName(
          key(attempt.deviceId || task.deviceId) || "local",
          attempt.deviceName,
        ),
        artifacts: manifestFiles.filter((artifact) => key(artifact.attemptId) === key(attempt.id)),
      }));
    const attempt = task.attemptId
      ? history.find((item) => key(item.id) === key(task.attemptId))
      : history.at(-1);
    const deviceId = key(attempt?.deviceId || task.deviceId) || "local";
    const device = deviceById.get(deviceId);
    const currentAttemptId = key(task.attemptId || attempt?.id);
    const message = base.latest.get(task.id);
    const decision = actionRequests.find(
      (request) =>
        key(request.taskId) === key(task.id) &&
        key(request.attemptId) === (currentAttemptId || key(message?.attemptId)) &&
        (request.kind === "question" || request.kind === "permission"),
    );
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
      roleName:
        roleById.get(key(task.roleId))?.name ||
        task.roleName ||
        uiText("未记录角色", "Role not recorded"),
      deviceId,
      deviceName:
        attempt?.deviceName ||
        computerName(deviceId, task.deviceName) ||
        device?.name ||
        (deviceId === "local"
          ? uiText("本机", "Local computer")
          : uiText("电脑名称未记录", "Computer name not recorded")),
      device,
      attempt,
      attempts: history,
      message,
      decision: decision?.kind,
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
  const requests = new Map<string, any>();
  for (const request of actionRequests) {
    const task = taskById.get(key(request.taskId));
    const attempt = task?.attempts.find((item) => key(item.id) === key(request.attemptId));
    const message = base.messages.find((item) => key(item.id) === key(request.messageId));
    const deviceId = request.deviceId || attempt?.deviceId || task?.deviceId;
    requests.set(key(request.id), {
      ...request,
      taskTitle: request.taskTitle || task?.title,
      roleName:
        request.roleName ||
        roleById.get(key(request.roleId || message?.roleId || attempt?.roleId))?.name ||
        task?.roleName,
      deviceName:
        computerName(key(deviceId), request.deviceName) ||
        deviceById.get(key(deviceId))?.name ||
        attempt?.deviceName ||
        (deviceId === task?.deviceId ? task?.deviceName : undefined),
    });
  }
  // v2 contains approval state but no write capability. Keep it visible and
  // navigable without manufacturing an approval decision or a new request.
  if (!Array.isArray(safe.actionRequests)) {
    for (const task of activeTasks) {
      if (["completed", "error", "cancelled", "stopped"].includes(task.status)) continue;
      if (task.message?.status !== "approval" || !task.message.id) continue;
      const id = `approval:${task.message.id}`;
      requests.set(id, {
        id,
        kind: "approval",
        title: uiText("需要审批", "Approval needed"),
        taskTitle: task.title,
        taskId: task.id,
        attemptId: task.message.attemptId,
        roleName: task.roleName,
        deviceName: task.deviceName,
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
            title:
              source?.title ||
              uiText(
                "交接来源未包含在当前记录中",
                "The current record has no source for this handoff",
              ),
            summary:
              source?.message?.text ||
              uiText(
                "已记录任务交接，可查看来源任务的公开结论。",
                "This handoff was recorded. Open its source task to see the shared conclusion.",
              ),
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
    requests: [...requests.values()].filter((request) =>
      ["approval", "permission", "question", "confirmation"].includes(request.kind),
    ),
    recoveryRequests: [...requests.values()].filter((request) => request.kind === "reconcile"),
    handoffs,
    capabilities: new Set<string>(array(safe.capabilities?.actions)),
    exactExecutionNavigation: safe.capabilities?.exactExecutionNavigation === true,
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
      label: uiText("停止待核对", "Stop unconfirmed"),
      detail: uiText(
        "尚未收到原执行的停止回执，不能确认已经停止。",
        "The original execution has yet to acknowledge that it stopped.",
      ),
    };
  if (
    ["requested", "stopping", "stop_requested"].includes(stop) ||
    ["stopping", "stop_requested"].includes(status)
  )
    return {
      state: "stopping",
      label: uiText("正在请求停止", "Stop requested"),
      detail: uiText(
        "等待目标电脑确认；在途执行可能仍在继续。",
        "Awaiting confirmation from the computer. Work already sent may still be running.",
      ),
    };
  if (["uncertain", "unknown"].includes(acceptance) || status === "uncertain")
    return {
      state: "uncertain",
      label: uiText("待核对", "Needs verification"),
      detail: uiText(
        "执行情况尚未核实，设备离线不代表任务已经停止。",
        "Execution is unverified. The computer may keep working while offline.",
      ),
    };
  if (["stopped", "cancelled"].includes(status))
    return {
      state: "cancelled",
      label: uiText("已停止", "Stopped"),
      detail:
        task.waitingReason ||
        uiText("本次执行已经结束，原现场保留。", "This attempt ended. Its workspace is retained."),
    };
  if (["preparing", "dispatching"].includes(acceptance))
    return {
      state: acceptance,
      label: taskStatusLabels[acceptance],
      detail:
        task.waitingReason ||
        uiText("等待目标电脑的接纳回执。", "Awaiting an acceptance receipt from the computer."),
    };
  if (task.message?.status === "approval" || status === "approval")
    return {
      state: "approval",
      label:
        task.decision === "question"
          ? uiText("等待回答", "Awaiting an answer")
          : task.decision === "permission"
            ? uiText("等待授权", "Awaiting permission")
            : uiText("等待审批", "Awaiting approval"),
      detail:
        task.waitingReason ||
        (task.decision === "question"
          ? uiText("请在原执行中回答。", "Answer the question in the original execution.")
          : uiText("请在原执行中处理请求。", "Respond to the request in the original execution.")),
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
      label: uiText("调度已暂停", "Dispatch paused"),
      detail: uiText(
        "暂停后不再派发新任务；已运行的执行以各自回执为准。",
        "New tasks stay queued while dispatch is paused. Active runs report their own status.",
      ),
    };
  if (task.status === "pending" && task.dependsOn?.length)
    return {
      state: "pending",
      label: uiText("等待前置任务", "Waiting for dependencies"),
      detail:
        task.waitingReason ||
        uiText(
          "依赖 {0} 项任务，完成后继续调度。",
          "Dispatch resumes after {0} dependencies finish.",
          task.dependsOn.length,
        ),
    };
  return {
    state: task.status || "pending",
    label: taskStatusLabels[task.status] || uiText("状态未记录", "Status not recorded"),
    detail:
      task.waitingReason ||
      (task.status === "error"
        ? task.message?.text ||
          run?.detail ||
          uiText("查看执行记录后恢复。", "Review the execution record before resuming.")
        : ""),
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
