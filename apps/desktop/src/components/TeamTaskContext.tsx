import { refreshComputerTeam, teamCall, useTeamComputer } from "../lib/computer-teams";
import { useState, type FormEvent } from "react";
import { Button, confirmAction, MessageFeedback } from "@lumo/ui";
import { LockKeyhole } from "lucide-react";
import type {
  CollaborationContextGrant,
  CollaborationContextSource,
  CollaborationTask,
  CollaborationTeam,
} from "@lumo/protocol/team-collaboration";
import { errorText } from "../lib/bridge";
import { t } from "../lib/i18n";
import { refreshCollaboration } from "../lib/team-collaboration";
import { Modal } from "./Modal";
import { Select } from "./Select";
import { Field, Options } from "./TeamCollaborationForm";

export function TeamTaskContext({
  task,
  team,
  memberId,
  canShare,
}: {
  task: CollaborationTask;
  team: CollaborationTeam;
  memberId: string;
  canShare: boolean;
}) {
  const deviceId = useTeamComputer();
  const refresh = () =>
    (deviceId ? refreshComputerTeam(deviceId) : refreshCollaboration()).catch(() => {});
  const [sources, setSources] = useState<CollaborationContextSource[]>();
  const [sourceId, setSourceId] = useState("");
  const [content, setContent] = useState<{ title: string; text: string; id: string }>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const grants = task.contexts ?? [];
  const viewers = team.members.filter(
    (member) =>
      !member.accessDisabled &&
      member.id !== memberId &&
      [task.assigner, task.reviewer, task.createdBy].includes(member.id),
  );
  const source = sources?.find((source) => source.id === sourceId);
  const canGrant = canShare && viewers.length > 0;
  async function useAccess<T>(request: Record<string, unknown>, success: (result: T) => void) {
    setBusy(true);
    setError("");
    try {
      success(
        await teamCall<T>(deviceId, "team_collaboration_context_access", {
          request: { ...request, taskId: task.id },
        }),
      );
    } catch (error) {
      setError(errorText(error));
    } finally {
      setBusy(false);
    }
  }
  function loadSources() {
    void useAccess<{ sources: CollaborationContextSource[] }>(
      { action: "sources" },
      ({ sources }) => {
        setSources(sources);
        setSourceId(sources[0]?.id || "");
      },
    );
  }
  function grant(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!source) return;
    const form = new FormData(event.currentTarget);
    void useAccess(
      {
        action: "grant",
        reader: form.get("reader"),
        title: form.get("title"),
        hours: Number(form.get("hours")),
        sourceId: source.id,
        sourceRevision: source.revision,
      },
      () => {
        setSources(undefined);
        void refresh();
      },
    );
  }
  function revoke(grant: CollaborationContextGrant) {
    void confirmAction(t("撤销这条上下文的读取授权？", "Revoke access to this task context?")).then(
      (ok) => {
        if (ok)
          void useAccess({ action: "revoke", contextId: grant.id }, () => {
            void refresh();
          });
      },
    );
  }
  return (
    <section
      className="team-task-section"
      aria-label={t("设备上下文权限", "Device context access")}
    >
      <h3>{t("设备上下文权限", "Device context access")}</h3>
      <p className="team-collaboration-muted">
        {t(
          "任务笔记与交付依据默认仅在来源设备可见。获授权的成员可以按需读取指定记录。",
          "Task notes and delivery evidence are private to the source device by default. Named members can read approved records on demand.",
        )}
      </p>
      <MessageFeedback>{error}</MessageFeedback>
      {grants.length > 0 && (
        <ul className="team-member-list">
          {grants.map((grant) => {
            const expired = grant.expires <= Date.now();
            return (
              <li key={grant.id}>
                <LockKeyhole size={14} />
                <strong>{grant.title}</strong>
                <small>
                  {expired ? t("已过期", "Expired") : new Date(grant.expires).toLocaleString()}
                </small>
                {grant.reader === memberId && (
                  <Button
                    className="secondary"
                    disabled={busy || expired}
                    onClick={() =>
                      void useAccess<{ text: string }>(
                        { action: "read", contextId: grant.id },
                        ({ text }) => setContent({ title: grant.title, text, id: grant.id }),
                      )
                    }
                  >
                    {t("读取", "Read")}
                  </Button>
                )}
                {grant.source === memberId && (
                  <Button className="plain" disabled={busy} onClick={() => revoke(grant)}>
                    {t("撤销权限", "Revoke access")}
                  </Button>
                )}
              </li>
            );
          })}
        </ul>
      )}
      {canGrant && (
        <div>
          <Button className="secondary" loading={busy} onClick={loadSources}>
            {t("授权读取一条记录", "Grant access to a record")}
          </Button>
        </div>
      )}
      {sources && (
        <Modal
          title={t("授权读取任务上下文", "Grant access to task context")}
          className="team-collaboration-modal"
          onClose={() => {
            if (!busy) setSources(undefined);
          }}
        >
          {sources.length === 0 ? (
            <p>
              {t(
                "先在此任务的任务记录中添加笔记，或登记交付依据。",
                "Add a note to this task or record delivery evidence first.",
              )}
            </p>
          ) : (
            <form onSubmit={grant}>
              <div className="team-collaboration-field">
                <span>{t("本机任务记录", "Local task record")}</span>
                <Select
                  label={t("本机任务记录", "Local task record")}
                  value={sourceId}
                  onValueChange={setSourceId}
                  options={sources.map((source) => ({
                    value: source.id,
                    label:
                      source.id === "delivery"
                        ? t("交付依据", "Delivery evidence")
                        : source.text.slice(0, 65),
                  }))}
                />
              </div>
              {source && <pre className="team-context-preview">{source.text}</pre>}
              <Field name="title" label={t("对方看到的标题", "Title visible to the recipient")} />
              <Options
                name="reader"
                label={t("授权成员", "Authorized member")}
                options={viewers.map(({ id, name }) => ({ value: id, label: name }))}
              />
              <Options
                name="hours"
                label={t("有效期", "Expires after")}
                initial="24"
                options={[
                  { value: "1", label: t("1 小时", "1 hour") },
                  { value: "24", label: t("24 小时", "24 hours") },
                  { value: "168", label: t("7 天", "7 days") },
                ]}
              />
              <div className="modal-actions">
                <Button type="button" disabled={busy} onClick={() => setSources(undefined)}>
                  {t("取消", "Cancel")}
                </Button>
                <Button type="submit" className="primary" disabled={!source} loading={busy}>
                  {t("授权读取", "Grant access")}
                </Button>
              </div>
            </form>
          )}
        </Modal>
      )}
      {content && grants.some((grant) => grant.id === content.id && grant.expires > Date.now()) && (
        <Modal
          title={content.title}
          className="team-collaboration-modal"
          onClose={() => setContent(undefined)}
        >
          <pre className="team-context-preview">{content.text}</pre>
        </Modal>
      )}
    </section>
  );
}
