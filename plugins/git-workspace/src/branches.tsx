import { getUiLocale, uiText } from "@lumo/ui/locale";
import { Button as UiButton, Input as UiInput } from "@lumo/ui";
import { useState } from "react";
import {
  Archive,
  ArrowLeft,
  ArrowLeftRight,
  ArrowRight,
  Cloud,
  Eye,
  GitBranch,
  GitGraph,
  GitPullRequest,
  Plus,
  Trash2,
} from "lucide-react";
import { SearchInput } from "@lumo/ui";
import { useRead, Loading } from "./resources.tsx";
import { shortHash } from "./git.ts";

export function Branches({
  repo,
  context,
  read,
  revision,
  busy,
  operate,
  confirm,
  onCompare,
  onGraph,
  onReview,
  onCreate,
  onSwitch,
  selection,
  setSelection,
}: any) {
  const refs = useRead(read, "refs", {}, revision);
  const stashes = useRead(read, "stashes", {}, revision);
  const [tab, setTab] = useState(selection?.tab || "local");
  const [query, setQuery] = useState("");
  const [step, setStep] = useState(selection ? "detail" : "list");
  const [message, setMessage] = useState("");
  const stash = tab === "stash";
  const list = stash
    ? stashes.value || []
    : (refs.value || []).filter((ref) =>
        tab === "local"
          ? ref.ref.startsWith("refs/heads/")
          : tab === "remote"
            ? ref.ref.startsWith("refs/remotes/") && !ref.ref.endsWith("/HEAD")
            : ref.ref.startsWith("refs/tags/"),
      );
  const items = list.filter((item) =>
    (stash ? item.subject + item.ref : item.name)
      .toLowerCase()
      .includes(query.trim().toLowerCase()),
  );
  const selected =
    items.find((item) => item.ref === selection?.ref) ||
    items.find((item) => item.name === repo.branch) ||
    items[0];
  const log = useRead(
    read,
    selected && !stash ? "graph" : "",
    { target: selected?.sha, limit: 6 },
    revision,
  );
  const current = tab === "local" && selected?.name === repo.branch;
  function select(item) {
    setSelection({ tab, ref: item.ref });
    setStep("detail");
  }
  return (
    <div className="git-branches-view" data-step={step}>
      <header className="git-view-toolbar">
        <h2>{uiText("分支管理", "Manage branches")}</h2>
        {stash && context.canWrite && (
          <UiButton
            type="button"
            disabled={busy || !repo.head || !repo.files.length}
            onClick={() => setStep("detail")}
          >
            {uiText("搁置当前变更", "Stash changes")}
          </UiButton>
        )}
        <span className="git-toolbar-context">
          <GitBranch size={14} />
          {uiText("当前：", "Current:")}
          {repo.branch || uiText("分离的 HEAD", "Detached HEAD")}
        </span>
        {context.canWrite && (
          <UiButton
            type="button"
            disabled={busy || !repo.head}
            onClick={() => onCreate(selected?.ref)}
          >
            <Plus size={14} />
            {uiText("新建分支", "New branch")}
          </UiButton>
        )}
      </header>
      <div className="git-branches-layout">
        <aside className="git-branch-list">
          <div className="git-segmented" aria-label={uiText("引用类型", "Ref type")}>
            {[
              ["local", uiText("本地", "Local")],
              ["remote", uiText("远程", "Remote")],
              ["tags", uiText("标签", "Tags")],
              ["stash", "Stash"],
            ].map(([id, label]) => (
              <UiButton
                type="button"
                key={id}
                aria-pressed={tab === id}
                onClick={() => {
                  setTab(id);
                  setQuery("");
                  setSelection(null);
                  setStep("list");
                }}
              >
                {label}
              </UiButton>
            ))}
          </div>
          <SearchInput
            aria-label={
              stash
                ? uiText("搜索 Stash", "Search stashes")
                : uiText("搜索分支或标签", "Search branches and tags")
            }
            placeholder={
              stash
                ? uiText("搜索 Stash…", "Search stashes…")
                : uiText("搜索分支名称…", "Search branch names…")
            }
            value={query}
            onChange={(event) => setQuery(event.target.value)}
          />
          <Loading result={stash ? stashes : refs} />
          <div className="git-branch-rows git-pane-scroll">
            {items.map((item) => (
              <UiButton
                type="button"
                className="git-branch-item"
                key={item.ref}
                aria-pressed={selected?.ref === item.ref}
                onClick={() => select(item)}
              >
                {stash ? (
                  <Archive size={16} />
                ) : tab === "remote" ? (
                  <Cloud size={16} />
                ) : (
                  <GitBranch size={16} />
                )}
                <span>
                  <strong>{stash ? item.subject : item.name}</strong>
                  <small>{stash ? item.ref : item.upstream || shortHash(item.sha)}</small>
                </span>
                {!stash && item.name === repo.branch && tab === "local" && (
                  <span
                    className="git-current-dot"
                    aria-label={uiText("当前分支", "Current branch")}
                  />
                )}
              </UiButton>
            ))}
            {!items.length && !(stash ? stashes : refs).busy && (
              <p className="git-empty">
                {query
                  ? uiText("没有匹配的记录", "No matching records")
                  : stash
                    ? uiText(
                        "没有搁置记录，可先保存当前工作区的变更。",
                        "No stashes. Save your working tree changes to create one.",
                      )
                    : uiText("没有此类型的引用", "No refs of this type")}
              </p>
            )}
          </div>
          <p className="git-branch-preview-note">
            <Eye size={14} />
            {uiText(
              "选择仅预览，不会切换工作区",
              "Selecting a ref previews it and keeps the current working tree",
            )}
          </p>
        </aside>
        <section
          className="git-branch-detail git-pane-scroll"
          aria-label={
            stash ? uiText("Stash 详情", "Stash details") : uiText("分支详情", "Branch details")
          }
        >
          <UiButton
            type="button"
            className="git-compact-back git-quiet"
            onClick={() => setStep("list")}
          >
            <ArrowLeft size={14} />
            {uiText("返回列表", "Back to list")}
          </UiButton>
          {stash && context.canWrite && (
            <form
              className="git-stash-save"
              onSubmit={async (event) => {
                event.preventDefault();
                if (await operate("stashSave", message.trim() ? { message: message.trim() } : {}))
                  setMessage("");
              }}
            >
              <label>
                {uiText("保存当前工作", "Save current work")}
                <UiInput
                  value={message}
                  onChange={(event) => setMessage(event.target.value)}
                  placeholder={uiText("搁置说明（可选）", "Stash message (optional)")}
                />
              </label>
              <UiButton type="submit" disabled={busy || !repo.head || !repo.files.length}>
                <Archive size={14} />
                {uiText("搁置当前变更", "Stash changes")}
              </UiButton>
            </form>
          )}
          {selected ? (
            stash ? (
              <>
                <h2>
                  <Archive size={18} />
                  {selected.subject}
                </h2>
                <p className="git-detail-meta">
                  {selected.ref} · <code>{shortHash(selected.sha)}</code>
                </p>
                <p>
                  {uiText("将此记录恢复到", "Restore this stash to")}{" "}
                  <strong>{repo.branch || uiText("当前工作区", "Current working tree")}</strong>
                  {uiText(
                    "。应用会尝试恢复暂存状态，并保留 Stash 记录。",
                    ". Git will try to restore the index and keep the stash entry.",
                  )}
                </p>
                <div className="git-actions">
                  {context.canWrite && (
                    <>
                      <UiButton
                        type="button"
                        className="git-primary"
                        disabled={busy}
                        onClick={() =>
                          confirm(
                            () => uiText("应用 Stash", "Apply stash"),
                            () =>
                              uiText(
                                "{0} → {1}。{2}记录会保留。",
                                "{0} → {1}. {2}The stash will be kept.",
                                selected.subject,
                                repo.branch || uiText("当前工作区", "Current working tree"),
                                repo.files.length
                                  ? uiText(
                                      "当前存在未提交变更，应用可能发生冲突。",
                                      "Uncommitted changes may conflict with the stash. ",
                                    )
                                  : "",
                              ),
                            () => operate("stashApply", { sha: selected.sha }),
                          )
                        }
                      >
                        {uiText("应用到当前工作区", "Apply to current working tree")}
                      </UiButton>
                      <UiButton
                        type="button"
                        className="git-danger"
                        disabled={busy}
                        onClick={() =>
                          confirm(
                            () => uiText("删除 Stash", "Delete stash"),
                            () =>
                              uiText(
                                "将永久删除「{0}」。",
                                "Permanently delete “{0}”.",
                                selected.subject,
                              ),
                            () => operate("stashDrop", { sha: selected.sha }),
                            () => uiText("删除记录", "Delete entry"),
                          )
                        }
                      >
                        <Trash2 size={14} />
                        {uiText("删除记录", "Delete entry")}
                      </UiButton>
                    </>
                  )}
                </div>
              </>
            ) : (
              <>
                <h2>
                  <GitBranch size={18} />
                  {selected.name}
                  {current && (
                    <span className="git-state-label">{uiText("当前分支", "Current branch")}</span>
                  )}
                </h2>
                <p className="git-detail-meta">
                  {tab === "local"
                    ? uiText("本地分支", "Local branch")
                    : tab === "remote"
                      ? uiText("远程跟踪引用", "Remote-tracking ref")
                      : uiText("标签", "Tags")}
                </p>
                <div className="git-actions">
                  {context.canWrite && (tab === "local" || tab === "tags") && (
                    <UiButton
                      type="button"
                      className="git-danger"
                      disabled={busy || current}
                      onClick={() =>
                        confirm(
                          () =>
                            tab === "tags"
                              ? uiText("删除本地标签", "Delete local tag")
                              : uiText("删除本地分支", "Delete local branch"),
                          () =>
                            tab === "tags"
                              ? uiText(
                                  "删除本地标签「{0}」。远端标签不会改变。",
                                  "Delete local tag “{0}”. The remote tag will stay in place.",
                                  selected.name,
                                )
                              : uiText(
                                  "删除「{0}」。尚未合并的分支会被 Git 拦截。",
                                  "Delete “{0}”. Git will block deletion of an unmerged branch.",
                                  selected.name,
                                ),
                          () =>
                            operate(
                              tab === "tags" ? "tagDelete" : "branchDelete",
                              tab === "tags"
                                ? { tag: selected.name, sha: selected.sha }
                                : { branch: selected.name },
                            ),
                          () =>
                            tab === "tags"
                              ? uiText("删除标签", "Delete tag")
                              : uiText("删除分支", "Delete branch"),
                        )
                      }
                    >
                      <Trash2 size={14} />
                      {tab === "tags"
                        ? uiText("删除标签", "Delete tag")
                        : uiText("删除分支", "Delete branch")}
                    </UiButton>
                  )}
                  {context.canWrite && tab === "local" && !current && (
                    <UiButton
                      type="button"
                      className="git-primary"
                      disabled={busy}
                      onClick={() => onSwitch(selected.name)}
                    >
                      {uiText("切换到此分支", "Switch to this branch")}
                    </UiButton>
                  )}
                  <UiButton type="button" onClick={() => onGraph(selected.ref, selected.sha)}>
                    <GitGraph size={14} />
                    {uiText("在提交图中查看", "View in commit graph")}
                  </UiButton>
                  {repo.head && (
                    <UiButton type="button" onClick={() => onCompare("HEAD", selected.ref)}>
                      <ArrowLeftRight size={14} />
                      {uiText("与当前分支比较", "Compare with current branch")}
                    </UiButton>
                  )}
                  {onReview && tab !== "tags" && (
                    <UiButton
                      type="button"
                      onClick={() =>
                        onReview(
                          tab === "remote" ? selected.name.replace(/^[^/]+\//, "") : selected.name,
                        )
                      }
                    >
                      <GitPullRequest size={14} />
                      {uiText("合并请求", "Merge requests")}
                    </UiButton>
                  )}
                </div>
                <dl className="git-branch-metadata">
                  <div>
                    <dt>
                      {tab === "remote"
                        ? uiText("引用", "Ref")
                        : uiText("上游分支", "Upstream branch")}
                    </dt>
                    <dd>
                      {tab === "remote"
                        ? selected.ref
                        : selected.upstream || uiText("未设置上游", "No upstream set")}
                    </dd>
                  </div>
                  <div>
                    <dt>{uiText("最新提交", "Latest commit")}</dt>
                    <dd>
                      <code>{shortHash(selected.sha)}</code>
                    </dd>
                  </div>
                  {current && repo.upstream && (
                    <div>
                      <dt>{uiText("相对上游", "Compared with upstream")}</dt>
                      <dd>
                        {repo.ahead} {uiText("个待推送 ·", "to push ·")} {repo.behind}{" "}
                        {uiText("个待拉取", "to pull")}
                      </dd>
                    </div>
                  )}
                </dl>
                <h3>{uiText("最近提交", "Recent commits")}</h3>
                <Loading result={log} />
                <div className="git-branch-timeline-list">
                  {log.value?.commits.map((commit) => (
                    <UiButton
                      type="button"
                      className="git-branch-log-item"
                      key={commit.sha}
                      onClick={() => onGraph(selected.ref, commit.sha)}
                    >
                      <i />
                      <span>
                        <strong>{commit.subject}</strong>
                        <small>
                          {commit.author} · {new Date(commit.date).toLocaleString(getUiLocale())}
                        </small>
                      </span>
                      <code>{shortHash(commit.sha)}</code>
                      <ArrowRight size={14} />
                    </UiButton>
                  ))}
                </div>
                {context.canWrite && tab === "local" && !current && (
                  <div className="git-branch-secondary-actions">
                    <UiButton
                      type="button"
                      disabled={busy || !repo.branch}
                      onClick={() =>
                        confirm(
                          () => uiText("快进合并到当前分支", "Fast-forward the current branch"),
                          () =>
                            uiText(
                              "{0} → {1}。只允许快进；存在分叉时会停止。",
                              "{0} → {1}. Only a fast-forward is allowed. Git stops if the branches diverged.",
                              selected.name,
                              repo.branch,
                            ),
                          () => operate("merge", { target: selected.ref }),
                        )
                      }
                    >
                      {uiText("快进合并到", "Fast-forward into")} {repo.branch}
                    </UiButton>
                  </div>
                )}
                <p className="git-branch-preview-note">
                  <Eye size={14} />
                  {uiText(
                    "正在预览；当前工作区仍为 {0}。",
                    "Previewing. The current working tree is on {0}.",
                    repo.branch || uiText("分离的 HEAD", "detached HEAD"),
                  )}
                </p>
              </>
            )
          ) : (
            <div className="git-pane-empty">
              <GitBranch size={20} />
              <p>{uiText("选择记录查看详情", "Select a record to see details")}</p>
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
