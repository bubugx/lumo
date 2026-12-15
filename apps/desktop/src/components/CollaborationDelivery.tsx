import { useRef, useState } from "react";
import { Button, Empty } from "@lumo/ui";
import { Check, GitMerge, X } from "lucide-react";
import { call, errorText, uid } from "../lib/bridge";
import { useHub } from "../lib/store";
import { projectTeam, type TeamView } from "../lib/host-team";
import type { Session } from "../lib/types";
import { CollaborationInspection } from "./CollaborationInspection";
import { Modal } from "./Modal";
import type { NativeCollaboration } from "../lib/collaboration-data";

/** User's explicit finalization entry. All eligibility, target baseline and
 * reviewed tree checks remain in the host transaction. */
export function CollaborationDelivery({ session }: { session: Session }) {
  const [open, setOpen] = useState(false);
  const [inspect, setInspect] = useState(false);
  const [busy, setBusy] = useState("");
  const [checked, setChecked] = useState<NativeCollaboration>();
  const pending = useRef(false);
  const receipt = useRef<string | undefined>(undefined);
  const hub = useHub.getState();
  const run = session.teamRun;
  const collaboration = run?.collaboration;
  if (
    !run ||
    !collaboration?.manifests.some((m) => m.succeeded && !m.checkpoint) ||
    run.status !== "complete"
  )
    return null;
  const finalized = collaboration.integration?.state === "finalized";
  const apply = (view: TeamView) => {
    const state = useHub.getState();
    state.update({
      sessions: projectTeam(state.sessions, {
        kind: "team.state",
        sessionId: session.id,
        data: view as unknown as Record<string, unknown>,
      }),
    });
  };
  const action = async (kind: "prepare" | "finalize" | "reconcile") => {
    if (pending.current) return;
    pending.current = true;
    setBusy(kind);
    try {
      if (kind === "prepare") {
        apply(
          await call<TeamView>("host_collaboration_prepare_integration", {
            id: run.id,
            sessionId: session.id,
          }),
        );
        setChecked(
          await call<NativeCollaboration>("host_collaboration_read", {
            id: run.id,
            sessionId: session.id,
          }),
        );
        setOpen(true);
      } else {
        receipt.current ||= uid();
        const view = await call<TeamView>(
          kind === "reconcile" ? "host_collaboration_reconcile" : "host_collaboration_finalize",
          {
            commandId: receipt.current,
            id: run.id,
            sessionId: session.id,
            integrationId: collaboration.integration?.id,
          },
        );
        apply(view);
        setOpen(false);
      }
      await useHub.getState().save();
    } catch (error) {
      hub.notify(errorText(error));
    } finally {
      pending.current = false;
      setBusy("");
    }
  };
  const representative = collaboration.manifests.filter((m) => m.succeeded && !m.checkpoint).at(-1);
  return (
    <>
      <div className="collaboration-delivery" role="status">
        {finalized ? <Check size={14} /> : <GitMerge size={14} />}
        <span>{finalized ? "已验收成果已合入目标工作区" : "协作成果已形成，等待验收后合入"}</span>
        {!finalized && (
          <Button
            className="plain"
            loading={busy === "prepare"}
            onClick={() => void action("prepare")}
          >
            查看并合入
          </Button>
        )}
      </div>
      {open && (
        <Modal title="查看协作成果并合入" onClose={() => !busy && setOpen(false)}>
          <p>成果已在独立副本整合。最终合入会再次核对独立复核版本、目标分支与工作区状态。</p>
          <div className="collaboration-delivery-evidence">
            <strong>
              {run.review?.verdict === "pass" ? "独立复核已通过" : "尚缺有效的独立复核"}
            </strong>
            {run.review?.evidence.map((evidence, index) => (
              <p key={index}>{evidence}</p>
            ))}
            <p className="muted">整合版本：{collaboration.integration?.commit || "尚未准备"}</p>
            {checked?.summary?.finalizeBlockedReason && (
              <p role="status">{checked.summary.finalizeBlockedReason}</p>
            )}
            {representative ? (
              <Button className="secondary" onClick={() => setInspect(true)}>
                查看成果差异
              </Button>
            ) : (
              <Empty size="compact" title="尚无可查看的成果快照" />
            )}
          </div>
          <div className="modal-actions">
            <Button className="secondary" disabled={!!busy} onClick={() => setOpen(false)}>
              <X size={13} />
              取消
            </Button>
            {receipt.current && (
              <Button
                className="secondary"
                loading={busy === "reconcile"}
                disabled={!!busy && busy !== "reconcile"}
                onClick={() => void action("reconcile")}
              >
                核对上次合入
              </Button>
            )}
            <Button
              className="primary"
              disabled={
                !!busy ||
                run.review?.verdict !== "pass" ||
                !collaboration.integration ||
                (checked?.summary ? !checked.summary.canFinalize : false)
              }
              loading={busy === "finalize"}
              onClick={() => void action("finalize")}
            >
              合入已验收版本
            </Button>
          </div>
        </Modal>
      )}
      {inspect && representative && (
        <CollaborationInspection
          target={{
            sessionId: session.id,
            workflowId: run.id,
            taskId: representative.taskId,
            deviceId: "local",
            deviceName: "本机",
            manifestId: representative.id,
            view: "changes",
          }}
          onClose={() => setInspect(false)}
        />
      )}
    </>
  );
}
