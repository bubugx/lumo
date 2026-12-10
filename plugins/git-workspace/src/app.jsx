import { useCallback, useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import {
  ArrowDown, ArrowUp, ArrowRightLeft, CloudDownload, Download, FolderGit2, FolderOpen, GitBranch, GitGraph, GitPullRequest, Upload,
  History as HistoryIcon, LoaderCircle, RefreshCw, SquarePen,
} from "lucide-react";
import { invoke, errorText, hostedRemote, shortHash } from "./git.js";
import { Worktree, Branches } from "./worktree.jsx";
import { Compare, Graph, History } from "./resources.jsx";
import { Hosting } from "./Hosting";
import { Modal } from "./Modal";
import { Select } from "@lumo/ui/select";
import { Tooltip, ToolIconButton } from "@lumo/ui/tooltip";
import { message as showMessage } from "@lumo/ui/dom";
import { useRead } from "./resources.jsx";

const navigation = [
  ["worktree", "工作区", SquarePen], ["graph", "提交图", GitGraph], ["compare", "比较", ArrowRightLeft],
  ["branches", "分支与 Stash", GitBranch], ["hosting", "托管", GitPullRequest], ["history", "Agent 历史", HistoryIcon],
];
const remoteLabels = { fetch: "获取远端更新", pull: "拉取上游分支", push: "推送当前分支" };

function App() {
  const [context, setContext] = useState(null);
  const [commitDrafts, setCommitDrafts] = useState({});
  const [error, setError] = useState("");
  const [pendingAction, setPendingAction] = useState("");
  const [detecting, setDetecting] = useState(true);
  const [changingScope, setChangingScope] = useState(false);
  const dismissFeedback = useRef(null);
  const [revision, refreshView] = useState(0);
  const generation = useRef(0);
  const contextRequest = useRef(null);
  const contextEpoch = useRef(0);
  const inFlight = useRef(false);
  const hasContext = useRef(false);
  const scopePending = useRef(false);
  const refresh = useCallback(async (silent = false, force = false) => {
    if (contextRequest.current !== null && silent && !scopePending.current) return;
    const request = ++generation.current;
    contextRequest.current = request;
    if (!silent || !hasContext.current || scopePending.current) setDetecting(true);
    try {
      const next = await invoke("context", { refresh: force });
      if (request !== generation.current) return;
      hasContext.current = true;
      scopePending.current = false;
      setChangingScope(false);
      setContext(next);
      setError("");
      refreshView(value => value + 1);
    } catch (error) {
      if (request === generation.current && (!silent || !hasContext.current || scopePending.current)) {
        setError(errorText(error));
      }
    } finally {
      if (contextRequest.current === request) {
        contextRequest.current = null;
        setDetecting(false);
      }
    }
  }, []);
  useEffect(() => {
    let visible = true;
    void refresh();
    const unsubscribe = window.lumo.on?.("context.changed", detail => {
      if (!detail?.scopeChanged) return;
      ++contextEpoch.current;
      scopePending.current = true;
      setChangingScope(true);
      dismissFeedback.current?.();
      if (visible) void refresh(true);
      else ++generation.current;
    });
    const focus = () => {
      if (visible && !inFlight.current && contextRequest.current === null && document.visibilityState !== "hidden")
        void refresh(true);
    };
    const visibility = window.lumo.on?.("surface.changed", detail => {
      if (typeof detail?.visible !== "boolean" || visible === detail.visible) return;
      visible = detail.visible;
      if (!visible) return;
      if (scopePending.current) void refresh(true);
      else focus();
    });
    window.addEventListener("focus", focus);
    const timer = setInterval(focus, 30000);
    return () => {
      ++generation.current;
      ++contextEpoch.current;
      unsubscribe?.();
      visibility?.();
      window.removeEventListener("focus", focus);
      clearInterval(timer);
      dismissFeedback.current?.();
    };
  }, [refresh]);

  async function run(action, args = {}, { quiet = false } = {}) {
    if (inFlight.current || scopePending.current) return false;
    inFlight.current = true;
    setPendingAction(action === "write" ? args.operation : action);
    dismissFeedback.current?.();
    const epoch = contextEpoch.current;
    try {
      const result = await invoke(action, { ...args, expectedSession: context?.sessionId ?? "" });
      if (epoch === contextEpoch.current) {
        if (action === "write" && !quiet) {
          dismissFeedback.current = showMessage(result.message || "Git 操作已完成", "success", { container: document.body });
        }
        await refresh();
      }
      return true;
    } catch (error) {
      if (epoch === contextEpoch.current) {
        const label = remoteLabels[args.operation];
        dismissFeedback.current = showMessage(label ? label + "失败 · " + errorText(error) : errorText(error), "error", { duration: 0 });
        await refresh();
      }
      return false;
    } finally {
      inFlight.current = false;
      setPendingAction("");
    }
  }

  const repository = context?.repository;
  return <main className="git-app">
    {error && <p className="git-error" role="alert">{error}</p>}
    {context && !changingScope ? <Workspace key={JSON.stringify([context.sessionId, repository?.id, context.configuredPath])}
      context={context} pendingAction={pendingAction} changingScope={changingScope} detecting={detecting} run={run} refresh={() => refresh(false, true)} revision={revision}
      commitDrafts={commitDrafts} setCommitDrafts={setCommitDrafts} /> :
      <section className="git-discover" aria-busy={detecting}>
        {detecting ? <div className="git-detect-status" role="status">
          <LoaderCircle size={24} className="git-toolbar-spinner" aria-hidden="true" />
          <h2>正在检测项目仓库</h2>
          <p>正在查找可用的 Git 仓库并读取变更。</p>
        </div> : <button type="button" onClick={() => refresh(false, true)}>重新检测</button>}
      </section>}
  </main>;
}

function Workspace({ context, pendingAction, changingScope, detecting, run, refresh, revision, commitDrafts, setCommitDrafts }) {
  const repo = context.repository;
  const busy = !!pendingAction || changingScope;
  const remotePending = remoteLabels[pendingAction];
  const [page, setPage] = useState("worktree");
  const [compare, setCompare] = useState(null);
  const [reviewBranch, setReviewBranch] = useState("");
  const [dialog, setDialog] = useState(null);
  const [picker, setPicker] = useState(false);
  const [remote, setRemote] = useState("");
  const [createBranch, setCreateBranch] = useState(false);
  const [generatingDraft, setGeneratingDraft] = useState(false);
  const latestVersion = useRef(repo?.version);
  latestVersion.current = repo?.version;
  const draftKey = JSON.stringify([context.sessionId, repo?.id, repo?.branch ?? repo?.head]);
  const content = useRef(null);
  const origin = repo?.remotes.find(item => item.name === "origin")?.name ?? repo?.remotes[0]?.name ?? "";
  const selectedRemote = repo?.remotes.some(item => item.name === remote) ? remote : origin;
  const sessionId = context.sessionId ?? "";
  const read = useCallback((method, args) => invoke(method, { ...args, repositoryId: repo?.id, expectedSession: sessionId }), [repo?.id, sessionId]);
  const operate = (operation, args = {}, feedback) => run("write", {
    ...args, operation, commandId: crypto.randomUUID(), repositoryId: repo.id,
    expectedHead: repo.head, expectedBranch: repo.branch, expectedVersion: repo.version,
  }, feedback);
  async function generateDraft() {
    const version = repo.version;
    const previous = commitDrafts[draftKey] ?? "";
    setGeneratingDraft(true);
    try {
      const result = await read("commitDraft", { expectedVersion: version });
      if (latestVersion.current !== version) {
        showMessage("暂存区已变化，请重新生成提交说明", "warning");
        return;
      }
      setCommitDrafts(drafts => (drafts[draftKey] ?? "") === previous
        ? { ...drafts, [draftKey]: result.message } : drafts);
    } catch (error) {
      showMessage(errorText(error), "error");
    } finally {
      setGeneratingDraft(false);
    }
  }
  function navigate(next) {
    setPage(next);
    if (next !== "hosting") setReviewBranch("");
    content.current?.scrollTo(0, 0);
  }
  const onCompare = (base, target) => {
    setCompare({ base, target });
    navigate("compare");
  };
  const confirm = (title, summary, action, destructiveLabel) => setDialog({ title, summary, action, destructiveLabel });
  const refs = useRead(read, repo ? "refs" : "", {}, revision);
  const currentBranch = "local:" + (repo?.branch ?? "");
  const branchOptions = (refs.value ?? []).filter(entry => entry.ref.startsWith("refs/heads/"))
    .map(entry => {
      const branch = entry.ref.slice("refs/heads/".length);
      return { value: "local:" + branch, label: branch, group: "本地分支" };
    });
  if (repo && !branchOptions.some(entry => entry.value === currentBranch)) {
    branchOptions.unshift({ value: currentBranch, label: repo.branch || "分离的 HEAD", group: "本地分支" });
  }
  if (repo?.head) branchOptions.push({ value: "create", label: "新建分支…", group: "操作" });
  function bind(projectId) {
    setPicker(false);
    return run("bind", projectId ? { projectId } : {});
  }
  return <>
    <div className="git-chrome">
    <header className="git-header">
      <div className="git-heading">
        <div className="git-mark"><FolderGit2 size={18} strokeWidth={1.6} aria-hidden="true" /></div>
        <div className="git-repo-name">
          {context.repositories?.length > 1 ? <Select label="当前仓库" className="git-repository-select"
            options={context.repositories.map(item => ({ value: item.id, label: item.label || item.name }))}
            value={repo?.id ?? ""} disabled={busy || generatingDraft}
            onValueChange={repositoryId => { void run("selectRepository", { repositoryId }); }} />
            : <h1>{repo?.name ?? "Git 仓库"}</h1>}
        </div>
      </div>
    {repo && <div className="git-summary">
      <span className="git-branch">
        <GitBranch size={15} aria-hidden="true" />
        {context.canWrite ? <Select className="git-branch-select" classes={{ menu: "git-branch-menu", option: "git-branch-option" }} label="当前分支" value={currentBranch}
          options={branchOptions} disabled={busy} onValueChange={value => {
            if (value === "create") setCreateBranch(true);
            else void operate("switch", { branch: value.slice("local:".length) });
          }} /> : repo.branch || "分离的 HEAD"}
      </span>
      <code title={repo.head || undefined}>{shortHash(repo.head)}</code>
      {(context.source === "manual" || repo.worktree) && <span className="git-summary-source">
        {context.source === "manual" ? (repo.worktree ? "手动绑定 · Worktree" : "手动绑定") : "Worktree"}
      </span>}
      {repo.upstream && <span className="git-upstream" data-synced={!repo.ahead && !repo.behind || undefined}><Tooltip label={repo.upstream}><span>{repo.upstream}</span></Tooltip><span title="领先提交"><ArrowUp size={14} aria-hidden="true" />{repo.ahead}</span><span title="落后提交"><ArrowDown size={14} aria-hidden="true" />{repo.behind}</span></span>}
      {remotePending && <span className="git-remote-progress" role="status">正在{remotePending}…</span>}
    </div>}
      <div className="git-header-actions">
        {repo && context.canWrite && <>
          {repo.remotes.length > 1 && <Select label="远程仓库" className="git-remote-select"
            value={selectedRemote} disabled={busy} options={repo.remotes.map(item => ({ value: item.name, label: item.name }))}
            onValueChange={setRemote} />}
          <ToolIconButton className="git-toolbar-action" tooltip="获取" disabled={busy || !selectedRemote} onClick={() => operate("fetch", { remote: selectedRemote })}>
            {pendingAction === "fetch" ? <LoaderCircle className="git-toolbar-spinner" size={15} aria-hidden="true" /> : <CloudDownload size={15} aria-hidden="true" />}<span>获取</span>
          </ToolIconButton>
          <ToolIconButton className="git-toolbar-action" tooltip="拉取" disabled={busy || !repo.upstream} onClick={() => operate("pull")}>
            {pendingAction === "pull" ? <LoaderCircle className="git-toolbar-spinner" size={15} aria-hidden="true" /> : <Download size={15} aria-hidden="true" />}<span>拉取</span>
          </ToolIconButton>
          <ToolIconButton className="git-toolbar-action" tooltip="推送" disabled={busy || !repo.head || !repo.branch || (!repo.upstream && !selectedRemote)}
            onClick={() => confirm("推送当前分支", repo.branch + " → " + (repo.upstream || selectedRemote + "/" + repo.branch),
              () => operate("push", repo.upstream ? {} : { remote: selectedRemote }))}>
            {pendingAction === "push" ? <LoaderCircle className="git-toolbar-spinner" size={15} aria-hidden="true" /> : <Upload size={15} aria-hidden="true" />}<span>推送</span>
          </ToolIconButton>
        </>}
        <ToolIconButton className="git-icon git-quiet" aria-label={detecting ? "正在刷新 Git" : "刷新 Git"} tooltip="刷新 Git" disabled={detecting} onClick={refresh}><RefreshCw className={detecting ? "git-toolbar-spinner" : ""} size={16} aria-hidden="true" /></ToolIconButton>
        {context.canWrite && <ToolIconButton className="git-toolbar-action" tooltip="选择仓库" onClick={() => setPicker(true)}><FolderOpen size={16} aria-hidden="true" /><span>选择仓库</span></ToolIconButton>}
      </div>
    </header>

    </div>
    <div className="git-shell">
    <nav className="git-navigation" aria-label="代码托管视图">
      {navigation.filter(([id]) => repo || id === "hosting").map(([id, label, Icon]) => (
        <Tooltip key={id} label={label} side="right"><button type="button" aria-current={(repo ? page : "hosting") === id ? "page" : undefined}
          aria-label={label} onClick={() => { setReviewBranch(""); navigate(id); }}><Icon size={16} strokeWidth={1.75} aria-hidden="true" /><span>{label}</span></button></Tooltip>
      ))}
    </nav>
    <div className="git-content" ref={content} role="region" aria-label="Git 内容" tabIndex={0}>
    {!repo && <section className="git-discover">
      <FolderOpen size={24} aria-hidden="true" />
      <h2>未检测到本地 Git 仓库</h2>
      <p>打开含 Git 的 Lumo 项目，或选择本机仓库目录。</p>
      {context.canWrite && <button type="button" className="git-primary" disabled={busy} onClick={() => setPicker(true)}>选择目录</button>}
    </section>}
      {repo && page === "worktree" && <Worktree context={context} repo={repo} read={read} revision={revision} busy={busy} operate={operate}
        refs={refs.value} onCreate={() => setCreateBranch(true)} onCompare={onCompare} onNavigate={navigate} confirm={confirm}
        onReview={hostedRemote(repo.remotes) ? branch => { setReviewBranch(branch); navigate("hosting"); } : undefined}
        generateDraft={context.sessionId ? generateDraft : undefined} generatingDraft={generatingDraft}
        message={commitDrafts[draftKey] ?? ""} setMessage={value => setCommitDrafts(previous => ({ ...previous, [draftKey]: value }))} />}
      {repo && page === "graph" && <Graph read={read} revision={revision} onCompare={onCompare} />}
      {repo && page === "compare" && <Compare key={JSON.stringify(compare)} initial={compare} repo={repo} read={read} revision={revision} />}
      {repo && page === "branches" && <Branches repo={repo} context={context} read={read} revision={revision} busy={busy} operate={operate} confirm={confirm} onCompare={onCompare} />}
      {repo && page === "history" && <History read={read} revision={revision} context={context} onCompare={onCompare} run={(name, args) => run(name, { ...args, repositoryId: repo.id })} />}
      {(!repo || page === "hosting") && <Hosting key={reviewBranch} sessionId={sessionId} remote={hostedRemote(repo?.remotes)} sourceBranch={reviewBranch} />}
    </div>
    </div>
    {createBranch && <BranchDialog repo={repo} refs={refs.value ?? []} busy={busy}
      close={() => setCreateBranch(false)} operate={operate} />}
    {picker && <Modal title="选择仓库" onClose={() => setPicker(false)}>
      {!!context.projects?.length && <div className="git-picker">
        {context.projects.map(project => <button type="button" key={project.id} disabled={busy} onClick={() => bind(project.id)}>
          <FolderOpen size={16} aria-hidden="true" />{project.name || project.id}
        </button>)}
      </div>}
      <footer>
        {context.source === "manual" && <button type="button" className="git-quiet" disabled={busy} onClick={() => { setPicker(false); void run("unbind"); }}>恢复自动识别</button>}
        <button type="button" disabled={busy} onClick={() => bind()}><FolderOpen size={16} aria-hidden="true" />浏览本机目录</button>
      </footer>
    </Modal>}
    {dialog && <Modal title={dialog.title} onClose={() => setDialog(null)}>
      <p>{dialog.summary}</p>
      <footer><button type="button" autoFocus onClick={() => setDialog(null)}>取消</button>
        <button className={dialog.destructiveLabel ? "git-danger" : "git-primary"} type="button" disabled={busy}
          onClick={() => { setDialog(null); void dialog.action(); }}>{dialog.destructiveLabel || "确认"}</button></footer>
    </Modal>}
  </>;
}

function BranchDialog({ repo, refs, busy, close, operate }) {
  const [branch, setBranch] = useState("");
  const [start, setStart] = useState("HEAD");
  const [checkout, setCheckout] = useState(true);
  const options = [{ value: "HEAD", label: repo.branch ? repo.branch + "（当前）" : "HEAD" },
    ...refs.filter(ref => !ref.ref.endsWith("/HEAD")).map(ref => ({ value: ref.ref, label: ref.name }))];
  return <Modal title="新建分支" onClose={close}>
    <form className="git-branch-form" onSubmit={async event => {
      event.preventDefault();
      if (await operate("branchCreate", { branch: branch.trim(), start, checkout })) close();
    }}>
      <label>分支名称<input autoFocus required value={branch} onChange={event => setBranch(event.target.value)} placeholder="例如 feature/search" /></label>
      <div><span>起始引用</span><Select label="起始引用" value={start} options={options} onValueChange={setStart} /></div>
      <label className="git-check"><input type="checkbox" checked={checkout} onChange={event => setCheckout(event.target.checked)} />创建后切换到新分支</label>
      <footer>
        <button type="button" onClick={close}>取消</button>
        <button type="submit" className="git-primary" disabled={busy || !branch.trim()}>创建分支</button>
      </footer>
    </form>
  </Modal>;
}

const root = document.getElementById("root");
if (root) {
  document.documentElement.lang = "zh-Hans";
  createRoot(root).render(<App />);
}
