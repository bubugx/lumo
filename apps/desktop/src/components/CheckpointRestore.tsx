import { t as translate } from "../lib/i18n";
import { Button as UiButton, MessageFeedback } from "@lumo/ui";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { Loader2, RotateCcw, ShieldCheck } from "lucide-react";
import type { CheckpointRestoreView } from "@lumo/protocol/native-wire";
import { call, errorText, uid } from "../lib/bridge";
import { syncHostProjection, useHub } from "../lib/store";

const phases: Record<string, string> = {
  get prepared() {
    return translate("准备原生会话", "Prepare the original session");
  },
  get "provider-ready"() {
    return translate("原生分支已验证", "Original branch verified");
  },
  get "rescue-capturing"() {
    return translate("正在保存救援快照", "Saving rescue snapshots.");
  },
  get "rescue-ready"() {
    return translate("救援快照已保存", "Rescue snapshot saved.");
  },
  get "files-applying"() {
    return translate("正在恢复文件", "Recovering file");
  },
  get "files-applied"() {
    return translate("等待发布恢复会话", "Waiting for a recovery session to be released");
  },
  get "files-compensating"() {
    return translate("正在补偿文件", "Rolling back file changes");
  },
  get "recovery-required"() {
    return translate("需要处理救援恢复", "We need to deal with rescue and recovery.");
  },
  get published() {
    return translate("恢复会话已发布", "Restore session has been released");
  },
  get abandoned() {
    return translate("已停止，工作区未修改", "Stopped, workspace unmodified");
  },
  get failed() {
    return translate("恢复已停止", "Restore stopped");
  },
};

