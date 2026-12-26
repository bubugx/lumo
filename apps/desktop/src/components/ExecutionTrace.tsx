import { t as translate, useLocale } from "../lib/i18n";
import { useConversationSource } from "../lib/conversation-source";
import { Button as UiButton } from "@lumo/ui";
import { readTranscriptBlock } from "../lib/transcript-text";
import { memo, useState, useEffect, useMemo } from "react";
import {
  BookOpen,
  Check,
  ChevronRight,
  CircleAlert,
  Images,
  ListChecks,
  Loader2,
  Minimize2,
  PencilLine,
  Search,
  Sparkles,
  Terminal,
  Zap,
} from "lucide-react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { MarkdownCodeBlock } from "./MessageMarkdown";
import type { Message, ToolBlock } from "../lib/types";
import { agentHealthLabel } from "../lib/agent-health";
import { stoppedPendingRecord } from "@lumo/protocol/message-text";
import { ToolImage, toolImagePath } from "./ToolImage";
import {
  activityDetails,
  activityFailed,
  activityLabel,
  activityRunning,
  isToolActivity,
} from "../lib/activity";
const markdownComponents = { pre: MarkdownCodeBlock };

export const ExecutionTrace = memo(
  function ExecutionTrace({
    blocks,
    message,
    active = true,
    sessionId,
  }: {
    blocks: ToolBlock[];
    message: Message;
    active?: boolean;
    sessionId: string;
  }) {
    useLocale();
    const stopped = stoppedPendingRecord(message);
    const working = active && !stopped && ["thinking", "approval"].includes(message.status || "");
    const [open, setOpen] = useState(false);
    const visible = blocks.filter(
      (b) =>
        b.type === "text" || activityLabel(b).kind !== "thought" || activityDetails(b).length > 0,
    );
    const calls = visible.filter(isToolActivity).length;
    const duration = Math.max(
      1,
      Math.round(((message.finishedAt || Date.now()) - message.time) / 1000),
    );
    const runFailed = message.status === "error";
    const failed = stopped || runFailed || visible.some(activityFailed);
    const current = visible.filter((b) => b.type !== "text").at(-1);
    const currentLabel = current ? activityLabel(current) : undefined;
    const label = stopped
      ? translate("执行记录", "Execution Trace")
      : working
        ? message.status === "approval"
          ? translate("等待你的确认", "Wait for your confirmation.")
          : agentHealthLabel(message) || translate("正在工作", "Working")
        : message.status === "cancelled"
          ? translate("已停止", "Stopped")
          : runFailed
            ? translate("执行失败", "Execution Failed")
            : failed
              ? translate("执行记录", "Execution Trace")
              : translate("已完成", "Done");
    const health = working || stopped ? message.agentHealth : undefined;
    if (!visible.length && !health) return null;
    return (
      <div className={`execution-summary ${working ? "working" : ""}`} data-share-exclude>
        <UiButton
          type="button"
          className="process-toggle"
          aria-expanded={open}
          onClick={() => setOpen((v) => !v)}
        >
          {working ? (
            <Loader2 size={13} className="spin" />
          ) : failed ? (
            <CircleAlert size={13} />
          ) : (
            <Check size={13} />
          )}
          <span>
            {label}
            {calls > 0 && translate(" · {0} 项操作", " {0} operations", calls)}
            {!working && message.finishedAt && translate(" · {0} 秒", " {0} sec", duration)}
          </span>
          <ChevronRight size={12} className={open ? "rotated" : ""} />
        </UiButton>
        {working && !open && currentLabel && !agentHealthLabel(message) && (
          <span className="execution-current">
            {currentLabel.kind === "log"
              ? message.agentReadyAt
                ? translate("等待模型响应…", "Waiting for model response...")
                : translate("正在连接 Agent…", "AgentRunStatus Connecting Agent…")
              : [currentLabel.label, currentLabel.detail].filter(Boolean).join(" ")}
          </span>
        )}
        {open && (
          <div
            className="execution-details"
            aria-label={translate("执行过程", "Implementation process")}
          >
            {visible.map((b) =>
              b.type === "text" ? (
                <div className="markdown process-comment" key={b.id}>
                  <ReactMarkdown remarkPlugins={[remarkGfm]} components={markdownComponents}>
                    {b.text}
                  </ReactMarkdown>
                </div>
              ) : (
                <ExecutionItem
                  key={b.id}
                  block={b}
                  messageId={message.id}
                  sessionId={sessionId}
                  running={working && activityRunning(b)}
                />
              ),
            )}
          </div>
        )}
      </div>
    );
  },
  (before, after) =>
    before.active === after.active &&
    before.sessionId === after.sessionId &&
    before.message.status === after.message.status &&
    before.message.agentHealth === after.message.agentHealth &&
    before.message.agentConfiguration === after.message.agentConfiguration &&
    before.message.agentReadyAt === after.message.agentReadyAt &&
    before.message.time === after.message.time &&
    before.message.finishedAt === after.message.finishedAt &&
    before.blocks.length === after.blocks.length &&
    before.blocks.every((b, i) => b === after.blocks[i]),
);

