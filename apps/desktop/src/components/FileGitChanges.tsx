import { Button, ErrorState, Input, MessageFeedback, Textarea, message as notify } from "@lumo/ui";
import { Check, ChevronDown, ChevronRight, Minus, Plus } from "lucide-react";
import { useId, useRef, useState } from "react";
import { errorText } from "../lib/bridge";
import { workbenchGit, type GitDiff, type GitRepository } from "../lib/file-workbench-git";
import { t } from "../lib/i18n";
import { FileGitGraph } from "./FileGitGraph";
import { FileTypeIcon } from "./FileTypeIcon";
import { RefreshButton } from "./RefreshButton";
import { ToolIconButton } from "./Tooltip";

type Selection = { path: string; gitDiff: GitDiff };

export function gitDiffLabel(diff: GitDiff) {
  if ("target" in diff) return diff.target.slice(0, 8);
  if (diff.conflict) return t("冲突", "Conflict");
  return diff.section === "index"
    ? t("已暂存", "Staged")
    : diff.section === "untracked"
      ? t("未跟踪", "Untracked")
      : t("未暂存", "Unstaged");
}

export function FileGitChanges({
  id,
  visible,
  cwd,
  sessionId,
  result,
  filter,
  onFilter,
  selected,
  refresh,
  onDiff,
  gitLensOpen,
  gitLensInline,
  gitLensReady,
  gitLensError,
  refreshGitLens,
  onGitLens,
}: {
  id: string;
  visible: boolean;
  cwd: string;
  sessionId?: string;
  result?: { value?: GitRepository | null; error?: string };
  filter: string;
  onFilter: (value: string) => void;
  selected?: { id: string; path: string; gitDiff?: GitDiff };
  refresh: () => Promise<void> | undefined;
  onDiff: (file: Selection) => void;
  gitLensOpen: boolean;
  gitLensInline: boolean;
  gitLensReady: boolean;
  gitLensError?: string;
  refreshGitLens: () => void | Promise<void>;
  onGitLens: () => void;
}) {
  const [draft, setDraft] = useState({ repositoryId: "", message: "" });
  const [pending, setPending] = useState<"stage" | "unstage" | "commit">();
  const [failure, setFailure] = useState("");
  const [worktreeExpanded, setWorktreeExpanded] = useState(true);
  const [graphExpanded, setGraphExpanded] = useState<boolean>();
  const worktreeId = useId();
  const gitLensId = useId();
  const showWorktree = worktreeExpanded && !graphExpanded && !gitLensOpen;
  const operationPending = useRef(false);
  const repo = result?.value;
  const message = draft.repositoryId === repo?.id ? draft.message : "";
  const files = repo?.files ?? [];
  const groups = [
    {
      section: "index",
      title: t("已暂存", "Staged"),
      files: files.filter((file) => !file.conflict && ![" ", "?"].includes(file.index)),
    },
    {
      section: "tree",
      title: t("未暂存", "Unstaged"),
      files: files.filter((file) => !file.conflict && file.tree !== " "),
    },
    {
      section: "conflict",
      title: t("冲突", "Conflicts"),
      files: files.filter((file) => file.conflict),
    },
  ] as const;
  const branch = repo?.branch ?? repo?.head?.slice(0, 8) ?? "HEAD";
  const canCommit =
    !!repo &&
    !result?.error &&
    !!message.trim() &&
    !!groups[0].files.length &&
    !groups[2].files.length;
  const term = filter.trim().toLowerCase();
  const matches = (file: (typeof files)[number]) =>
    [file.path, file.previous].some((path) => path?.toLowerCase().includes(term));

  async function operate(operation: "stage" | "unstage" | "commit", args: Record<string, unknown>) {
    if (!repo || operationPending.current || result?.error) return;
    operationPending.current = true;
    setPending(operation);
    setFailure("");
    try {
      await workbenchGit(
        cwd,
        "write",
        {
          ...args,
          operation,
          commandId: crypto.randomUUID(),
          repositoryId: repo.id,
          expectedBranch: repo.branch,
          expectedHead: repo.head,
          expectedVersion: repo.version,
        },
        sessionId,
      );
      if (operation === "commit") {
        setDraft({ repositoryId: repo.id, message: "" });
        notify(t("已提交到 {0}", "Committed to {0}", branch), "success");
      }
      window.dispatchEvent(
        new CustomEvent("lumo:project-git-change", { detail: { cwd, sessionId: sessionId || "" } }),
      );
    } catch (error) {
      setFailure(errorText(error));
    } finally {
      await refresh();
      operationPending.current = false;
      setPending(undefined);
    }
  }

  function commit() {
    if (canCommit) void operate("commit", { message: message.trim() });
  }

  return (
    <div
      className="workspace-git"
      role="tabpanel"
      id={id}
      aria-labelledby={`${id}-changes`}
      hidden={!visible}
    >
      {repo ? (
        <>
          <Button
            className="workspace-git-worktree-toggle"
            aria-expanded={showWorktree}
            aria-controls={worktreeId}
            onClick={() => {
              if (graphExpanded) setGraphExpanded(false);
              if (gitLensOpen) onGitLens();
              setWorktreeExpanded(!showWorktree);
            }}
          >
            {showWorktree ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
            <span>{t("提交与变更", "Commit & changes")}</span>
          </Button>
          <div className="workspace-git-worktree" id={worktreeId} hidden={!showWorktree}>
            <form
              className="workspace-git-commit"
              onSubmit={(event) => {
                event.preventDefault();
                commit();
              }}
            >
              <Textarea
                aria-label={t("提交说明", "Commit message")}
                placeholder={t("提交说明", "Commit message")}
                value={message}
                onChange={(event) =>
                  setDraft({ repositoryId: repo.id, message: event.target.value })
                }
                onKeyDown={(event) => {
                  if (
                    event.key !== "Enter" ||
                    !(event.metaKey || event.ctrlKey) ||
                    event.nativeEvent.isComposing
                  )
                    return;
                  event.preventDefault();
                  commit();
                }}
                rows={2}
                maxLength={2500}
                disabled={pending === "commit"}
              />
              <Button
                className="primary"
                type="submit"
                loading={pending === "commit"}
                disabled={!canCommit || !!pending}
                title={t(
                  "提交已暂存文件（⌘ / Ctrl + Enter）",
                  "Commit staged files (⌘ / Ctrl + Enter)",
                )}
              >
                <Check size={14} />
                {t("提交", "Commit")}
              </Button>
            </form>
            {!!files.length && (
              <Input
                aria-label={t("筛选变更文件", "Filter changed files")}
                placeholder={t("筛选变更文件…", "Filter changed files…")}
                value={filter}
                onChange={(event) => onFilter(event.target.value)}
              />
            )}
            <div className="workspace-file-tree" aria-busy={!!pending}>
              {groups.map(({ section, title, files }) => {
                const matching = files.filter(matches);
                if (!matching.length) return null;
                return (
                  <section key={section} aria-label={title}>
                    <h3 className="workspace-git-group">
                      {title} <small>{matching.length}</small>
                    </h3>
                    {matching.map((file) => {
                      const flag = file.conflict
                        ? "U"
                        : section === "index"
                          ? file.index
                          : file.tree;
                      const previous = ["R", "C"].includes(flag)
                        ? (file.previous ?? undefined)
                        : undefined;
                      const action = section === "index" ? "unstage" : "stage";
                      const diff: GitDiff = {
                        repositoryId: repo.id,
                        section:
                          section === "index" ? "index" : flag === "?" ? "untracked" : "tree",
                        previous,
                        conflict: file.conflict || undefined,
                      };
                      const label = previous ? `${previous} → ${file.path}` : file.path;
                      const active =
                        selected?.path === file.path &&
                        selected.gitDiff &&
                        selected.gitDiff.repositoryId === repo.id &&
                        "section" in selected.gitDiff &&
                        selected.gitDiff.section === diff.section;
                      return (
                        <div className="workspace-git-file" key={file.path}>
                          <Button
                            className={`workspace-file-row status-${flag} ${active ? "selected" : ""}`}
                            title={label}
                            aria-pressed={!!active}
                            onClick={() => onDiff({ path: file.path, gitDiff: diff })}
                          >
                            <FileTypeIcon path={file.path} />
                            <span>{label}</span>
                            <b className="file-status">{flag}</b>
                          </Button>
                          <ToolIconButton
                            className="icon-button"
                            tooltip={
                              action === "stage"
                                ? t("暂存 {0}", "Stage {0}", file.path)
                                : t("取消暂存 {0}", "Unstage {0}", file.path)
                            }
                            disabled={!!pending || !!result?.error}
                            onClick={() =>
                              void operate(action, {
                                paths:
                                  flag === "R" && previous ? [file.path, previous] : [file.path],
                              })
                            }
                          >
                            {action === "stage" ? <Plus size={14} /> : <Minus size={14} />}
                          </ToolIconButton>
                        </div>
                      );
                    })}
                  </section>
                );
              })}
              {!files.length && (
                <p className="workspace-list-empty">{t("没有文件变更", "No file changes")}</p>
              )}
              {!!term && !!files.length && !files.some(matches) && (
                <p className="workspace-list-empty">{t("没有匹配的变更", "No matching changes")}</p>
              )}
            </div>
          </div>
          <MessageFeedback>{failure || result?.error}</MessageFeedback>
          <FileGitGraph
            cwd={cwd}
            repo={repo}
            visible={visible}
            expanded={graphExpanded}
            onToggle={() => {
              if (gitLensOpen) onGitLens();
              setGraphExpanded((current) => !current);
            }}
            selectedFile={selected}
            onDiff={onDiff}
          />
          <section
            className="workspace-git-lens"
            data-expanded={(gitLensOpen && gitLensInline) || undefined}
          >
            <div className="workspace-git-graph-header">
              <Button
                className="workspace-git-graph-toggle"
                aria-label={
                  gitLensOpen
                    ? t("收起 GitLens 面板", "Collapse GitLens panel")
                    : t("打开 GitLens", "Open GitLens")
                }
                aria-expanded={gitLensOpen}
                aria-controls={gitLensInline ? gitLensId : undefined}
                onClick={() => {
                  if (!gitLensOpen && graphExpanded) setGraphExpanded(false);
                  onGitLens();
                }}
              >
                {gitLensOpen ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
                <span>GitLens</span>
              </Button>
              {gitLensOpen && gitLensReady && (
                <RefreshButton
                  title={t("刷新 GitLens", "Refresh GitLens")}
                  onRefresh={refreshGitLens}
                />
              )}
            </div>
            {gitLensInline && (
              <div
                className="workspace-git-lens-surface"
                id={gitLensId}
                hidden={!gitLensOpen}
                aria-busy={gitLensOpen && !gitLensReady && !gitLensError}
              >
                {gitLensError ? (
                  <ErrorState
                    error={gitLensError}
                    title={t("无法打开 GitLens", "Could not open GitLens")}
                  >
                    <Button onClick={refreshGitLens}>{t("重试", "Retry")}</Button>
                  </ErrorState>
                ) : (
                  !gitLensReady && (
                    <p className="workspace-list-empty" role="status">
                      {t("正在打开 GitLens…", "Opening GitLens…")}
                    </p>
                  )
                )}
              </div>
            )}
          </section>
        </>
      ) : result?.error ? (
        <ErrorState
          error={result.error}
          title={t("无法读取 Git 状态", "Could not read Git status")}
        >
          <Button onClick={refresh}>{t("重试", "Retry")}</Button>
        </ErrorState>
      ) : (
        <p className="workspace-list-empty" role="status">
          {repo === null
            ? t("当前目录不属于 Git 仓库", "This directory is outside a Git repository")
            : t("正在读取 Git 状态…", "Reading Git status…")}
        </p>
      )}
    </div>
  );
}
