import { useCallback, useEffect, useReducer, useRef, useState } from "react";
import { Button, Empty, Input, LoadingOverlay, SearchInput, confirmAction } from "@lumo/ui";
import { ArrowLeft, ArrowUpRight, ChevronDown, GitBranch, Layers3, Plus, Redo2, Settings2, Sparkles, Trash2, Undo2, Workflow } from "lucide-react";
import { invoke, on } from "@lumo/plugin-sdk";
import { createWorkflow, makeNode, nodeType, portLabel, types } from "./model";
import { Canvas } from "./canvas";
import { connectPort, arrangeNodes, graphIssues, insertNode, removeNode } from "./graph";
import { Inspector, Settings } from "./inspector";
import { WorkflowAssistant } from "./assistant";

const initialCatalog = { agents: [], roles: [], resources: [] };
const order = (a, b) => a.name.localeCompare(b.name, "zh-CN");

const emptyHistory = { current: null, saved: null, past: [], future: [] };

function editHistory(state, action) {
  const { current, past, future } = state;
  if (action.type === "open") {
    return { ...emptyHistory, current: action.workflow, saved: action.workflow?.name && !action.generated ? action.workflow : null };
  }
  if (action.type === "save") return { ...state, current: action.workflow, saved: action.workflow, group: undefined };
  if (action.type === "undo" && past.length) {
    return { ...state, current: past.at(-1), past: past.slice(0, -1), future: [current, ...future], group: undefined };
  }
  if (action.type === "redo" && future.length) {
    return { ...state, current: future[0], past: [...past, current], future: future.slice(1), group: undefined };
  }
  if (action.type !== "change") return state;
  const next = action.apply(current);
  if (next === current) return state;
  const merged = action.group && state.group === action.group && action.at - state.at < 700;
  return { ...state, current: next, past: merged ? past : [...past.slice(-79), current], future: [], group: action.group, at: action.at };
}

function NodePalette({ canAsk, placement, onAdd, onClose, anchor }) {
  const [query, setQuery] = useState("");
  const popup = useRef(null);
  const search = useRef(null);
  useEffect(() => {
    search.current?.focus();
    const dismiss = event => {
      if (!popup.current?.contains(event.target) && !anchor.current?.contains(event.target)) onClose();
    };
    document.addEventListener("pointerdown", dismiss);
    return () => document.removeEventListener("pointerdown", dismiss);
  }, [anchor, onClose]);
  const at = placement.at;
  const location = at ? {
    left: Math.max(8, Math.min(at.x, innerWidth - 268)),
    top: Math.max(8, Math.min(at.y, innerHeight - Math.min(275, innerHeight * .75))),
  } : undefined;
  const entries = Object.entries(types).filter(([kind, entry]) => (kind !== "ask" || canAsk) &&
    (entry.label + entry.description).includes(query.trim()));
  return <div ref={popup} className={`palette ${at ? "canvas-palette" : ""}`} style={location} aria-label="节点类型" onKeyDown={event => {
    if (event.key === "Escape") { event.stopPropagation(); onClose(true); }
    if (event.key === "Enter" && event.target === search.current && entries.length === 1) onAdd(entries[0][0]);
  }}>
    <div className="palette-heading"><strong>{placement.source ? "选择要接入的节点" : "添加节点"}</strong></div>
    <SearchInput className="palette-search" ref={search} aria-label="搜索节点类型" placeholder="搜索节点…" value={query}
      onChange={event => setQuery(event.target.value)}/>
    <div className="palette-list">{entries.map(([kind, entry]) =>
      <Button key={kind} type="button" className="palette-option" aria-label={`添加${entry.label}节点`} onClick={() => onAdd(kind)}>
        <span className={`node-icon ${kind}`}><entry.icon size={16} aria-hidden="true"/></span><span><strong>{entry.label}</strong><small>{entry.description}</small></span>
      </Button>)}
      {!entries.length && <p>没有匹配的节点类型</p>}
    </div>
  </div>;
}

