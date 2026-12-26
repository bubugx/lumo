import { t as translate } from "../lib/i18n";
import { useRef, useState } from "react";
import { Button, Checkbox, Input, Textarea } from "@lumo/ui";
import { call, errorText, uid } from "../lib/bridge";
import { devices, deviceCoordinator } from "../lib/devices";
import { useHub } from "../lib/store";
import { projectTeam, type TeamView } from "../lib/host-team";
import { receiveDeviceArtifacts } from "../lib/device-artifacts";
import { Modal } from "./Modal";
import { Select } from "./Select";

export function CollaborationRecovery({
  sessionId,
  taskId,
  onClose,
}: {
  sessionId: string;
  taskId: string;
  onClose: () => void;
}) {
  const [busy, setBusy] = useState("");
  const [confirmation, setConfirmation] = useState<{ quiescent: boolean; terminalState: string }>();
  const [reason, setReason] = useState("");
  const [instruction, setInstruction] = useState("");
  const [checked, setChecked] = useState(false);
  const [action, setAction] = useState("reassign-local");
  const [reuse, setReuse] = useState<string[]>([]);
  const [roleId, setRoleId] = useState("");
  const pending = useRef(false);
  const command = useRef("");
  const hub = useHub((s) => s);
  const session = hub.sessions.find((s) => s.id === sessionId);
  const run = session?.teamRun;
  const task = deviceCoordinator.runs
    .filter((r) => r.origin?.sessionId === sessionId)
    .flatMap((r) => r.tasks)
    .find((t) => t.id === taskId);
  const manifests =
    run?.collaboration?.imports?.filter((m) => m.source.deviceTaskId === taskId) || [];
  const roles = hub.roles.filter(
    (r) => run?.availableRoleIds?.includes(r.id) || run?.memberIds?.includes(r.id),
  );
  const perform = async (kind: "check" | "resolve" | "receive") => {
    if (pending.current || !task || !run || !task.execution) return;
    pending.current = true;
    setBusy(kind);
    try {
      if (kind === "check") {
        await deviceCoordinator.sync();
        const proof = await devices.requestToDevice<{
          taskId: string;
          sessionId: string;
          quiescent: boolean;
          terminalState: string;
          receiptId: string;
        }>(task.deviceId, "device_task_state", { taskId });
        if (proof.taskId !== task.id || proof.sessionId !== task.sessionId || !proof.quiescent)
          throw Error(
            translate(
              "原执行尚未确认停止，请继续等待或在源会话处理",
              "The original execution has not been confirmed to stop. Please continue waiting or processing the source session",
            ),
          );
        const view = await call<TeamView>("host_collaboration_track_remote", {
          id: run.id,
          sessionId,
          localTaskId: task.execution.taskId,
          localAttemptId: task.execution.sourceAttemptId,
          deviceTaskId: task.id,
          deviceId: task.deviceId,
          remoteSessionId: task.sessionId,
          status: proof.terminalState === "completed" ? "completed" : "error",
          confirmation: proof,
        });
        hub.update({
          sessions: projectTeam(useHub.getState().sessions, {
            kind: "team.state",
            sessionId,
            data: view as unknown as Record<string, unknown>,
          }),
        });
        setConfirmation(proof);
      } else if (kind === "receive") {
        await receiveDeviceArtifacts(sessionId, task, true);
      } else {
        command.current ||= uid();
        const view = await call<TeamView>("host_collaboration_resolve_remote", {
          commandId: command.current,
          id: run.id,
          sessionId,
          deviceTaskId: taskId,
          action,
          reason,
          sideEffectsChecked: checked,
          roleId,
          instruction,
          reuseManifestIds: reuse,
        });
        hub.update({
          sessions: projectTeam(useHub.getState().sessions, {
            kind: "team.state",
            sessionId,
            data: view as unknown as Record<string, unknown>,
          }),
        });
        await useHub.getState().save();
        onClose();
      }
    } catch (error) {
      hub.notify(errorText(error));
    } finally {
      pending.current = false;
      setBusy("");
    }
  };
  return (
    <Modal
      title={translate("核对并安排接续", "Verify and Schedule Continuation")}
      onClose={() => !busy && onClose()}
    >
      <p>
        {translate(
          "先从原电脑核对终止回执，再明确安排后续工作。原任务、已取回成果和本次处理记录都会保留。",
          "First verify the termination confirmation from the original computer, then clearly arrange subsequent work. Original tasks, retrieved results, and current processing records will be retained.",
        )}
      </p>
      <p>
        <strong>{task?.deviceName || translate("原电脑", "Source computer")}</strong> ·{" "}
        {confirmation
          ? translate("已收到终止回执", "Stop confirmed")
          : translate("尚未核对原执行", "Original run status unverified")}
      </p>
      <Button
        className="secondary"
        loading={busy === "check"}
        disabled={!!busy && busy !== "check"}
        onClick={() => void perform("check")}
      >
        {translate("核对原任务", "Reconcile original task")}
      </Button>
      {confirmation && (
        <div className="collaboration-recovery-form">
          <Button
            className="secondary"
            loading={busy === "receive"}
            disabled={!!busy && busy !== "receive"}
            onClick={() => void perform("receive")}
          >
            {translate("取回已保存的阶段成果", "Retrieve saved phase results")}
          </Button>
          <Select
            label={translate("后续安排", "Follow-up arrangements")}
            value={action}
            options={[
              {
                value: "reassign-local",
                label: translate("在本机创建接续任务", "Create follow-up task on this computer"),
              },
              {
                value: "abandon",
                label: translate("放弃此远端尝试", "Abandon this remote attempt"),
              },
            ]}
            onValueChange={(value) => {
              setAction(value);
              command.current = "";
            }}
          />
          {action === "reassign-local" && (
            <>
              <Select
                label={translate("本机接续角色", "Host local role")}
                value={roleId}
                options={roles.map((r) => ({ value: r.id, label: r.name }))}
                placeholder={translate("选择本机角色", "Select Host Role")}
                onValueChange={(value) => {
                  setRoleId(value);
                  command.current = "";
                }}
              />
              <label>
                {translate("接续任务", "Resume task")}
                <Textarea
                  value={instruction}
                  onChange={(event) => {
                    setInstruction(event.target.value);
                    command.current = "";
                  }}
                  placeholder={translate(
                    "明确本机接下来完成什么，以及如何验收",
                    "Clarify what the local machine will do next and how it will be verified",
                  )}
                />
              </label>
              {!!manifests.length && (
                <div>
                  <strong>
                    {translate(
                      "复用已取回成果",
                      "CollaborationRecovery. Reuse recovered deliverables",
                    )}
                  </strong>
                  {manifests.map((item) => (
                    <label className="collaboration-recovery-checkbox" key={item.id}>
                      <Checkbox
                        checked={reuse.includes(item.id)}
                        onChange={(event) => {
                          setReuse((old) =>
                            event.target.checked
                              ? [...old, item.id]
                              : old.filter((id) => id !== item.id),
                          );
                          command.current = "";
                        }}
                      />
                      {item.manifest.commit.slice(0, 12)} · {item.manifest.files.length}
                      {translate(" 个文件", " 0 files")}
                    </label>
                  ))}
                </div>
              )}
              {!reuse.length && (
                <p className="muted">
                  {translate(
                    "未选择阶段成果，将从本轮已记录基线重新执行，不会自动复制远端未保存文件。",
                    "The outcome of the phase was not selected and will be re-executed from the baseline recorded in the current round, without automatically copying remote unsavory files.",
                  )}
                </p>
              )}
            </>
          )}
          <label>
            {translate("处理原因", "Handle reason")}
            <Input
              value={reason}
              maxLength={1000}
              onChange={(event) => {
                setReason(event.target.value);
                command.current = "";
              }}
            />
          </label>
          <label className="collaboration-recovery-checkbox">
            <Checkbox checked={checked} onChange={(event) => setChecked(event.target.checked)} />
            {translate(
              "我已核对原执行的外部副作用，确认可以进行上述安排",
              "I have checked the external side effects of the original execution and confirmed that the above arrangements can be made",
            )}
          </label>
        </div>
      )}
      <div className="modal-actions">
        <Button className="secondary" disabled={!!busy} onClick={onClose}>
          {translate("取消", "Cancel")}
        </Button>
        <Button
          className="primary"
          loading={busy === "resolve"}
          disabled={
            !!busy ||
            !confirmation ||
            !checked ||
            !reason.trim() ||
            (action === "reassign-local" && (!roleId || !instruction.trim()))
          }
          onClick={() => void perform("resolve")}
        >
          {translate("确认安排", "Confirm arrangement")}
        </Button>
      </div>
    </Modal>
  );
}
