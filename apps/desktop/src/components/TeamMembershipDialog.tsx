import type { CollaborationProfile } from "@lumo/protocol/team-collaboration";
import { Button, MessageFeedback } from "@lumo/ui";
import type { FormEvent } from "react";
import { t } from "../lib/i18n";
import { Modal } from "./Modal";
import { Field, read, useTeamAction } from "./TeamCollaborationForm";
import "./TeamCollaboration.less";

export type TeamMembershipAction = "create-team" | "join";

export function TeamMembershipDialog({
  action,
  profile,
  onClose,
  onJoined,
}: {
  action: TeamMembershipAction;
  profile?: CollaborationProfile | null;
  onClose: () => void;
  onJoined?: (teamId: string) => void;
}) {
  const { busy, error, submit } = useTeamAction();
  const joining = action === "join";

  function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const value = read(event.currentTarget);
    const memberName = profile?.name ?? value("memberName");
    void submit(
      joining
        ? { action, code: value("code"), memberName }
        : { action, name: value("name"), memberName },
      ({ result }) => {
        onJoined?.(result.teamId);
        onClose();
      },
    );
  }

  return (
    <Modal
      title={joining ? t("加入团队", "Join team") : t("创建团队", "Create team")}
      className="team-collaboration-modal"
      onClose={() => {
        if (!busy) onClose();
      }}
    >
      <form onSubmit={save}>
        {joining ? (
          <Field name="code" label={t("邀请码", "Invitation code")} max={220} />
        ) : (
          <Field name="name" label={t("团队名称", "Team name")} max={80} />
        )}
        {profile ? (
          <p className="team-management-profile-help">
            {t("将使用你的团队身份「{0}」。", "You will use your team profile, {0}.", profile.name)}
          </p>
        ) : (
          <Field name="memberName" label={t("你的显示名称", "Your display name")} max={80} />
        )}
        <MessageFeedback>{error}</MessageFeedback>
        <div className="modal-actions">
          <Button type="button" disabled={busy} onClick={onClose}>
            {t("取消", "Cancel")}
          </Button>
          <Button type="submit" className="primary" loading={busy}>
            {joining ? t("加入", "Join") : t("创建", "Create")}
          </Button>
        </div>
      </form>
    </Modal>
  );
}
