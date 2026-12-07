import { useCallback, useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import {
  ArrowDown, ArrowUp, ArrowRightLeft, CloudDownload, Download, FolderGit2, FolderOpen, GitBranch, GitGraph, GitPullRequest, Upload,
  History as HistoryIcon, RefreshCw, SquarePen,
} from "lucide-react";
import { invoke, errorText, hostedRemote, shortHash } from "./git.js";
import { Worktree, Branches } from "./worktree.jsx";
import { Compare, Graph, History } from "./resources.jsx";
import { Hosting } from "./Hosting";
import { Modal } from "./Modal";
import { Select } from "@lumo/ui/select";
import { useRead } from "./resources.jsx";

const navigation = [
  ["worktree", "工作区", SquarePen], ["graph", "提交图", GitGraph], ["compare", "比较", ArrowRightLeft],
  ["branches", "分支与 Stash", GitBranch], ["hosting", "托管", GitPullRequest], ["history", "Agent 历史", HistoryIcon],
];

function App() {
  const [context, setContext] = useState(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState("");
  const [notice, setNotice] = useState("");
  const [revision, refreshView] = useState(0);
  const generation = useRef(0);
  const inFlight = useRef(false);
  const refresh = useCallback(async (reset = false, reload = true) => {
    const request = ++generation.current;
    if (reset) {
      setContext(null);
      setActionError("");
      setNotice("");
    }
    try {
      const next = await invoke("context");
      if (request !== generation.current) return;
      setContext(next);
      setError("");
      if (reload) refreshView(value => value + 1);
    } catch (error) {
      if (request === generation.current) setError(errorText(error));
    }
  }, []);
  useEffect(() => {
    void refresh();
    const unsubscribe = window.lumo.on?.("context.changed", () => { void refresh(true); });
    const focus = () => { if (!inFlight.current && document.visibilityState !== "hidden") void refresh(false, false); };
    window.addEventListener("focus", focus);
    const timer = setInterval(focus, 15000);
    return () => {
      ++generation.current;
      unsubscribe?.();
      window.removeEventListener("focus", focus);
      clearInterval(timer);
    };
  }, [refresh]);

  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => setNotice(""), 4500);
    return () => clearTimeout(timer);
  }, [notice]);

  async function run(action, args = {}) {
    if (inFlight.current) return false;
    inFlight.current = true;
    setBusy(true);
    setNotice("");
    setActionError("");
    const epoch = generation.current;
    try {
      const result = await invoke(action, { ...args, expectedSession: context?.sessionId ?? "" });
      if (epoch === generation.current) {
        if (action === "write") setNotice(result.message || "Git 操作已完成");
        await refresh();
      }
      return true;
    } catch (error) {
      if (epoch === generation.current) {
        setActionError(errorText(error));
        await refresh();
      }
      return false;
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }

  const repository = context?.repository;
  return <main className="git-app">
    {error && <p className="git-error" role="alert">{error}</p>}
    {actionError && <p className="git-error" role="alert">{actionError}</p>}
    {notice && <p className="git-notice" role="status">{notice}</p>}
    {context ? <Workspace key={JSON.stringify([context.sessionId, repository?.id, context.configuredPath])}
      context={context} busy={busy} run={run} refresh={() => refresh()} revision={revision} /> :
      <div className="git-discover">
        {error ? <button type="button" onClick={() => refresh()}>重新检测</button> : <p role="status">正在检测项目仓库…</p>}
      </div>}
  </main>;
}

