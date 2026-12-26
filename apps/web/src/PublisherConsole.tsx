import {
  Button as UiButton,
  Input as UiInput,
  MessageFeedback,
  SearchInput,
  Textarea as UiTextarea,
} from "@lumo/ui";
import { useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import {
  Plus,
  ArrowUpRight,
  RefreshCw,
  Puzzle,
  LogOut,
  Copy,
  Check,
  ArrowRight,
} from "lucide-react";
import { Auth, Modal, useAccount } from "@lumo/web-shared";
import { pluginSource } from "./plugin-source.ts";
import { useWebsiteLanguage } from "./language";
import { publisherError } from "./publisher-errors";

const adminUrl =
  import.meta.env.VITE_LUMO_ADMIN_URL ||
  (["localhost", "127.0.0.1"].includes(window.location.hostname)
    ? `${window.location.protocol}//${window.location.hostname}:1431/`
    : "/admin/");

export default function PublisherConsole() {
  const { locale, t } = useWebsiteLanguage();
  const errorText = (message: string) => publisherError(message, locale);
  const statusNames = {
    pending: t("待审核", "In review"),
    published: t("已发布", "Published"),
    rejected: t("未通过", "Rejected"),
    withdrawn: t("已下架", "Withdrawn"),
  };
  const date = (value) =>
    value
      ? new Date(value).toLocaleString(locale, { dateStyle: "medium", timeStyle: "short" })
      : "";
  const account = useAccount();
  const { user } = account;
  const [rows, setRows] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [success, setSuccess] = useState(false);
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
      `${p.manifest.name} ${p.packageName}`.toLowerCase().includes(query.trim().toLowerCase()),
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
        {t("正在恢复登录状态…", "Restoring your session…")}
      </main>
    );
  if (account.state === "error")
    return (
      <main className="auth-page">
        <section className="card connection-error">
          <h1>{t("暂时无法连接", "Can’t connect")}</h1>
          <MessageFeedback>{errorText(account.error)}</MessageFeedback>
          <UiButton className="button" onClick={account.refresh}>
            <RefreshCw size={15} />
            {t("重新连接", "Reconnect")}
          </UiButton>
        </section>
      </main>
    );
  if (!user)
    return (
      <main className="auth-page">
        <Auth
          onLogin={account.onLogin}
          notice={errorText(account.error)}
          localize={t}
          formatError={errorText}
        />
      </main>
    );
  return (
    <main className="console-page">
      <header className="console-heading">
        <div>
          <span className="eyebrow">{t("开发者控制台", "Publisher console")}</span>
          <h1>{t("我的插件", "My plugins")}</h1>
          <p>
            {t(
              `你好，${user.name}。在这里管理插件与版本审核进度。`,
              `Hi, ${user.name}. Manage your plugins and track release reviews here.`,
            )}
          </p>
        </div>
        <div className="toolbar">
          {user.role === "admin" && (
            <a className="button" href={adminUrl} target="_blank" rel="noreferrer">
              {t("管理中心", "Admin center")} <ArrowUpRight size={15} />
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
            {t("退出登录", "Sign out")}
          </UiButton>
        </div>
      </header>
      <div className="publisher-toolbar">
        <SearchInput
          className="site-search publisher-search"
          aria-label={t("搜索我的插件", "Search my plugins")}
          placeholder={t("搜索名称或 npm 包名…", "Search by name or npm package…")}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
        <div className="toolbar">
          <Link to="/docs/plugins" className="text-link">
            {t("开发文档", "Developer docs")} <ArrowUpRight size={14} />
          </Link>
          <UiButton
            className="button"
            aria-label={t("刷新插件列表", "Refresh plugin list")}
            disabled={loading || busy}
            onClick={() => void load()}
          >
            <RefreshCw size={15} />
          </UiButton>
          <UiButton className="button primary" disabled={busy} onClick={() => openSubmit(null)}>
            <Plus size={16} />
            {t("提交插件", "Submit plugin")}
          </UiButton>
        </div>
      </div>
      <div
        className="publisher-filters"
        role="group"
        aria-label={t("筛选插件状态", "Filter by plugin status")}
      >
        {[["all", t("全部", "All")], ...Object.entries(statusNames)].map(([id, label]) => (
          <UiButton key={id} aria-pressed={filter === id} onClick={() => setFilter(id)}>
            {label}
            <span>
              {id === "all" ? groups.length : groups.filter((p) => p.releaseStatus === id).length}
            </span>
          </UiButton>
        ))}
      </div>
      {error && (
        <p className="error" role="alert">
          {errorText(error)}{" "}
          <UiButton className="text-link" onClick={() => void load()}>
            {t("重新加载", "Reload")}
          </UiButton>
        </p>
      )}
      {success && (
        <p className="success" role="status">
          {t("版本已提交，等待管理员审核。", "Version submitted for review.")}
        </p>
      )}
      {loading ? (
        <div className="card empty" role="status">
          {t("正在加载插件…", "Loading plugins…")}
        </div>
      ) : error && !rows.length ? (
        <section className="card empty">
          {t(
            "插件列表暂时不可用，请重新加载。",
            "The plugin list couldn’t be loaded. Try reloading it.",
          )}
        </section>
      ) : !shown.length ? (
        <section className="card publisher-empty">
          <span className="empty-plugin-icon">
            <Puzzle size={28} />
          </span>
          <h2>
            {groups.length
              ? t("没有匹配的插件", "No matching plugins")
              : t("让你的第一个插件，从这里开始。", "Publish your first plugin")}
          </h2>
          <p>
            {groups.length
              ? t("换一个关键词或筛选条件试试。", "Try a different keyword or filter.")
              : t(
                  "先将插件发布到 npm，再提交到 Lumo 市场审核。",
                  "Publish your plugin to npm, then submit it for review on the Lumo marketplace.",
                )}
          </p>
          {!groups.length && !error && (
            <UiButton className="button primary" onClick={() => openSubmit(null)}>
              <Plus size={16} />
              {t("提交插件", "Submit plugin")}
            </UiButton>
          )}
        </section>
      ) : (
        <section className="publisher-list" aria-label={t("我的插件列表", "My plugin list")}>
          {shown.map((plugin) => (
            <article className="card publisher-plugin" key={plugin.id}>
              <div className="publisher-plugin-top">
                <span className="plugin-list-icon">
                  <Puzzle size={22} />
                </span>
                <div>
                  <h2>
                    {plugin.manifest.name}
                    {plugin.official && <span className="pill">{t("官方", "Official")}</span>}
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
                  {t("最近提交", "Latest submission")} v{plugin.version} ·{" "}
                  {date(plugin.submittedAt)}
                </span>
                <UiButton className="button" onClick={() => openSubmit(plugin)}>
                  <Plus size={14} />
                  {t("提交新版本", "Submit a new version")}
                </UiButton>
              </div>
              {plugin.reviewNotes && (
                <p className="review-feedback">
                  <strong>{t("审核反馈", "Review feedback")}</strong>
                  {plugin.reviewNotes}
                </p>
              )}
              <details className="version-history">
                <summary>
                  {t("版本记录", "Version history")} · {plugin.versions.length}
                </summary>
                {plugin.versions.map((release) => (
                  <div className="version-entry" key={release.version}>
                    <div>
                      <strong>v{release.version}</strong>
                      <span className={`release-status ${release.releaseStatus}`}>
                        {statusNames[release.releaseStatus]}
                      </span>
                      <small>{date(release.submittedAt)}</small>
                    </div>
                    <p>{release.notes || t("暂无更新说明", "No release notes")}</p>
                    {release.reviewNotes && (
                      <p className="review-feedback">
                        <strong>{t("审核反馈", "Review feedback")}</strong>
                        {release.reviewNotes}
                        {release.reviewedAt && <small>{date(release.reviewedAt)}</small>}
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
          title={
            dialog === "version"
              ? t("提交新版本", "Submit a new version")
              : t("提交插件", "Submit plugin")
          }
          onClose={() => setDialog(null)}
          busy={busy}
          closeLabel={t("关闭弹窗", "Close dialog")}
        >
          <p className="muted dialog-description">
            {t(
              "提交已发布到 npm 的具体版本，通过审核后即可在插件市场安装。",
              "Submit a specific version already published on npm. After approval, users can install it from the marketplace.",
            )}
          </p>
          <div className="publisher-id">
            <span>{t("发布者 ID", "Publisher ID")}</span>
            <div>
              <code>{user.id}</code>
              <UiButton
                type="button"
                className="icon-button"
                aria-label={
                  copied
                    ? t("发布者 ID 已复制", "Publisher ID copied")
                    : t("复制发布者 ID", "Copy publisher ID")
                }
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
              {locale === "en" ? (
                <>
                  Set <code>lumo.publisherId</code> to this ID in package.json and publish it to npm
                  together with the manifest.
                </>
              ) : (
                <>
                  将此 ID 写入 package.json 的 <code>lumo.publisherId</code>，与包内清单一同发布到
                  npm。
                </>
              )}
            </small>
          </div>
          <form
            onSubmit={async (e) => {
              e.preventDefault();
              setFormError("");
              setSuccess(false);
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
                setSuccess(true);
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
                {t("npm 包名", "npm package name")}
                <UiInput
                  name="packageName"
                  value={draft.packageName}
                  onChange={(e) => setDraft({ ...draft, packageName: e.target.value })}
                  required
                  maxLength={214}
                  placeholder="@your-name/lumo-plugin"
                  autoComplete="off"
                  spellCheck={false}
                />
              </label>
              <label className="field">
                {t("具体版本", "Exact version")}
                <UiInput
                  name="version"
                  value={draft.version}
                  onChange={(e) => setDraft({ ...draft, version: e.target.value })}
                  required
                  maxLength={50}
                  placeholder="1.0.0"
                  autoComplete="off"
                  spellCheck={false}
                />
                <small className="muted">
                  {t(
                    "使用准确版本号；已提交版本不可覆盖。",
                    "Enter the exact version. You can’t overwrite a submitted version.",
                  )}
                </small>
              </label>
              <label className="field">
                {t("更新说明", "Release notes")}
                <UiTextarea
                  name="notes"
                  value={draft.notes}
                  onChange={(e) => setDraft({ ...draft, notes: e.target.value })}
                  maxLength={2000}
                  rows={4}
                  placeholder={t(
                    "介绍插件能力或本次更新内容…",
                    "Describe the plugin or what changed…",
                  )}
                />
              </label>
              {formError && <MessageFeedback>{errorText(formError)}</MessageFeedback>}
              <footer className="dialog-actions">
                <UiButton
                  type="button"
                  className="button"
                  disabled={busy}
                  onClick={() => setDialog(null)}
                >
                  {t("取消", "Cancel")}
                </UiButton>
                <UiButton className="button primary" disabled={busy}>
                  {busy
                    ? t("正在校验安装包…", "Validating package…")
                    : t("提交审核", "Submit for review")}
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
