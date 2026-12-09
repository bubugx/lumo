import { PagedFilePreview } from "./PagedFilePreview";
import { Button as UiButton, Input as UiInput } from "@lumo/ui";
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import {
  ChevronDown,
  ChevronRight,
  File,
  Folder,
  Save,
  Terminal,
  X,
} from "lucide-react";
import { call, desktop, errorText } from "../lib/bridge";
import { useHub } from "../lib/store";
import { syncPluginState } from "../lib/plugin-state-sync";
import { previewKind, type CheckpointFilePreview } from "../lib/file-preview";
import { WorkspaceCode } from "./WorkspaceCode";
import { ArtifactPreview } from "./ArtifactPreview";
import { ResizeHandle } from "./ResizeHandle";
import { RevealFileButton } from "./RevealFileButton";
import { FileReferenceButton, FileReferenceMenu } from "./FileReferenceMenu";
import { RefreshButton } from "./RefreshButton";
import { TerminalPane } from "./TerminalPane";
import { ToolIconButton } from "./Tooltip";
import "../file-workbench.css";
import { useToolDock, type FileTab, type ToolTab } from "../lib/tool-dock";

type Entry = { name: string; path: string; directory: boolean };
type Changed = { path: string; status: string };
export function FileWorkbench({ cwd, visible = true, tab }: { cwd: string; visible?: boolean; tab: ToolTab }) {
  const [filesCollapsed, setFilesCollapsed] = useState(false);
  const [filesWidth, setFilesWidth] = useState(230);
  const [terminalId, setTerminalId] = useState<string>();
  const [terminalVisible, setTerminalVisible] = useState(false);
  const terminalRegion = useId();
  const terminalToggle = useRef<HTMLButtonElement>(null);
  const sessionId = tab.sessionId;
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

  const [listError, setListError] = useState("");
  const files = tab.files ?? [];
  const active = files.find(file => file.id === tab.activeFileId);
  const selected = active?.path ?? "";
  const fileTabs = useRef<HTMLDivElement>(null);
  const open = (path: string, diff = false) => {
    useToolDock.getState().openFile({ cwd, sessionId, path, diff });
    if (diff) setList("changes");
  };
  useLayoutEffect(() => {
    const strip = fileTabs.current;
    const selectedTab = strip?.querySelector('.workspace-file-tab[data-selected="true"]');
    if (!visible || !strip || !selectedTab) return;
    const viewport = strip.getBoundingClientRect();
    const item = selectedTab.getBoundingClientRect();
    const offset = item.left < viewport.left || item.width > viewport.width
      ? item.left - viewport.left
      : Math.max(0, item.right - viewport.right);
    if (offset) strip.scrollLeft += offset;
  }, [active?.id, visible]);
  useLayoutEffect(() => {
    const strip = fileTabs.current;
    if (!visible || !strip) return;
    const updateShadow = () => {
      const { scrollLeft, scrollWidth, clientWidth } = strip;
      const hasHiddenTabsOnRight = scrollWidth - clientWidth - scrollLeft > 1;
      strip.toggleAttribute("data-scroll-shadow", scrollLeft > 1 && hasHiddenTabsOnRight);
    };
    const resize = new ResizeObserver(updateShadow);
    resize.observe(strip);
    strip.addEventListener("scroll", updateShadow, { passive: true });
    updateShadow();
    return () => {
      resize.disconnect();
      strip.removeEventListener("scroll", updateShadow);
    };
  }, [tab.files, visible]);
  useEffect(() => {
    if (active?.diff) setList("changes");
  }, [active?.id, active?.diff]);
  async function directory(path: string) {
    const entries = await call<Entry[]>("list_workspace_files", { cwd, path });
    setTree((t) => ({ ...t, [path]: entries }));
  }
  const refreshing = useRef<Promise<void> | null>(null);
  function refresh() {
    if (!visible || !cwd) return;
    if (refreshing.current) return refreshing.current;
    setListError("");
    const git = call<{ files: Changed[]; branch: string }>("git_changes", { cwd })
      .then(result => {
        setChanges(result.files);
        setBranch(result.branch || "");
      });
    refreshing.current = Promise.allSettled([git, ...["", ...expanded].map(directory)])
      .then(results => {
        const failed = results.find(result => result.status === "rejected");
        if (failed) setListError(errorText(failed.reason));
      })
      .finally(() => { refreshing.current = null; });
    return refreshing.current;
  }
  useEffect(() => {
    const refreshVisible = () => { if (!document.hidden) void refresh(); };
    const changed = (event: Event) => {
      const detail = (event as CustomEvent<{ sessionId?: string; cwd?: string }>).detail;
      if (!detail?.sessionId || detail.sessionId === sessionId || detail.cwd === cwd) refreshVisible();
    };
    const timer = visible ? setInterval(refreshVisible, 30000) : undefined;
    if (visible) {
      refreshVisible();
      window.addEventListener("lumo:files-changed", changed);
      window.addEventListener("focus", refreshVisible);
      document.addEventListener("visibilitychange", refreshVisible);
    }
    return () => {
      clearInterval(timer);
      window.removeEventListener("lumo:files-changed", changed);
      window.removeEventListener("focus", refreshVisible);
      document.removeEventListener("visibilitychange", refreshVisible);
    };
  }, [cwd, expanded, sessionId, visible]);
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
              open(entry.path);
              return;
            }
            if (!expanded.has(entry.path))
              void directory(entry.path).catch((e) => setListError(errorText(e)));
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
  const terminalButton = desktop && cwd ? <ToolIconButton ref={terminalToggle} className="icon-button" tooltip={terminalVisible ? "收起项目终端" : "打开项目终端"}
            aria-expanded={terminalVisible} aria-controls={terminalId ? terminalRegion : undefined}
            onClick={() => {
              if (!terminalId) setTerminalId(crypto.randomUUID());
              setTerminalVisible(value => !value);
            }}>
            <Terminal size={15} aria-hidden="true" />
          </ToolIconButton> : null;
  return (
    <div className="file-workbench">
      <section className="workspace-viewer" aria-label="文件查看器" data-native-tools={desktop || undefined}>
        {files.length > 0 && (
          <div ref={fileTabs} className="workspace-file-tabs" role="tablist" aria-label="已打开文件"
            onKeyDown={event => {
              if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key) || (event.target as HTMLElement).getAttribute("role") !== "tab") return;
              event.preventDefault();
              const index = files.findIndex(file => file.id === active?.id);
              const next = event.key === "Home" ? 0 : event.key === "End" ? files.length - 1
                : (index + (event.key === "ArrowRight" ? 1 : -1) + files.length) % files.length;
              useToolDock.getState().selectFile(tab.id, files[next].id);
              document.getElementById("file-tab-" + files[next].id)?.focus({ preventScroll: true });
            }}>
            {files.map(file => {
              const name = file.path.split(/[\\/]/).pop();
              const current = file.id === active?.id;
              return <div className="workspace-file-tab" key={file.id} data-selected={current}>
                <UiButton role="tab" id={"file-tab-" + file.id} aria-controls={"file-pane-" + file.id}
                  aria-selected={current} tabIndex={current ? 0 : -1} title={file.path}
                  onClick={() => useToolDock.getState().selectFile(tab.id, file.id)}>
                  <File size={13} aria-hidden="true" /><span>{name}{file.diffRunId ? " · 执行前后" : ""}{file.dirty ? " ·" : ""}</span>
                </UiButton>
                <ToolIconButton className="workspace-file-tab-close" tooltip={`关闭标签页：${name}`} onClick={() => {
                  if (file.dirty && !window.confirm("此文件有未保存修改，确定关闭标签页？")) return;
                  useToolDock.getState().closeFile(tab.id, file.id);
                  const next = useToolDock.getState().tabs.find(viewer => viewer.id === tab.id)?.activeFileId;
                  if (next) document.getElementById("file-tab-" + next)?.focus({ preventScroll: true });
                }}><X size={13} aria-hidden="true" /></ToolIconButton>
              </div>;
            })}
          </div>
        )}
        {files.map(file => (
          <FileEditor key={file.id} file={file} viewerId={tab.id} cwd={cwd} sessionId={sessionId}
            active={file.id === active?.id} visible={visible && file.id === active?.id}
            refresh={refresh} terminalButton={file.id === active?.id ? terminalButton : null} />
        ))}
        {!active && <>
          <FileToolbar terminal={terminalButton} refresh={<RefreshButton title="刷新文件与变更" onRefresh={refresh} />} />
          <div className="tool-empty workspace-file-empty"><Folder size={30} /><strong>选择文件查看</strong>
            <span>从右侧文件列表打开代码、差异或任务产物</span></div>
        </>}
        {terminalId && (
          <section id={terminalRegion} className="workspace-inline-terminal" aria-label="项目终端" hidden={!terminalVisible}>
            <header>
              <span>项目终端</span>
              <ToolIconButton className="icon-button" tooltip="收起项目终端" tooltipSide="top" onClick={() => {
                setTerminalVisible(false);
                terminalToggle.current?.focus();
              }}>
                <ChevronDown size={15} aria-hidden="true" />
              </ToolIconButton>
            </header>
            <div className="workspace-inline-terminal-body">
              <TerminalPane cwd={cwd} sessionId={sessionId} terminalId={terminalId} visible={visible && terminalVisible} closeOnUnmount />
            </div>
          </section>
        )}
      </section>
      {!filesCollapsed && <ResizeHandle label="调整项目文件列表宽度" value={filesWidth} min={140} max={480} reverse onChange={setFilesWidth} onCollapse={() => setFilesCollapsed(true)}/>}
      <aside className={`workspace-file-sidebar ${filesCollapsed ? "is-collapsed" : ""}`} style={{width:filesCollapsed ? 34 : filesWidth}} aria-label="项目文件列表">
        <ToolIconButton className="workspace-files-toggle" tooltip={filesCollapsed ? "展开文件列表" : "折叠文件列表"} aria-expanded={!filesCollapsed} onClick={() => setFilesCollapsed(v => !v)}>{filesCollapsed ? <ChevronDown size={15}/> : <ChevronRight size={15}/>}</ToolIconButton>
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
                {searchResults.map(entry => <UiButton key={entry.path} className={`workspace-file-row ${selected === entry.path ? "selected" : ""}`} title={entry.path} onClick={() => open(entry.path)}><File size={14} /><span>{entry.path}</span></UiButton>)}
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
                    onClick={() => open(file.path, true)}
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


