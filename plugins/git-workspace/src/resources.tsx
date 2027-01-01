import { getUiLocale, uiText } from "@lumo/ui/locale";
import {
  MessageFeedback,
  Button as UiButton,
  Input as UiInput,
  Checkbox as UiCheckbox,
} from "@lumo/ui";
import {
  ArrowLeft,
  ArrowLeftRight,
  ArrowRight,
  Check,
  ChevronDown,
  Copy,
  FileDiff,
  GitBranch,
  GitCommitHorizontal,
  GitGraph,
  GitMerge,
  RefreshCw,
  Search,
  X,
} from "lucide-react";
import { Select } from "@lumo/ui/select";
import { Tooltip, ToolIconButton } from "@lumo/ui/tooltip";
import { useEffect, useMemo, useRef, useState } from "react";
import { graphRows, type GitCommit } from "@lumo/ui/git-graph";
import { shortHash, errorText } from "./git.ts";
import { Patch } from "./patch.tsx";
import { SplitHandle } from "./SplitHandle.tsx";

export function useRead(read, action, args, revision) {
  const serialized = JSON.stringify(args);
  const identity = action ? JSON.stringify([action, serialized]) : "";
  const [attempt, retry] = useState(0);
  const [result, setResult] = useState<any>({});
  useEffect(() => {
    if (!identity) return;
    let active = true;
    setResult((previous) => ({
      ...(previous.identity === identity ? previous : {}),
      identity,
      busy: true,
      error: "",
    }));
    read(action, JSON.parse(serialized)).then(
      (value) => {
        if (active) setResult({ identity, value, updatedAt: Date.now(), busy: false });
      },
      (error) => {
        if (active)
          setResult((previous) => ({
            ...previous,
            identity,
            busy: false,
            error: errorText(error),
          }));
      },
    );
    return () => {
      active = false;
    };
  }, [read, identity, action, serialized, revision, attempt]);
  return {
    ...(result.identity === identity ? result : { busy: !!identity }),
    retry: () => retry((value) => value + 1),
  };
}

export function Loading({ result }: any) {
  if (result.error)
    return (
      <div className="git-read-error" role="alert">
        <MessageFeedback>{result.error}</MessageFeedback>
        <span>
          {result.value !== undefined
            ? uiText(
                "刷新失败，正在显示上次读取的内容。",
                "Refresh failed. Showing the previously loaded content.",
              )
            : uiText("读取失败。", "Could not load content.")}
        </span>
        {result.retry && (
          <UiButton type="button" onClick={result.retry}>
            {uiText("重试", "Retry")}
          </UiButton>
        )}
      </div>
    );
  if (result.busy && result.value === undefined && !result.commits?.length)
    return (
      <p className="git-read-loading" role="status">
        {uiText("正在读取 Git…", "Loading Git…")}
      </p>
    );
  return null;
}

const date = {
  "zh-CN": new Intl.DateTimeFormat("zh-CN", { dateStyle: "medium", timeStyle: "short" }),
  en: new Intl.DateTimeFormat("en", { dateStyle: "medium", timeStyle: "short" }),
};
const formatDate = (value) =>
  Number.isNaN(new Date(value).getTime()) ? "" : date[getUiLocale()].format(new Date(value));

function Lanes({ row, width }: any) {
  const x = (column) => 9 + 14 * column;
  return (
    <svg className="git-lanes" width={width * 14 + 6} height="48" aria-hidden="true">
      {row.edges.map(({ from, to, color, through, top }, index) => {
        const start = x(from),
          end = x(to);
        const fromY = through || top ? 0 : 24;
        const toY = top ? 24 : 48;
        return (
          <path
            key={index}
            d={
              start === end
                ? "M" + start + " " + fromY + "V" + toY
                : "M" +
                  start +
                  " " +
                  fromY +
                  " C" +
                  start +
                  " " +
                  (fromY + 14) +
                  " " +
                  end +
                  " " +
                  (toY - 14) +
                  " " +
                  end +
                  " " +
                  toY
            }
            className={"lane-" + (color % 5)}
          />
        );
      })}
      <circle
        cx={x(row.column)}
        cy={24}
        r={row.parents.length > 1 ? 5 : 4}
        className={"lane-" + (row.color % 5)}
      />
    </svg>
  );
}

