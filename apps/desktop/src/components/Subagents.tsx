import { t as translate } from "../lib/i18n";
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
    ? translate("{0} 个 · {1} 执行中", "{0} · {1} tasks are running.", agents.length, active.length)
    : agents.every((a) => a.state === "completed")
      ? translate("{0} 已完成", "{0} finished", agents.length)
      : translate(
          "{0} 个{1}",
          "{0} {1}",
          agents.length,
          failed
            ? translate(" · {0} 失败", " · {0} failed", failed)
            : unknown.length
              ? translate(" · {0} 状态未确认", " • {0} status not confirmed", unknown.length)
              : "",
        );
  return (
    <section className="execution-subagents" aria-label={translate("子智能体", "Sub-intelligent")}>
      <header>
        <span>{translate("子智能体", "Sub-intelligent")}</span>
      </header>
      <UiButton
        className="execution-resource subagents-trigger"
        aria-label={translate("查看子智能体：{0}", "View sub-intelligent: {0}", summary)}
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
    <section
      className="subagents-panel"
      aria-label={translate("子智能体执行情况", "Subagent activity")}
    >
      <header className="subagents-heading" ref={heading} tabIndex={-1}>
        {selectedAgent && (
          <UiButton
            className="icon-button"
            ref={backButton}
            aria-label={translate("返回子智能体列表", "Back to subagents")}
            onClick={() => setSelected(undefined)}
          >
            <ArrowLeft size={16} />
          </UiButton>
        )}
        <strong>
          {selectedAgent?.name || translate("子智能体 · {0}", "Subagents · {0}", agents.length)}
        </strong>
      </header>
      {selectedAgent ? (
        <SubagentDetails key={selectedAgent.id} agent={selectedAgent} />
      ) : (
        <div className="subagents-list" ref={list}>
          {!agents.length && (
            <p className="subagents-empty">
              {translate("当前会话没有子智能体执行记录。", "No subagent runs in this session.")}
            </p>
          )}
          {[
            { id: "active", label: translate("活跃", "Active"), items: active },
            { id: "finished", label: translate("已结束", "Finished"), items: ended },
            ...(unknown.length
              ? [
                  {
                    id: "unknown",
                    label: translate("状态未确认", "Status unconfirmed"),
                    items: unknown,
                  },
                ]
              : []),
          ].map(({ id, label, items }) => (
            <div className="subagents-group" key={id}>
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
                    <small>
                      {agent.task ||
                        translate(
                          "任务内容未由 Agent 提供",
                          "Task content has not been provided by the agent.",
                        )}
                    </small>
                  </span>
                  <span className={`subagent-state ${agent.state}`}>
                    <StateIcon state={agent.state} />
                    {subagentStateLabels[agent.state]}
                  </span>
                  <ChevronRight size={14} aria-hidden="true" />
                </UiButton>
              ))}
              {id === "active" && !items.length && (
                <p className="subagents-empty">
                  {translate("没有正在执行的子智能体", "No subagents are running")}
                </p>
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
      <h3>{translate("任务", "Task")}</h3>
      <p className="subagent-task">
        {detail.task ||
          translate("Agent 未提供任务内容。", "Subagents have not provided task content.")}
      </p>
      {loading && <p role="status">{translate("正在读取完整记录…", "Reading full record…")}</p>}
      {error && (
        <div role="alert">
          <p>
            {translate("完整记录读取失败：", "Could not read the full record: ")}
            {error}
          </p>
          <UiButton className="secondary" onClick={() => setRetry((n) => n + 1)}>
            {translate("重试", "Try again")}
          </UiButton>
        </div>
      )}
      <h3>{translate("执行结果", "Execution Results")}</h3>
      {detail.result ? (
        <MessageMarkdown text={detail.result} />
      ) : (
        <p className="subagents-empty">
          {agent.state === "running"
            ? translate(
                "正在执行，返回结果后会实时更新。",
                "Implementation is ongoing and will be updated in real time upon return.",
              )
            : agent.state === "unknown"
              ? translate(
                  "尚未收到明确的子智能体结束状态。",
                  "No clear end state for sub-intelligents has been received.",
                )
              : translate("Agent 未返回结果内容。", "Agent did not return the result content.")}
        </p>
      )}
    </div>
  );
}
