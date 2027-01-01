import { Children, useEffect, useRef, useState, type ReactNode } from "react";
import { Button, Empty, MessageFeedback } from "@lumo/ui";
import {
  teamTaskCommentLimit,
  teamTaskCommentThreads,
  type CollaborationTask,
  type TeamTaskComment,
} from "@lumo/protocol/team-collaboration";
import { MessageSquare } from "lucide-react";
import { t, useLocale } from "../lib/i18n";
import {
  emptyTeamCommentDraft,
  TeamCommentComposer,
  type TeamCommentDraft,
} from "./TeamCommentComposer";
import { useTeamAction } from "./TeamCollaborationForm";
import { TeamChatFile } from "./TeamChatFile";
import { TeamMemberAvatar } from "./TeamMemberProfile";

export function TeamTaskComments({
  task,
  memberName,
  memberAvatar,
  hideHeading,
  children,
}: {
  task: CollaborationTask;
  memberName: (id: string) => string;
  memberAvatar: (id: string) => string | null | undefined;
  hideHeading?: boolean;
  children?: ReactNode;
}) {
  const locale = useLocale();
  const { busy, error, submit } = useTeamAction();
  const [drafts, setDrafts] = useState<Record<string, TeamCommentDraft>>({});
  const [replyIds, setReplyIds] = useState<Record<string, string>>({});
  const replyInput = useRef<HTMLTextAreaElement>(null);
  const replyButton = useRef<HTMLButtonElement>(null);
  const sending = useRef("");
  const list = useRef<HTMLDivElement>(null);
  const lastComment = useRef<HTMLLIElement>(null);
  const comments = task.comments ?? [];
  const byId = new Map(comments.map((comment) => [comment.id, comment]));
  const reply = byId.get(replyIds[task.id]);
  const threads = teamTaskCommentThreads(comments);

  useEffect(() => {
    if (list.current) list.current.scrollTop = 0;
  }, [task.id]);

  function updateDraft(key: string, update: (draft: TeamCommentDraft) => TeamCommentDraft) {
    setDrafts((previous) => ({
      ...previous,
      [key]: update(previous[key] ?? emptyTeamCommentDraft),
    }));
  }

  function closeReply() {
    setReplyIds((previous) => ({ ...previous, [task.id]: "" }));
    requestAnimationFrame(() => replyButton.current?.focus({ preventScroll: true }));
  }

  function composer(target?: TeamTaskComment) {
    const draftKey = JSON.stringify([task.id, target?.id ?? null]);
    const label = target
      ? t("回复 {0}", "Reply to {0}", memberName(target.author))
      : t("评论内容", "Comment");
    return (
      <TeamCommentComposer
        key={draftKey}
        draft={drafts[draftKey] ?? emptyTeamCommentDraft}
        onDraft={(update) => updateDraft(draftKey, update)}
        inputRef={target ? replyInput : undefined}
        label={label}
        placeholder={target ? label : t("写下对这项任务的反馈…", "Leave feedback on this task…")}
        sendLabel={target ? t("发送回复", "Post reply") : t("发送评论", "Post comment")}
        maxLength={teamTaskCommentLimit}
        busy={busy}
        sending={busy && sending.current === draftKey}
        onCancel={target ? closeReply : undefined}
        onSend={(text, images) => {
          sending.current = draftKey;
          const input = { taskId: task.id, text, ...(images.length ? { images } : {}) };
          void submit(
            target
              ? { action: "reply-comment", replyTo: target.id, ...input }
              : { action: "comment", ...input },
            () => {
              updateDraft(draftKey, () => emptyTeamCommentDraft);
              if (target) closeReply();
              else
                requestAnimationFrame(() => {
                  if (list.current?.dataset.commentTask === task.id)
                    lastComment.current?.scrollIntoView({ block: "nearest" });
                });
            },
          );
        }}
      />
    );
  }

  function entry(comment: TeamTaskComment) {
    const date = new Date(comment.at);
    const author = memberName(comment.author);
    const target = comment.replyTo && byId.get(comment.replyTo);
    return (
      <div className="team-task-comment-entry">
        <TeamMemberAvatar name={author} avatar={memberAvatar(comment.author)} />
        <div className="team-task-comment-copy">
          <div className="team-task-comment-meta">
            <strong>{author}</strong>
            {target && (
              <span className="team-task-comment-recipient">
                {t("回复 {0}", "replied to {0}", memberName(target.author))}
              </span>
            )}
            <time dateTime={date.toISOString()}>
              {date.toLocaleString(locale, { dateStyle: "medium", timeStyle: "short" })}
            </time>
          </div>
          {comment.text && <p>{comment.text}</p>}
          {!!comment.attachments?.length && (
            <div className="team-task-comment-images">
              {comment.attachments.map((info, file) => (
                <TeamChatFile
                  key={file}
                  info={info}
                  file={file}
                  teamId={task.teamId}
                  messageId={comment.id}
                  taskId={task.id}
                />
              ))}
            </div>
          )}
          <Button
            className="plain team-task-comment-reply"
            type="button"
            disabled={busy}
            aria-label={t("回复 {0} 的评论", "Reply to comment by {0}", author)}
            onClick={(event) => {
              replyButton.current = event.currentTarget;
              setReplyIds((previous) => ({ ...previous, [task.id]: comment.id }));
              requestAnimationFrame(() => replyInput.current?.focus());
            }}
          >
            {t("回复", "Reply")}
          </Button>
        </div>
      </div>
    );
  }

  return (
    <section key={task.id} className="team-task-comment-section">
      {!hideHeading && <h3>{t("任务评论", "Task comments")}</h3>}
      <div className="team-task-comment-list" ref={list} data-comment-task={task.id}>
        {!!threads.length && (
          <ul className="team-task-comments">
            {threads.map(({ comment, replies }, index) => (
              <li key={comment.id} ref={index === threads.length - 1 ? lastComment : undefined}>
                {entry(comment)}
                {!!replies.length && (
                  <ul className="team-task-comment-replies" aria-label={t("回复", "Replies")}>
                    {replies.map((item) => (
                      <li key={item.id}>{entry(item)}</li>
                    ))}
                  </ul>
                )}
                {reply && (reply.id === comment.id || replies.includes(reply)) && (
                  <div className="team-task-inline-reply">{composer(reply)}</div>
                )}
              </li>
            ))}
          </ul>
        )}
        {!threads.length && !Children.toArray(children).length && (
          <Empty
            className="team-task-empty"
            size="compact"
            image={<MessageSquare strokeWidth={1.5} />}
            title={t("暂无评论", "No comments yet")}
            description={t(
              "在下方留下反馈、问题或补充说明。",
              "Leave feedback, a question or additional details below.",
            )}
          />
        )}
        {children}
      </div>
      <div className="team-task-comment-dock">
        <MessageFeedback>{error}</MessageFeedback>
        {composer()}
      </div>
    </section>
  );
}
