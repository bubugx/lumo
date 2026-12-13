import { call, desktop, errorText } from "./bridge";
import { listen } from "@tauri-apps/api/event";
import { useHub } from "./store";
import { sessionBusy } from "./sessions";
import { messageText } from "./message-text";
import { messageArtifacts } from "./message-artifacts";
import type { PermissionMode, Session } from "./types";
import type { NotificationReceipt } from "./notifications";
export interface ChannelIncoming {
  id: string;
  channelId: string;
  sender: string;
  conversation: string;
  text: string;
  at: number;
  agentId: string;
  workspaceId: string;
  permissionMode: PermissionMode;
  controlSince: string;
}
export interface ChannelTask {
  inboxId: string;
  channelId: string;
  sender: string;
  conversation: string;
  created: number;
  /** First message index for this externally dispatched turn. */
  messageOffset: number;
  dispatch: "reserved" | "returned";
  error?: string;
  approvalNotified?: boolean;
  resultReceipt?: NotificationReceipt;
  resultText?: string;
  resultStatus?: string;
}
const executing = new Set<string>();
let polling = false;
let rescan = false;
function patch(id: string, update: (s: Session) => Session) {
  const hub = useHub.getState();
  hub.update({
    sessions: hub.sessions.map((s) => (s.id === id ? update(s) : s)),
  });
}
function patchTask(id: string, value: Partial<ChannelTask>) {
  patch(id, (s) => (s.channelTask ? { ...s, channelTask: { ...s.channelTask, ...value } } : s));
}
export function channelTaskResult(session: Session) {
  if (session.channelTask?.resultText !== undefined) return session.channelTask.resultText;
  const messages = session.messages.slice(session.channelTask?.messageOffset || 0);
  // Only the remotely dispatched turn contributes its result, even after local follow-ups.
  const nextUser = messages.findIndex((m, i) => i > 0 && m.role === "user");
  const firstExecution = messages.find((m) => m.role === "assistant")?.executionId;
  const turn = firstExecution
    ? messages.filter((m) => m.executionId === firstExecution)
    : nextUser < 0
      ? messages
      : messages.slice(0, nextUser);
  const reply = turn.filter((m) => m.role === "assistant" && !m.segmentClosed).at(-1);
  const text = reply
    ? messageText(
        reply.blocks
          .filter((b) => b.type === "text")
          .map((b) => b.text)
          .join("\n\n"),
      )
    : "";
  const files = [...new Set(turn.flatMap(messageArtifacts).map((f) => f.name))];
  return [text, files.length ? `交付文件：${files.join("、")}\n完整文件请在 Lumo 查看。` : ""]
    .filter(Boolean)
    .join("\n\n");
}
function statusText(s: Session) {
  if (s.channelTask?.resultStatus) return s.channelTask.resultStatus;
  if (s.channelTask?.error) return "启动失败或未确认";
  if (s.status === "approval" || s.messages.some((m) => !!m.approval && m.status === "approval"))
    return "等待在 Lumo 确认权限";
  if (s.execution?.status === "blocked") return "等待补充信息";
  if (s.execution?.status === "paused") return "已暂停";
  if (sessionBusy(s)) return "执行中";
  return (
    (
      {
        idle: "尚未启动",
        completed: "已完成",
        cancelled: "已停止",
        error: "执行失败",
      } as Record<string, string>
    )[s.status] || s.status
  );
}
function owned(item: ChannelIncoming) {
  return useHub
    .getState()
    .sessions.filter((s) => {
      const task = s.channelTask;
      return (
        task &&
        task.channelId === item.channelId &&
        task.sender === item.sender &&
        task.conversation === item.conversation
      );
    })
    .sort((a, b) => b.channelTask!.created - a.channelTask!.created);
}
async function reply(id: string, phase: string, title: string, text: string) {
  const receipt = await call<NotificationReceipt>("notification_control_reply", {
    id,
    phase,
    notice: { title: title.slice(0, 240), text: text.slice(0, 16000) },
  });
  if (!receipt || !["sent", "error", "unknown"].includes(receipt.status))
    throw new Error("聊天任务回复未返回有效回执");
  if (receipt.status !== "sent")
    useHub
      .getState()
      .notify(
        `聊天任务回复${receipt.status === "unknown" ? "结果未确认" : "失败"}：${receipt.detail || "请检查渠道连接"}`,
      );
  return receipt;
}
const help =
  "直接发送文字创建新任务，或使用：\n/task 任务内容\n/propose 任务内容（进入收件箱待确认）\n/status [任务 ID] 查看状态\n/result [任务 ID] 查看结果\n/stop [任务 ID] 停止任务\n/reply 任务 ID 补充内容\n/help 显示帮助\n任务 ID 会随接收回执返回；省略 ID 时使用本会话中你最近派发的任务。需要权限确认时，请在 Lumo 操作。";