function useGraph(read, target, revision) {
  const [result, setResult] = useState<any>({ commits: [], busy: true, hasMore: false });
  const [attempt, setAttempt] = useState(0);
  const generation = useRef(0);
  const pending = useRef(false);
  useEffect(() => {
    const request = ++generation.current;
    pending.current = true;
    setResult((previous) => ({
      ...previous,
      commits: previous.target === target ? previous.commits : [],
      target,
      busy: true,
      error: "",
    }));
    read("graph", { limit: 80, target: target || undefined })
      .then(
        (value) => {
          if (request === generation.current) setResult({ ...value, target, busy: false });
        },
        (error) => {
          if (request === generation.current)
            setResult((previous) => ({ ...previous, busy: false, error: errorText(error) }));
        },
      )
      .finally(() => {
        if (request === generation.current) pending.current = false;
      });
    return () => {
      ++generation.current;
    };
  }, [read, target, revision, attempt]);
  async function more() {
    if (pending.current) return;
    pending.current = true;
    const request = generation.current;
    setResult((previous) => ({ ...previous, busy: true, error: "" }));
    try {
      const next = await read("graph", {
        limit: 80,
        offset: result.commits.length,
        target: target || undefined,
      });
      if (request === generation.current)
        setResult((previous) => ({
          ...previous,
          ...next,
          commits: [
            ...previous.commits,
            ...next.commits.filter((c) => !previous.commits.some((p) => p.sha === c.sha)),
          ],
          busy: false,
        }));
    } catch (error) {
      if (request === generation.current)
        setResult((previous) => ({ ...previous, busy: false, error: errorText(error) }));
    } finally {
      if (request === generation.current) pending.current = false;
    }
  }
  return { ...result, more, retry: () => setAttempt((value) => value + 1) };
}

