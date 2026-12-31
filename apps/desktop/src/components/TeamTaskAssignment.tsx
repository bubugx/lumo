import { useRef, useState, type FormEvent } from "react";
import { Button, MessageFeedback } from "@lumo/ui";
import { MoreHorizontal } from "lucide-react";
import {
  collaborationAssignmentActions,
  type CollaborationState,
  type CollaborationTask,
} from "@lumo/protocol/team-collaboration";
import { t } from "../lib/i18n";
import { teamsWithAccess } from "../lib/team-collaboration";
import { Modal } from "./Modal";
import { Menu } from "./Select";
import { Options, useTeamAction } from "./TeamCollaborationForm";

export type AssignmentAction = "assign" | "withdraw" | "delete-task";

function assignmentLabel(action: AssignmentAction, assigned: boolean) {
  if (action === "assign")
    return assigned ? t("转派任务", "Reassign task") : t("分派任务", "Assign task");
  return action === "withdraw"
    ? t("撤回分派", "Withdraw assignment")
    : t("删除任务", "Delete task");
}

function assignmentOptions(task: CollaborationTask, snapshot: CollaborationState) {
  const children = snapshot.tasks.filter(
    (entry) => entry.parentId === task.id && entry.teamId === task.teamId,
  );
  return collaborationAssignmentActions(
    task,
    snapshot.memberId,
    !!children.length,
    children.some(({ stage }) => stage !== "done"),
  );
}

export function teamAssignmentMenu(
  task: CollaborationTask,
  snapshot: CollaborationState,
  open: (action: AssignmentAction) => void,
) {
  const options = assignmentOptions(task, snapshot);
  const row = (action: AssignmentAction) => ({
    label: assignmentLabel(action, !!task.assignee),
    onSelect: () => open(action),
    danger: action === "delete-task",
  });
  return [
    ...(options.assign ? [row("assign")] : []),
    ...(options.withdraw ? [row("withdraw")] : []),
    ...(options.delete ? [row("delete-task")] : []),
  ];
}

export function TeamTaskAssignmentMenu({
  task,
  snapshot,
  open,
  inDetail,
}: {
  task: CollaborationTask;
  snapshot: CollaborationState;
  open: (action: AssignmentAction) => void;
  inDetail?: boolean;
}) {
  const trigger = useRef<HTMLButtonElement>(null);
  const items = teamAssignmentMenu(task, snapshot, (action) => {
    trigger.current?.focus({ preventScroll: true });
    open(action);
  });
  if (!items.length) return null;
  const label = inDetail
    ? t("任务操作", "Task actions")
    : t("管理任务：{0}", "Manage task: {0}", task.title);
  return (
    <Menu
      label={label}
      items={items}
      trigger={
        <Button
          ref={trigger}
          className={inDetail ? "secondary" : "plain team-flow-action-button"}
          aria-label={label}
          title={label}
        >
          <MoreHorizontal size={16} aria-hidden="true" />
          {inDetail && label}
        </Button>
      }
    />
  );
}

export function TeamTaskAssignmentDialog({
  task,
  snapshot,
  action,
  onClose,
  onComplete,
}: {
  task: CollaborationTask;
  snapshot: CollaborationState;
  action: AssignmentAction;
  onClose: () => void;
  onComplete?: () => void;
}) {
  const [revision] = useState(task.revision);
  const [target, setTarget] = useState("");
  const { busy, error, submit } = useTeamAction();
  const team = teamsWithAccess(snapshot).find(({ id }) => id === task.teamId);
  const eligible =
    team?.members.filter(({ id, accessDisabled }) => !accessDisabled && id !== task.assignee) ?? [];
  const capabilities = assignmentOptions(task, snapshot);
  const changed = task.revision !== revision;
  const allowed =
    !!team &&
    !changed &&
    (action === "assign"
      ? capabilities.assign && eligible.some(({ id }) => id === target)
      : action === "withdraw"
        ? capabilities.withdraw
        : capabilities.delete);
  const title = assignmentLabel(action, !!task.assignee);
  const confirm =
    action === "assign"
      ? title
      : action === "withdraw"
        ? t("确认撤回", "Confirm withdrawal")
        : t("确认删除", "Confirm deletion");
  function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || !allowed) return;
    const ref = { taskId: task.id, revision };
    void submit(
      action === "assign"
        ? { action, assignee: target, ...ref }
        : action === "withdraw"
          ? { action, ...ref }
          : { action, teamId: task.teamId, ...ref },
      () => {
        onComplete?.();
        onClose();
      },
    );
  }

  return (
    <Modal
      title={title}
      className="team-collaboration-modal"
      onClose={() => {
        if (!busy) onClose();
      }}
    >
      <form onSubmit={save}>
        <strong>{task.title}</strong>
        {action === "assign" && (
          <Options
            name="assignee"
            label={t("执行人", "Assignee")}
            options={[
              { value: "", label: t("选择成员", "Choose a member") },
              ...eligible.map(({ id, name }) => ({ value: id, label: name })),
            ]}
            onChange={setTarget}
          />
        )}
        {action === "assign" && !!task.assignee && (
          <p>
            {t(
              "原执行人的分派将被撤回，新的执行人需要接收任务。",
              "The previous assignment will be withdrawn. The new assignee will receive the task.",
            )}
          </p>
        )}
        {action === "withdraw" && (
          <p>
            {t(
              "任务将回到未分派状态。原执行人同步后会移除这项分派。",
              "The task will become unassigned. The previous assignee will lose the assignment after syncing.",
            )}
          </p>
        )}
        {action === "delete-task" && (
          <p>
            {t(
              "任务及其分派将从团队移除。已生成的文件和执行会话仍保存在原节点。",
              "The task and its assignment will be removed from the team. Existing files and execution conversations stay on their original computer.",
            )}
          </p>
        )}
        <MessageFeedback>
          {error ||
            (changed
              ? t("任务已更新，请重新打开操作。", "The task has changed. Reopen this action.")
              : undefined)}
        </MessageFeedback>
        <div className="modal-actions">
          <Button type="button" disabled={busy} onClick={onClose}>
            {t("取消", "Cancel")}
          </Button>
          <Button
            type="submit"
            className={action === "delete-task" ? "danger" : "primary"}
            disabled={!allowed}
            loading={busy}
          >
            {confirm}
          </Button>
        </div>
      </form>
    </Modal>
  );
}
