import { Empty } from "@lumo/ui";
import { Button as UiButton, Input as UiInput } from "@lumo/ui";
import { GraphCanvas } from "./GraphCanvas";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  BrainCircuit,
  Check,
  ChevronLeft,
  ChevronRight,
  CircleHelp,
  ExternalLink,
  GitBranch,
  List,
  Loader2,
  Pin,
  RefreshCw,
  Settings2,
  Trash2,
  X,
} from "lucide-react";
import { call, desktop, errorText } from "../lib/bridge";
import { useHub } from "../lib/store";
import {
  memoryGraph,
  memoryKind,
  memoryState,
  type MemoryDetail,
  type MemoryOverview,
  type MemorySettings as Settings,
} from "../lib/memory";
import { ManagementSearch } from "./ManagementSearch";
import { Modal } from "./Modal";
import { Select } from "./Select";
import "../memory.css";

const date = (time: number) =>
  new Date(time).toLocaleString("zh-CN", { hour12: false });
export function MemorySettings() {
  const profiles = useHub((s) => s.profiles);
  const [data, setData] = useState<MemoryOverview>();
  const [query, setQuery] = useState(""),
    [scope, setScope] = useState("*"),
    [kind, setKind] = useState(""),
    [state, setState] = useState(""),
    [page, setPage] = useState(0);
  const [selected, setSelected] = useState(""),
    [detail, setDetail] = useState<MemoryDetail>();
  const [view, setView] = useState<"graph" | "list">("graph");
  const [settings, setSettings] = useState<Settings>(),
    [confirm, setConfirm] = useState<{
      id?: string;
      facts?: number;
      turns?: number;
    }>();
  const [error, setError] = useState(""),
    [busy, setBusy] = useState(false),
    [loading, setLoading] = useState(true);
  const request = useRef(0),
    detailRequest = useRef(0);
  const load = useCallback(async () => {
    const id = ++request.current;
    try {
      const value = await call<MemoryOverview>("memory_overview", {
        filter: {
          query,
          scope: scope === "*" ? null : scope,
          kind,
          state,
          page,
        },
      });
      if (id === request.current) {
        setData(value);
        setError("");
      }
    } catch (e) {
      if (id === request.current) setError(errorText(e));
    } finally {
      if (id === request.current) setLoading(false);
    }
  }, [query, scope, kind, state, page]);
  useEffect(() => {
    setLoading(true);
    const timer = window.setTimeout(() => void load(), 180);
    return () => {
      window.clearTimeout(timer);
      request.current++;
    };
  }, [load]);
  useEffect(() => {
    if (!desktop) return;
    let gone = false,
      unlisten: (() => void) | undefined;
    void import("@tauri-apps/api/event").then(async ({ listen }) => {
      const off = await listen("memory-changed", () => void load());
      if (gone) off();
      else unlisten = off;
    });
    return () => {
      gone = true;
      unlisten?.();
    };
  }, [load]);
  useEffect(() => {
    const id = ++detailRequest.current;
    setDetail(undefined);
    if (!selected.startsWith("fact:") && !selected.startsWith("turn:")) return;
    void call<MemoryDetail>("memory_detail", { id: selected })
      .then((v) => {
        if (id === detailRequest.current) setDetail(v);
      })
      .catch((e) => {
        if (id === detailRequest.current) setError(errorText(e));
      });
  }, [selected, data]);
  const graph = useMemo(() => (data ? memoryGraph(data) : undefined), [data]);
  const nodes = useMemo(
    () => new Map(graph?.nodes.map((n) => [n.id, n])),
    [graph],
  );
  const selectedLinks = new Set(
    graph?.edges
      .filter((e) => e.source === selected || e.target === selected)
      .flatMap((e) => [e.source, e.target]),
  );
  async function action(job: () => Promise<unknown>, message = "") {
    setBusy(true);
    setError("");
    try {
      await job();
      if (message) useHub.getState().notify(message);
      await load();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  }
  function filter(update: () => void) {
    setPage(0);
    setSelected("");
    update();
  }
  function openSource(sessionId: string, messageId: string) {
    const hub = useHub.getState();
    const session = hub.sessions.find((s) => s.id === sessionId);
    if (!session) {
      setError("原会话已移除；这里仍保留脱敏后的记忆来源。");
      return;
    }
    useHub.setState({
      page: "workbench",
      activeSession: session.id,
      activeWorkspace: session.workspaceId,
    });
    window.setTimeout(() => {
      const element =
        document.getElementById(`message-${messageId}`) ||
        document.querySelector(`[data-message-id="${CSS.escape(messageId)}"]`);
      element?.scrollIntoView({ block: "center", behavior: "smooth" });
    }, 120);
  }
  return (
    <section className="memory-settings" aria-label="会话记忆管理">
      <div className="settings-heading">
        <div>
          <h1>
            <BrainCircuit size={22} />
            会话记忆
          </h1>
          <p>
            已收录的偏好与约定在同类任务中自动召回；执行场景由 Agent
            按需检索。点击节点查看来源、使用次数，或停用与清理记忆。
          </p>
        </div>
        <div className="memory-actions">
          <UiButton
            className="secondary"
            disabled={busy || !data}
            onClick={() => setSettings(data!.settings)}
          >
            <Settings2 size={15} />
            记忆设置
          </UiButton>
          <UiButton
            className="icon-button"
            aria-label="刷新记忆"
            disabled={loading}
            onClick={() => void load()}
          >
            <RefreshCw size={16} />
          </UiButton>
        </div>
      </div>
      {error && (
        <div className="memory-alert" role="alert">
          {error}
        </div>
      )}

      {data && (
        <>
          <div className="memory-metrics">
            <div>
              <span>已收录记忆</span>
              <strong>{data.stats.active}</strong>
            </div>
            <div>
              <span>待确认</span>
              <strong>{data.stats.candidates}</strong>
            </div>
            <div>
              <span>执行场景</span>
              <strong>{data.stats.turns}</strong>
            </div>
            <div>
              <span>最近召回 / 预算</span>
              <strong>
                {data.stats.recallTokens}{" "}
                <small>/ {data.settings.recallBudget}</small>
              </strong>
              <span>估算词元，非账单用量</span>
            </div>
          </div>
          {(!data.settings.enabled || !data.settings.recallEnabled) && (
            <p className="memory-mode">
              {!data.settings.enabled ? "自动收集已关闭。" : ""}
              {!data.settings.recallEnabled ? "Agent 记忆召回已关闭。" : ""}
              已有记忆仍可查看和清理。
            </p>
          )}
          <div className="memory-toolbar">
            <ManagementSearch
              label="搜索记忆与执行场景"
              value={query}
              onChange={(v) => filter(() => setQuery(v))}
            />
            <Select
              label="记忆项目"
              value={scope}
              onValueChange={(v) => filter(() => setScope(v))}
              options={[
                { value: "*", label: "全部项目" },
                { value: "", label: "全局偏好" },
                ...data.projects.map((p) => ({ value: p.id, label: p.name })),
              ]}
            />
            <Select
              label="记忆类型"
              value={kind}
              onValueChange={(v) => filter(() => setKind(v))}
              options={[
                { value: "", label: "全部类型" },
                ...["persona", "instruction", "episodic"].map((v) => ({
                  value: v,
                  label: memoryKind(v),
                })),
              ]}
            />
            <Select
              label="记忆状态"
              value={state}
              onValueChange={(v) => filter(() => setState(v))}
              options={[
                { value: "", label: "全部状态" },
                ...["active", "candidate", "disabled"].map((v) => ({
                  value: v,
                  label: memoryState(v),
                })),
              ]}
            />
          </div>
          <div className="memory-viewbar">
            <div role="group" aria-label="记忆显示方式">
              <UiButton
                className={view === "graph" ? "active" : ""}
                aria-pressed={view === "graph"}
                onClick={() => setView("graph")}
              >
                <GitBranch size={14} />
                关系图谱
              </UiButton>
              <UiButton
                className={view === "list" ? "active" : ""}
                aria-pressed={view === "list"}
                onClick={() => setView("list")}
              >
                <List size={14} />
                记忆列表
              </UiButton>
            </div>
            <UiButton
              className="secondary"
              disabled={busy}
              onClick={() =>
                void action(async () => {
                  const result = await call<{ facts: number; turns: number }>(
                    "memory_prune",
                    { apply: false },
                  );
                  setConfirm(result);
                })
              }
            >
              <Trash2 size={14} />
              清理过期记忆
            </UiButton>
          </div>
          {loading && !graph ? (
            <div className="memory-empty">
              <Loader2 className="spin" />
              正在读取记忆
            </div>
          ) : !data.facts.length && !data.turns.length ? (
            <Empty title={query || scope !== "*" || state || kind ? "没有匹配的记忆" : "从下一次对话开始积累"} description={query || scope !== "*" || state || kind ? "试试调整筛选条件。" : "长期偏好和确认后的记忆会保留在这里。"} />
          ) : (
            <div
              className={`memory-workspace ${selected ? "with-detail" : ""}`}
            >
              {view === "graph" && graph ? (
                <div
                  className="memory-graph"
                  tabIndex={0}
                  aria-label="记忆关系图谱，可滚动查看"
                >
                  <GraphCanvas
                    width={graph.width}
                    height={graph.height}
                    label="记忆图谱"
                  >
                    <svg
                      width={graph.width}
                      height={graph.height}
                      viewBox={`0 0 ${graph.width} ${graph.height}`}
                      role="group"
                      aria-label="用户、项目、场景与事实关系"
                    >
                      <g aria-hidden="true">
                        {graph.edges.map((edge, i) => {
                          const a = nodes.get(edge.source)!,
                            b = nodes.get(edge.target)!;
                          return (
                            <path
                              key={i}
                              className={
                                selected &&
                                selectedLinks.has(a.id) &&
                                selectedLinks.has(b.id)
                                  ? "highlight"
                                  : ""
                              }
                              d={`M${a.x + 76},${a.y} C${(a.x + b.x) / 2},${a.y} ${(a.x + b.x) / 2},${b.y} ${b.x - 82},${b.y}`}
                            />
                          );
                        })}
                      </g>
                      {graph.nodes.map((node) => (
                        <g
                          key={node.id}
                          className={`memory-node ${node.kind} ${node.state || ""} ${selected === node.id ? "selected" : ""}`}
                          role="button"
                          tabIndex={0}
                          aria-label={`${node.subtitle}：${node.label}`}
                          aria-pressed={selected === node.id}
                          onClick={() => setSelected(node.id)}
                          onKeyDown={(e) => {
                            if (e.key === "Enter" || e.key === " ") {
                              e.preventDefault();
                              setSelected(node.id);
                            }
                          }}
                          transform={`translate(${node.x},${node.y})`}
                        >
                          <title>{node.label}</title>
                          <rect
                            x="-82"
                            y="-26"
                            width="164"
                            height="52"
                            rx="10"
                          />
                          <text x="-68" y="-3">
                            {Array.from(node.label.replace(/\s+/g, " "))
                              .slice(0, 12)
                              .join("")}
                            {node.label.length > 12 ? "…" : ""}
                          </text>
                          <text x="-68" y="16" className="subtitle">
                            {Array.from(node.subtitle).slice(0, 17).join("")}
                          </text>
                        </g>
                      ))}
                    </svg>
                  </GraphCanvas>
                  <div className="memory-legend">
                    <span>用户画像</span>
                    <span>项目</span>
                    <span>执行场景</span>
                    <span>事实与约定</span>
                  </div>
                </div>
              ) : (
                <div className="memory-list">
                  {data.facts.map((f) => (
                    <UiButton
                      className={selected === `fact:${f.id}` ? "active" : ""}
                      key={f.id}
                      onClick={() => setSelected(`fact:${f.id}`)}
                    >
                      <span className={`memory-status ${f.state}`}>
                        {memoryState(f.state)}
                      </span>
                      <strong>{f.content}</strong>
                      <small>
                        {memoryKind(f.kind)} ·{" "}
                        {f.scope
                          ? data.projects.find((p) => p.id === f.scope)?.name ||
                            "当前项目"
                          : "全局"}
                        {f.pinned ? " · 已固定" : ""}
                      </small>
                    </UiButton>
                  ))}
                  {!kind &&
                    !state &&
                    data.turns.map((turn) => (
                      <UiButton
                        key={"turn:" + turn.id}
                        className={
                          selected === "turn:" + turn.id ? "active" : ""
                        }
                        onClick={() => setSelected("turn:" + turn.id)}
                      >
                        <span className="memory-status">
                          执行场景 · {date(turn.createdAt)}
                        </span>
                        <strong title={turn.userText || "无文本任务"}>
                          {turn.userText || "无文本任务"}
                        </strong>
                        <small>{turn.project} · 点击查看摘要、工具及来源</small>
                      </UiButton>
                    ))}
                </div>
              )}
              {selected && (
                <aside className="memory-detail" aria-label="记忆详情">
                  <header>
                    <h3>
                      {detail?.kind === "fact"
                        ? "记忆详情"
                        : detail?.kind === "turn"
                          ? "执行场景"
                          : selected === "profile"
                            ? "用户画像"
                            : "项目记忆"}
                    </h3>
                    <UiButton
                      className="icon-button"
                      aria-label="关闭记忆详情"
                      onClick={() => setSelected("")}
                    >
                      <X size={16} />
                    </UiButton>
                  </header>
                  {selected === "profile" ? (
                    <>
                      <p>
                        由已确认的用户偏好与长期约定组成。当前用户请求始终优先。
                      </p>
                      <p>
                        全局记忆可以跨项目使用；项目事实和执行摘要只在对应项目中检索。
                      </p>
                    </>
                  ) : selected.startsWith("project:") ? (
                    <>
                      <p>{nodes.get(selected)?.label}</p>
                      <p>
                        项目内的执行场景与事实可相互追溯。点击场景或事实查看原话、执行摘要与关联会话。
                      </p>
                    </>
                  ) : !detail ? (
                    <Loader2 className="spin" />
                  ) : (
                    <>
                      {detail.fact && (
                        <>
                          <div className="memory-detail-tags">
                            <span>{memoryKind(detail.fact.kind)}</span>
                            <span>{memoryState(detail.fact.state)}</span>
                            <span>{detail.fact.scope ? "项目内" : "全局"}</span>
                          </div>
                          <p className="memory-detail-content">
                            {detail.fact.content}
                          </p>
                          <dl>
                            <dt>收录时间</dt>
                            <dd>{date(detail.fact.createdAt)}</dd>
                            <dt>召回次数</dt>
                            <dd>{detail.fact.uses}</dd>
                            <dt>来源可信度</dt>
                            <dd>
                              {detail.fact.confidence === 1
                                ? "明确的用户原话"
                                : "模型提议，需核对来源"}
                            </dd>
                          </dl>
                          <div className="memory-actions">
                            <UiButton
                              className="secondary"
                              disabled={busy}
                              onClick={() =>
                                void action(() =>
                                  call("memory_mutate", {
                                    id: selected,
                                    action:
                                      detail.fact!.state === "active"
                                        ? "disable"
                                        : "accept",
                                  }),
                                )
                              }
                            >
                              <Check size={14} />
                              {detail.fact.state === "active"
                                ? "停用召回"
                                : "确认收录"}
                            </UiButton>
                            <UiButton
                              className="secondary"
                              disabled={busy}
                              onClick={() =>
                                void action(() =>
                                  call("memory_mutate", {
                                    id: selected,
                                    action: detail.fact!.pinned
                                      ? "unpin"
                                      : "pin",
                                  }),
                                )
                              }
                            >
                              <Pin size={14} />
                              {detail.fact.pinned ? "取消固定" : "固定"}
                            </UiButton>
                          </div>
                          {detail.evidence?.map((e) => (
                            <div className="memory-evidence" key={e.id}>
                              <h4>用户原话</h4>
                              <blockquote>{e.quote}</blockquote>
                              <small>
                                {e.project} · {date(e.createdAt)}
                              </small>
                              <UiButton
                                className="secondary"
                                onClick={() =>
                                  openSource(e.sessionId, e.messageId)
                                }
                              >
                                <ExternalLink size={13} />
                                查看原会话
                              </UiButton>
                            </div>
                          ))}
                        </>
                      )}
                      {detail.turn && (
                        <>
                          <p className="memory-detail-content">
                            {detail.turn.userText}
                          </p>
                          <small>
                            {detail.turn.project} ·{" "}
                            {date(detail.turn.createdAt)}
                          </small>
                          <h4>执行摘要</h4>
                          <p className="memory-summary">
                            {detail.turn.assistantText || "暂无回复摘要"}
                          </p>
                          <p className="memory-mode">
                            摘要来自 Agent
                            的实际输出，涉及结果时仍需核验当前状态。
                          </p>
                          <h4>工具活动</h4>
                          <div className="memory-tool-tags">
                            {(
                              JSON.parse(detail.turn.tools) as {
                                name: string;
                              }[]
                            ).map((t, i) => (
                              <span key={i}>{t.name}</span>
                            ))}
                          </div>
                          {detail.turn.detail && (
                            <div className="memory-alert">
                              {detail.turn.detail}
                              <UiButton
                                className="secondary"
                                disabled={busy}
                                onClick={() =>
                                  void action(
                                    () =>
                                      call("memory_mutate", {
                                        id: selected,
                                        action: "retry",
                                      }),
                                    "已安排重新分析",
                                  )
                                }
                              >
                                重试分析
                              </UiButton>
                            </div>
                          )}
                          <UiButton
                            className="secondary"
                            onClick={() =>
                              openSource(
                                detail.turn!.sessionId,
                                detail.turn!.messageId,
                              )
                            }
                          >
                            <ExternalLink size={13} />
                            查看原会话
                          </UiButton>
                        </>
                      )}
                      <UiButton
                        className="secondary danger"
                        disabled={busy}
                        onClick={() => setConfirm({ id: selected })}
                      >
                        <Trash2 size={14} />
                        {detail.kind === "fact"
                          ? "删除这条记忆"
                          : "删除场景与独有记忆"}
                      </UiButton>
                    </>
                  )}
                </aside>
              )}
            </div>
          )}
          <footer className="memory-footer">
            <span>
              当前展示 {data.facts.length} / {data.total} 条事实、
              {data.turns.length} 个场景。未确认与已停用的记忆不进入上下文。
            </span>
            <div>
              <UiButton
                className="icon-button"
                aria-label="上一页记忆"
                disabled={page === 0}
                onClick={() => {
                  setPage(page - 1);
                  setSelected("");
                }}
              >
                <ChevronLeft size={16} />
              </UiButton>
              <span>第 {page + 1} 页</span>
              <UiButton
                className="icon-button"
                aria-label="下一页记忆"
                disabled={
                  (page + 1) * 40 >= data.total &&
                  (data.sceneTotal !== undefined
                    ? (page + 1) * 20 >= data.sceneTotal
                    : data.turns.length < 20)
                }
                onClick={() => {
                  setPage(page + 1);
                  setSelected("");
                }}
              >
                <ChevronRight size={16} />
              </UiButton>
            </div>
          </footer>
          <p className="memory-footnote">
            <CircleHelp size={14} />
            采用 TencentDB Agent Memory
            的分层提取与按需召回设计。数据保存在本机；未选择分析模型时，不会额外调用远程模型。
          </p>
        </>
      )}
      {!data && loading && (
        <div className="memory-empty">
          <Loader2 className="spin" />
          正在读取本地记忆
        </div>
      )}
      {settings && (
        <Modal title="记忆设置" onClose={() => setSettings(undefined)}>
          <form
            className="memory-config"
            onSubmit={(e) => {
              e.preventDefault();
              void action(async () => {
                await call("memory_configure", { settings });
                setSettings(undefined);
              }, "记忆设置已保存");
            }}
          >
            <label className="memory-toggle">
              <span>
                <strong>自动收集会话记忆</strong>
                <small>
                  只收集开启后的新任务；不复制思考过程、原始工具日志和敏感配置。
                </small>
              </span>
              <UiInput
                type="checkbox"
                checked={settings.enabled}
                onChange={(e) =>
                  setSettings({ ...settings, enabled: e.target.checked })
                }
              />
            </label>
            <label className="memory-toggle">
              <span>
                <strong>允许 Agent 按需召回</strong>
                <small>当前需求和项目规则优先于历史记忆。</small>
              </span>
              <UiInput
                type="checkbox"
                checked={settings.recallEnabled}
                onChange={(e) =>
                  setSettings({ ...settings, recallEnabled: e.target.checked })
                }
              />
            </label>
            <label className="memory-toggle">
              <span>
                <strong>精简已索引的早期对话</strong>
                <small>
                  仅在创建新的 Agent
                  上下文时生效；保留最近完整对话，早期场景按需读取。含附件或未索引的历史会继续保留。
                </small>
              </span>
              <UiInput
                type="checkbox"
                checked={settings.compactHistory}
                onChange={(e) =>
                  setSettings({ ...settings, compactHistory: e.target.checked })
                }
              />
            </label>
            <label>
              模型辅助分析
              <Select
                label="记忆分析模型"
                value={settings.extractionProfileId}
                onValueChange={(v) =>
                  setSettings({ ...settings, extractionProfileId: v })
                }
                options={[
                  { value: "", label: "本地收集，不额外调用模型" },
                  ...profiles.map((p) => ({ value: p.id, label: p.name })),
                ]}
              />
            </label>
            <p>
              选择模型后，脱敏的用户原话和简短执行摘要会发送到该模型进行事实提取，可能产生调用费用。模型提出的记忆在确认后参与召回。
            </p>
            <label>
              单次召回预算（估算词元）
              <UiInput
                type="number"
                min="128"
                max="2000"
                value={settings.recallBudget}
                onChange={(e) =>
                  setSettings({
                    ...settings,
                    recallBudget: Number(e.target.value),
                  })
                }
              />
            </label>
            <label>
              过期清理周期（天）
              <UiInput
                type="number"
                min="7"
                max="365"
                value={settings.retentionDays}
                onChange={(e) =>
                  setSettings({
                    ...settings,
                    retentionDays: Number(e.target.value),
                  })
                }
              />
            </label>
            <p>
              仅清理过期的未确认记忆、停用记忆及场景。固定记忆和已收录的长期偏好会保留。
            </p>
            <UiButton
              type="button"
              className="secondary"
              disabled={busy}
              onClick={() =>
                void action(async () => {
                  const n = await call<number>("memory_prepare_embeddings");
                  useHub.getState().notify(`已建立 ${n} 条本地语义索引`);
                })
              }
            >
              建立本地语义索引
            </UiButton>
            <small>
              复用知识库已下载的语义模型；模型未准备时，全文检索仍可正常使用。每次最多处理
              100 条。
            </small>
            <div className="memory-actions">
              <UiButton
                className="secondary"
                type="button"
                onClick={() => setSettings(undefined)}
              >
                取消
              </UiButton>
              <UiButton className="primary" type="submit" disabled={busy}>
                {busy && <Loader2 className="spin" size={14} />}保存设置
              </UiButton>
            </div>
          </form>
        </Modal>
      )}
      {confirm && (
        <Modal
          title={confirm.id ? "清理这条记忆" : "清理过期记忆"}
          onClose={() => setConfirm(undefined)}
        >
          <div className="memory-config">
            <p>
              {confirm.id
                ? "这会移除记忆及关联索引，并阻止相同内容被自动重新收录。原会话不会删除。删除场景会同时移除只来自该场景的记忆。"
                : `将清理 ${confirm.facts} 条过期记忆和 ${confirm.turns} 个过期场景，固定的记忆与长期偏好会保留。`}
            </p>
            <div className="memory-actions">
              <UiButton
                className="secondary"
                onClick={() => setConfirm(undefined)}
              >
                取消
              </UiButton>
              <UiButton
                className="secondary danger"
                disabled={
                  busy || (!confirm.id && !confirm.facts && !confirm.turns)
                }
                onClick={() =>
                  void action(async () => {
                    if (confirm.id) {
                      await call("memory_mutate", {
                        id: confirm.id,
                        action: "delete",
                      });
                      setSelected("");
                    } else await call("memory_prune", { apply: true });
                    setConfirm(undefined);
                  }, "记忆已清理")
                }
              >
                确认清理
              </UiButton>
            </div>
          </div>
        </Modal>
      )}
    </section>
  );
}