export function Graph({
  read,
  revision,
  repo,
  refs = [],
  selection,
  setSelection,
  onCompare,
  onRef,
  onReview,
}: any) {
  const [query, setQuery] = useState("");
  const [target, setTarget] = useState(selection?.target || "");
  const [step, setStep] = useState(selection?.sha ? "detail" : "list");
  const [closed, setClosed] = useState(false);
  const [copyError, setCopyError] = useState("");
  const graph = useGraph(read, target, revision);
  const rows = useMemo(() => graphRows<GitCommit>(graph.commits), [graph.commits]);
  const width = Math.max(2, ...rows.map((row) => row.width));
  const selected = selection?.sha || rows[0]?.sha;
  const extra = useRead(
    read,
    selected && !rows.some((row) => row.sha === selected) ? "graph" : "",
    { target: selected, limit: 1 },
    revision,
  );
  const commit = rows.find((row) => row.sha === selected) || extra.value?.commits[0];
  const term = query.trim().toLowerCase();
  function choose(sha) {
    setCopyError("");
    setSelection({ sha, target });
    setStep("detail");
    setClosed(false);
  }
  return (
    <div className="git-graph-view" data-step={step} data-detail-closed={closed}>
      <header className="git-view-toolbar">
        <h2>{uiText("提交图", "Commit graph")}</h2>
        <Select
          label={uiText("筛选分支", "Filter branches")}
          value={target}
          options={[
            { value: "", label: uiText("全部分支", "All branches") },
            ...refs
              .filter((ref) => !ref.ref.endsWith("/HEAD"))
              .map((ref) => ({ value: ref.ref, label: ref.name })),
          ]}
          onValueChange={(value) => {
            setTarget(value);
            setSelection({ target: value, sha: refs.find((ref) => ref.ref === value)?.sha });
            setStep("list");
            setClosed(false);
          }}
        />
        <label className="git-graph-search lumo-composite-field lumo-search-focus">
          <Search size={14} aria-hidden="true" />
          <UiInput
            className="lumo-composite-input"
            aria-label={uiText("搜索已加载提交", "Search loaded commits")}
            placeholder={uiText("搜索提交、SHA 或作者", "Search commits, SHA, or author")}
            value={query}
            onChange={(event) => setQuery(event.target.value)}
          />
        </label>
        <UiButton
          type="button"
          onClick={() => onCompare(repo.upstream || "HEAD", target || "HEAD")}
        >
          <ArrowLeftRight size={14} />
          {uiText("比较", "Compare")}
        </UiButton>
      </header>
      <div className="git-graph-context">
        <span>
          {uiText(
            "已加载 {0} 个提交",
            rows.length === 1 ? "{0} loaded commit" : "{0} loaded commits",
            rows.length,
          )}
          {term &&
            uiText(
              " · {0} 个匹配",
              " · Matches: {0}",
              rows.filter((row) =>
                (row.subject + row.sha + row.author).toLowerCase().includes(term),
              ).length,
            )}
        </span>
        <span>
          {term
            ? uiText(
                "未匹配提交已淡化，分支关系保持完整",
                "Unmatched commits are dimmed. Branch connections remain visible.",
              )
            : uiText("按拓扑顺序 · 分叉与合并关系", "Topological order · Branches and merges")}
        </span>
      </div>
      <div className="git-graph-layout">
        <section className="git-graph-history" aria-label={uiText("提交关系图", "Commit graph")}>
          <Loading result={graph} />
          <div className="git-graph-columns">
            <span style={{ width: width * 14 + 6 }}>{uiText("关系", "Graph")}</span>
            <span>{uiText("提交与分支", "Commits and branches")}</span>
            <span>{uiText("提交", "Commit")}</span>
          </div>
          <div
            className="git-commit-list git-pane-scroll"
            role="region"
            aria-label={uiText("提交列表", "Commit list")}
            tabIndex={0}
            onKeyDown={(event) => {
              if (!(event.target as Element).matches(".git-commit-row")) return;
              const buttons: any[] = [...event.currentTarget.querySelectorAll(".git-commit-row")];
              const current = buttons.indexOf(event.target);
              const next =
                event.key === "ArrowDown"
                  ? Math.min(current + 1, buttons.length - 1)
                  : event.key === "ArrowUp"
                    ? Math.max(0, current - 1)
                    : event.key === "Home"
                      ? 0
                      : event.key === "End"
                        ? buttons.length - 1
                        : -1;
              if (next < 0) return;
              event.preventDefault();
              buttons[next]?.focus();
            }}
          >
            {!rows.length && !graph.busy && !graph.error && (
              <p className="git-empty">
                {uiText("此仓库还没有提交", "This repository has no commits yet")}
              </p>
            )}
            {rows.map((row) => (
              <div
                key={row.sha}
                className="git-graph-entry"
                data-selected={selected === row.sha}
                data-dimmed={
                  !!term && !(row.subject + row.sha + row.author).toLowerCase().includes(term)
                }
              >
                <UiButton
                  type="button"
                  className="git-commit-row"
                  aria-pressed={selected === row.sha}
                  onClick={() => choose(row.sha)}
                >
                  <Lanes row={row} width={width} />
                  <span className="git-commit-copy">
                    <strong>{row.subject || uiText("无提交说明", "No commit message")}</strong>
                    <small>
                      {row.author} · {formatDate(row.date)}
                    </small>
                  </span>
                  <code>{shortHash(row.sha)}</code>
                </UiButton>
                {!!row.refs && (
                  <div className="git-graph-refs" style={{ paddingInlineStart: width * 14 + 26 }}>
                    {String(row.refs)
                      .split(", ")
                      .map((ref) => (
                        <UiButton
                          type="button"
                          key={ref}
                          onClick={() => (ref.startsWith("HEAD") ? choose(row.sha) : onRef(ref))}
                        >
                          {ref}
                        </UiButton>
                      ))}
                  </div>
                )}
              </div>
            ))}
            {graph.hasMore && (
              <UiButton
                type="button"
                className="git-more"
                disabled={graph.busy}
                onClick={graph.more}
              >
                {graph.busy
                  ? uiText("正在加载…", "Loading…")
                  : uiText("载入更早提交", "Load earlier commits")}
              </UiButton>
            )}
            {!!rows.length && !graph.hasMore && !graph.busy && (
              <p className="git-empty">
                {uiText("已到达此范围的历史起点", "Beginning of history for this range")}
              </p>
            )}
          </div>
        </section>
        <SplitHandle
          label={uiText("调整提交图和提交详情列宽", "Resize the commit graph and details")}
          minimumLeft={260}
          minimumRight={280}
        />
        <section
          className="git-graph-details"
          aria-label={uiText("所选提交详情", "Selected commit details")}
        >
          {commit ? (
            <>
              <header className="git-selected-commit">
                <div className="git-detail-controls">
                  <UiButton
                    type="button"
                    className="git-compact-back git-quiet"
                    onClick={() => setStep("list")}
                  >
                    <ArrowLeft size={14} />
                    {uiText("返回提交图", "Back to commit graph")}
                  </UiButton>
                  <span className="git-state-label">
                    {commit.parents.length > 1 ? (
                      <GitMerge size={14} />
                    ) : (
                      <GitCommitHorizontal size={14} />
                    )}{" "}
                    {commit.parents.length > 1
                      ? uiText("合并提交", "Merge commit")
                      : uiText("提交详情", "Commit details")}
                  </span>
                  <ToolIconButton
                    className="git-icon git-quiet git-close-detail"
                    tooltip={uiText("关闭提交详情", "Close commit details")}
                    onClick={() => {
                      setClosed(true);
                      setStep("list");
                    }}
                  >
                    <X size={14} />
                  </ToolIconButton>
                </div>
                <h2>{commit.subject || uiText("无提交说明", "No commit message")}</h2>
                <p>
                  {commit.author} · {formatDate(commit.date)}
                </p>
                <div className="git-selected-sha">
                  <code>{commit.sha}</code>
                  <ToolIconButton
                    className="git-icon git-quiet"
                    tooltip={uiText("复制完整提交 SHA", "Copy full commit SHA")}
                    onClick={async () => {
                      try {
                        await navigator.clipboard.writeText(commit.sha);
                        setCopyError("");
                      } catch {
                        setCopyError(
                          uiText(
                            "无法访问剪贴板，请选择 SHA 手动复制。",
                            "Clipboard access failed. Select the SHA and copy it manually.",
                          ),
                        );
                      }
                    }}
                  >
                    <Copy size={14} />
                  </ToolIconButton>
                </div>
                {copyError && <p role="status">{copyError}</p>}
                {!!commit.parents.length && (
                  <div className="git-parent-links">
                    <span>{uiText("父提交", "Parent commits")}</span>
                    {commit.parents.map((parent, i) => (
                      <UiButton
                        type="button"
                        key={parent}
                        className="git-quiet"
                        onClick={() => choose(parent)}
                      >
                        {shortHash(parent)}
                        {commit.parents.length > 1 && i === 0 && (
                          <small>{uiText("第一父提交", "First parent")}</small>
                        )}
                      </UiButton>
                    ))}
                  </div>
                )}
                <div className="git-actions">
                  {!!commit.parents.length && (
                    <UiButton
                      type="button"
                      onClick={() => onCompare(commit.parents[0], commit.sha)}
                    >
                      <ArrowLeftRight size={14} />
                      {uiText("与父提交比较", "Compare with parent commit")}
                    </UiButton>
                  )}
                  {onReview && (
                    <UiButton type="button" onClick={() => onReview(repo.branch)}>
                      <GitBranch size={14} />
                      {uiText("当前分支请求", "Current branch request")}
                    </UiButton>
                  )}
                </div>
                {commit.parents.length > 1 && (
                  <p className="git-first-parent-note">
                    {uiText(
                      "合并提交的文件变化，相对第一父提交显示。",
                      "Merge commit changes are shown relative to the first parent.",
                    )}
                  </p>
                )}
              </header>
              <FileChanges
                key={commit.sha}
                read={read}
                action="commitDiff"
                args={{ target: commit.sha }}
                revision={revision}
                drilldown
                onFileOpen={(open) => setStep(open ? "diff" : "detail")}
              />
            </>
          ) : (
            <div className="git-pane-empty">
              <Loading result={extra} />
              <GitGraph size={20} />
              <p>
                {uiText(
                  "选择提交查看详情与变更文件",
                  "Select a commit to view its details and changed files",
                )}
              </p>
            </div>
          )}
        </section>
      </div>
    </div>
  );
}

