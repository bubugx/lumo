import { call, errorText } from "./bridge";
import { t } from "./i18n";
import { settingsMessage } from "./settings-messages";
import { useHub } from "./store";
import type { ScheduledTask } from "./types";
import type { NotificationReceipt, ScheduleNotification } from "./notifications";

type Run = ScheduledTask["runs"][number];
const dispatching = new Set<string>();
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
  for (const task of useHub.getState().schedules || [])
    for (const run of task.runs) {
      const intent = run.notification;
      if (
        !intent ||
        !["pending", "sending"].includes(intent.state) ||
        dispatching.has(run.id) ||
        run.dispatchState === "unknown" ||
        !(
          run.dispatchState === "not-started" ||
          ["completed", "error", "cancelled"].includes(run.status)
        )
      )
        continue;
      dispatching.add(run.id);
      jobs.push(
        (async () => {
          try {
            update(task.id, run.id, { ...intent, state: "sending" });
            // Persist the resolved run and its notification intent before IPC. Native
            // receipts coalesce restarts or an ambiguous IPC result using this stable ID.
            await useHub.getState().save();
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
            update(task.id, run.id, { ...intent, state, receipts });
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
            update(task.id, run.id, {
              ...intent,
              state: "error",
              detail: errorText(error),
            });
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
          } finally {
            try {
              await useHub.getState().save();
            } catch (error) {
              useHub
                .getState()
                .notify(
                  t(
                    "通知回执保存未确认：{0}",
                    "The notification receipt may not have been saved: {0}",
                    settingsMessage(errorText(error)),
                  ),
                );
            }
            dispatching.delete(run.id);
          }
        })(),
      );
    }
  await Promise.all(jobs);
}
