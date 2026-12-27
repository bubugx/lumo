import { uiText as t, useUiLocale } from "@lumo/ui/locale";
import { useCallback, useEffect, useReducer, useRef, useState } from "react";
import {
  Button,
  Empty,
  Input,
  LoadingOverlay,
  MessageFeedback,
  MessageNotice,
  SearchInput,
  confirmAction,
} from "@lumo/ui";
import {
  ArrowLeft,
  ArrowUpRight,
  ChevronDown,
  GitBranch,
  Layers3,
  Plus,
  Redo2,
  Settings2,
  Sparkles,
  Trash2,
  Undo2,
  Workflow,
} from "lucide-react";
import { invoke, on } from "@lumo/plugin-sdk";
import { createWorkflow, makeNode, nodeType, portLabel, types } from "./model";
import { Canvas } from "./canvas";
import { connectPort, arrangeNodes, graphIssues, insertNode, removeNode } from "./graph";
import { Inspector, Settings } from "./inspector";
import { WorkflowAssistant } from "./assistant";

const initialCatalog: Record<string, any> = { agents: [], roles: [], resources: [] };
const order = (a, b) => a.name.localeCompare(b.name, document.documentElement.lang || "zh-CN");
const minSidebarWidth = 280;
const minCanvasWidth = 300;

const emptyHistory: Record<string, any> = { current: null, saved: null, past: [], future: [] };

function editHistory(state, action) {
  const { current, past, future } = state;
  if (action.type === "open") {
    return {
      ...emptyHistory,
      current: action.workflow,
      saved: action.workflow?.name ? action.workflow : null,
    };
  }
  if (action.type === "save")
    return { ...state, current: action.workflow, saved: action.workflow, group: undefined };
  if (action.type === "undo" && past.length) {
    return {
      ...state,
      current: past.at(-1),
      past: past.slice(0, -1),
      future: [current, ...future],
      group: undefined,
    };
  }
  if (action.type === "redo" && future.length) {
    return {
      ...state,
      current: future[0],
      past: [...past, current],
      future: future.slice(1),
      group: undefined,
    };
  }
  if (action.type !== "change") return state;
  const next = action.apply(current);
  if (next === current) return state;
  const merged = action.group && state.group === action.group && action.at - state.at < 700;
  return {
    ...state,
    current: next,
    past: merged ? past : [...past.slice(-79), current],
    future: [],
    group: action.group,
    at: action.at,
  };
}

function NodePalette({ canAsk, placement, onAdd, onClose, anchor }: any) {
  const [query, setQuery] = useState("");
  const popup = useRef<any>(null);
  const search = useRef<any>(null);
  useEffect(() => {
    search.current?.focus();
    const dismiss = (event) => {
      if (!popup.current?.contains(event.target) && !anchor.current?.contains(event.target))
        onClose();
    };
    // Canvas gestures stop propagation; dismiss before their capture handler runs.
    document.addEventListener("pointerdown", dismiss, true);
    const escape = (event) => {
      if (event.key !== "Escape" || event.isComposing) return;
      event.preventDefault();
      event.stopPropagation();
      onClose(true);
    };
    document.addEventListener("keydown", escape, true);
    return () => {
      document.removeEventListener("pointerdown", dismiss, true);
      document.removeEventListener("keydown", escape, true);
    };
  }, [anchor, onClose]);
  const at = placement.at;
  const location = at
    ? {
        left: Math.max(8, Math.min(at.x, innerWidth - 268)),
        top: Math.max(8, Math.min(at.y, innerHeight - Math.min(275, innerHeight * 0.75))),
      }
    : undefined;
  const entries = Object.entries(types).filter(
    ([kind, entry]) =>
      (kind !== "ask" || canAsk) && (entry.label + entry.description).includes(query.trim()),
  );
  return (
    <div
      ref={popup}
      className={`palette ${at ? "canvas-palette" : ""}`}
      style={location}
      aria-label={t("节点类型", "Node type")}
      onKeyDown={(event) => {
        if (event.key === "Enter" && event.target === search.current && entries.length === 1)
          onAdd(entries[0][0]);
      }}
    >
      <div className="palette-heading">
        <strong>
          {placement.source
            ? t("选择要接入的节点", "Choose a node to connect")
            : t("添加节点", "Add node")}
        </strong>
      </div>
      <SearchInput
        className="palette-search"
        ref={search}
        aria-label={t("搜索节点类型", "Search node types")}
        placeholder={t("搜索节点…", "Search nodes…")}
        value={query}
        onChange={(event) => setQuery(event.target.value)}
      />
      <div className="palette-list">
        {entries.map(([kind, entry]) => (
          <Button
            key={kind}
            type="button"
            className="palette-option"
            aria-label={t("添加{0}节点", "Add {0} node", entry.label)}
            onClick={() => onAdd(kind)}
          >
            <span className={`node-icon ${kind}`}>
              <entry.icon size={16} aria-hidden="true" />
            </span>
            <span>
              <strong>{entry.label}</strong>
              <small>{entry.description}</small>
            </span>
          </Button>
        ))}
        {!entries.length && <p>{t("没有匹配的节点类型", "No matching node types")}</p>}
      </div>
    </div>
  );
}

