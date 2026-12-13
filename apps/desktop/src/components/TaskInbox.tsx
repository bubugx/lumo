import { useEffect, useRef, useState } from "react";
import { Button, Input, SearchInput, Textarea, Checkbox, MessageFeedback } from "@lumo/ui";
import {
  Inbox,
  Plus,
  Clock3,
  FileSearch,
  Play,
  Trash2,
  ArrowUpRight,
  RotateCcw,
  Check,
  X,
} from "lucide-react";
import {
  taskInboxMissing,
  taskInboxStatus,
  taskSourceLabel,
  type TaskInboxDraft,
  type TaskInboxItem,
  type TaskInboxPage,
} from "@lumo/protocol/task-inbox";
import { useHub } from "../lib/store";
import { errorText, uid } from "../lib/bridge";
import { inboxDraft, taskInbox, useTaskInbox, emptyInboxPage } from "../lib/task-inbox";
import { Select } from "./Select";
import { TaskInboxSources } from "./TaskInboxSources";
import { RefreshButton } from "./RefreshButton";
import "./TaskInbox.less";

export function TaskInboxPage() {
  const hub = useHub(),
    version = useTaskInbox((s) => s.page);
  const [state, setState] = useState<TaskInboxItem["state"]>("pending");
  const [sources, setSources] = useState(false);
  const [page, setPage] = useState<TaskInboxPage>(emptyInboxPage),
    [item, setItem] = useState<TaskInboxItem>();
  const [draft, setDraft] = useState<TaskInboxDraft>(inboxDraft),
    [creating, setCreating] = useState(false);
  const creationKey = useRef(uid());
  const [query, setQuery] = useState(""),
    [source, setSource] = useState("");
  const [error, setError] = useState(""),
    [busy, setBusy] = useState(false),
    [feedback, setFeedback] = useState("");
  const [undo, setUndo] = useState<TaskInboxItem[]>([]),
    [selected, setSelected] = useState<string[]>([]);
  const request = useRef(0),
    active = useRef(0),
    pending = useRef(false);
  const load = async (append = false) => {
    const current = ++request.current;
    try {
      const next = await taskInbox.list(state, append ? page.items.length : 0);
      if (current === request.current)
        setPage((p) => ({ ...next, items: append ? [...p.items, ...next.items] : next.items }));
    } catch (e) {
      if (current === request.current) setError(errorText(e));
    }
  };
  useEffect(() => {
    void load();
    return () => {
      request.current++;
    };
  }, [state, version]);
  useEffect(() => {
    if (!hub.inboxShowSources) return;
    setSources(true);
    hub.update({ inboxShowSources: undefined });
  }, [hub.inboxShowSources]);
  useEffect(() => {
    if (!hub.inboxTargetId) return;
    const id = hub.inboxTargetId;
    hub.update({ inboxTargetId: undefined });
    void taskInbox
      .get(id)
      .then((entry) => {
        setState(entry.state);
        setItem(entry);
        setDraft(inboxDraft(entry));
        setCreating(false);
      })
      .catch((e) => setError(errorText(e)));
  }, [hub.inboxTargetId]);
  const open = async (next: TaskInboxItem) => {
    if (pending.current) return;
    const token = ++active.current;
    setError("");
    try {
      const full = await taskInbox.get(next.id);
      if (token !== active.current) return;
      setItem(full);
      setDraft(inboxDraft(full));
      setCreating(false);
    } catch (e) {
      if (token === active.current) setError(errorText(e));
    }
  };
  const perform = async (action: () => Promise<void>) => {
    if (pending.current) return;
    pending.current = true;
    setBusy(true);
    setError("");
    try {
      await action();
    } catch (e) {
      setError(errorText(e));
      await load();
    } finally {
      pending.current = false;
      setBusy(false);
    }
  };
  const change = <K extends keyof TaskInboxDraft>(key: K, value: TaskInboxDraft[K]) =>
    setDraft((p) => ({ ...p, [key]: value }));
  const pendingItem = creating || item?.state === "pending";
  const missing = taskInboxMissing({
    ...draft,
    projectRequired: item?.projectRequired || false,
    requiredParameters: item?.requiredParameters || [],
  });
  const items = page.items.filter(
    (i) =>
      (!source || i.source.kind === source) &&
      (!query ||
        (i.title + i.instruction + i.source.name).toLowerCase().includes(query.toLowerCase())),
  );
  const save = () =>
    perform(async () => {
      const saved = creating
        ? await taskInbox.submit(draft, false, creationKey.current)
        : await taskInbox.update(item!, "edit", draft);
      setItem(saved);
      setDraft(inboxDraft(saved));
      setCreating(false);
      setFeedback("任务已保存，确认后即可发起执行。");
    });
  const dismiss = (entries: TaskInboxItem[]) =>
    perform(async () => {
      const removed: TaskInboxItem[] = [];
      try {
        for (const entry of entries) removed.push(await taskInbox.update(entry, "dismiss"));
      } finally {
        setUndo(removed);
        setSelected([]);
        if (removed.some((i) => i.id === item?.id)) setItem(undefined);
        setFeedback(`已清理 ${removed.length} 项任务，记录保留在“已清理”。`);
      }
    });
  return (
    <div className="task-inbox-page">
      <header className="page-heading">
        <div>
          <h1>任务收件箱</h1>
          <p>收集值得做的事，确认后再开始。</p>
        </div>
        <div style={{ display: "flex", gap: 8 }}>
          <Button className="secondary" disabled={busy} onClick={() => setSources(true)}>
            接入与测试
          </Button>
          <Button
            className="secondary"
            disabled={busy}
            onClick={() => {
              setSources(false);
              active.current++;
              setCreating(true);
              creationKey.current = uid();
              setItem(undefined);
              setDraft(inboxDraft());
              setError("");
            }}
          >
            <Plus size={15} />
            新建任务
          </Button>
        </div>
      </header>
      <div className="inbox-tabs" role="group" aria-label="任务状态">
        {(
          [
            ["pending", "待处理"],
            ["started", "已发起"],
            ["dismissed", "已清理"],
          ] as const
        ).map(([value, label]) => (
          <Button
            key={value}
            className={state === value ? "active" : ""}
            aria-pressed={state === value}
            disabled={busy}
            onClick={() => {
              setState(value);
              setSelected([]);
            }}
          >
            {label}
            <span>{page.counts[value]}</span>
          </Button>
        ))}
      </div>
      {error && (
        <div className="inbox-feedback">
          <MessageFeedback>{error}</MessageFeedback>
        </div>
      )}
      {feedback && (
        <div className="inbox-feedback inbox-receipt" role="status">
          <Check size={15} />
          <span>{feedback}</span>
          {undo.length > 0 && (
            <Button
              className="plain"
              disabled={busy}
              onClick={() =>
                void perform(async () => {
                  for (const entry of undo) await taskInbox.update(entry, "restore");
                  setUndo([]);
                  setFeedback("任务已恢复到待处理。");
                })
              }
            >
              撤销
            </Button>
          )}
          <Button className="icon-button" aria-label="关闭提示" onClick={() => setFeedback("")}>
            <X size={14} />
          </Button>
        </div>
      )}
      <TaskInboxSources
        open={sources}
        onClose={() => setSources(false)}
        onOpen={(id) => {
          setSources(false);
          hub.update({ inboxTargetId: id });
        }}
      />
      <div className="inbox-layout">
        <section className="inbox-list" aria-label="任务列表">
          <div className="inbox-list-tools">
            <SearchInput
              className="inbox-search"
              value={query}
              aria-label="搜索任务"
              placeholder="搜索任务…"
              onChange={(e) => setQuery(e.target.value)}
            />
            <RefreshButton title="刷新任务列表" disabled={busy} onRefresh={() => load()} />
            <Select
              label="任务来源"
              value={source}
              onValueChange={setSource}
              options={[
                { value: "", label: "全部来源" },
                ...(
                  ["manual", "schedule", "channel", "mcp", "agent", "webhook", "plugin"] as const
                ).map((kind) => ({ value: kind, label: taskSourceLabel(kind) })),
              ]}
            />
          </div>
          <div className="inbox-list-count">
            <span>{page.total} 项任务</span>
            {selected.length > 0 && state === "pending" && (
              <Button
                className="plain"
                disabled={busy}
                onClick={() => void dismiss(page.items.filter((i) => selected.includes(i.id)))}
              >
                清理所选 {selected.length}
              </Button>
            )}
          </div>
          {items.map((entry) => (
            <article
              className={`inbox-row${entry.id === item?.id ? " selected" : ""}`}
              key={entry.id}
            >
              {state === "pending" && (
                <Checkbox
                  aria-label={`选择${entry.title}`}
                  disabled={busy}
                  checked={selected.includes(entry.id)}
                  onChange={(e) =>
                    setSelected((ids) =>
                      e.target.checked ? [...ids, entry.id] : ids.filter((id) => id !== entry.id),
                    )
                  }
                />
              )}
              <Button className="inbox-row-open" disabled={busy} onClick={() => void open(entry)}>
                <div className="inbox-row-heading">
                  <strong>{entry.title}</strong>
                  <span
                    className={`inbox-status ${entry.state === "pending" && taskInboxMissing(entry) ? "needs-input" : ""}`}
                  >
                    {taskInboxStatus(entry)}
                  </span>
                </div>
                <p>{entry.source.evidence || entry.instruction}</p>
                <div className="inbox-row-meta">
                  {entry.source.kind === "schedule" ? <Clock3 size={12} /> : <Inbox size={12} />}
                  <span>{entry.source.name || taskSourceLabel(entry.source.kind)}</span>
                  <span>
                    ·{" "}
                    {hub.workspaces.find((w) => w.id === entry.workspaceId)?.name ||
                      (entry.projectRequired ? "项目待选择" : "会话目录")}
                  </span>
                  <time>
                    {new Date(entry.createdAt).toLocaleDateString("zh-CN", {
                      month: "numeric",
                      day: "numeric",
                    })}
                  </time>
                </div>
              </Button>
            </article>
          ))}
          {!items.length && (
            <div className="inbox-empty">
              <Inbox size={25} />
              <strong>{page.total ? "没有匹配的任务" : "这里暂时没有任务"}</strong>
              <p>定时检查、外部请求和手动添加的任务会汇集在这里。</p>
            </div>
          )}
          {page.items.length < page.total && (
            <Button className="plain inbox-load-more" onClick={() => void load(true)}>
              加载更多
            </Button>
          )}
        </section>
        <section className="inbox-detail" aria-label="任务审阅">
          {!item && !creating ? (
            <div className="inbox-empty">
              <FileSearch size={27} />
              <strong>选择一个任务，确认下一步</strong>
              <p>核对依据、补充要求，再交给 Agent 执行。</p>
            </div>
          ) : (
            <>
              <div className="inbox-detail-content">
                <div className="inbox-detail-heading">
                  <span>{creating ? "新建待处理任务" : taskSourceLabel(item!.source.kind)}</span>
                  {item && <span className="inbox-status">{taskInboxStatus(item)}</span>}
                </div>
                {pendingItem ? (
                  <label className="inbox-field inbox-title-field">
                    <span>任务名称</span>
                    <Input
                      value={draft.title}
                      maxLength={160}
                      onChange={(e) => change("title", e.target.value)}
                      placeholder="要做什么？"
                      aria-label="任务名称"
                      disabled={busy}
                    />
                  </label>
                ) : (
                  <h2>{item?.title}</h2>
                )}
                {item && (
                  <div className="inbox-evidence">
                    <div>
                      <FileSearch size={14} />
                      <strong>发现依据</strong>
                    </div>
                    <p>{item.source.evidence || item.source.name}</p>
                    <details>
                      <summary>来源记录</summary>
                      <p>
                        {item.source.name} · {new Date(item.createdAt).toLocaleString("zh-CN")}
                      </p>
                      <p>事件：{item.source.eventId}</p>
                      {item.original?.instruction && <p>原始任务：{item.original.instruction}</p>}
                      {item.source.sessionId && (
                        <Button
                          className="plain"
                          onClick={() => {
                            const origin = hub.sessions.find((s) => s.id === item.source.sessionId);
                            if (origin)
                              hub.update({
                                activeSession: origin.id,
                                activeWorkspace: origin.workspaceId,
                                page: "workbench",
                              });
                          }}
                        >
                          查看来源会话
                          <ArrowUpRight size={12} />
                        </Button>
                      )}
                    </details>
                  </div>
                )}
                {pendingItem ? (
                  <div className="inbox-fields">
                    <label className="inbox-field">
                      <span>任务说明</span>
                      <Textarea
                        value={draft.instruction}
                        maxLength={64000}
                        onChange={(e) => change("instruction", e.target.value)}
                        aria-label="任务说明"
                        disabled={busy}
                      />
                    </label>
                    <div className="inbox-field-grid">
                      <div className="inbox-field">
                        <span>执行项目{item?.projectRequired && <small>必选</small>}</span>
                        <Select
                          label="执行项目"
                          value={draft.workspaceId}
                          onValueChange={(v) => change("workspaceId", v)}
                          disabled={busy}
                          options={[
                            {
                              value: "",
                              label: item?.projectRequired ? "请选择项目" : "会话目录",
                            },
                            ...hub.workspaces
                              .filter((w) => !w.hidden)
                              .map((w) => ({ value: w.id, label: w.name })),
                          ]}
                        />
                      </div>
                      <div className="inbox-field">
                        <span>执行器</span>
                        <Select
                          label="执行器"
                          value={draft.agentId}
                          disabled={busy}
                          onValueChange={(v) => change("agentId", v)}
                          options={hub.agents
                            .filter((a) => hub.detections.some((d) => d.id === a.id && d.installed))
                            .map((a) => ({ value: a.id, label: a.name }))}
                        />
                      </div>
                    </div>
                    <label className="inbox-field">
                      <span>
                        补充说明<small>可选</small>
                      </span>
                      <Textarea
                        className="inbox-note"
                        value={draft.note}
                        maxLength={16000}
                        onChange={(e) => change("note", e.target.value)}
                        aria-label="补充说明"
                        placeholder="补充范围、验收要求或注意事项…"
                        disabled={busy}
                      />
                    </label>
                    {[
                      ...new Set([
                        ...(item?.requiredParameters || []),
                        ...Object.keys(draft.parameters),
                      ]),
                    ].map((key) => (
                      <label className="inbox-field" key={key}>
                        <span>
                          {key}
                          <small>{item?.requiredParameters.includes(key) ? "必填" : "参数"}</small>
                        </span>
                        <Input
                          value={draft.parameters[key] || ""}
                          maxLength={4000}
                          disabled={busy}
                          aria-label={key}
                          onChange={(e) =>
                            change("parameters", { ...draft.parameters, [key]: e.target.value })
                          }
                        />
                      </label>
                    ))}
                    <details className="inbox-execution-settings">
                      <summary>
                        执行设置
                        <span>
                          {draft.permissionMode === "ask"
                            ? "请求批准"
                            : draft.permissionMode === "auto"
                              ? "自动审批"
                              : "完全访问"}
                        </span>
                      </summary>
                      <div className="inbox-field-grid">
                        <div className="inbox-field">
                          <span>操作权限</span>
                          <Select
                            label="操作权限"
                            value={draft.permissionMode}
                            disabled={busy}
                            onValueChange={(v) =>
                              change("permissionMode", v as TaskInboxDraft["permissionMode"])
                            }
                            options={[
                              { value: "ask", label: "请求批准" },
                              { value: "auto", label: "自动审批" },
                              { value: "full", label: "完全访问" },
                            ]}
                          />
                        </div>
                        <div className="inbox-field">
                          <span>模型配置</span>
                          <Select
                            label="模型配置"
                            value={draft.profileId}
                            disabled={busy}
                            onValueChange={(v) => change("profileId", v)}
                            options={[
                              { value: "", label: "CLI 默认模型" },
                              ...hub.profiles.map((p) => ({ value: p.id, label: p.name })),
                            ]}
                          />
                        </div>
                      </div>
                    </details>
                  </div>
                ) : (
                  <div className="inbox-readonly">
                    <p>{item?.instruction}</p>
                    {item?.note && <p>补充要求：{item.note}</p>}
                    {item?.state === "started" && <p>执行过程、审批与交付结果在关联会话中查看。</p>}
                  </div>
                )}
              </div>
              <footer className="inbox-detail-footer">
                {pendingItem ? (
                  <>
                    <p>{missing || "确认后将在本机新建会话执行"}</p>
                    <div>
                      {item && (
                        <Button
                          className="plain"
                          disabled={busy}
                          onClick={() => void dismiss([item])}
                        >
                          <Trash2 size={14} />
                          清理
                        </Button>
                      )}
                      <Button
                        className="secondary"
                        disabled={busy || !draft.title.trim()}
                        onClick={save}
                      >
                        保存
                      </Button>
                      <Button
                        className="primary"
                        disabled={busy || !!missing}
                        aria-busy={busy}
                        onClick={() =>
                          void perform(async () => {
                            const target =
                              item || (await taskInbox.submit(draft, false, creationKey.current));
                            setItem(target);
                            setCreating(false);
                            const started = await taskInbox.start(target, draft);
                            setItem(started);
                            setCreating(false);
                            setState("started");
                            setFeedback("执行已发起，可进入会话查看进展。");
                          })
                        }
                      >
                        <Play size={14} />
                        {busy ? "正在处理…" : "开始执行"}
                      </Button>
                    </div>
                  </>
                ) : item?.state === "dismissed" ? (
                  <Button
                    className="secondary"
                    disabled={busy}
                    onClick={() =>
                      void perform(async () => {
                        const restored = await taskInbox.update(item, "restore");
                        setItem(restored);
                        setDraft(inboxDraft(restored));
                        setState("pending");
                      })
                    }
                  >
                    <RotateCcw size={14} />
                    恢复到待处理
                  </Button>
                ) : (
                  <Button
                    className="primary"
                    disabled={busy}
                    onClick={() => void perform(async () => taskInbox.openSession(item!))}
                  >
                    查看执行会话
                    <ArrowUpRight size={14} />
                  </Button>
                )}
              </footer>
            </>
          )}
        </section>
      </div>
    </div>
  );
}
