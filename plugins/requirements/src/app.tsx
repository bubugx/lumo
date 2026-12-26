import { getUiLocale, uiText, useUiLocale } from "@lumo/ui/locale";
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
import { requirementStages, requirementStatus } from "./workflow-copy.ts";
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
const transitions: Record<string, any> = {
  draft: ["ready"],
  ready: ["draft", "developing"],
  developing: ["ready", "testing"],
  testing: ["developing", "done"],
  done: ["developing"],
};
const priorityList: any[] = [
  {
    value: "low",
    get label() {
      return uiText("低优先级", "Low priority");
    },
  },
  {
    value: "normal",
    get label() {
      return uiText("普通优先级", "Normal priority");
    },
  },
  {
    value: "high",
    get label() {
      return uiText("高优先级", "High priority");
    },
  },
  {
    value: "urgent",
    get label() {
      return uiText("紧急", "Urgent");
    },
  },
];
const kindList: any[] = [
  {
    value: "discussion",
    get label() {
      return uiText("讨论", "Discussion");
    },
  },
  {
    value: "development",
    get label() {
      return uiText("开发记录", "Development note");
    },
  },
  {
    value: "testing",
    get label() {
      return uiText("测试验收", "Test and acceptance");
    },
  },
  {
    value: "review",
    get label() {
      return uiText("需求评审", "Requirements review");
    },
  },
  {
    value: "delivery",
    get label() {
      return uiText("交付记录", "Delivery note");
    },
  },
];
const date = (v) =>
  new Intl.DateTimeFormat(getUiLocale(), {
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
      {requirementStatus(value, workflow?.states?.find((s) => s.id === value)?.label)}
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
    ["sessionIds", "sessions", uiText("会话", "Session")],
    ["projectIds", "projects", uiText("项目", "Project")],
  ];
  const label = (key, id) =>
    (catalog[key] || []).find((t) => t.id === id)?.name ||
    (key === "sessions" && id === ctx.sessionId
      ? ctx.sessionName
      : uiText("已移除或归档的关联", "Removed or archived association"));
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
        aria-label={uiText("选择关联会话或项目", "Link sessions or projects")}
        aria-expanded={expanded}
        disabled={disabled}
        onClick={() => setExpanded(!expanded)}
      >
        <Link2 size={17} />
        <span>
          <strong>{uiText("关联会话与项目", "Linked sessions and projects")}</strong>
          <small>
            {value.sessionIds.length || value.projectIds.length
              ? uiText(
                  "{0} 个会话 · {1} 个项目",
                  "Sessions: {0} · Projects: {1}",
                  value.sessionIds.length,
                  value.projectIds.length,
                )
              : uiText(
                  "选择已有会话或项目，可多选",
                  "Select one or more existing sessions or projects",
                )}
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
                  label={uiText("移除{0}关联 {1}", "Unlink {0} {1}", title, label(group, id))}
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
          <div
            className="association-tabs"
            role="tablist"
            aria-label={uiText("关联目标类型", "Association type")}
          >
            {[
              ["sessions", uiText("会话", "Session")],
              ["projects", uiText("项目", "Project")],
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
                aria-label={uiText("搜索关联目标", "Search link targets")}
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder={
                  tab === "sessions"
                    ? uiText("搜索已有会话…", "Search sessions…")
                    : uiText("搜索已有项目…", "Search projects…")
                }
              />
            </div>
          )}
          <div
            className="association-results"
            role="group"
            aria-label={
              tab === "sessions"
                ? uiText("可关联会话", "Available sessions")
                : uiText("可关联项目", "Available projects")
            }
          >
            {!rows.length && (
              <p className="association-empty">
                {searchable && search
                  ? uiText("没有匹配的结果", "No matching results")
                  : tab === "sessions"
                    ? uiText("暂无可关联会话", "No sessions to link")
                    : uiText("暂无可关联项目", "No projects to link")}
              </p>
            )}
            {rows.map((t) => (
              <Button
                key={t.id}
                type="button"
                className="association-option"
                aria-label={uiText(
                  "关联{0} {1}",
                  "Link {0} {1}",
                  tab === "sessions" ? uiText("会话", "Session") : uiText("项目", "Project"),
                  t.name,
                )}
                aria-pressed={value[key].includes(t.id)}
                disabled={disabled}
                onClick={() => toggle(key, t.id)}
              >
                <span className="association-check">
                  {value[key].includes(t.id) && <Check size={13} />}
                </span>
                <span className="association-option-name">
                  <strong>{t.name || uiText("未命名", "Untitled")}</strong>
                  {tab === "sessions" && (
                    <small>
                      {(catalog.projects || []).find((p) => p.id === t.workspaceId)?.name ||
                        uiText("独立会话", "Standalone session")}
                      {t.id === ctx.sessionId ? uiText(" · 当前会话", " · Current session") : ""}
                    </small>
                  )}
                </span>
              </Button>
            ))}
          </div>
        </div>
      )}
      <p className="association-help">
        {uiText(
          "一个需求可以关联多个会话与项目。关联项目后，该项目的会话也可打开此需求。",
          "A requirement can link to multiple sessions and projects. When you link a project, its sessions can open the requirement.",
        )}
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
                      title: uiText("查看段落讨论", "View paragraph discussion"),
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
  useUiLocale();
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
      message(uiText("需求已创建", "Requirement created"), "success");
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
                <h1>{uiText("需求空间", "Requirements")}</h1>
              </div>
            </div>
            <div className="hub-header-actions">
              <Button
                disabled={loading || saving}
                onClick={() => setGroupEditor({ name: "", create: true })}
              >
                <Tags size={16} />
                {uiText("新建分组", "New group")}
              </Button>
              <Button
                className="primary"
                loading={saving}
                disabled={loading || saving}
                onClick={startCreate}
              >
                <Plus size={16} />
                {uiText("新建需求", "New requirement")}
              </Button>
            </div>
          </header>
          <main className="hub-content">
            <div className="management-summary">
              <span>
                {total} {uiText("份需求", "requirements")}
              </span>
              <div className="view-switch">
                <Button aria-pressed={listMode === "list"} onClick={() => setListMode("list")}>
                  {uiText("需求列表", "Requirements list")}
                </Button>
                <Button aria-pressed={listMode === "gantt"} onClick={() => setListMode("gantt")}>
                  <CalendarDays size={14} />
                  {uiText("甘特图", "Gantt chart")}
                </Button>
              </div>
            </div>
            <div className="filters">
              <Select
                label={uiText("需求分组方式", "Group requirements by")}
                value={groupMode}
                onValueChange={setGroupMode}
                options={[
                  { value: "project", label: uiText("按项目分组", "Group by project") },
                  { value: "tag", label: uiText("按自定义分组", "Use custom groups") },
                ]}
              />

              <div className="search">
                <Search size={16} />
                <Input
                  aria-label={uiText("搜索需求", "Search requirements")}
                  placeholder={uiText("搜索标题、编号或正文…", "Search title, number, or content…")}
                  value={query}
                  onChange={(e) => {
                    setQuery(e.target.value);
                    setPage(0);
                  }}
                />
              </div>
              <Select
                label={uiText("筛选需求状态", "Filter requirements by status")}
                value={filter}
                onValueChange={(v) => {
                  setFilter(v);
                  setPage(0);
                }}
                options={[
                  { value: "", label: uiText("所有状态", "All statuses") },
                  ...availableStates.map((s) => ({
                    value: s.id,
                    label: requirementStatus(s.id, s.label),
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
                {uiText("已归档", "Archived")}
              </Button>
            </div>
            {error ? (
              <div className="empty">
                <MessageFeedback>{error}</MessageFeedback>
                <p>
                  {uiText(
                    "暂时无法读取需求，请重试。",
                    "Requirements could not be loaded. Try again.",
                  )}
                </p>
                <Button onClick={() => void refresh()}>{uiText("重试", "Retry")}</Button>
              </div>
            ) : loading ? (
              <div className="empty" role="status">
                {uiText("正在读取需求…", "Loading requirements…")}
              </div>
            ) : !items.length &&
              !(groupMode === "tag" && customGroups.length && !query && !filter && !archived) ? (
              <div className="empty">
                <FileText size={35} />
                <h3>
                  {query || filter
                    ? uiText("没有匹配的需求", "No matching requirements")
                    : archived
                      ? uiText("暂无已归档需求", "No archived requirements")
                      : uiText("把下一个好想法写下来", "Capture your next idea")}
                </h3>
                <p>
                  {query || filter || archived
                    ? uiText(
                        "调整关键词或筛选条件后，再查看需求列表。",
                        "Change the search or filters to see matching requirements.",
                      )
                    : uiText(
                        "创建需求文档，与团队讨论细节，再跟进开发和验收。",
                        "Create a requirement, discuss the details with your team, and follow development and acceptance.",
                      )}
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
                  {query || filter || archived
                    ? uiText("清除筛选", "Clear filters")
                    : uiText("创建第一份需求", "Create a requirement")}
                  <ArrowUpRight size={15} />
                </Button>
              </div>
            ) : (
              <>
                <div className="list-label">
                  <span>
                    {uiText("需求文档 ·", "Requirements ·")} {total}
                  </span>
                  <span>{uiText("最近更新", "Last updated")}</span>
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
                  <div
                    className="pagination"
                    aria-label={uiText("需求列表分页", "Requirements pagination")}
                  >
                    <span>
                      {uiText("第", "Showing")} {page * 50 + 1}–{Math.min(total, (page + 1) * 50)}{" "}
                      {uiText("份，共", "of")} {total} {uiText("份", "requirements")}
                    </span>
                    <Button disabled={page === 0} onClick={() => setPage(page - 1)}>
                      {uiText("上一页", "Previous page")}
                    </Button>
                    <Button disabled={(page + 1) * 50 >= total} onClick={() => setPage(page + 1)}>
                      {uiText("下一页", "Next page")}
                    </Button>
                  </div>
                )}
              </>
            )}
            <footer className="hub-footer">
              <span>
                <span className="online-dot" />
                {uiText("本机持久保存", "Saved locally")}
              </span>
              <span>{uiText("需求 · 讨论 · 交付", "Requirements · Discussion · Delivery")}</span>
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
        <Dialog
          title={uiText("新建需求", "New requirement")}
          onClose={() => !saving && setCreate(false)}
        >
          <form onSubmit={createDoc}>
            <div className="modal-body">
              <label>
                {uiText("需求标题", "Requirement title")}
                <Input
                  autoFocus
                  aria-label={uiText("需求标题", "Requirement title")}
                  placeholder={uiText(
                    "例如：支持团队共享任务看板",
                    "Example: Share task boards across the team",
                  )}
                  value={createTitle}
                  maxLength={160}
                  onChange={(e) => setCreateTitle(e.target.value)}
                  required
                />
              </label>
              <p className="form-help">
                {uiText(
                  "先给想法一个名字，创建后完善正文、验收标准和讨论。",
                  "Give your idea a title. Then add details, acceptance criteria, and discussion.",
                )}
              </p>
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
                {uiText("取消", "Cancel")}
              </Button>
              <Button
                className="primary"
                type="submit"
                loading={saving}
                disabled={saving || !createTitle.trim()}
              >
                {saving
                  ? uiText("正在创建…", "Creating…")
                  : uiText("创建需求", "Create requirement")}
              </Button>
            </footer>
          </form>
        </Dialog>
      )}
      {groupEditor && (
        <Dialog
          title={
            groupEditor.create
              ? uiText("新建分组", "New group")
              : uiText("管理分组", "Manage group")
          }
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
      if (!current)
        throw Error(
          uiText(
            "分组已移除，请关闭后重试",
            "This group was removed. Close the dialog and try again.",
          ),
        );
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
      message(
        group.create
          ? uiText("分组已创建", "Group created")
          : uiText("分组已更新", "Group updated"),
        "success",
      );
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  }
  async function remove() {
    if (
      !(await confirmAction(
        uiText(
          "删除分组后，需求文档和讨论仍会保留，仅移除此分组归属。",
          "Deleting the group removes its memberships. The requirements and discussions remain available.",
        ),
        {
          title: uiText("删除分组", "Delete group"),
          confirmText: uiText("删除分组", "Delete group"),
          danger: true,
        },
      ))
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
      message(uiText("分组已删除", "Group deleted"), "success");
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
          {uiText("分组名称", "Group name")}
          <Input
            aria-label={uiText("分组名称", "Group name")}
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
              {uiText("分组内需求", "Group requirements")}
              <Input
                aria-label={uiText("搜索分组需求", "Search group requirements")}
                placeholder={uiText("搜索标题或编号", "Search title or number")}
                value={query}
                onChange={(e) => setQuery(e.target.value)}
              />
            </label>
            <span className="group-selection-count">
              {uiText("已选择", "Selected")} {members.length} {uiText("份需求", "requirements")}
            </span>
            <div
              className="group-document-picker"
              aria-label={uiText("选择分组需求", "Select requirements for this group")}
            >
              {loading ? (
                <p role="status">{uiText("正在读取需求…", "Loading requirements…")}</p>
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
                          {d.archived ? uiText(" · 已归档", " · Archived") : ""}
                        </small>
                        <strong>{d.title}</strong>
                      </span>
                    </label>
                  ))
              )}
              {!loading && !docs.length && (
                <p>
                  {uiText(
                    "暂无需求，创建需求后可在这里加入分组。",
                    "Create a requirement, then add it to this group.",
                  )}
                </p>
              )}
            </div>
          </>
        )}
        {group.create && (
          <p className="association-help">
            {uiText(
              "创建后可在分组行点击“管理”，选择已有需求加入。空分组也会保留。",
              "After creating the group, choose Manage in its row to add requirements. Empty groups are preserved.",
            )}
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
            {uiText("删除分组", "Delete group")}
          </Button>
        )}
        <Button type="button" disabled={busy} onClick={onClose}>
          {uiText("取消", "Cancel")}
        </Button>
        <Button className="primary" type="submit" disabled={busy || loading || !name.trim()}>
          {busy
            ? uiText("保存中…", "Saving…")
            : group.create
              ? uiText("创建分组", "Create group")
              : uiText("保存分组", "Save group")}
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
    states: requirementStages,
    transitions: Object.entries(transitions).flatMap(([from, targets]) =>
      targets.map((to) => ({ from, to })),
    ),
  };
  const stageNames = Object.fromEntries(
    flow.states.map((s) => [s.id, requirementStatus(s.id, s.label)]),
  );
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
    label: uiText("需求正文", "Requirement content"),
    content: doc.document,
    editable: false,
    editorProps: {
      attributes: {
        "aria-label": uiText("需求正文", "Requirement content"),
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
      message(uiText("需求已保存", "Requirement saved"), "success");
    } catch (e) {
      report(e);
      setConflict(true);
    } finally {
      setSaving(false);
    }
  }
  async function back() {
    if (
      dirty &&
      !(await confirmAction(
        uiText("正文尚未保存，确认放弃本次修改？", "Discard unsaved changes to the content?"),
      ))
    )
      return;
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
      message(uiText("已恢复本机未保存的草稿", "The unsaved local draft was restored"), "info");
    }
    editor.setEditable(true, false);
    setEditing(true);
  }
  async function cancelEdit() {
    if (!editing) return;
    if (
      dirty &&
      !(await confirmAction(
        uiText("放弃当前未保存的修改？", "Discard the current unsaved changes?"),
      ))
    )
      return;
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
      message(
        uiText("请先保存正文，再添加讨论", "Save the content before adding a discussion"),
        "info",
      );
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
      message(uiText("讨论已记录", "Discussion added"), "success");
    }
  }
  async function sendToAgent() {
    try {
      if (!ctx.sessionId)
        throw Error(
          uiText(
            "请先创建或选择会话，再关联此需求",
            "Create or select a session before linking this requirement",
          ),
        );
      if (!bound) {
        const d = await mutate("bind", {});
        if (!d) return;
        await onRefresh();
      }
      await lumo.invoke("composer.write", {
        mode: "append",
        references: [{ sourceId: "documents", itemId: doc.id }],
        text: uiText(
          "请处理此需求。执行开发、测试或评审时，请记录过程、产出和验收结论，并按实际进度更新需求状态。",
          "Work on this requirement. Record progress, results, and acceptance decisions during development, testing, or review. Update the requirement status as work progresses.",
        ),
      });
      message(
        uiText(
          "已添加到会话输入框，请确认后发送",
          "Added to the session composer. Review it before sending.",
        ),
        "success",
      );
    } catch (e) {
      report(e);
    }
  }
  const threads = doc.comments.filter((c) => !c.parentId && (showResolved || !c.resolved));
  return (
    <div className="detail">
      <header className="detail-nav">
        <div>
          <IconButton
            icon={ArrowLeft}
            label={uiText("返回需求列表", "Back to requirements")}
            onClick={() => void back()}
          />
          <span>{uiText("需求空间", "Requirements")}</span>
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
              label={uiText("需求优先级", "Requirement priority")}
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
            aria-label={uiText("管理关联", "Manage associations")}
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
            {uiText("管理关联", "Manage associations")}
            <span>
              {(doc.associations?.sessionIds?.length || 0) +
                (doc.associations?.projectIds?.length || 0)}
            </span>
          </Button>
          <IconButton
            icon={Settings2}
            label={uiText("需求属性与排期", "Requirement properties and schedule")}
            disabled={dirty || saving || doc.archived}
            onClick={() => setProperties(true)}
          />
          <IconButton
            icon={RefreshCw}
            label={uiText("刷新需求", "Refresh requirement")}
            onClick={() => void onRefresh()}
          />
        </div>
        <div className="detail-controls">
          <div className="view-switch">
            <Button aria-pressed={!editing} onClick={() => void cancelEdit()}>
              <Eye size={14} />
              {uiText("阅读", "Read")}
            </Button>
            <Button
              aria-pressed={editing}
              disabled={doc.archived || !draftReady}
              onClick={startEdit}
            >
              <Pencil size={14} />
              {uiText("编辑", "Edit")}
            </Button>
          </div>
          <div className="toolbar-actions">
            {editing && (
              <>
                <span className="save-hint">
                  {dirty ? uiText("未保存", "Unsaved") : uiText("已保存", "Saved")}
                </span>
                <Button
                  className="primary"
                  onClick={() => void save()}
                  loading={saving}
                  disabled={saving || !dirty}
                >
                  <Save size={14} />
                  {saving ? uiText("保存中…", "Saving…") : uiText("保存", "Save")}
                </Button>
              </>
            )}
            {ctx.surface === "tool" && (
              <Button onClick={() => void sendToAgent()} disabled={saving || dirty || doc.archived}>
                <ArrowUpRight size={15} />
                {uiText("交给 Agent", "Assign to Agent")}
              </Button>
            )}
          </div>
        </div>
      </header>
      {properties && (
        <Dialog
          title={uiText("需求属性与排期", "Requirement properties and schedule")}
          onClose={() => setProperties(false)}
        >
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
          title={uiText("配置需求状态流程", "Configure requirement workflow")}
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
          title={uiText("需求执行甘特图", "Requirement execution chart")}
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
              <span>{uiText("需求文档", "Requirement document")}</span>
              {doc.archived && <span>{uiText("已归档", "Archived")}</span>}
            </div>
            {editing ? (
              <Input
                className="title-input"
                aria-label={uiText("编辑需求标题", "Edit requirement title")}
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
                    label={uiText("切换关联需求", "Switch linked requirement")}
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
              <strong>
                {uiText("其他成员更新了这份需求", "Another team member updated this requirement")}
              </strong>
              <p>
                {uiText(
                  "你的修改仍保留在编辑器中。可复制内容后重新载入，合并后保存，避免覆盖团队更新。",
                  "Your edits remain in the editor. Copy them before reloading, then merge the updates before saving.",
                )}
              </p>
              <Button
                onClick={async () => {
                  if (
                    await confirmAction(
                      uiText(
                        "确认载入最新版本？当前未保存的正文会被替换。",
                        "Load the latest version? This replaces the unsaved content.",
                      ),
                    )
                  ) {
                    await cancelEdit();
                    setEditing(true);
                  }
                }}
              >
                {uiText("载入最新版本", "Load latest version")}
              </Button>
            </div>
          )}
          <article className={"document-page " + (editing ? "editing" : "")}>
            <DocumentEditor
              editor={editor}
              toolbarContainer={toolbarContainer}
              roles={roles}
              onSave={save}
              label={uiText("需求正文", "Requirement content")}
              contextTitle={title}
            />
            {!editing && !doc.plainText.trim() && (
              <p className="document-empty">
                {uiText(
                  "还没有正文，点击「编辑」完善需求目标、功能范围和验收标准。",
                  "Add the goals, scope, and acceptance criteria with Edit.",
                )}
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
                        aria-label={uiText("划线评论内容", "Comment on the selection")}
                        placeholder={uiText(
                          "针对选中文字发表评论，@ 关注角色…",
                          "Comment on the selection or @mention a role…",
                        )}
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
                        {saving ? uiText("提交中…", "Submitting…") : uiText("发布", "Post")}
                      </Button>
                    </div>
                  </form>
                ) : (
                  <>
                    <Quote size={14} />
                    <span>
                      {uiText("已选择", "Selected")} {anchor.quote.length}{" "}
                      {uiText("个字符", "characters")}
                    </span>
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
                      {uiText("评论选中文字", "Comment on selected text")}
                    </Button>
                    <IconButton
                      icon={X}
                      label={uiText("取消选区", "Clear selection")}
                      onClick={() => setAnchor(null)}
                    />
                  </>
                )}
              </DocumentSelectionPopover>
            )}
          </article>
          <footer className="document-footer">
            <span>
              {doc.plainText.trim().length.toLocaleString(getUiLocale())}{" "}
              {uiText("字符 ·", "characters ·")} {doc.comments.length}{" "}
              {uiText("条讨论", "discussions")}
            </span>
            <Button
              disabled={saving || dirty}
              onClick={async () => {
                if (
                  await confirmAction(
                    doc.archived
                      ? uiText("恢复这份需求？", "Restore this requirement?")
                      : uiText(
                          "归档后文档和讨论仍保留，确认归档？",
                          "Archive this requirement and keep its document and discussion?",
                        ),
                  )
                ) {
                  await mutate("archive", { archived: !doc.archived });
                  await onRefresh();
                }
              }}
            >
              {doc.archived ? <RotateCcw size={14} /> : <Archive size={14} />}{" "}
              {doc.archived
                ? uiText("恢复需求", "Restore requirement")
                : uiText("归档需求", "Archive requirement")}
            </Button>
          </footer>
        </main>
        <div
          className="discussion-resizer"
          role="separator"
          tabIndex={0}
          aria-label={uiText("调整需求右侧栏宽度", "Resize the requirement sidebar")}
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
              <span className="section-label">{uiText("交付进度", "Delivery progress")}</span>
              <Status value={doc.status} workflow={flow} />
            </div>
            <div className="stage-track" aria-label={uiText("需求阶段", "Requirement stage")}>
              {flow.states.map((stage) => {
                const name = requirementStatus(stage.id, stage.label);
                const active = stage.id === doc.status;
                const allowed = flow.transitions.some(
                  (edge) => edge.from === doc.status && edge.to === stage.id,
                );
                return (
                  <Button
                    key={stage.id}
                    type="button"
                    className={active ? "stage-current" : allowed ? "stage-available" : ""}
                    aria-label={uiText("流转到 ", "Move to ") + name}
                    aria-current={active ? "step" : undefined}
                    disabled={active || !allowed || saving || dirty || doc.archived}
                    title={
                      active
                        ? uiText("当前状态", "Current status")
                        : allowed
                          ? uiText("切换到「{0}」", "Move to “{0}”", name)
                          : uiText(
                              "当前阶段未配置到此状态的流转",
                              "The current stage has no transition to this status",
                            )
                    }
                    onClick={async () => {
                      if (
                        await mutate("status", {
                          status: stage.id,
                          note: uiText(
                            "手动将需求从「{0}」切换为「{1}」",
                            "Manually moved the requirement from “{0}” to “{1}”",
                            stageNames[doc.status],
                            name,
                          ),
                        })
                      )
                        message(uiText("已切换为「{0}」", "Moved to “{0}”", name), "success");
                    }}
                  >
                    <span aria-hidden="true">{active ? <Check size={12} /> : null}</span>
                    {name}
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
              {uiText("配置状态流程", "Configure workflow")}
            </Button>
          </section>
          <div
            className="discussion-tabs"
            role="tablist"
            aria-label={uiText("讨论与活动", "Discussion and activity")}
          >
            <Button
              role="tab"
              aria-selected={side === "comments"}
              onClick={() => setSide("comments")}
            >
              <MessageSquare size={15} />
              {uiText("讨论", "Discussion")}
              <span>{doc.comments.filter((c) => !c.parentId).length}</span>
            </Button>
            <Button
              role="tab"
              aria-selected={side === "activity"}
              onClick={() => setSide("activity")}
            >
              <History size={15} />
              {uiText("活动", "Activity")}
            </Button>
            <Button role="tab" aria-selected={side === "gantt"} onClick={() => setSide("gantt")}>
              <CalendarDays size={15} />
              {uiText("甘特图", "Gantt chart")}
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
                  <span>{uiText("围绕需求展开讨论", "Discuss this requirement")}</span>
                  <Button
                    className="secondary"
                    aria-pressed={showResolved}
                    onClick={() => setShowResolved(!showResolved)}
                  >
                    {showResolved
                      ? uiText("隐藏已解决", "Hide resolved")
                      : uiText("显示已解决", "Show resolved")}
                  </Button>
                </div>
                {!threads.length && (
                  <div className="discussion-empty">
                    <MessageSquare size={26} />
                    <h3>{uiText("让细节更清晰", "Clarify the details")}</h3>
                    <p>
                      {uiText(
                        "选择正文的字词或段落发表评论，也可以在下方讨论整体需求。",
                        "Select a word or paragraph to comment, or discuss the whole requirement below.",
                      )}
                    </p>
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
                            message(
                              uiText(
                                "引用段落已变更，原始引用保留供核对",
                                "The referenced passage changed. The original quote is available for review.",
                              ),
                              "info",
                            );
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
                        {c.anchor.detached && (
                          <small>{uiText("原文已变更", "Original text changed")}</small>
                        )}
                      </button>
                    )}
                    <p className="comment-body">{renderRoleText(c.body)}</p>
                    {(c.runId || c.artifact) && (
                      <div className="activity-resource">
                        {c.runId && (
                          <span>
                            {uiText("执行：", "Action:")}
                            {c.runId}
                          </span>
                        )}
                        {c.artifact && (
                          <span>
                            {uiText("产出：", "Output:")}
                            {c.artifact}
                          </span>
                        )}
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
                        {uiText("回复", "Reply")}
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
                        {c.resolved ? uiText("重新打开", "Reopen") : uiText("标记解决", "Resolve")}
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
                        <strong>
                          {a.actor.role || a.actor.name || uiText("团队成员", "Team member")}
                        </strong>
                        <time>{date(a.at)}</time>
                      </header>
                      <p>
                        {a.kind === "status"
                          ? `${stageNames[a.details.from] || a.details.from} → ${stageNames[a.details.to] || a.details.to}`
                          : {
                              created: uiText("创建了需求", "Created the requirement"),
                              edited: uiText(
                                "更新了正文或属性",
                                "Updated the content or properties",
                              ),
                              commented: uiText("添加了讨论", "Added a discussion"),
                              resolved: uiText(
                                "更新了讨论处理状态",
                                "Updated the discussion status",
                              ),
                              bound: a.body,
                              archived: a.body,
                            }[a.kind] || a.kind}
                      </p>
                      {["status", "commented"].includes(a.kind) && (
                        <blockquote>{a.body}</blockquote>
                      )}
                      {a.sessionId && (
                        <small>
                          {uiText("关联会话 ·", "Linked session ·")} {a.sessionId.slice(0, 8)}
                        </small>
                      )}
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
                  <IconButton
                    icon={X}
                    label={uiText("取消划词评论", "Cancel selection comment")}
                    onClick={() => setAnchor(null)}
                  />
                </div>
              )}
              {reply && (
                <div className="compose-context">
                  <MessageSquare size={13} />
                  <span>
                    {uiText("回复", "Reply")} {reply.actor.role || reply.actor.name}：{reply.body}
                  </span>
                  <IconButton
                    icon={X}
                    label={uiText("取消回复", "Cancel reply")}
                    onClick={() => setReply(null)}
                  />
                </div>
              )}
              <div className="comment-input-shell">
                <RoleInput
                  roles={roles}
                  id="comment-body"
                  aria-label={uiText("评论内容", "Comment")}
                  placeholder={
                    anchor
                      ? uiText("针对选中文字提出意见…", "Comment on the selected text…")
                      : uiText("输入评论，@ 关注角色…", "Enter a comment or @mention a role…")
                  }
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
                  {saving ? uiText("提交中…", "Submitting…") : uiText("发布", "Post")}
                </Button>
              </div>
            </form>
          )}
        </aside>
      </div>
      {associationEdit && (
        <Dialog
          title={uiText("管理需求关联", "Manage requirement associations")}
          onClose={() => !saving && setAssociationEdit(null)}
        >
          <form
            onSubmit={async (e) => {
              e.preventDefault();
              const d = await mutate("bind", associationEdit);
              if (d) {
                setAssociationEdit(null);
                await onRefresh();
                message(uiText("需求关联已更新", "Requirement associations updated"), "success");
              }
            }}
          >
            <div className="modal-body">
              <p className="form-help">
                {uiText(
                  "选择参与此需求的会话和项目。取消选择只移除关联，保留会话与需求内容。",
                  "Select the sessions and projects associated with the requirement. Unlinking keeps the session and requirement contents.",
                )}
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
                {uiText("取消", "Cancel")}
              </Button>
              <Button type="submit" className="primary" disabled={saving}>
                {saving ? uiText("保存中…", "Saving…") : uiText("保存关联", "Save associations")}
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
        {(c.actor.role || c.actor.name || uiText("团", "T")).slice(0, 1)}
      </span>
      <div>
        <strong>
          {c.actor.role || c.actor.name || uiText("团队成员", "Team member")}
          {c.actor.source === "agent" && <small>Agent</small>}
        </strong>
        <time>
          {date(c.at)} ·{" "}
          {kindList.find((k) => k.value === c.kind)?.label || uiText("讨论", "Discussion")}
        </time>
      </div>
      {c.resolved && <CheckCircle2 size={15} aria-label={uiText("已解决", "Resolved")} />}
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
