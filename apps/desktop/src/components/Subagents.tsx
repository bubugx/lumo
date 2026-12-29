import { t as translate } from "../lib/i18n";
import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { Button as UiButton } from "@lumo/ui";
import {
  ArrowLeft,
  Bot,
  Check,
  ChevronDown,
  ChevronRight,
  CircleAlert,
  CircleHelp,
  Code2,
  Compass,
  FlaskConical,
  ListTodo,
  ListTree,
  Loader2,
  MessageSquareText,
  ShieldCheck,
  Square,
  Terminal,
} from "lucide-react";
import { AgentMark } from "./AgentMark";
import { MessageMarkdown } from "./MessageMarkdown";
import { useHub } from "../lib/store";
import { openSubagents } from "../lib/tool-resources";
import { useToolDock, type ToolTab } from "../lib/tool-dock";
import { expandedSubagent, subagentStateLabels, type Subagent } from "../lib/subagents";
import {
  useConversationSubagents,
  useNativeSubagentDetails,
  useWatchNativeSubagents,
} from "../lib/native-subagents";
import { readTranscriptBlock } from "../lib/transcript-text";
import { errorText } from "../lib/bridge";
import type { Session } from "../lib/types";
import "../subagents.less";

const roleIcons = {
  explore: {
    icon: Compass,
    label: ["探索", "Explorer"],
    roles: ["explore", "explorer", "research", "researcher"],
  },
  code: {
    icon: Code2,
    label: ["开发", "Developer"],
    roles: ["worker", "code", "coder", "developer", "implementer"],
  },
  review: {
    icon: ShieldCheck,
    label: ["审查", "Reviewer"],
    roles: ["review", "reviewer", "code-reviewer", "auditor"],
  },
  plan: { icon: ListTodo, label: ["规划", "Planner"], roles: ["plan", "planner", "architect"] },
  test: {
    icon: FlaskConical,
    label: ["测试", "Tester"],
    roles: ["test", "tester", "qa", "verifier"],
  },
} as const;

function avatarRole(agentRole = "") {
  const role = agentRole.toLowerCase().replace(/[_\s]+/g, "-");
  return ["agent", "default", "general-purpose"].includes(role) ? "" : role;
}

function avatarKind(role: string) {
  return (Object.keys(roleIcons) as (keyof typeof roleIcons)[]).find((kind) =>
    roleIcons[kind].roles.some((alias) => alias === role),
  );
}

function agentRoleLabel(role?: string) {
  const kind = avatarKind(avatarRole(role));
  const label = kind && roleIcons[kind].label;
  return label ? translate(label[0], label[1]) : role;
}

function SubagentAvatar({ agent, size }: { agent: Subagent; size: "small" | "regular" | "large" }) {
  const role = avatarRole(agent.agentRole);
  const kind = avatarKind(role);
  const Icon = kind && roleIcons[kind].icon;
  const provider = agent.nativeCodex ? "codex" : agent.owner?.agentId;
  const iconSize = size === "large" ? 21 : size === "regular" ? 17 : 14;
  return (
    <span className={`subagent-avatar ${size}`} data-role={kind} aria-hidden="true">
      {Icon ? (
        <Icon size={iconSize} />
      ) : role ? (
        <span className="subagent-monogram">{Array.from(role)[0].toLocaleUpperCase()}</span>
      ) : provider ? (
        <AgentMark agent={{ id: provider, name: provider }} size={iconSize} />
      ) : (
        <Bot size={iconSize} />
      )}
    </span>
  );
}

function SubagentAvatars({ agents }: { agents: Subagent[] }) {
  const byRole = new Map<string, Subagent>();
  for (const agent of agents) {
    const role = avatarRole(agent.agentRole);
    const key =
      avatarKind(role) || role || (agent.nativeCodex ? "codex" : agent.owner?.agentId) || "";
    if (!byRole.has(key)) byRole.set(key, agent);
    if (byRole.size === 3) break;
  }
  const visible = [...byRole.values()];
  if (visible.length < 3) {
    const first = new Set(visible);
    visible.push(...agents.filter((agent) => !first.has(agent)).slice(0, 3 - visible.length));
  }
  return (
    <span className="subagent-avatars" aria-hidden="true">
      {visible.map((agent) => (
        <SubagentAvatar key={agent.id} agent={agent} size="small" />
      ))}
      {agents.length > visible.length && (
        <span className="subagent-avatar small subagent-avatars-more">
          +{agents.length - visible.length}
        </span>
      )}
    </span>
  );
}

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
  const agents = useConversationSubagents(session);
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
    <section className="execution-subagents" aria-label={translate("子智能体", "Subagents")}>
      <header>
        <span>{translate("子智能体", "Subagents")}</span>
      </header>
      <UiButton
        className="execution-resource subagents-trigger"
        aria-label={translate("查看子智能体：{0}", "View subagents: {0}", summary)}
        onClick={() => openSubagents(session.id, agents)}
      >
        <SubagentAvatars agents={agents} />
        <span className="subagents-trigger-summary">{summary}</span>
        <ChevronRight size={14} aria-hidden="true" />
      </UiButton>
    </section>
  );
}

