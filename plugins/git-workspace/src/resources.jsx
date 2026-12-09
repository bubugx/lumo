import { ArrowLeftRight, ArrowRight, Check, FileDiff, GitBranch, GitCommitHorizontal, GitGraph } from "lucide-react";
import { Select } from "@lumo/ui/select";
import { useEffect, useMemo, useState } from "react";
import { graphRows } from "./graph.js";
import { shortHash, errorText } from "./git.js";
import { Patch } from "./patch.jsx";
import { SplitHandle } from "./SplitHandle.jsx";

export function useRead(read, action, args, revision) {
  const serialized = JSON.stringify(args);
  const identity = action ? JSON.stringify([action, serialized]) : "";
  const [result, setResult] = useState({});
  useEffect(() => {
    if (!identity) return;
    let active = true;
    read(action, JSON.parse(serialized)).then(
      value => { if (active) setResult({ identity, value }); },
      error => {
        if (active) setResult(previous => previous.identity === identity && "value" in previous
          ? previous : { identity, error: errorText(error) });
      },
    );
    return () => { active = false; };
  }, [read, identity, action, serialized, revision]);
  return result.identity === identity ? result : { busy: !!identity };
}

export function Loading({ result }) {
  if (result.error) return <p className="git-error" role="alert">{result.error}</p>;
  if (result.busy) return <p className="git-empty" role="status">正在读取 Git…</p>;
  return null;
}

const date = new Intl.DateTimeFormat("zh-CN", { dateStyle: "medium", timeStyle: "short" });
const formatDate = value => Number.isNaN(new Date(value).getTime()) ? "" : date.format(new Date(value));

function Lanes({ row, width }) {
  const x = column => 9 + 14 * column;
  return <svg className="git-lanes" width={width * 14 + 6} height="48" aria-hidden="true">
    {row.edges.map(({ from, to, color, through, top }, index) => {
      const start = x(from), end = x(to);
      const fromY = through || top ? 0 : 24;
      const toY = top ? 24 : 48;
      return <path key={index} d={start === end ? "M" + start + " " + fromY + "V" + toY :
        "M" + start + " " + fromY + " C" + start + " " + (fromY + 14) + " " + end + " " + (toY - 14) + " " + end + " " + toY}
        className={"lane-" + color % 5} />;
    })}
    <circle cx={x(row.column)} cy={24} r={row.parents.length > 1 ? 5 : 4} className={"lane-" + row.color % 5} />
  </svg>;
}

export function Graph({ read, revision, onCompare }) {
  const [limit, setLimit] = useState(80);
  const [selected, setSelected] = useState("");
  const graph = useRead(read, "graph", { limit }, revision);
  const rows = useMemo(() => graphRows(graph.value?.commits ?? []), [graph.value]);
  const width = Math.max(1, ...rows.map(row => row.width));
  const commit = rows.find(row => row.sha === selected) ?? rows[0];
  return <div className="git-split graph-area">
    <section className="git-card git-graph" aria-label="提交图">
      <header className="git-card-title"><h2>提交图</h2><span>{rows.length ? rows.length + " 个提交" : ""}</span></header>
      <Loading result={graph} />
      {graph.value && !rows.length && <p className="git-empty">此仓库还没有提交</p>}
      {rows.length > 0 && <div className="git-commit-list git-pane-scroll" role="region" aria-label="提交列表" tabIndex={0}>
        {rows.map(row => <button key={row.sha} type="button" className="git-commit-row"
          aria-pressed={commit?.sha === row.sha} onClick={() => setSelected(row.sha)}>
          <Lanes row={row} width={width} />
          <span className="git-commit-copy">
            <strong>{row.subject || "无提交说明"}</strong>
            <span>{row.author} · {formatDate(row.date)}
              {row.refs && <span className="git-ref" title={row.refs}>{row.refs}</span>}
            </span>
          </span>
          <code>{shortHash(row.sha)}</code>
        </button>)}
      </div>}
      {graph.value?.hasMore && limit < 160 && <button type="button" className="git-more" onClick={() => setLimit(160)}>显示更多提交</button>}
      {graph.value?.hasMore && limit === 160 && <p className="git-empty">显示最近 160 个提交</p>}
    </section>
    <SplitHandle label="调整提交图和提交详情列宽" />
    <section className="git-card git-inspect" aria-label="提交详情">
      <header className="git-card-title"><h2>提交详情</h2>{commit && <code>{shortHash(commit.sha)}</code>}</header>
      {commit ? <>
        <div className="git-detail">
          <h3>{commit.subject}</h3>
          <p>{commit.author} · {formatDate(commit.date)}</p>
          {commit.parents.length > 0 && <p>父提交 {commit.parents.map(shortHash).join(" · ")}</p>}
          {commit.parents.length > 0 && <button type="button" onClick={() => onCompare(commit.parents[0], commit.sha)}>在比较中打开</button>}
        </div>
        <FileChanges key={commit.sha} read={read} action="commitDiff" args={{ target: commit.sha }} revision={revision} />
      </> : <div className="git-pane-empty"><GitGraph size={20} aria-hidden="true" /><p>选择提交以查看变更</p></div>}
    </section>
  </div>;
}

