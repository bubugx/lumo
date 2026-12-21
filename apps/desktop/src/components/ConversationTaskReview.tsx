import { Button, Input } from "@lumo/ui";
import { taskInboxStage, type TaskInboxItem } from "@lumo/protocol/task-inbox";
import { CircleCheck, ListChecks } from "lucide-react";
import { useId, useRef, useState } from "react";
import { errorText, uid } from "../lib/bridge";
import { routedTaskInbox } from "../lib/computer-tasks";

type ReviewAction = "accept" | "rework";

export function ConversationTaskReview({
  item,
  disabled,
}: {
  item: TaskInboxItem;
  disabled?: boolean;
}) {
  if (taskInboxStage(item) === "done")
    return (
      <p className="conversation-task-receipt" role="status">
        <CircleCheck size={14} aria-hidden="true" />
        任务已完成
      </p>
    );

  return <TaskReviewForm key={`${item.id}:${item.runId}`} item={item} disabled={disabled} />;
}

function TaskReviewForm({ item, disabled }: { item: TaskInboxItem; disabled?: boolean }) {
  const field = useId();
  const supplementButton = useRef<HTMLButtonElement>(null);
  const receipt = useRef<{ action: ReviewAction; note: string; revision: number; id: string }>(
    undefined,
  );
  const [editing, setEditing] = useState(false);
  const [note, setNote] = useState("");
  const [pending, setPending] = useState<ReviewAction>();
  const [error, setError] = useState("");
  const feedback = note.trim();
  const tooLong = new TextEncoder().encode(feedback).length > 16000;
  const blocked = disabled || !!pending;

  async function submit(action: ReviewAction) {
    if (blocked || (action === "rework" && (!feedback || tooLong))) return;
    const note = action === "rework" ? feedback : "";
    const previous = receipt.current;
    if (
      !previous ||
      previous.action !== action ||
      previous.note !== note ||
      previous.revision !== item.revision
    )
      receipt.current = { action, note, revision: item.revision, id: uid() };
    setPending(action);
    setError("");
    try {
      await routedTaskInbox.action(item, { action, note, commandId: receipt.current?.id });
    } catch (error) {
      setError(errorText(error));
    } finally {
      setPending(undefined);
    }
  }

  return (
    <section className="conversation-task-review" aria-label="确认任务完成">
      <form
        onSubmit={(event) => {
          event.preventDefault();
          if (editing) void submit("rework");
        }}
      >
        <div className="conversation-task-review-row">
          {editing ? (
            <Input
              type="text"
              aria-label="补充说明"
              value={note}
              maxLength={16000}
              autoFocus
              disabled={blocked}
              aria-invalid={tooLong || undefined}
              aria-describedby={tooLong ? field : undefined}
              placeholder="还需要调整什么？"
              onChange={(event) => setNote(event.target.value)}
            />
          ) : (
            <span className="conversation-task-review-status" title={item.title}>
              <ListChecks size={15} aria-hidden="true" />
              任务待确认
            </span>
          )}
          <div className="conversation-task-review-actions">
            {editing ? (
              <>
                <Button
                  className="secondary"
                  type="button"
                  disabled={!!pending}
                  onClick={() => {
                    setEditing(false);
                    setError("");
                    requestAnimationFrame(() => supplementButton.current?.focus());
                  }}
                >
                  取消
                </Button>
                <Button
                  className="primary"
                  type="submit"
                  disabled={blocked || !feedback || tooLong}
                  loading={pending === "rework"}
                >
                  提交并继续
                </Button>
              </>
            ) : (
              <>
                <Button
                  ref={supplementButton}
                  className="secondary"
                  type="button"
                  disabled={blocked}
                  onClick={() => {
                    setError("");
                    setEditing(true);
                  }}
                >
                  补充说明
                </Button>
                <Button
                  className="primary"
                  type="button"
                  disabled={blocked}
                  loading={pending === "accept"}
                  onClick={() => void submit("accept")}
                >
                  确认完成
                </Button>
              </>
            )}
          </div>
        </div>
        {editing && tooLong && (
          <p id={field} className="conversation-task-review-error" role="alert">
            补充说明过长，请缩短后提交。
          </p>
        )}
        {error && (
          <p className="conversation-task-review-error" role="alert">
            {error}
          </p>
        )}
      </form>
    </section>
  );
}