const ExecutionItem = memo(function ExecutionItem({
  block,
  messageId,
  running,
  sessionId,
}: {
  block: ToolBlock & { truncated?: boolean; image?: boolean };
  messageId: string;
  running: boolean;
  sessionId: string;
}) {
  useLocale();
  const source = useConversationSource();
  const [open, setOpen] = useState(false);
  const [full, setFull] = useState<ToolBlock>();
  const [readError, setReadError] = useState("");
  useEffect(() => {
    let live = true;
    setFull(undefined);
    setReadError("");
    if (open && (block.textSource || (source && block.truncated)))
      void (source ? source.readBlock(messageId, block) : readTranscriptBlock(block))
        .then((value) => {
          if (live) setFull(value);
        })
        .catch((error) => {
          if (live) setReadError(String(error));
        });
    return () => {
      live = false;
    };
  }, [open, block, source?.readBlock, messageId]);
  const imagePath = toolImagePath(block);
  const { label, detail, kind } = activityLabel(block);
  const sections = useMemo(() => (open ? activityDetails(full || block) : []), [open, full, block]);
  const expandable =
    kind !== "compact" &&
    !!(block.text.trim() || block.textSource || (source && block.truncated) || kind === "plan");
  const failed = activityFailed(block);
  if (imagePath || block.image)
    return (
      <div className="execution-item image">
        <div className="execution-line">
          <Images size={14} />
          <span>{translate("已查看 1 张图像", "Execution trace has viewed 1 image.")}</span>
        </div>
        <ToolImage
          path={imagePath}
          sessionId={sessionId}
          messageId={messageId}
          blockId={block.id}
        />
      </div>
    );
  const Icon = {
    thought: Sparkles,
    log: Terminal,
    compact: Minimize2,
    command: Terminal,
    read: BookOpen,
    search: Search,
    edit: PencilLine,
    tool: Zap,
    plan: ListChecks,
  }[kind];
  const summary = (
    <>
      {running ? (
        <Loader2 size={14} className="spin" />
      ) : failed ? (
        <CircleAlert size={14} />
      ) : (
        <Icon size={14} />
      )}
      <span className="execution-item-label">{label}</span>
      {detail && <span className="execution-item-detail">{detail}</span>}
      {failed && <span className="execution-item-state">{translate("失败", "Failure")}</span>}
      {expandable && <ChevronRight size={11} className="execution-chevron" />}
    </>
  );
  if (!expandable)
    return (
      <div className={`execution-item ${kind} ${failed ? "failed" : ""}`}>
        <div className="execution-line">{summary}</div>
      </div>
    );
  return (
    <details
      onToggle={(e) => setOpen(e.currentTarget.open)}
      className={`execution-item ${kind} ${failed ? "failed" : ""}`}
    >
      <summary title={[label, detail].filter(Boolean).join(" ")}>{summary}</summary>
      {open && (
        <div className="execution-output">
          {(block.textSource || (source && block.truncated)) && !full && (
            <p role="status">
              {readError || translate("正在读取完整执行记录…", "Execution trace is currently reading complete execution records…")}
            </p>
          )}
          {sections.map((s, i) => (
            <section key={i}>
              <div className="execution-output-label">{s.label}</div>
              {kind === "thought" ? (
                <div className="markdown">
                  <ReactMarkdown remarkPlugins={[remarkGfm]} components={markdownComponents}>
                    {s.text}
                  </ReactMarkdown>
                </div>
              ) : (
                <MarkdownCodeBlock>{s.text}</MarkdownCodeBlock>
              )}
            </section>
          ))}
        </div>
      )}
    </details>
  );
});
