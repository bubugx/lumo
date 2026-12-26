import { t as translate } from "../lib/i18n";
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
        <span>
          {finalized
            ? translate(
                "已验收成果已合入目标工作区",
                "CollaborationDelivery Accepted outcomes have been merged into the target workspace.",
              )
            : translate(
                "协作成果已形成，等待验收后合入",
                "CollaborationDelivery Collaborative outcomes have been formed. Waiting for acceptance before merging into the target workspace.",
              )}
        </span>
        {!finalized && (
          <Button
            className="plain"
            loading={busy === "prepare"}
            onClick={() => void action("prepare")}
          >
            {translate("查看并合入", "View and merge")}
          </Button>
        )}
      </div>
      {open && (
        <Modal
          title={translate("查看协作成果并合入", "View collaborative results and merge")}
          onClose={() => !busy && setOpen(false)}
        >
          <p>
            {translate(
              "成果已在独立副本整合。最终合入会再次核对独立复核版本、目标分支与工作区状态。",
              "Deliverables have been integrated into an independent copy. The final integration will again verify the independent review version, the target branch, and the workspace status.",
            )}
          </p>
          <div className="collaboration-delivery-evidence">
            <strong>
              {run.review?.verdict === "pass"
                ? translate("独立复核已通过", "Independent review has been carried out")
                : translate("尚缺有效的独立复核", "Lack of effective independent review")}
            </strong>
            {run.review?.evidence.map((evidence, index) => (
              <p key={index}>{evidence}</p>
            ))}
            <p className="muted">
              {translate("整合版本：", "Integration version:")}
              {collaboration.integration?.commit || translate("尚未准备", "Not yet prepared")}
            </p>
            {checked?.summary?.finalizeBlockedReason && (
              <p role="status">{checked.summary.finalizeBlockedReason}</p>
            )}
            {representative ? (
              <Button className="secondary" onClick={() => setInspect(true)}>
                {translate("查看成果差异", "View Results Differences")}
              </Button>
            ) : (
              <Empty
                size="compact"
                title={translate("尚无可查看的成果快照", "No snapshot of results to view")}
              />
            )}
          </div>
          <div className="modal-actions">
            <Button className="secondary" disabled={!!busy} onClick={() => setOpen(false)}>
              <X size={13} />
              {translate("取消", "Cancel")}
            </Button>
            {receipt.current && (
              <Button
                className="secondary"
                loading={busy === "reconcile"}
                disabled={!!busy && busy !== "reconcile"}
                onClick={() => void action("reconcile")}
              >
                {translate("核对上次合入", "Check Last Joined")}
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
              {translate("合入已验收版本", "Join accepted version")}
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
            deviceName: translate("本机", "Local"),
            manifestId: representative.id,
            view: "changes",
          }}
          onClose={() => setInspect(false)}
        />
      )}
    </>
  );
}
