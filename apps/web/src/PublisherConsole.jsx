import { MessageFeedback } from "@lumo/ui";
import { Button as UiButton, Input as UiInput, Textarea as UiTextarea } from "@lumo/ui";
import { useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import {
  Plus,
  ArrowUpRight,
  RefreshCw,
  Search,
  Puzzle,
  LogOut,
  Copy,
  Check,
  ArrowRight,
} from "lucide-react";
import { Auth, Modal, useAccount } from "@lumo/web-shared";
import { pluginSource } from "./plugin-source.mjs";

const statusNames = {
  pending: "待审核",
  published: "已发布",
  rejected: "未通过",
  withdrawn: "已下架",
};
const date = (value) =>
  value
    ? new Date(value).toLocaleString("zh-CN", {
        dateStyle: "medium",
        timeStyle: "short",
      })
    : "";
const adminUrl =
  import.meta.env.VITE_LUMO_ADMIN_URL ||
  (["localhost", "127.0.0.1"].includes(window.location.hostname)
    ? `${window.location.protocol}//${window.location.hostname}:1431/`
    : "/admin/");

export default function PublisherConsole() {
  const account = useAccount();
  const { user } = account;
  const [rows, setRows] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [success, setSuccess] = useState("");
  const [busy, setBusy] = useState(false);
  const [dialog, setDialog] = useState(null);
  const [formError, setFormError] = useState("");
  const [copied, setCopied] = useState(false);
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState("all");
  const [draft, setDraft] = useState({
    packageName: "",
    version: "",
    notes: "",
  });
  const load = async () => {
    setLoading(true);
    setError("");
    try {
      const data = await account.request("/v1/publisher/plugins");
      setRows(data.plugins);
    } catch (e) {
      setError(e.message);
    } finally {
      setLoading(false);
    }
  };
  useEffect(() => {
    if (!user) {
      setRows([]);
      setDialog(null);
      return;
    }
    let current = true;
    setLoading(true);
    setError("");
    account
      .request("/v1/publisher/plugins")
      .then((data) => {
        if (current) setRows(data.plugins);
      })
      .catch((e) => {
        if (current) setError(e.message);
      })
      .finally(() => {
        if (current) setLoading(false);
      });
    return () => {
      current = false;
    };
  }, [user?.id]);
  const groups = useMemo(() => {
    const items = new Map();
    for (const row of rows) {
      if (!items.has(row.id)) items.set(row.id, { ...row, versions: [] });
      items.get(row.id).versions.push(row);
    }
    return [...items.values()];
  }, [rows]);
  const shown = groups.filter(
    (p) =>
      (filter === "all" || p.releaseStatus === filter) &&
      `${p.manifest.name} ${p.packageName}`
        .toLowerCase()
        .includes(query.trim().toLowerCase()),
  );
  const openSubmit = (plugin) => {
    setFormError("");
    setCopied(false);
    setDraft(
      plugin
        ? { packageName: plugin.packageName, version: "", notes: "" }
        : { packageName: "", version: "", notes: "" },
    );
    setDialog(plugin ? "version" : "create");
  };
  if (account.state === "loading")
    return (
      <main className="empty" role="status">
        正在恢复登录状态…
      </main>
    );
  if (account.state === "error")
    return (
      <main className="auth-page">
        <section className="card connection-error">
          <h1>暂时无法连接</h1>
          <MessageFeedback>{account.error}</MessageFeedback>
          <UiButton className="button" onClick={account.refresh}>
            <RefreshCw size={15} />
            重新连接
          </UiButton>
        </section>
      </main>
    );
  if (!user)
    return (
      <main className="auth-page">
        <Auth onLogin={account.onLogin} notice={account.error} />
      </main>
    );
  return (
    <main className="console-page">
      <header className="console-heading">
        <div>
          <span className="eyebrow">开发者控制台</span>
          <h1>我的插件</h1>
          <p>你好，{user.name}。在这里管理插件与版本审核进度。</p>
        </div>
        <div className="toolbar">
          {user.role === "admin" && (
            <a
              className="button"
              href={adminUrl}
              target="_blank"
              rel="noreferrer"
            >
              管理中心 <ArrowUpRight size={15} />
            </a>
          )}
          <UiButton
            className="button"
            disabled={busy}
            onClick={async () => {
              try {
                await account.logout();
              } catch (e) {
                setError(e.message);
              }
            }}
          >
            <LogOut size={15} />
            退出登录
          </UiButton>
        </div>
      </header>
      <div className="publisher-toolbar">
        <label className="publisher-search">
          <Search size={17} aria-hidden="true" />
          <UiInput
            aria-label="搜索我的插件"
            placeholder="搜索名称或 npm 包名…"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
        </label>
        <div className="toolbar">
          <Link to="/docs/plugins" className="text-link">
            开发文档 <ArrowUpRight size={14} />
          </Link>
          <UiButton
            className="button"
            aria-label="刷新插件列表"
            disabled={loading || busy}
            onClick={() => void load()}
          >
            <RefreshCw size={15} />
          </UiButton>
          <UiButton
            className="button primary"
            disabled={busy}
            onClick={() => openSubmit(null)}
          >
            <Plus size={16} />
            提交插件
          </UiButton>
        </div>
      </div>
      <div className="publisher-filters" role="group" aria-label="筛选插件状态">
        {[["all", "全部"], ...Object.entries(statusNames)].map(
          ([id, label]) => (
            <UiButton
              key={id}
              aria-pressed={filter === id}
              onClick={() => setFilter(id)}
            >
              {label}
              <span>
                {id === "all"
                  ? groups.length
                  : groups.filter((p) => p.releaseStatus === id).length}
              </span>
            </UiButton>
          ),
        )}
      </div>
      {error && (
        <p className="error" role="alert">
          {error}{" "}
          <UiButton className="text-link" onClick={() => void load()}>
            重新加载
          </UiButton>
        </p>
      )}
      {success && (
        <p className="success" role="status">
          {success}
        </p>
      )}
      {loading ? (
        <div className="card empty" role="status">
          正在加载插件…
        </div>
      ) : error && !rows.length ? (
        <section className="card empty">
          插件列表暂时不可用，请重新加载。
        </section>
      ) : !shown.length ? (
        <section className="card publisher-empty">
          <span className="empty-plugin-icon">
            <Puzzle size={28} />
          </span>
          <h2>
            {groups.length
              ? "没有匹配的插件"
              : "让你的第一个插件，从这里开始。"}
          </h2>
          <p>
            {groups.length
              ? "换一个关键词或筛选条件试试。"
              : "先将插件发布到 npm，再提交到 Lumo 市场审核。"}
          </p>
          {!groups.length && !error && (
            <UiButton className="button primary" onClick={() => openSubmit(null)}>
              <Plus size={16} />
              提交插件
            </UiButton>
          )}
        </section>
      ) : (
        <section className="publisher-list" aria-label="我的插件列表">
          {shown.map((plugin) => (
            <article className="card publisher-plugin" key={plugin.id}>
              <div className="publisher-plugin-top">
                <span className="plugin-list-icon">
                  <Puzzle size={22} />
                </span>
                <div>
                  <h2>
                    {plugin.manifest.name}
                    {plugin.official && <span className="pill">官方</span>}
                  </h2>
                  <a
                    className="package-link"
                    href={pluginSource(plugin).href}
                    target="_blank"
                    rel="noreferrer"
                  >
                    {plugin.packageName} <ArrowUpRight size={12} />
                  </a>
                </div>
                <span className={`release-status ${plugin.releaseStatus}`}>
                  {statusNames[plugin.releaseStatus]}
                </span>
              </div>
              <p>{plugin.manifest.description}</p>
              <div className="publisher-version-meta">
                <span>
                  最近提交 v{plugin.version} · {date(plugin.submittedAt)}
                </span>
                <UiButton className="button" onClick={() => openSubmit(plugin)}>
                  <Plus size={14} />
                  提交新版本
                </UiButton>
              </div>
              {plugin.reviewNotes && (
                <p className="review-feedback">
                  <strong>审核反馈</strong>
                  {plugin.reviewNotes}
                </p>
              )}
              <details className="version-history">
                <summary>版本记录 · {plugin.versions.length}</summary>
                {plugin.versions.map((release) => (
                  <div className="version-entry" key={release.version}>
                    <div>
                      <strong>v{release.version}</strong>
                      <span
                        className={`release-status ${release.releaseStatus}`}
                      >
                        {statusNames[release.releaseStatus]}
                      </span>
                      <small>{date(release.submittedAt)}</small>
                    </div>
                    <p>{release.notes || "暂无更新说明"}</p>
                    {release.reviewNotes && (
                      <p className="review-feedback">
                        <strong>审核反馈</strong>
                        {release.reviewNotes}
                        {release.reviewedAt && (
                          <small>{date(release.reviewedAt)}</small>
                        )}
                      </p>
                    )}
                  </div>
                ))}
              </details>
            </article>
          ))}
        </section>
      )}
      {dialog && (
        <Modal
          title={dialog === "version" ? "提交新版本" : "提交插件"}
          onClose={() => setDialog(null)}
          busy={busy}
        >
          <p className="muted dialog-description">
            提交已发布到 npm 的具体版本，通过审核后即可在插件市场安装。
          </p>
          <div className="publisher-id">
            <span>发布者 ID</span>
            <div>
              <code>{user.id}</code>
              <UiButton
                type="button"
                className="icon-button"
                aria-label={copied ? "发布者 ID 已复制" : "复制发布者 ID"}
                onClick={async () => {
                  try {
                    await navigator.clipboard.writeText(user.id);
                    setCopied(true);
                  } catch {
                    setFormError("复制失败，请手动复制发布者 ID。");
                  }
                }}
              >
                {copied ? <Check size={16} /> : <Copy size={16} />}
              </UiButton>
            </div>
            <small>
              将此 ID 写入 package.json 的 <code>lumo.publisherId</code>
              ，与包内清单一同发布到 npm。
            </small>
          </div>
          <form
            onSubmit={async (e) => {
              e.preventDefault();
              setFormError("");
              setSuccess("");
              setBusy(true);
              try {
                await account.request("/v1/publisher/plugins", {
                  method: "POST",
                  body: JSON.stringify({
                    ...draft,
                    packageName: draft.packageName.trim(),
                    version: draft.version.trim(),
                  }),
                });
                setDialog(null);
                setDraft({ packageName: "", version: "", notes: "" });
                setSuccess("版本已提交，等待管理员审核。");
                await load();
              } catch (e) {
                setFormError(e.message);
              } finally {
                setBusy(false);
              }
            }}
          >
            <fieldset disabled={busy}>
              <label className="field">
                npm 包名
                <UiInput
                  name="packageName"
                  value={draft.packageName}
                  onChange={(e) =>
                    setDraft({ ...draft, packageName: e.target.value })
                  }
                  required
                  maxLength={214}
                  placeholder="@your-name/lumo-plugin"
                  autoComplete="off"
                  spellCheck={false}
                />
              </label>
              <label className="field">
                具体版本
                <UiInput
                  name="version"
                  value={draft.version}
                  onChange={(e) =>
                    setDraft({ ...draft, version: e.target.value })
                  }
                  required
                  maxLength={50}
                  placeholder="1.0.0"
                  autoComplete="off"
                  spellCheck={false}
                />
                <small className="muted">
                  使用准确版本号；已提交版本不可覆盖。
                </small>
              </label>
              <label className="field">
                更新说明
                <UiTextarea
                  name="notes"
                  value={draft.notes}
                  onChange={(e) =>
                    setDraft({ ...draft, notes: e.target.value })
                  }
                  maxLength={2000}
                  rows={4}
                  placeholder="介绍插件能力或本次更新内容…"
                />
              </label>
              {formError && (
                <MessageFeedback>{formError}</MessageFeedback>
              )}
              <footer className="dialog-actions">
                <UiButton
                  type="button"
                  className="button"
                  disabled={busy}
                  onClick={() => setDialog(null)}
                >
                  取消
                </UiButton>
                <UiButton className="button primary" disabled={busy}>
                  {busy ? "正在校验安装包…" : "提交审核"}
                  <ArrowRight size={15} />
                </UiButton>
              </footer>
            </fieldset>
          </form>
        </Modal>
      )}
    </main>
  );
}
