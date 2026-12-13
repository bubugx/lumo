import { devices, deviceCoordinator } from "./devices";
import { call } from "./bridge";
import { useHub } from "./store";
import { insertTurnReply } from "./sessions";
import type { Session, Message } from "./types";
import type { CoordinationRun } from "@lumo/protocol/coordination";

export function deviceTargets(session: Session) {
  const project = useHub.getState().workspaces.find((w) => w.id === session.workspaceId);
  return (devices.state.devices || []).map((device) => {
    const state = devices.snapshotFor(device.id);
    const configured = session.deviceTargets?.find((t) => t.deviceId === device.id);
    const matching = state?.snapshot.workspaces.filter((w) => w.name === project?.name) || [];
    const workspaceId =
      configured?.workspaceId ||
      (matching.length === 1
        ? matching[0].id
        : state?.snapshot.workspaces.length === 1
          ? state.snapshot.workspaces[0].id
          : "");
    const agents = state?.snapshot.agents || [];
    const agentId =
      configured?.agentId ||
      (agents.some((a) => a.id === session.agentId)
        ? session.agentId
        : agents.length === 1
          ? agents[0].id
          : "");
    return {
      deviceId: device.id,
      deviceName: device.name,
      workspaceId,
      agentId,
      enabled: !!configured,
      online: state?.status === "connected",
      supported: !!state?.snapshot.capabilities?.includes("device_tasks"),
      state,
    };
  });
}
export async function dispatchConversationDevices(
  sessionId: string,
  userMessageId: string,
  ids: string[],
  instruction: string,
) {
  const hub = useHub.getState();
  const session = hub.sessions.find((s) => s.id === sessionId);
  if (!session || session.deviceTask) throw new Error("远程执行会话不能再次跨设备转派");
  const targets = deviceTargets(session);
  const assignments = [...new Set(ids)].map((id) => {
    const target = targets.find((t) => t.deviceId === id);
    if (!target?.online || !target.supported)
      throw new Error(`${target?.deviceName || "电脑"} 未连接或不支持协作`);
    if (!target.workspaceId || !target.agentId)
      throw new Error(`请先在输入框的“协作电脑”中选择 ${target.deviceName} 的项目和执行器`);
    return {
      deviceId: id,
      deviceName: target.deviceName,
      workspaceId: target.workspaceId,
      agentId: target.agentId,
      instruction,
    };
  });
  const local = await call<{ name: string }>("desktop_device_info").catch(() => ({
    name: "来源电脑",
  }));
  initDeviceConversations();
  return deviceCoordinator.start(instruction.slice(0, 100), assignments, false, {
    sessionId,
    userMessageId,
    sessionName: session.name,
    deviceName: local.name,
  });
}