export function SubagentsButton({ sessionId }: { sessionId: string }) {
  const session = useHub((s) => s.sessions.find((item) => item.id === sessionId));
  useWatchNativeSubagents(session);
  const agents = useConversationSubagents(session);
  if (!agents.length) return null;
  const label = translate("查看子智能体（{0}）", "View subagents ({0})", agents.length);
  return (
    <UiButton
      className="icon-button"
      title={label}
      aria-label={label}
      onClick={() => openSubagents(sessionId, agents)}
    >
      <Bot size={17} />
    </UiButton>
  );
}

export function SubagentsPanel({ tab, visible }: { tab: ToolTab; visible: boolean }) {
  const session = useHub((s) => s.sessions.find((item) => item.id === tab.sessionId));
  const agents = useConversationSubagents(visible ? session : undefined);
  const agent =
    agents.find((a) => a.id === tab.subagentId) ||
    agents.find((a) => a.state === "running") ||
    agents[0];
  const selected = agent?.id;
  const names = new Map(
    agents.map((a, index) => [
      a.id,
      a.name || translate("子智能体 {0}", "Subagent {0}", index + 1),
    ]),
  );
  const [showList, setShowList] = useState(false);
  const rosterId = useId();
  const list = useRef<HTMLDivElement>(null);
  const back = useRef<HTMLButtonElement>(null);
  const focus = useRef<"list" | "detail" | undefined>(undefined);
  useLayoutEffect(() => {
    const target = focus.current;
    focus.current = undefined;
    if (target === "list") {
      list.current?.querySelector<HTMLButtonElement>('[aria-pressed="true"]')?.focus();
    } else if (target === "detail" && back.current?.getClientRects().length) {
      back.current.focus();
    }
  }, [showList, selected]);

  if (!visible) return null;
  const groups = [
    {
      id: "active",
      label: translate("活跃", "Active"),
      items: agents.filter((a) => a.state === "running"),
    },
    {
      id: "finished",
      label: translate("已结束", "Finished"),
      items: agents.filter((a) => a.state !== "running" && a.state !== "unknown"),
    },
    {
      id: "unknown",
      label: translate("状态未确认", "Status unconfirmed"),
      items: agents.filter((a) => a.state === "unknown"),
    },
  ];

  return (
    <div className="subagents-viewer">
      <div
        className="subagents-layout"
        data-compact-view={showList || !selected ? "list" : "detail"}
      >
        <section
          className="subagent-execution"
          aria-label={translate("子智能体执行情况", "Subagent activity")}
        >
          <header className="subagents-heading">
            <strong className="subagent-detail-heading">
              {translate("执行详情", "Execution details")}
            </strong>
            <UiButton
              className="subagent-back"
              ref={back}
              aria-controls={rosterId}
              onClick={() => {
                focus.current = "list";
                setShowList(true);
              }}
            >
              <ArrowLeft size={15} aria-hidden="true" />
              {translate("返回子智能体列表", "Back to subagents")}
            </UiButton>
          </header>
          <div className="subagent-execution-scroll" key={selected}>
            {agent && session ? (
              <SubagentDetails agent={agent} name={names.get(agent.id)!} sessionId={session.id} />
            ) : (
              <p className="subagents-empty">
                {translate("暂无执行记录。", "No activity available.")}
              </p>
            )}
          </div>
        </section>
        <section
          className="subagents-panel"
          id={rosterId}
          aria-label={translate("子智能体列表", "Subagent list")}
        >
          <header className="subagents-heading">
            <strong>{translate("子智能体", "Subagents")}</strong>
            <span className="subagents-count">{agents.length}</span>
          </header>
          <div className="subagents-list" ref={list}>
            {!agents.length && (
              <p className="subagents-empty">
                {translate("当前会话没有子智能体执行记录。", "No subagent runs in this session.")}
              </p>
            )}
            {groups
              .filter(({ items }) => items.length)
              .map(({ id, label, items }) => (
                <div className="subagents-group" key={id}>
                  <h3>
                    {label}
                    <span className="subagents-count">{items.length}</span>
                  </h3>
                  {items.map((agent) => (
                    <UiButton
                      key={agent.id}
                      data-subagent-id={agent.id}
                      className="subagent-row"
                      aria-pressed={selected === agent.id}
                      onClick={() => {
                        if (showList || !selected) focus.current = "detail";
                        useToolDock.getState().patch(tab.id, { subagentId: agent.id });
                        setShowList(false);
                      }}
                    >
                      <SubagentAvatar agent={agent} size="regular" />
                      <span className="subagent-row-copy">
                        <strong>{names.get(agent.id)}</strong>
                        {(agent.task || agent.agentRole || agent.model) && (
                          <small>
                            {agent.task || agentRoleLabel(agent.agentRole) || agent.model}
                          </small>
                        )}
                      </span>
                      <span className={`subagent-state ${agent.state}`}>
                        <StateIcon state={agent.state} />
                        {translate(...subagentStateLabels[agent.state])}
                      </span>
                      <ChevronRight size={14} aria-hidden="true" />
                    </UiButton>
                  ))}
                </div>
              ))}
          </div>
        </section>
      </div>
    </div>
  );
}

