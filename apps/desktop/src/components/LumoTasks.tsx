import { Button } from "@lumo/ui";
import {
  ArrowUpRight,
  CircleCheck,
  CircleDot,
  ListTodo,
  MessageSquare,
  Settings2,
} from "lucide-react";
import { useLumoWork, openLumoWork, lumoWorkStatus, type LumoWork } from "../lib/lumo-work";
import { useHub } from "../lib/store";
import "./LumoTasks.less";

export function LumoTasks({
  sessionId,
  runId,
  variant = "compact",
}: {
  sessionId: string;
  runId?: string;
  variant?: "compact" | "panel" | "message";
}) {
  const work = useLumoWork(sessionId);
  const agents = useHub((s) => s.agents);
  const roles = useHub((s) => s.roles);
  return (
    <LumoWorkList
      work={work}
      runId={runId}
      variant={variant}
      agentName={(id) => agents.find((agent) => agent.id === id)?.name}
      roleName={(id) => roles.find((role) => role.id === id)?.name}
      onOpen={(item) => openLumoWork(sessionId, item)}
      onSettings={() =>
        useHub.getState().update({ page: "settings", settingsTarget: { tab: "lumo" } })
      }
    />
  );
}

export function LumoWorkList({
  work,
  runId,
  variant = "compact",
  agentName,
  roleName,
  onOpen,
  onSettings,
}: {
  work: LumoWork[];
  runId?: string;
  variant?: "compact" | "panel" | "message";
  agentName: (id: string) => string | undefined;
  roleName: (id?: string) => string | undefined;
  onOpen: (item: LumoWork) => void;
  onSettings?: () => void;
}) {
  const shown = runId ? work.filter((item) => item.sourceRunId === runId) : work;
  if (!shown.length && variant !== "panel") return null;
  const running = shown.filter((item) =>
    ["thinking", "running", "queued", "accepted"].includes(item.status),
  ).length;
  const completed = shown.filter((item) => ["completed", "succeeded"].includes(item.status)).length;
  const rows = (
    <div className="lumo-work-list">
      {shown.map((item) => (
        <Button
          key={item.id}
          className="lumo-work-row"
          onClick={() => onOpen(item)}
          title={item.reason || item.title}
        >
          {item.kind === "task" ? <ListTodo size={15} /> : <MessageSquare size={15} />}
          <span>
            <strong>{item.title}</strong>
            <small>
              {item.kind === "task" ? "任务" : "会话"} ·{" "}
              {roleName(item.roleId) || agentName(item.agentId) || item.agentId}
            </small>
          </span>
          <em data-status={item.status}>{lumoWorkStatus(item.status)}</em>
          <ArrowUpRight size={13} />
        </Button>
      ))}
    </div>
  );
  if (variant === "message")
    return (
      <section className="lumo-message-work" aria-label="本轮派发">
        <small>已安排 {shown.length} 项工作</small>
        {rows}
      </section>
    );
  if (variant === "compact")
    return (
      <details className="lumo-tasks">
        <summary>
          Lumo 已安排 {shown.length} 项工作 · {running} 进行中 · {completed} 已完成
        </summary>
        {rows}
      </details>
    );
  return (
    <section className="lumo-work-panel" aria-label="管家派发概览">
      <header>
        <strong>已安排的工作</strong>
        {onSettings && (
          <Button aria-label="管家设置" className="icon-button" onClick={onSettings}>
            <Settings2 size={14} />
          </Button>
        )}
      </header>
      <div className="lumo-work-counts">
        <span>
          <CircleDot size={13} />
          {running} 进行中
        </span>
        <span>
          <CircleCheck size={13} />
          {completed} 已完成
        </span>
      </div>
      {shown.length ? (
        rows
      ) : (
        <p className="form-hint">
          需要独立执行时，安排的任务和会话会显示在这里。普通问答由管家直接处理。
        </p>
      )}
      <p className="lumo-work-note">点击工作，在右侧查看执行会话</p>
    </section>
  );
}