export function Studio() {
  useUiLocale();
  const [library, setLibrary] = useState<any>([]);
  const [catalog, setCatalog] = useState(initialCatalog);
  const [history, dispatch] = useReducer(editHistory, emptyHistory);
  const draft = history.current;
  const [selected, setSelected] = useState("");
  const [focusRequest, setFocusRequest] = useState<any>(null);
  const [panel, setPanel] = useState("node");
  const [surface, setSurface] = useState("canvas");
  const [query, setQuery] = useState("");
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const dirty = draft !== history.saved;
  const [notice, setNotice] = useState<any>(null);
  const [palette, setPalette] = useState<any>(null);
  const [assistant, setAssistant] = useState<any>(null);
  const [capture, setCapture] = useState<any>(null);
  const [sidebarWidth, setSidebarWidth] = useState<any>();
  const [generated, setGenerated] = useState(false);
  const assistantRequest = useRef<any>(null);
  const sidebarDrag = useRef<any>(null);
  const handledSource = useRef("");
  const handledArtifact = useRef("");
  const openArtifact = useRef<any>(null);
  const addButton = useRef<any>(null);
  const nameRef = useRef<any>(null);
  const libraryHeading = useRef<any>(null);

  useEffect(() => {
    let active = true;
    const refresh = async () => {
      try {
        const [items, resources] = await Promise.all([
          invoke<any>("workflow.list"),
          invoke<any>("workflow.catalog"),
        ]);
        if (active) {
          setLibrary(items);
          setCatalog(resources);
        }
      } catch (error) {
        if (active) setNotice({ text: String(error?.message || error), error: true });
      } finally {
        if (active) setLoading(false);
      }
    };
    void refresh();
    const unsubscribe = on("surface.changed", ({ visible }) => {
      if (visible) void refresh();
    });
    return () => {
      active = false;
      unsubscribe();
    };
  }, []);

  useEffect(() => {
    if (!catalog.authoring) return;
    let active = true;
    async function checkSource() {
      try {
        const context = await invoke<any>("workflow.assistantContext");
        if (active && context.artifact && context.artifact.revision !== handledArtifact.current) {
          handledArtifact.current = context.artifact.revision;
          await openArtifact.current(context.artifact.id);
        }
        if (!active || !context.source || context.source.id === handledSource.current) return;
        handledSource.current = context.source.id;
        setCapture(context);
      } catch (error) {
        if (active) setNotice({ text: String(error?.message || error), error: true });
      }
    }
    const off = on("surface.changed", ({ visible }) => {
      if (visible) void checkSource();
    });
    void checkSource();
    return () => {
      active = false;
      off();
    };
  }, [catalog.authoring]);

  useEffect(() => {
    if (!draft && capture) openCapture();
  }, [draft, capture]);

  useEffect(() => {
    if (!generated) return;
    const timer = setTimeout(() => setGenerated(false), 1200);
    return () => clearTimeout(timer);
  }, [generated]);

  const node = draft?.nodes.find((item) => item.id === selected);
  const issues = draft ? graphIssues(draft) : [];
  function commit(apply, group?: string) {
    dispatch({ type: "change", apply, group, at: performance.now() });
    setNotice(null);
  }
  function change(values) {
    commit((current) => ({ ...current, ...values }), "settings/" + Object.keys(values).join("/"));
  }
  function bindImportedKnowledge(resource) {
    setCatalog((current) => ({
      ...current,
      resources: [...current.resources.filter((item) => item.id !== resource.id), resource].sort(
        order,
      ),
    }));
    commit((current) => ({
      ...current,
      knowledgeIds: [...new Set([...current.knowledgeIds, resource.id])],
    }));
  }
  function patchNode(id, values, group = false) {
    commit(
      (current) => ({
        ...current,
        nodes: current.nodes.map((item) => (item.id === id ? { ...item, ...values } : item)),
      }),
      group ? id + "/" + Object.keys(values).join("/") : undefined,
    );
  }
  function open(workflow, context = null) {
    assistantRequest.current = null;
    setAssistant(context);
    dispatch({ type: "open", workflow: structuredClone(workflow) });
    setGenerated(false);
    setFocusRequest(null);
    setSelected(workflow.start);
    setSurface("canvas");
    setPanel(context ? "assistant" : "node");
    setNotice(null);
    if (!context) setTimeout(() => nameRef.current?.focus(), 0);
  }
  openArtifact.current = async (id) => {
    if (
      dirty &&
      !(await confirmAction(
        t(
          "打开工作流产物会放弃当前尚未保存的更改。",
          "Opening this workflow will discard your unsaved changes.",
        ),
        {
          title: t("放弃本次更改", "Discard unsaved changes?"),
          confirmText: t("放弃更改", "Discard changes"),
        },
      ))
    )
      return;
    const items = await invoke<any>("workflow.list");
    const workflow = items.find((item) => item.id === id);
    if (!workflow)
      throw Error(
        t("工作流已删除，请重新整理", "This workflow was deleted. Start the capture again."),
      );
    setLibrary(items);
    open(workflow);
  };
  function select(id, inspect = true) {
    setSelected(id);
    if (inspect) setSurface("inspector");
    setPanel((current) => (current === "assistant" ? current : "node"));
  }
  function revealNode(id) {
    select(id);
    setFocusRequest({ id });
    setSurface("canvas");
  }
  const closePalette = useCallback((restoreFocus = false) => {
    setPalette(null);
    if (restoreFocus) addButton.current?.focus();
  }, []);
  function timeline(type) {
    dispatch({ type });
    setNotice(null);
  }

  async function back() {
    if (
      dirty &&
      !(await confirmAction(
        t("返回后，本次尚未保存的更改将丢失。", "Going back will discard your unsaved changes."),
        {
          title: t("放弃本次更改", "Discard unsaved changes?"),
          confirmText: t("放弃更改", "Discard changes"),
        },
      ))
    )
      return;
    closeAssistant();
    dispatch({ type: "open", workflow: null });
    closePalette();
    setNotice(null);
    setTimeout(() => libraryHeading.current?.focus(), 0);
  }

  async function toggleAssistant() {
    if (panel === "assistant") {
      setPanel("node");
      return;
    }
    setPanel("assistant");
    setSurface("inspector");
    if (assistant || assistantRequest.current) return;
    const request: Record<string, any> = {};
    assistantRequest.current = request;
    try {
      const context = await invoke<any>("workflow.assistantContext");
      if (assistantRequest.current !== request) return;
      setAssistant({ ...context, source: undefined });
      setNotice(null);
    } catch (error) {
      if (assistantRequest.current === request) {
        setPanel((current) => (current === "assistant" ? "node" : current));
        setNotice({ text: String(error?.message || error), error: true });
      }
    } finally {
      if (assistantRequest.current === request) assistantRequest.current = null;
    }
  }

  function closeAssistant() {
    assistantRequest.current = null;
    if (assistant?.source)
      void invoke<any>("workflow.releaseCapture", { sourceId: assistant.source.id }).catch(
        () => {},
      );
    setAssistant(null);
  }

  async function openCapture() {
    if (
      dirty &&
      !(await confirmAction(
        t(
          "开始需求整理会放弃当前工作流尚未保存的更改。",
          "Starting requirements capture will discard this workflow's unsaved changes.",
        ),
        {
          title: t("放弃本次更改", "Discard unsaved changes?"),
          confirmText: t("放弃更改", "Discard changes"),
        },
      ))
    )
      return;
    closeAssistant();
    closePalette();
    open(createWorkflow(), capture);
    setCapture(null);
  }

  function resizeSidebar(handle, width) {
    const available = handle.parentElement.clientWidth - 1;
    const minimum = Math.min(minSidebarWidth, available * 0.45);
    const maximum = Math.max(available * 0.54, available - minCanvasWidth);
    setSidebarWidth(Math.round(Math.max(minimum, Math.min(maximum, width))));
  }

  async function save() {
    if (issues.length) {
      const issue = issues[0];
      revealNode(issue.node.id);
      setNotice({
        text: t(
          "「{0}」{1}{2}。连接该节点后再保存。",
          "{0}{1}: {2}. Connect this node before saving.",
          issue.node.name,
          issue.port ? t("的「{0}」", " · {0}", portLabel(issue.node, issue.port)) : "",
          issue.reason,
        ),
        error: true,
      });
      return;
    }
    setBusy(true);
    try {
      const saved = await invoke<any>("workflow.save", { workflow: { ...draft, version: 2 } });
      setLibrary((items) => [...items.filter((item) => item.id !== saved.id), saved].sort(order));
      dispatch({ type: "save", workflow: saved });
      setNotice({ text: t("工作流已保存", "Workflow saved") });
    } catch (error) {
      setNotice({ text: String(error?.message || error), error: true });
      if (!draft.name.trim()) setTimeout(() => nameRef.current?.focus(), 0);
    } finally {
      setBusy(false);
    }
  }

  async function remove(workflow) {
    if (
      !(await confirmAction(
        t(
          "删除后，此工作流将从对话的 @ 建议中移除。",
          "This workflow will be removed from @ suggestions in chats.",
        ),
        {
          title: t("删除「{0}」", "Delete “{0}”?", workflow.name),
          confirmText: t("删除", "Delete"),
          danger: true,
        },
      ))
    )
      return;
    setBusy(true);
    try {
      await invoke<any>("workflow.delete", { id: workflow.id });
      setLibrary((items) => items.filter((item) => item.id !== workflow.id));
      setNotice({ text: t("工作流已删除", "Workflow deleted") });
    } catch (error) {
      setNotice({ text: String(error?.message || error), error: true });
    } finally {
      setBusy(false);
    }
  }

  function add(kind) {
    if (draft.nodes.length >= 40) {
      setNotice({
        text: t("每条工作流最多包含 40 个节点", "A workflow can contain up to 40 nodes."),
        error: true,
      });
      return;
    }
    const next = makeNode(kind, draft.nodes.length);
    commit((current) => ({ ...current, nodes: insertNode(current, next, palette) }));
    select(next.id);
    closePalette();
    requestAnimationFrame(() =>
      document.querySelector<HTMLElement>(`[data-node="${next.id}"]`)?.focus(),
    );
  }

  function deleteNode(id) {
    const changed = removeNode(draft, id);
    if (changed === draft) return;
    commit(() => changed);
    select(changed.start);
  }

  function editorKey(event) {
    if (
      event.defaultPrevented ||
      event.nativeEvent.isComposing ||
      event.target.closest('input, textarea, [contenteditable="true"], [role="combobox"]')
    )
      return;
    if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "z") {
      event.preventDefault();
      timeline(event.shiftKey ? "redo" : "undo");
    }
  }

  const feedback =
    notice &&
    (notice.error ? (
      <MessageFeedback>{notice.text}</MessageFeedback>
    ) : (
      <MessageNotice content={notice.text} onClose={() => setNotice(null)} />
    ));
  if (!draft) {
    const visible = library.filter((item) =>
      (item.name + " " + item.description)
        .toLocaleLowerCase()
        .includes(query.trim().toLocaleLowerCase()),
    );
    return (
      <main className="management">
        <header className="management-head">
          <div className="heading">
            <span className="heading-icon">
              <Workflow size={26} />
            </span>
            <div>
              <h1 ref={libraryHeading} tabIndex={-1}>
                {t("工作流", "Workflows")}
              </h1>
              <p>
                {t("管理可复用的流程。在对话中输入 ", "Manage reusable workflows. Type ")}
                <kbd>@</kbd>
                {t(" 选择并运行。", " in a chat to run one.")}
              </p>
            </div>
          </div>
          <Button
            type="button"
            className="primary"
            disabled={loading}
            onClick={() => open(createWorkflow())}
          >
            <Plus size={17} />
            {t("新建工作流", "New workflow")}
          </Button>
        </header>
        {feedback}
        <section className="collection" aria-label={t("我的工作流", "My workflows")}>
          <div className="collection-head">
            <h2>
              {t("我的工作流", "My workflows")} <span>{library.length}</span>
            </h2>
            <SearchInput
              className="library-search"
              aria-label={t("搜索工作流", "Search workflows")}
              placeholder={t("搜索工作流", "Search workflows")}
              value={query}
              onChange={(event) => setQuery(event.target.value)}
            />
          </div>
          {loading ? (
            <LoadingOverlay />
          ) : visible.length ? (
            <div className="cards">
              {visible.map((workflow) => {
                const icons: any[] = [...new Set(workflow.nodes.map((item) => item.kind))];
                return (
                  <article className="library-card" key={workflow.id}>
                    <div className="card-main">
                      <span className="card-icon">
                        <Layers3 size={19} />
                      </span>
                      <h3>{workflow.name}</h3>
                    </div>
                    {workflow.description && <p>{workflow.description}</p>}
                    <div className="card-meta">
                      <span>
                        <GitBranch size={14} />
                        {t(
                          "{0} 个节点",
                          workflow.nodes.length === 1 ? "{0} node" : "{0} nodes",
                          workflow.nodes.length,
                        )}
                      </span>
                      {icons.slice(0, 4).map((kind) => (
                        <span className="category" key={kind}>
                          {nodeType(kind).label}
                        </span>
                      ))}
                    </div>
                    <footer>
                      <Button type="button" className="secondary" onClick={() => open(workflow)}>
                        {t("打开编排", "Open editor")}
                        <ArrowUpRight size={14} />
                      </Button>
                      <Button
                        type="button"
                        className="icon-button"
                        aria-label={t("删除 {0}", "Delete {0}", workflow.name)}
                        disabled={busy}
                        onClick={() => void remove(workflow)}
                      >
                        <Trash2 size={16} />
                      </Button>
                    </footer>
                  </article>
                );
              })}
            </div>
          ) : (
            <Empty
              title={
                query
                  ? t("没有匹配的工作流", "No matching workflows")
                  : t("还没有工作流", "No workflows yet")
              }
              description={
                query
                  ? t("试试按名称或说明搜索。", "Try searching by name or description.")
                  : t(
                      "新建工作流后，可在独立画布编排节点和数据流。",
                      "Create a workflow to connect nodes and define how data moves through them.",
                    )
              }
              image={<Workflow size={32} />}
            />
          )}
        </section>
      </main>
    );
  }

  return (
    <main className="editor-shell" data-surface={surface} onKeyDown={editorKey}>
      <header className="editor-header">
        <div className="editor-title">
          <Button
            type="button"
            className="secondary back"
            aria-label={t("返回工作流管理", "Back to workflows")}
            disabled={busy}
            onClick={() => void back()}
          >
            <ArrowLeft size={16} />
            <span>{t("工作流", "Workflows")}</span>
          </Button>
          <span className="header-divider" aria-hidden="true" />
          <Input
            ref={nameRef}
            id="workflow-name"
            aria-label={t("工作流名称", "Workflow name")}
            placeholder={t("未命名工作流", "Untitled workflow")}
            maxLength={80}
            value={draft.name}
            disabled={busy}
            onChange={(event) => change({ name: event.target.value })}
          />
        </div>
        <div className="editor-actions">
          {capture && (
            <Button
              type="button"
              className="secondary"
              disabled={busy}
              onClick={() => void openCapture()}
            >
              {t("开始需求整理", "Capture requirements")}
            </Button>
          )}
          <span className="save-state">
            {dirty ? t("有未保存的更改", "Unsaved changes") : t("已保存", "Saved")}
          </span>
          <Button
            type="button"
            className="editor-panel-toggle"
            disabled={busy}
            aria-pressed={panel === "settings"}
            onClick={() => {
              setPanel(panel === "settings" ? "node" : "settings");
              setSurface("inspector");
            }}
          >
            <Settings2 size={16} />
            {t("流程设置", "Workflow settings")}
          </Button>
          <Button
            type="button"
            id="save-workflow"
            className="primary"
            disabled={busy}
            onClick={() => void save()}
          >
            {busy ? t("保存中…", "Saving…") : t("保存工作流", "Save workflow")}
          </Button>
          {catalog.authoring && (
            <Button
              type="button"
              className="editor-panel-toggle secondary"
              disabled={busy}
              aria-pressed={panel === "assistant"}
              aria-controls="workflow-assistant-panel"
              onClick={() => void toggleAssistant()}
            >
              <Sparkles size={16} />
              {t("Agent 编排", "Workflow assistant")}
            </Button>
          )}
        </div>
      </header>
      <nav className="workflow-surface-tabs" aria-label={t("工作流视图", "Workflow views")}>
        <Button
          type="button"
          aria-pressed={surface === "canvas"}
          onClick={() => setSurface("canvas")}
        >
          {t("画布", "Canvas")}
        </Button>
        <Button
          type="button"
          aria-pressed={surface === "inspector" && panel === "node"}
          onClick={() => {
            setPanel("node");
            setSurface("inspector");
          }}
        >
          {t("节点配置", "Node settings")}
        </Button>
        <Button
          type="button"
          aria-pressed={surface === "inspector" && panel === "settings"}
          onClick={() => {
            setPanel("settings");
            setSurface("inspector");
          }}
        >
          {t("流程设置", "Workflow settings")}
        </Button>
        {catalog.authoring && (
          <Button
            type="button"
            aria-pressed={surface === "inspector" && panel === "assistant"}
            onClick={() => {
              if (panel !== "assistant") void toggleAssistant();
              else setSurface("inspector");
            }}
          >
            {t("Agent 编排", "Workflow assistant")}
          </Button>
        )}
      </nav>
      {feedback}
      <div
        className="editor-grid"
        style={sidebarWidth ? { "--sidebar-width": sidebarWidth + "px" } : undefined}
        inert={busy}
      >
        <section
          className={`graph ${generated ? "generated-graph" : ""}`}
          aria-label={t("流水线画布", "Workflow canvas")}
        >
          {!!issues.length && (
            <details className="workflow-issues">
              <summary>
                {t(
                  "{0} 处需要处理",
                  issues.length === 1 ? "{0} issue to resolve" : "{0} issues to resolve",
                  issues.length,
                )}
              </summary>
              <div>
                {issues.map((issue, index) => (
                  <Button
                    type="button"
                    key={issue.node.id + ":" + issue.port + ":" + index}
                    onClick={() => {
                      revealNode(issue.node.id);
                      setPanel("node");
                    }}
                  >
                    <span>{issue.node.name || t("未命名节点", "Untitled node")}</span>
                    <small>
                      {issue.port ? portLabel(issue.node, issue.port) + " · " : ""}
                      {issue.reason}
                    </small>
                  </Button>
                ))}
              </div>
            </details>
          )}
          <Canvas
            key={draft.id}
            workflow={draft}
            generated={generated}
            focusRequest={focusRequest}
            selected={node?.id}
            onSelect={select}
            onPosition={(id, x, y) => patchNode(id, { x, y })}
            onConnect={(id, port, target, previous) =>
              commit((current) => ({
                ...current,
                nodes: current.nodes.map((node) =>
                  node.id === id ? connectPort(node, port, target, previous) : node,
                ),
              }))
            }
            onAdd={setPalette}
            onDelete={deleteNode}
            onArrange={() => commit((current) => ({ ...current, nodes: arrangeNodes(current) }))}
            toolbar={
              <div className="tool-group">
                <Button
                  ref={addButton}
                  type="button"
                  className="toolbar-add"
                  aria-expanded={Boolean(palette)}
                  onClick={() => (palette ? closePalette() : setPalette({}))}
                >
                  <Plus size={16} />
                  {t("添加节点", "Add node")}
                  <ChevronDown size={13} />
                </Button>
                <span className="tool-divider" />
                <Button
                  type="button"
                  className="icon-button"
                  title={t("撤销 (⌘ Z)", "Undo (⌘ Z)")}
                  aria-label={t("撤销", "Undo")}
                  disabled={!history.past.length}
                  onClick={() => timeline("undo")}
                >
                  <Undo2 size={16} />
                </Button>
                <Button
                  type="button"
                  className="icon-button"
                  title={t("重做 (⇧ ⌘ Z)", "Redo (⇧ ⌘ Z)")}
                  aria-label={t("重做", "Redo")}
                  disabled={!history.future.length}
                  onClick={() => timeline("redo")}
                >
                  <Redo2 size={16} />
                </Button>
              </div>
            }
            status={
              <span className="graph-status">
                {t(
                  "{0} 个节点",
                  draft.nodes.length === 1 ? "{0} node" : "{0} nodes",
                  draft.nodes.length,
                )}
                {issues.length ? (
                  <span className="graph-warning" role="status">
                    {" "}
                    {t("· {0} 处待连接", "· {0} to connect", issues.length)}
                  </span>
                ) : (
                  ""
                )}
              </span>
            }
            palette={
              palette && (
                <NodePalette
                  canAsk={catalog.userQuestions}
                  key={palette.source ? palette.source + palette.port : "root"}
                  placement={palette}
                  anchor={addButton}
                  onClose={closePalette}
                  onAdd={add}
                />
              )
            }
          />
        </section>
        <div
          className="sidebar-resize"
          role="separator"
          aria-label={t("调整右侧面板宽度", "Resize right panel")}
          aria-orientation="vertical"
          aria-controls="workflow-sidebar"
          tabIndex={0}
          onDoubleClick={() => setSidebarWidth(undefined)}
          onPointerDown={(event) => {
            if (event.button !== 0) return;
            event.preventDefault();
            const handle = event.currentTarget;
            handle.blur();
            handle.setPointerCapture(event.pointerId);
            sidebarDrag.current = {
              pointer: event.pointerId,
              x: event.clientX,
              width: handle.nextElementSibling.clientWidth,
            };
            handle.dataset.dragging = "true";
          }}
          onPointerMove={(event) => {
            const drag = sidebarDrag.current;
            if (drag?.pointer === event.pointerId)
              resizeSidebar(event.currentTarget, drag.width + drag.x - event.clientX);
          }}
          onLostPointerCapture={(event) => {
            sidebarDrag.current = null;
            delete event.currentTarget.dataset.dragging;
          }}
          onKeyDown={(event) => {
            const adjustment = { ArrowLeft: 16, ArrowRight: -16, Home: -Infinity, End: Infinity }[
              event.key
            ];
            if (adjustment === undefined) return;
            event.preventDefault();
            const handle = event.currentTarget;
            resizeSidebar(handle, handle.nextElementSibling.clientWidth + adjustment);
          }}
        />
        <aside
          id="workflow-sidebar"
          className="inspector"
          aria-label={
            panel === "assistant"
              ? t("Agent 编排", "Workflow assistant")
              : t("编排设置", "Workflow settings")
          }
        >
          <Button
            type="button"
            className="workflow-canvas-back"
            onClick={() => setSurface("canvas")}
          >
            <ArrowLeft size={14} />
            {t("返回画布", "Back to canvas")}
            {node && <span> · {node.name}</span>}
          </Button>
          <div
            id="workflow-assistant-panel"
            className="editor-assistant"
            hidden={panel !== "assistant"}
          >
            {assistant ? (
              <WorkflowAssistant
                key={assistant.source?.id || draft.id}
                context={assistant}
                draft={draft}
                visible={panel === "assistant"}
                onWorkflow={(workflow) => {
                  commit((current) => ({
                    ...workflow,
                    id: current.id,
                    nodes: arrangeNodes(workflow),
                  }));
                  setSelected(workflow.start);
                  setGenerated(true);
                  setNotice({
                    text: t(
                      "已将 Agent 的编排应用到画布，可继续对话修改或保存工作流。",
                      "The workflow is on the canvas. Continue in the assistant to revise it, or save the workflow.",
                    ),
                  });
                }}
              />
            ) : (
              <LoadingOverlay />
            )}
          </div>
          {panel === "settings" ? (
            <Settings
              workflow={draft}
              catalog={catalog}
              onChange={change}
              onKnowledgeImport={bindImportedKnowledge}
            />
          ) : (
            panel === "node" &&
            node && (
              <Inspector
                key={node.id}
                node={node}
                onSelect={revealNode}
                workflow={draft}
                catalog={catalog}
                library={library}
                onChange={(values) => patchNode(node.id, values, true)}
              />
            )
          )}
          {panel === "node" && !node && (
            <Empty
              size="compact"
              title={t("选择一个节点", "Select a node")}
              description={t(
                "点击画布上的节点来编辑配置和输出。",
                "Select a node on the canvas to edit its settings and outputs.",
              )}
              image={<Workflow size={32} />}
            />
          )}
        </aside>
      </div>
    </main>
  );
}
