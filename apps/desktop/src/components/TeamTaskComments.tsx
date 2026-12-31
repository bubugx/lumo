import { useState, type ReactNode } from "react";
import { Button, MessageFeedback, Textarea } from "@lumo/ui";
import { teamTaskCommentLimit, type CollaborationTask } from "@lumo/protocol/team-collaboration";
import { t, useLocale } from "../lib/i18n";
import { useTeamAction } from "./TeamCollaborationForm";

export function TeamTaskComments({
  task,
  memberName,
  children,
}: {
  task: CollaborationTask;
  memberName: (id: string) => string;
  children?: ReactNode;
}) {
  const locale = useLocale();
  const { busy, error, submit } = useTeamAction();
  const [text, setText] = useState("");
  const trimmed = text.trim();
  return (
    <section className="team-task-section">
      <h3>{t("任务评论", "Task comments")}</h3>
      {children}
      {!!task.comments?.length && (
        <ul className="team-task-comments">
          {task.comments.map((comment) => {
            const date = new Date(comment.at);
            return (
              <li key={comment.id}>
                <div>
                  <strong>{memberName(comment.author)}</strong>
                  <time dateTime={date.toISOString()}>
                    {date.toLocaleString(locale, { dateStyle: "medium", timeStyle: "short" })}
                  </time>
                </div>
                <p>{comment.text}</p>
              </li>
            );
          })}
        </ul>
      )}
      <form
        className="team-task-comment-form"
        onSubmit={(event) => {
          event.preventDefault();
          if (!trimmed || busy) return;
          void submit({ action: "comment", taskId: task.id, text: trimmed }, () => setText(""));
        }}
      >
        <Textarea
          aria-label={t("评论内容", "Comment")}
          placeholder={t("写下对这项任务的反馈…", "Leave feedback on this task…")}
          value={text}
          onChange={(event) => setText(event.target.value)}
          maxLength={teamTaskCommentLimit}
          rows={2}
          readOnly={busy}
          required
        />
        <MessageFeedback>{error}</MessageFeedback>
        <Button className="secondary" type="submit" loading={busy} disabled={!trimmed}>
          {t("发送评论", "Post comment")}
        </Button>
      </form>
    </section>
  );
}
