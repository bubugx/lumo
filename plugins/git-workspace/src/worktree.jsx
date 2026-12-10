import { SearchInput } from "@lumo/ui";
import { useLayoutEffect, useRef, useState } from "react";
import { ToolIconButton } from "@lumo/ui/tooltip";
import { ArrowLeft, ArrowRightLeft, Check, ChevronDown, File, FileDiff, GitBranch, GitGraph, GitPullRequest, LoaderCircle, Minus, Plus, Trash2, Undo2, WandSparkles } from "lucide-react";
import { changes, shortHash } from "./git.js";
import { DiffHeader, FileChanges, Loading, useRead } from "./resources.jsx";
import { Patch } from "./patch.jsx";
import { SplitHandle } from "./SplitHandle.jsx";

const states = { M: "已修改", A: "新增", D: "已删除", R: "已重命名", C: "已复制", U: "冲突", T: "类型变更", "?": "未跟踪" };
function pathsFor(file, section) {
  return file.previous && (file[section] === "R" || file[section] === "C")
    ? [file.path, file.previous] : [file.path];
}

function FileGroup({ files, section, selection, setSelection, canWrite, operate, busy, startDrag, endDrag, moveFile, discardFile, filtering }) {
  const staged = section === "index";
  const verb = staged ? "取消暂存" : "暂存";
  const eligible = files.filter(file => !file.conflict);
  const paths = [...new Set(eligible.flatMap(file => pathsFor(file, section)))];
  return <section className="git-file-group">
    <div className="git-group-heading">
      <h3>{staged ? "已暂存" : "工作区变更"} <span>{files.length}</span></h3>
      {eligible.length > 1 && paths.length <= 500 && canWrite && <button type="button" className="git-quiet" disabled={busy}
        onClick={() => operate(staged ? "unstage" : "stage", { paths })}>{verb}{filtering ? "搜索结果" : "全部"}</button>}
    </div>
    {staged && !files.length && <p className="git-lane-empty">{canWrite ? "将变更拖到这里，或使用文件旁的加号" : "没有已暂存的变更"}</p>}
    {!!files.length && <div className="git-file-rows">{files.map(file => {
      const flag = file.conflict ? "U" : file[section];
      const parentEnd = file.path.lastIndexOf("/");
      const movable = canWrite && !busy && !file.conflict;
      const selected = selection?.path === file.path && selection.section === section;
      const discardLabel = (flag === "?" ? "删除未跟踪文件" : "丢弃未暂存更改") + " " + file.path;
      return <div className="git-file-row" data-selected={selected || undefined} key={file.path}>
        <button type="button" className="git-file-link" title={file.path} aria-label={file.path} aria-pressed={selected}
          draggable={movable}
          onDragStart={event => {
            if (movable) startDrag(event, { path: file.path, section });
          }}
          onDragEnd={endDrag}
          onClick={() => setSelection({ path: file.path, section })}>
          <File size={15} aria-hidden="true" />
          <span className="git-file-copy"><span>{file.path.slice(parentEnd + 1)}</span>
            {parentEnd >= 0 && <small>{file.path.slice(0, parentEnd)}</small>}
          </span>
          <code className="git-file-status" data-status={flag} aria-label={states[flag]} title={states[flag]}>{flag}</code>
        </button>
        {canWrite && !staged && file.worktreeVersion && <ToolIconButton className="git-icon git-quiet git-danger"
          tooltip={discardLabel} disabled={busy} onClick={() => discardFile(file)}>
          {flag === "?" ? <Trash2 size={15} aria-hidden="true" /> : <Undo2 size={15} aria-hidden="true" />}
        </ToolIconButton>}
        {canWrite && <ToolIconButton className="git-icon git-quiet" tooltip={verb + " " + file.path} disabled={!movable}
          onClick={() => moveFile({ path: file.path, section })}>{staged ? <Minus size={16} /> : <Plus size={16} />}</ToolIconButton>}
      </div>;
    })}</div>}
  </section>;
}

