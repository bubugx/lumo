import { Button as UiButton, MessageFeedback } from "@lumo/ui";
import { useEffect, useRef, useState } from "react";
import { Loader2 } from "lucide-react";
import type { CheckpointSeedView } from "@lumo/protocol/native-wire";
import { call, errorText } from "../lib/bridge";
import { syncHostProjection, useHub } from "../lib/store";

export function CheckpointSeedRecovery({
  records,
  onResolved,
}: {
  records: CheckpointSeedView[];
  onResolved: () => void;
}) {
  const [confirm, setConfirm] = useState<string>();
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const alive = useRef(false);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  const detach = async (record: CheckpointSeedView) => {
    setConfirm(undefined);
    setBusy(record.id);
    setError("");
    try {
      await syncHostProjection();
      await call("task_checkpoint_seed_detach", {
        id: record.id,
        sessionId: record.sessionId,
        runId: record.runId,
      });
      await syncHostProjection();
      if (alive.current) onResolved();
    } catch (e) {
      if (alive.current) setError(errorText(e));
      else useHub.getState().notify(errorText(e));
    } finally {
      if (alive.current) setBusy("");
    }
  };
  return (
    <section
      className="checkpoint-restore checkpoint-seed-recovery"
      aria-label="中断任务处理"
    >
      <div className="checkpoint-restore-heading">
        <strong>首次任务送达情况不确定</strong>
      </div>
      <p>
        恢复会话的首次任务可能已发送，但没有收到确认。系统不会自动重发。请先核对文件、后台进程及外部操作的实际结果。
      </p>
      {error && (
        <MessageFeedback>{error}</MessageFeedback>
      )}
      <ul className="checkpoint-restore-records">
        {records.map((record) => (
          <li key={record.id}>
            <strong>
              {useHub.getState().sessions.find((s) => s.id === record.sessionId)
                ?.name || "恢复会话已移除"}
            </strong>
            <p>
              可保留现场并稍后继续检查；也可停止使用这条原生上下文，下一条手动发送的任务将使用新的上下文。历史记录和当前文件会保留。
            </p>
            <div className="checkpoint-restore-actions">
              <UiButton
                className="checkpoint-check"
                disabled={!!busy}
                onClick={() => setConfirm(record.id)}
              >
                {busy === record.id && <Loader2 size={13} className="spin" />}
                停止使用此原生上下文
              </UiButton>
            </div>
            {confirm === record.id && (
              <div
                className="checkpoint-restore-confirm"
                role="alertdialog"
                aria-label="确认停止使用原生上下文"
              >
                <p>
                  此操作不重新发送任务，也不会撤销已经发生的修改或外部操作。确认已核对实际结果后，停止使用这条原生上下文；后续任务需由你手动发送。
                </p>
                <div>
                  <UiButton
                    className="checkpoint-check"
                    onClick={() => setConfirm(undefined)}
                  >
                    保留现场
                  </UiButton>
                  <UiButton
                    className="checkpoint-check"
                    onClick={() => void detach(record)}
                  >
                    已核对，停止使用
                  </UiButton>
                </div>
              </div>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}
