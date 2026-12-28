import { Button, ErrorState, MessageFeedback } from "@lumo/ui";
import { graphRows, type GitCommit } from "@lumo/ui/git-graph";
import { ChevronDown, ChevronRight } from "lucide-react";
import { useEffect, useId, useMemo, useState } from "react";
import { errorText } from "../lib/bridge";
import {
  useGitRead,
  workbenchGit,
  type GitDiff,
  type GitRepository,
} from "../lib/file-workbench-git";
import { getLocale, t } from "../lib/i18n";
import { FileTypeIcon } from "./FileTypeIcon";
import { RefreshButton } from "./RefreshButton";

type Page = { commits: GitCommit[]; hasMore: boolean };
type CommitFile = { path: string; previous: string | null; status: string };
type GraphRow = ReturnType<typeof graphRows<GitCommit>>[number];
type DiffTarget = { path: string; gitDiff: GitDiff };
type GraphProps = {
  cwd: string;
  repo: GitRepository;
  visible: boolean;
  selectedFile?: { id: string; path: string; gitDiff?: GitDiff };
  onDiff: (file: DiffTarget) => void;
};

const laneX = (column: number) => 7 + 12 * column;
const rowHeight = 32;

function Lanes({ row, width }: { row: GraphRow; width: number }) {
  const middle = rowHeight / 2;
  return (
    <svg width={width} height={rowHeight} aria-hidden="true">
      {row.edges.map(({ from, to, color, through, top }, index) => {
        const start = laneX(from);
        const end = laneX(to);
        const y = through || top ? 0 : middle;
        const bottom = top ? middle : rowHeight;
        return (
          <path
            key={index}
            data-lane={color % 5}
            d={
              start === end
                ? `M${start} ${y}V${bottom}`
                : `M${start} ${y}C${start} ${y + 10} ${end} ${bottom - 10} ${end} ${bottom}`
            }
          />
        );
      })}
      <circle
        cx={laneX(row.column)}
        cy={middle}
        r={row.parents.length > 1 ? 4.5 : 3.5}
        data-lane={row.color % 5}
      />
    </svg>
  );
}

function diffTarget(repo: GitRepository, commit: GitCommit, file: CommitFile): DiffTarget {
  return {
    path: file.path,
    gitDiff: {
      repositoryId: repo.id,
      target: commit.sha,
      previous: file.previous ?? undefined,
    },
  };
}

