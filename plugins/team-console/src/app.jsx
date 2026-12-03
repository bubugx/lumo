import React, {
  useEffect,
  useState,
  useMemo,
  useRef,
  useCallback,
} from "react";
import { createRoot } from "react-dom/client";
import { Button } from "@lumo/ui";
import { ResourceDeliveries } from "@lumo/team-view/ResourceDeliveries.jsx";
import { Pipeline } from "@lumo/team-view/Pipeline.jsx";
import { labels, stateAt, timelineFor } from "@lumo/team-view/model.mjs";
import { durationLabel, timeLabel } from "@lumo/team-view/pipeline.mjs";
import { consoleView } from "./model.mjs";
import { NetworkScene } from "./NetworkScene.jsx";
import { DeckResizeHandle } from "./DeckResizeHandle.jsx";
import { relationshipLabels, roleNetwork } from "./role-network.mjs";
import {
  Activity,
  CheckCircle2,
  AlertCircle,
  Users,
  ChevronDown,
  X,
  ShieldCheck,
  Pause,
  Play,
  Radio,
  Layers,
  Gauge,
  Terminal,
  Package,
  ArrowUpRight,
  Clock3,
  Orbit,
  LocateFixed,
  PanelsTopLeft,
} from "lucide-react";

function RoleDetails({ selection, role, model, name, onClose, onLocate }) {
  const ref = useRef(null);
  useEffect(() => {
    ref.current.showModal();
    return () => ref.current?.close();
  }, []);
  const tasks = role.tasks,
    sorted = [...tasks].sort(
      (a, b) =>
        Number(b.id === selection.taskId) - Number(a.id === selection.taskId),
    );
  return (
    <dialog
      ref={ref}
      className="console-drawer"
      aria-label="角色执行详情"
      onCancel={onClose}
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="drawer-surface">
        <header>
          <div>
            <h2>{role.name}</h2>
            <p className="drawer-subtitle">
              {role.coordinator ? "总调度 · " : ""}
              {role.completed} / {role.total} 项任务完成 ·{" "}
              {role.artifacts.length + role.resources.length} 件成果
            </p>
          </div>
          <Button
            className="icon-control"
            aria-label="关闭详情"
            onClick={onClose}
          >
            <X size={18} />
          </Button>
        </header>
        <div className="drawer-content">
          <section className="role-deliveries" aria-label="角色交付成果">
            <h3>
              <Package size={15} aria-hidden="true" />
              交付成果
            </h3>
            {role.artifacts.map((artifact) => (
              <article
                className="role-artifact"
                key={JSON.stringify([artifact.taskId, artifact.path])}
              >
                <strong>{artifact.title}</strong>
                <code>{artifact.path}</code>
                {artifact.summary && <p>{artifact.summary}</p>}
              </article>
            ))}
            <ResourceDeliveries resources={role.resources} />
            {!role.artifacts.length && !role.resources.length && (
              <p>暂无已登记的成果。</p>
            )}
          </section>
          {role.relationships.length > 0 && (
            <section className="role-relationships" aria-label="角色协作关系">
              <h3>
                <Users size={15} aria-hidden="true" />
                协作关系
              </h3>
              <ul>
                {role.relationships.map((relationship) => (
                  <li key={relationship.id}>
                    <span>
                      {name(relationship.from)} → {name(relationship.to)}
                    </span>
                    <small>
                      {[...relationship.kinds]
                        .map((kind) => relationshipLabels[kind])
                        .join(" / ")}{" "}
                      · {relationship.taskIds.size} 项任务
                    </small>
                  </li>
                ))}
              </ul>
            </section>
          )}
          <section className="role-execution" aria-label="角色执行记录">
            <h3>
              <Terminal size={15} aria-hidden="true" />
              执行记录
            </h3>
            {sorted.map((t) => {
              const m = model.latest.get(t.id),
                time = model.times.get(t.id);
              return (
                <article
                  key={t.id}
                  className={t.id === selection.taskId ? "selected-task" : ""}
                >
                  <span className={"task-state " + t.status}>
                    {labels[t.status]} · {labels[t.phase]}
                  </span>
                  <h4>
                    <Button className="locate-record" onClick={() => onLocate(t.id)} aria-label={`定位执行卡片：${t.title}`}>
                      <span>{t.title}</span>
                      <LocateFixed size={14} aria-hidden="true" />
                    </Button>
                  </h4>
                  <dl>
                    <dt>开始时间</dt>
                    <dd>{timeLabel(time?.startedAt)}</dd>
                    <dt>结束时间</dt>
                    <dd>{timeLabel(time?.endedAt)}</dd>
                    <dt>累计执行</dt>
                    <dd>{durationLabel(time?.elapsedMs)}</dd>
                    <dt>模型 / 深度</dt>
                    <dd>
                      {m?.configuration?.model || "尚未返回"} /{" "}
                      {m?.configuration?.reasoningEffort || "默认"}
                    </dd>
                  </dl>
                  {t.waitingReason && <p>{t.waitingReason}</p>}
                  {t.instruction && <p>{t.instruction}</p>}
                  <p>
                    上下文来源：{t.contextSources?.join("、") || "尚未派发"}
                  </p>
                  {m?.health && (
                    <p className="task-health">{m.health.detail}</p>
                  )}
                  {m?.text && (
                    <details open={t.status === "error"}>
                      <summary>
                        公开执行输出 <ChevronDown size={12} />
                      </summary>
                      <pre>{m.text}</pre>
                    </details>
                  )}
                  {!!m?.tools?.length && (
                    <details>
                      <summary>
                        工具记录 · {m.tools.length} 项 <ChevronDown size={12} />
                      </summary>
                      <ul className="role-tools">
                        {m.tools.map((tool) => (
                          <li key={tool.id}>
                            {tool.name}
                            {tool.status && (
                              <span>{labels[tool.status] || tool.status}</span>
                            )}
                          </li>
                        ))}
                      </ul>
                    </details>
                  )}
                </article>
              );
            })}
            {!tasks.length && <p className="muted">该角色尚未分配任务。</p>}
          </section>
        </div>
      </div>
    </dialog>
  );
}
function App() {
  const [data, setData] = useState(null),
    [error, setError] = useState(""),
    [selection, setSelection] = useState(null),
    [clock, setClock] = useState(Date.now),
    [panel, setPanel] = useState(""),
    [locatedTask, setLocatedTask] = useState(null),
    [bottom, setBottom] = useState("logs"),
    [showAll, setShowAll] = useState(false);
  const [userMotion, setUserMotion] = useState(true),
    [reduced, setReduced] = useState(
      () => matchMedia("(prefers-reduced-motion: reduce)").matches,
    ),
    [visible, setVisible] = useState(true),
    [documentVisible, setDocumentVisible] = useState(!document.hidden),
    header = useRef(null);
  const motion = userMotion && !reduced && visible && documentVisible;
  useEffect(() => {
    const media = matchMedia("(prefers-reduced-motion: reduce)"),
      change = () => setReduced(media.matches),
      visibility = () => setDocumentVisible(!document.hidden);
    media.addEventListener("change", change);
    document.addEventListener("visibilitychange", visibility);
    return () => {
      media.removeEventListener("change", change);
      document.removeEventListener("visibilitychange", visibility);
    };
  }, []);
  useEffect(() => {
    let disposed = false,
      pending = false,
      again = false;
    const refresh = async () => {
      if (pending) {
        again = true;
        return;
      }
      pending = true;
      try {
        const value = await lumo.invoke("collaboration.snapshot");
        if (!disposed) {
          setClock(Date.now());
          setData((old) => {
            if (old?.session?.id !== value?.session?.id) {
              setSelection(null);
              setLocatedTask(null);
              setPanel("");
              setBottom("logs");
            }
            return value;
          });
          setError("");
        }
      } catch (e) {
        if (!disposed) setError(e.message);
      } finally {
        pending = false;
        if (again && !disposed) {
          again = false;
          refresh();
        }
      }
    };
    refresh();
    const off = lumo.on("collaboration.changed", refresh),
      context = lumo.on("context.changed", refresh),
      surface = lumo.on("surface.changed", (e) => setVisible(e.visible));
    return () => {
      disposed = true;
      off();
      context();
      surface();
    };
  }, []);
  useEffect(() => {
    if (data?.run?.status !== "active" || data.run.nextRun || !visible || !documentVisible) return;
    setClock(Date.now());
    const timer = setInterval(() => setClock(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [data?.run?.status, data?.run?.nextRun, visible, documentVisible]);
  useEffect(() => {
    if (!panel) return;
    const outside = (e) => {
        if (!header.current?.contains(e.target)) setPanel("");
      },
      escape = (e) => {
        if (e.key === "Escape") {
          setPanel("");
          header.current?.querySelector('[aria-expanded="true"]')?.focus();
        }
      };
    document.addEventListener("pointerdown", outside);
    document.addEventListener("keydown", escape);
    return () => {
      document.removeEventListener("pointerdown", outside);
      document.removeEventListener("keydown", escape);
    };
  }, [panel]);
  const events = useMemo(() => (data ? timelineFor(data) : []), [data]),
    view = useMemo(
      () => (data ? stateAt(data, events, null) : null),
      [data, events],
    ),
    model = useMemo(() => consoleView(view, clock), [view, clock]),
    graph = useMemo(
      () => (view ? roleNetwork(view, model) : null),
      [view, model.tasks, model.latest],
    );
  const roles = useMemo(
      () => new Map((view?.roles || []).map((r) => [r.id, r])),
      [view?.roles],
    ),
    name = (id) => roles.get(id)?.name || id || "待安排";
  const select = useCallback((roleId, taskId) => {
    if (roleId) {
      setPanel("");
      setSelection({ roleId, taskId });
    }
  }, []);
  if (!view)
    return (
      <main className="empty">
        <Orbit size={36} />
        <h1>团队执行台</h1>
        <p>
          {error ||
            "开启角色模式并交代目标，这里会显示总调度的实际派工、任务依赖、执行进度和验收结果。"}
        </p>
      </main>
    );
  const summary = model.summary;
  const { percent, phase, awaitingNextRun } = summary;
  const run = view.run,
    active = run?.status === "active" && !awaitingNextRun,
    passed = model.checks.filter((c) => c.passed).length;
  const people = view.roles.map((r) => {
    const tasks = model.tasks.filter(
      (t) => t.roleId === r.id && t.status !== "superseded",
    );
    return {
      ...r,
      tasks,
      running: tasks.find((t) => t.status === "running"),
      completed: tasks.filter((t) => t.status === "completed").length,
    };
  });
  const toggle = (id) => setPanel((old) => (old === id ? "" : id)),
    artifacts = run?.artifacts || [],
    resources = data?.resources || [],
    failed = model.tasks.filter((t) => t.status === "error").length;
  return (
    <main
      className={`console mission-console run-${run?.status} ${motion ? "" : "motion-off"}`}
    >
      <header className="console-header" ref={header}>
        <div className="console-topline">
          <div className="console-brand">
            <span className="brand-mark">
              <Orbit size={20} />
            </span>
            <div>
              <span className="eyebrow">LUMO / TEAM OPERATIONS</span>
              <h1>团队执行台</h1>
            </div>
          </div>
          <div className="mission-name" title={view.session.name}>
            <span>当前任务</span>
            <strong>{view.session.name}</strong>
          </div>
          <div className="console-live">
            <span className={`run-state ${run?.status}`}>
              <Radio size={12} />
              {phase}
            </span>
            <Button
              className="icon-control"
              aria-label="切换状态动效"
              aria-pressed={userMotion && !reduced}
              disabled={reduced}
              title={reduced ? "系统已启用减少动态效果" : "切换网络与状态动效"}
              onClick={() => setUserMotion((v) => !v)}
            >
              {userMotion && !reduced ? (
                <Pause size={13} />
              ) : (
                <Play size={13} />
              )}
            </Button>
          </div>
        </div>
        <div className="console-contextbar">
          <div className="header-controls">
            <Button
              aria-expanded={panel === "roles"}
              aria-controls="header-roles"
              onClick={() => toggle("roles")}
            >
              <Users size={14} />
              <span>参与角色</span>
              <b>
                {view.roles.length}
                <small> / {view.availableRoleCount}</small>
              </b>
              <ChevronDown size={12} />
            </Button>
            <Button
              aria-expanded={panel === "context"}
              aria-controls="header-context"
              onClick={() => toggle("context")}
            >
              <Layers size={14} />
              <span>上下文</span>
              <b>
                {run?.context?.records || 0}
                <small> 条共享</small>
              </b>
              <ChevronDown size={12} />
            </Button>
            <Button
              aria-expanded={panel === "progress"}
              aria-controls="header-progress"
              onClick={() => toggle("progress")}
            >
              <Gauge size={14} />
              <span>执行进度</span>
              <b>
                {summary.completed}
                <small> / {summary.total}</small>
              </b>
              <ChevronDown size={12} />
            </Button>
            {model.alerts.length > 0 && (
              <Button
                className="attention-trigger"
                aria-label={`需要关注，共 ${model.alerts.length} 项`}
                aria-expanded={panel === "alerts"}
                aria-controls="header-alerts"
                onClick={() => toggle("alerts")}
              >
                <AlertCircle size={14} />
                <span>需要关注</span>
                <b>{model.alerts.length}</b>
                <ChevronDown size={12} />
              </Button>
            )}
          </div>
          <span className="header-elapsed">
            <Clock3 size={12} />
            <span>流程历时</span> {durationLabel(summary.elapsedMs)}
          </span>
        </div>
        {panel && (
          <section
            className={`header-popover panel-${panel}`}
            id={`header-${panel}`}
            aria-label={
              {
                roles: "参与角色",
                context: "全局上下文",
                progress: "执行进度",
                alerts: "执行阻塞与故障",
              }[panel]
            }
          >
            <div className="popover-heading">
              <h2>
                {
                  {
                    roles: "参与角色",
                    context: "全局上下文",
                    progress: "执行进度",
                    alerts: "执行阻塞与故障",
                  }[panel]
                }
              </h2>
              <Button
                className="icon-control"
                aria-label="收起顶部信息"
                onClick={() => setPanel("")}
              >
                <X size={14} />
              </Button>
            </div>
            <div className="popover-content">
              {panel === "roles" && (
                <>
                  <p className="muted">
                    总调度：{name(run?.coordinatorId)} · 已调用{" "}
                    {view.roles.length} / {view.availableRoleCount} 位角色
                  </p>
                  <div className="role-grid">
                    {people.map((r) => (
                      <Button key={r.id} onClick={() => select(r.id)}>
                        <span
                          className={`role-avatar ${r.running ? "running" : ""}`}
                        >
                          {r.name.slice(0, 1)}
                        </span>
                        <span>
                          <strong>{r.name}</strong>
                          <small>
                            {r.running
                              ? r.running.title
                              : r.tasks.length && r.completed === r.tasks.length
                                ? "任务已完成"
                                : "待命"}
                          </small>
                        </span>
                        <ArrowUpRight size={12} />
                      </Button>
                    ))}
                  </div>
                </>
              )}
              {panel === "context" && (
                <>
                  <div className="context-facts">
                    <span>
                      <strong>{run?.context?.records || 0}</strong> 条共享记录
                    </span>
                    <span>角色上下文独立</span>
                    <span>共享资料按需召回</span>
                  </div>
                  <h3>全局简报</h3>
                  <p>{run?.planning?.brief || "总调度尚未提交全局简报。"}</p>
                  {run?.planning?.reason && (
                    <>
                      <h3>派工依据</h3>
                      <p>{run.planning.reason}</p>
                    </>
                  )}
                </>
              )}
              {panel === "progress" && (
                <>
                  <div className="progress-head">
                    <strong>
                      {percent ?? "—"}
                      {percent !== undefined && <small>%</small>}
                    </strong>
                    <span>
                      {phase}
                    </span>
                  </div>
                  {percent !== undefined && <progress aria-label="协作进度" max="100" value={percent} />}
                  <div className="context-facts">
                    <span>{summary.completed} / {summary.total} 项已完成</span>
                    <span>{summary.running} 项运行中</span>
                    <span>{failed} 项失败</span>
                    <span>
                      {passed} / {model.requirements.length} 项验收通过
                    </span>
                  </div>
                  {run?.detail && <p className="muted">{run.detail}</p>}
                </>
              )}
              {panel === "alerts" &&
                model.alerts.map((a) => (
                  <article className="alert-item" key={a.task.id}>
                    <div>
                      <AlertCircle size={14} />
                      <strong>
                        {a.label} · {name(a.task.roleId)}
                      </strong>
                      <Button onClick={() => select(a.task.roleId, a.task.id)}>
                        查看详情 <ArrowUpRight size={12} />
                      </Button>
                    </div>
                    <p>{a.task.title}</p>
                    <details>
                      <summary>故障信息</summary>
                      <pre>{a.detail}</pre>
                    </details>
                  </article>
                ))}
            </div>
          </section>
        )}
      </header>
      <div className="console-network">
        {locatedTask ? (
          <div className="console-pipeline">
            <div className="console-pipeline-heading">
              <h2>任务流水线</h2>
              <Button onClick={() => setLocatedTask(null)}>返回角色协作网络</Button>
            </div>
            <Pipeline key={locatedTask.revision} view={view} onSelect={select}
              motion={motion} visible={visible && documentVisible} focusedTaskId={locatedTask.id} />
          </div>
        ) : (
          <NetworkScene
            graph={graph}
            sessionId={view.session.id}
            onSelect={select}
            motion={motion}
            active={active}
          />
        )}
        {error && (
          <p className="snapshot-error" role="alert">
            刷新执行记录失败：{error}
          </p>
        )}
      </div>
      <section className="runtime-deck" aria-label="运行监控">
        <DeckResizeHandle />
        <div className="deck-header">
          <nav aria-label="运行监控视图">
            {[
              ["logs", "运行日志", Terminal],
              ["progress", "角色进度", Activity],
              ["results", "交付结果", Package],
            ].map(([id, label, Icon]) => (
              <Button
                key={id}
                aria-pressed={bottom === id}
                onClick={() => {
                  setBottom(id);
                  setShowAll(false);
                }}
              >
                <Icon size={13} />
                {label}
                <small>
                  {id === "logs"
                    ? events.length
                    : id === "progress"
                      ? view.roles.length
                      : artifacts.length + resources.length}
                </small>
              </Button>
            ))}
          </nav>
          <div className="deck-actions">
            <Button
              className="deck-layout-button"
              aria-pressed={showAll}
              aria-label={showAll ? "切回单栏" : "展开三栏"}
              title={showAll ? "切回单栏" : "展开三栏"}
              onClick={() => setShowAll((value) => !value)}
            >
              <PanelsTopLeft size={14} aria-hidden="true" />
              <span>{showAll ? "单栏" : "三栏"}</span>
            </Button>
            <span className="deck-status">
              <i
                className={
                  active && !model.alerts.length ? "live-dot" : "idle-dot"
                }
              />
              {model.alerts.length
                ? `${model.alerts.length} 项需要关注`
                : phase}
            </span>
          </div>
        </div>
        <div
          id="runtime-deck-content"
          className={`deck-content${showAll ? " is-split" : ""}`}
        >
          {(showAll || bottom === "logs") && (
            <section className="deck-pane deck-pane-logs" aria-label="运行日志">
              {showAll && (
                <h2>
                  <Terminal size={13} />
                  运行日志
                </h2>
              )}
              <div className="run-log">
                <div className="log-rows">
                  {events
                    .slice(-80)
                    .reverse()
                    .map((e) => (
                      <Button
                        key={e.id}
                        disabled={!e.roleId}
                        onClick={() => select(e.roleId, e.taskId)}
                      >
                        <time>{timeLabel(e.at)}</time>
                        <span className={`log-status ${e.status}`}>
                          {labels[e.status] || "交流"}
                        </span>
                        <span className="log-role">{name(e.roleId)}</span>
                        <span>{e.title}</span>
                        <ArrowUpRight size={11} />
                      </Button>
                    ))}
                  {!events.length && (
                    <p className="muted">等待首次派发事件。</p>
                  )}
                </div>
                <div className="log-summary">
                  <div
                    className="progress-orbit"
                    role="img"
                    aria-label={percent === undefined ? phase : `${awaitingNextRun ? "本轮进度" : "协作进度"} ${percent}% · ${phase}`}
                  >
                    <svg viewBox="0 0 84 84" aria-hidden="true">
                      <circle
                        className="progress-orbit-track"
                        cx="42"
                        cy="42"
                        r="35"
                      />
                      <circle
                        className="progress-orbit-value"
                        cx="42"
                        cy="42"
                        r="35"
                        pathLength="100"
                        strokeDasharray="100"
                        strokeDashoffset={100 - (percent ?? 0)}
                      />
                      <circle
                        className="progress-orbit-inner"
                        cx="42"
                        cy="42"
                        r="29"
                      />
                    </svg>
                    <span>
                      <strong>
                        {percent ?? "—"}
                        {percent !== undefined && <small>%</small>}
                      </strong>
                      <small>{awaitingNextRun ? "本轮进度" : "协作进度"}</small>
                    </span>
                  </div>
                  <div className="progress-copy">
                    <span className="eyebrow">{phase}</span>
                    <strong>
                      {summary.completed}
                      <small> / {summary.total}</small>
                    </strong>
                    <span>
                      {summary.running} 项执行中 · {failed} 项失败
                    </span>
                  </div>
                </div>
              </div>
            </section>
          )}
          {(showAll || bottom === "progress") && (
            <section
              className="deck-pane deck-pane-progress"
              aria-label="角色进度"
            >
              {showAll && (
                <h2>
                  <Activity size={13} />
                  角色进度
                </h2>
              )}
              <div className="dispatch-monitor">
                {people.map((r) => (
                  <Button key={r.id} onClick={() => select(r.id)}>
                    <span
                      className={`role-avatar ${r.running ? "running" : ""}`}
                    >
                      {r.name.slice(0, 1)}
                    </span>
                    <span>
                      <strong>{r.name}</strong>
                      <small>
                        {r.running?.title || "当前没有执行中的任务"}
                      </small>
                    </span>
                    <progress
                      max={Math.max(1, r.tasks.length)}
                      value={r.completed}
                    />
                    <small>
                      {r.completed} / {r.tasks.length}
                    </small>
                    <ArrowUpRight size={12} />
                  </Button>
                ))}
              </div>
            </section>
          )}
          {(showAll || bottom === "results") && (
            <section
              className="deck-pane deck-pane-results"
              aria-label="交付结果"
            >
              {showAll && (
                <h2>
                  <Package size={13} />
                  交付结果
                </h2>
              )}
              <div className="delivery-monitor">
                <div className="delivery-heading">
                  <ShieldCheck size={16} />
                  <strong>
                    {run?.review?.verdict === "pass"
                      ? "独立复核通过"
                      : "验收与交付"}
                  </strong>
                  <span>
                    {passed} / {model.requirements.length} 项通过
                  </span>
                </div>
                <ResourceDeliveries resources={resources} />
                {model.requirements.map((r) => {
                  const check = model.checks.find(
                    (c) => c.requirementId === r.id,
                  );
                  return (
                    <article className="requirement" key={r.id}>
                      <CheckCircle2 size={14} />
                      <div>
                        <strong>{r.description}</strong>
                        <p>
                          {check
                            ? `${check.passed ? "通过" : "需修正"} · ${check.evidence}`
                            : "等待复核证据"}
                        </p>
                      </div>
                    </article>
                  );
                })}
                {artifacts.map((a, i) => (
                  <article className="artifact" key={i}>
                    <strong>{a.title}</strong>
                    <code>{a.path}</code>
                    <p>{a.summary}</p>
                  </article>
                ))}
                {!artifacts.length &&
                  !resources.length &&
                  !model.requirements.length && (
                    <p className="muted">
                      尚未登记交付成果，后续将显示真实产物和验收证据。
                    </p>
                  )}
              </div>
            </section>
          )}
        </div>
        <footer className="console-footer">
          <span>
            <Activity size={10} />
            基于宿主真实执行记录
          </span>
          <span>
            {motion ? "状态动效开启" : "状态动效暂停"} ·{" "}
            {run?.selectionMode === "auto" ? "自动选角" : "协作任务"} ·{" "}
            {run?.id?.slice(0, 8) || "尚未启动"}
          </span>
        </footer>
      </section>
      {selection && graph.roles.has(selection.roleId) && (
        <RoleDetails
          key={selection.roleId}
          selection={selection}
          role={graph.roles.get(selection.roleId)}
          model={model}
          name={name}
          onClose={() => setSelection(null)}
          onLocate={(id) => {
            setSelection(null);
            setLocatedTask(previous => ({ id, revision: (previous?.revision || 0) + 1 }));
          }}
        />
      )}
    </main>
  );
}
createRoot(document.getElementById("root")).render(<App />);