export function OpenDiffButton({ read, action, args }: any) {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  return (
    <span className="git-open-diff">
      <UiButton
        type="button"
        className="secondary"
        loading={pending}
        disabled={pending}
        onClick={async () => {
          setError("");
          setPending(true);
          try {
            await read("openDiff", { ...args, action });
          } catch (error) {
            setError(errorText(error));
          } finally {
            setPending(false);
          }
        }}
      >
        <FileDiff size={15} aria-hidden="true" />
        {pending
          ? uiText("正在打开差异…", "Opening diff…")
          : uiText("在编辑器中查看差异", "View diff in editor")}
      </UiButton>
      {error && <MessageFeedback>{error}</MessageFeedback>}
    </span>
  );
}

export function DiffHeader({ read, action, args }: any) {
  const path = args.previous ? args.previous + " → " + args.path : args.path;
  return (
    <header className="git-diff-header">
      <p className="git-path" title={path}>
        {path}
      </p>
      <OpenDiffButton read={read} action={action} args={args} />
    </header>
  );
}

export function FileChanges({ read, action, args, revision, drilldown = false, onFileOpen }: any) {
  const [fileOpen, setFileOpen] = useState(false);
  const [selection, setSelection] = useState("");
  const result = useRead(read, action, args, revision);
  const files = result.value?.files ?? [];
  const isCompare = action === "compare";
  const file = files.find((item) => item.path === selection) ?? files[0];
  const range =
    isCompare && result.value
      ? { base: result.value.base, target: result.value.target, mode: "direct" }
      : args;
  const diff = useRead(
    read,
    file && (!drilldown || fileOpen) ? action : "",
    { ...range, path: file?.path, previous: file?.previous },
    revision,
  );
  return (
    <div
      className="git-diff-files git-compare-results"
      data-drilldown={drilldown || undefined}
      data-file-open={fileOpen || undefined}
      aria-busy={result.busy || diff.busy}
    >
      <Loading result={result} />
      {result.value && (
        <>
          <div className="git-diff-count">
            <span>
              {uiText(
                "{0} 个变更文件",
                files.length === 1 ? "{0} changed file" : "{0} changed files",
                files.length,
              )}
            </span>
            {isCompare && (
              <span className="git-diff-range">
                {result.value.base && (
                  <>
                    <code title={result.value.base}>{shortHash(result.value.base)}</code>
                    <ArrowRight size={13} aria-label={uiText("至", "to")} />
                  </>
                )}
                <code title={result.value.target}>{shortHash(result.value.target)}</code>
              </span>
            )}
            {drilldown && fileOpen && (
              <UiButton
                type="button"
                className="git-file-back git-quiet"
                onClick={() => {
                  setFileOpen(false);
                  onFileOpen?.(false);
                }}
              >
                <ArrowLeft size={14} aria-hidden="true" />
                {uiText("返回变更文件", "Back to changed files")}
              </UiButton>
            )}
          </div>
          {files.length > 0 ? (
            <div className="git-diff-body">
              <div
                className="git-diff-list git-pane-scroll"
                role="region"
                aria-label={uiText("变更文件", "Changed files")}
                tabIndex={0}
              >
                {files.map((item) => (
                  <UiButton
                    type="button"
                    key={item.path}
                    title={item.path}
                    className="git-diff-item"
                    aria-label={item.previous ? item.previous + " → " + item.path : item.path}
                    aria-pressed={file?.path === item.path}
                    onClick={() => {
                      setSelection(item.path);
                      setFileOpen(true);
                      onFileOpen?.(true);
                    }}
                  >
                    <code className="git-file-status" data-status={item.status[0]}>
                      {item.status}
                    </code>
                    <span className="git-diff-file-copy">
                      <strong>{item.path.split("/").at(-1)}</strong>
                      <small>
                        {item.previous ? item.previous + " → " : ""}
                        {item.path.includes("/")
                          ? item.path.slice(0, item.path.lastIndexOf("/"))
                          : uiText("项目根目录", "Project root")}
                      </small>
                    </span>
                  </UiButton>
                ))}
              </div>
              <SplitHandle
                label={uiText(
                  "调整变更文件和比较结果列宽",
                  "Resize the changed file list and comparison",
                )}
                minimumLeft={140}
                minimumRight={220}
              />
              {file && (
                <div className="git-diff-preview">
                  <DiffHeader
                    key={"header:" + file.path}
                    read={read}
                    action={action}
                    args={{ ...range, path: file.path, previous: file.previous }}
                  />
                  <Loading result={diff} />
                  {diff.value && (
                    <Patch
                      key={"patch:" + file.path}
                      value={diff.value.patch}
                      truncated={diff.value.truncated}
                      compact
                    />
                  )}
                </div>
              )}
            </div>
          ) : (
            <CompareState icon={Check} title={uiText("没有文件差异", "No file differences")} />
          )}
        </>
      )}
    </div>
  );
}