function FileToolbar({ modes, reveal, terminal, reference, save, refresh }: {
  modes?: ReactNode;
  reveal?: ReactNode;
  terminal: ReactNode;
  reference?: ReactNode;
  save?: ReactNode;
  refresh: ReactNode;
}) {
  return (
    <div className="workspace-viewer-header">
      <div className="workspace-view-modes" role={modes ? "group" : undefined} aria-label={modes ? "文件显示方式" : undefined}>{modes}</div>
      {desktop && <>
        <div className="workspace-viewer-action">{reveal}</div>
        <div className="workspace-viewer-action">{terminal}</div>
      </>}
      <div className="workspace-viewer-action">{reference}</div>
      <div className="workspace-viewer-action">{save}</div>
      <div className="workspace-viewer-action">{refresh}</div>
    </div>
  );
}

function FileEditor({ file, viewerId, cwd, sessionId, active, visible, refresh, terminalButton }: {
  file: FileTab;
  viewerId: string;
  cwd: string;
  sessionId?: string;
  active: boolean;
  visible: boolean;
  refresh: () => void | Promise<void>;
  terminalButton: ReactNode;
}) {
  const selected = file.path;
  const permission = useHub(s => s.sessions.find(item => item.id === sessionId)?.permissionMode);
  const [editable, setEditable] = useState(false);
  const [paged, setPaged] = useState(false);
  const [content, setContent] = useState("");
  const [saved, setSaved] = useState("");
  const [original, setOriginal] = useState("");
  const [diffError, setDiffError] = useState("");
  const [checkpointDiff, setCheckpointDiff] = useState<CheckpointFilePreview>();
  const [view, setView] = useState<"code" | "diff" | "preview">(() =>
    file.diff ? "diff" : previewKind(selected) === "code" ? "code" : "preview");
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [previewVersion, setPreviewVersion] = useState(0);
  const [dark, setDark] = useState(
    document.documentElement.dataset.theme === "dark",
  );
  const revision = useRef(0);
  const dirty = content !== saved;
  const latestContent = useRef(content);
  latestContent.current = content;
  const kind = previewKind(selected);
  const text = ["code", "markdown", "html"].includes(kind);
  const previewable = kind !== "code";
  const showingCheckpoint = view === "diff" && !!checkpointDiff;
  const fileReference = selected && sessionId ? { cwd, path: selected, sessionId } : undefined;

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
      if (latestContent.current === content) setContent(next.value);
      setOriginal(next.original);
      setDiffError(next.diffError);
      if (next.removed) setView("diff");
    }
    setError("");
    setPreviewVersion(version => version + 1);
  }
  useEffect(() => {
    const path = selected;
    const diffRunId = file.diffRunId;
    async function load() {
      const current = ++revision.current;
      setLoading(true);
      setError("");
      const isText = text;
      try {
        if (isText) {
          const [size, snapshot] = await Promise.all([
            call<number>("read_preview_size", { cwd, path }).catch(() => 0),
            diffRunId && sessionId
              ? call<CheckpointFilePreview>("task_checkpoint_file", { sessionId, runId: diffRunId, path }).catch(() => undefined)
              : undefined,
          ]);
          if (revision.current !== current) return;
          if (snapshot && (snapshot.binary || snapshot.before != null || snapshot.after != null)) {
            setCheckpointDiff(snapshot);
          }
          if (size > (kind === "html" ? 3.5 : 4) * 1024 * 1024) {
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
    void load();
    return () => { revision.current++; };
  }, [cwd, selected, file.diffRunId, sessionId, kind, text]);
  useEffect(() => {
    if (text) setView(file.diff ? "diff" : previewKind(selected) === "code" ? "code" : "preview");
  }, [file.diff, selected, text]);
  useLayoutEffect(() => {
    useToolDock.getState().markFileDirty(viewerId, file.id, dirty);
  }, [viewerId, file.id, dirty]);
  useEffect(() => {
    const theme = () => setDark(document.documentElement.dataset.theme === "dark");
    window.addEventListener("lumo:theme-change", theme);
    return () => window.removeEventListener("lumo:theme-change", theme);
  }, []);
  useEffect(()=>{
    let active=true;
    setEditable(false);
    if(selected && text) void (sessionId ? syncPluginState(useHub.getState()) : Promise.resolve())
      .then(()=>call<{editable:boolean}>("file_preview_access",{cwd,path:selected,sessionId}))
      .then(result=>{if(active)setEditable(result.editable);})
      .catch(()=>{});
    return()=>{active=false;};
  },[cwd,selected,sessionId,permission,text]);
  return (
    <div className="workspace-file-editor" hidden={!active}>
      <FileToolbar
          modes={<>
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
          </>}
          reveal={<RevealFileButton cwd={cwd} path={selected} />}
          terminal={terminalButton}
          reference={!loading && !error && !showingCheckpoint && <FileReferenceButton target={fileReference} />}
          save={text && !paged && (
            <ToolIconButton
              className="icon-button"
              aria-label="保存文件"
              tooltip={editable ? "保存文件" : "只读文件"}
              disabled={!editable || !dirty || saving}
              onClick={async () => {
                const path = selected,
                  value = content;
                setSaving(true);
                try {
                  if (sessionId) await syncPluginState(useHub.getState());
                  await call("write_workspace_file", {
                    sessionId,
                    cwd,
                    path,
                    content: value,
                  });
                  setSaved(value);
                  useHub.getState().notify("文件已保存");
                  void refresh();
                } catch (e) {
                  useHub.getState().notify(errorText(e));
                } finally {
                  setSaving(false);
                }
              }}
            >
              <Save size={14} aria-hidden="true" />
            </ToolIconButton>
          )}
          refresh={<RefreshButton
            title="刷新文件与变更"
            disabled={loading || saving}
            onRefresh={() => Promise.all([refresh(), reloadFile()])}
          />}
      />
      <div className="workspace-file-pane" id={"file-pane-" + file.id} role="tabpanel" aria-labelledby={"file-tab-" + file.id}>
        {/* Editable code stays mounted to retain Monaco's undo history. */}
        {!visible && !dirty && (view !== "code" || !editable) ? null : error && !showingCheckpoint ? (
          <div className="tool-empty" role="alert">
            {error}
          </div>
        ) : loading ? (
          <div className="tool-empty" role="status">
            正在打开文件…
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
            <ArtifactPreview cwd={cwd} path={selected} content={content} revision={previewVersion}
              fileReferenceEnabled={!!fileReference} imageSessionId={sessionId} />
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
      </div>
    </div>
  );
}