function SubagentDetails({
  agent,
  name,
  sessionId,
}: {
  agent: Subagent;
  name: string;
  sessionId: string;
}) {
  const [expanded, setExpanded] = useState<Subagent>();
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [retry, setRetry] = useState(0);
  const native = useNativeSubagentDetails(sessionId, agent, retry);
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
  const activity = native.child?.activity?.length ? native.child.activity : detail.activity;
  const nativeState = native.child?.state;
  const state =
    !agent.records.length && nativeState && nativeState !== "unknown" && nativeState !== "running"
      ? nativeState
      : agent.state;
  const result =
    detail.result || (state === nativeState || state === "unknown" ? native.child?.result : "");
  const task = detail.task || native.child?.task;
  const metadata = [
    agentRoleLabel(native.child?.agentRole || detail.agentRole),
    native.child?.model || detail.model,
    native.child?.reasoningEffort || detail.reasoningEffort,
  ].filter(Boolean);
  const loadingRecord = loading || native.loading;
  return (
    <div className="subagent-detail">
      <div className="subagent-profile">
        <SubagentAvatar agent={agent} size="large" />
        <div className="subagent-profile-copy">
          <h2>{name}</h2>
          {!!metadata.length && <p>{metadata.join(" · ")}</p>}
        </div>
        <span className={`subagent-state ${state}`}>
          <StateIcon state={state} />
          {translate(...subagentStateLabels[state])}
        </span>
      </div>
      <section className="subagent-detail-section">
        <h3>{translate("任务", "Task")}</h3>
        {task ? (
          <p className="subagent-task">{task}</p>
        ) : (
          <p className="subagents-empty" role={loadingRecord ? "status" : undefined}>
            {loadingRecord
              ? translate("正在读取任务…", "Reading task…")
              : translate("暂无任务内容。", "No task details available.")}
          </p>
        )}
      </section>
      {(error || native.error) && (
        <div className="subagent-detail-section subagent-read-error" role="alert">
          <p>
            {translate("完整记录读取失败：", "Could not read the full record: ")}
            {error || native.error}
          </p>
          <UiButton className="secondary" onClick={() => setRetry((n) => n + 1)}>
            {translate("重试", "Try again")}
          </UiButton>
        </div>
      )}
      {!!activity?.length && (
        <details className="subagent-detail-section subagent-activity" open={state === "running"}>
          <summary>
            <ListTree size={15} aria-hidden="true" />
            <span>{translate("近期执行记录", "Recent activity")}</span>
            <small className="subagents-count">{activity.length}</small>
            <ChevronDown className="subagent-activity-chevron" size={14} aria-hidden="true" />
          </summary>
          <ol>
            {activity.map((entry, index) => {
              const StepIcon = entry.kind === "tool" ? Terminal : MessageSquareText;
              return (
                <li key={index}>
                  <StepIcon size={13} aria-hidden="true" />
                  {entry.kind === "tool" ? <code>{entry.text}</code> : <span>{entry.text}</span>}
                </li>
              );
            })}
          </ol>
        </details>
      )}
      <section className="subagent-detail-section">
        <h3>{translate("执行结果", "Result")}</h3>
        {result ? (
          <MessageMarkdown text={result} />
        ) : (
          <p className="subagents-empty" role={loadingRecord ? "status" : undefined}>
            {loadingRecord
              ? translate("正在读取结果…", "Reading result…")
              : state === "running"
                ? translate("正在等待执行结果。", "Waiting for the result.")
                : translate("暂无执行结果。", "No result available.")}
          </p>
        )}
      </section>
    </div>
  );
}
