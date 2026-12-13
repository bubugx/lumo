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
        <h2>分支管理</h2>
        {stash && context.canWrite && (
          <UiButton
            type="button"
            disabled={busy || !repo.head || !repo.files.length}
            onClick={() => setStep("detail")}
          >
            搁置当前变更
          </UiButton>
        )}
        <span className="git-toolbar-context">
          <GitBranch size={14} />
          当前：{repo.branch || "分离的 HEAD"}
        </span>
        {context.canWrite && (
          <UiButton
            type="button"
            disabled={busy || !repo.head}
            onClick={() => onCreate(selected?.ref)}
          >
            <Plus size={14} />
            新建分支
          </UiButton>
        )}
      </header>
      <div className="git-branches-layout">
        <aside className="git-branch-list">
          <div className="git-segmented" aria-label="引用类型">
            {[
              ["local", "本地"],
              ["remote", "远程"],
              ["tags", "标签"],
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
            aria-label={stash ? "搜索 Stash" : "搜索分支或标签"}
            placeholder={stash ? "搜索 Stash…" : "搜索分支名称…"}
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
                  <span className="git-current-dot" aria-label="当前分支" />
                )}
              </UiButton>
            ))}
            {!items.length && !(stash ? stashes : refs).busy && (
              <p className="git-empty">
                {query
                  ? "没有匹配的记录"
                  : stash
                    ? "没有搁置记录，可先保存当前工作区的变更。"
                    : "没有此类型的引用"}
              </p>
            )}
          </div>
          <p className="git-branch-preview-note">
            <Eye size={14} />
            选择仅预览，不会切换工作区
          </p>
        </aside>
        <section
          className="git-branch-detail git-pane-scroll"
          aria-label={stash ? "Stash 详情" : "分支详情"}
        >
          <UiButton
            type="button"
            className="git-compact-back git-quiet"
            onClick={() => setStep("list")}
          >
            <ArrowLeft size={14} />
            返回列表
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
                保存当前工作
                <UiInput
                  value={message}
                  onChange={(event) => setMessage(event.target.value)}
                  placeholder="搁置说明（可选）"
                />
              </label>
              <UiButton type="submit" disabled={busy || !repo.head || !repo.files.length}>
                <Archive size={14} />
                搁置当前变更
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
                  将此记录恢复到 <strong>{repo.branch || "当前工作区"}</strong>
                  。应用会尝试恢复暂存状态，并保留 Stash 记录。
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
                            "应用 Stash",
                            `${selected.subject} → ${repo.branch || "当前工作区"}。${repo.files.length ? "当前存在未提交变更，应用可能发生冲突。" : ""}记录会保留。`,
                            () => operate("stashApply", { sha: selected.sha }),
                          )
                        }
                      >
                        应用到当前工作区
                      </UiButton>
                      <UiButton
                        type="button"
                        className="git-danger"
                        disabled={busy}
                        onClick={() =>
                          confirm(
                            "删除 Stash",
                            `将永久删除「${selected.subject}」。`,
                            () => operate("stashDrop", { sha: selected.sha }),
                            "删除记录",
                          )
                        }
                      >
                        <Trash2 size={14} />
                        删除记录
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
                  {current && <span className="git-state-label">当前分支</span>}
                </h2>
                <p className="git-detail-meta">
                  {tab === "local" ? "本地分支" : tab === "remote" ? "远程跟踪引用" : "标签"}
                </p>
                <div className="git-actions">
                  {context.canWrite && (tab === "local" || tab === "tags") && (
                    <UiButton
                      type="button"
                      className="git-danger"
                      disabled={busy || current}
                      onClick={() =>
                        confirm(
                          tab === "tags" ? "删除本地标签" : "删除本地分支",
                          tab === "tags"
                            ? `删除本地标签「${selected.name}」。远端标签不会改变。`
                            : `删除「${selected.name}」。尚未合并的分支会被 Git 拦截。`,
                          () =>
                            operate(
                              tab === "tags" ? "tagDelete" : "branchDelete",
                              tab === "tags"
                                ? { tag: selected.name, sha: selected.sha }
                                : { branch: selected.name },
                            ),
                          tab === "tags" ? "删除标签" : "删除分支",
                        )
                      }
                    >
                      <Trash2 size={14} />
                      {tab === "tags" ? "删除标签" : "删除分支"}
                    </UiButton>
                  )}
                  {context.canWrite && tab === "local" && !current && (
                    <UiButton
                      type="button"
                      className="git-primary"
                      disabled={busy}
                      onClick={() => onSwitch(selected.name)}
                    >
                      切换到此分支
                    </UiButton>
                  )}
                  <UiButton type="button" onClick={() => onGraph(selected.ref, selected.sha)}>
                    <GitGraph size={14} />
                    在提交图中查看
                  </UiButton>
                  {repo.head && (
                    <UiButton type="button" onClick={() => onCompare("HEAD", selected.ref)}>
                      <ArrowLeftRight size={14} />
                      与当前分支比较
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
                      合并请求
                    </UiButton>
                  )}
                </div>
                <dl className="git-branch-metadata">
                  <div>
                    <dt>{tab === "remote" ? "引用" : "上游分支"}</dt>
                    <dd>{tab === "remote" ? selected.ref : selected.upstream || "未设置上游"}</dd>
                  </div>
                  <div>
                    <dt>最新提交</dt>
                    <dd>
                      <code>{shortHash(selected.sha)}</code>
                    </dd>
                  </div>
                  {current && repo.upstream && (
                    <div>
                      <dt>相对上游</dt>
                      <dd>
                        {repo.ahead} 个待推送 · {repo.behind} 个待拉取
                      </dd>
                    </div>
                  )}
                </dl>
                <h3>最近提交</h3>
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
                          {commit.author} · {new Date(commit.date).toLocaleString("zh-CN")}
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
                          "快进合并到当前分支",
                          `${selected.name} → ${repo.branch}。只允许快进；存在分叉时会停止。`,
                          () => operate("merge", { target: selected.ref }),
                        )
                      }
                    >
                      快进合并到 {repo.branch}
                    </UiButton>
                  </div>
                )}
                <p className="git-branch-preview-note">
                  <Eye size={14} />
                  正在预览；当前工作区仍为 {repo.branch || "分离的 HEAD"}。
                </p>
              </>
            )
          ) : (
            <div className="git-pane-empty">
              <GitBranch size={20} />
              <p>选择记录查看详情</p>
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
