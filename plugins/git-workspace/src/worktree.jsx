import { useRef, useState } from "react";
import { Check, File, FileDiff, GitBranch, Minus, Plus } from "lucide-react";
import { changes, shortHash } from "./git.js";
import { Loading, useRead } from "./resources.jsx";
import { Patch } from "./patch.jsx";

const states = { M: "已修改", A: "新增", D: "已删除", R: "已重命名", C: "已复制", U: "冲突", T: "类型变更", "?": "未跟踪" };
function FileGroup({ files, section, selection, setSelection, canWrite, operate, busy }) {
  const staged = section === "index";
  const verb = staged ? "取消暂存" : "暂存";
  const pathsFor = file => file.previous && (file[section] === "R" || file[section] === "C")
    ? [file.path, file.previous] : [file.path];
  const eligible = files.filter(file => !file.conflict);
  const paths = [...new Set(eligible.flatMap(pathsFor))];
  return <section className="git-file-group">
    <div className="git-group-heading">
      <h3>{staged ? "已暂存" : "工作区变更"} <span>{files.length}</span></h3>
      {eligible.length > 1 && paths.length <= 500 && canWrite && <button type="button" className="git-quiet" disabled={busy}
        onClick={() => operate(staged ? "unstage" : "stage", { paths })}>{verb}全部</button>}
    </div>
    {files.map(file => {
      const flag = file.conflict ? "U" : file[section];
      const parentEnd = file.path.lastIndexOf("/");
      return <div className="git-file-row" key={file.path}>
        <button type="button" className="git-file-link" title={file.path} aria-label={file.path} aria-pressed={selection?.path === file.path && selection.section === section}
          onClick={() => setSelection({ path: file.path, section })}>
          <File size={15} aria-hidden="true" />
          <span className="git-file-copy"><span>{file.path.slice(parentEnd + 1)}</span>
            {parentEnd >= 0 && <small>{file.path.slice(0, parentEnd)}</small>}
          </span>
          <code className="git-file-status" data-status={flag} aria-label={states[flag]} title={states[flag]}>{flag}</code>
        </button>
        {canWrite && <button type="button" className="git-icon git-quiet" title={verb + " " + file.path}
          aria-label={verb + " " + file.path} disabled={busy}
          onClick={() => operate(staged ? "unstage" : "stage", { paths: pathsFor(file) })}>{staged ? <Minus size={16} /> : <Plus size={16} />}</button>}
      </div>;
    })}
  </section>;
}

export function Worktree({ repo, context, read, revision, busy, operate }) {
  const [selection, select] = useState(null);
  const [message, setMessage] = useState("");
  const preview = useRef(null);
  const { index, tree } = changes(repo.files);
  const file = selection && (selection.section === "index" ? index : tree).find(file => file.path === selection.path);
  const section = selection?.section === "tree" && file?.index === "?" ? "untracked" : selection?.section;
  const diff = useRead(read, file ? "diff" : "", { path: file?.path, previous: file?.previous, section }, revision);
  function selectFile(next) {
    select(next);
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
  return <div className="git-split git-worktree">
    <section className="git-card git-files" aria-label="本地变更">
      <header className="git-card-title"><h2>本地变更</h2><span>{repo.files.length} 个文件</span></header>
      <div className="git-file-scroll git-pane-scroll" role="region" aria-label="变更文件列表" tabIndex={0}>
        <FileGroup files={index} section="index" selection={selection} setSelection={selectFile} operate={operate} canWrite={context.canWrite} busy={busy} />
        <FileGroup files={tree} section="tree" selection={selection} setSelection={selectFile} operate={operate} canWrite={context.canWrite} busy={busy} />
      </div>
      {context.canWrite && <form className="git-commit-form" onSubmit={commit}>
        <div className="git-commit-composer">
          <textarea aria-label="提交说明" required rows={2} maxLength={10000} value={message}
            onChange={e => setMessage(e.target.value)} placeholder="填写提交说明…" />
          <button type="submit" className="git-primary" disabled={busy || !message.trim() || !index.length || repo.files.some(file => file.conflict)}>提交已暂存文件</button>
        </div>
      </form>}
    </section>
    <section className="git-card git-inspect" aria-label="文件差异" ref={preview}>
      <header className="git-card-title"><h2>文件差异</h2>{file && <span>{section === "index" ? "已暂存" : "工作区"}</span>}</header>
      {file ? <>
        <p className="git-path" title={file.previous ? file.previous + " → " + file.path : file.path}>{file.previous ? file.previous + " → " : ""}{file.path}</p>
        <Loading result={diff} />
        {diff.value && <Patch key={section + ":" + file.path} value={diff.value.patch} truncated={diff.value.truncated} compact />}
    </> : <div className="git-pane-empty">
      {repo.files.length ? <FileDiff size={20} aria-hidden="true" /> : <Check size={20} aria-hidden="true" />}
      <p>{repo.files.length ? "选择文件查看差异" : "工作区干净"}</p>
    </div>}
    </section>
  </div>;
}

export function Branches({ repo, context, read, revision, busy, operate, confirm }) {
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
          {ref.name === repo.branch ? <small>当前</small> : context.canWrite && <div className="git-actions">
            <button type="button" disabled={busy} onClick={() => operate("switch", { branch: ref.name })}>切换</button>
            {repo.branch && <button type="button" disabled={busy} onClick={() => confirm("快进合并", ref.name + " → " + repo.branch, () => operate("merge", { target: ref.ref }))}>合并</button>}
            <button type="button" className="git-quiet" disabled={busy} onClick={() => confirm("删除已合并分支", ref.name, () => operate("branchDelete", { branch: ref.name }))}>删除</button>
          </div>}
        </div>)}
        {other.length > 0 && <div className="git-group-heading"><h3>远程分支与标签</h3></div>}
        {other.map(ref => <div className="git-ref-row" key={ref.ref}><GitBranch size={16} aria-hidden="true" /><span title={ref.ref}>{ref.name}</span><code>{shortHash(ref.sha)}</code></div>)}
      </>}
      </div>
    </section>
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