export function Worktree({ repo, context, read, revision, busy, operate, message, setMessage, generateDraft, generatingDraft, refs, onCreate, onCompare, onNavigate, onReview, confirm }) {
  const [query, setQuery] = useState("");
  const [selection, select] = useState(null);
  const [commitSelection, setCommitSelection] = useState(null);
  const [drag, setDrag] = useState(null);
  const [compact, setCompact] = useState(() => innerWidth < 870);
  const [commitOpen, setCommitOpen] = useState(false);
  const board = useRef(null);
  const activeDrag = useRef(null);
  const preview = useRef(null);
  const composer = useRef(null);
  useLayoutEffect(() => {
    const surface = board.current.closest(".git-app");
    const observer = new ResizeObserver(([entry]) => setCompact(entry.contentRect.width < 870));
    observer.observe(surface);
    return () => observer.disconnect();
  }, []);
  function showInspector() {
    preview.current?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }
  const all = changes(repo.files);
  const term = query.trim().toLowerCase();
  const matches = file => !term || [file.path, file.previous].some(path => path?.toLowerCase().includes(term));
  const index = all.index.filter(matches);
  const tree = all.tree.filter(matches);
  const selected = selection && (selection.section === "index" ? index : tree).find(file => file.path === selection.path);
  const file = selected ?? tree[0] ?? index[0];
  const activeSection = selected ? selection.section : tree.length ? "tree" : "index";
  const activeSelection = file ? { path: file.path, section: activeSection } : null;
  const section = activeSection === "tree" && file?.index === "?" ? "untracked" : activeSection;
  const diff = useRead(read, file ? "diff" : "", { path: file?.path, previous: file?.previous, section }, revision);
  function selectFile(next) {
    select(next);
    setCommitSelection(null);
    showInspector();
    const pane = preview.current;
    const scroller = pane?.closest(".git-content");
    if (scroller && pane.querySelector("header").getBoundingClientRect().bottom > scroller.getBoundingClientRect().bottom) {
      pane.scrollIntoView({ block: "start", inline: "nearest" });
    }
  }
  async function commit(event) {
    event.preventDefault();
    if (await operate("commit", { message: message.trim() })) setMessage("");
  }
  function discardFile(file) {
    const untracked = file.tree === "?";
    confirm(untracked ? "删除未跟踪文件" : "丢弃未暂存更改",
      untracked ? `将永久删除「${file.path}」。` : `将「${file.path}」恢复到暂存区中的版本。`,
      () => operate("discard", { path: file.path, expectedWorktreeVersion: file.worktreeVersion }),
      untracked ? "删除文件" : "丢弃更改");
  }
  async function moveFile(from, quiet = false) {
    const staged = from.section === "index";
    const file = (staged ? all.index : all.tree).find(file => file.path === from.path && !file.conflict);
    if (!file) return;
    const moveSelection = activeSelection?.path === from.path && activeSection === from.section;
    if (await operate(staged ? "unstage" : "stage", { paths: pathsFor(file, from.section) }, { quiet }) && moveSelection) {
      select(current => current === selection ? { path: from.path, section: staged ? "tree" : "index" } : current);
    }
  }
  function startDrag(event, file) {
    event.dataTransfer.setData("text/plain", file.path);
    event.dataTransfer.effectAllowed = "move";
    activeDrag.current = file;
    setDrag(file);
  }
  function endDrag() {
    activeDrag.current = null;
    setDrag(null);
  }
  function dropTarget(section) {
    const accepts = file => context.canWrite && !busy && file && file.section !== section;
    return {
      "data-drop-target": accepts(drag) ? "true" : undefined,
      onDragEnter() {
        if (section === "index" && accepts(activeDrag.current)) setCommitOpen(true);
      },
      onDragOver(event) {
        if (!accepts(activeDrag.current)) return;
        event.preventDefault();
        event.dataTransfer.dropEffect = "move";
      },
      onDrop(event) {
        const file = activeDrag.current;
        if (!accepts(file)) return;
        event.preventDefault();
        endDrag();
        void moveFile(file, true);
      },
    };
  }
  const groups = { filtering: !!term, selection: activeSelection, setSelection: selectFile, operate, canWrite: context.canWrite, busy, startDrag, endDrag, moveFile, discardFile };
  function prepareCommit() {
    setCommitOpen(true);
    requestAnimationFrame(() => composer.current?.focus());
  }
  return <div ref={board} className="git-split git-worktree git-board">
    <section className="git-card git-files" aria-label="本地变更">
      <header className="git-card-title"><h2>本地变更</h2><span>{repo.files.length} 个文件</span></header>
      <div className="git-file-search">
        <SearchInput aria-label="搜索变更文件" placeholder="搜索文件名或路径…" value={query}
          onChange={event => setQuery(event.target.value)} />
      </div>
      <div className="git-file-scroll git-pane-scroll" role="region" aria-label="变更文件列表" tabIndex={0} {...dropTarget("tree")}>
        <FileGroup files={tree} section="tree" {...groups} />
        {!tree.length && <div className="git-pane-empty"><Check size={18} aria-hidden="true" /><p>{term ? "没有匹配的工作区变更" : "没有未暂存的变更"}</p></div>}
      </div>
    </section>
    <SplitHandle label="调整本地变更和分支列宽" minimumLeft={180} minimumRight={205} />
    <BranchLane repo={repo} refs={refs} read={read} revision={revision} busy={busy} canWrite={context.canWrite}
      compact={compact} expanded={commitOpen} onToggle={() => setCommitOpen(value => !value)} onPrepare={prepareCommit} stagedCount={all.index.length}
      operate={operate} onCreate={onCreate} onCompare={onCompare} onNavigate={onNavigate} onReview={onReview}
      selected={commitSelection?.sha} onInspect={commit => { setCommitSelection(commit); setCommitOpen(false); showInspector(); }}
      stagingTarget={dropTarget("index")}
      commitForm={context.canWrite && <form className="git-commit-form" onSubmit={commit}>
        <div className="git-commit-composer">
          <textarea ref={composer} aria-label="提交说明" required rows={2} maxLength={10000} value={message}
            onChange={e => setMessage(e.target.value)} placeholder="填写提交说明…" />
          <div className="git-commit-meta">
            {repo.branch && <span className="git-commit-branch" title={repo.branch}><GitBranch size={13} aria-hidden="true" /><span>{repo.branch}</span></span>}
            <ToolIconButton className="git-icon git-quiet git-draft-button" aria-label={generatingDraft ? "正在生成提交说明" : "Agent 生成提交说明"}
              tooltip={generateDraft ? "Agent 生成提交说明" : "打开 Agent 会话后可生成提交说明"}
              disabled={!generateDraft || generatingDraft || busy || !all.index.length} onClick={generateDraft}>
              {generatingDraft ? <LoaderCircle size={15} className="git-toolbar-spinner" aria-hidden="true" /> : <WandSparkles size={15} aria-hidden="true" />}
            </ToolIconButton>
          </div>
          <button type="submit" className="git-primary" disabled={busy || !message.trim() || !all.index.length || repo.files.some(file => file.conflict)}>提交已暂存文件</button>
        </div>
      </form>}>
      <div className="git-staging">
        <FileGroup files={index} section="index" {...groups} />
      </div>
    </BranchLane>
    <SplitHandle label="调整分支和文件差异列宽" minimumLeft={205} minimumRight={240} />
    <section className="git-card git-inspect" aria-label={commitSelection ? "提交差异" : "文件差异"} ref={preview} tabIndex={-1}>
      <header className="git-card-title">
        <div className="git-inspector-title">
          {commitSelection && <ToolIconButton className="git-quiet git-icon" tooltip="返回文件差异" onClick={() => setCommitSelection(null)}>
            <ArrowLeft size={14} aria-hidden="true" />
          </ToolIconButton>}
          <h2>{commitSelection ? "提交差异" : "文件差异"}</h2>
        </div>
        {commitSelection ? <code>{shortHash(commitSelection.sha)}</code> : file && <span>{section === "index" ? "已暂存" : "工作区"}</span>}
      </header>
      {commitSelection ? <>
        <div className="git-inspector-summary" title={commitSelection.subject}>{commitSelection.subject}</div>
        <FileChanges key={commitSelection.sha} read={read} action="commitDiff" args={{ target: commitSelection.sha }} revision={revision} />
      </> : file ? <>
        <DiffHeader key={"header:" + section + ":" + file.path} read={read} action="diff" args={{ path: file.path, previous: file.previous, section }} />
        <Loading result={diff} />
        {diff.value && <Patch key={"patch:" + section + ":" + file.path} value={diff.value.patch} truncated={diff.value.truncated} compact />}
    </> : <div className="git-pane-empty">
      {repo.files.length ? <FileDiff size={20} aria-hidden="true" /> : <Check size={20} aria-hidden="true" />}
      <p>{repo.files.length ? "选择文件查看差异" : "工作区干净"}</p>
    </div>}
    </section>
  </div>;
}

