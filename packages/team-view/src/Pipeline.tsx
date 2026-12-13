import React, { useEffect, useMemo, useRef, useState, useId } from "react";
import { Button } from "@lumo/ui";
import {
  Check,
  Clock3,
  LoaderCircle,
  GitBranch,
  LocateFixed,
  ArrowRight,
  AlertCircle,
  Expand,
} from "lucide-react";
import { labels } from "./model.ts";
import { taskGraph, timingFor, pipelineSummary, durationLabel, timeLabel } from "./pipeline.ts";
export function Pipeline({
  view,
  onSelect,
  network = false,
  motion = true,
  visible = true,
  focusedTaskId,
}: {
  view: any;
  onSelect: (roleId: string, taskId?: string) => void;
  network?: boolean;
  motion?: boolean;
  visible?: boolean;
  focusedTaskId?: string;
}) {
  const [clock, setClock] = useState(Date.now),
    [scale, setScale] = useState(1),
    scroll = useRef(null),
    marker = useId().replace(/:/g, ""),
    live = visible && !view.historical && view.run?.status === "active";
  useEffect(() => {
    if (!live) return;
    const timer = setInterval(() => setClock(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [live]);
  const graph = useMemo(() => taskGraph(view), [view]),
    timings = useMemo(() => timingFor(view, clock), [view, clock]),
    summary = pipelineSummary(view, timings, clock),
    roles = new Map<string, { id: string; name: string; color?: string }>(
      view.roles.map((r) => [r.id, r]),
    );
  const inset = network ? 150 : 0,
    canvasWidth = graph.width + inset,
    canvasHeight = Math.max(graph.height, network ? view.roles.length * 62 + 70 : 0);
  const latest = new Map();
  for (const m of view.messages || []) if (m.taskId) latest.set(m.taskId, m);
  const flows = network
    ? graph.nodes.filter(
        (t) =>
          t.status === "running" &&
          view.run?.status === "active" &&
          latest.get(t.id)?.health?.state !== "retrying",
      )
    : [];
  const assigned = network
    ? graph.nodes.map((t) => {
        const row = view.roles.findIndex((r) => r.id === t.roleId),
          y = 64 + row * 62,
          endY = t.y + t.height / 2;
        return { task: t, path: `M 116 ${y} C 144 ${y}, 132 ${endY}, ${t.x + inset - 8} ${endY}` };
      })
    : [];
  const locate = () => {
    const node = scroll.current?.querySelector('[data-status="running"]');
    if (node)
      scroll.current.scrollTo({
        left: node.offsetLeft * scale - 24,
        top: node.offsetTop * scale - 24,
        behavior: "auto",
      });
  };
  const fit = () => {
    if (scroll.current) {
      setScale(Math.min(1, (scroll.current.clientWidth - 2) / canvasWidth));
      scroll.current.scrollTo({ left: 0, top: 0, behavior: "auto" });
    }
  };
  useEffect(() => {
    if (!focusedTaskId) return;
    const frame = requestAnimationFrame(() => {
      const container = scroll.current;
      const node = container?.querySelector('[data-task-node="' + CSS.escape(focusedTaskId) + '"]');
      if (!node) return;
      const scale = node.getBoundingClientRect().width / node.offsetWidth;
      container.scrollTo({
        left: (node.offsetLeft + node.offsetWidth / 2) * scale - container.clientWidth / 2,
        top: (node.offsetTop + node.offsetHeight / 2) * scale - container.clientHeight / 2,
      });
      node.focus({ preventScroll: true });
    });
    return () => cancelAnimationFrame(frame);
  }, [focusedTaskId]);
  return (
    <section className="pipeline-view" aria-label="协作工作流水线">
      <div className="pipeline-toolbar">
        <div className="pipeline-metrics">
          <span>
            <strong>
              {summary.workCompleted}/{summary.workTotal}
            </strong>{" "}
            执行任务完成{summary.planningOnly && " · 尚未派工"}
          </span>
          <span>
            <strong>{summary.running}</strong> 正在执行
          </span>
          <span>
            流程历时 <strong>{durationLabel(summary.elapsedMs)}</strong>
          </span>
        </div>
        <div className="pipeline-controls">
          <Button onClick={fit}>
            <Expand size={14} />
            适应宽度
          </Button>
          {scale < 1 && <Button onClick={() => setScale(1)}>100%</Button>}
          <Button onClick={locate} disabled={!summary.running}>
            <LocateFixed size={14} />
            定位执行中
          </Button>
        </div>
      </div>
      <div className="pipeline-legend">
        <span>
          <i className="edge-key" />
          任务依赖
        </span>
        <span>
          <i className="edge-key handoff" />
          派工 / 结果交接
        </span>
        <span title="实际并发受角色、文件范围和执行名额约束">
          <GitBranch size={13} />
          同列为独立分支
        </span>
        {view.historical && <span>回放至 {timeLabel(view.asOf)}</span>}
      </div>
      {graph.cyclic && (
        <p className="pipeline-warning">部分旧任务存在循环关系，已保留任务详情；连线暂不可用。</p>
      )}
      {graph.missing > 0 && (
        <p className="pipeline-warning">
          当前记录省略了 {graph.missing} 项依赖或交接关系，图中仅连接已记录的任务。
        </p>
      )}
      <div
        className="pipeline-scroll"
        ref={scroll}
        tabIndex={0}
        aria-label="任务依赖图，可横向与纵向滚动"
      >
        <div
          className="pipeline-size"
          style={{ width: canvasWidth * scale, height: canvasHeight * scale }}
        >
          <div
            className="pipeline-canvas"
            style={{
              width: canvasWidth,
              height: canvasHeight,
              transform: `scale(${scale})`,
              transformOrigin: "top left",
            }}
          >
            <svg
              className="pipeline-edges"
              width={canvasWidth}
              height={canvasHeight}
              aria-label="任务之间的依赖和交接连线"
              role="img"
            >
              <defs>
                {["dependency", "handoff"].map((kind) => (
                  <marker
                    key={kind}
                    id={marker + kind}
                    markerWidth="8"
                    markerHeight="8"
                    refX="7"
                    refY="4"
                    orient="auto"
                  >
                    <path d="M 0 0 L 8 4 L 0 8 z" />
                  </marker>
                ))}
              </defs>
              {assigned.map((a) => (
                <g key={"assign" + a.task.id}>
                  <path
                    className={
                      "assignment-beam " +
                      a.task.status +
                      " " +
                      (latest.get(a.task.id)?.health?.state || "")
                    }
                    d={a.path}
                  />
                  {motion && flows.some((t) => t.id === a.task.id) && (
                    <circle r="2.5" className="dispatch-packet">
                      <animateMotion dur="3.2s" repeatCount="indefinite" path={a.path} />
                    </circle>
                  )}
                </g>
              ))}
              <g transform={`translate(${inset},0)`}>
                {graph.edges.map((edge) => (
                  <g key={edge.id}>
                    <path
                      data-from={edge.from}
                      data-to={edge.to}
                      className={"pipeline-edge " + edge.kind + " " + edge.targetStatus}
                      d={edge.path}
                      markerEnd={`url(#${marker + edge.kind})`}
                    >
                      <title>
                        {graph.nodes.find((n) => n.id === edge.from)?.title} →{" "}
                        {graph.nodes.find((n) => n.id === edge.to)?.title} ·{" "}
                        {edge.kind === "dependency" ? "任务依赖" : "派工 / 结果交接"}
                      </title>
                    </path>
                    {network && motion && flows.some((t) => t.id === edge.to) && (
                      <circle r="2.5" className="dispatch-packet">
                        <animateMotion dur="2.7s" repeatCount="indefinite" path={edge.path} />
                      </circle>
                    )}
                  </g>
                ))}
              </g>
            </svg>
            {network && (
              <div className="network-roster">
                <small>ACTUAL AGENTS</small>
                {view.roles.map((r, i) => (
                  <Button
                    key={r.id}
                    data-agent-source={r.id}
                    style={{ top: 44 + i * 62 }}
                    onClick={() => onSelect(r.id)}
                  >
                    <i>{r.name.slice(0, 1)}</i>
                    <span>
                      {r.name}
                      <small>
                        {r.id === view.run?.coordinatorId ? "ORCHESTRATOR" : "SPECIALIST"}
                      </small>
                    </span>
                    <b />
                  </Button>
                ))}
              </div>
            )}
            {graph.nodes.map((task, index) => {
              const time = timings.get(task.id),
                role = roles.get(task.roleId),
                retrying =
                  task.status === "running" && latest.get(task.id)?.health?.state === "retrying",
                StatusIcon = retrying
                  ? AlertCircle
                  : task.status === "completed"
                    ? Check
                    : task.status === "running"
                      ? LoaderCircle
                      : task.status === "error"
                        ? AlertCircle
                        : Clock3;
              return (
                <Button
                  key={task.id}
                  data-task-node={task.id}
                  data-status={task.status}
                  data-health={
                    task.status === "running" ? latest.get(task.id)?.health?.state : undefined
                  }
                  className={"pipeline-node " + task.status}
                  aria-current={task.id === focusedTaskId ? "true" : undefined}
                  style={
                    {
                      left: task.x + inset,
                      top: task.y,
                      width: task.width,
                      height: task.height,
                      "--role-color": role?.color || "#8ba588",
                    } as React.CSSProperties
                  }
                  onClick={() => onSelect(task.roleId, task.id)}
                  aria-label={`${task.title}，${role?.name || task.roleId}，${labels[task.status] || task.status}`}
                >
                  <span className="node-top">
                    <span className="node-phase">
                      {String(index + 1).padStart(2, "0")} · {labels[task.phase] || "执行"}
                    </span>
                    <span className="node-status">
                      <StatusIcon size={12} />
                      {retrying ? "连接重试" : labels[task.status] || task.status}
                    </span>
                  </span>
                  <strong className="node-title">{task.title}</strong>
                  <span className="node-role">
                    <i />
                    {role?.name || task.roleId}
                    {task.roleId === view.run?.coordinatorId ? " · 总调度" : ""}
                    <ArrowRight size={12} />
                  </span>
                  <span className="node-times">
                    <span>
                      <span>开始</span>
                      <time>
                        {time.startedAt === undefined
                          ? task.status === "pending"
                            ? "尚未开始"
                            : "未记录"
                          : timeLabel(time.startedAt)}
                      </time>
                    </span>
                    <span>
                      <span>结束</span>
                      <time>
                        {time.endedAt !== undefined
                          ? timeLabel(time.endedAt)
                          : task.status === "running"
                            ? "执行中"
                            : "—"}
                      </time>
                    </span>
                    <span className="node-duration">
                      <span>
                        {time.startedAt === undefined && task.status === "pending"
                          ? "已等待"
                          : "执行耗时"}
                      </span>
                      <strong>
                        {durationLabel(
                          time.startedAt === undefined && task.status === "pending"
                            ? time.waitMs
                            : time.elapsedMs,
                        )}
                      </strong>
                    </span>
                  </span>
                  {task.waitingReason && (
                    <span className="node-wait" title={task.waitingReason}>
                      {task.waitingReason}
                    </span>
                  )}
                </Button>
              );
            })}
          </div>
        </div>
      </div>
      {!graph.nodes.length && (
        <p className="pipeline-empty">
          任务开始后，实际派工、并行分支、交接和执行时间会显示在这里。
        </p>
      )}
    </section>
  );
}
