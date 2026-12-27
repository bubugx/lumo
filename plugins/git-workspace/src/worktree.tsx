import { uiText } from "@lumo/ui/locale";
import { Button as UiButton, Textarea as UiTextarea } from "@lumo/ui";
import { SearchInput } from "@lumo/ui";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { ToolIconButton } from "@lumo/ui/tooltip";
import {
  ArrowLeft,
  ArrowRightLeft,
  Check,
  ChevronDown,
  File,
  FileDiff,
  GitBranch,
  GitGraph,
  GitPullRequest,
  LoaderCircle,
  Minus,
  Plus,
  Trash2,
  Undo2,
  WandSparkles,
} from "lucide-react";
import { changes, shortHash } from "./git.ts";
import { OpenDiffButton, Loading, useRead } from "./resources.tsx";
import { Patch } from "./patch.tsx";
import { Modal } from "./Modal";

const states: Record<string, any> = {
  get M() {
    return uiText("已修改", "Modified");
  },
  get A() {
    return uiText("新增", "Added");
  },
  get D() {
    return uiText("已删除", "Deleted");
  },
  get R() {
    return uiText("已重命名", "Renamed");
  },
  get C() {
    return uiText("已复制", "Copied");
  },
  get U() {
    return uiText("冲突", "Conflicts");
  },
  get T() {
    return uiText("类型变更", "Type changed");
  },
  get "?"() {
    return uiText("未跟踪", "Untracked");
  },
};
function pathsFor(file, section) {
  return file.previous && (file[section] === "R" || file[section] === "C")
    ? [file.path, file.previous]
    : [file.path];
}

