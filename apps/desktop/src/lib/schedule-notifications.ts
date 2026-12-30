import { call, errorText } from "./bridge";
import { t } from "./i18n";
import { settingsMessage } from "./settings-messages";
import { useHub } from "./store";
import type { ScheduledTask } from "./types";
import type { NotificationReceipt, ScheduleNotification } from "./notifications";

type Run = ScheduledTask["runs"][number];
const dispatching = new Set<string>();
const retries = new Map<string, { after: number; receipt?: ScheduleNotification }>();
const retryDelay = 30_000;
function readyToNotify(run: Run) {
  return (
    run.dispatchState !== "unknown" &&
    (run.dispatchState === "not-started" ||
      ["completed", "error", "cancelled"].includes(run.status))
  );
}

function update(taskId: string, runId: string, notification: ScheduleNotification) {
  const s = useHub.getState();
  s.update({
    schedules: (s.schedules || []).map((t) =>
      t.id === taskId
        ? {
            ...t,
            runs: t.runs.map((r) => (r.id === runId ? { ...r, notification } : r)),
          }
        : t,
    ),
  });
}
export function scheduledNotificationText(task: ScheduledTask, run: Run) {
  const status =
    run.dispatchState === "not-started"
      ? t("未启动", "Not started")
      : (
          {
            completed: t("已完成", "Completed"),
            error: t("执行失败", "Failed"),
            cancelled: t("已停止", "Stopped"),
          } as Record<string, string>
        )[run.status];
  const files = run.result?.files.map((f) => f.name) || [];
  return {
    title: `Lumo · ${task.name} · ${status}`,
    text: [
      run.result?.text ||
        settingsMessage(run.detail) ||
        t(
          "定时任务{0}，请在 Lumo 查看执行详情。",
          "Scheduled task status: {0}. Open Lumo for run details.",
          status,
        ),
      files.length
        ? t(
            "交付文件：{0}\n请在 Lumo 中查看完整文件。",
            "Output files: {0}\nOpen them in Lumo.",
            files.join(t("、", ", ")),
          )
        : "",
    ]
      .filter(Boolean)
      .join("\n\n"),
  };
}
/** Only new runs with an explicit delivery intent notify. Old history is never replayed. */
export async function flushScheduledNotifications() {
  const jobs: Promise<void>[] = [];
  const remaining = new Set(retries.keys());
  for (const task of useHub.getState().schedules || [])
    for (const run of task.runs) {
      const intent = run.notification;
      const retry = retries.get(run.id);
      remaining.delete(run.id);
      if (
        !intent ||
        (!retry?.receipt && !["pending", "sending"].includes(intent.state)) ||
        (retry && retry.after > Date.now()) ||
        dispatching.has(run.id) ||
        !readyToNotify(run)
      )
        continue;
      dispatching.add(run.id);
      jobs.push(
        (async () => {
          try {
            if (retry?.receipt) {
              await saveReceipt(task.id, run.id, retry.receipt);
              return;
            }
            update(task.id, run.id, { ...intent, state: "sending" });
            // Persist the resolved run and its notification intent before IPC. Native
            // receipts coalesce restarts or an ambiguous IPC result using this stable ID.
            try {
              await useHub.getState().save();
            } catch (error) {
              const detail = errorText(error);
              update(task.id, run.id, { ...intent, detail });
              retries.set(run.id, { after: Date.now() + retryDelay });
              if (!retry)
                useHub
                  .getState()
                  .notify(
                    t(
                      "定时任务「{0}」的通知将在保存执行记录后发送：{1}",
                      "Notification for “{0}” will be sent after saving the run: {1}",
                      task.name,
                      settingsMessage(detail),
                    ),
                  );
              return;
            }
            retries.delete(run.id);
            // Saving can reconcile a completed receipt or a removed run from disk.
            const savedTask = useHub.getState().schedules?.find(({ id }) => id === task.id);
            const savedRun = savedTask?.runs.find(({ id }) => id === run.id);
            if (
              savedTask &&
              savedRun &&
              savedRun.notification?.state === "sending" &&
              readyToNotify(savedRun)
            )
              await deliver(savedTask, savedRun, savedRun.notification);
          } finally {
            dispatching.delete(run.id);
          }
        })(),
      );
    }
  for (const id of remaining) retries.delete(id);
  await Promise.all(jobs);
}

async function saveReceipt(taskId: string, runId: string, receipt: ScheduleNotification) {
  update(taskId, runId, receipt);
  try {
    await useHub.getState().save();
    retries.delete(runId);
  } catch (error) {
    const previous = retries.get(runId);
    retries.set(runId, { after: Date.now() + retryDelay, receipt });
    if (!previous?.receipt)
      useHub
        .getState()
        .notify(
          t(
            "通知回执暂未保存，正在等待重试：{0}",
            "The notification receipt is waiting to be saved: {0}",
            settingsMessage(errorText(error)),
          ),
        );
  }
}

async function deliver(task: ScheduledTask, run: Run, intent: ScheduleNotification) {
  let receipt: ScheduleNotification;
  try {
    const notice = scheduledNotificationText(task, run);
    // Native adapters shorten for platform limits; keep the full result locally.
    notice.title = notice.title.slice(0, 240);
    if (notice.text.length > 16000)
      notice.text =
        notice.text.slice(0, 16000) +
        t("\n…（完整结果见 Lumo）", "\n… (See the full result in Lumo.)");
    const receipts = await call<NotificationReceipt[]>("notification_deliver", {
      deliveryId: `schedule:${run.id}`,
      channelIds: intent.channelIds,
      notice,
    });
    if (
      !Array.isArray(receipts) ||
      !receipts.length ||
      receipts.some((r) => !r.channelId || !["sent", "error", "unknown"].includes(r.status))
    )
      throw new Error("通知服务未返回有效回执");
    const state = receipts.some((r) => r.status === "unknown")
      ? "unknown"
      : receipts.some((r) => r.status === "error")
        ? "error"
        : "sent";
    receipt = { channelIds: intent.channelIds, state, receipts };
    if (state !== "sent")
      useHub
        .getState()
        .notify(
          t(
            "定时任务「{0}」通知未全部送达，请查看执行详情。",
            "Some notifications for “{0}” did not reach their recipients. Check the run details.",
            task.name,
          ),
        );
  } catch (error) {
    receipt = {
      channelIds: intent.channelIds,
      state: "error",
      detail: errorText(error),
    };
    useHub
      .getState()
      .notify(
        t(
          "定时任务「{0}」通知发送未确认：{1}",
          "Notification delivery for “{0}” is unconfirmed: {1}",
          task.name,
          settingsMessage(errorText(error)),
        ),
      );
  }
  await saveReceipt(task.id, run.id, receipt);
}