export function Studio() {
  const [library, setLibrary] = useState([]);
  const [catalog, setCatalog] = useState(initialCatalog);
  const [history, dispatch] = useReducer(editHistory, emptyHistory);
  const draft = history.current;
  const [selected, setSelected] = useState("");
  const [panel, setPanel] = useState("node");
  const [query, setQuery] = useState("");
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const dirty = draft !== history.saved;
  const [notice, setNotice] = useState(null);
  const [palette, setPalette] = useState(null);
  const [assistant, setAssistant] = useState(null);
  const [generated, setGenerated] = useState(false);
  const handledSource = useRef("");
  const addButton = useRef(null);
  const noticeRef = useRef(null);
  const nameRef = useRef(null);
  const libraryHeading = useRef(null);

  useEffect(() => {
    let active = true;
    const refresh = async () => {
      try {
        const [items, resources] = await Promise.all([invoke("workflow.list"), invoke("workflow.catalog")]);
        if (active) { setLibrary(items); setCatalog(resources); }
      } catch (error) {
        if (active) setNotice({ text: String(error?.message || error), error: true });
      } finally {
        if (active) setLoading(false);
      }
    };
    void refresh();
    const unsubscribe = on("surface.changed", ({ visible }) => { if (visible) void refresh(); });
    return () => { active = false; unsubscribe(); };
  }, []);

  useEffect(() => {
    if (!catalog.authoring) return;
    let active = true;
    async function checkSource() {
      try {
        const context = await invoke("workflow.assistantContext");
        if (!active || !context.source || context.source.id === handledSource.current) return;
        handledSource.current = context.source.id;
        setAssistant(context);
      } catch (error) {
        if (active) setNotice({ text: String(error?.message || error), error: true });
      }
    }
    const off = on("surface.changed", ({ visible }) => { if (visible) void checkSource(); });
    void checkSource();
    return () => { active = false; off(); };
  }, [catalog.authoring]);

  useEffect(() => {
    if (!generated) return;
    const timer = setTimeout(() => setGenerated(false), 1200);
    return () => clearTimeout(timer);
  }, [generated]);

  const node = draft?.nodes.find(item => item.id === selected);
  const issues = draft ? graphIssues(draft) : [];
  function commit(apply, group) {
    dispatch({ type: "change", apply, group, at: performance.now() });
    setNotice(null);
  }
  function change(values) {
    commit(current => ({ ...current, ...values }), "settings/" + Object.keys(values).join("/"));
  }
  function bindImportedKnowledge(resource) {
    setCatalog(current => ({
      ...current,
      resources: [...current.resources.filter(item => item.id !== resource.id), resource].sort(order),
    }));
    commit(current => ({
      ...current,
      knowledgeIds: [...new Set([...current.knowledgeIds, resource.id])],
    }));
  }
  function patchNode(id, values, group = false) {
    commit(current => ({
      ...current,
      nodes: current.nodes.map(item => item.id === id ? { ...item, ...values } : item),
    }), group ? id + "/" + Object.keys(values).join("/") : undefined);
  }
  function open(workflow, generated = false) {
    dispatch({ type: "open", workflow: structuredClone(workflow), generated });
    setGenerated(generated);
    setSelected(workflow.start);
    setPanel("node");
    setNotice(null);
    setTimeout(() => nameRef.current?.focus(), 0);
  }
  function select(id) {
    setSelected(id);
    setPanel("node");
  }
  function revealNode(id) {
    select(id);
    const card = document.querySelector(`[data-node="${CSS.escape(id)}"]`);
    card?.scrollIntoView({ block: "nearest", inline: "nearest" });
    card?.focus({ preventScroll: true });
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
    if (dirty && !await confirmAction("返回后，本次尚未保存的更改将丢失。", { title: "放弃本次更改", confirmText: "放弃更改" })) return;
    dispatch({ type: "open", workflow: null });
    closePalette();
    setNotice(null);
    setTimeout(() => libraryHeading.current?.focus(), 0);
  }

  async function startAssistant() {
    try {
      const context = await invoke("workflow.assistantContext");
      setAssistant({ ...context, source: undefined });
      setNotice(null);
    } catch (error) {
      setNotice({ text: String(error?.message || error), error: true });
    }
  }

  function closeAssistant() {
    if (assistant?.source) void invoke("workflow.releaseCapture", { sourceId: assistant.source.id }).catch(() => {});
    setAssistant(null);
  }

  async function save() {
    if (issues.length) {
      const issue = issues[0];
      select(issue.node.id);
      setNotice({ text: `「${issue.node.name}」${issue.port ? "的「" + portLabel(issue.node, issue.port) + "」" : ""}${issue.reason}。连接该节点后再保存。`, error: true });
      setTimeout(() => noticeRef.current?.focus(), 0);
      return;
    }
    setBusy(true);
    try {
      const saved = await invoke("workflow.save", { workflow: { ...draft, version: 2 } });
      setLibrary(items => [...items.filter(item => item.id !== saved.id), saved].sort(order));
      dispatch({ type: "save", workflow: saved });
      setNotice({ text: "工作流已保存" });
    } catch (error) {
      setNotice({ text: String(error?.message || error), error: true });
      setTimeout(() => (draft.name.trim() ? noticeRef : nameRef).current?.focus(), 0);
    } finally { setBusy(false); }
  }

  async function remove(workflow) {
    if (!await confirmAction("删除后，此工作流将从对话的 @ 建议中移除。", { title: `删除「${workflow.name}」`, confirmText: "删除", danger: true })) return;
    setBusy(true);
    try {
      await invoke("workflow.delete", { id: workflow.id });
      setLibrary(items => items.filter(item => item.id !== workflow.id));
      setNotice({ text: "工作流已删除" });
    } catch (error) { setNotice({ text: String(error?.message || error), error: true }); }
    finally { setBusy(false); }
  }

  function add(kind) {
    if (draft.nodes.length >= 40) {
      setNotice({ text: "每条工作流最多包含 40 个节点", error: true });
      return;
    }
    const next = makeNode(kind, draft.nodes.length);
    commit(current => ({ ...current, nodes: insertNode(current, next, palette) }));
    select(next.id);
    closePalette();
    requestAnimationFrame(() => document.querySelector(`[data-node="${next.id}"]`)?.focus());
  }

  function deleteNode(id) {
    const changed = removeNode(draft, id);
    if (changed === draft) return;
    commit(() => changed);
    select(changed.start);
  }

  function editorKey(event) {
    if (event.defaultPrevented || event.nativeEvent.isComposing || event.target.closest('input, textarea, [contenteditable="true"], [role="combobox"]')) return;
    if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "z") {
      event.preventDefault();
      timeline(event.shiftKey ? "redo" : "undo");
    }
  }

  const feedback = notice && <div ref={noticeRef} tabIndex={-1} className={`feedback ${notice.error ? "error" : ""}`} role={notice.error ? "alert" : "status"}>{notice.text}</div>;
  if (!draft) {
    const visible = library.filter(item => (item.name + " " + item.description).toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()));
    return <main className="management">
      <header className="management-head">
        <div className="heading">
          <span className="heading-icon"><Workflow size={26} /></span>
          <div><h1 ref={libraryHeading} tabIndex={-1}>工作流</h1><p>管理可复用的流程。在对话中输入 <kbd>@</kbd> 选择并运行。</p></div>
        </div>
        {!assistant && <div className="management-actions">
          {catalog.authoring && <Button type="button" className="primary" disabled={loading} onClick={() => void startAssistant()}><Sparkles size={16}/>Agent 编排</Button>}
          <Button type="button" className={catalog.authoring ? "secondary" : "primary"} disabled={loading}
            onClick={() => open(createWorkflow())}><Plus size={17} />新建工作流</Button>
        </div>}
      </header>
      {feedback}
      {assistant ? <WorkflowAssistant key={assistant.source?.id || "manual"} context={assistant} source={assistant.source}
        onClose={closeAssistant} onWorkflow={workflow => {
          closeAssistant();
          open({ ...workflow, nodes: arrangeNodes(workflow) }, true);
        }}/> : <section className="collection" aria-label="我的工作流">
        <div className="collection-head"><h2>我的工作流 <span>{library.length}</span></h2>
          <SearchInput className="library-search" aria-label="搜索工作流" placeholder="搜索工作流" value={query}
          onChange={event => setQuery(event.target.value)}/>
        </div>
        {loading ? <LoadingOverlay /> : visible.length ? <div className="cards">{visible.map(workflow => {
          const icons = [...new Set(workflow.nodes.map(item => item.kind))];
          return <article className="library-card" key={workflow.id}>
            <div className="card-main"><span className="card-icon"><Layers3 size={19}/></span><h3>{workflow.name}</h3></div>
            {workflow.description && <p>{workflow.description}</p>}
            <div className="card-meta">
              <span><GitBranch size={14}/>{workflow.nodes.length} 个节点</span>
              {icons.slice(0, 4).map(kind => <span className="category" key={kind}>{nodeType(kind).label}</span>)}
            </div>
            <footer><Button type="button" className="secondary" onClick={() => open(workflow)}>打开编排<ArrowUpRight size={14}/></Button>
              <Button type="button" className="icon-button" aria-label={`删除 ${workflow.name}`} disabled={busy} onClick={() => void remove(workflow)}><Trash2 size={16}/></Button></footer>
          </article>;
        })}</div> : <Empty title={query ? "没有匹配的工作流" : "还没有工作流"} description={query ? "试试按名称或说明搜索。" : "新建工作流后，可在独立画布编排节点和数据流。"} image={false}/>}
      </section>}
    </main>;
  }

  return <main className="editor-shell" onKeyDown={editorKey}>
    <header className="editor-header">
      <div className="editor-title">
        <Button type="button" className="secondary back" aria-label="返回工作流管理" disabled={busy} onClick={() => void back()}><ArrowLeft size={16}/><span>工作流</span></Button>
        <span className="header-divider" aria-hidden="true"/>
        <Input ref={nameRef} id="workflow-name" aria-label="工作流名称" placeholder="未命名工作流" maxLength={80} value={draft.name} disabled={busy} onChange={event => change({ name: event.target.value })}/>
      </div>
      <div className="editor-actions">
        {assistant?.source && <Button type="button" className="secondary" disabled={busy} onClick={() => void back()}><Sparkles size={16}/>开始需求整理</Button>}
        <span className="save-state">{dirty ? "有未保存的更改" : "已保存"}</span>
        <Button type="button" className="secondary" disabled={busy} aria-pressed={panel === "settings"} onClick={() => setPanel(panel === "settings" ? "node" : "settings")}><Settings2 size={16}/>流程设置</Button>
        <Button type="button" id="save-workflow" className="primary" disabled={busy} onClick={() => void save()}>{busy ? "保存中…" : "保存工作流"}</Button>
      </div>
    </header>
    <div className="editor-grid" inert={busy}>
      <section className={`graph ${generated ? "generated-graph" : ""}`} aria-label="流水线画布">
        {feedback}
        <Canvas workflow={draft} generated={generated} selected={panel === "node" ? node?.id : undefined} onSelect={select}
          onPosition={(id, x, y) => patchNode(id, { x, y })}
          onConnect={(id, port, target, previous) => commit(current => ({ ...current, nodes: current.nodes.map(node =>
            node.id === id ? connectPort(node, port, target, previous) : node) }))}
          onAdd={setPalette} onDelete={deleteNode}
          onArrange={() => commit(current => ({ ...current, nodes: arrangeNodes(current) }))}
          toolbar={<div className="tool-group">
            <Button ref={addButton} type="button" className="toolbar-add" aria-expanded={Boolean(palette)} onClick={() => palette ? closePalette() : setPalette({})}><Plus size={16}/>添加节点<ChevronDown size={13}/></Button>
            <span className="tool-divider"/>
            <Button type="button" className="icon-button" title="撤销 (⌘ Z)" aria-label="撤销" disabled={!history.past.length} onClick={() => timeline("undo")}><Undo2 size={16}/></Button>
            <Button type="button" className="icon-button" title="重做 (⇧ ⌘ Z)" aria-label="重做" disabled={!history.future.length} onClick={() => timeline("redo")}><Redo2 size={16}/></Button>
          </div>}
          status={<span className="graph-status">{draft.nodes.length} 个节点{issues.length ? <span className="graph-warning" role="status"> · {issues.length} 处待连接</span> : ""}</span>}
          palette={palette && <NodePalette canAsk={catalog.userQuestions} key={palette.source ? palette.source + palette.port : "root"} placement={palette} anchor={addButton} onClose={closePalette} onAdd={add}/>}/>
      </section>
      <aside className="inspector" aria-label="编排设置">
        {panel === "settings" ? <Settings workflow={draft} catalog={catalog} onChange={change} onKnowledgeImport={bindImportedKnowledge}/>
          : node && <Inspector key={node.id} node={node} onSelect={revealNode} workflow={draft} catalog={catalog} library={library}
            onChange={values => patchNode(node.id, values, true)}/>}
        {panel === "node" && !node && <Empty size="compact" title="选择一个节点" description="点击画布上的节点来编辑配置和输出。" image={false}/> }
      </aside>
    </div>
  </main>;
}
