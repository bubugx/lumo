import { t as translate } from "../lib/i18n";
import { Button as UiButton, MessageFeedback } from "@lumo/ui";
import { useEffect, useState } from "react";
import * as Dialog from "@radix-ui/react-dialog";
import { listen } from "@tauri-apps/api/event";
import { ShieldAlert, X } from "lucide-react";
import type { CheckpointRestoreView, CheckpointSeedView } from "@lumo/protocol/native-wire";
import { call, desktop, errorText } from "../lib/bridge";
import { useHub } from "../lib/store";
import { useOverlayScope } from "../lib/overlay-scope";
import { CheckpointRestore } from "./CheckpointRestore";
import { CheckpointSeedRecovery } from "./CheckpointSeedRecovery";

/** Independent of the original conversation: an interrupted restore remains
 * reachable even when that conversation was deleted or is no longer selected. */
export function CheckpointRecovery() {
  const [records, setRecords] = useState<CheckpointRestoreView[]>([]);
  const [seeds, setSeeds] = useState<CheckpointSeedView[]>([]);
  const [error, setError] = useState("");
  const [open, setOpen] = useState(false);
  const [generation, refresh] = useState(0);
  const scope = useOverlayScope();
  useEffect(() => {
    setOpen(false);
  }, [scope]);
  useEffect(() => {
    if (!desktop) return;
    let alive = true;
    let revision = 0;
    const read = async () => {
      const current = ++revision;
      const results = await Promise.allSettled([
        call<CheckpointRestoreView[]>("task_checkpoint_restores"),
        call<CheckpointSeedView[]>("task_checkpoint_seed_pending"),
      ]);
      if (!alive || current !== revision) return;
      const [restores, pending] = results;
      if (restores.status === "fulfilled") setRecords(restores.value);
      if (pending.status === "fulfilled") setSeeds(pending.value);
      setError(
        results
          .filter((r) => r.status === "rejected")
          .map((r) => errorText(r.reason))
          .join("；"),
      );
    };
    void read();
    const unlisten = listen("task-restore-changed", () => void read());
    const completed = listen<{ kind: string }>("agent-event", (event) => {
      if (event.payload.kind === "done") void read();
    });
    return () => {
      alive = false;
      void unlisten.then((stop) => stop());
      void completed.then((stop) => stop());
    };
  }, [generation]);
  if (!desktop || (!records.length && !seeds.length && !error)) return null;
  const count = Math.max(1, records.length + seeds.length);
  const groups = records.filter(
    (r, i) => records.findIndex((v) => v.sessionId === r.sessionId && v.runId === r.runId) === i,
  );
  return (
    <Dialog.Root open={open} onOpenChange={setOpen}>
      <Dialog.Trigger asChild>
        <UiButton
          className="checkpoint-recovery-entry"
          aria-label={translate("工作区恢复 · {0}", "Workspace recovery · {0}", count)}
          title={translate("工作区恢复 · {0}", "Workspace recovery · {0}", count)}
        >
          <ShieldAlert size={19} />
        </UiButton>
      </Dialog.Trigger>
      <Dialog.Portal>
        <Dialog.Overlay className="modal-shade" />
        <Dialog.Content
          className="modal checkpoint-recovery-modal"
          aria-describedby="restore-recovery-description"
        >
          <div className="modal-header">
            <Dialog.Title>{translate("工作区恢复", "Workspace restoration")}</Dialog.Title>
            <Dialog.Close asChild>
              <UiButton
                className="icon-button"
                aria-label={translate("关闭恢复管理", "Close recovery management")}
              >
                <X size={17} />
              </UiButton>
            </Dialog.Close>
          </div>
          <Dialog.Description id="restore-recovery-description">
            {translate(
              "在这里处理未完成的工作区恢复和送达情况不确定的任务。所有处理均需明确选择，系统不会自动重发中断任务。",
              "Handle unfinished workspace recovery and tasks with uncertain delivery status. All processing requires explicit selection, and the system will not automatically resend interrupted tasks.",
            )}
          </Dialog.Description>
          {error && <MessageFeedback>{error}</MessageFeedback>}
          {!!seeds.length && (
            <CheckpointSeedRecovery records={seeds} onResolved={() => refresh((n) => n + 1)} />
          )}
          {groups.map((r) => (
            <div key={`${r.sessionId}:${r.runId}`}>
              <h3>
                {useHub.getState().sessions.find((s) => s.id === r.sessionId)?.name ||
                  translate("原会话已移除", "Original Session Removed")}
              </h3>
              <CheckpointRestore
                sessionId={r.sessionId}
                runId={r.runId}
                ready={false}
                onPrepare={() => refresh((n) => n + 1)}
              />
            </div>
          ))}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