function BranchLane({ repo, refs, read, revision, busy, canWrite, operate, onCreate, onCompare, onNavigate, onReview, selected, onInspect, stagingTarget, commitForm, children, compact, expanded, onToggle, onPrepare, stagedCount }) {
  const [choice, setChoice] = useState("");
  const [recordsOpen, setRecordsOpen] = useState(false);
  const locals = (refs ?? []).filter(ref => ref.ref.startsWith("refs/heads/"));
  const current = locals.find(ref => ref.ref === "refs/heads/" + repo.branch);
  const branch = locals.find(ref => ref.ref === choice) ?? current;
  const isCurrent = !branch || branch === current;
  const upstream = isCurrent ? repo.upstream : branch.upstream;
  const target = branch?.sha || repo.head;
  const log = useRead(read, recordsOpen && target ? "graph" : "", { target, base: upstream || undefined, limit: 20 }, revision);
  const label = branch?.name || repo.branch || "分离的 HEAD";
  return <section className="git-card git-branch-lane" aria-label="暂存与提交" {...stagingTarget}>
    <header className="git-card-title">
      {compact ? <button type="button" className="git-commit-toggle" aria-expanded={expanded} aria-controls="git-commit-panel" onClick={onToggle}>
        <ChevronDown size={14} aria-hidden="true"/><span>暂存与提交</span><span className="git-staged-count">{stagedCount}</span>
      </button> : <h2>暂存与提交 <span className="git-staged-count">{stagedCount}</span></h2>}
      {canWrite && <button type="button" className="git-quiet git-prepare-commit" aria-label="准备提交" onClick={onPrepare}>提交<ChevronDown size={13} aria-hidden="true"/></button>}
    </header>
    <div id="git-commit-panel" className="git-branch-lane-body" hidden={compact && !expanded} data-drop-target={stagingTarget["data-drop-target"]}>
      <div className="git-stage-scroll git-pane-scroll" role="region" aria-label="暂存文件列表" tabIndex={0}>{children}</div>
      <details className="git-branch-info" open={recordsOpen} onToggle={event => setRecordsOpen(event.currentTarget.open)}>
        <summary><ChevronDown size={13} aria-hidden="true"/><span>分支记录</span><span>{label}</span></summary>
      <div className="git-branch-timeline git-branch-overview">
        <div className="git-branch-timeline-header">
          <div className="git-lane-identity">
            <span className="git-lane-symbol"><GitBranch size={16} aria-hidden="true" /></span>
            <div><strong title={label}>{label}</strong><small title={upstream || undefined}>{upstream || "无上游分支"}</small></div>
          </div>
          {isCurrent && repo.branch && <span className="git-lane-current">当前</span>}
        </div>
        <div className="git-lane-actions">
          {!isCurrent && canWrite && <button type="button" disabled={busy} onClick={() => operate("switch", { branch: branch.ref.slice("refs/heads/".length) }).then(ok => { if (ok) setChoice(""); })}>切换分支</button>}
          {(upstream || !isCurrent) && <button type="button" title="比较分支" onClick={() => onCompare(upstream || "HEAD", branch?.ref ?? "HEAD")}><ArrowRightLeft size={14} aria-hidden="true" />比较</button>}
          {isCurrent && repo.branch && onReview && <button type="button" title="查看当前分支的合并请求" onClick={() => onReview(repo.branch)}><GitPullRequest size={14} aria-hidden="true" />合并请求</button>}
        </div>
      </div>
      <div className="git-branch-scroll git-pane-scroll" role="region" aria-label="分支提交" tabIndex={0}>
        <div className="git-branch-timeline">
          <div className="git-lane-log-title">{upstream ? "待推送提交" : "最近提交"}{log.value && <span>{log.value.commits.length}{log.value.hasMore ? "+" : ""}</span>}</div>
          <Loading result={log} />
          {log.value?.commits.length === 0 && <p className="git-lane-empty">已与上游同步</p>}
          {!target && <p className="git-lane-empty">提交后将在此显示记录</p>}
          {log.value?.commits.map(commit => <button key={commit.sha} type="button" className="git-lane-commit" aria-pressed={selected === commit.sha} onClick={() => onInspect(commit)}>
            <i aria-hidden="true" /><span title={commit.subject}>{commit.subject || "无提交说明"}</span><code>{shortHash(commit.sha)}</code>
          </button>)}
        </div>
        {locals.length > 1 && <div className="git-lane-branches">
          <h3>本地分支</h3>
          {locals.map(ref => <button key={ref.ref} type="button" aria-pressed={ref === branch} onClick={() => setChoice(ref.ref)}>
            <GitBranch size={14} aria-hidden="true" /><span title={ref.name}>{ref.name}</span>{ref === current && <Check size={13} aria-label="当前" />}
          </button>)}
        </div>}
      </div>
      <button type="button" className="git-quiet git-lane-graph" onClick={() => onNavigate("graph")}><GitGraph size={15} aria-hidden="true" />打开提交图</button>
      </details>
      {commitForm}
    </div>
  </section>;
}

