import { Button as UiButton, MessageFeedback } from "@lumo/ui";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { Loader2, RotateCcw, ShieldCheck } from "lucide-react";
import type { CheckpointRestoreView } from "@lumo/protocol/native-wire";
import { call, errorText, uid } from "../lib/bridge";
import { syncHostProjection, useHub } from "../lib/store";

const phases: Record<string, string> = {
  prepared: "准备原生会话",
  "provider-ready": "原生分支已验证",
  "rescue-capturing": "正在保存救援快照",
  "rescue-ready": "救援快照已保存",
  "files-applying": "正在恢复文件",
  "files-applied": "等待发布恢复会话",
  "files-compensating": "正在补偿文件",
  "recovery-required": "需要处理救援恢复",
  published: "恢复会话已发布",
  abandoned: "已停止，工作区未修改",
  failed: "恢复已停止",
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
        else if (!result.completed) throw new Error(result.detail || "恢复已停止，请检查记录");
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
    <section className="checkpoint-restore" aria-label="恢复文件与会话">
      <div className="checkpoint-restore-heading">
        {check ? (
          <UiButton
            loading={check.pending}
            className="checkpoint-check"
            disabled={!!busy || check.pending}
            onClick={check.onClick}
          >
            检查恢复条件
          </UiButton>
        ) : (
          <>
            <ShieldCheck size={15} aria-hidden="true" />
            <strong>恢复文件与会话</strong>
          </>
        )}
        <UiButton
          loading={busy === "restore"}
          className="checkpoint-check"
          disabled={!!busy || loading || !ready || !fingerprint || unresolved}
          onClick={() => setConfirm({ action: "restore" })}
        >
          <RotateCcw size={13} aria-hidden="true" />
          恢复到本轮之前
        </UiButton>
      </div>
      {check?.feedback}
      {!check && !ready && !unresolved && (
        <p>先检查恢复条件；需结束同一工作区的任务和终端，并处理待执行消息。</p>
      )}
      {busy && (
        <p role="status">
          <Loader2 size={13} className="spin" />
          {busy === "restore"
            ? "正在验证原生分支、保存救援快照并恢复文件…"
            : busy === "publish"
              ? "正在核验并发布恢复会话…"
              : "正在处理恢复记录…"}
        </p>
      )}
      {error && <MessageFeedback>{error}</MessageFeedback>}
      {confirm && (
        <div
          className="checkpoint-restore-confirm"
          role="alertdialog"
          aria-label={confirm.action === "restore" ? "确认联合恢复" : "确认救援补偿"}
        >
          <p>
            {confirm.action === "restore"
              ? "将本轮修改的文件和暂存区恢复到执行前，并新建对应的 Agent 会话分支。原会话保留，当前工作区会先保存救援快照。"
              : "按持久记录撤销本次尚未发布的文件恢复，回到恢复操作前的状态。遇到后续编辑会停止，不会覆盖你的修改。"}
          </p>
          <div>
            <UiButton className="checkpoint-check" onClick={() => setConfirm(undefined)}>
              取消
            </UiButton>
            <UiButton
              className="checkpoint-check"
              onClick={() => void operate(confirm.action, confirm.id)}
            >
              确认{confirm.action === "restore" ? "恢复" : "补偿"}
            </UiButton>
          </div>
        </div>
      )}
      {!!records.length && (
        <ul className="checkpoint-restore-records">
          {records.map((r) => (
            <li key={r.id}>
              <div>
                <strong>{r.completed ? "恢复完成" : phases[r.phase] || "未知恢复阶段"}</strong>
                {r.rescueSaved && <span>已保留救援快照</span>}
              </div>
              {r.detail && <p>{r.detail}</p>}
              <div className="checkpoint-restore-actions">
                {r.canPublish && (
                  <UiButton
                    className="checkpoint-check"
                    disabled={!!busy}
                    onClick={() => void operate("publish", r.id)}
                  >
                    继续核验并发布
                  </UiButton>
                )}
                {r.canCompensate && (
                  <UiButton
                    className="checkpoint-check"
                    disabled={!!busy}
                    onClick={() => setConfirm({ id: r.id, action: "compensate" })}
                  >
                    救援补偿
                  </UiButton>
                )}
                {r.canAbandon && (
                  <UiButton
                    className="checkpoint-check"
                    disabled={!!busy}
                    onClick={() => void operate("abandon", r.id)}
                  >
                    停止此次恢复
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
                    打开恢复会话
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
