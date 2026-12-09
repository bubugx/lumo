import { PagedFilePreview } from "./PagedFilePreview";
import { Button as UiButton, Input as UiInput } from "@lumo/ui";
import { useEffect, useMemo, useRef, useState } from "react";
import {
  ChevronDown,
  ChevronRight,
  File,
  Folder,
  Save,
} from "lucide-react";
import { call, errorText } from "../lib/bridge";
import { useHub } from "../lib/store";
import { previewKind, useFileRequest, type CheckpointFilePreview } from "../lib/file-preview";
import { WorkspaceCode } from "./WorkspaceCode";
import { ArtifactPreview } from "./ArtifactPreview";
import { ResizeHandle } from "./ResizeHandle";
import { RevealFileButton } from "./RevealFileButton";
import { FileReferenceButton, FileReferenceMenu } from "./FileReferenceMenu";
import { RefreshButton } from "./RefreshButton";
import "../file-workbench.css";
import {useToolDock,type ToolTab} from "../lib/tool-dock";

type Entry = { name: string; path: string; directory: boolean };
type Changed = { path: string; status: string };
export function FileWorkbench({ cwd,visible=true,tab,onOpen }: { cwd: string;visible?:boolean;tab?:ToolTab;onOpen?:(path:string,diff?:boolean)=>void }) {
  const [filesCollapsed, setFilesCollapsed] = useState(false);
  const [filesWidth, setFilesWidth] = useState(230);
  const activeSession = useHub(s=>s.activeSession);
  const sessionId = tab?.sessionId || activeSession;
  const permission = useHub(s=>s.sessions.find(item=>item.id===sessionId)?.permissionMode);
  const [editable,setEditable] = useState(false);
  const request = useFileRequest();
  const [tree, setTree] = useState<Record<string, Entry[]>>({});
  const [expanded, setExpanded] = useState(new Set<string>());
  const [changes, setChanges] = useState<Changed[]>([]);
  const [branch, setBranch] = useState("");
  const [filter, setFilter] = useState("");
  const [list, setList] = useState<"files" | "changes">("files");
  const [searchResults, setSearchResults] = useState<Entry[]>([]);
  const [searching, setSearching] = useState(false);
  useEffect(() => {
    let active = true;
    setSearchResults([]);
    if (!filter.trim() || list !== "files" || !cwd) { setSearching(false); return; }
    setSearching(true);
    const timer = setTimeout(() => {
      void call<Entry[]>("search_workspace_files", { cwd, query: filter.trim() })
        .then(entries => { if (active) { setSearchResults(entries); setListError(""); } })
        .catch(e => { if (active) setListError(errorText(e)); })
        .finally(() => { if (active) setSearching(false); });
    }, 180);
    return () => { active = false; clearTimeout(timer); };
  }, [cwd, filter, list]);

  const [paged, setPaged] = useState(false);
  const [selected, setSelected] = useState("");
  const [content, setContent] = useState("");
  const [saved, setSaved] = useState("");
  const [original, setOriginal] = useState("");
  const [diffError, setDiffError] = useState("");
  const [checkpointDiff, setCheckpointDiff] = useState<CheckpointFilePreview>();
  const [view, setView] = useState<"code" | "diff" | "preview">("code");
  const [error, setError] = useState("");
  const [listError,setListError] = useState("");
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [previewVersion, setPreviewVersion] = useState(0);
  const [dark, setDark] = useState(
    document.documentElement.dataset.theme === "dark",
  );
  const revision = useRef(0);
  const dirty = content !== saved;
  const stateRef = useRef({ selected, dirty, content });
  stateRef.current = { selected, dirty, content };
  const kind = previewKind(selected);
  const text = ["code", "markdown", "html"].includes(kind);
  const previewable = kind !== "code";
  const showingCheckpoint = view === "diff" && !!checkpointDiff;
  const fileReference = selected && sessionId ? { cwd, path: selected, sessionId } : undefined;

  async function directory(path: string) {
    const entries = await call<Entry[]>("list_workspace_files", { cwd, path });
    setTree((t) => ({ ...t, [path]: entries }));
  }
  const refreshing = useRef<Promise<void> | null>(null);
  function refresh() {
    if (!visible || !cwd) return;
    if (refreshing.current) return refreshing.current;
    setListError("");
    refreshing.current = call<{ files: Changed[]; branch: string }>("git_changes", { cwd })
      .then(async result => {
        setChanges(result.files);
        setBranch(result.branch || "");
        await Promise.all(["", ...expanded].map(directory));
      })
      .catch(e => setListError(errorText(e)))
      .finally(() => { refreshing.current = null; });
    return refreshing.current;
  }
  async function readText(path: string) {
    const [working, base] = await Promise.allSettled([
      call<string>("read_preview_file", { cwd, path }),
      call<string | null>("git_file_original", { cwd, path }),
    ]);
    if (working.status === "rejected" && (base.status !== "fulfilled" || base.value == null)) {
      throw working.reason;
    }
    return {
      value: working.status === "fulfilled" ? working.value : "",
      original: base.status === "fulfilled" ? base.value ?? "" : "",
      diffError: base.status === "rejected" ? errorText(base.reason) : "",
      removed: working.status === "rejected",
    };
  }
  async function reloadFile() {
    if (!selected || saving) return;
    if (dirty && !window.confirm("当前文件有未保存的修改，是否放弃修改并重新读取文件？")) return;
    const current = ++revision.current;
    if (text && !paged) {
      const next = await readText(selected);
      if (revision.current !== current) return;
      setSaved(next.value);
      if (stateRef.current.content === content) setContent(next.value);
      setOriginal(next.original);
      setDiffError(next.diffError);
      if (next.removed) setView("diff");
    }
    setError("");
    setPreviewVersion(version => version + 1);
  }
  async function open(path: string, force = false, asDiff = false, diffRunId?: string) {
    if (
      !force &&
      stateRef.current.dirty &&
      !window.confirm("当前文件有未保存的修改，是否放弃修改并打开另一个文件？")
    )
      return;
    const current = ++revision.current;
    setError("");
    setLoading(true);
    setSelected(path);
    setPaged(false);
    const nextKind = previewKind(path);
    const isText = ["code", "markdown", "html"].includes(nextKind);
    setView(
      asDiff && isText ? "diff" : nextKind === "code" ? "code" : "preview",
    );
    setContent("");
    setSaved("");
    setOriginal("");
    setDiffError("");
    setCheckpointDiff(undefined);
    try {
      if (isText) {
        const [size, snapshot] = await Promise.all([
          call<number>("read_preview_size", { cwd, path }).catch(() => 0),
          asDiff && diffRunId && sessionId
            ? call<CheckpointFilePreview>("task_checkpoint_file", { sessionId, runId: diffRunId, path }).catch(() => undefined)
            : undefined,
        ]);
        if (revision.current !== current) return;
        if (snapshot && (snapshot.binary || snapshot.before != null || snapshot.after != null)) {
          setCheckpointDiff(snapshot);
        }
        if (size > (nextKind === "html" ? 3.5 : 4) * 1024 * 1024) {
          setPaged(true);
          return;
        }
        const next = await readText(path);
        if (revision.current !== current) return;
        setContent(next.value);
        setSaved(next.value);
        setOriginal(next.original);
        setDiffError(next.diffError);
        if (next.removed) setView("diff");
      }
    } catch (e) {
      if (revision.current === current) setError(errorText(e));
    } finally {
      if (revision.current === current) setLoading(false);
    }
  }
  useEffect(() => {
    void refresh();
    const timer = setInterval(() => void refresh(), 5000);
    const changed = () => void refresh();
    window.addEventListener("lumo:files-changed", changed);
    const theme = () =>
      setDark(document.documentElement.dataset.theme === "dark");
    window.addEventListener("lumo:theme-change", theme);
    return () => {
      clearInterval(timer);
      window.removeEventListener("lumo:files-changed", changed);
      window.removeEventListener("lumo:theme-change", theme);
    };
  }, [cwd, expanded, visible]);
  useEffect(()=>()=>{revision.current++;},[cwd]);
  useEffect(()=>{if(tab){useToolDock.getState().patch(tab.id,{dirty});}},[dirty,tab?.id]);
  useEffect(()=>{if(tab?.path){void open(tab.path,false,tab.diff,tab.diffRunId);if(tab.diff)setList("changes");}},[tab?.revision,cwd]);
  useEffect(() => {
    if(tab)return;
    if (request.path && request.sessionId === activeSession)
      void open(request.path, false, request.diff, request.diffRunId);
    if (request.sessionId === activeSession && request.diff)
      setList("changes");
  }, [request.revision, cwd]);
  useEffect(()=>{
    let active=true;
    setEditable(false);
    if(selected && text) void useHub.getState().save()
      .then(()=>call<{editable:boolean}>("file_preview_access",{cwd,path:selected,sessionId}))
      .then(result=>{if(active)setEditable(result.editable);})
      .catch(()=>{});
    return()=>{active=false;};
  },[cwd,selected,sessionId,permission,text]);
  const matches = (entry: Entry) =>
    !filter ||
    entry.directory ||
    entry.path.toLowerCase().includes(filter.toLowerCase());
  const changedPaths=useMemo(()=>new Map(changes.map(c=>[c.path,c])),[changes]);
  const renderTree = (path: string, depth = 0): React.ReactNode =>
    (tree[path] || []).filter(matches).map((entry) => (
      <div key={entry.path}>
        <UiButton
          className={`workspace-file-row ${selected === entry.path ? "selected" : ""}`}
          style={{ paddingLeft: 8 + depth * 12 }}
          title={entry.path}
          aria-expanded={entry.directory ? expanded.has(entry.path) : undefined}
          onClick={() => {
            if (!entry.directory) {
              if(onOpen)onOpen(entry.path);else void open(entry.path);
              return;
            }
            if (!expanded.has(entry.path))
              void directory(entry.path).catch((e) => setError(errorText(e)));
            setExpanded((previous) => {
              const next = new Set(previous);
              next.has(entry.path)
                ? next.delete(entry.path)
                : next.add(entry.path);
              return next;
            });
          }}
        >
          {entry.directory ? (
            expanded.has(entry.path) ? (
              <ChevronDown size={12} />
            ) : (
              <ChevronRight size={12} />
            )
          ) : (
            <span className="file-indent" />
          )}
          {entry.directory ? <Folder size={14} /> : <File size={14} />}
          <span>{entry.name}</span>
          {changedPaths.get(entry.path) && (
            <b className="file-status">
              {changedPaths.get(entry.path)!.status}
            </b>
          )}
        </UiButton>
        {entry.directory &&
          expanded.has(entry.path) &&
          renderTree(entry.path, depth + 1)}
      </div>
    ));
  return (
    <div className="file-workbench">
      <section className="workspace-viewer" aria-label="文件查看器">
        <div className="workspace-viewer-header">
          <span className="workspace-file-title" title={selected}>
            {selected.split(/[\\/]/).pop() || "文件与变更"}
            {showingCheckpoint ? " · 执行前后" : ""}
            {dirty ? " · 未保存" : ""}
            {selected && text && !editable ? " · 只读" : ""}
          </span>
          {selected && (
            <div
              className="workspace-view-modes"
              role="group"
              aria-label="文件显示方式"
            >
              {text && !paged && (
                <UiButton
                  aria-pressed={view === "code"}
                  onClick={() => setView("code")}
                >
                  代码
                </UiButton>
              )}
              {text && (!paged || checkpointDiff) && (
                <UiButton
                  aria-pressed={view === "diff"}
                  onClick={() => setView("diff")}
                >
                  差异
                </UiButton>
              )}
              {previewable && !paged && (
                <UiButton
                  aria-pressed={view === "preview"}
                  onClick={() => setView("preview")}
                >
                  预览
                </UiButton>
              )}
            </div>
          )}
          {selected && <RevealFileButton cwd={cwd} path={selected} />}
          {!loading && !error && !showingCheckpoint && <FileReferenceButton target={fileReference} />}
          {text && !paged && selected && (
            <UiButton
              className="icon-button"
              title={editable ? "保存文件" : "只读查看；编辑工作区外文件请将当前会话设为完全访问"}
              disabled={!editable || !dirty || saving}
              onClick={async () => {
                const path = selected,
                  value = content;
                setSaving(true);
                try {
                  await useHub.getState().save();
                  await call("write_workspace_file", {
                    sessionId,
                    cwd,
                    path,
                    content: value,
                  });
                  if (stateRef.current.selected === path) setSaved(value);
                  useHub.getState().notify("文件已保存");
                  void refresh();
                } catch (e) {
                  useHub.getState().notify(errorText(e));
                } finally {
                  setSaving(false);
                }
              }}
            >
              <Save size={14} />
            </UiButton>
          )}
          <RefreshButton
            title="刷新文件与变更"
            disabled={loading || saving}
            onRefresh={() => Promise.all([refresh(), reloadFile()])}
          />
        </div>
        {error && !showingCheckpoint ? (
          <div className="tool-empty" role="alert">
            {error}
          </div>
        ) : loading ? (
          <div className="tool-empty" role="status">
            正在打开文件…
          </div>
        ) : !selected ? (
          <div className="tool-empty workspace-file-empty">
            <Folder size={30} />
            <strong>选择文件查看</strong>
            <span>从右侧文件列表打开代码、差异或任务产物</span>
          </div>
        ) : showingCheckpoint && checkpointDiff.binary ? (
          <div className="tool-empty">{checkpointDiff.reason || "此文件没有可显示的文本差异"}</div>
        ) : view === "diff" && !showingCheckpoint && diffError ? (
          <div className="tool-empty" role="alert">{diffError}</div>
        ) : paged && !showingCheckpoint ? (
          <FileReferenceMenu target={fileReference} key={selected}>
            <PagedFilePreview cwd={cwd} path={selected} key={previewVersion} />
          </FileReferenceMenu>
        ) : view === "preview" ? (
          <FileReferenceMenu target={fileReference} key={selected}>
            <ArtifactPreview cwd={cwd} path={selected} content={content} revision={previewVersion} fileReferenceEnabled={!!fileReference} />
          </FileReferenceMenu>
        ) : (
          <WorkspaceCode
            path={selected}
            value={showingCheckpoint ? checkpointDiff.after ?? "" : content}
            original={showingCheckpoint ? checkpointDiff.before ?? "" : view === "diff" ? original : undefined}
            onChange={view === "code" && editable ? setContent : undefined}
            dark={dark}
            fileReference={showingCheckpoint ? undefined : fileReference}
          />
        )}
      </section>
      {!filesCollapsed && <ResizeHandle label="调整项目文件列表宽度" value={filesWidth} min={140} max={480} reverse onChange={setFilesWidth} onCollapse={() => setFilesCollapsed(true)}/>}
      <aside className={`workspace-file-sidebar ${filesCollapsed ? "is-collapsed" : ""}`} style={{width:filesCollapsed ? 34 : filesWidth}} aria-label="项目文件列表">
        <UiButton className="workspace-files-toggle" title={filesCollapsed ? "展开文件列表" : "折叠文件列表"} aria-label={filesCollapsed ? "展开文件列表" : "折叠文件列表"} aria-expanded={!filesCollapsed} onClick={() => setFilesCollapsed(v => !v)}>{filesCollapsed ? <ChevronDown size={15}/> : <ChevronRight size={15}/>}</UiButton>
        {!filesCollapsed && <>
        <div
          className="workspace-list-modes"
          role="group"
          aria-label="文件列表范围"
        >
          <UiButton
            aria-pressed={list === "files"}
            onClick={() => setList("files")}
          >
            文件
          </UiButton>
          <UiButton
            aria-pressed={list === "changes"}
            onClick={() => setList("changes")}
          >
            变更 {changes.length}
          </UiButton>
        </div>
        <UiInput
          aria-label="筛选文件"
          placeholder="筛选文件…"
          value={filter}
          onChange={(e) => setFilter(e.target.value)}
        />
        <div className="workspace-file-tree">
          {listError && <p className="workspace-list-empty">{listError}</p>}
          {list === "files"
            ? filter.trim() ? <>
                {searching && <p className="workspace-list-empty" role="status">正在搜索…</p>}
                {!searching && !searchResults.length && !listError && <p className="workspace-list-empty">没有匹配的文件</p>}
                {searchResults.map(entry => <UiButton key={entry.path} className={`workspace-file-row ${selected === entry.path ? "selected" : ""}`} title={entry.path} onClick={() => onOpen ? onOpen(entry.path) : void open(entry.path)}><File size={14} /><span>{entry.path}</span></UiButton>)}
              </> : renderTree("")
            : changes
                .filter((file) =>
                  file.path.toLowerCase().includes(filter.toLowerCase()),
                )
                .map((file) => (
                  <UiButton
                    key={file.path}
                    className={`workspace-file-row status-${file.status} ${selected === file.path ? "selected" : ""}`}
                    title={file.path}
                    onClick={() => onOpen?onOpen(file.path,true):void open(file.path, false, true)}
                  >
                    <File size={14} />
                    <span>{file.path}</span>
                    <b className="file-status">{file.status}</b>
                  </UiButton>
                ))}
          {list === "changes" && !changes.length && (
            <p className="workspace-list-empty">没有文件变更</p>
          )}
        </div>
        {branch && <div className="workspace-branch">{branch}</div>}
        </>}
      </aside>
    </div>
  );
}