function FileGroup({
  files,
  section,
  selection,
  setSelection,
  canWrite,
  operate,
  busy,
  startDrag,
  endDrag,
  moveFile,
  discardFile,
  filtering,
  title,
}: any) {
  const staged = section === "index";
  const verb = staged ? uiText("取消暂存", "Unstage") : uiText("暂存", "Stage");
  const eligible = files.filter((file) => !file.conflict);
  const paths: any[] = [...new Set(eligible.flatMap((file) => pathsFor(file, section)))];
  return (
    <section className="git-file-group">
      <div className="git-group-heading">
        <h3>
          {title ||
            (staged
              ? uiText("已暂存", "Staged")
              : uiText("工作区变更", "Working tree changes"))}{" "}
          <span>{files.length}</span>
        </h3>
        {eligible.length > 1 && paths.length <= 500 && canWrite && (
          <UiButton
            type="button"
            className="git-quiet"
            disabled={busy}
            onClick={() => operate(staged ? "unstage" : "stage", { paths })}
          >
            {verb}
            {filtering ? uiText("搜索结果", "Search results") : uiText("全部", "All")}
          </UiButton>
        )}
      </div>
      {staged && !files.length && (
        <p className="git-lane-empty">
          {canWrite
            ? uiText(
                "将变更拖到这里，或使用文件旁的加号",
                "Drag changes here or use the plus button beside a file",
              )
            : uiText("没有已暂存的变更", "No staged changes")}
        </p>
      )}
      {!!files.length && (
        <div className="git-file-rows">
          {files.map((file) => {
            const flag = file.conflict ? "U" : file[section];
            const parentEnd = file.path.lastIndexOf("/");
            const movable = canWrite && !busy && !file.conflict;
            const selected = selection?.path === file.path && selection.section === section;
            const discardLabel =
              (flag === "?"
                ? uiText("删除未跟踪文件", "Delete untracked file")
                : uiText("丢弃未暂存更改", "Discard unstaged changes")) +
              " " +
              file.path;
            return (
              <div className="git-file-row" data-selected={selected || undefined} key={file.path}>
                <UiButton
                  type="button"
                  className="git-file-link"
                  title={file.path}
                  aria-label={file.path}
                  aria-pressed={selected}
                  draggable={movable}
                  onDragStart={(event) => {
                    if (movable) startDrag(event, { path: file.path, section });
                  }}
                  onDragEnd={endDrag}
                  onClick={() => setSelection({ path: file.path, section })}
                >
                  <File size={15} aria-hidden="true" />
                  <span className="git-file-copy">{file.path.slice(parentEnd + 1)}</span>
                  <code
                    className="git-file-status"
                    data-status={flag}
                    aria-label={states[flag]}
                    title={states[flag]}
                  >
                    {flag}
                  </code>
                </UiButton>
                {canWrite && !staged && file.worktreeVersion && (
                  <ToolIconButton
                    className="git-icon git-quiet git-danger"
                    tooltip={discardLabel}
                    disabled={busy}
                    onClick={() => discardFile(file)}
                  >
                    {flag === "?" ? (
                      <Trash2 size={15} aria-hidden="true" />
                    ) : (
                      <Undo2 size={15} aria-hidden="true" />
                    )}
                  </ToolIconButton>
                )}
                {canWrite && (
                  <ToolIconButton
                    className="git-icon git-quiet"
                    tooltip={verb + " " + file.path}
                    disabled={!movable}
                    onClick={() => moveFile({ path: file.path, section })}
                  >
                    {staged ? <Minus size={16} /> : <Plus size={16} />}
                  </ToolIconButton>
                )}
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}

export function Worktree({
  repo,
  context,
  read,
  revision,
  busy,
  operate,
  message,
  setMessage,
  generateDraft,
  generatingDraft,
  refs,
  onCreate,
  onCompare,
  onNavigate,
  onReview,
  confirm,
  commitRequest,
  onCommitPrepared,
}: any) {
  const [query, setQuery] = useState("");
  const [selection, select] = useState<any>(null);
  const [step, setStep] = useState("files");
  const [fileTab, setFileTab] = useState("tree");
  const [drag, setDrag] = useState<any>(null);
  const [compact, setCompact] = useState(() => innerWidth <= 720);
  const [commitOpen, setCommitOpen] = useState(false);
  const board = useRef<any>(null);
  const activeDrag = useRef<any>(null);
  const preview = useRef<any>(null);
  const composer = useRef<any>(null);
  useLayoutEffect(() => {
    const surface = board.current.closest(".git-app");
    const observer = new ResizeObserver(([entry]: any) =>
      setCompact(entry.contentRect.width <= 720),
    );
    observer.observe(surface);
    return () => observer.disconnect();
  }, []);
  function showInspector() {
    preview.current?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }
  const all = changes(repo.files);
  useEffect(() => {
    if (!all.index.length) setFileTab("tree");
  }, [all.index.length]);
  const term = query.trim().toLowerCase();
  const matches = (file) =>
    !term || [file.path, file.previous].some((path) => path?.toLowerCase().includes(term));
  const index = all.index.filter(matches);
  const tree = all.tree.filter(matches);
  const selected =
    selection &&
    (selection.section === "index" ? index : tree).find((file) => file.path === selection.path);
  const file = selected ?? tree[0] ?? index[0];
  const activeSection = selected ? selection.section : tree.length ? "tree" : "index";
  const activeSelection = file ? { path: file.path, section: activeSection } : null;
  const section = activeSection === "tree" && file?.index === "?" ? "untracked" : activeSection;
  const diff = useRead(
    read,
    file ? "diff" : "",
    { path: file?.path, previous: file?.previous, section },
    revision,
  );
  function selectFile(next) {
    select(next);
    setStep("diff");
    showInspector();
    const pane = preview.current;
    const scroller = pane?.closest(".git-content");
    if (
      scroller &&
      pane.querySelector("header").getBoundingClientRect().bottom >
        scroller.getBoundingClientRect().bottom
    ) {
      pane.scrollIntoView({ block: "start", inline: "nearest" });
    }
  }
  async function commit(event) {
    event.preventDefault();
    if (await operate("commit", { message: message.trim() })) {
      setMessage("");
      setCommitOpen(false);
    }
  }
  function discardFile(file) {
    const untracked = file.tree === "?";
    confirm(
      () =>
        untracked
          ? uiText("删除未跟踪文件", "Delete untracked file")
          : uiText("丢弃未暂存更改", "Discard unstaged changes"),
      () =>
        untracked
          ? uiText("将永久删除「{0}」。", "Permanently delete “{0}”.", file.path)
          : uiText(
              "将「{0}」恢复到暂存区中的版本。",
              "Restore “{0}” to the version in the index.",
              file.path,
            ),
      () => operate("discard", { path: file.path, expectedWorktreeVersion: file.worktreeVersion }),
      () => (untracked ? uiText("删除文件", "Delete file") : uiText("丢弃更改", "Discard changes")),
    );
  }
  async function moveFile(from, quiet = false) {
    const staged = from.section === "index";
    const file = (staged ? all.index : all.tree).find(
      (file) => file.path === from.path && !file.conflict,
    );
    if (!file) return;
    const moveSelection = activeSelection?.path === from.path && activeSection === from.section;
    if (
      (await operate(
        staged ? "unstage" : "stage",
        { paths: pathsFor(file, from.section) },
        { quiet },
      )) &&
      moveSelection
    ) {
      select((current) =>
        current === selection ? { path: from.path, section: staged ? "tree" : "index" } : current,
      );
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
    const accepts = (file) => context.canWrite && !busy && file && file.section !== section;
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
  const groups: Record<string, any> = {
    filtering: !!term,
    selection: activeSelection,
    setSelection: selectFile,
    operate,
    canWrite: context.canWrite,
    busy,
    startDrag,
    endDrag,
    moveFile,
    discardFile,
  };
  function prepareCommit() {
    setCommitOpen(true);
    requestAnimationFrame(() => composer.current?.focus());
  }
  useEffect(() => {
    if (commitRequest) {
      prepareCommit();
      onCommitPrepared?.();
    }
  }, [commitRequest]);
  const conflicts = tree.filter((file) => file.conflict);
  const commitForm = (
    <form className="git-commit-form" onSubmit={commit}>
      <div className="git-commit-form-heading">
        <strong>{uiText("提交说明", "Commit message")}</strong>
        <ToolIconButton
          className="git-quiet git-draft-button"
          tooltip={uiText("Agent 生成提交说明", "Generate commit message with Agent")}
          disabled={!generateDraft || generatingDraft || busy || !all.index.length}
          onClick={generateDraft}
        >
          {generatingDraft ? (
            <LoaderCircle size={14} className="git-toolbar-spinner" />
          ) : (
            <WandSparkles size={14} />
          )}
          <span>{uiText("Agent 生成", "Generate with Agent")}</span>
        </ToolIconButton>
      </div>
      <UiTextarea
        ref={composer}
        aria-label={uiText("提交说明", "Commit message")}
        required
        rows={3}
        maxLength={10000}
        value={message}
        onChange={(event) => setMessage(event.target.value)}
        placeholder={uiText("填写提交说明…", "Enter a commit message…")}
      />
      <div className="git-commit-form-bottom">
        <span role="status">
          {repo.files.some((file) => file.conflict)
            ? uiText(
                "请先解决冲突，再暂存并提交",
                "Resolve conflicts before staging and committing",
              )
            : uiText("已暂存 {0} 个文件", "Staged files: {0}", all.index.length)}
        </span>
        <UiButton
          type="submit"
          className="git-primary"
          disabled={
            busy || !message.trim() || !all.index.length || repo.files.some((file) => file.conflict)
          }
        >
          {uiText(
            "提交 {0} 个文件",
            all.index.length === 1 ? "Commit {0} file" : "Commit {0} files",
            all.index.length,
          )}
        </UiButton>
      </div>
    </form>
  );
  return (
    <div ref={board} className="git-workbench" data-step={step}>
      <aside className="git-workbench-sidebar">
        <header className="git-card-title">
          <h2>
            {uiText("本地变更", "Local changes")}{" "}
            <span className="git-count">{repo.files.length}</span>
          </h2>
        </header>
        <div className="git-worktree-shortcuts">
          <UiButton type="button" className="git-quiet" onClick={() => onNavigate("graph")}>
            <GitGraph size={14} />
            {uiText("本分支提交", "Branch commits")}
          </UiButton>
          {onReview && (
            <UiButton type="button" className="git-quiet" onClick={() => onReview(repo.branch)}>
              <GitPullRequest size={14} />
              {uiText("关联请求", "Linked requests")}
            </UiButton>
          )}
        </div>
        <div className="git-file-search">
          <SearchInput
            aria-label={uiText("搜索变更文件", "Search changed files")}
            placeholder={uiText("搜索文件名或路径…", "Search file names or paths…")}
            value={query}
            onChange={(event) => setQuery(event.target.value)}
          />
        </div>
        {repo.files.some((file) => file.conflict) && (
          <div className="git-conflict-notice" role="status">
            <strong>
              {uiText(
                "{0} 个文件存在冲突",
                conflicts.length === 1 ? "{0} file in conflict" : "{0} files in conflict",
                conflicts.length,
              )}
            </strong>
            <p>
              {uiText(
                "解决冲突后暂存文件，才能提交。",
                "Resolve conflicts and stage the files before committing.",
              )}
            </p>
            <UiButton
              type="button"
              onClick={() =>
                selectFile({
                  path: repo.files.find((file) => file.conflict).path,
                  section: "tree",
                })
              }
            >
              {uiText("查看冲突文件", "View conflicting files")}
            </UiButton>
          </div>
        )}
        <div className="git-segmented git-worktree-tabs">
          <UiButton
            type="button"
            aria-pressed={fileTab === "tree"}
            onClick={() => setFileTab("tree")}
          >
            {uiText("工作区", "Workspace")} {all.tree.length}
          </UiButton>
          {!!all.index.length && (
            <UiButton
              type="button"
              aria-pressed={fileTab === "index"}
              onClick={() => setFileTab("index")}
            >
              {uiText("已暂存", "Staged")} {all.index.length}
            </UiButton>
          )}
        </div>
        <div className="git-worktree-groups git-pane-scroll" data-file-tab={fileTab}>
          {!!all.index.length && (
            <div className="git-worktree-staged" {...dropTarget("index")}>
              <FileGroup files={index} section="index" {...groups} />
            </div>
          )}
          <div className="git-worktree-unstaged" {...dropTarget("tree")}>
            {!!conflicts.length && (
              <FileGroup
                files={conflicts}
                title={uiText("冲突", "Conflicts")}
                section="tree"
                {...groups}
              />
            )}
            <FileGroup files={tree.filter((file) => !file.conflict)} section="tree" {...groups} />
            {!tree.length && (
              <p className="git-empty">
                {term
                  ? uiText("没有匹配的工作区变更", "No matching working tree changes")
                  : uiText("没有未暂存的变更", "No unstaged changes")}
              </p>
            )}
          </div>
        </div>
        {!compact && context.canWrite && commitForm}
      </aside>
      <section
        className="git-workbench-diff"
        aria-label={uiText("文件差异", "File diff")}
        ref={preview}
        tabIndex={-1}
      >
        <header className="git-card-title">
          <UiButton
            type="button"
            className="git-compact-back git-quiet"
            onClick={() => setStep("files")}
          >
            <ArrowLeft size={14} />
            {uiText("变更文件", "Changed files")}
          </UiButton>
          <h2>{uiText("文件差异", "File diff")}</h2>
          {file && (
            <OpenDiffButton
              key={"open:" + section + file.path}
              read={read}
              action="diff"
              args={{ path: file.path, previous: file.previous, section }}
            />
          )}
        </header>
        {file ? (
          <>
            <Loading result={diff} />
            {diff.value && (
              <Patch
                key={"patch:" + section + file.path}
                value={diff.value.patch}
                truncated={diff.value.truncated}
                compact
              />
            )}
          </>
        ) : (
          <div className="git-pane-empty">
            <Check size={22} />
            <h2>
              {repo.files.length
                ? uiText("选择文件查看差异", "Select a file to view its diff")
                : uiText("工作区干净", "Working tree is clean")}
            </h2>
            <p>
              {term
                ? uiText("试试其他文件名或路径。", "Try a different file name or path.")
                : uiText("文件变化会显示在这里。", "File changes will appear here.")}
            </p>
          </div>
        )}
      </section>
      {compact && context.canWrite && (
        <footer className="git-mobile-commit">
          <span>
            {uiText("已暂存 {0} 个文件", "Staged files: {0}", all.index.length)}
            <small>{repo.branch || uiText("分离的 HEAD", "Detached HEAD")}</small>
          </span>
          <UiButton
            type="button"
            className="git-primary"
            onClick={prepareCommit}
            disabled={busy || !all.index.length}
          >
            {uiText("填写提交说明", "Enter a commit message")}
          </UiButton>
        </footer>
      )}
      {compact && commitOpen && (
        <Modal
          initialFocus="textarea"
          title={uiText("提交已暂存的变更", "Commit staged changes")}
          onClose={() => setCommitOpen(false)}
        >
          {commitForm}
        </Modal>
      )}
    </div>
  );
}