function CompareState({ icon: Icon, title, children }: any) {
  return (
    <div className="git-compare-state" role="status">
      <span className="git-state-icon">
        <Icon size={18} strokeWidth={1.7} aria-hidden="true" />
      </span>
      <div>
        <strong>{title}</strong>
        {children && <p>{children}</p>}
      </div>
    </div>
  );
}

const compareModes: any[] = [
  {
    value: "direct",
    get label() {
      return uiText("直接比较", "Direct comparison");
    },
  },
  {
    value: "mergeBase",
    get label() {
      return uiText("从合并基点", "From merge base");
    },
  },
];

function RefField({ label, value, onChange, refs, head, disabled }: any) {
  const [manual, setManual] = useState(false);
  const options: any[] = [
    ...(head
      ? [{ value: "HEAD", label: "HEAD", group: uiText("当前提交", "Current commit") }]
      : []),
    ...refs.map((ref) => ({
      value: ref.name,
      label: ref.name,
      group: ref.ref.startsWith("refs/heads/")
        ? uiText("本地分支", "Local branch")
        : ref.ref.startsWith("refs/remotes/")
          ? uiText("远程分支", "Remote branch")
          : uiText("标签", "Tags"),
    })),
  ];
  if (value && !options.some((option) => option.value === value))
    options.unshift({ value, label: value, group: uiText("当前引用", "Current ref") });
  options.push({
    value: "lumo:custom",
    label: uiText("输入引用或提交哈希…", "Enter a ref or commit hash…"),
    group: uiText("其他", "Custom"),
  });

  return (
    <div className="git-ref-field">
      <span>{label}</span>
      {manual ? (
        <div className="git-manual-ref">
          <UiInput
            autoFocus
            aria-label={label}
            value={value}
            onChange={(event) => onChange(event.target.value)}
          />
          <UiButton type="button" onClick={() => setManual(false)}>
            {uiText("选择", "Select")}
          </UiButton>
        </div>
      ) : (
        <Select
          label={label}
          value={value}
          placeholder={uiText("选择引用", "Choose ref")}
          options={options}
          disabled={disabled}
          onValueChange={(next) => {
            if (next === "lumo:custom") setManual(true);
            else onChange(next);
          }}
        />
      )}
    </div>
  );
}

