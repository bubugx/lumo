import {
  MessageFeedback,
  Button as UiButton,
  Input as UiInput,
  Checkbox as UiCheckbox,
  SearchInput,
} from "@lumo/ui";
import { useCallback, useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import {
  ArrowDown,
  ArrowUp,
  ArrowRightLeft,
  CloudDownload,
  Download,
  FolderGit2,
  FolderOpen,
  GitBranch,
  GitGraph,
  GitPullRequest,
  Upload,
  History as HistoryIcon,
  LoaderCircle,
  RefreshCw,
  SquarePen,
  Check,
  Ellipsis,
} from "lucide-react";
import {
  invoke,
  errorText,
  hostedRemote,
  operationFailure,
  operationSuccess,
  shortHash,
} from "./git.ts";
import { Worktree } from "./worktree.tsx";
import { Branches } from "./branches.tsx";
import { Compare, Graph, History } from "./resources.tsx";
import { Hosting } from "./Hosting";
import { Modal } from "./Modal";
import { Select } from "@lumo/ui/select";
import { ToolIconButton } from "@lumo/ui/tooltip";
import { message as showMessage } from "@lumo/ui/dom";
import { useRead } from "./resources.tsx";

const navigation: any[] = [
  ["worktree", "工作区", SquarePen],
  ["graph", "提交图", GitGraph],
  ["compare", "比较", ArrowRightLeft],
  ["branches", "分支与 Stash", GitBranch],
  ["hosting", "合并请求", GitPullRequest],
  ["history", "Agent 历史", HistoryIcon],
];
const remoteLabels: Record<string, any> = {
  fetch: "获取远端更新",
  pull: "拉取上游分支",
  push: "推送当前分支",
};

function App() {
  const [context, setContext] = useState<any>(null);
  const [commitDrafts, setCommitDrafts] = useState<any>({});
  const [error, setError] = useState("");
  const [pendingAction, setPendingAction] = useState("");
  const [updatedAt, setUpdatedAt] = useState<any>(null);
  const [detecting, setDetecting] = useState(true);
  const [changingScope, setChangingScope] = useState(false);
  const dismissFeedback = useRef<any>(null);
  const [revision, refreshView] = useState(0);
  const generation = useRef(0);
  const contextRequest = useRef<any>(null);
  const contextEpoch = useRef(0);
  const inFlight = useRef(false);
  const hasContext = useRef(false);
  const lastContext = useRef<any>(null);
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
      const changed = JSON.stringify(lastContext.current) !== JSON.stringify(next);
      lastContext.current = next;
      if (changed) setContext(next);
      setUpdatedAt(Date.now());
      setError("");
      if (changed || force) refreshView((value) => value + 1);
    } catch (error) {
      if (request === generation.current) {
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
    const unsubscribe = window.lumo.on?.("context.changed", (detail) => {
      if (!detail?.scopeChanged) return;
      ++contextEpoch.current;
      scopePending.current = true;
      setChangingScope(true);
      dismissFeedback.current?.();
      if (visible) void refresh(true);
      else ++generation.current;
    });
    const focus = () => {
      if (
        visible &&
        !inFlight.current &&
        contextRequest.current === null &&
        document.visibilityState !== "hidden"
      )
        void refresh(true);
    };
    const visibility = window.lumo.on?.("surface.changed", (detail) => {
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

  async function run(action, args: any = {}, { quiet = false }: any = {}) {
    if (inFlight.current || scopePending.current) return false;
    inFlight.current = true;
    setPendingAction(action === "write" ? args.operation : action);
    dismissFeedback.current?.();
    const epoch = contextEpoch.current;
    try {
      const result = await invoke(action, { ...args, expectedSession: context?.sessionId ?? "" });
      if (epoch === contextEpoch.current) {
        if (action === "write" && !quiet && !["stage", "unstage"].includes(args.operation)) {
          const feedback = operationSuccess(result, args.operation, args);
          dismissFeedback.current = showMessage(feedback.title, "success", {
            container: document.body,
            description: feedback.description,
            details: feedback.details,
          });
        }
        await refresh(true, action === "write");
      }
      return true;
    } catch (error) {
      if (epoch === contextEpoch.current) {
        const failure = operationFailure(error, args.operation);
        dismissFeedback.current = showMessage(failure.title, "error", {
          duration: 0,
          description: failure.description,
          details: failure.details,
        });
        await refresh(true, action === "write");
      }
      return false;
    } finally {
      inFlight.current = false;
      setPendingAction("");
    }
  }

  const repository = context?.repository;
  return (
    <main className="git-app">
      {error && (
        <div className="git-read-error" role="alert">
          <MessageFeedback>{error}</MessageFeedback>
          <span>
            {hasContext.current ? "刷新失败，保留上次读取的仓库内容。" : ""}
            {!hasContext.current && "暂时无法读取仓库，请重试。"}
          </span>
          <UiButton type="button" onClick={() => refresh(false, true)}>
            重试
          </UiButton>
        </div>
      )}
      {context && !changingScope ? (
        <Workspace
          key={JSON.stringify([context.sessionId, repository?.id, context.configuredPath])}
          context={context}
          pendingAction={pendingAction}
          changingScope={changingScope}
          detecting={detecting}
          run={run}
          refresh={() => refresh(false, true)}
          revision={revision}
          commitDrafts={commitDrafts}
          setCommitDrafts={setCommitDrafts}
          updatedAt={updatedAt}
        />
      ) : (
        <section className="git-discover" aria-busy={detecting}>
          {detecting ? (
            <div className="git-detect-status" role="status">
              <LoaderCircle size={24} className="git-toolbar-spinner" aria-hidden="true" />
              <h2>正在检测项目仓库</h2>
              <p>正在查找可用的 Git 仓库并读取变更。</p>
            </div>
          ) : (
            <UiButton type="button" onClick={() => refresh(false, true)}>
              重新检测
            </UiButton>
          )}
        </section>
      )}
    </main>
  );
}

function Workspace({
  context,
  pendingAction,
  changingScope,
  detecting,
  run,
  refresh,
  revision,
  commitDrafts,
  setCommitDrafts,
  updatedAt,
}: any) {
  const repo = context.repository;
  const busy = !!pendingAction || changingScope;
  const remotePending = remoteLabels[pendingAction];
  const [page, setPage] = useState("worktree");
  const [graphSelection, setGraphSelection] = useState<any>(null);
  const [branchSelection, setBranchSelection] = useState<any>(null);
  const [commitRequest, setCommitRequest] = useState(false);
  const [compare, setCompare] = useState<any>(null);
  const [reviewBranch, setReviewBranch] = useState("");
  const [dialog, setDialog] = useState<any>(null);
  const [picker, setPicker] = useState(false);
  const [repositoryQuery, setRepositoryQuery] = useState("");
  const [remote, setRemote] = useState("");
  const [createBranch, setCreateBranch] = useState<any>(null);
  const [generatingDraft, setGeneratingDraft] = useState(false);
  const latestVersion = useRef(repo?.version);
  latestVersion.current = repo?.version;
  const draftKey = JSON.stringify([context.sessionId, repo?.id, repo?.branch ?? repo?.head]);
  const content = useRef<any>(null);
  const origin =
    repo?.remotes.find((item) => item.name === "origin")?.name ?? repo?.remotes[0]?.name ?? "";
  const selectedRemote = repo?.remotes.some((item) => item.name === remote) ? remote : origin;
  const sessionId = context.sessionId ?? "";
  const read = useCallback(
    (method, args) =>
      invoke(method, { ...args, repositoryId: repo?.id, expectedSession: sessionId }),
    [repo?.id, sessionId],
  );
  const operate = (operation, args: any = {}, feedback?: { quiet?: boolean }) =>
    run(
      "write",
      {
        ...args,
        operation,
        commandId: crypto.randomUUID(),
        repositoryId: repo.id,
        expectedHead: repo.head,
        expectedBranch: repo.branch,
        expectedVersion: repo.version,
      },
      feedback,
    );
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
      setCommitDrafts((drafts) =>
        (drafts[draftKey] ?? "") === previous ? { ...drafts, [draftKey]: result.message } : drafts,
      );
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
  const confirm = (title, summary, action, destructiveLabel?: string) =>
    setDialog({ title, summary, action, destructiveLabel });
  const refs = useRead(read, repo ? "refs" : "", {}, revision);
  function showGraph(target = "", sha) {
    setGraphSelection({ target, sha });
    navigate("graph");
  }
  function showBranch(name) {
    const clean = name.replace(/^tag: /, "");
    const ref = (refs.value || []).find((item) => item.name === clean || item.ref === clean);
    if (!ref) {
      showMessage("该引用尚未加载，请刷新引用后重试", "warning");
      return;
    }
    setBranchSelection({
      tab: ref.ref.startsWith("refs/remotes/")
        ? "remote"
        : ref.ref.startsWith("refs/tags/")
          ? "tags"
          : "local",
      ref: ref.ref,
    });
    navigate("branches");
  }
  function review(branch) {
    setReviewBranch(branch || "");
    navigate("hosting");
  }
  function switchBranch(branch) {
    if (branch === repo.branch) return;
    if (!repo.files.length) {
      void operate("switch", { branch });
      return;
    }
    setDialog({
      title: "切换分支前保存当前工作",
      summary: `当前有 ${repo.files.length} 个未提交文件。保存为 Stash 后，从 ${repo.branch || "HEAD"} 切换到 ${branch}。Stash 可在分支管理中恢复。`,
      confirmLabel: "保存为 Stash 并切换",
      action: async () => {
        if (!(await operate("stashSave", { message: "切换前保存：" + (repo.branch || "HEAD") })))
          return;
        try {
          const latest = await read("context", { refresh: true });
          const next = latest.repository;
          if (!next || next.id !== repo.id || next.branch !== repo.branch) {
            showMessage("仓库或分支已变化，工作已保存为 Stash，请重新选择目标分支", "warning");
            return;
          }
          await run("write", {
            operation: "switch",
            branch,
            commandId: crypto.randomUUID(),
            repositoryId: next.id,
            expectedHead: next.head,
            expectedBranch: next.branch,
            expectedVersion: next.version,
          });
        } catch (error) {
          showMessage("工作已保存为 Stash，但未切换分支。" + errorText(error), "error");
        }
      },
    });
  }
  function bind(projectId?: string) {
    setPicker(false);
    return run("bind", projectId ? { projectId } : {});
  }
  return (
    <>
      <div className="git-chrome">
        <header className="git-header">
          <div className="git-context-pickers">
            <Select
              label="当前项目仓库"
              className="git-repository-select"
              value={repo?.id || ""}
              disabled={busy}
              options={[
                ...(context.repositories?.length
                  ? context.repositories.map((item) => ({
                      value: item.id,
                      label: item.label || item.name,
                    }))
                  : [{ value: repo?.id || "", label: repo?.name || "选择仓库" }]),
                ...(context.canWrite
                  ? [{ value: "__pick_repository", label: "选择其他仓库…" }]
                  : []),
              ]}
              onValueChange={(value) =>
                value === "__pick_repository"
                  ? setPicker(true)
                  : void run("selectRepository", { repositoryId: value })
              }
            />
            {repo && (
              <Select
                label="切换当前分支"
                className="git-branch-select"
                value={repo.branch || ""}
                disabled={busy}
                placeholder={repo.branch || "分离的 HEAD"}
                options={[
                  ...(!repo.branch ? [{ value: "", label: "分离的 HEAD", disabled: true }] : []),
                  ...(refs.value || [])
                    .filter((ref) => ref.ref.startsWith("refs/heads/"))
                    .map((ref) => ({
                      value: ref.name,
                      label: ref.name,
                      description: ref.name === repo.branch ? "当前分支" : undefined,
                    })),
                  ...(!refs.value?.some((ref) => ref.name === repo.branch) && repo.branch
                    ? [{ value: repo.branch, label: repo.branch }]
                    : []),
                  ...(context.canWrite
                    ? [{ value: "__create_branch", label: "新建分支…", group: "操作" }]
                    : []),
                ]}
                onValueChange={(value) =>
                  value === "__create_branch"
                    ? setCreateBranch({ start: "HEAD", checkout: true })
                    : switchBranch(value)
                }
              />
            )}
          </div>
          <div className="git-header-actions">
            {repo && context.canWrite && (
              <>
                {repo.upstream && (!!repo.ahead || !!repo.behind) && (
                  <span className="git-sync-count" title={repo.upstream}>
                    <ArrowUp size={12} />
                    {repo.ahead}
                    <ArrowDown size={12} />
                    {repo.behind}
                  </span>
                )}
                <ToolIconButton
                  className="git-icon git-quiet"
                  tooltip={pendingAction === "pull" ? "正在拉取上游更新…" : "拉取上游更新"}
                  loading={pendingAction === "pull"}
                  disabled={busy || !repo.upstream}
                  onClick={() => operate("pull")}
                >
                  <Download size={15} />
                </ToolIconButton>
                <ToolIconButton
                  className="git-icon git-quiet"
                  tooltip={pendingAction === "push" ? "正在推送当前分支…" : "推送当前分支"}
                  loading={pendingAction === "push"}
                  disabled={
                    busy || !repo.head || !repo.branch || (!repo.upstream && !selectedRemote)
                  }
                  onClick={() =>
                    confirm(
                      "推送当前分支",
                      repo.branch + " → " + (repo.upstream || selectedRemote + "/" + repo.branch),
                      () => operate("push", repo.upstream ? {} : { remote: selectedRemote }),
                    )
                  }
                >
                  <Upload size={15} />
                </ToolIconButton>
              </>
            )}
            <ToolIconButton
              className="git-icon git-quiet"
              tooltip="刷新 Git"
              aria-label="刷新 Git"
              loading={detecting}
              disabled={detecting || busy}
              onClick={refresh}
            >
              <RefreshCw size={15} />
            </ToolIconButton>
            <details className="git-header-menu">
              <summary aria-label="更多仓库操作">
                <Ellipsis size={17} />
              </summary>
              <div>
                {repo && context.canWrite && (
                  <>
                    <UiButton
                      type="button"
                      disabled={busy}
                      onClick={() => {
                        navigate("worktree");
                        setCommitRequest(true);
                      }}
                    >
                      填写提交说明
                    </UiButton>
                    {repo.remotes.length > 1 && (
                      <Select
                        label="远程仓库"
                        value={selectedRemote}
                        options={repo.remotes.map((item) => ({
                          value: item.name,
                          label: item.name,
                        }))}
                        onValueChange={setRemote}
                      />
                    )}
                    <UiButton
                      type="button"
                      loading={pendingAction === "fetch"}
                      disabled={busy || !selectedRemote}
                      onClick={() => operate("fetch", { remote: selectedRemote })}
                    >
                      {pendingAction === "fetch" ? "正在获取远端引用…" : "获取远端引用"}
                    </UiButton>
                  </>
                )}
                {context.canWrite && (
                  <UiButton type="button" onClick={() => setPicker(true)}>
                    选择其他仓库…
                  </UiButton>
                )}
              </div>
            </details>
          </div>
        </header>
      </div>
      <div className="git-shell">
        <nav className="git-navigation" aria-label="代码托管视图">
          {navigation
            .filter(([id]) => repo || id === "hosting")
            .map(([id, label, Icon]) => (
              <UiButton
                key={id}
                type="button"
                aria-current={(repo ? page : "hosting") === id ? "page" : undefined}
                aria-label={label}
                onClick={() => {
                  setReviewBranch("");
                  navigate(id);
                }}
              >
                <Icon size={16} strokeWidth={1.75} aria-hidden="true" />
                <span>{label}</span>
              </UiButton>
            ))}
        </nav>
        {repo && (
          <div className="git-context-status" role="status">
            {remotePending
              ? `正在${remotePending}…`
              : detecting
                ? "正在刷新仓库…"
                : "本地变更与远端引用已读取"}
            {updatedAt && (
              <time dateTime={new Date(updatedAt).toISOString()}>
                更新于{" "}
                {new Date(updatedAt).toLocaleTimeString("zh-CN", {
                  hour: "2-digit",
                  minute: "2-digit",
                })}
              </time>
            )}
          </div>
        )}
        <div className="git-content" ref={content} role="region" aria-label="Git 内容" tabIndex={0}>
          {!repo && (
            <section className="git-discover">
              <FolderOpen size={24} aria-hidden="true" />
              <h2>未检测到本地 Git 仓库</h2>
              <p>打开含 Git 的 Lumo 项目，或选择本机仓库目录。</p>
              {context.canWrite && (
                <UiButton
                  type="button"
                  className="git-primary"
                  disabled={busy}
                  onClick={() => setPicker(true)}
                >
                  选择目录
                </UiButton>
              )}
            </section>
          )}
          {repo && page === "worktree" && (
            <Worktree
              context={context}
              repo={repo}
              read={read}
              revision={revision}
              busy={busy}
              operate={operate}
              refs={refs.value}
              onCreate={() => setCreateBranch({ start: "HEAD" })}
              onCompare={onCompare}
              onNavigate={(next) =>
                next === "graph"
                  ? showGraph(repo.branch ? "refs/heads/" + repo.branch : "", repo.head)
                  : navigate(next)
              }
              confirm={confirm}
              commitRequest={commitRequest}
              onCommitPrepared={() => setCommitRequest(false)}
              onReview={hostedRemote(repo.remotes) ? review : undefined}
              generateDraft={context.sessionId ? generateDraft : undefined}
              generatingDraft={generatingDraft}
              message={commitDrafts[draftKey] ?? ""}
              setMessage={(value) =>
                setCommitDrafts((previous) => ({ ...previous, [draftKey]: value }))
              }
            />
          )}
          {repo && page === "graph" && (
            <Graph
              read={read}
              revision={revision}
              repo={repo}
              refs={refs.value}
              selection={graphSelection}
              setSelection={setGraphSelection}
              onCompare={onCompare}
              onRef={showBranch}
              onReview={hostedRemote(repo.remotes) ? review : undefined}
            />
          )}
          {repo && page === "compare" && (
            <Compare
              key={JSON.stringify(compare)}
              initial={compare}
              repo={repo}
              read={read}
              revision={revision}
            />
          )}
          {repo && page === "branches" && (
            <Branches
              repo={repo}
              context={context}
              read={read}
              revision={revision}
              busy={busy}
              operate={operate}
              confirm={confirm}
              onCompare={onCompare}
              onGraph={showGraph}
              onCreate={(start) => setCreateBranch({ start: start || "HEAD" })}
              onSwitch={switchBranch}
              onReview={hostedRemote(repo.remotes) ? review : undefined}
              selection={branchSelection}
              setSelection={setBranchSelection}
            />
          )}
          {repo && page === "history" && (
            <History
              read={read}
              revision={revision}
              context={context}
              onCompare={onCompare}
              run={(name, args) => run(name, { ...args, repositoryId: repo.id })}
            />
          )}
          {(!repo || page === "hosting") && (
            <Hosting
              key={reviewBranch}
              sessionId={sessionId}
              remote={hostedRemote(repo?.remotes)}
              sourceBranch={reviewBranch}
              onBranch={repo ? showBranch : undefined}
              onGraph={repo ? showGraph : undefined}
              localRefs={refs.value || []}
            />
          )}
        </div>
      </div>
      {createBranch && (
        <BranchDialog
          initialStart={createBranch.start}
          initialCheckout={createBranch.checkout}
          repo={repo}
          refs={refs.value ?? []}
          busy={busy}
          close={() => setCreateBranch(null)}
          operate={operate}
          onSwitch={switchBranch}
        />
      )}
      {picker && (
        <Modal
          title="选择仓库"
          className="git-repository-picker"
          initialFocus='input[type="search"]'
          onClose={() => {
            setPicker(false);
            setRepositoryQuery("");
          }}
        >
          <SearchInput
            autoFocus
            aria-label="搜索仓库"
            placeholder="搜索仓库名称或路径…"
            value={repositoryQuery}
            onChange={(event) => setRepositoryQuery(event.target.value)}
          />
          {!!context.projects?.length && (
            <div className="git-picker">
              {context.projects
                .filter((project) =>
                  `${project.name || ""} ${project.path || ""} ${project.id}`
                    .toLowerCase()
                    .includes(repositoryQuery.trim().toLowerCase()),
                )
                .map((project) => (
                  <UiButton
                    type="button"
                    key={project.id}
                    title={project.path || project.name}
                    disabled={busy}
                    onClick={() => bind(project.id)}
                  >
                    <FolderOpen size={16} aria-hidden="true" />
                    {project.name || project.id}
                  </UiButton>
                ))}
            </div>
          )}
          {context.projects?.length > 0 &&
            !context.projects.some((project) =>
              `${project.name || ""} ${project.path || ""} ${project.id}`
                .toLowerCase()
                .includes(repositoryQuery.trim().toLowerCase()),
            ) && <p role="status">没有匹配的仓库</p>}
          <footer>
            {context.source === "manual" && (
              <UiButton
                type="button"
                className="git-quiet"
                disabled={busy}
                onClick={() => {
                  setPicker(false);
                  void run("unbind");
                }}
              >
                恢复自动识别
              </UiButton>
            )}
            <UiButton type="button" disabled={busy} onClick={() => bind()}>
              <FolderOpen size={16} aria-hidden="true" />
              浏览本机目录
            </UiButton>
          </footer>
        </Modal>
      )}
      {dialog && (
        <Modal title={dialog.title} onClose={() => setDialog(null)}>
          <p>{dialog.summary}</p>
          <footer>
            <UiButton type="button" autoFocus onClick={() => setDialog(null)}>
              取消
            </UiButton>
            <UiButton
              className={dialog.destructiveLabel ? "git-danger" : "git-primary"}
              type="button"
              disabled={busy}
              onClick={() => {
                setDialog(null);
                void dialog.action();
              }}
            >
              {dialog.confirmLabel || dialog.destructiveLabel || "确认"}
            </UiButton>
          </footer>
        </Modal>
      )}
    </>
  );
}

function BranchDialog({
  initialStart,
  initialCheckout = false,
  repo,
  refs,
  busy,
  close,
  operate,
  onSwitch,
}: any) {
  const [branch, setBranch] = useState("");
  const [start, setStart] = useState(initialStart || "HEAD");
  const [checkout, setCheckout] = useState(initialCheckout);
  const options: any[] = [
    { value: "HEAD", label: repo.branch ? repo.branch + "（当前）" : "HEAD" },
    ...refs
      .filter((ref) => !ref.ref.endsWith("/HEAD"))
      .map((ref) => ({ value: ref.ref, label: ref.name })),
  ];
  return (
    <Modal initialFocus="input" title="新建分支" onClose={close}>
      <form
        className="git-branch-form"
        onSubmit={async (event) => {
          event.preventDefault();
          if (await operate("branchCreate", { branch: branch.trim(), start, checkout: false })) {
            close();
            if (checkout) onSwitch(branch.trim());
          }
        }}
      >
        <label>
          分支名称
          <UiInput
            autoFocus
            required
            value={branch}
            onChange={(event) => setBranch(event.target.value)}
            placeholder="例如 feature/search"
          />
        </label>
        <div>
          <span>起始引用</span>
          <Select label="起始引用" value={start} options={options} onValueChange={setStart} />
        </div>
        <label className="git-check">
          <UiCheckbox checked={checkout} onChange={(event) => setCheckout(event.target.checked)} />
          创建后切换到新分支
        </label>
        <footer>
          <UiButton type="button" onClick={close}>
            取消
          </UiButton>
          <UiButton type="submit" className="git-primary" disabled={busy || !branch.trim()}>
            创建分支
          </UiButton>
        </footer>
      </form>
    </Modal>
  );
}

const root = document.getElementById("root");
if (root) {
  document.documentElement.lang = "zh-Hans";
  createRoot(root).render(<App />);
}