export function FileGitGraph({ cwd, repo, visible, selectedFile, onDiff }: GraphProps) {
  const [expanded, setExpanded] = useState<boolean>();
  const [revision, setRevision] = useState(0);
  const panelId = useId();
  const toggleId = useId();
  return (
    <section className="workspace-git-graph" data-expanded={expanded || undefined}>
      <div className="workspace-git-graph-header">
        <Button
          id={toggleId}
          className="workspace-git-graph-toggle"
          aria-expanded={!!expanded}
          aria-controls={panelId}
          onClick={() => setExpanded((current) => !current)}
        >
          {expanded ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
          <span>{t("Git 提交图谱", "Git Graph")}</span>
        </Button>
        {expanded && (
          <RefreshButton
            title={t("刷新提交图谱", "Refresh commit graph")}
            onRefresh={() => setRevision((value) => value + 1)}
          />
        )}
      </div>
      <div
        className="workspace-git-graph-log"
        id={panelId}
        aria-labelledby={toggleId}
        hidden={!expanded}
      >
        {expanded !== undefined && (
          <Graph
            key={JSON.stringify([cwd, repo.id, repo.branch, repo.head, revision])}
            cwd={cwd}
            repo={repo}
            visible={visible && expanded}
            selectedFile={selectedFile}
            onDiff={onDiff}
          />
        )}
      </div>
    </section>
  );
}

function Graph({ cwd, repo, visible, selectedFile, onDiff }: GraphProps) {
  const [choice, setChoice] = useState<{
    sha: string;
    previewFrom?: { fileId: string | undefined };
  }>();
  const detailId = useId();
  const [pages, setPages] = useState<Page[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [attempt, setAttempt] = useState(0);
  const args = { repositoryId: repo.id, limit: 60 };
  const first = useGitRead<Page>(cwd, "graph", args);
  const rows = useMemo(() => {
    const commits = [first?.value, ...pages].flatMap((page) => page?.commits ?? []);
    return graphRows([...new Map(commits.map((commit) => [commit.sha, commit])).values()]);
  }, [first?.value, pages]);
  const width = rows.reduce((max, row) => Math.max(max, row.width), 0) * 12 + 3;
  const commit = rows.find((row) => row.sha === choice?.sha);
  const files = useGitRead<{ files: CommitFile[] }>(
    cwd,
    commit ? "commitDiff" : undefined,
    { repositoryId: repo.id, target: commit?.sha },
    attempt,
  );

  useEffect(() => {
    if (!choice?.previewFrom || !commit || (!files?.value && !files?.error)) return;
    const firstFile = files.value?.files[0];
    setChoice({ sha: choice.sha });
    if (visible && firstFile && selectedFile?.id === choice.previewFrom.fileId) {
      onDiff(diffTarget(repo, commit, firstFile));
    }
  }, [choice, commit, files, visible, selectedFile?.id, repo, onDiff]);

  async function loadMore() {
    if (loading || !first?.value) return;
    setLoading(true);
    setError("");
    try {
      const offset = [first.value, ...pages].reduce(
        (count, page) => count + page.commits.length,
        0,
      );
      const page = await workbenchGit<Page>(cwd, "graph", { ...args, offset });
      setPages((current) => [...current, page]);
    } catch (error) {
      setError(errorText(error));
    } finally {
      setLoading(false);
    }
  }

  if (first?.error) {
    return (
      <ErrorState
        error={first.error}
        title={t("无法读取提交图谱", "Could not read the commit graph")}
      />
    );
  }
  if (!first?.value) {
    return (
      <p className="workspace-list-empty" role="status">
        {t("正在读取提交…", "Reading commits…")}
      </p>
    );
  }
  if (!rows.length) {
    return (
      <p className="workspace-list-empty">
        {t("此仓库还没有提交", "This repository has no commits yet")}
      </p>
    );
  }

  return (
    <>
      {rows.map((row) => {
        const open = row.sha === commit?.sha;
        return (
          <div key={row.sha} style={{ minWidth: width + 100 }}>
            <Button
              className="workspace-git-graph-row"
              title={[row.subject, row.author, row.date, row.sha, row.refs]
                .filter(Boolean)
                .join("\n")}
              aria-expanded={open}
              aria-controls={open ? detailId : undefined}
              onClick={() =>
                setChoice(
                  open ? undefined : { sha: row.sha, previewFrom: { fileId: selectedFile?.id } },
                )
              }
            >
              <Lanes row={row} width={width} />
              <span className="workspace-git-graph-subject">
                {row.subject || t("无提交说明", "No commit message")}
              </span>
              <small className={row.refs ? "workspace-git-graph-ref" : ""}>
                {row.refs || row.author}
              </small>
              {open ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
            </Button>
            {open && (
              <section
                className="workspace-git-graph-detail"
                id={detailId}
                aria-label={t("提交文件", "Files in commit")}
                style={{ paddingInlineStart: width + 7 }}
              >
                <svg
                  className="workspace-git-graph-continuation"
                  width={width}
                  height="100%"
                  aria-hidden="true"
                >
                  {[
                    ...new Map(
                      row.edges.filter((edge) => !edge.top).map((edge) => [edge.to, edge.color]),
                    ),
                  ].map(([to, color]) => (
                    <line
                      key={to}
                      data-lane={color % 5}
                      x1={laneX(to)}
                      x2={laneX(to)}
                      y1={0}
                      y2="100%"
                    />
                  ))}
                </svg>
                <p
                  className="workspace-git-commit-meta"
                  title={
                    row.parents.length > 1
                      ? t(
                          "合并提交的文件变更相对于第一父提交。",
                          "File changes in merge commits are relative to the first parent.",
                        )
                      : row.sha
                  }
                >
                  <code>{row.sha.slice(0, 8)}</code>
                  <span>
                    {row.author} · {new Date(row.date).toLocaleDateString(getLocale())}
                  </span>
                </p>
                {files?.error ? (
                  <ErrorState
                    error={files.error}
                    title={t("无法读取提交文件", "Could not read commit files")}
                  >
                    <Button onClick={() => setAttempt((current) => current + 1)}>
                      {t("重试", "Retry")}
                    </Button>
                  </ErrorState>
                ) : !files?.value ? (
                  <p className="workspace-list-empty" role="status">
                    {t("正在读取文件…", "Reading files…")}
                  </p>
                ) : !files.value.files.length ? (
                  <p className="workspace-list-empty">
                    {t("此提交没有文件变更", "This commit has no file changes")}
                  </p>
                ) : (
                  files.value.files.map((file) => {
                    const diff = selectedFile?.gitDiff;
                    const active =
                      selectedFile?.path === file.path &&
                      diff?.repositoryId === repo.id &&
                      "target" in diff &&
                      diff.target === row.sha;
                    return (
                      <Button
                        className={`workspace-file-row ${active ? "selected" : ""}`}
                        key={file.path}
                        title={file.previous ? `${file.previous} → ${file.path}` : file.path}
                        aria-pressed={!!active}
                        onClick={() => onDiff(diffTarget(repo, row, file))}
                      >
                        <FileTypeIcon path={file.path} />
                        <span>{file.path}</span>
                        <b className="file-status">{file.status}</b>
                      </Button>
                    );
                  })
                )}
              </section>
            )}
          </div>
        );
      })}
      {(pages.at(-1) ?? first.value).hasMore && (
        <Button
          className="workspace-git-more"
          loading={loading}
          disabled={loading}
          onClick={() => void loadMore()}
        >
          {t("加载更多提交", "Load more commits")}
        </Button>
      )}
      <MessageFeedback>{error}</MessageFeedback>
    </>
  );
}