export function Branches({ repo, context, read, revision, busy, operate, confirm, onCompare }) {
  const refs = useRead(read, "refs", {}, revision);
  const stashes = useRead(read, "stashes", {}, revision);
  const [branch, setBranch] = useState("");
  const [stash, setStash] = useState("");
  const locals = refs.value?.filter(ref => ref.ref.startsWith("refs/heads/")) ?? [];
  const other = refs.value?.filter(ref => !ref.ref.startsWith("refs/heads/")) ?? [];
  return <div className="git-split git-branches">
    <section className="git-card" aria-label="分支与标签">
      <header className="git-card-title"><h2>分支与标签</h2></header>
      {context.canWrite && <form className="git-inline-form" onSubmit={async event => {
        event.preventDefault();
        if (await operate("branchCreate", { branch: branch.trim() })) setBranch("");
      }}>
        <label>新分支<input required value={branch} onChange={e => setBranch(e.target.value)} placeholder="例如 feature/search" /></label>
        <button type="submit" className="git-primary" disabled={busy || !repo.head || !branch.trim()}>创建分支</button>
      </form>}
      <div className="git-pane-scroll" role="region" aria-label="引用列表" tabIndex={0}>
      <Loading result={refs} />
      {refs.value && <><div className="git-group-heading"><h3>本地分支</h3></div>
        {!locals.length && <p className="git-empty">暂无分支提交</p>}
        {locals.map(ref => <div className="git-ref-row" key={ref.ref}>
          <GitBranch size={16} aria-hidden="true" /><span title={ref.name}>{ref.name}</span>
          {ref.name === repo.branch ? <small>当前</small> : <div className="git-actions">
            {repo.head && <ToolIconButton className="git-quiet git-branch-compare" tooltip={"与当前分支比较 " + ref.name}
              onClick={() => onCompare("HEAD", ref.ref)}><ArrowRightLeft size={14} aria-hidden="true" /></ToolIconButton>}
            {context.canWrite && <>
              <button type="button" disabled={busy} onClick={() => operate("switch", { branch: ref.name })}>切换</button>
              {repo.branch && <button type="button" disabled={busy} onClick={() => confirm("快进合并", ref.name + " → " + repo.branch, () => operate("merge", { target: ref.ref }))}>合并</button>}
              <button type="button" className="git-quiet" disabled={busy} onClick={() => confirm("删除已合并分支", ref.name, () => operate("branchDelete", { branch: ref.name }))}>删除</button>
            </>}
          </div>}
        </div>)}
        {other.length > 0 && <div className="git-group-heading"><h3>远程分支与标签</h3></div>}
        {other.map(ref => <div className="git-ref-row" key={ref.ref}><GitBranch size={16} aria-hidden="true" /><span title={ref.ref}>{ref.name}</span><code>{shortHash(ref.sha)}</code></div>)}
      </>}
      </div>
    </section>
    <SplitHandle label="调整分支与 Stash 列宽" />
    <section className="git-card" aria-label="Stash">
      <header className="git-card-title"><h2>Stash</h2></header>
      {context.canWrite && <form className="git-inline-form" onSubmit={async event => {
        event.preventDefault();
        if (await operate("stashSave", stash.trim() ? { message: stash.trim() } : {})) setStash("");
      }}>
        <label>搁置说明<input value={stash} onChange={e => setStash(e.target.value)} placeholder="可选" /></label>
        <button type="submit" disabled={busy || !repo.head || !repo.files.length}>搁置变更</button>
      </form>}
      <div className="git-pane-scroll" role="region" aria-label="搁置列表" tabIndex={0}>
      <Loading result={stashes} />
      {stashes.value?.length === 0 && <p className="git-empty">没有搁置记录</p>}
      {stashes.value?.map(entry => <div className="git-stash-row" key={entry.ref}>
        <code>{entry.ref}</code><span>{entry.subject}</span>
        {context.canWrite && <div className="git-actions">
          <button type="button" disabled={busy} onClick={() => operate("stashApply", { sha: entry.sha })}>应用</button>
          <button type="button" className="git-quiet" disabled={busy} onClick={() => confirm("删除 Stash", entry.subject, () => operate("stashDrop", { sha: entry.sha }))}>删除</button>
        </div>}
      </div>)}
      </div>
    </section>
  </div>;
}
