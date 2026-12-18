import { useConversationSource } from "../lib/conversation-source";
import { readTranscriptBlock } from "../lib/transcript-text";
import { Empty, MessageFeedback, SearchInput } from "@lumo/ui";
import {
  BookOpen,
  ChevronRight,
  CircleAlert,
  Images,
  ListChecks,
  LoaderCircle,
  PencilLine,
  Search,
  Terminal,
  Zap,
} from "lucide-react";
import { memo, useEffect, useMemo, useRef, useState } from "react";
import { useHub } from "../lib/store";
import { useToolRequest } from "../lib/tool-navigation";
import {
  activityDetails,
  activityFailed,
  activityLabel,
  activityRunning,
  isToolActivity,
  isTerminalActivity,
} from "../lib/activity";
import { ToolImage, toolImagePath } from "./ToolImage";
import type { Message, ToolBlock } from "../lib/types";
import "../tool-workbench.less";
export function ToolHistory({
  terminalOnly = false,
  sessionId,
}: {
  terminalOnly?: boolean;
  sessionId?: string;
}) {
  const source = useConversationSource();
  const active = useHub((s) => sessionId || s.activeSession),
    localSession = useHub((s) => s.sessions.find((t) => t.id === (sessionId || s.activeSession)));
  const session = source?.session || localSession;
  const request = useToolRequest();
  const [query, setQuery] = useState("");
  useEffect(() => {
    if (request.sessionId === active && request.blockId) setQuery("");
  }, [active, request.sessionId, request.blockId, request.revision]);
  const tools = useMemo(
    () =>
      session?.messages.flatMap((message) =>
        message.blocks
          .filter((b) => isToolActivity(b) && (!terminalOnly || isTerminalActivity(b)))
          .map((block) => ({ message, block })),
      ) || [],
    [session?.messages, terminalOnly],
  );
  const filtered = tools.filter(({ block }) => {
    const { label, detail } = activityLabel(block);
    return (label + " " + detail).toLocaleLowerCase().includes(query.trim().toLocaleLowerCase());
  });
  return (
    <div className="tool-history" aria-label={terminalOnly ? "终端执行历史" : "工具执行历史"}>
      <header className="tool-history-toolbar">
        <div>
          <strong>{terminalOnly ? "终端记录" : "执行记录"}</strong>
          <span>{tools.length} 项操作</span>
        </div>
        <SearchInput
          aria-label="搜索执行记录"
          placeholder="搜索操作或命令…"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
      </header>
      <div className="tool-history-list">
        {!filtered.length && (
          <Empty
            image={query ? <Search /> : <Terminal />}
            size="compact"
            title={query ? "没有匹配的执行记录" : `暂无${terminalOnly ? "终端" : "工具"}执行记录`}
            description={
              query ? "试试其他操作名称或关键词。" : "Agent 的工具操作和执行结果会显示在这里。"
            }
          />
        )}
        {filtered.map(({ message, block }) => (
          <HistoryItem
            key={message.id + "/" + block.id}
            messageId={message.id}
            messageStatus={message.status}
            block={block}
            sessionId={active}
            selected={
              request.sessionId === active &&
              request.messageId === message.id &&
              request.blockId === block.id
            }
            revision={request.revision}
          />
        ))}
      </div>
    </div>
  );
}
const HistoryItem = memo(function HistoryItem({
  messageId,
  messageStatus,
  block,
  sessionId,
  selected,
  revision,
}: {
  messageId: string;
  messageStatus: Message["status"];
  block: ToolBlock & { truncated?: boolean };
  sessionId: string;
  selected: boolean;
  revision: number;
}) {
  const [open, setOpen] = useState(false),
    ref = useRef<HTMLDetailsElement>(null);
  useEffect(() => {
    if (selected) {
      setOpen(true);
      ref.current?.scrollIntoView({ block: "center" });
      ref.current?.focus({ preventScroll: true });
    }
  }, [selected, revision]);
  const source = useConversationSource();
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
  const { label, detail, kind } = activityLabel(block);
  const failed = activityFailed(block),
    running = ["thinking", "approval"].includes(messageStatus || "") && activityRunning(block);
  const Icon = toolImagePath(block)
    ? Images
    : { read: BookOpen, search: Search, edit: PencilLine, tool: Zap, plan: ListChecks }[
        kind as "read" | "search" | "edit" | "tool" | "plan"
      ] || Terminal;
  const state = failed
    ? "失败"
    : running
      ? "执行中"
      : block.status === "completed"
        ? "已完成"
        : messageStatus === "cancelled"
          ? "已停止"
          : "已记录";
  const stateKind = failed
    ? "failed"
    : running
      ? "running"
      : block.status === "completed"
        ? "completed"
        : "neutral";
  const sections = open ? activityDetails(full || block) : [];
  return (
    <details
      ref={ref}
      open={open}
      onToggle={(e) => setOpen(e.currentTarget.open)}
      tabIndex={-1}
      data-tool-id={block.id}
      data-message-id={messageId}
      className={`history-item ${selected ? "selected" : ""} ${failed ? "failed" : running ? "running" : ""}`}
    >
      <summary title={[label, detail].filter(Boolean).join(" ")}>
        <ChevronRight size={12} className="history-chevron" aria-hidden="true" />
        <span className="history-kind">
          {running ? (
            <LoaderCircle size={15} className="spin" />
          ) : failed ? (
            <CircleAlert size={15} />
          ) : (
            <Icon size={15} />
          )}
        </span>
        <strong>{toolImagePath(block) ? "已查看 1 张图像" : label}</strong>
        {!toolImagePath(block) && <span className="history-detail">{detail}</span>}
        <span className={`history-state ${stateKind}`} role="img" aria-label={state} title={state}>
          <i aria-hidden="true" />
        </span>
      </summary>
      {open && block.textSource && !full && (
        <>
          <MessageFeedback>{readError}</MessageFeedback>
          <p role="status">
            {readError ? "暂时无法读取完整记录，请重新展开重试。" : "正在读取完整执行记录…"}
          </p>
        </>
      )}
      {open &&
        (toolImagePath(block) ? (
          <ToolImage
            path={toolImagePath(block)}
            sessionId={sessionId}
            messageId={messageId}
            blockId={block.id}
          />
        ) : sections.length ? (
          sections.map((s, i) => (
            <section key={i}>
              <small>{s.label}</small>
              <pre>{s.text}</pre>
            </section>
          ))
        ) : (
          <p>工具尚未返回详细输出</p>
        ))}
    </details>
  );
});
