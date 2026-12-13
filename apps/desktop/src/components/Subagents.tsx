import { useEffect, useMemo, useRef, useState } from "react";
import { Button as UiButton } from "@lumo/ui";
import {
  ArrowLeft,
  Bot,
  Check,
  ChevronRight,
  CircleAlert,
  CircleHelp,
  Loader2,
  Square,
} from "lucide-react";
import { MessageMarkdown } from "./MessageMarkdown";
import { useHub } from "../lib/store";
import { openSubagents } from "../lib/tool-resources";
import {
  expandedSubagent,
  sessionSubagents,
  subagentStateLabels,
  type Subagent,
} from "../lib/subagents";
import { readTranscriptBlock } from "../lib/transcript-text";
import { errorText } from "../lib/bridge";
import type { Session } from "../lib/types";
import "../subagents.less";

function StateIcon({ state }: { state: Subagent["state"] }) {
  const Icon =
    state === "running"
      ? Loader2
      : state === "completed"
        ? Check
        : state === "error"
          ? CircleAlert
          : state === "unknown"
            ? CircleHelp
            : Square;
  return <Icon size={14} className={state === "running" ? "spin" : undefined} aria-hidden="true" />;
}

export function Subagents({ session }: { session?: Session }) {
  const agents = useMemo(() => sessionSubagents(session), [session?.messages]);
  const active = agents.filter((a) => a.state === "running");
  const unknown = agents.filter((a) => a.state === "unknown");
  const failed = agents.filter((a) => a.state === "error").length;
  if (!session || !agents.length) return null;
  const summary = active.length
    ? `${agents.length} 个 · ${active.length} 执行中`
    : agents.every((a) => a.state === "completed")
      ? `${agents.length} 已完成`
      : `${agents.length} 个${failed ? ` · ${failed} 失败` : unknown.length ? ` · ${unknown.length} 状态未确认` : ""}`;
  return (
    <section className="execution-subagents" aria-label="子智能体">
      <header>
        <span>子智能体</span>
      </header>
      <UiButton
        className="execution-resource subagents-trigger"
        aria-label={`查看子智能体：${summary}`}
        onClick={() => openSubagents(session.id)}
      >
        <Bot size={16} />
        <span>{summary}</span>
        <ChevronRight size={14} />
      </UiButton>
    </section>
  );
}

export function SubagentsPanel({ sessionId, visible }: { sessionId?: string; visible: boolean }) {
  const session = useHub((s) => s.sessions.find((item) => item.id === sessionId));
  const agents = useMemo(
    () => (visible ? sessionSubagents(session) : []),
    [visible, session?.messages],
  );
  const [selected, setSelected] = useState<string>();
  const backButton = useRef<HTMLButtonElement>(null);
  const heading = useRef<HTMLElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const lastSelected = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (!visible) return;
    if (selected) backButton.current?.focus();
    else {
      const row = [
        ...(list.current?.querySelectorAll<HTMLButtonElement>(".subagent-row") || []),
      ].find((row) => row.dataset.subagentId === lastSelected.current);
      (row || heading.current)?.focus();
    }
  }, [visible, selected]);
  const active = agents.filter((a) => a.state === "running");
  const ended = agents.filter((a) => a.state !== "running" && a.state !== "unknown");
  const unknown = agents.filter((a) => a.state === "unknown");
  const selectedAgent = agents.find((a) => a.id === selected);
  if (!visible) return null;
  return (
    <section className="subagents-panel" aria-label="子智能体执行情况">
      <header className="subagents-heading" ref={heading} tabIndex={-1}>
        {selectedAgent && (
          <UiButton
            className="icon-button"
            ref={backButton}
            aria-label="返回子智能体列表"
            onClick={() => setSelected(undefined)}
          >
            <ArrowLeft size={16} />
          </UiButton>
        )}
        <strong>{selectedAgent?.name || `子智能体 · ${agents.length}`}</strong>
      </header>
      {selectedAgent ? (
        <SubagentDetails key={selectedAgent.id} agent={selectedAgent} />
      ) : (
        <div className="subagents-list" ref={list}>
          {!agents.length && <p className="subagents-empty">当前会话没有子智能体执行记录。</p>}
          {[
            { label: "活跃", items: active },
            { label: "已结束", items: ended },
            ...(unknown.length ? [{ label: "状态未确认", items: unknown }] : []),
          ].map(({ label, items }) => (
            <div className="subagents-group" key={label}>
              <h3>
                {label} · {items.length}
              </h3>
              {items.map((agent) => (
                <UiButton
                  key={agent.id}
                  data-subagent-id={agent.id}
                  className="subagent-row"
                  onClick={() => {
                    lastSelected.current = agent.id;
                    setSelected(agent.id);
                  }}
                >
                  <Bot size={20} aria-hidden="true" />
                  <span className="subagent-row-copy">
                    <strong>{agent.name}</strong>
                    <small>{agent.task || "任务内容未由 Agent 提供"}</small>
                  </span>
                  <span className={`subagent-state ${agent.state}`}>
                    <StateIcon state={agent.state} />
                    {subagentStateLabels[agent.state]}
                  </span>
                  <ChevronRight size={14} aria-hidden="true" />
                </UiButton>
              ))}
              {label === "活跃" && !items.length && (
                <p className="subagents-empty">没有正在执行的子智能体</p>
              )}
            </div>
          ))}
        </div>
      )}
    </section>
  );
}

function SubagentDetails({ agent }: { agent: Subagent }) {
  const [expanded, setExpanded] = useState<Subagent>();
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    let live = true;
    setExpanded(undefined);
    setError("");
    const archived = agent.records.some((b) => b.textSource);
    setLoading(archived);
    if (archived)
      void Promise.all(agent.records.map(readTranscriptBlock))
        .then((blocks) => {
          if (live) {
            setExpanded(expandedSubagent(agent, blocks));
            setLoading(false);
          }
        })
        .catch((e) => {
          if (live) {
            setError(errorText(e));
            setLoading(false);
          }
        });
    return () => {
      live = false;
    };
  }, [agent, retry]);
  const detail = expanded || agent;
  return (
    <div className="subagent-detail">
      <div className="subagent-detail-meta">
        <span className={`subagent-state ${agent.state}`}>
          <StateIcon state={agent.state} />
          {subagentStateLabels[agent.state]}
        </span>
        {(detail.model || detail.reasoningEffort) && (
          <span>{[detail.model, detail.reasoningEffort].filter(Boolean).join(" · ")}</span>
        )}
      </div>
      <h3>任务</h3>
      <p className="subagent-task">{detail.task || "Agent 未提供任务内容。"}</p>
      {loading && <p role="status">正在读取完整记录…</p>}
      {error && (
        <div role="alert">
          <p>完整记录读取失败：{error}</p>
          <UiButton className="secondary" onClick={() => setRetry((n) => n + 1)}>
            重试
          </UiButton>
        </div>
      )}
      <h3>执行结果</h3>
      {detail.result ? (
        <MessageMarkdown text={detail.result} />
      ) : (
        <p className="subagents-empty">
          {agent.state === "running"
            ? "正在执行，返回结果后会实时更新。"
            : agent.state === "unknown"
              ? "尚未收到明确的子智能体结束状态。"
              : "Agent 未返回结果内容。"}
        </p>
      )}
    </div>
  );
}