export function OpenDiffEditor({ read, action, args, disabled }) {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  return <div className="git-open-diff">
    <button type="button" disabled={disabled || pending}
      onClick={async () => {
        setError("");
        setPending(true);
        try { await read("openDiff", { ...args, action }); }
        catch (error) { setError(errorText(error)); }
        finally { setPending(false); }
      }}><FileDiff size={15} aria-hidden="true"/>{pending ? "正在打开差异…" : "在编辑器中查看差异"}</button>
    {error && <p className="git-error" role="alert">{error}</p>}
  </div>;
}

export function FileChanges({ read, action, args, revision }) {
  const [selection, setSelection] = useState("");
  const result = useRead(read, action, args, revision);
  const files = result.value?.files ?? [];
  const isCompare = action === "compare";
  const file = files.find(item => item.path === selection) ?? files[0];
  const range = isCompare && result.value
    ? { base: result.value.base, target: result.value.target, mode: "direct" }
    : args;
  const diff = useRead(read, file ? action : "", { ...range, path: file?.path, previous: file?.previous }, revision);
  return <div className={isCompare ? "git-diff-files git-compare-results" : "git-diff-files"} aria-busy={result.busy || diff.busy}>
    <Loading result={result} />
    {result.value && <>
      <div className="git-diff-count">
        <span>{files.length} 个变更文件</span>
        <span className="git-diff-range">
          {result.value.base && <><code title={result.value.base}>{shortHash(result.value.base)}</code><ArrowRight size={13} aria-label="至" /></>}
          <code title={result.value.target}>{shortHash(result.value.target)}</code>
        </span>
      </div>
      {files.length > 0 ? <div className="git-diff-body">
        <div className="git-diff-list git-pane-scroll" role="region" aria-label="变更文件" tabIndex={0}>
          {files.map(item => <button type="button" key={item.path} title={item.path} className="git-diff-item"
            aria-pressed={file?.path === item.path} onClick={() => setSelection(item.path)}>
            <code className="git-file-status" data-status={item.status[0]}>{item.status}</code>
            <span>{item.previous ? item.previous + " → " : ""}{item.path}</span>
          </button>)}
        </div>
        {isCompare && <SplitHandle label="调整变更文件和比较结果列宽" minimumRight={220} />}
        {file && <div className="git-diff-preview">
          <p className="git-path" title={file.path}>{file.path}</p>
          <OpenDiffEditor key={file.path} read={read} action={action} args={{ ...range, path: file.path, previous: file.previous }} />
          <Loading result={diff} />
          {diff.value && <Patch key={file.path} value={diff.value.patch} truncated={diff.value.truncated} compact />}
        </div>}
      </div> : <CompareState icon={Check} title="没有文件差异" />}
    </>}
  </div>;
}

function CompareState({ icon: Icon, title, children }) {
  return <div className="git-compare-state" role="status">
    <span className="git-state-icon"><Icon size={18} strokeWidth={1.7} aria-hidden="true" /></span>
    <div><strong>{title}</strong>{children && <p>{children}</p>}</div>
  </div>;
}

const compareModes = [
  { value: "direct", label: "直接比较" },
  { value: "mergeBase", label: "从合并基点" },
];

function RefField({ label, value, onChange, refs, head, disabled }) {
  const [manual, setManual] = useState(false);
  const options = [
    ...(head ? [{ value: "HEAD", label: "HEAD", group: "当前提交" }] : []),
    ...refs.map(ref => ({
      value: ref.name,
      label: ref.name,
      group: ref.ref.startsWith("refs/heads/") ? "本地分支" : ref.ref.startsWith("refs/remotes/") ? "远程分支" : "标签",
    })),
  ];
  if (value && !options.some(option => option.value === value)) options.unshift({ value, label: value, group: "当前引用" });
  options.push({ value: "lumo:custom", label: "输入引用或提交哈希…", group: "其他" });

  return <div className="git-ref-field">
    <span>{label}</span>
    {manual ? <div className="git-manual-ref">
      <input autoFocus aria-label={label} value={value} onChange={event => onChange(event.target.value)} />
      <button type="button" onClick={() => setManual(false)}>选择</button>
    </div> : <Select label={label} value={value} placeholder="选择引用" options={options} disabled={disabled}
      onValueChange={next => { if (next === "lumo:custom") setManual(true); else onChange(next); }} />}
  </div>;
}