export function projectDeviceRun(session: Session, run: CoordinationRun): Session {
  if (
    run.origin?.sessionId !== session.id ||
    !session.messages.some((m) => m.id === run.origin!.userMessageId)
  )
    return session;
  let messages = session.messages;
  for (const task of run.tasks) {
    if (session.removedDeviceTaskIds?.includes(task.id)) continue;
    const state = devices.snapshotFor(task.deviceId);
    const remote = state?.snapshot.sessions.find((s) => s.id === task.sessionId);
    const reply = [...(remote?.messages || [])].reverse().find((m) => m.role === "assistant");
    const status: Message["status"] =
      task.status === "completed"
        ? "completed"
        : task.status === "error"
          ? "error"
          : task.status === "approval"
            ? "approval"
            : "thinking";
    const waiting =
      task.status === "uncertain"
        ? "派发结果待核对，请点击“核对任务”；不会自动重复派发。"
        : task.status === "approval"
          ? "等待执行电脑审批，请在对应电脑会话中处理。"
          : !state || state.status !== "connected"
            ? "等待执行电脑重新上线。"
            : "任务已派发，等待执行结果。";
    const text = task.result || task.error || reply?.text || waiting;
    const message: Message = {
      id: `device-task-${task.id}`,
      role: "assistant",
      name: `${task.deviceName} · ${remote?.messages.find((m) => m.role === "assistant")?.name || task.agentId}`,
      time: run.created,
      status,
      finishedAt:
        status === "completed" || status === "error" ? reply?.time || run.created : undefined,
      deviceExecution: {
        deviceId: task.deviceId,
        deviceName: task.deviceName,
        taskId: task.id,
        sessionId: task.sessionId,
        runId: run.id,
        userMessageId: run.origin!.userMessageId,
      },
      blocks: [
        {
          id: `device-result-${task.id}`,
          type: "text",
          text: `${text}${task.resultTruncated ? "\n\n[结果已截取，请在执行电脑打开原会话查看完整内容]" : ""}`,
        },
      ],
    };
    const old = messages.find((m) => m.id === message.id);
    if (old && JSON.stringify(old) === JSON.stringify(message)) continue;
    messages = old
      ? messages.map((m) => (m.id === message.id ? message : m))
      : insertTurnReply(messages, run.origin!.userMessageId, message);
  }
  return messages === session.messages ? session : { ...session, messages };
}
let initialized = false;
export function initDeviceConversations() {
  if (initialized) return;
  initialized = true;
  const project = () => {
    const hub = useHub.getState();
    let changed = false;
    const sessions = hub.sessions.map((session) => {
      let next = deviceCoordinator.runs.reduce(projectDeviceRun, session);
      const lastUser = [...next.messages].reverse().find((m) => m.role === "user");
      if (lastUser?.mentionIds?.some((id) => id.startsWith("device:"))) {
        const replies = next.messages.filter(
          (m) => m.deviceExecution?.userMessageId === lastUser.id,
        );
        if (replies.length) {
          const status = replies.some((m) => m.status === "approval")
            ? "approval"
            : replies.some((m) => m.status === "thinking")
              ? "thinking"
              : replies.some((m) => m.status === "error")
                ? "error"
                : "completed";
          if (next.status !== status) next = { ...next, status };
        }
      }
      if (next !== session) changed = true;
      return next;
    });
    if (changed) {
      hub.update({ sessions });
      void hub.save().catch((e) => hub.notify(String(e)));
    }
  };
  deviceCoordinator.subscribe(project);
  devices.subscribe(project);
  project();
}

/** Invoked only by the native bridge bound to a live local agent run. */
export async function handleDeviceTool(
  sessionId: string,
  method: string,
  args: Record<string, unknown>,
) {
  const session = useHub.getState().sessions.find((s) => s.id === sessionId);
  if (!session || session.deviceTask) throw new Error("当前会话不能调度其他电脑");
  const available = deviceTargets(session).filter((t) => t.enabled);
  if (method === "device_list")
    return available.map(({ state, ...t }) => ({
      ...t,
      projects: state?.snapshot.workspaces || [],
      agents: state?.snapshot.agents || [],
    }));
  if (method === "device_dispatch") {
    const target = available.find((t) => t.deviceId === args.deviceId);
    if (!target) throw new Error("此电脑尚未加入当前会话的协作电脑");
    if (typeof args.instruction !== "string" || !args.instruction.trim())
      throw new Error("请填写任务");
    const user = [...session.messages].reverse().find((m) => m.role === "user");
    if (!user) throw new Error("缺少来源消息");
    const run = await dispatchConversationDevices(
      session.id,
      user.id,
      [target.deviceId],
      args.instruction,
    );
    return {
      runId: run.id,
      tasks: run.tasks,
      next: "调用 device_wait 等待真实执行结果，再继续依赖该结果的工作。受理不代表完成。",
    };
  }
  const task = deviceCoordinator.runs
    .filter((r) => r.origin?.sessionId === sessionId)
    .flatMap((r) => r.tasks)
    .find((t) => t.id === args.taskId);
  if (!task) throw new Error("任务不属于当前会话");
  if (method === "device_stop") {
    await deviceCoordinator.stop(task.id);
    return { stopped: true };
  }
  if (method === "device_reconcile") {
    await deviceCoordinator.reconcile(task.id);
    return { task };
  }
  if (method === "device_wait") {
    if (!["completed", "error", "uncertain", "approval"].includes(task.status)) {
      await new Promise<void>((resolve) => {
        const finish = () => {
          clearTimeout(timer);
          off();
          resolve();
        };
        const off = deviceCoordinator.subscribe(() => {
          if (["completed", "error", "uncertain", "approval"].includes(task.status)) finish();
        });
        const timer = setTimeout(finish, 20000);
      });
    }
    return {
      task,
      next:
        task.status === "running"
          ? "仍在执行，继续 device_wait；不得假定已完成。"
          : task.status === "uncertain"
            ? "使用 device_reconcile 核对原任务；不要重新派发。"
            : undefined,
    };
  }
  throw new Error("未知设备协作工具");
}