export function CheckpointRestore({
  sessionId,
  runId,
  fingerprint,
  ready,
  check,
  onPrepare,
}: {
  sessionId: string;
  runId: string;
  fingerprint?: string;
  ready: boolean;
  check?: { onClick: () => void; pending: boolean; feedback: ReactNode };
  onPrepare: () => void;
}) {
  const [records, setRecords] = useState<CheckpointRestoreView[]>([]);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [confirm, setConfirm] = useState<{
    id?: string;
    action: "restore" | "compensate";
  }>();
  const [loading, setLoading] = useState(true);
  const epoch = useRef(0);
  useEffect(() => {
    const generation = ++epoch.current;
    void call<CheckpointRestoreView[]>("task_checkpoint_restores", {
      sessionId,
      runId,
    })
      .then((value) => {
        if (epoch.current === generation) setRecords(value);
      })
      .catch((e) => {
        if (epoch.current === generation) setError(errorText(e));
      })
      .finally(() => {
        if (epoch.current === generation) setLoading(false);
      });
    return () => {
      epoch.current++;
    };
  }, [sessionId, runId]);
  const refresh = async (generation: number) => {
    const value = await call<CheckpointRestoreView[]>("task_checkpoint_restores", {
      sessionId,
      runId,
    });
    if (epoch.current === generation) setRecords(value);
  };
  const publish = async (id: string) => {
    await syncHostProjection();
    return call<CheckpointRestoreView>("task_checkpoint_resolve", {
      id,
      sessionId,
      runId,
      action: "publish",
    });
  };
  const operate = async (
    action: "restore" | "publish" | "compensate" | "abandon",
    id: string = uid(),
  ) => {
    const generation = epoch.current;
    setConfirm(undefined);
    setBusy(action);
    setError("");
    try {
      if (action === "restore") {
        await syncHostProjection();
        const result = await call<CheckpointRestoreView>("task_checkpoint_restore", {
          id,
          sessionId,
          runId,
          fingerprint,
        });
        if (result.canPublish) await publish(id);
        else if (!result.completed)
          throw new Error(
            result.detail ||
              translate("恢复已停止，请检查记录", "Restart stopped. Check the records."),
          );
      } else if (action === "publish") await publish(id);
      else await call("task_checkpoint_resolve", { id, sessionId, runId, action });
      if (action === "restore" || action === "publish") await syncHostProjection();
    } catch (e) {
      if (epoch.current === generation) setError(errorText(e));
      else useHub.getState().notify(errorText(e));
    } finally {
      try {
        await refresh(generation);
      } catch (e) {
        if (epoch.current === generation) setError(errorText(e));
      }
      if (epoch.current === generation) {
        setBusy("");
        onPrepare();
      }
    }
  };
  const unresolved = records.some(
    (r) =>
      !["published", "abandoned", "failed"].includes(r.phase) ||
      (r.phase === "published" && !r.completed),
  );
  return (
    <section
      className="checkpoint-restore"
      aria-label={translate("恢复文件与会话", "Restore files and session")}
    >
      <div className="checkpoint-restore-heading">
        {check ? (
          <UiButton
            loading={check.pending}
            className="checkpoint-check"
            disabled={!!busy || check.pending}
            onClick={check.onClick}
          >
            {translate("检查恢复条件", "Check restoration conditions")}
          </UiButton>
        ) : (
          <>
            <ShieldCheck size={15} aria-hidden="true" />
            <strong>{translate("恢复文件与会话", "Restore files and session")}</strong>
          </>
        )}
        <UiButton
          loading={busy === "restore"}
          className="checkpoint-check"
          disabled={!!busy || loading || !ready || !fingerprint || unresolved}
          onClick={() => setConfirm({ action: "restore" })}
        >
          <RotateCcw size={13} aria-hidden="true" />
          {translate("恢复到本轮之前", "Back to the wheel.")}
        </UiButton>
      </div>
      {check?.feedback}
      {!check && !ready && !unresolved && (
        <p>
          {translate(
            "先检查恢复条件；需结束同一工作区的任务和终端，并处理待执行消息。",
            "CheckpointRestore Check the recovery conditions first; you need to end the tasks and terminals in the same workspace and handle the pending execution messages.",
          )}
        </p>
      )}
      {busy && (
        <p role="status">
          <Loader2 size={13} className="spin" />
          {busy === "restore"
            ? translate(
                "正在验证原生分支、保存救援快照并恢复文件…",
                "Verifying the native branch, saving a recovery snapshot, and restoring files…",
              )
            : busy === "publish"
              ? translate(
                  "正在核验并发布恢复会话…",
                  "Verifying and publishing the restored session…",
                )
              : translate("正在处理恢复记录…", "Processing recovery records...")}
        </p>
      )}
      {error && <MessageFeedback>{error}</MessageFeedback>}
      {confirm && (
        <div
          className="checkpoint-restore-confirm"
          role="alertdialog"
          aria-label={
            confirm.action === "restore"
              ? translate("确认联合恢复", "Confirmation of joint recovery")
              : translate("确认救援补偿", "Confirm rescue compensation.")
          }
        >
          <p>
            {confirm.action === "restore"
              ? translate(
                  "将本轮修改的文件和暂存区恢复到执行前，并新建对应的 Agent 会话分支。原会话保留，当前工作区会先保存救援快照。",
                  "Restore the files and staging area to the state before execution, and create a corresponding Agent session branch. The original session will be retained, and the current workspace will save a rescue snapshot before saving.",
                )
              : translate(
                  "按持久记录撤销本次尚未发布的文件恢复，回到恢复操作前的状态。遇到后续编辑会停止，不会覆盖你的修改。",
                  "Undo the recovery of files not yet published, returning to the state before the recovery operation. Subsequent edits will stop, and your modifications will not be overwritten.",
                )}
          </p>
          <div>
            <UiButton className="checkpoint-check" onClick={() => setConfirm(undefined)}>
              {translate("取消", "Cancel")}
            </UiButton>
            <UiButton
              className="checkpoint-check"
              onClick={() => void operate(confirm.action, confirm.id)}
            >
              {translate("确认", "Confirm ")}
              {confirm.action === "restore"
                ? translate("恢复", "Archived Sessions")
                : translate("补偿", "Compensation")}
            </UiButton>
          </div>
        </div>
      )}
      {!!records.length && (
        <ul className="checkpoint-restore-records">
          {records.map((r) => (
            <li key={r.id}>
              <div>
                <strong>
                  {r.completed
                    ? translate("恢复完成", "Restart finished")
                    : phases[r.phase] || translate("未知恢复阶段", "Unknown recovery phase")}
                </strong>
                {r.rescueSaved && (
                  <span>{translate("已保留救援快照", "Saved rescue snapshots")}</span>
                )}
              </div>
              {r.detail && <p>{r.detail}</p>}
              <div className="checkpoint-restore-actions">
                {r.canPublish && (
                  <UiButton
                    className="checkpoint-check"
                    disabled={!!busy}
                    onClick={() => void operate("publish", r.id)}
                  >
                    {translate("继续核验并发布", "Continue verification and release")}
                  </UiButton>
                )}
                {r.canCompensate && (
                  <UiButton
                    className="checkpoint-check"
                    disabled={!!busy}
                    onClick={() => setConfirm({ id: r.id, action: "compensate" })}
                  >
                    {translate("救援补偿", "Rescue compensation")}
                  </UiButton>
                )}
                {r.canAbandon && (
                  <UiButton
                    className="checkpoint-check"
                    disabled={!!busy}
                    onClick={() => void operate("abandon", r.id)}
                  >
                    {translate("停止此次恢复", "Stop this recovery.")}
                  </UiButton>
                )}
                {r.completed && r.branchSessionId && (
                  <UiButton
                    className="checkpoint-check"
                    disabled={
                      !!busy || !useHub.getState().sessions.some((s) => s.id === r.branchSessionId)
                    }
                    onClick={() => useHub.getState().update({ activeSession: r.branchSessionId! })}
                  >
                    {translate("打开恢复会话", "Open Restore Session")}
                  </UiButton>
                )}
              </div>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
