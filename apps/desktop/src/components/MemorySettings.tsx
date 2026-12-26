import { getLocale, t as translate } from "../lib/i18n";
import { RefreshButton } from "./RefreshButton";
import { MessageFeedback, Empty } from "@lumo/ui";
import { Button as UiButton, Input as UiInput } from "@lumo/ui";
import { GraphCanvas } from "./GraphCanvas";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  BrainCircuit,
  Check,
  ChevronLeft,
  ChevronRight,
  ExternalLink,
  GitBranch,
  List,
  Loader2,
  Pin,
  Settings2,
  Trash2,
  X,
} from "lucide-react";
import { call, desktop, errorText } from "../lib/bridge";
import { useHub } from "../lib/store";
import { revealHistoryMessage } from "../lib/message-focus";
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
import "../memory.less";

const date = (time: number) => new Date(time).toLocaleString(getLocale(), { hour12: false });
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
  const nodes = useMemo(() => new Map(graph?.nodes.map((n) => [n.id, n])), [graph]);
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
      setError(
        translate(
          "原会话已移除；这里仍保留脱敏后的记忆来源。",
          "The original session was removed; the source of memory after desensitization remains.",
        ),
      );
      return;
    }
    useHub.setState({
      page: "workbench",
      activeSession: session.id,
      activeWorkspace: session.workspaceId,
    });
    revealHistoryMessage(session.id, messageId);
  }
  return (
    <section
      className="memory-settings"
      aria-label={translate("会话记忆管理", "Manage session memory")}
    >
      <div className="settings-heading">
        <div>
          <h1>
            <BrainCircuit size={22} />
            {translate("会话记忆", "Session memory")}
          </h1>
        </div>
        <div className="memory-actions">
          <UiButton
            className="secondary"
            disabled={busy || !data}
            onClick={() => setSettings(data!.settings)}
          >
            <Settings2 size={15} />
            {translate("记忆设置", "Memory Settings")}
          </UiButton>
          <RefreshButton
            title={translate("刷新记忆", "Refresh Memory")}
            size={16}
            loading={loading}
            onRefresh={load}
          />
        </div>
      </div>
      {error && <MessageFeedback>{error}</MessageFeedback>}

      {data && (
        <>
          <div className="memory-metrics">
            <div>
              <span>{translate("已收录记忆", "Memory recorded")}</span>
              <strong>{data.stats.active}</strong>
            </div>
            <div>
              <span>{translate("待确认", "Awaiting confirmation")}</span>
              <strong>{data.stats.candidates}</strong>
            </div>
            <div>
              <span>{translate("执行场景", "Execution Scenario")}</span>
              <strong>{data.stats.turns}</strong>
              {data.stats.summaries !== undefined ? (
                <span>
                  {data.stats.summaries}
                  {translate(" 个已整理摘要", " Number of summaries")}
                </span>
              ) : null}
            </div>
            <div>
              <span>{translate("最近自动召回 / 预算", "Recent auto recall / budget")}</span>
              <strong>
                {data.stats.recallTokens} <small>/ {data.settings.recallBudget}</small>
              </strong>
              <span>
                {translate("估算词元，非账单用量", "Estimating tokens, non-billing usage")}
              </span>
            </div>
          </div>
          {(!data.settings.enabled || !data.settings.recallEnabled) && (
            <p className="memory-mode">
              {!data.settings.enabled
                ? translate("自动收集已关闭。", "Auto-collecting when closed")
                : ""}
              {!data.settings.recallEnabled
                ? translate("Agent 记忆召回已关闭。", "MemorySettings Agent memory recall has been disabled")
                : ""}
              {translate("已有记忆仍可查看和清理。", " MemorySettings Memories still available for viewing and cleaning")}
            </p>
          )}
          <div className="memory-toolbar">
            <ManagementSearch
              label={translate("搜索记忆与执行场景", "Search memory and execution scenarios")}
              value={query}
              onChange={(v) => filter(() => setQuery(v))}
            />
            <Select
              label={translate("记忆项目", "Memory Project")}
              value={scope}
              onValueChange={(v) => filter(() => setScope(v))}
              options={[
                { value: "*", label: translate("全部项目", "MemorySettings all projects") },
                { value: "", label: translate("全局偏好", "Global Preferences") },
                ...data.projects.map((p) => ({ value: p.id, label: p.name })),
              ]}
            />
            <Select
              label={translate("记忆类型", "Memory type")}
              value={kind}
              onValueChange={(v) => filter(() => setKind(v))}
              options={[
                { value: "", label: translate("全部类型", "All Types") },
                ...["persona", "instruction", "episodic"].map((v) => ({
                  value: v,
                  label: memoryKind(v),
                })),
              ]}
            />
            <Select
              label={translate("记忆状态", "Memory state")}
              value={state}
              onValueChange={(v) => filter(() => setState(v))}
              options={[
                { value: "", label: translate("全部状态", "All Status") },
                ...["active", "candidate", "disabled"].map((v) => ({
                  value: v,
                  label: memoryState(v),
                })),
              ]}
            />
          </div>
          <div className="memory-viewbar">
            <div role="group" aria-label={translate("记忆显示方式", "Memory display settings")}>
              <UiButton
                className={view === "graph" ? "active" : ""}
                aria-pressed={view === "graph"}
                onClick={() => setView("graph")}
              >
                <GitBranch size={14} />
                {translate("关系图谱", "Relationship Diagram")}
              </UiButton>
              <UiButton
                className={view === "list" ? "active" : ""}
                aria-pressed={view === "list"}
                onClick={() => setView("list")}
              >
                <List size={14} />
                {translate("记忆列表", "Memory List")}
              </UiButton>
            </div>
            <UiButton
              className="secondary"
              disabled={busy}
              onClick={() =>
                void action(async () => {
                  const result = await call<{ facts: number; turns: number }>("memory_prune", {
                    apply: false,
                  });
                  setConfirm(result);
                })
              }
            >
              <Trash2 size={14} />
              {translate("清理过期记忆", "MemorySettings Clear expired memories")}
            </UiButton>
          </div>
          {loading && !graph ? (
            <div className="memory-empty">
              <Loader2 className="spin" />
              {translate("正在读取记忆", "Reading memory...")}
            </div>
          ) : !data.facts.length && !data.turns.length ? (
            <Empty
              title={
                query || scope !== "*" || state || kind
                  ? translate("没有匹配的记忆", "No matching memory found")
                  : translate("从下一次对话开始积累", "MemorySettings Accumulate from next conversation")
              }
              description={
                query || scope !== "*" || state || kind
                  ? translate("试试调整筛选条件。", "ArchivedSessions Try adjusting filter conditions.")
                  : translate(
                      "长期偏好和确认后的记忆会保留在这里。",
                      "Long-term preferences and post-confirmation memories will remain here.",
                    )
              }
            />
          ) : (
            <div className={`memory-workspace ${selected ? "with-detail" : ""}`}>
              {view === "graph" && graph ? (
                <div
                  className="memory-graph"
                  tabIndex={0}
                  aria-label={translate(
                    "记忆关系图谱，可滚动查看",
                    "MemorySettings Memory relationship graph, scrollable view",
                  )}
                >
                  <GraphCanvas
                    width={graph.width}
                    height={graph.height}
                    label={translate("记忆图谱", "Memory Map")}
                  >
                    <svg
                      width={graph.width}
                      height={graph.height}
                      viewBox={`0 0 ${graph.width} ${graph.height}`}
                      role="group"
                      aria-label={translate(
                        "用户、项目、场景与事实关系",
                        "MemorySettings User, project, scenario, and fact relationships",
                      )}
                    >
                      <g aria-hidden="true">
                        {graph.edges.map((edge, i) => {
                          const a = nodes.get(edge.source)!,
                            b = nodes.get(edge.target)!;
                          return (
                            <path
                              key={i}
                              className={
                                selected && selectedLinks.has(a.id) && selectedLinks.has(b.id)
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
                          <rect x="-82" y="-26" width="164" height="52" rx="10" />
                          <text x="-68" y="-3">
                            {Array.from(node.label.replace(/\s+/g, " ")).slice(0, 12).join("")}
                            {node.label.length > 12 ? "…" : ""}
                          </text>
                          <text x="-68" y="16" className="subtitle">
                            {Array.from(node.subtitle).slice(0, 17).join("")}
                          </text>
                        </g>
                      ))}
                    </svg>
                  </GraphCanvas>
                </div>
              ) : (
                <div className="memory-list">
                  {data.facts.map((f) => (
                    <UiButton
                      className={selected === `fact:${f.id}` ? "active" : ""}
                      key={f.id}
                      onClick={() => setSelected(`fact:${f.id}`)}
                    >
                      <span className={`memory-status ${f.state}`}>{memoryState(f.state)}</span>
                      <strong>{f.content}</strong>
                      <small>
                        {memoryKind(f.kind)} ·{" "}
                        {f.scope
                          ? data.projects.find((p) => p.id === f.scope)?.name ||
                            translate("当前项目", "Current item")
                          : translate("全局", "Global Knowledge Library")}
                        {f.pinned ? translate(" · 已固定", " MemorySettings · Fixed") : ""}
                      </small>
                    </UiButton>
                  ))}
                  {!kind &&
                    !state &&
                    data.turns.map((turn) => (
                      <UiButton
                        key={"turn:" + turn.id}
                        className={selected === "turn:" + turn.id ? "active" : ""}
                        onClick={() => setSelected("turn:" + turn.id)}
                      >
                        <span className="memory-status">
                          {translate("执行场景 · ", "MemorySettings Execute scene · ")}
                          {date(turn.createdAt)}
                        </span>
                        <strong title={turn.userText || translate("无文本任务", "No Text Task")}>
                          {turn.userText || translate("无文本任务", "No Text Task")}
                        </strong>
                        <small>
                          {turn.project}
                          {translate(
                            " · 点击查看摘要、工具及来源",
                            " MemorySettings · Click to view summary, tools, and sources",
                          )}
                        </small>
                      </UiButton>
                    ))}
                </div>
              )}
              {selected && (
                <aside
                  className="memory-detail"
                  aria-label={translate("记忆详情", "Memory Details")}
                >
                  <header>
                    <h3>
                      {detail?.kind === "fact"
                        ? translate("记忆详情", "Memory Details")
                        : detail?.kind === "turn"
                          ? translate("执行场景", "Execution Scenario")
                          : selected === "profile"
                            ? translate("用户画像", "User Images")
                            : translate("项目记忆", "Project memory")}
                    </h3>
                    <UiButton
                      className="icon-button"
                      aria-label={translate("关闭记忆详情", "MemorySettings Close memory details")}
                      onClick={() => setSelected("")}
                    >
                      <X size={16} />
                    </UiButton>
                  </header>
                  {selected === "profile" ? (
                    <>
                      <p>
                        {translate(
                          "由已确认的用户偏好与长期约定组成。当前用户请求始终优先。",
                          "Composed of confirmed user preferences and long-term agreements. Current user requests are always prioritized.",
                        )}
                      </p>
                      <p>
                        {translate(
                          "全局记忆可以跨项目使用；项目事实和执行摘要只在对应项目中检索。",
                          "Global memory can be used across projects; project facts and execution summaries are only searched within the corresponding project.",
                        )}
                      </p>
                    </>
                  ) : selected.startsWith("project:") ? (
                    <>
                      <p>{nodes.get(selected)?.label}</p>
                      <p>
                        {translate(
                          "项目内的执行场景与事实可相互追溯。点击场景或事实查看原话、执行摘要与关联会话。",
                          "Execution scenes and facts within the project can be traced. Clicking on scenes or facts will show the original quote, execution summary, and related conversations.",
                        )}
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
                            <span>
                              {detail.fact.scope
                                ? translate("项目内", "Within the project")
                                : translate("全局", "Global Knowledge Library")}
                            </span>
                          </div>
                          <p className="memory-detail-content">{detail.fact.content}</p>
                          <dl>
                            <dt>{translate("收录时间", "Recording time")}</dt>
                            <dd>{date(detail.fact.createdAt)}</dd>
                            <dt>{translate("召回次数", "Recalls")}</dt>
                            <dd>{detail.fact.uses}</dd>
                            <dt>{translate("来源可信度", "Credibility of sources")}</dt>
                            <dd>
                              {detail.fact.confidence === 1
                                ? translate("明确的用户原话", "MemorySettings Explicit user quote")
                                : translate(
                                    "模型提议，需核对来源",
                                    "MemorySettings Model proposal, needs source verification",
                                  )}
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
                                    action: detail.fact!.state === "active" ? "disable" : "accept",
                                  }),
                                )
                              }
                            >
                              <Check size={14} />
                              {detail.fact.state === "active"
                                ? translate("停用召回", "Disable recall")
                                : translate("确认收录", "Confirm acceptance.")}
                            </UiButton>
                            <UiButton
                              className="secondary"
                              disabled={busy}
                              onClick={() =>
                                void action(() =>
                                  call("memory_mutate", {
                                    id: selected,
                                    action: detail.fact!.pinned ? "unpin" : "pin",
                                  }),
                                )
                              }
                            >
                              <Pin size={14} />
                              {detail.fact.pinned
                                ? translate("取消固定", "Unpin session")
                                : translate("固定", "Pinned")}
                            </UiButton>
                          </div>
                          {detail.evidence?.map((e) => (
                            <div className="memory-evidence" key={e.id}>
                              <h4>{translate("用户原话", "User Original")}</h4>
                              <blockquote>{e.quote}</blockquote>
                              <small>
                                {e.project} · {date(e.createdAt)}
                              </small>
                              <UiButton
                                className="secondary"
                                onClick={() => openSource(e.sessionId, e.messageId)}
                              >
                                <ExternalLink size={13} />
                                {translate("查看原会话", "View Original Session")}
                              </UiButton>
                            </div>
                          ))}
                        </>
                      )}
                      {detail.turn && (
                        <>
                          <p className="memory-detail-content">{detail.turn.userText}</p>
                          <small>
                            {detail.turn.project} · {date(detail.turn.createdAt)}
                          </small>
                          <h4>{translate("执行摘要", "Executive summary")}</h4>
                          <p className="memory-summary">
                            {detail.turn.summary ||
                              detail.turn.assistantText ||
                              translate("暂无回复摘要", "MemorySettings No reply summary")}
                          </p>
                          <p className="memory-mode">
                            {detail.turn.summaryMethod === "agent"
                              ? translate(
                                  "Agent 整理的历史经验，已关联实际完成回执。",
                                  "Agent consolidates historical experiences, associated with actual completion receipts.",
                                )
                              : translate(
                                  "从实际回复中在本地提取的摘要。",
                                  "MemorySettings Summary extracted from actual replies locally",
                                )}
                            {translate(
                              "涉及结果时仍需核验当前状态。",
                              " MemorySettings Still need to verify current state when involving results",
                            )}
                          </p>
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
                                    translate("已安排重新分析", "MemorySettings Scheduled re-analysis"),
                                  )
                                }
                              >
                                {translate("重试分析", "Retry Analysis")}
                              </UiButton>
                            </div>
                          )}
                          <UiButton
                            className="secondary"
                            onClick={() =>
                              openSource(detail.turn!.sessionId, detail.turn!.messageId)
                            }
                          >
                            <ExternalLink size={13} />
                            {translate("查看原会话", "View Original Session")}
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
                          ? translate("删除这条记忆", "MemorySettings Delete this memory")
                          : translate("删除场景与独有记忆", "MemorySettings Delete scene and unique memory")}
                      </UiButton>
                    </>
                  )}
                </aside>
              )}
            </div>
          )}
          <footer className="memory-footer">
            <span>
              {translate("当前展示 ", "Current Presentation ")}
              {data.facts.length} / {data.total}
              {translate(" 条事实、", " It's a fact.")}
              {data.turns.length}
              {translate(
                " 个场景。未确认与已停用的记忆不进入上下文。",
                " a scenario. Unidentified and deactivated memories do not enter the context.",
              )}
            </span>
            <div>
              <UiButton
                className="icon-button"
                aria-label={translate("上一页记忆", "Previous Page Memory")}
                disabled={page === 0}
                onClick={() => {
                  setPage(page - 1);
                  setSelected("");
                }}
              >
                <ChevronLeft size={16} />
              </UiButton>
              <span>
                {translate("第 ", "File Workbench ")}
                {page + 1}
                {translate(" 页", " Page")}
              </span>
              <UiButton
                className="icon-button"
                aria-label={translate("下一页记忆", "Next Page of Memory")}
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
        </>
      )}
      {!data && loading && (
        <div className="memory-empty">
          <Loader2 className="spin" />
          {translate("正在读取本地记忆", "MemorySettings Reading local memory")}
        </div>
      )}
      {settings && (
        <Modal
          title={translate("记忆设置", "Memory Settings")}
          onClose={() => setSettings(undefined)}
        >
          <form
            className="memory-config"
            onSubmit={(e) => {
              e.preventDefault();
              void action(
                async () => {
                  await call("memory_configure", { settings });
                  setSettings(undefined);
                },
                translate("记忆设置已保存", "MemorySettings Memory settings saved"),
              );
            }}
          >
            <label className="memory-toggle">
              <span>
                <strong>
                  {translate("自动收集会话记忆", "MemorySettings Auto collect session memory")}
                </strong>
                <small>
                  {translate(
                    "仅收集新任务，不保存思考过程、原始工具日志或敏感配置。",
                    "Only collects new tasks, does not save thinking processes, original tool logs, or sensitive configurations.",
                  )}
                </small>
              </span>
              <UiInput
                type="checkbox"
                checked={settings.enabled}
                onChange={(e) => setSettings({ ...settings, enabled: e.target.checked })}
              />
            </label>
            <label className="memory-toggle">
              <span>
                <strong>
                  {translate("允许 Agent 按需召回", "MemorySettings Allow Agent to recall on demand")}
                </strong>
                <small>
                  {translate(
                    "当前需求和项目规则优先于历史记忆。",
                    "MemorySettings Current needs and project rules take precedence over historical memories",
                  )}
                </small>
              </span>
              <UiInput
                type="checkbox"
                checked={settings.recallEnabled}
                onChange={(e) => setSettings({ ...settings, recallEnabled: e.target.checked })}
              />
            </label>
            <label className="memory-toggle">
              <span>
                <strong>
                  {translate("精简已索引的早期对话", "MemorySettings Simplify indexed early dialog")}
                </strong>
                <small>
                  {translate(
                    "仅对新建上下文生效；保留近期完整对话、附件和未索引记录。",
                    "Only effective for new contexts; retains recent complete conversations, attachments, and unindexed records.",
                  )}
                </small>
              </span>
              <UiInput
                type="checkbox"
                checked={settings.compactHistory}
                onChange={(e) => setSettings({ ...settings, compactHistory: e.target.checked })}
              />
            </label>
            <label>
              {translate("模型辅助分析", "MemorySettings Model-assisted analysis")}
              <Select
                label={translate("记忆分析模型", "MemorySettings Memory analysis model")}
                value={settings.extractionProfileId}
                onValueChange={(v) => setSettings({ ...settings, extractionProfileId: v })}
                options={[
                  {
                    value: "",
                    label: translate(
                      "本地整理与召回，不额外调用模型",
                      "MemorySettings Local indexing and recall without additional model calls",
                    ),
                  },
                  ...profiles.map((p) => ({ value: p.id, label: p.name })),
                ]}
              />
            </label>
            {settings.extractionProfileId && (
              <p>
                {translate(
                  "脱敏的用户原话和执行摘要会发送至所选模型，可能产生费用；提取的记忆需确认后使用。",
                  "Sensitive user quotes and execution summaries will be sent to the selected model, which may incur fees; extracted memories need to be confirmed before use.",
                )}
              </p>
            )}
            <label>
              {translate("单次召回预算（估算词元）", "MemorySettings Budget for single recall (estimated tokens)")}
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
              {translate("过期清理周期（天）", "MemorySettings Cleanup cycle (days)")}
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
              {translate(
                "仅清理过期的未确认记忆、停用记忆及场景。固定记忆和已收录的长期偏好会保留。",
                "Only clear expired unconfirmed memories, disabled memories, and scenes. Fixed memories and long-term preferences that have been recorded will be retained.",
              )}
            </p>
            <UiButton
              type="button"
              className="secondary"
              disabled={busy}
              onClick={() =>
                void action(async () => {
                  const n = await call<number>("memory_prepare_embeddings");
                  useHub
                    .getState()
                    .notify(
                      translate("已建立 {0} 条本地语义索引", "MemorySettings Established {0} local semantic indexes", n),
                    );
                })
              }
            >
              {translate("建立本地语义索引", "MemorySettings Build local semantic index")}
            </UiButton>
            <small>
              {translate(
                "复用知识库已下载的语义模型；模型未准备时，全文检索仍可正常使用。每次最多处理 100 条。",
                "Reuse semantic models downloaded from the knowledge library; full-text search can still be used when models are not prepared. Up to 100 can be processed each time.",
              )}
            </small>
            <div className="memory-actions">
              <UiButton className="secondary" type="button" onClick={() => setSettings(undefined)}>
                {translate("取消", "Cancel")}
              </UiButton>
              <UiButton loading={busy} className="primary" type="submit" disabled={busy}>
                {translate("保存设置", "Save settings")}
              </UiButton>
            </div>
          </form>
        </Modal>
      )}
      {confirm && (
        <Modal
          title={
            confirm.id
              ? translate("清理这条记忆", "MemorySettings Clear memory")
              : translate("清理过期记忆", "MemorySettings Clear expired memories")
          }
          onClose={() => setConfirm(undefined)}
        >
          <div className="memory-config">
            <p>
              {confirm.id
                ? translate(
                    "这会移除记忆及关联索引，并阻止相同内容被自动重新收录。原会话不会删除。删除场景会同时移除只来自该场景的记忆。",
                    "This will remove memory and associated indexes, preventing the same content from being automatically re-indexed. Original sessions will not be deleted. Deleting scenes will also remove memories that are only from that scene.",
                  )
                : translate(
                    "将清理 {0} 条过期记忆和 {1} 个过期场景，固定的记忆与长期偏好会保留。",
                    "Clear {0} expired memories and {1} expired scenes. Fixed memories and long-term preferences will be retained.",
                    confirm.facts,
                    confirm.turns,
                  )}
            </p>
            <div className="memory-actions">
              <UiButton className="secondary" onClick={() => setConfirm(undefined)}>
                {translate("取消", "Cancel")}
              </UiButton>
              <UiButton
                className="secondary danger"
                disabled={busy || (!confirm.id && !confirm.facts && !confirm.turns)}
                onClick={() =>
                  void action(
                    async () => {
                      if (confirm.id) {
                        await call("memory_mutate", {
                          id: confirm.id,
                          action: "delete",
                        });
                        setSelected("");
                      } else await call("memory_prune", { apply: true });
                      setConfirm(undefined);
                    },
                    translate("记忆已清理", "Memory cleared."),
                  )
                }
              >
                {translate("确认清理", "Confirm cleanup.")}
              </UiButton>
            </div>
          </div>
        </Modal>
      )}
    </section>
  );
}