export function Compare({ read, revision, initial, repo }: any) {
  const refs = useRead(read, "refs", {}, revision);
  const [base, setBase] = useState(initial?.base || repo.upstream || "");
  const [target, setTarget] = useState(initial?.target || (repo.head ? "HEAD" : ""));
  const [mode, setMode] = useState("direct");
  const [submission, setSubmission] = useState(() => {
    const base = initial?.base || repo.upstream;
    const target = initial?.target || (repo.head ? "HEAD" : "");
    return base && target ? { args: { base, target, mode: "direct" }, attempt: 0 } : null;
  });
  return (
    <section className="git-card git-compare" aria-label={uiText("比较", "Compare")}>
      <header className="git-card-title git-compare-title">
        <h2>{uiText("比较引用", "Refs to compare")}</h2>
      </header>
      <form
        className="git-compare-form"
        onSubmit={(event) => {
          event.preventDefault();
          setSubmission((previous) => ({
            args: { base: base.trim(), target: target.trim(), mode },
            attempt: (previous?.attempt ?? 0) + 1,
          }));
        }}
      >
        <RefField
          label={uiText("基准", "Base")}
          value={base}
          onChange={setBase}
          refs={refs.value ?? []}
          head={repo.head}
        />
        <ToolIconButton
          className="git-swap"
          tooltip={uiText("交换基准与目标", "Swap base and target")}
          onClick={() => {
            setBase(target);
            setTarget(base);
          }}
        >
          <ArrowLeftRight size={16} aria-hidden="true" />
        </ToolIconButton>
        <RefField
          label={uiText("目标", "Target")}
          value={target}
          onChange={setTarget}
          refs={refs.value ?? []}
          head={repo.head}
        />
        <div className="git-mode-field">
          <span>{uiText("范围", "Range")}</span>
          <Select
            label={uiText("范围", "Range")}
            value={mode}
            onValueChange={setMode}
            options={compareModes}
          />
        </div>
        <UiButton type="submit" disabled={!base.trim() || !target.trim()} className="git-primary">
          {uiText("比较", "Compare")}
        </UiButton>
      </form>
      {submission ? (
        <FileChanges
          key={submission.attempt}
          read={read}
          action="compare"
          args={submission.args}
          revision={revision}
        />
      ) : (
        <CompareState icon={FileDiff} title={uiText("选择两个引用", "Choose two refs")}>
          {uiText("可输入分支、标签或提交哈希", "Enter a branch, tag, or commit hash")}
        </CompareState>
      )}
    </section>
  );
}

