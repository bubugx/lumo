import { t as translate, useLocale } from "../lib/i18n";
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
    <div
      className="tool-history"
      aria-label={
        terminalOnly
          ? translate("终端执行历史", "Terminal Execution History")
          : translate("工具执行历史", "Tool Execution History")
      }
    >
      <header className="tool-history-toolbar">
        <div>
          <strong>
            {terminalOnly
              ? translate("终端记录", "Terminal records")
              : translate("执行记录", "Execution Trace")}
          </strong>
          <span>
            {tools.length}
            {translate(" 项操作", " Item Operations")}
          </span>
        </div>
        <SearchInput
          aria-label={translate("搜索执行记录", "Search execution log")}
          placeholder={translate("搜索操作或命令…", "Search Operations or Commands...")}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
      </header>
      <div className="tool-history-list">
        {!filtered.length && (
          <Empty
            image={query ? <Search /> : <Terminal />}
            size="compact"
            title={
              query
                ? translate("没有匹配的执行记录", "No performance log matching")
                : translate(
                    "暂无{0}执行记录",
                    "Not available {0} executable",
                    terminalOnly ? translate("终端", "Terminal") : translate("工具", "Tool History"),
                  )
            }
            description={
              query
                ? translate("试试其他操作名称或关键词。", "ToolHistory · Try other operation names or keywords.")
                : translate(
                    "Agent 的工具操作和执行结果会显示在这里。",
                    "Agent tool operations and execution results will be displayed here.",
                  )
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
  useLocale();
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
    ? translate("失败", "Failure")
    : running
      ? translate("执行中", "Running")
      : block.status === "completed"
        ? translate("已完成", "Done")
        : messageStatus === "cancelled"
          ? translate("已停止", "Stopped")
          : translate("已记录", "Recorded");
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
        <strong>
          {toolImagePath(block) ? translate("已查看 1 张图像", "Execution trace has viewed 1 image.") : label}
        </strong>
        {!toolImagePath(block) && <span className="history-detail">{detail}</span>}
        <span className={`history-state ${stateKind}`} role="img" aria-label={state} title={state}>
          <i aria-hidden="true" />
        </span>
      </summary>
      {open && block.textSource && !full && (
        <>
          <MessageFeedback>{readError}</MessageFeedback>
          <p role="status">
            {readError
              ? translate(
                  "暂时无法读取完整记录，请重新展开重试。",
                  "Unable to read complete records. Please try expanding and retrying.",
                )
              : translate("正在读取完整执行记录…", "Execution trace is currently reading complete execution records…")}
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
          <p>
            {translate("工具尚未返回详细输出", "The tool has not returned the detailed output")}
          </p>
        ))}
    </details>
  );
});
