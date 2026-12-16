import type { TaskInboxItem } from "@lumo/protocol/task-inbox";
import { taskInboxStage } from "@lumo/protocol/task-inbox";
import { Button, Empty } from "@lumo/ui";
import { Check, Clock3, FileText, MessageSquare } from "lucide-react";
import { useHub } from "../lib/store";
import { MessageMarkdown } from "./MessageMarkdown";
import { TaskCheckpoints } from "./TaskCheckpoints";
import { SessionDeliveries } from "./SessionDeliveries";
import { MessageArtifacts } from "./MessageArtifacts";
import { visibleAssistantText } from "@lumo/protocol/message-text";
import { computerReference } from "../lib/computer-identity";
import { ComputerTaskReview } from "./ComputerTaskDetails";
import type { ComponentProps } from "react";

export function TaskInboxReview(props: ComponentProps<typeof LocalTaskInboxReview>) {
  return computerReference(props.item.id) ? (
    <ComputerTaskReview {...props} />
  ) : (
    <LocalTaskInboxReview {...props} />
  );
}

function LocalTaskInboxReview({
  item,
  busy,
  reworkUnavailable = "",
  onAccept,
  onRework,
  onSession,
}: {
  item: TaskInboxItem;
  busy: boolean;
  reworkUnavailable?: string;
  onAccept: () => void;
  onRework: () => void;
  onSession: () => void;
}) {
  const session = useHub((hub) => hub.sessions.find((entry) => entry.id === item.sessionId));
  const stage = taskInboxStage(item);
  const messages =
    session?.messages.filter(
      (message) => message.role === "assistant" && (!item.runId || message.runId === item.runId),
    ) || [];
  const latest = [...messages]
    .reverse()
    .find((message) => message.blocks.some((block) => block.type === "text" && block.text.trim()));
  const text =
    latest?.blocks
      .filter((block) => block.type === "text")
      .map((block) => block.text)
      .join("\n\n") || "";
  const ready = stage === "review" || stage === "done";
  return (
    <div className="inbox-review-content">
      {!ready ? (
        <Empty
          size="compact"
          image={<FileText />}
          title="交付尚未生成"
          description={
            stage === "running"
              ? "执行结束后，结果、产出与验证记录会显示在这里。"
              : "任务开始执行后，可在这里检查交付。"
          }
        />
      ) : (
        <>
          {item.management?.workspace?.status === "released" && (
            <p className="inbox-muted" role="status">
              执行现场已释放，结果摘要与持久成果仍保留。查看原路径中的文件和差异前，请在任务更多操作中恢复工作区。
            </p>
          )}
          <div className="inbox-review-status">
            {stage === "done" ? <Check size={15} /> : <Clock3 size={15} />}
            <span>{stage === "done" ? "交付已通过审核" : "本轮执行已结束，等待你审核"}</span>
          </div>
          {item.recordedStage ? (
            <section>
              <h3>登记的交付</h3>
              <p className="inbox-readonly">{item.recordedEvidence}</p>
              <small className="inbox-muted">此任务为手动登记的交付。</small>
            </section>
          ) : (
            <>
              <section>
                <h3>结果摘要</h3>
                {text ? (
                  <MessageMarkdown text={visibleAssistantText(text)} />
                ) : (
                  <p className="inbox-muted">
                    {session
                      ? "本轮没有文字摘要，可查看执行会话与交付文件。"
                      : "关联会话暂不可用，任务和审核记录已保留。"}
                  </p>
                )}
              </section>
              {session && <SessionDeliveries session={session} />}
              {messages
                .filter((message) => !message.segmentClosed)
                .map((message) => (
                  <MessageArtifacts key={message.id} message={message} sessionId={session!.id} />
                ))}
              {item.sessionId && item.runId && (
                <section className="inbox-review-checkpoints">
                  <h3>文件与差异</h3>
                  <TaskCheckpoints sessionId={item.sessionId} runId={item.runId} />
                </section>
              )}
            </>
          )}
        </>
      )}
      {!!item.reviews?.length && (
        <section className="inbox-review-history">
          <h3>审核记录</h3>
          {item.reviews.map((review) => (
            <article key={review.id}>
              <div>
                <strong>
                  {review.verdict === "accept"
                    ? "通过审核"
                    : review.verdict === "rework"
                      ? "要求修改"
                      : "登记交付"}
                </strong>
                <time>{new Date(review.at).toLocaleString("zh-CN")}</time>
              </div>
              <p>{review.note || "交付已确认。"}</p>
            </article>
          ))}
        </section>
      )}
      <footer className="inbox-review-actions">
        {item.sessionId && (
          <Button className="secondary" onClick={onSession}>
            <MessageSquare size={14} />
            查看执行会话
          </Button>
        )}
        {stage === "review" && (
          <>
            <Button
              className="secondary"
              disabled={
                busy ||
                !!reworkUnavailable ||
                !item.executionLinked ||
                !item.sessionId ||
                !item.runId
              }
              onClick={onRework}
            >
              提出修改
            </Button>
            <Button className="primary" disabled={busy} onClick={onAccept}>
              <Check size={14} />
              通过审核
            </Button>
          </>
        )}
      </footer>
      {stage === "review" && reworkUnavailable && (
        <p className="inbox-muted" role="status">
          {reworkUnavailable}
        </p>
      )}
    </div>
  );
}