const statuses: Record<string, any> = {
  get succeeded() {
    return uiText("完成", "Complete");
  },
  get failed() {
    return uiText("失败", "Failed");
  },
  get interrupted() {
    return uiText("中断", "Interrupted");
  },
  get cancelled() {
    return uiText("已取消", "Canceled");
  },
  get running() {
    return uiText("运行中", "Running");
  },
};

export function History({ read, revision, context, onCompare, run }: any) {
  const entries = useRead(read, "history", {}, revision);
  const [selection, setSelection] = useState("");
  const [step, setStep] = useState("list");
  const entry = entries.value?.find((row) => row.runId === selection) ?? entries.value?.[0];
  const changed = entry?.before && entry?.after && entry.before !== entry.after;
  return (
    <div className="git-split git-history-layout" data-step={step}>
      <section
        className="git-card git-agent-history"
        aria-label={uiText("Agent 历史", "Agent history")}
      >
        <header className="git-card-title">
          <h2>{uiText("Agent 历史", "Agent history")}</h2>
          <label className="git-check">
            <UiCheckbox
              checked={context.recording}
              disabled={!context.canWrite}
              onChange={(e) => run("recordingSet", { enabled: e.target.checked })}
            />
            {uiText("记录执行", "Record execution")}
          </label>
        </header>
        <div
          className="git-pane-scroll"
          role="region"
          aria-label={uiText("执行记录", "Execution history")}
          tabIndex={0}
        >
          <Loading result={entries} />
          {entries.value?.length === 0 && (
            <p className="git-empty">
              {uiText(
                "此工作区暂无 Agent 执行记录",
                "No Agent execution records in this workspace",
              )}
            </p>
          )}
          {entries.value?.map((row) => (
            <UiButton
              type="button"
              className="git-run git-activity-row"
              key={row.runId}
              aria-pressed={entry?.runId === row.runId}
              onClick={() => {
                setSelection(row.runId);
                setStep("detail");
              }}
            >
              <GitCommitHorizontal size={16} aria-hidden="true" />
              <div>
                <strong>{row.agent}</strong>{" "}
                <span className="git-run-state" data-status={row.status}>
                  {statuses[row.status] || row.status}
                </span>
                <p title={row.sessionId}>
                  {formatDate(row.finishedAt)} · {row.sessionId.slice(0, 12)}
                </p>
              </div>
            </UiButton>
          ))}
        </div>
      </section>
      <SplitHandle
        label={uiText("调整 Agent 历史和执行详情列宽", "Resize Agent history and details")}
      />
      <section
        className="git-card git-inspect git-activity-inspector"
        aria-label={uiText("执行详情", "Execution details")}
      >
        <header className="git-card-title">
          <UiButton
            type="button"
            className="git-compact-back git-quiet"
            onClick={() => setStep("list")}
          >
            <ArrowLeft size={14} />
            {uiText("执行记录", "Execution history")}
          </UiButton>
          <h2>{uiText("执行详情", "Execution details")}</h2>
        </header>
        {entry ? (
          <>
            <div className="git-detail">
              <p className="git-history-scope">
                {uiText(
                  "记录任务开始与结束时观测到的 HEAD。同一时段的其他提交也可能包含在比较中。",
                  "Shows the HEAD observed before and after the task. The comparison may include other commits made during the same period.",
                )}
              </p>
              <h3>{entry.agent}</h3>
              <p>
                {formatDate(entry.finishedAt)} · {statuses[entry.status] || entry.status}
              </p>
              <div className="git-run-hashes">
                <GitBranch size={14} aria-hidden="true" />
                <code>
                  {shortHash(entry.before)} → {shortHash(entry.after)}
                </code>
              </div>
              {changed && (
                <UiButton type="button" onClick={() => onCompare(entry.before, entry.after)}>
                  {uiText("比较前后提交", "Compare before and after")}
                </UiButton>
              )}
            </div>
            {changed ? (
              <FileChanges
                key={entry.runId}
                read={read}
                action="compare"
                args={{ base: entry.before, target: entry.after, mode: "direct" }}
                revision={revision}
              />
            ) : (
              <p className="git-empty">
                {uiText(
                  "执行前后没有可比较的提交",
                  "There are no commits to compare before and after the run",
                )}
              </p>
            )}
          </>
        ) : (
          <div className="git-pane-empty">
            {uiText("选择一次执行查看详情", "Select a run to view its details")}
          </div>
        )}
      </section>
    </div>
  );
}
