import { useState, type FormEvent } from "react";
import { Button, Checkbox, MessageFeedback } from "@lumo/ui";
import { teamChatTextLimit } from "@lumo/protocol/team-chat";
import type { CollaborationTask } from "@lumo/protocol/team-collaboration";
import { MessageCirclePlus } from "lucide-react";
import { useTeamComputer } from "../lib/computer-teams";
import { t } from "../lib/i18n";
import { openTeamChat } from "../lib/team-collaboration";
import { Modal } from "./Modal";
import { Field, read, useTeamAction } from "./TeamCollaborationForm";

const discussionTitleLimit = 200;

export function canBlockTaskDiscussion(task: CollaborationTask, memberId: string) {
  return task.stage !== "done" && [task.assignee, task.assigner, task.reviewer].includes(memberId);
}

export function TeamTaskDiscussionButton({
  task,
  teamName,
  memberId,
  disabled,
}: {
  task: CollaborationTask;
  teamName: string;
  memberId: string;
  disabled?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const label = t("发起讨论", "Start discussion");
  return (
    <>
      <Button
        className="primary team-task-start-discussion"
        disabled={disabled}
        onClick={() => setOpen(true)}
      >
        <MessageCirclePlus size={16} aria-hidden="true" /> {label}
      </Button>
      {open && (
        <TeamTaskDiscussionDialog
          task={task}
          teamName={teamName}
          canBlock={canBlockTaskDiscussion(task, memberId)}
          label={label}
          onClose={() => setOpen(false)}
        />
      )}
    </>
  );
}

function TeamTaskDiscussionDialog({
  task,
  teamName,
  canBlock,
  label,
  onClose,
}: {
  task: CollaborationTask;
  teamName: string;
  canBlock: boolean;
  label: string;
  onClose: () => void;
}) {
  const deviceId = useTeamComputer();
  const { busy, error, submit } = useTeamAction();

  function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const value = read(event.currentTarget);
    void submit(
      {
        action: "discuss-in-chat",
        taskId: task.id,
        title: value("title"),
        text: value("text"),
        blocking: canBlock && value("blocking") === "on",
      },
      ({ result }) => {
        onClose();
        openTeamChat(task.teamId, deviceId, result.messageId);
      },
    );
  }

  return (
    <Modal title={label} className="team-collaboration-modal" onClose={() => !busy && onClose()}>
      <form onSubmit={save}>
        <p className="team-discussion-destination">
          {t(
            "发布到「{0}」群聊，团队成员可见。",
            "Posts to the {0} chat, where all team members can see it.",
            teamName,
          )}
        </p>
        <Field
          name="title"
          label={t("讨论主题", "Subject")}
          initial={task.title}
          max={discussionTitleLimit}
        />
        <Field
          name="text"
          label={t("讨论内容（选填）", "Message (optional)")}
          multiline
          required={false}
          max={teamChatTextLimit - discussionTitleLimit - 2}
        />
        {canBlock && (
          <label className="team-discussion-blocking">
            <Checkbox name="blocking" />
            <span>{t("阻塞交付", "Blocks delivery")}</span>
          </label>
        )}
        <MessageFeedback>{error}</MessageFeedback>
        <div className="modal-actions">
          <Button type="button" disabled={busy} onClick={onClose}>
            {t("取消", "Cancel")}
          </Button>
          <Button type="submit" className="primary" loading={busy}>
            {label}
          </Button>
        </div>
      </form>
    </Modal>
  );
}