export function parseChannelCommand(text: string) {
  const match = /^\/(help|start|task|propose|status|result|stop|reply)(?:\s+([\s\S]*))?$/.exec(
    text.trim(),
  );
  return match
    ? { command: match[1], args: match[2]?.trim() || "" }
    : { command: "task", args: text.trim() };
}
async function claim(item: ChannelIncoming, sessionId: string) {
  return call<boolean>("notification_control_claim", {
    id: item.id,
    sessionId,
  });
}
function metadata(item: ChannelIncoming, offset: number): ChannelTask {
  return {
    inboxId: item.id,
    channelId: item.channelId,
    sender: item.sender,
    conversation: item.conversation,
    created: Date.now(),
    messageOffset: offset,
    dispatch: "reserved",
  };
}
async function launch(item: ChannelIncoming, session: Session, text: string) {
  patch(session.id, (s) => ({
    ...s,
    channelTask: metadata(item, s.messages.length),
  }));
  try {
    // The native claim and session identity both precede execution. A lost response
    // never becomes a second Agent run after a reload.
    await useHub.getState().save();
  } catch (error) {
    patchTask(session.id, {
      error: `会话保存失败，任务未启动：${errorText(error)}`,
      dispatch: "returned",
    });
    const receipt = await reply(
      item.id,
      "error",
      "Lumo · 任务未启动",
      "本机会话保存失败，请检查 Lumo 的存储后重新派发任务。",
    );
    patchTask(session.id, { resultReceipt: receipt });
    return;
  }
  executing.add(session.id);
  void reply(
    item.id,
    "accepted",
    `Lumo · 已接收任务 ${session.id}`,
    `任务：${text.slice(0, 500)}\n可发送 /status ${session.id} 或 /stop ${session.id}`,
  ).catch((e) => useHub.getState().notify(errorText(e)));
  void useHub
    .getState()
    .send(text, [], { sessionId: session.id })
    .catch((error) => {
      patchTask(session.id, { error: errorText(error) });
    })
    .finally(() => {
      executing.delete(session.id);
      patchTask(session.id, { dispatch: "returned" });
      void useHub
        .getState()
        .save()
        .catch((e) => useHub.getState().notify(errorText(e)));
    });
}
async function consume(item: ChannelIncoming) {
  const parsed = parseChannelCommand(item.text);
  if (parsed.command === "propose") {
    const proposal = await call<{ id: string }>("notification_control_propose", { id: item.id });
    await reply(
      item.id,
      "accepted",
      "Lumo · 已加入任务收件箱",
      `提案 ${proposal.id} 已保存，等待你在电脑或手机确认后执行。`,
    );
    return;
  }
  if (parsed.command !== "task") {
    if (!(await claim(item, `command:${item.id.slice(0, 48)}`))) return;
    if (["help", "start"].includes(parsed.command)) {
      await reply(item.id, "command", "Lumo · 任务控制", help);
      return;
    }
    const [id, ...rest] = parsed.args.split(/\s+/);
    const list = owned(item);
    // Prefixes are accepted only when they unambiguously identify an owned task.
    const matches = id
      ? list.filter((s) => s.id === id || (id.length >= 6 && s.id.startsWith(id)))
      : list.slice(0, 1);
    const session = matches.length === 1 ? matches[0] : undefined;
    if (!session) {
      await reply(
        item.id,
        "command",
        "Lumo · 未找到任务",
        "只能查询或控制本聊天中由你派发的任务，请核对任务 ID。",
      );
      return;
    }
    if (parsed.command === "reply") {
      if (!id || !rest.join(" ").trim()) {
        await reply(item.id, "command", "Lumo · 补充任务", "用法：/reply 任务ID 补充内容");
        return;
      }
      if (sessionBusy(session) || executing.has(session.id)) {
        await reply(
          item.id,
          "command",
          "Lumo · 任务仍在执行",
          "请等待任务结束，或先发送 /stop 停止后再补充内容。",
        );
        return;
      }
      if (
        session.agentId !== item.agentId ||
        session.workspaceId !== item.workspaceId ||
        (session.permissionMode || "ask") !== item.permissionMode
      ) {
        await reply(
          item.id,
          "command",
          "Lumo · 任务设置已变更",
          "此任务的 Agent、工作区或权限与当前渠道设置不同，请直接发送文字创建新任务。",
        );
        return;
      }
      if (
        useHub
          .getState()
          .sessions.filter((s) => s.channelTask && (executing.has(s.id) || sessionBusy(s)))
          .length >= 3
      ) {
        await reply(
          item.id,
          "command",
          "Lumo · 执行任务已满",
          "当前已有 3 个聊天任务正在执行，请稍后补充。",
        );
        return;
      }
      // Follow-up always retains the task's original workspace, Agent and permission.
      await launch(item, session, parsed.args.slice(id.length).trim());
      return;
    }
    if (parsed.command === "stop") {
      if (session.execution?.status === "active")
        await useHub.getState().controlExecution(session.id, "pause");
      await useHub.getState().stop(session.id);
      await reply(
        item.id,
        "command",
        `Lumo · 停止任务 ${session.id}`,
        "已请求停止。可发送 /status 查看最终状态。",
      );
      return;
    }
    await reply(
      item.id,
      "command",
      `Lumo · ${session.id} · ${statusText(session)}`,
      parsed.command === "result"
        ? channelTaskResult(session) || session.channelTask?.error || "暂未产生结果。"
        : `${session.name}\n${session.channelTask?.error || ""}\n/result ${session.id}`,
    );
    return;
  }
  const hub = useHub.getState();
  if (!(await claim(item, `task:${item.id.slice(0, 48)}`))) return;
  if (!parsed.args) {
    await reply(item.id, "error", "Lumo · 任务内容为空", help);
    return;
  }
  if (
    !hub.workspaces.some((w) => w.id === item.workspaceId) ||
    !hub.detections.some((a) => a.id === item.agentId && a.installed)
  ) {
    await reply(
      item.id,
      "error",
      "Lumo · 任务未启动",
      "绑定的工作区或 Agent 不可用，请在 Lumo 的通知渠道设置中重新选择。",
    );
    return;
  }
  const session = hub.newSession("single", item.workspaceId, {
    activate: false,
  });
  if (!session) {
    await reply(item.id, "error", "Lumo · 任务未启动", "无法创建本机会话，请检查 Lumo 状态。");
    return;
  }
  patch(session.id, (s) => ({
    ...s,
    name: parsed.args.slice(0, 60),
    renamed: true,
    agentId: item.agentId,
    profileId: "",
    nativeModel: undefined,
    reasoningEffort: undefined,
    workspaceId: item.workspaceId,
    permissionMode: item.permissionMode || "ask",
  }));
  await launch(item, session, parsed.args);
}
async function flushResults() {
  for (const session of useHub.getState().sessions) {
    const task = session.channelTask;
    if (!task || task.resultReceipt) continue;
    try {
      if (session.status === "approval") {
        if (!task.approvalNotified) {
          await reply(
            task.inboxId,
            "approval",
            `Lumo · ${session.id} 等待确认`,
            "Agent 需要操作权限，请在 Lumo 中确认后继续。你可以发送 /stop 停止任务。",
          );
          patchTask(session.id, { approvalNotified: true });
          await useHub.getState().save();
        }
        continue;
      }
      if (sessionBusy(session) || executing.has(session.id)) continue;
      const result = channelTaskResult(session);
      const error =
        task.error ||
        (task.dispatch === "reserved"
          ? "客户端重启前未确认任务是否启动，请在 Lumo 检查；没有自动重复执行。"
          : !result && session.status === "idle"
            ? "Agent 未启动，请在 Lumo 检查模型、登录和工作区配置。"
            : "");
      const text =
        task.resultText ??
        (error || result || "任务已结束，未产生文字结果。完整执行记录请在 Lumo 查看。");
      const status = task.resultStatus || (error ? "未确认启动" : statusText(session));
      patchTask(session.id, { resultText: text, resultStatus: status });
      // Persist results before external delivery; native receipt IDs coalesce retries.
      await useHub.getState().save();
      const receipt = await reply(task.inboxId, "result", `Lumo · ${session.id} · ${status}`, text);
      patchTask(session.id, { resultReceipt: receipt });
      await useHub.getState().save();
    } catch (e) {
      const detail = errorText(e);
      if (/授权已撤销|渠道已关闭|任务消息不存在/.test(detail)) {
        patchTask(session.id, {
          resultReceipt: {
            channelId: task.channelId,
            name: task.channelId,
            status: "error",
            detail,
            at: Date.now(),
          },
        });
        await useHub.getState().save();
      }
      console.warn("[channel-task-reply]", detail);
    }
  }
}
export async function pollChannelTasks() {
  if (!desktop) return;
  if (polling) {
    rescan = true;
    return;
  }
  polling = true;
  try {
    await flushResults();
    const items = await call<ChannelIncoming[]>("notification_control_pending");
    for (const item of items || []) {
      // Commands remain available when the task concurrency limit is reached.
      if (
        parseChannelCommand(item.text).command === "task" &&
        useHub
          .getState()
          .sessions.filter((s) => s.channelTask && (executing.has(s.id) || sessionBusy(s)))
          .length >= 3
      )
        continue;
      try {
        await consume(item);
      } catch (e) {
        useHub.getState().notify(`聊天任务处理失败：${errorText(e)}`);
      }
    }
  } catch (e) {
    console.warn("[channel-tasks]", errorText(e));
  } finally {
    polling = false;
    if (rescan) {
      rescan = false;
      void pollChannelTasks();
    }
  }
}

export function watchChannelTasks() {
  let disposed = false;
  const wake = () => {
    if (!disposed) void pollChannelTasks();
  };
  const listening = listen("notification-control-incoming", wake, { target: "main" });
  // Inspect persisted work after subscribing, including commits during startup.
  void listening.catch((error) => console.warn("[channel-tasks]", errorText(error))).then(wake);
  const unsubscribe = useHub.subscribe((state, previous) => {
    if (state.sessions === previous.sessions) return;
    if (
      state.sessions.some((session, index) => {
        const task = session.channelTask;
        const before = previous.sessions[index];
        return (
          task &&
          !task.resultReceipt &&
          before?.id === session.id &&
          ((session.status === "approval" && before.status !== "approval") ||
            (sessionBusy(before) && !sessionBusy(session)) ||
            (task.dispatch === "returned" && before.channelTask?.dispatch !== "returned"))
        );
      })
    )
      wake();
  });
  const fallback = setInterval(wake, 30000);
  return () => {
    disposed = true;
    clearInterval(fallback);
    unsubscribe();
    void listening.then(
      (off) => off(),
      () => {},
    );
  };
}