function Workspace({ context, busy, run, refresh, revision }) {
  const repo = context.repository;
  const [page, setPage] = useState("worktree");
  const [compare, setCompare] = useState(null);
  const [dialog, setDialog] = useState(null);
  const [picker, setPicker] = useState(false);
  const [remote, setRemote] = useState("");
  const [createBranch, setCreateBranch] = useState(false);
  const content = useRef(null);
  const origin = repo?.remotes.find(item => item.name === "origin")?.name ?? repo?.remotes[0]?.name ?? "";
  const selectedRemote = repo?.remotes.some(item => item.name === remote) ? remote : origin;
  const sessionId = context.sessionId ?? "";
  const read = useCallback((method, args) => invoke(method, { ...args, repositoryId: repo?.id, expectedSession: sessionId }), [repo?.id, sessionId]);
  const operate = (operation, args = {}) => run("write", {
    ...args, operation, commandId: crypto.randomUUID(), repositoryId: repo.id,
    expectedHead: repo.head, expectedBranch: repo.branch, expectedVersion: repo.version,
  });
  const onCompare = (base, target) => {
    setCompare({ base, target });
    setPage("compare");
  };
  const confirm = (title, summary, action) => setDialog({ title, summary, action });
  const refs = useRead(read, repo && context.canWrite ? "refs" : "", {}, revision);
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
          <h1>{repo?.name ?? "Git 仓库"}</h1>
          {(repo?.root || context.configuredPath) && <div className="git-repo-path" title={repo?.root || context.configuredPath}>{repo?.root || context.configuredPath}</div>}
        </div>
      </div>
      <div className="git-header-actions">
        {repo && context.canWrite && <>
          {repo.remotes.length > 1 && <Select label="远程仓库" className="git-remote-select"
            value={selectedRemote} disabled={busy} options={repo.remotes.map(item => ({ value: item.name, label: item.name }))}
            onValueChange={setRemote} />}
          <button type="button" className="git-toolbar-action" aria-label="获取" title="获取" disabled={busy || !selectedRemote} onClick={() => operate("fetch", { remote: selectedRemote })}>
            <CloudDownload size={15} aria-hidden="true" /><span>获取</span>
          </button>
          <button type="button" className="git-toolbar-action" aria-label="拉取" title="拉取" disabled={busy || !repo.upstream} onClick={() => operate("pull")}>
            <Download size={15} aria-hidden="true" /><span>拉取</span>
          </button>
          <button type="button" className="git-toolbar-action" aria-label="推送" title="推送" disabled={busy || !repo.head || !repo.branch || (!repo.upstream && !selectedRemote)}
            onClick={() => confirm("推送当前分支", repo.branch + " → " + (repo.upstream || selectedRemote + "/" + repo.branch),
              () => operate("push", repo.upstream ? {} : { remote: selectedRemote }))}>
            <Upload size={15} aria-hidden="true" /><span>推送</span>
          </button>
        </>}
        <button type="button" className="git-icon git-quiet" aria-label="刷新 Git" title="刷新 Git" disabled={busy} onClick={refresh}><RefreshCw size={16} aria-hidden="true" /></button>
        {context.canWrite && <button type="button" className="git-toolbar-action" aria-label="选择仓库" title="选择仓库" disabled={busy} onClick={() => setPicker(true)}><FolderOpen size={16} aria-hidden="true" /><span>选择仓库</span></button>}
      </div>
    </header>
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
      {repo.upstream && <span className="git-upstream"><span>{repo.upstream}</span><span title="领先提交"><ArrowUp size={14} aria-hidden="true" />{repo.ahead}</span><span title="落后提交"><ArrowDown size={14} aria-hidden="true" />{repo.behind}</span></span>}
    </div>}
    <nav className="git-navigation" aria-label="代码托管视图">
      {navigation.filter(([id]) => repo || id === "hosting").map(([id, label, Icon]) => (
        <button type="button" key={id} aria-current={(repo ? page : "hosting") === id ? "page" : undefined}
          onClick={() => { setPage(id); content.current?.scrollTo(0, 0); }}><Icon size={15} strokeWidth={1.75} aria-hidden="true" /><span>{label}</span></button>
      ))}
    </nav>
    </div>
    <div className="git-content" ref={content} role="region" aria-label="Git 内容" tabIndex={0}>
    {!repo && <section className="git-discover">
      <FolderOpen size={24} aria-hidden="true" />
      <h2>未检测到本地 Git 仓库</h2>
      <p>打开含 Git 的 Lumo 项目，或选择本机仓库目录。</p>
      {context.canWrite && <button type="button" className="git-primary" disabled={busy} onClick={() => setPicker(true)}>选择目录</button>}
    </section>}
      {repo && page === "worktree" && <Worktree context={context} repo={repo} read={read} revision={revision} busy={busy} operate={operate} />}
      {repo && page === "graph" && <Graph read={read} revision={revision} onCompare={onCompare} />}
      {repo && page === "compare" && <Compare key={JSON.stringify(compare)} initial={compare} repo={repo} read={read} revision={revision} />}
      {repo && page === "branches" && <Branches repo={repo} context={context} read={read} revision={revision} busy={busy} operate={operate} confirm={confirm} />}
      {repo && page === "history" && <History read={read} revision={revision} context={context} onCompare={onCompare} run={(name, args) => run(name, { ...args, repositoryId: repo.id })} />}
      {(!repo || page === "hosting") && <Hosting sessionId={sessionId} remote={hostedRemote(repo?.remotes)} />}
    </div>
    {createBranch && <BranchDialog repo={repo} refs={refs.value ?? []} busy={busy}
      close={() => setCreateBranch(false)} operate={operate} />}
    {picker && <Modal title="选择仓库" onClose={() => setPicker(false)}>
      {!!context.projects?.length && <div className="git-picker">
        {context.projects.map(project => <button type="button" key={project.id} onClick={() => bind(project.id)}>
          <FolderOpen size={16} aria-hidden="true" />{project.name || project.id}
        </button>)}
      </div>}
      <footer>
        {context.source === "manual" && <button type="button" className="git-quiet" onClick={() => { setPicker(false); void run("unbind"); }}>恢复自动识别</button>}
        <button type="button" onClick={() => bind()}><FolderOpen size={16} aria-hidden="true" />浏览本机目录</button>
      </footer>
    </Modal>}
    {dialog && <Modal title={dialog.title} onClose={() => setDialog(null)}>
      <p>{dialog.summary}</p>
      <footer><button type="button" onClick={() => setDialog(null)}>取消</button>
        <button className="git-primary" type="button" onClick={() => { setDialog(null); void dialog.action(); }}>确认</button></footer>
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