export function Compare({ read, revision, initial, repo }) {
  const refs = useRead(read, "refs", {}, revision);
  const [base, setBase] = useState(initial?.base || repo.upstream || "");
  const [target, setTarget] = useState(initial?.target || (repo.head ? "HEAD" : ""));
  const [mode, setMode] = useState("direct");
  const [submission, setSubmission] = useState(() => {
    const base = initial?.base || repo.upstream;
    const target = initial?.target || (repo.head ? "HEAD" : "");
    return base && target ? { args: { base, target, mode: "direct" }, attempt: 0 } : null;
  });
  return <section className="git-card git-compare" aria-label="比较">
    <header className="git-card-title git-compare-title">
      <h2>比较引用</h2>
    </header>
    <form className="git-compare-form" onSubmit={event => {
      event.preventDefault();
      setSubmission(previous => ({
        args: { base: base.trim(), target: target.trim(), mode },
        attempt: (previous?.attempt ?? 0) + 1,
      }));
    }}>
      <RefField label="基准" value={base} onChange={setBase} refs={refs.value ?? []} head={repo.head} />
      <button className="git-swap" type="button" aria-label="交换基准与目标" title="交换基准与目标" onClick={() => { setBase(target); setTarget(base); }}><ArrowLeftRight size={16} aria-hidden="true" /></button>
      <RefField label="目标" value={target} onChange={setTarget} refs={refs.value ?? []} head={repo.head} />
      <div className="git-mode-field"><span>范围</span><Select label="范围" value={mode} onValueChange={setMode} options={compareModes} /></div>
      <button type="submit" disabled={!base.trim() || !target.trim()} className="git-primary">比较</button>
    </form>
    {submission
      ? <FileChanges key={submission.attempt} read={read} action="compare" args={submission.args} revision={revision} />
      : <CompareState icon={FileDiff} title="选择两个引用">可输入分支、标签或提交哈希</CompareState>}
  </section>;
}

const statuses = { succeeded: "完成", failed: "失败", interrupted: "中断", cancelled: "已取消", running: "运行中" };

export function History({ read, revision, context, onCompare, run }) {
  const entries = useRead(read, "history", {}, revision);
  const [selection, setSelection] = useState("");
  const entry = entries.value?.find(row => row.runId === selection) ?? entries.value?.[0];
  const changed = entry?.before && entry?.after && entry.before !== entry.after;
  return <div className="git-split git-history-layout">
    <section className="git-card git-agent-history" aria-label="Agent 历史">
    <header className="git-card-title"><h2>Agent 历史</h2>
      <label className="git-check"><input type="checkbox" checked={context.recording} disabled={!context.canWrite}
        onChange={e => run("recordingSet", { enabled: e.target.checked })} />记录执行</label>
    </header>
    <div className="git-pane-scroll" role="region" aria-label="执行记录" tabIndex={0}>
    <Loading result={entries} />
    {entries.value?.length === 0 && <p className="git-empty">此工作区暂无 Agent 执行记录</p>}
    {entries.value?.map(row => <button type="button" className="git-run git-activity-row" key={row.runId} aria-pressed={entry?.runId === row.runId} onClick={() => setSelection(row.runId)}>
      <GitCommitHorizontal size={16} aria-hidden="true" />
      <div><strong>{row.agent}</strong> <span className="git-run-state" data-status={row.status}>{statuses[row.status] || row.status}</span>
        <p title={row.sessionId}>{formatDate(row.finishedAt)} · {row.sessionId.slice(0, 12)}</p></div>
    </button>)}
    </div>
    </section>
    <SplitHandle label="调整 Agent 历史和执行详情列宽" />
    <section className="git-card git-inspect git-activity-inspector" aria-label="执行详情">
      <header className="git-card-title"><h2>执行详情</h2></header>
      {entry ? <>
        <div className="git-detail">
          <h3>{entry.agent}</h3>
          <p>{formatDate(entry.finishedAt)} · {statuses[entry.status] || entry.status}</p>
          <div className="git-run-hashes"><GitBranch size={14} aria-hidden="true" /><code>{shortHash(entry.before)} → {shortHash(entry.after)}</code></div>
          {changed && <button type="button" onClick={() => onCompare(entry.before, entry.after)}>比较前后提交</button>}
        </div>
        {changed
          ? <FileChanges key={entry.runId} read={read} action="compare" args={{ base: entry.before, target: entry.after, mode: "direct" }} revision={revision} />
          : <p className="git-empty">执行前后没有可比较的提交</p>}
      </> : <div className="git-pane-empty">选择一次执行查看详情</div>}
    </section>
  </div>;
}
