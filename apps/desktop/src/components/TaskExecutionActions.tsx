import { Button, Textarea } from "@lumo/ui";
import { GitBranch, Play, Square, UserRoundPlus } from "lucide-react";
import { useRef, useState } from "react";
import type { TaskInboxItem } from "@lumo/protocol/task-inbox";
import { useShallow } from "zustand/react/shallow";
import { errorText, uid } from "../lib/bridge";
import { t } from "../lib/i18n";
import { computerObjectId, computerReference } from "../lib/computer-identity";
import { useComputerConnection } from "../lib/computer-workspace";
import { useHub } from "../lib/store";
import { routedTaskInbox } from "../lib/computer-tasks";
import { canStartLaunch } from "../lib/launch-selection";
import { inspectRoleAssignment } from "../lib/role-mode";
import {
  taskExecutionActions,
  taskExecutionActionsCapability,
} from "../lib/task-execution-actions";
import { Modal } from "./Modal";
import { Select } from "./Select";

type Action = "continue-session" | "reassign-role" | "stop";

export function TaskExecutionActions({
  item,
  disabled,
  mayExecute,
  mayCreate,
  onCreate,
  onScheduled,
  onStopped,
}: {
  item: TaskInboxItem;
  disabled: boolean;
  mayExecute: boolean;
  mayCreate: boolean;
  onCreate: () => void;
  onScheduled: (item: TaskInboxItem) => void;
  onStopped: (item: TaskInboxItem) => void;
}) {
  const [action, setAction] = useState<Action>();
  const remote = computerReference(item.id)?.deviceId;
  const connection = useComputerConnection(remote || "");
  const launchState = useHub(
    useShallow(({ roles, agents, profiles, providerInstances, detections }) => ({
      roles,
      agents,
      profiles,
      providerInstances,
      detections,
    })),
  );
  const features = taskExecutionActions(item);
  const supported =
    !remote || connection?.snapshot.capabilities?.includes(taskExecutionActionsCapability);
  const available = !remote || connection?.status === "connected";
  const currentRoleId = item.management?.role?.id;
  const roleChoices = (
    remote
      ? (connection?.snapshot.roles || []).filter((role) =>
          connection?.snapshot.agents.some((agent) => agent.id === role.agentId),
        )
      : launchState.roles.filter((role) => canStartLaunch(inspectRoleAssignment(launchState, role)))
  )
    .filter((role) => role.id !== currentRoleId)
    .map((role) => ({
      value: remote ? computerObjectId(remote, role.id) : role.id,
      label: role.name,
    }));
  if (!features.hasExecution) return null;
  const canContinue = supported && available && mayExecute && features.canContinue;
  const canStop = available && mayExecute && features.canStop;
  const canReassign =
    supported && available && mayExecute && features.canReassign && roleChoices.length > 0;
  const stopLabel = item.controlPending
    ? t("等待停止回执", "Waiting for stop confirmation")
    : t("停止执行", "Stop execution");
  const continueLabel = t("继续原执行", "Continue original execution");
  const reassignLabel = t("改派角色", "Reassign role");
  const createLabel = t("另起任务", "Create follow-up task");
  return (
    <section className="inbox-execution-actions" aria-label={t("执行操作", "Execution actions")}>
      <div className="inbox-execution-buttons">
        {(features.canStop || item.controlPending) && (
          <Button
            type="button"
            className="secondary"
            title={stopLabel}
            disabled={disabled || !canStop}
            onClick={() => setAction("stop")}
          >
            <Square size={14} aria-hidden="true" />
            <span>{stopLabel}</span>
          </Button>
        )}
        <Button
          type="button"
          className="secondary"
          title={continueLabel}
          disabled={disabled || !canContinue}
          onClick={() => setAction("continue-session")}
        >
          <Play size={14} aria-hidden="true" />
          <span>{continueLabel}</span>
        </Button>
        <Button
          type="button"
          className="secondary"
          title={reassignLabel}
          disabled={disabled || !canReassign}
          onClick={() => setAction("reassign-role")}
        >
          <UserRoundPlus size={14} aria-hidden="true" />
          <span>{reassignLabel}</span>
        </Button>
        {mayCreate && (
          <Button
            type="button"
            className="secondary"
            title={createLabel}
            disabled={disabled || !available}
            onClick={onCreate}
          >
            <GitBranch size={14} aria-hidden="true" />
            <span>{createLabel}</span>
          </Button>
        )}
      </div>
      {action && (
        <ExecutionActionDialog
          item={item}
          action={action}
          roleChoices={roleChoices}
          disabled={
            disabled ||
            !(action === "stop"
              ? canStop
              : action === "continue-session"
                ? canContinue
                : canReassign)
          }
          onClose={() => setAction(undefined)}
          onScheduled={(updated) => {
            setAction(undefined);
            if (action === "stop") onStopped(updated);
            else onScheduled(updated);
          }}
        />
      )}
    </section>
  );
}

