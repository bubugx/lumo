import { isReducedMotion } from "@lumo/ui/motion";
import React, { useState, useEffect, useRef } from "react";
import { createRoot } from "react-dom/client";
import {
  useDocumentEditor,
  DocumentEditor,
  DocumentSelectionPopover,
  RoleInput,
} from "@lumo/document-editor";
import { GroupedRequirements, Gantt, PropertiesForm, WorkflowForm } from "./management.tsx";
import StarterKit from "@tiptap/starter-kit";
import Placeholder from "@tiptap/extension-placeholder";
import { Markdown } from "@tiptap/markdown";
import { Extension } from "@tiptap/core";
import { Plugin, PluginKey } from "@tiptap/pm/state";
import { Decoration, DecorationSet } from "@tiptap/pm/view";
import { MessageFeedback, Button, Input, Textarea, message, confirmAction } from "@lumo/ui";
import { Select, shouldShowSelectSearch } from "@lumo/ui/select";
import { Modal as SharedModal } from "@lumo/ui/dialog";
import {
  FileText,
  Plus,
  Search,
  ArrowLeft,
  ArrowUpRight,
  MessageSquare,
  Check,
  Link2,
  Archive,
  RotateCcw,
  Send,
  History,
  Quote,
  Bold,
  Italic,
  List,
  ListOrdered,
  Heading2,
  Code,
  Undo2,
  Redo2,
  Save,
  Pencil,
  Eye,
  ChevronRight,
  X,
  CheckCircle2,
  Clock3,
  Flag,
  RefreshCw,
  Unlink,
  Folder,
  ChevronDown,
  Settings2,
  CalendarDays,
  Tags,
  Maximize2,
} from "lucide-react";
import { documentIndex, selectedAnchor } from "./anchors.ts";
const api = (a, args: any = {}) => lumo.invoke("requirements." + a, args);
const uid = () => crypto.randomUUID();
// Serialize draft writes, including the last write on a panel/session switch.
const draftJobs = new Map<any, any>();
function storeDraft(key, value) {
  const job = (draftJobs.get(key) || Promise.resolve())
    .catch(() => {})
    .then(() => lumo.invoke("storage.set", { key, value }));
  draftJobs.set(key, job);
  job.catch(report);
  return job;
}
const statusList: any[] = [
  ["draft", "草稿"],
  ["ready", "待开发"],
  ["developing", "开发中"],
  ["testing", "测试中"],
  ["done", "已完成"],
];
const statusName = Object.fromEntries(statusList);
const transitions: Record<string, any> = {
  draft: ["ready"],
  ready: ["draft", "developing"],
  developing: ["ready", "testing"],
  testing: ["developing", "done"],
  done: ["developing"],
};
const priorityList: any[] = [
  { value: "low", label: "低优先级" },
  { value: "normal", label: "普通优先级" },
  { value: "high", label: "高优先级" },
  { value: "urgent", label: "紧急" },
];
const kindList: any[] = [
  { value: "discussion", label: "讨论" },
  { value: "development", label: "开发记录" },
  { value: "testing", label: "测试验收" },
  { value: "review", label: "需求评审" },
  { value: "delivery", label: "交付记录" },
];
const date = (v) =>
  new Intl.DateTimeFormat("zh-CN", {
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  }).format(v);
const report = (e) => message(e.message || String(e), "error");
function IconButton({ icon: Icon, label, ...props }: any) {
  return (
    <Button type="button" className="icon-button" title={label} aria-label={label} {...props}>
      <Icon size={16} aria-hidden="true" />
    </Button>
  );
}
function Status({ value, workflow }: any) {
  return (
    <span className={"status status-" + value}>
      <span aria-hidden="true" />
      {workflow?.states?.find((s) => s.id === value)?.label || statusName[value] || value}
    </span>
  );
}
function Dialog({ title, children, onClose, className = "" }: any) {
  return (
    <SharedModal title={title} onClose={onClose} className={`requirements-dialog ${className}`}>
      {children}
    </SharedModal>
  );
}
const emptyAssociations = () => ({ sessionIds: [], projectIds: [] });
function AssociationPicker({ value, onChange, catalog, ctx, disabled = false }: any) {
  const [expanded, setExpanded] = useState(false),
    [tab, setTab] = useState("sessions"),
    [search, setSearch] = useState("");
  const groups: any[] = [
    ["sessionIds", "sessions", "会话"],
    ["projectIds", "projects", "项目"],
  ];
  const label = (key, id) =>
    (catalog[key] || []).find((t) => t.id === id)?.name ||
    (key === "sessions" && id === ctx.sessionId ? ctx.sessionName : "已移除或归档的关联");
  const toggle = (key, id) =>
    onChange({
      ...value,
      [key]: value[key].includes(id) ? value[key].filter((v) => v !== id) : [...value[key], id],
    });
  const key = tab === "sessions" ? "sessionIds" : "projectIds";
  const candidates = catalog[tab] || [];
  const searchable = shouldShowSelectSearch(candidates.length);
  const rows = candidates.filter(
    (t) => !searchable || (t.name || "").toLowerCase().includes(search.toLowerCase()),
  );
  return (
    <div className="association-picker">
      <Button
        type="button"
        className="association-trigger"
        aria-label="选择关联会话或项目"
        aria-expanded={expanded}
        disabled={disabled}
        onClick={() => setExpanded(!expanded)}
      >
        <Link2 size={17} />
        <span>
          <strong>关联会话与项目</strong>
          <small>
            {value.sessionIds.length || value.projectIds.length
              ? `${value.sessionIds.length} 个会话 · ${value.projectIds.length} 个项目`
              : "选择已有会话或项目，可多选"}
          </small>
        </span>
        <ChevronDown size={16} />
      </Button>
      {(value.sessionIds.length > 0 || value.projectIds.length > 0) && (
        <div className="association-chips">
          {groups.flatMap(([key, group, title]) =>
            value[key].map((id) => (
              <span className="association-chip" key={key + id}>
                {group === "sessions" ? <MessageSquare size={13} /> : <Folder size={13} />}
                <span>{label(group, id)}</span>
                <IconButton
                  icon={X}
                  label={`移除${title}关联 ${label(group, id)}`}
                  disabled={disabled}
                  onClick={() => toggle(key, id)}
                />
              </span>
            )),
          )}
        </div>
      )}
      {expanded && (
        <div className="association-options">
          <div className="association-tabs" role="tablist" aria-label="关联目标类型">
            {[
              ["sessions", "会话"],
              ["projects", "项目"],
            ].map(([id, title]) => (
              <Button
                key={id}
                type="button"
                role="tab"
                aria-label={title}
                aria-selected={tab === id}
                onClick={() => {
                  setTab(id);
                  setSearch("");
                }}
              >
                {title}
                <span>{(catalog[id] || []).length}</span>
              </Button>
            ))}
          </div>
          {searchable && (
            <div className="association-search">
              <Search size={15} />
              <Input
                aria-label="搜索关联目标"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder={tab === "sessions" ? "搜索已有会话…" : "搜索已有项目…"}
              />
            </div>
          )}
          <div
            className="association-results"
            role="group"
            aria-label={tab === "sessions" ? "可关联会话" : "可关联项目"}
          >
            {!rows.length && (
              <p className="association-empty">
                {searchable && search
                  ? "没有匹配的结果"
                  : tab === "sessions"
                    ? "暂无可关联会话"
                    : "暂无可关联项目"}
              </p>
            )}
            {rows.map((t) => (
              <Button
                key={t.id}
                type="button"
                className="association-option"
                aria-label={`关联${tab === "sessions" ? "会话" : "项目"} ${t.name}`}
                aria-pressed={value[key].includes(t.id)}
                disabled={disabled}
                onClick={() => toggle(key, t.id)}
              >
                <span className="association-check">
                  {value[key].includes(t.id) && <Check size={13} />}
                </span>
                <span className="association-option-name">
                  <strong>{t.name || "未命名"}</strong>
                  {tab === "sessions" && (
                    <small>
                      {(catalog.projects || []).find((p) => p.id === t.workspaceId)?.name ||
                        "独立会话"}
                      {t.id === ctx.sessionId ? " · 当前会话" : ""}
                    </small>
                  )}
                </span>
              </Button>
            ))}
          </div>
        </div>
      )}
      <p className="association-help">
        一个需求可以关联多个会话与项目。关联项目后，该项目的会话也可打开此需求。
      </p>
    </div>
  );
}
const commentKey = new PluginKey("requirement-comments");
function commentExtension(comments, onSelect) {
  const cache = new WeakMap();
  return Extension.create({
    name: "requirementComments",
    addProseMirrorPlugins() {
      return [
        new Plugin({
          key: commentKey,
          props: {
            decorations(state) {
              const cached = cache.get(state.doc);
              if (cached?.comments === comments.current) return cached.decorations;
              if (
                !comments.current.some(
                  (c) => c.anchor && !c.anchor.detached && !c.resolved && !c.parentId,
                )
              ) {
                cache.set(state.doc, {
                  comments: comments.current,
                  decorations: DecorationSet.empty,
                });
                return DecorationSet.empty;
              }
              const { positions } = documentIndex(state.doc);
              const decorations: any[] = [];
              for (const c of comments.current) {
                const a = c.anchor;
                if (
                  !a ||
                  a.detached ||
                  c.resolved ||
                  c.parentId ||
                  positions[a.from] === undefined ||
                  positions[a.to - 1] === undefined
                )
                  continue;
                decorations.push(
                  Decoration.inline(
                    positions[a.from],
                    Math.min(state.doc.content.size, positions[a.to - 1] + 1),
                    {
                      class: "comment-highlight",
                      "data-comment": c.id,
                      title: "查看段落讨论",
                    },
                  ),
                );
              }
              const result = DecorationSet.create(state.doc, decorations);
              cache.set(state.doc, { comments: comments.current, decorations: result });
              return result;
            },
            handleClick(view, pos, event) {
              const id = (event.target as Element).closest<HTMLElement>("[data-comment]")?.dataset
                .comment;
              if (id) {
                onSelect.current(id);
                return true;
              }
              return false;
            },
          },
        }),
      ];
    },
  });
}
function App() {
  const [ctx, setCtx] = useState<any>({ sessionId: "", surface: "sidebar" }),
    [items, setItems] = useState<any>([]),
    [availableStates, setAvailableStates] = useState<any>([]),
    [total, setTotal] = useState(0),
    [page, setPage] = useState(0),
    [query, setQuery] = useState(""),
    [filter, setFilter] = useState(""),
    [archived, setArchived] = useState(false),
    [doc, setDoc] = useState<any>(null),
    [loading, setLoading] = useState(true),
    [error, setError] = useState(""),
    [create, setCreate] = useState(false),
    [createTitle, setCreateTitle] = useState(""),
    [createAssociations, setCreateAssociations] = useState(emptyAssociations),
    [catalog, setCatalog] = useState<any>({ sessions: [], projects: [] }),
    [related, setRelated] = useState<any>([]),
    [saving, setSaving] = useState(false),
    [bound, setBound] = useState(""),
    [listMode, setListMode] = useState("list"),
    [groupMode, setGroupMode] = useState("project"),
    [customGroups, setCustomGroups] = useState<any>([]),
    [groupEditor, setGroupEditor] = useState<any>(null);
  const ref = useRef<any>({});
  ref.current = { ctx, doc };
  const request = useRef(0);
  const lastContext = useRef<any>(null);
  async function refresh() {
    const gen = ++request.current;
    try {
      const [context, binding, list, available, grouping] = await Promise.all([
        lumo.invoke("context.read"),
        api("bound"),
        api("list", {
          query,
          status: filter,
          archived,
          limit: 50,
          offset: page * 50,
        }),
        api("targets"),
        api("groups"),
      ]);
      if (gen !== request.current) return;
      const changed = context.sessionId !== ref.current.ctx.sessionId;
      setCtx(context);
      setCatalog(available);
      setCustomGroups(grouping.groups);
      setRelated(binding.requirements || []);
      setItems(list.items);
      setAvailableStates(list.states || []);
      setTotal(list.total);
      setBound(binding.requirement?.id || "");
      setError("");
      const contextKey = context.sessionId + ":" + (binding.requirement?.id || "");
      const newBinding = lastContext.current !== contextKey;
      lastContext.current = contextKey;
      if (context.surface === "tool" && (changed || (!ref.current.doc && newBinding))) {
        setDoc(binding.requirement || null);
      } else if (ref.current.doc) {
        const openedId = ref.current.doc.id;
        const latest = await api("get", { id: openedId });
        if (
          gen === request.current &&
          ref.current.doc?.id === openedId &&
          latest.revision !== ref.current.doc?.revision
        )
          setDoc(latest);
      }
    } catch (e) {
      if (gen === request.current) setError(e.message);
    } finally {
      if (gen === request.current) setLoading(false);
    }
  }
  useEffect(() => {
    void refresh();
    const off = lumo.on("context.changed", () => void refresh());
    const off2 = lumo.on("requirements.changed", () => void refresh());
    let visible = true;
    const off3 = lumo.on("surface.changed", (d) => {
      const wasVisible = visible;
      visible = d.visible;
      if (visible && !wasVisible) void refresh();
    });
    const timer = setInterval(() => {
      if (visible) void refresh();
    }, 4000);
    return () => {
      off();
      off2();
      off3();
      clearInterval(timer);
      request.current++;
    };
  }, [query, filter, archived, page]);
  async function open(id) {
    try {
      const d = await api("get", { id });
      request.current++;
      setDoc(d);
    } catch (e) {
      report(e);
    }
  }
  useEffect(() => {
    let live = true,
      handled = 0,
      generation = 0;
    const focus = async () => {
      const current = ++generation;
      try {
        const resource = await lumo.invoke("resource.read");
        if (
          !live ||
          current !== generation ||
          !resource ||
          resource.kind !== "requirement" ||
          resource.focusRevision === handled
        )
          return;
        const latest = await api("get", { id: resource.id });
        if (!live || current !== generation) return;
        request.current++;
        setDoc(latest);
        handled = resource.focusRevision;
      } catch (e) {
        if (live && current === generation) report(e);
      }
    };
    void focus();
    const off = lumo.on("resource.changed", () => void focus());
    return () => {
      live = false;
      off();
    };
  }, []);
  async function startCreate() {
    setSaving(true);
    try {
      const context = await lumo.invoke("context.read");
      const available = await api("targets");
      setCtx(context);
      setCatalog(available);
      setCreateAssociations({
        sessionIds: context.surface === "tool" && context.sessionId ? [context.sessionId] : [],
        projectIds: [],
      });
      setCreateTitle("");
      setCreate(true);
    } catch (e) {
      report(e);
    } finally {
      setSaving(false);
    }
  }
  async function createDoc(e) {
    e.preventDefault();
    setSaving(true);
    try {
      const d = await api("create", {
        title: createTitle.trim(),
        ...createAssociations,
        commandId: uid(),
      });
      setDoc(d);
      setCreate(false);
      setCreateTitle("");
      setBound(d.associations?.sessionIds?.includes(ctx.sessionId) ? d.id : "");
      void refresh();
      message("需求已创建", "success");
    } catch (e) {
      report(e);
    } finally {
      setSaving(false);
    }
  }
  const listView = !doc;
  return (
    <div className={"requirements-app " + (ctx.surface === "tool" ? "tool-surface" : "")}>
      {listView ? (
        <>
          <header className="hub-header">
            <div className="brand">
              <span className="brand-icon">
                <FileText size={22} />
              </span>
              <div>
                <h1>需求空间</h1>
              </div>
            </div>
            <div className="hub-header-actions">
              <Button
                disabled={loading || saving}
                onClick={() => setGroupEditor({ name: "", create: true })}
              >
                <Tags size={16} />
                新建分组
              </Button>
              <Button
                className="primary"
                loading={saving}
                disabled={loading || saving}
                onClick={startCreate}
              >
                <Plus size={16} />
                新建需求
              </Button>
            </div>
          </header>
          <main className="hub-content">
            <div className="management-summary">
              <span>{total} 份需求</span>
              <div className="view-switch">
                <Button aria-pressed={listMode === "list"} onClick={() => setListMode("list")}>
                  需求列表
                </Button>
                <Button aria-pressed={listMode === "gantt"} onClick={() => setListMode("gantt")}>
                  <CalendarDays size={14} />
                  甘特图
                </Button>
              </div>
            </div>
            <div className="filters">
              <Select
                label="需求分组方式"
                value={groupMode}
                onValueChange={setGroupMode}
                options={[
                  { value: "project", label: "按项目分组" },
                  { value: "tag", label: "按自定义分组" },
                ]}
              />

              <div className="search">
                <Search size={16} />
                <Input
                  aria-label="搜索需求"
                  placeholder="搜索标题、编号或正文…"
                  value={query}
                  onChange={(e) => {
                    setQuery(e.target.value);
                    setPage(0);
                  }}
                />
              </div>
              <Select
                label="筛选需求状态"
                value={filter}
                onValueChange={(v) => {
                  setFilter(v);
                  setPage(0);
                }}
                options={[
                  { value: "", label: "所有状态" },
                  ...availableStates.map((s) => ({
                    value: s.id,
                    label: s.label,
                  })),
                ]}
              />
              <Button
                className={"archive-filter " + (archived ? "selected" : "")}
                aria-pressed={archived}
                onClick={() => {
                  setArchived(!archived);
                  setPage(0);
                }}
              >
                <Archive size={15} />
                已归档
              </Button>
            </div>
            {error ? (
              <div className="empty">
                <MessageFeedback>{error}</MessageFeedback>
                <p>暂时无法读取需求，请重试。</p>
                <Button onClick={() => void refresh()}>重试</Button>
              </div>
            ) : loading ? (
              <div className="empty" role="status">
                正在读取需求…
              </div>
            ) : !items.length &&
              !(groupMode === "tag" && customGroups.length && !query && !filter && !archived) ? (
              <div className="empty">
                <FileText size={35} />
                <h3>
                  {query || filter
                    ? "没有匹配的需求"
                    : archived
                      ? "暂无已归档需求"
                      : "把下一个好想法写下来"}
                </h3>
                <p>
                  {query || filter || archived
                    ? "调整关键词或筛选条件后，再查看需求列表。"
                    : "创建需求文档，与团队讨论细节，再跟进开发和验收。"}
                </p>
                <Button
                  disabled={loading || saving}
                  onClick={
                    query || filter || archived
                      ? () => {
                          setQuery("");
                          setFilter("");
                          setArchived(false);
                          setPage(0);
                        }
                      : startCreate
                  }
                >
                  {query || filter || archived ? "清除筛选" : "创建第一份需求"}
                  <ArrowUpRight size={15} />
                </Button>
              </div>
            ) : (
              <>
                <div className="list-label">
                  <span>需求文档 · {total}</span>
                  <span>最近更新</span>
                </div>
                {listMode === "gantt" ? (
                  <Gantt items={items} onOpen={open} />
                ) : (
                  <GroupedRequirements
                    items={items}
                    catalog={catalog}
                    mode={groupMode}
                    onOpen={open}
                    bound={bound}
                    customGroups={query || filter || archived ? [] : customGroups}
                    onManage={(name) =>
                      setGroupEditor(customGroups.find((g) => g.name === name) || { name })
                    }
                  />
                )}
                {total > 50 && (
                  <div className="pagination" aria-label="需求列表分页">
                    <span>
                      第 {page * 50 + 1}–{Math.min(total, (page + 1) * 50)} 份，共 {total} 份
                    </span>
                    <Button disabled={page === 0} onClick={() => setPage(page - 1)}>
                      上一页
                    </Button>
                    <Button disabled={(page + 1) * 50 >= total} onClick={() => setPage(page + 1)}>
                      下一页
                    </Button>
                  </div>
                )}
              </>
            )}
            <footer className="hub-footer">
              <span>
                <span className="online-dot" />
                本机持久保存
              </span>
              <span>需求 · 讨论 · 交付</span>
            </footer>
          </main>
        </>
      ) : (
        <Detail
          key={doc.id + ":" + ctx.sessionId}
          doc={doc}
          ctx={ctx}
          bound={bound === doc.id}
          catalog={catalog}
          related={related}
          onOpen={open}
          onDoc={setDoc}
          onRefresh={refresh}
          onBack={() => {
            request.current++;
            setDoc(null);
          }}
        />
      )}
      {create && (
        <Dialog title="新建需求" onClose={() => !saving && setCreate(false)}>
          <form onSubmit={createDoc}>
            <div className="modal-body">
              <label>
                需求标题
                <Input
                  autoFocus
                  aria-label="需求标题"
                  placeholder="例如：支持团队共享任务看板"
                  value={createTitle}
                  maxLength={160}
                  onChange={(e) => setCreateTitle(e.target.value)}
                  required
                />
              </label>
              <p className="form-help">先给想法一个名字，创建后完善正文、验收标准和讨论。</p>
              <AssociationPicker
                value={createAssociations}
                onChange={setCreateAssociations}
                catalog={catalog}
                ctx={ctx}
                disabled={saving}
              />
            </div>
            <footer>
              <Button type="button" onClick={() => setCreate(false)} disabled={saving}>
                取消
              </Button>
              <Button
                className="primary"
                type="submit"
                loading={saving}
                disabled={saving || !createTitle.trim()}
              >
                {saving ? "正在创建…" : "创建需求"}
              </Button>
            </footer>
          </form>
        </Dialog>
      )}
      {groupEditor && (
        <Dialog
          title={groupEditor.create ? "新建分组" : "管理分组"}
          onClose={() => setGroupEditor(null)}
        >
          <GroupEditor
            group={groupEditor}
            onClose={() => setGroupEditor(null)}
            onSaved={async () => {
              setGroupEditor(null);
              setGroupMode("tag");
              await refresh();
            }}
          />
        </Dialog>
      )}
    </div>
  );
}
function GroupEditor({ group, onClose, onSaved }: any) {
  const [name, setName] = useState(group.name),
    [members, setMembers] = useState(group.documentIds || []),
    [docs, setDocs] = useState<any>([]),
    [query, setQuery] = useState(""),
    [busy, setBusy] = useState(false),
    [loading, setLoading] = useState(!group.create),
    [error, setError] = useState("");
  const version = useRef(group.version);
  useEffect(() => {
    if (group.create) return;
    let live = true;
    (async () => {
      const current = (await api("groups")).groups.find((g) => g.name === group.name);
      if (!current) throw Error("分组已移除，请关闭后重试");
      const all: any[] = [];
      for (const archived of [false, true]) {
        let offset = 0;
        while (true) {
          const r = await api("list", { archived, offset, limit: 200 });
          all.push(...r.items);
          offset += r.items.length;
          if (offset >= r.total || !r.items.length) break;
        }
      }
      if (live) {
        version.current = current.version;
        setMembers(current.documentIds);
        setDocs(all);
      }
    })()
      .catch((e) => live && setError(e.message))
      .finally(() => live && setLoading(false));
    return () => {
      live = false;
    };
  }, []);
  async function submit(e) {
    e.preventDefault();
    setBusy(true);
    setError("");
    try {
      await api("group", {
        operation: group.create ? "create" : "update",
        name: group.create ? name.trim() : group.name,
        newName: name.trim(),
        documentIds: members,
        expectedVersion: version.current,
        commandId: uid(),
      });
      await onSaved();
      message(group.create ? "分组已创建" : "分组已更新", "success");
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  }
  async function remove() {
    if (
      !(await confirmAction("删除分组后，需求文档和讨论仍会保留，仅移除此分组归属。", {
        title: "删除分组",
        confirmText: "删除分组",
        danger: true,
      }))
    )
      return;
    setBusy(true);
    try {
      await api("group", {
        operation: "delete",
        name: group.name,
        expectedVersion: version.current,
        commandId: uid(),
      });
      await onSaved();
      message("分组已删除", "success");
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <form onSubmit={submit}>
      <div className="modal-body group-editor-body">
        <label>
          分组名称
          <Input
            aria-label="分组名称"
            value={name}
            maxLength={80}
            required
            autoFocus
            onChange={(e) => setName(e.target.value)}
            disabled={busy}
          />
        </label>
        {!group.create && (
          <>
            <label>
              分组内需求
              <Input
                aria-label="搜索分组需求"
                placeholder="搜索标题或编号"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
              />
            </label>
            <span className="group-selection-count">已选择 {members.length} 份需求</span>
            <div className="group-document-picker" aria-label="选择分组需求">
              {loading ? (
                <p role="status">正在读取需求…</p>
              ) : (
                docs
                  .filter((d) => (d.title + d.number).toLowerCase().includes(query.toLowerCase()))
                  .map((d) => (
                    <label key={d.id}>
                      <input
                        className="lumo-checkbox"
                        type="checkbox"
                        checked={members.includes(d.id)}
                        disabled={busy}
                        onChange={(e) =>
                          setMembers((v) =>
                            e.target.checked ? [...v, d.id] : v.filter((id) => id !== d.id),
                          )
                        }
                      />
                      <span>
                        <small>
                          {d.number}
                          {d.archived ? " · 已归档" : ""}
                        </small>
                        <strong>{d.title}</strong>
                      </span>
                    </label>
                  ))
              )}
              {!loading && !docs.length && <p>暂无需求，创建需求后可在这里加入分组。</p>}
            </div>
          </>
        )}
        {group.create && (
          <p className="association-help">
            创建后可在分组行点击“管理”，选择已有需求加入。空分组也会保留。
          </p>
        )}
        {error && <MessageFeedback>{error}</MessageFeedback>}
      </div>
      <footer>
        {!group.create && (
          <Button
            type="button"
            className="group-delete"
            onClick={remove}
            disabled={busy || loading || !!error}
          >
            删除分组
          </Button>
        )}
        <Button type="button" disabled={busy} onClick={onClose}>
          取消
        </Button>
        <Button className="primary" type="submit" disabled={busy || loading || !name.trim()}>
          {busy ? "保存中…" : group.create ? "创建分组" : "保存分组"}
        </Button>
      </footer>
    </form>
  );
}
function Detail({ doc, ctx, bound, catalog, related, onOpen, onDoc, onRefresh, onBack }: any) {
  const [associationEdit, setAssociationEdit] = useState<any>(null),
    [editing, setEditing] = useState(false),
    [dirty, setDirty] = useState(false),
    [title, setTitle] = useState(doc.title),
    [priority, setPriority] = useState(doc.priority),
    [saving, setSaving] = useState(false),
    [side, setSide] = useState("comments"),
    [ganttExpanded, setGanttExpanded] = useState(false),
    [sideWidth, setSideWidth] = useState(340),
    [body, setBody] = useState(""),
    [anchor, setAnchor] = useState<any>(null),
    [anchorRange, setAnchorRange] = useState<any>(null),
    [inlineComment, setInlineComment] = useState(false),
    [reply, setReply] = useState<any>(null),
    [selected, setSelected] = useState(""),
    [showResolved, setShowResolved] = useState(false),
    [conflict, setConflict] = useState(false),
    [base, setBase] = useState(doc.revision),
    [properties, setProperties] = useState(false),
    [workflowEdit, setWorkflowEdit] = useState(false),
    [roles, setRoles] = useState<any>([]);
  const layoutRef = useRef<any>(null);
  const [toolbarContainer, setToolbarContainer] = useState<any>(null);
  const inlineCommentRef = useRef(false);
  inlineCommentRef.current = inlineComment;
  const sideDrag = useRef<any>(null);
  const saveSideWidth = (width) => {
    lumo
      .invoke("storage.set", {
        key: "requirements.detailSideWidth",
        value: width,
      })
      .catch(() => {});
  };
  useEffect(() => {
    let mounted = true;
    lumo
      .invoke("storage.get", { key: "requirements.detailSideWidth" })
      .then((width) => {
        if (mounted && typeof width === "number" && Number.isFinite(width))
          setSideWidth(Math.min(680, Math.max(280, width)));
      })
      .catch(() => {});
    return () => {
      mounted = false;
    };
  }, []);
  function resizeSidebar(e) {
    if (!sideDrag.current) return;
    const rect = layoutRef.current.getBoundingClientRect();
    const width = Math.round(
      Math.max(280, Math.min(680, rect.width - 400, rect.right - e.clientX)),
    );
    sideDrag.current.width = width;
    setSideWidth(width);
  }
  function finishSidebar(e) {
    if (!sideDrag.current) return;
    saveSideWidth(sideDrag.current.width);
    sideDrag.current = null;
    if (e.currentTarget.hasPointerCapture(e.pointerId))
      e.currentTarget.releasePointerCapture(e.pointerId);
  }
  useEffect(() => {
    let alive = true;
    lumo
      .invoke("editor.context")
      .then((c) => {
        if (alive) setRoles(c.roles || []);
      })
      .catch(report);
    return () => {
      alive = false;
    };
  }, []);
  const flow = doc.workflow || {
    states: statusList.map(([id, label]) => ({ id, label })),
    transitions: Object.entries(transitions).flatMap(([from, targets]) =>
      targets.map((to) => ({ from, to })),
    ),
  };
  const stageNames = Object.fromEntries(flow.states.map((s) => [s.id, s.label]));
  const comments = useRef(doc.comments);
  comments.current = doc.comments;
  const selectComment = useRef<any>(null);
  selectComment.current = (id) => {
    setSide("comments");
    setShowResolved(true);
    setSelected(id);
    requestAnimationFrame(() =>
      document
        .getElementById("comment-" + id)
        ?.scrollIntoView({ block: "nearest", behavior: isReducedMotion() ? "instant" : "smooth" }),
    );
  };
  const draftKey = "requirements.draft." + doc.id;
  const draftState = useRef<any>(null);
  const [draftReady, setDraftReady] = useState(false);
  const [pendingDraft, setPendingDraft] = useState<any>(null);
  const [draftTick, setDraftTick] = useState(0);
  const isDirty = useRef(false);
  isDirty.current = dirty;
  const loaded = useRef(doc.revision);
  const editor = useDocumentEditor({
    extensions: [commentExtension(comments, selectComment)],
    label: "需求正文",
    content: doc.document,
    editable: false,
    editorProps: {
      attributes: {
        "aria-label": "需求正文",
        class: "lde-prose requirement-prose",
      },
    },
    onUpdate: ({ editor }: any) => {
      if (!editor.isEditable) return;
      setDirty(true);
      setDraftTick((v) => v + 1);
    },
    onSelectionUpdate: ({ editor }: any) => {
      if (!editor.isEditable && !inlineCommentRef.current) {
        const { from, to } = editor.state.selection;
        setAnchorRange({ from, to });
        setAnchor(selectedAnchor(editor.state.doc, from, to));
        setReply(null);
      }
    },
  });
  useEffect(() => {
    if (!editor) return;
    let active = true;
    (async () => {
      await draftJobs.get(draftKey)?.catch(() => {});
      const draft = await lumo.invoke("storage.get", { key: draftKey });
      if (!active) return;
      if (draft?.document && !doc.archived) {
        setPendingDraft(draft);
        draftState.current = draft;
      }
    })()
      .catch(report)
      .finally(() => active && setDraftReady(true));
    return () => {
      active = false;
      if (draftState.current) void storeDraft(draftKey, draftState.current);
    };
  }, [editor]);
  useEffect(() => {
    if (!editor || !draftReady) return;
    const value = dirty ? { title, priority, base, document: editor.getJSON() } : pendingDraft;
    draftState.current = value;
    const timer = setTimeout(() => void storeDraft(draftKey, value), 400);
    return () => clearTimeout(timer);
  }, [editor, draftReady, dirty, title, priority, base, draftTick, pendingDraft]);
  useEffect(() => {
    if (!editor || !draftReady) return;
    if (doc.revision !== loaded.current) {
      if (isDirty.current) {
        setConflict(true);
      } else {
        editor.commands.setContent(doc.document, { emitUpdate: false });
        setTitle(doc.title);
        setPriority(doc.priority);
        setBase(doc.revision);
        loaded.current = doc.revision;
      }
    }
    editor.view.dispatch(editor.state.tr.setMeta(commentKey, true));
  }, [doc.revision, editor, draftReady]);
  useEffect(() => {
    const editable = draftReady && editing && !doc.archived;
    if (editor && editor.isEditable !== editable) editor.setEditable(editable, false);
  }, [editing, editor, doc.archived, draftReady]);
  const saveRef = useRef<any>(null);
  saveRef.current = save;
  useEffect(() => {
    const key = (e) => {
      if ((e.metaKey || e.ctrlKey) && e.key === "s") {
        e.preventDefault();
        void saveRef.current?.();
      }
    };
    document.addEventListener("keydown", key);
    const warn = (e) => {
      if (isDirty.current) {
        e.preventDefault();
        e.returnValue = "";
      }
    };
    window.addEventListener("beforeunload", warn);
    return () => {
      document.removeEventListener("keydown", key);
      window.removeEventListener("beforeunload", warn);
    };
  }, []);
  async function mutate(action, args) {
    setSaving(true);
    try {
      const result = await api(action, {
        id: doc.id,
        expectedRevision: doc.revision,
        commandId: uid(),
        ...args,
      });
      onDoc(result);
      return result;
    } catch (e) {
      report(e);
      return null;
    } finally {
      setSaving(false);
    }
  }
  async function save() {
    if (!editor || !dirty || saving) return;
    setSaving(true);
    try {
      const d = await api("edit", {
        id: doc.id,
        expectedRevision: base,
        commandId: uid(),
        title,
        priority,
        document: editor.getJSON(),
      });
      draftState.current = null;
      await storeDraft(draftKey, null);
      setDirty(false);
      isDirty.current = false;
      setConflict(false);
      setBase(d.revision);
      loaded.current = d.revision;
      onDoc(d);
      message("需求已保存", "success");
    } catch (e) {
      report(e);
      setConflict(true);
    } finally {
      setSaving(false);
    }
  }
  async function back() {
    if (dirty && !(await confirmAction("正文尚未保存，确认放弃本次修改？"))) return;
    if (!pendingDraft) {
      draftState.current = null;
      await storeDraft(draftKey, null);
    }
    onBack();
  }
  function startEdit() {
    if (!editor || !draftReady || doc.archived || editing) return;
    if (pendingDraft) {
      editor.commands.setContent(pendingDraft.document, { emitUpdate: false });
      setTitle(pendingDraft.title);
      setPriority(pendingDraft.priority);
      setBase(pendingDraft.base);
      loaded.current = pendingDraft.base;
      setDirty(true);
      isDirty.current = true;
      setConflict(pendingDraft.base !== doc.revision);
      setPendingDraft(null);
      message("已恢复本机未保存的草稿", "info");
    }
    editor.setEditable(true, false);
    setEditing(true);
  }
  async function cancelEdit() {
    if (!editing) return;
    if (dirty && !(await confirmAction("放弃当前未保存的修改？"))) return;
    draftState.current = null;
    if (dirty) editor?.commands.setContent(doc.document, { emitUpdate: false });
    setTitle(doc.title);
    setPriority(doc.priority);
    setDirty(false);
    setConflict(false);
    setBase(doc.revision);
    loaded.current = doc.revision;
    editor?.setEditable(false, false);
    setEditing(false);
    await storeDraft(draftKey, null);
  }
  async function addComment(e) {
    e.preventDefault();
    if (dirty) {
      message("请先保存正文，再添加讨论", "info");
      return;
    }
    const args: Record<string, any> = {
      body: body.trim(),
      kind: "discussion",
      ...(anchor ? { anchor, documentRevision: doc.documentRevision } : {}),
      ...(reply ? { parentId: reply.id } : {}),
    };
    const result = await mutate("comment", args);
    if (result) {
      setBody("");
      setInlineComment(false);
      setAnchor(null);
      setReply(null);
      setSide("comments");
      message("讨论已记录", "success");
    }
  }
  async function sendToAgent() {
    try {
      if (!ctx.sessionId) throw Error("请先创建或选择会话，再关联此需求");
      if (!bound) {
        const d = await mutate("bind", {});
        if (!d) return;
        await onRefresh();
      }
      await lumo.invoke("composer.write", {
        mode: "append",
        references: [{ sourceId: "documents", itemId: doc.id }],
        text: "请处理此需求。执行开发、测试或评审时，请记录过程、产出和验收结论，并按实际进度更新需求状态。",
      });
      message("已添加到会话输入框，请确认后发送", "success");
    } catch (e) {
      report(e);
    }
  }
  const threads = doc.comments.filter((c) => !c.parentId && (showResolved || !c.resolved));
  return (
    <div className="detail">
      <header className="detail-nav">
        <div>
          <IconButton icon={ArrowLeft} label="返回需求列表" onClick={() => void back()} />
          <span>需求空间</span>
          <ChevronRight size={13} />
          <strong>{doc.number}</strong>
          <div className="header-metadata">
            <Status value={doc.status} workflow={flow} />
            <time>{date(doc.updatedAt)}</time>
            <small>v{doc.revision}</small>
          </div>
        </div>
        <div className="header-actions">
          {editing && (
            <Select
              label="需求优先级"
              value={priority}
              options={priorityList}
              onValueChange={(v) => {
                setPriority(v);
                setDirty(true);
              }}
            />
          )}
          <Button
            className="header-binding"
            aria-label="管理关联"
            disabled={saving || dirty || doc.archived}
            onClick={() =>
              setAssociationEdit({
                ...emptyAssociations(),
                ...doc.associations,
                expectedRevision: doc.revision,
              })
            }
          >
            <Link2 size={14} />
            管理关联
            <span>
              {(doc.associations?.sessionIds?.length || 0) +
                (doc.associations?.projectIds?.length || 0)}
            </span>
          </Button>
          <IconButton
            icon={Settings2}
            label="需求属性与排期"
            disabled={dirty || saving || doc.archived}
            onClick={() => setProperties(true)}
          />
          <IconButton icon={RefreshCw} label="刷新需求" onClick={() => void onRefresh()} />
        </div>
        <div className="detail-controls">
          <div className="view-switch">
            <Button aria-pressed={!editing} onClick={() => void cancelEdit()}>
              <Eye size={14} />
              阅读
            </Button>
            <Button
              aria-pressed={editing}
              disabled={doc.archived || !draftReady}
              onClick={startEdit}
            >
              <Pencil size={14} />
              编辑
            </Button>
          </div>
          <div className="toolbar-actions">
            {editing && (
              <>
                <span className="save-hint">{dirty ? "未保存" : "已保存"}</span>
                <Button
                  className="primary"
                  onClick={() => void save()}
                  loading={saving}
                  disabled={saving || !dirty}
                >
                  <Save size={14} />
                  {saving ? "保存中…" : "保存"}
                </Button>
              </>
            )}
            {ctx.surface === "tool" && (
              <Button onClick={() => void sendToAgent()} disabled={saving || dirty || doc.archived}>
                <ArrowUpRight size={15} />
                交给 Agent
              </Button>
            )}
          </div>
        </div>
      </header>
      {properties && (
        <Dialog title="需求属性与排期" onClose={() => setProperties(false)}>
          <PropertiesForm
            doc={doc}
            roles={roles}
            saving={saving}
            onCancel={() => setProperties(false)}
            onSave={async (args) => {
              if (await mutate("edit", args)) {
                setProperties(false);
                await onRefresh();
              }
            }}
          />
        </Dialog>
      )}
      {workflowEdit && (
        <Dialog
          className="workflow-modal"
          title="配置需求状态流程"
          onClose={() => setWorkflowEdit(false)}
        >
          <WorkflowForm
            doc={{ ...doc, workflow: flow }}
            saving={saving}
            onCancel={() => setWorkflowEdit(false)}
            onSave={async (args) => {
              if (await mutate("edit", args)) {
                setWorkflowEdit(false);
                await onRefresh();
              }
            }}
          />
        </Dialog>
      )}
      {ganttExpanded && (
        <Dialog
          title="需求执行甘特图"
          className="gantt-expanded"
          onClose={() => setGanttExpanded(false)}
        >
          <div className="gantt-expanded-content">
            <Gantt
              document={{ ...doc, workflow: flow }}
              onActivity={(id) => {
                setGanttExpanded(false);
                setSide("activity");
                setTimeout(
                  () =>
                    document.getElementById("activity-" + id)?.scrollIntoView({ block: "center" }),
                  50,
                );
              }}
            />
          </div>
        </Dialog>
      )}
      {editing && (
        <div
          className="requirement-editor-toolbar lumo-document-editor"
          ref={setToolbarContainer}
        />
      )}
      <div
        className="detail-layout"
        ref={layoutRef}
        style={{ "--discussion-width": sideWidth + "px" }}
      >
        <main className="document-scroll">
          <section className="document-heading">
            <div className="document-kicker">
              <span>{doc.number}</span>
              <span>需求文档</span>
              {doc.archived && <span>已归档</span>}
            </div>
            {editing ? (
              <Input
                className="title-input"
                aria-label="编辑需求标题"
                value={title}
                maxLength={160}
                onChange={(e) => {
                  setTitle(e.target.value);
                  setDirty(true);
                }}
              />
            ) : (
              <h1>{doc.title}</h1>
            )}
            <div className="document-properties">
              <span>
                {(doc.tags || []).map((t) => (
                  <span className="requirement-tag" key={t}>
                    {t}
                  </span>
                ))}
              </span>
              <span>
                {(doc.assigneeIds || [])
                  .map((id) => roles.find((r) => r.id === id)?.name || id)
                  .join("、")}
              </span>
            </div>
            {related.length > 1 &&
              related.some((d) => d.id === doc.id) &&
              ctx.surface === "tool" && (
                <div className="related-requirements">
                  <Select
                    label="切换关联需求"
                    disabled={dirty || saving}
                    value={doc.id}
                    onValueChange={async (id) => {
                      if (dirty) return;
                      try {
                        const target = await api("get", { id });
                        await api("bind", {
                          id,
                          expectedRevision: target.revision,
                          commandId: uid(),
                          selectOnly: true,
                        });
                        await onOpen(id);
                        await onRefresh();
                      } catch (e) {
                        report(e);
                      }
                    }}
                    options={related.map((d) => ({
                      value: d.id,
                      label: `${d.number} · ${d.title}`,
                    }))}
                  />
                </div>
              )}
          </section>
          {conflict && (
            <div className="conflict" role="status">
              <strong>其他成员更新了这份需求</strong>
              <p>你的修改仍保留在编辑器中。可复制内容后重新载入，合并后保存，避免覆盖团队更新。</p>
              <Button
                onClick={async () => {
                  if (await confirmAction("确认载入最新版本？当前未保存的正文会被替换。")) {
                    await cancelEdit();
                    setEditing(true);
                  }
                }}
              >
                载入最新版本
              </Button>
            </div>
          )}
          <article className={"document-page " + (editing ? "editing" : "")}>
            <DocumentEditor
              editor={editor}
              toolbarContainer={toolbarContainer}
              roles={roles}
              onSave={save}
              label="需求正文"
              contextTitle={title}
            />
            {!editing && !doc.plainText.trim() && (
              <p className="document-empty">
                还没有正文，点击「编辑」完善需求目标、功能范围和验收标准。
              </p>
            )}
            {!editing && anchor && !doc.archived && (
              <DocumentSelectionPopover
                editor={editor}
                range={anchorRange}
                composing={inlineComment}
                onClose={() => {
                  if (!saving) {
                    setInlineComment(false);
                    setAnchor(null);
                  }
                }}
              >
                {inlineComment ? (
                  <form className="selection-comment-editor" onSubmit={addComment}>
                    <div className="comment-input-shell">
                      <RoleInput
                        roles={roles}
                        id="inline-comment-body"
                        aria-label="划线评论内容"
                        placeholder="针对选中文字发表评论，@ 关注角色…"
                        value={body}
                        maxLength={10000}
                        onChange={setBody}
                      />
                      <Button
                        className="primary comment-send"
                        type="submit"
                        disabled={!body.trim() || saving || dirty}
                        aria-busy={saving}
                      >
                        <Send size={14} />
                        {saving ? "提交中…" : "发布"}
                      </Button>
                    </div>
                  </form>
                ) : (
                  <>
                    <Quote size={14} />
                    <span>已选择 {anchor.quote.length} 个字符</span>
                    <Button
                      onMouseDown={(e) => e.preventDefault()}
                      onClick={() => {
                        setReply(null);
                        setInlineComment(true);
                        requestAnimationFrame(() =>
                          document.getElementById("inline-comment-body")?.focus(),
                        );
                      }}
                    >
                      评论选中文字
                    </Button>
                    <IconButton icon={X} label="取消选区" onClick={() => setAnchor(null)} />
                  </>
                )}
              </DocumentSelectionPopover>
            )}
          </article>
          <footer className="document-footer">
            <span>
              {doc.plainText.trim().length.toLocaleString()} 字符 · {doc.comments.length} 条讨论
            </span>
            <Button
              disabled={saving || dirty}
              onClick={async () => {
                if (
                  await confirmAction(
                    doc.archived ? "恢复这份需求？" : "归档后文档和讨论仍保留，确认归档？",
                  )
                ) {
                  await mutate("archive", { archived: !doc.archived });
                  await onRefresh();
                }
              }}
            >
              {doc.archived ? <RotateCcw size={14} /> : <Archive size={14} />}{" "}
              {doc.archived ? "恢复需求" : "归档需求"}
            </Button>
          </footer>
        </main>
        <div
          className="discussion-resizer"
          role="separator"
          tabIndex={0}
          aria-label="调整需求右侧栏宽度"
          aria-orientation="vertical"
          aria-valuemin={280}
          aria-valuemax={680}
          aria-valuenow={sideWidth}
          onPointerDown={(e) => {
            if (e.button !== 0) return;
            e.preventDefault();
            e.currentTarget.blur();
            sideDrag.current = { width: sideWidth };
            e.currentTarget.setPointerCapture(e.pointerId);
          }}
          onPointerMove={resizeSidebar}
          onPointerUp={finishSidebar}
          onPointerCancel={finishSidebar}
          onLostPointerCapture={() => {
            sideDrag.current = null;
          }}
          onKeyDown={(e) => {
            if (["ArrowLeft", "ArrowRight", "Home", "End"].includes(e.key)) {
              e.preventDefault();
              const max = Math.max(
                280,
                Math.min(680, (layoutRef.current?.clientWidth || 1080) - 400),
              );
              const width =
                e.key === "Home"
                  ? 280
                  : e.key === "End"
                    ? max
                    : Math.max(280, Math.min(max, sideWidth + (e.key === "ArrowLeft" ? 20 : -20)));
              setSideWidth(width);
              saveSideWidth(width);
            }
          }}
        />
        <aside className="discussion-panel">
          <section className="status-panel">
            <div>
              <span className="section-label">交付进度</span>
              <Status value={doc.status} workflow={flow} />
            </div>
            <div className="stage-track" aria-label="需求阶段">
              {flow.states.map((stage) => {
                const active = stage.id === doc.status;
                const allowed = flow.transitions.some(
                  (edge) => edge.from === doc.status && edge.to === stage.id,
                );
                return (
                  <Button
                    key={stage.id}
                    type="button"
                    className={active ? "stage-current" : allowed ? "stage-available" : ""}
                    aria-label={"流转到 " + stage.label}
                    aria-current={active ? "step" : undefined}
                    disabled={active || !allowed || saving || dirty || doc.archived}
                    title={
                      active
                        ? "当前状态"
                        : allowed
                          ? "切换到「" + stage.label + "」"
                          : "当前阶段未配置到此状态的流转"
                    }
                    onClick={async () => {
                      if (
                        await mutate("status", {
                          status: stage.id,
                          note:
                            "手动将需求从「" +
                            stageNames[doc.status] +
                            "」切换为「" +
                            stage.label +
                            "」",
                        })
                      )
                        message("已切换为「" + stage.label + "」", "success");
                    }}
                  >
                    <span aria-hidden="true">{active ? <Check size={12} /> : null}</span>
                    {stage.label}
                  </Button>
                );
              })}
            </div>
            <Button
              className="secondary workflow-config"
              disabled={dirty || saving || doc.archived}
              onClick={() => setWorkflowEdit(true)}
            >
              <Settings2 size={13} />
              配置状态流程
            </Button>
          </section>
          <div className="discussion-tabs" role="tablist" aria-label="讨论与活动">
            <Button
              role="tab"
              aria-selected={side === "comments"}
              onClick={() => setSide("comments")}
            >
              <MessageSquare size={15} />
              讨论<span>{doc.comments.filter((c) => !c.parentId).length}</span>
            </Button>
            <Button
              role="tab"
              aria-selected={side === "activity"}
              onClick={() => setSide("activity")}
            >
              <History size={15} />
              活动
            </Button>
            <Button role="tab" aria-selected={side === "gantt"} onClick={() => setSide("gantt")}>
              <CalendarDays size={15} />
              甘特图
            </Button>
          </div>
          <div className="discussion-scroll">
            {side === "gantt" ? (
              <Gantt
                onExpand={() => setGanttExpanded(true)}
                document={{ ...doc, workflow: flow }}
                onActivity={(id) => {
                  setSide("activity");
                  setTimeout(
                    () =>
                      document
                        .getElementById("activity-" + id)
                        ?.scrollIntoView({ block: "center" }),
                    50,
                  );
                }}
              />
            ) : side === "comments" ? (
              <>
                <div className="discussion-filter">
                  <span>围绕需求展开讨论</span>
                  <Button
                    className="secondary"
                    aria-pressed={showResolved}
                    onClick={() => setShowResolved(!showResolved)}
                  >
                    {showResolved ? "隐藏已解决" : "显示已解决"}
                  </Button>
                </div>
                {!threads.length && (
                  <div className="discussion-empty">
                    <MessageSquare size={26} />
                    <h3>让细节更清晰</h3>
                    <p>选择正文的字词或段落发表评论，也可以在下方讨论整体需求。</p>
                  </div>
                )}
                {threads.map((c) => (
                  <section
                    id={"comment-" + c.id}
                    key={c.id}
                    className={
                      "thread " +
                      (selected === c.id ? "selected" : "") +
                      (c.resolved ? " resolved" : "")
                    }
                  >
                    <Comment c={c} />
                    {c.anchor && (
                      <button
                        className="quote-anchor"
                        onClick={() => {
                          if (c.anchor.detached) {
                            message("引用段落已变更，原始引用保留供核对", "info");
                            return;
                          }
                          const { positions } = documentIndex(editor.state.doc);
                          editor.commands.setTextSelection({
                            from: positions[c.anchor.from],
                            to: positions[c.anchor.to - 1] + 1,
                          });
                          editor.commands.scrollIntoView();
                          setSelected(c.id);
                        }}
                      >
                        <Quote size={13} />
                        <span>{c.anchor.quote}</span>
                        {c.anchor.detached && <small>原文已变更</small>}
                      </button>
                    )}
                    <p className="comment-body">{renderRoleText(c.body)}</p>
                    {(c.runId || c.artifact) && (
                      <div className="activity-resource">
                        {c.runId && <span>执行：{c.runId}</span>}
                        {c.artifact && <span>产出：{c.artifact}</span>}
                      </div>
                    )}
                    {doc.comments
                      .filter((r) => r.parentId === c.id)
                      .map((r) => (
                        <div className="reply" key={r.id}>
                          <Comment c={r} />
                          <p className="comment-body">{renderRoleText(r.body)}</p>
                        </div>
                      ))}
                    <div className="thread-actions">
                      <Button
                        disabled={doc.archived || dirty}
                        onClick={() => {
                          setReply(c);
                          setAnchor(null);
                          document.getElementById("comment-body")?.focus();
                        }}
                      >
                        回复
                      </Button>
                      <Button
                        disabled={saving || doc.archived || dirty}
                        onClick={() =>
                          void mutate("resolve", {
                            commentId: c.id,
                            resolved: !c.resolved,
                          })
                        }
                      >
                        <Check size={13} />
                        {c.resolved ? "重新打开" : "标记解决"}
                      </Button>
                    </div>
                  </section>
                ))}
              </>
            ) : (
              <div className="activity-list">
                {[...doc.activity].reverse().map((a) => (
                  <div className="activity" id={"activity-" + a.id} key={a.id}>
                    <span className="activity-dot" />
                    <div>
                      <header>
                        <strong>{a.actor.role || a.actor.name || "团队成员"}</strong>
                        <time>{date(a.at)}</time>
                      </header>
                      <p>
                        {a.kind === "status"
                          ? `${stageNames[a.details.from] || a.details.from} → ${stageNames[a.details.to] || a.details.to}`
                          : {
                              created: "创建了需求",
                              edited: "更新了正文或属性",
                              commented: "添加了讨论",
                              resolved: "更新了讨论处理状态",
                              bound: a.body,
                              archived: a.body,
                            }[a.kind] || a.kind}
                      </p>
                      {["status", "commented"].includes(a.kind) && (
                        <blockquote>{a.body}</blockquote>
                      )}
                      {a.sessionId && <small>关联会话 · {a.sessionId.slice(0, 8)}</small>}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
          {side === "comments" && !doc.archived && !inlineComment && (
            <form className="comment-compose" onSubmit={addComment}>
              {anchor && (
                <div className="compose-context">
                  <Quote size={13} />
                  <span>{anchor.quote}</span>
                  <IconButton icon={X} label="取消划词评论" onClick={() => setAnchor(null)} />
                </div>
              )}
              {reply && (
                <div className="compose-context">
                  <MessageSquare size={13} />
                  <span>
                    回复 {reply.actor.role || reply.actor.name}：{reply.body}
                  </span>
                  <IconButton icon={X} label="取消回复" onClick={() => setReply(null)} />
                </div>
              )}
              <div className="comment-input-shell">
                <RoleInput
                  roles={roles}
                  id="comment-body"
                  aria-label="评论内容"
                  placeholder={anchor ? "针对选中文字提出意见…" : "输入评论，@ 关注角色…"}
                  value={body}
                  maxLength={10000}
                  onChange={setBody}
                />
                <Button
                  className="primary comment-send"
                  type="submit"
                  onMouseDown={(e) => e.preventDefault()}
                  disabled={!body.trim() || saving || dirty}
                >
                  <Send size={14} />
                  {saving ? "提交中…" : "发布"}
                </Button>
              </div>
            </form>
          )}
        </aside>
      </div>
      {associationEdit && (
        <Dialog title="管理需求关联" onClose={() => !saving && setAssociationEdit(null)}>
          <form
            onSubmit={async (e) => {
              e.preventDefault();
              const d = await mutate("bind", associationEdit);
              if (d) {
                setAssociationEdit(null);
                await onRefresh();
                message("需求关联已更新", "success");
              }
            }}
          >
            <div className="modal-body">
              <p className="form-help">
                选择参与此需求的会话和项目。取消选择只移除关联，保留会话与需求内容。
              </p>
              <AssociationPicker
                value={associationEdit}
                onChange={setAssociationEdit}
                catalog={catalog}
                ctx={ctx}
                disabled={saving}
              />
            </div>
            <footer>
              <Button type="button" disabled={saving} onClick={() => setAssociationEdit(null)}>
                取消
              </Button>
              <Button type="submit" className="primary" disabled={saving}>
                {saving ? "保存中…" : "保存关联"}
              </Button>
            </footer>
          </form>
        </Dialog>
      )}
    </div>
  );
}
function Comment({ c }: any) {
  return (
    <header className="comment-author">
      <span className={"avatar " + (c.actor.source === "agent" ? "agent" : "")}>
        {(c.actor.role || c.actor.name || "团").slice(0, 1)}
      </span>
      <div>
        <strong>
          {c.actor.role || c.actor.name || "团队成员"}
          {c.actor.source === "agent" && <small>Agent</small>}
        </strong>
        <time>
          {date(c.at)} · {kindList.find((k) => k.value === c.kind)?.label || "讨论"}
        </time>
      </div>
      {c.resolved && <CheckCircle2 size={15} aria-label="已解决" />}
    </header>
  );
}
createRoot(document.getElementById("root")).render(<App />);

function renderRoleText(text) {
  return String(text)
    .split(/(@\[[^\]]+\]\(role:[^)]+\))/g)
    .map((part, i) => {
      const m = part.match(/^@\[([^\]]+)\]\(role:([^)]+)\)$/);
      return m ? (
        <span className="lde-role" data-role-id={m[2]} key={i}>
          @{m[1]}
        </span>
      ) : (
        part
      );
    });
}
