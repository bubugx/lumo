import { ResourceDeliveries } from "@lumo/team-view/ResourceDeliveries";
import React, { useEffect, useMemo, useState, Component } from "react";
import { createRoot } from "react-dom/client";
import { Office } from "./Office";
import { Pipeline } from "./Pipeline.tsx";
import { ErrorState, Button, Empty, Slider, useMotion } from "@lumo/ui";
import { Select } from "@lumo/ui/select";
import { X, Users, Building2, ChevronUp, ChevronDown, CircleDashed } from "lucide-react";
import {
  timelineFor,
  stateAt,
  roleState,
  labels,
  colors,
  kindLabels,
  complexityLabels,
} from "./model.ts";
class SceneBoundary extends Component<React.PropsWithChildren> {
  state = { error: false };
  static getDerivedStateFromError() {
    return { error: true };
  }
  render() {
    return this.state.error ? (
      <ErrorState
        error="空间加载失败"
        title="无法加载办公室"
        description="你仍可在员工列表中查看执行情况。"
      />
    ) : (
      this.props.children
    );
  }
}
function contextLabel(id) {
  const names: Record<string, any> = {
    objective: "原始目标",
    requirements: "验收清单",
    history: "此前公开对话",
    tasks: "任务清单",
    artifacts: "产物记录",
    brief: "全局工作简报",
  };
  if (names[id]) return names[id];
  const [kind, index] = id.split(":");
  return kind === "outcome"
    ? `角色交接 ${Number(index) + 1}`
    : kind === "guidance"
      ? `用户补充 ${Number(index) + 1}`
      : id;
}
function App() {
  const [data, setData] = useState<any>(null),
    [error, setError] = useState(""),
    [loading, setLoading] = useState(true),
    [selected, setSelected] = useState(""),
    [cursor, setCursor] = useState<any>(null),
    [playing, setPlaying] = useState(false),
    [speed, setSpeed] = useState(1),
    [userMotion, setMotion] = useState(true),
    [visible, setVisible] = useState(true),
    [membersOpen, setMembersOpen] = useState(false),
    [tasksOpen, setTasksOpen] = useState(false),
    [replayOpen, setReplayOpen] = useState(false),
    [sceneBusy, setSceneBusy] = useState(false);
  const motionAllowed = useMotion();
  const motion = motionAllowed && userMotion;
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
        const next = await window.lumo.invoke("collaboration.snapshot");
        if (!disposed) {
          setData((old) => {
            if (old?.session.id !== next?.session.id || old?.run?.id !== next?.run?.id) {
              setCursor(null);
              setPlaying(false);
              setSelected("");
            }
            return next;
          });
          setError("");
        }
      } catch (e) {
        if (!disposed) setError(e.message);
      } finally {
        pending = false;
        if (!disposed) {
          setLoading(false);
          if (again) {
            again = false;
            refresh();
          }
        }
      }
    };
    refresh();
    const off = window.lumo.on("collaboration.changed", refresh),
      offContext = window.lumo.on("context.changed", refresh),
      offSurface = window.lumo.on("surface.changed", (e) => {
        setVisible(e.visible);
        if (e.visible) refresh();
      });
    return () => {
      disposed = true;
      off();
      offContext();
      offSurface();
    };
  }, []);
  const events = useMemo(() => (data ? timelineFor(data) : []), [data]);
  const view = useMemo(() => (data ? stateAt(data, events, cursor) : null), [data, events, cursor]);
  useEffect(() => {
    if (!playing || !visible || sceneBusy) return;
    const timer = setTimeout(() => {
      if (cursor !== null && cursor >= events.length - 1) {
        setPlaying(false);
        return;
      }
      setCursor((c) => Math.min((c ?? -1) + 1, events.length - 1));
    }, 700 / speed);
    return () => clearTimeout(timer);
  }, [playing, cursor, speed, visible, events.length, sceneBusy]);
  useEffect(() => {
    const close = (e) => {
      if (e.key === "Escape") {
        setSelected("");
        setMembersOpen(false);
        setTasksOpen(false);
        setReplayOpen(false);
      }
    };
    window.addEventListener("keydown", close);
    return () => window.removeEventListener("keydown", close);
  }, []);
  const role = view?.roles.find((r) => r.id === selected),
    info = role ? roleState(view, role.id) : null;
  const coordinator = view?.roles.find((r) => r.id === view.run?.coordinatorId),
    planning = view?.run?.planning,
    reviewer = view?.roles.find((r) => r.id === planning?.reviewerId);
  if (loading)
    return (
      <main className="empty" role="status">
        正在打开办公室…
      </main>
    );
  if (error) return <ErrorState error={error} title="无法加载办公室" />;
  if (!view)
    return (
      <main className="empty">
        <Empty
          image={<Building2 />}
          title="办公室等你开工"
          description="开启角色模式并提交任务，Agent 会自动选择角色。这里显示实际分工、交接与执行过程。"
        />
      </main>
    );
  return (
    <main className="office-app">
      <SceneBoundary>
        <Office
          {...{
            view,
            selected,
            onSelect: setSelected,
            motion: motion && (cursor === null || playing),
            visible,
            speed: cursor === null ? 1 : speed,
            snap: !motion || (cursor !== null && !playing),
            onBusy: setSceneBusy,
          }}
        />
      </SceneBoundary>
      <header className="heading glass">
        <div className="brand-mark">✦</div>
        <div>
          <h1>协作办公室</h1>
          <p>
            {view.session.name}
            {view.run?.context ? ` · ${view.run.context.records} 条共享记录` : ""}
          </p>
        </div>
        <span className="status">
          <i /> {cursor === null ? labels[view.run?.status] || "等待开工" : "历史回放"}
        </span>
      </header>
      <div className="top-actions">
        <Button
          className="glass"
          aria-label="查看任务分工"
          aria-expanded={tasksOpen}
          onClick={() => {
            setTasksOpen((v) => !v);
            setMembersOpen(false);
          }}
        >
          任务 · {view.run?.tasks.length || 0}
        </Button>
        <Button
          className="glass"
          aria-label="切换角色动作"
          aria-pressed={motion}
          disabled={!motionAllowed}
          onClick={() => setMotion((v) => !v)}
        >
          <CircleDashed size={15} aria-hidden="true" />
          <span>{motion ? "动作开启" : "动作暂停"}</span>
        </Button>
        <Button
          className="glass"
          aria-label="展开成员列表"
          aria-expanded={membersOpen}
          onClick={() => {
            setMembersOpen((v) => !v);
            setTasksOpen(false);
          }}
        >
          <Users size={15} aria-hidden="true" />
          <span>已调用 · {view.roles.length}</span>
          {membersOpen ? (
            <ChevronUp size={14} aria-hidden="true" />
          ) : (
            <ChevronDown size={14} aria-hidden="true" />
          )}
        </Button>
      </div>
      <section className="replay glass" aria-label="执行回放">
        <div className="replay-toolbar">
          <Button
            className="primary"
            disabled={!events.length}
            aria-label={playing ? "暂停回放" : "播放回放"}
            onClick={() => {
              if (cursor === null || cursor >= events.length - 1) setCursor(0);
              setPlaying((v) => !v);
            }}
          >
            {playing ? "Ⅱ 暂停" : "▷ 回放"}
          </Button>
          <Button
            aria-label="展开回放时间轴"
            aria-expanded={replayOpen}
            onClick={() => setReplayOpen((v) => !v)}
          >
            时间轴 {replayOpen ? "⌄" : "⌃"}
          </Button>
        </div>
        {replayOpen && (
          <div className="replay-expanded">
            <div className="replay-toolbar">
              <Button
                aria-label="上一个事件"
                disabled={!events.length || cursor === 0}
                onClick={() => {
                  setPlaying(false);
                  setCursor((c) => Math.max(0, (c ?? events.length) - 1));
                }}
              >
                上一步
              </Button>
              <Button
                aria-label="下一个事件"
                disabled={!events.length || cursor === events.length - 1}
                onClick={() => {
                  setPlaying(false);
                  setCursor((c) => Math.min(events.length - 1, (c ?? -1) + 1));
                }}
              >
                下一步
              </Button>
              <label className="speed">
                <span>速度</span>
                <Select
                  label="回放速度"
                  value={String(speed)}
                  onValueChange={(value) => setSpeed(Number(value))}
                  options={[0.5, 1, 2, 4].map((n) => ({ value: String(n), label: n + "×" }))}
                />
              </label>
              <Button
                className={cursor === null ? "live active" : "live"}
                onClick={() => {
                  setCursor(null);
                  setPlaying(false);
                }}
              >
                回到实时
              </Button>
            </div>
            <Slider
              aria-label="回放进度"
              disabled={!events.length}
              min="0"
              max={Math.max(0, events.length - 1)}
              value={cursor ?? Math.max(0, events.length - 1)}
              onChange={(e) => {
                setPlaying(false);
                setCursor(Number(e.target.value));
              }}
            />
            <div className="event-caption">
              <span>
                {view.event
                  ? `${view.event.kind === "mention" ? "交流" : labels[view.event.status] || "任务"} · ${view.event.title}`
                  : "尚未产生执行记录"}
              </span>
              <small>
                {cursor === null ? "实时" : `${cursor + 1} / ${events.length}`}{" "}
                {view.event ? new Date(view.event.at).toLocaleTimeString("zh-CN") : ""}
              </small>
            </div>
            {!data.run?.timeline?.length && events.length > 0 && (
              <small className="approximate">
                旧会话按消息起止时间还原，部分调度过程可能未记录。
              </small>
            )}
          </div>
        )}
      </section>
      {tasksOpen && (
        <section className="members glass assignment-board" aria-label="角色任务分工">
          <div className="section-heading">
            <h2>工作流水线</h2>
            <span>
              {view.run?.tasks.filter((t) => t.status === "completed").length || 0} 项完成
            </span>
          </div>
          <div className="dispatch-overview">
            <p>
              <strong>总调度 · {coordinator?.name || "正在确定"}</strong>
              {reviewer && <span> · 复核 · {reviewer.name}</span>}
            </p>
            {planning && (
              <>
                <p>
                  {kindLabels[planning.kind] || planning.kind}
                  {planning.complexity ? ` · ${complexityLabels[planning.complexity]}任务` : ""}
                </p>
                <details>
                  <summary>选人与分工依据</summary>
                  <p>{planning.reason}</p>
                </details>
                {planning.brief && (
                  <details>
                    <summary>全局工作简报</summary>
                    <p>{planning.brief}</p>
                  </details>
                )}
              </>
            )}
          </div>
          <ResourceDeliveries resources={data?.resources || []} />
          <Pipeline
            view={view}
            onSelect={(id) => {
              setSelected(id);
              setTasksOpen(false);
            }}
          />
        </section>
      )}
      {membersOpen && (
        <section className="members glass" aria-label="办公室员工">
          <div className="section-heading">
            <h2>实际参与的角色</h2>
            <span>
              {view.roles.length} / {data.availableRoleCount || view.roles.length} 个可用角色
            </span>
          </div>
          <div className="member-list">
            {view.roles.map((r, i) => {
              const a = roleState(view, r.id);
              return (
                <Button
                  key={r.id}
                  aria-pressed={selected === r.id}
                  className={"member " + (selected === r.id ? "selected" : "")}
                  onClick={() => {
                    setSelected(r.id);
                    setMembersOpen(false);
                  }}
                >
                  <span className="avatar" style={{ "--member": colors[i % colors.length] }}>
                    <i />
                    <i />
                  </span>
                  <span>
                    <strong>
                      {r.name}
                      {r.id === view.run?.coordinatorId && (
                        <span className="coordinator-badge">总调度</span>
                      )}
                    </strong>
                    <small>
                      {a.label} · {a.detail}
                    </small>
                  </span>
                  <span className="member-count">
                    {a.tasks.filter((t) => t.status === "completed").length}/{a.tasks.length}
                  </span>
                </Button>
              );
            })}
          </div>
        </section>
      )}
      {role && (
        <section className="detail glass" aria-label="员工执行详情" tabIndex={-1}>
          <div className="section-heading">
            <div>
              <span className="eyebrow">MEMBER FILE</span>
              <h2>
                {role.name}
                {role.id === view.run?.coordinatorId && (
                  <span className="coordinator-badge">总调度</span>
                )}
              </h2>
            </div>
            <Button
              aria-label="关闭员工详情"
              title="关闭员工详情"
              className="icon-button"
              onClick={() => setSelected("")}
            >
              <X size={18} />
            </Button>
          </div>
          <p className="detail-status">
            {info.label} · {info.detail}
          </p>
          {info.tasks.length ? (
            info.tasks.map((t) => (
              <article key={t.id} className="task">
                <span className={"task-status " + t.status}>{labels[t.status]}</span>
                <h3>{t.title}</h3>
                <small>{labels[t.phase]}</small>
                {t.handoffFrom?.length > 0 && (
                  <p>
                    任务来源：
                    {t.handoffFrom
                      .map((id) => view.run.tasks.find((x) => x.id === id)?.title || id)
                      .join("、")}
                  </p>
                )}
                {t.contextSources?.length > 0 && (
                  <details>
                    <summary>任务上下文 · {t.contextSources.length} 项来源</summary>
                    <p>独立执行上下文；先理解全局工作简报与交付链，其他共享信息按需召回。</p>
                    <small>{t.contextSources.map(contextLabel).join(" · ")}</small>
                  </details>
                )}
                {t.waitingReason && <p>{t.waitingReason}</p>}
                {t.dependsOn?.length > 0 && (
                  <p>
                    前置任务：
                    {t.dependsOn
                      .map((id) => view.run.tasks.find((x) => x.id === id)?.title || id)
                      .join("、")}
                  </p>
                )}
                {t.instruction && (
                  <details>
                    <summary>任务说明</summary>
                    <p>{t.instruction}</p>
                  </details>
                )}
                {view.messages
                  .filter((m) => m.taskId === t.id)
                  .map((m) => (
                    <details key={m.id}>
                      <summary>
                        {m.name || role.name} · {m.finishedAt ? "查看执行输出" : "执行中"}
                      </summary>
                      <pre>{m.text || "暂无文字输出"}</pre>
                      {m.tools?.map((tool) => (
                        <p key={tool.id}>
                          {tool.name} · {tool.status}
                        </p>
                      ))}
                    </details>
                  ))}
              </article>
            ))
          ) : (
            <p>这位成员暂时还没有分配到任务。</p>
          )}
          {view.run?.artifacts
            ?.filter((a) => a.roleId === role.id)
            .map((a, i) => (
              <article className="task" key={i}>
                <h3>{a.title}</h3>
                <p>{a.summary}</p>
                <small>{a.path}</small>
              </article>
            ))}
        </section>
      )}
    </main>
  );
}
createRoot(document.getElementById("root")).render(<App />);