function ExecutionActionDialog({
  item,
  action,
  roleChoices,
  disabled,
  onClose,
  onScheduled,
}: {
  item: TaskInboxItem;
  action: Action;
  roleChoices: { value: string; label: string }[];
  disabled: boolean;
  onClose: () => void;
  onScheduled: (item: TaskInboxItem) => void;
}) {
  const openingItem = useRef(item);
  const inFlight = useRef(false);
  const receipt = useRef<{ commandId: string; note: string }>(undefined);
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const reassign = action === "reassign-role";
  const stop = action === "stop";
  const changed =
    item.revision !== openingItem.current.revision || item.runId !== openingItem.current.runId;
  const submit = async () => {
    const value = stop ? "" : note.trim();
    if (disabled || changed || inFlight.current || readyDisabled) return;
    inFlight.current = true;
    setBusy(true);
    setError("");
    if (receipt.current?.note !== value) receipt.current = { commandId: uid(), note: value };
    try {
      onScheduled(
        await routedTaskInbox.action(openingItem.current, { action, ...receipt.current }),
      );
    } catch (reason) {
      setError(errorText(reason));
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  };
  const readyDisabled =
    !stop &&
    ((reassign
      ? !roleChoices.some((role) => role.value === note)
      : taskExecutionActions(item).needsInstruction && !note.trim()) ||
      new TextEncoder().encode(note.trim()).length > 16000);
  return (
    <Modal
      title={
        stop
          ? t("停止执行", "Stop execution")
          : reassign
            ? t("改派角色", "Reassign role")
            : t("继续原执行", "Continue original execution")
      }
      onClose={() => !busy && onClose()}
    >
      <p>
        {stop
          ? t(
              "停止当前执行，并取消该会话中排队的请求。",
              "Stop the current execution and cancel queued requests in this conversation.",
            )
          : reassign
            ? t(
                "同一任务会在原工作区开启新会话。原会话与交付保留在任务记录中，新角色会收到最近一次执行回执。",
                "The same task starts a new conversation in its current workspace. Its old conversation and deliveries stay in task history, and the new role receives the latest run receipt.",
              )
            : t(
                "沿用原会话、工作区和角色，创建一个新的执行轮次。此前的任务记录和交付仍可查看。",
                "Start another turn in the original conversation with the same workspace and role. Previous task history and deliveries stay available.",
              )}
      </p>
      {reassign ? (
        <Select
          label={t("接手角色", "New role")}
          options={roleChoices}
          value={note}
          onValueChange={setNote}
          disabled={busy || disabled || changed}
        />
      ) : (
        !stop && (
          <label className="inbox-field">
            {t("本轮要求", "Instructions for this turn")}
            <Textarea
              value={note}
              onChange={(event) => setNote(event.target.value)}
              rows={3}
              maxLength={16000}
              disabled={busy || disabled || changed}
            />
          </label>
        )
      )}
      {changed && (
        <p role="alert">
          {t(
            "任务已更新，请关闭后重新选择。",
            "This task changed. Close this dialog and reopen the action.",
          )}
        </p>
      )}
      {error && <p role="alert">{error}</p>}
      <div className="modal-actions">
        <Button type="button" className="secondary" onClick={onClose} disabled={busy}>
          {t("取消", "Cancel")}
        </Button>
        <Button
          type="button"
          className="primary"
          onClick={() => void submit()}
          loading={busy}
          disabled={busy || changed || disabled || readyDisabled}
        >
          {stop
            ? t("确认停止", "Confirm stop")
            : reassign
              ? t("确认改派", "Confirm reassignment")
              : t("确认继续", "Continue")}
        </Button>
      </div>
    </Modal>
  );
}
