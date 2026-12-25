import { Recommendations } from "./Recommendations";
import { Sponsors } from "./Sponsors";
import { AdminPagination, DEFAULT_PAGE_SIZE, useListPagination } from "./AdminPagination";
import { Empty } from "@lumo/ui";
import { MessageFeedback } from "@lumo/ui";
import { Button as UiButton, Input as UiInput, Textarea as UiTextarea } from "@lumo/ui";
import React, { lazy, Suspense, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import {
  BarChart3,
  Puzzle,
  ShieldCheck,
  RefreshCw,
  ArrowUpRight,
  LogOut,
  Check,
  Search,
  Inbox,
  MessageSquare,
  Download,
  Megaphone,
  HeartHandshake,
} from "lucide-react";
import { Auth, Brand, Modal, useAccount } from "@lumo/web-shared";
import "@lumo/web-shared/style.less";
import "./style.less";
import { Feedback } from "./Feedback";
import { ClientReleases } from "./ClientReleases";
import { LoadingState } from "./LoadingState";
const Analytics = lazy(() => import("./Analytics"));

const statuses = {
  pending: "待审核",
  published: "已发布",
  rejected: "未通过",
  withdrawn: "已下架",
};
const actionNames = {
  recommendation_created: "新增推荐",
  recommendation_updated: "更新推荐",
  recommendation_limit_updated: "更新默认展示数量",
  recommendation_reordered: "调整推荐顺序",
  recommendation_deleted: "删除推荐",
  sponsor_created: "新增赞助条目",
  sponsor_updated: "更新赞助条目",
  sponsor_deleted: "删除赞助条目",
  official_plugin_published: "发布官方插件",
  submit: "提交版本",
  published: "审核通过",
  rejected: "审核拒绝",
  withdrawn: "下架版本",
  official: "调整官方标记",
  feedback_update: "更新反馈处理记录",
  feedback_delete: "删除反馈",
  client_release_created: "登记客户端版本",
  client_release_published: "发布客户端版本",
  client_release_withdrawn: "下架客户端版本",
};
const time = (value) =>
  new Date(value).toLocaleString("zh-CN", {
    dateStyle: "medium",
    timeStyle: "short",
  });

function App() {
  const account = useAccount({ admin: true });
  const { user } = account;
  const [tab, setTab] = useState("overview");
  const [stats, setStats] = useState(null);
  const [plugins, setPlugins] = useState([]);
  const [revision, setRevision] = useState(0);
  const [error, setError] = useState("");
  const [success, setSuccess] = useState("");
  const [busy, setBusy] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [days, setDays] = useState(30);
  const [platform, setPlatform] = useState("all");
  const [filter, setFilter] = useState("all");
  const [query, setQuery] = useState("");
  const [review, setReview] = useState(null);
  const [pluginDetail, setPluginDetail] = useState(null);
  const [note, setNote] = useState("");
  const [reviewError, setReviewError] = useState("");
  const pending = plugins.filter((p) => p.releaseStatus === "pending").length;
  const grouped = [
    ...plugins
      .reduce((groups, release) => {
        const existing = groups.get(release.id);
        if (existing) existing.releases.push(release);
        else groups.set(release.id, { ...release, releases: [release] });
        return groups;
      }, new Map())
      .values(),
  ].map((plugin) => {
    const releases = plugin.releases.sort(
      (a, b) =>
        b.submittedAt - a.submittedAt ||
        b.version.localeCompare(a.version, undefined, { numeric: true }),
    );
    return { ...releases[0], releases };
  });
  const shown = grouped.filter(
    (p) =>
      (filter === "all" || p.releases.some((r) => r.releaseStatus === filter)) &&
      `${p.manifest.name} ${p.packageName} ${p.author}`
        .toLowerCase()
        .includes(query.trim().toLowerCase()),
  );
  const detailPlugin = grouped.find((p) => p.id === pluginDetail);
  const pluginPages = useListPagination(shown, `${filter}/${query.trim().toLowerCase()}`);
  const releasePages = useListPagination<any>(detailPlugin?.releases ?? [], pluginDetail ?? "");
  const analyticsPath = `/v1/admin/analytics?days=${days}&platform=${platform}`;
  const load = async () => {
    setBusy(true);
    setError("");
    try {
      const [analytics, catalog] = await Promise.all([
        account.request(analyticsPath),
        account.request("/v1/admin/plugins"),
      ]);
      setStats(analytics);
      setPlugins(catalog.plugins);
      setRevision((value) => value + 1);
      setLoaded(true);
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  };
  useEffect(() => {
    if (!user) {
      setReview(null);
      setPluginDetail(null);
      setPlugins([]);
      setStats(null);

      setLoaded(false);
      return;
    }
    let current = true;
    setBusy(true);
    setError("");
    Promise.all([account.request(analyticsPath), account.request("/v1/admin/plugins")])
      .then(([analytics, catalog]) => {
        if (current) {
          setStats(analytics);
          setPlugins(catalog.plugins);
          setRevision((value) => value + 1);
          setLoaded(true);
        }
      })
      .catch((e) => {
        if (current) setError(e.message);
      })
      .finally(() => {
        if (current) setBusy(false);
      });
    return () => {
      current = false;
    };
  }, [user?.id, days, platform]);
  const act = async (status) => {
    if (status === "rejected" && !note.trim()) {
      setReviewError("请填写拒绝原因，便于发布者修改。");
      return;
    }
    setBusy(true);
    setReviewError("");
    setSuccess("");
    try {
      await account.request(`/v1/admin/plugins/${review.id}/review`, {
        method: "POST",
        body: JSON.stringify({ version: review.version, status, notes: note }),
      });
      setReview(null);
      setNote("");
      setSuccess(`${review.manifest.name} v${review.version}：${statuses[status]}`);
      await load();
    } catch (e) {
      setReviewError(e.message);
    } finally {
      setBusy(false);
    }
  };
  if (account.state === "loading")
    return (
      <main className="admin-auth">
        <LoadingState label="正在恢复管理员登录…" />
      </main>
    );
  if (account.state === "error")
    return (
      <main className="admin-auth">
        <section className="card">
          <h1>暂时无法连接</h1>
          <MessageFeedback>{account.error}</MessageFeedback>
          <UiButton className="button" onClick={account.refresh}>
            重新连接
          </UiButton>
        </section>
      </main>
    );
  if (!user)
    return (
      <main className="admin-auth">
        <Auth admin onLogin={account.onLogin} notice={account.error} />
      </main>
    );
  return (
    <div className="admin-shell">
      <aside className="admin-nav">
        <Brand admin />
        <nav aria-label="管理中心导航">
          {(
            [
              ["overview", "数据概览", BarChart3],
              ["plugins", "插件管理", Puzzle],
              ["feedback", "问题反馈", MessageSquare],
              ["clients", "客户端版本", Download],
              ["recommendations", "推荐管理", Megaphone],
              ["sponsors", "赞助管理", HeartHandshake],
              ["audit", "操作记录", ShieldCheck],
            ] as const
          ).map(([id, label, Icon]) => (
            <UiButton
              key={id}
              aria-current={tab === id ? "page" : undefined}
              className={tab === id ? "active" : ""}
              onClick={() => setTab(id)}
            >
              <Icon size={18} />
              {label}
              {id === "plugins" && pending > 0 && <i>{pending}</i>}
            </UiButton>
          ))}
        </nav>
        <div className="admin-user">
          <span>{user.name.slice(0, 1)}</span>
          <div>
            <strong>{user.name}</strong>
            <small>系统管理员</small>
          </div>
          <UiButton
            className="icon-button"
            aria-label="退出登录"
            disabled={busy}
            onClick={async () => {
              try {
                await account.logout();
              } catch (e) {
                setError(e.message);
              }
            }}
          >
            <LogOut size={17} />
          </UiButton>
        </div>
      </aside>
      <main className="admin-main">
        <header>
          <div>
            <h1>
              {
                {
                  overview: "数据概览",
                  plugins: "插件管理",
                  recommendations: "推荐管理",
                  sponsors: "赞助管理",
                  audit: "操作记录",
                  feedback: "问题反馈",
                  clients: "客户端版本",
                }[tab]
              }
            </h1>
          </div>
          <UiButton className="button" loading={busy} onClick={() => void load()}>
            <RefreshCw size={15} />
            刷新
          </UiButton>
        </header>
        {error && (
          <p className="error" role="alert">
            {error}{" "}
            <UiButton className="text-link" onClick={() => void load()}>
              重试
            </UiButton>
          </p>
        )}
        {success && (
          <p className="success" role="status">
            {success}
          </p>
        )}
        {!loaded ? (
          <section aria-busy={busy}>
            {busy || !error ? (
              <LoadingState label="正在加载管理数据…" overview />
            ) : (
              <Empty title="管理数据暂时不可用" description="请点击上方重试重新加载。" />
            )}
          </section>
        ) : (
          <>
            {tab === "overview" && (
              <Suspense fallback={<LoadingState label="正在加载数据图表…" overview />}>
                <Analytics
                  request={account.request}
                  stats={stats}
                  days={days}
                  platform={platform}
                  busy={busy}
                  setDays={setDays}
                  setPlatform={setPlatform}
                  pending={pending}
                  onReview={() => {
                    setTab("plugins");
                    setFilter("pending");
                  }}
                />
              </Suspense>
            )}
            {tab === "plugins" && (
              <section className="card plugin-table">
                <div className="table-toolbar">
                  <h2>
                    插件 <small>{grouped.length}</small>
                  </h2>
                  <label className="admin-search">
                    <Search size={17} />
                    <UiInput
                      aria-label="搜索插件、包名或发布者"
                      placeholder="搜索插件、包名或发布者…"
                      value={query}
                      onChange={(e) => setQuery(e.target.value)}
                    />
                  </label>
                </div>
                <div className="status-tabs" role="group" aria-label="筛选审核状态">
                  {[["all", "全部"], ...Object.entries(statuses)].map(([id, label]) => (
                    <UiButton key={id} aria-pressed={filter === id} onClick={() => setFilter(id)}>
                      {label}
                    </UiButton>
                  ))}
                </div>
                <div className="table-scroll">
                  <table>
                    <thead>
                      <tr>
                        <th>插件 / 最近提交</th>
                        <th>发布者</th>
                        <th>最新版本 / 发布记录</th>
                        <th>状态</th>
                        <th>操作</th>
                      </tr>
                    </thead>
                    <tbody>
                      {pluginPages.items.map((p) => (
                        <tr key={p.id}>
                          <td>
                            <strong>{p.manifest.name}</strong>
                            {p.official && <span className="official">官方</span>}
                            <small>{p.packageName}</small>
                            <small>{time(p.submittedAt)}</small>
                          </td>
                          <td>{p.author}</td>
                          <td>
                            {p.version}
                            <small>
                              {p.releases.length} 次发布
                              {p.releases.some((r) => r.releaseStatus === "pending")
                                ? " · 有待审核版本"
                                : ""}
                            </small>
                          </td>
                          <td>
                            <span className={`release-status ${p.releaseStatus}`}>
                              {statuses[p.releaseStatus]}
                            </span>
                          </td>
                          <td>
                            <div className="row-actions">
                              <UiButton
                                className="button"
                                disabled={busy}
                                onClick={() => {
                                  setPluginDetail(p.id);
                                }}
                              >
                                查看详情
                              </UiButton>
                              <UiButton
                                className="button"
                                disabled={busy}
                                onClick={async () => {
                                  setBusy(true);
                                  setError("");
                                  try {
                                    await account.request(`/v1/admin/plugins/${p.id}/official`, {
                                      method: "POST",
                                      body: JSON.stringify({
                                        official: !p.official,
                                      }),
                                    });
                                    setSuccess(
                                      `${p.manifest.name}：${p.official ? "已取消官方标记" : "已标记为官方"}`,
                                    );
                                    await load();
                                  } catch (e) {
                                    setError(e.message);
                                  } finally {
                                    setBusy(false);
                                  }
                                }}
                              >
                                {p.official ? "取消官方" : "设为官方"}
                              </UiButton>
                            </div>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                <AdminPagination {...pluginPages.pagination} label="插件分页" />
                {!shown.length && (
                  <Empty
                    title={plugins.length ? "没有匹配的插件" : "尚无插件提交"}
                    description={
                      plugins.length ? "试试调整筛选条件。" : "新版本提交后会在这里等待审核。"
                    }
                  />
                )}
              </section>
            )}
            {tab === "feedback" && <Feedback request={account.request} />}
            {tab === "clients" && <ClientReleases request={account.request} />}
            {tab === "recommendations" && (
              <Recommendations request={account.request} revision={revision} />
            )}
            {tab === "sponsors" && <Sponsors request={account.request} revision={revision} />}
            {tab === "audit" && (
              <Audit
                request={account.request}
                revision={revision}
                retention={stats?.retention?.audit || 90}
              />
            )}
          </>
        )}
      </main>
      {detailPlugin && !review && (
        <Modal
          title="插件详情"
          className="plugin-detail-dialog"
          busy={busy}
          onClose={() => setPluginDetail(null)}
        >
          <h3>{detailPlugin.manifest.name}</h3>
          <p className="muted">
            {detailPlugin.packageName} · {detailPlugin.author}
          </p>
          <p>{detailPlugin.manifest.description}</p>
          <h3>发布记录（{detailPlugin.releases.length}）</h3>
          <div className="table-scroll">
            <table>
              <thead>
                <tr>
                  <th>版本</th>
                  <th>状态</th>
                  <th>提交时间</th>
                  <th>操作</th>
                </tr>
              </thead>
              <tbody>
                {releasePages.items.map((release) => (
                  <tr key={release.version}>
                    <td>{release.version}</td>
                    <td>
                      <span className={`release-status ${release.releaseStatus}`}>
                        {statuses[release.releaseStatus]}
                      </span>
                    </td>
                    <td>{time(release.submittedAt)}</td>
                    <td>
                      <UiButton
                        className="button"
                        onClick={() => {
                          setReview(release);
                          setNote(release.reviewNotes || "");
                          setReviewError("");
                        }}
                      >
                        查看 / 审核
                      </UiButton>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <AdminPagination {...releasePages.pagination} label="插件发布记录分页" />
        </Modal>
      )}
      {review && (
        <Modal
          title="插件审核"
          busy={busy}
          onClose={() => setReview(null)}
          className="review-dialog"
        >
          <div className="review-name">
            <h3>{review.manifest.name}</h3>
            <span className={`release-status ${review.releaseStatus}`}>
              {statuses[review.releaseStatus]}
            </span>
          </div>
          <p className="muted">
            {review.packageName} · v{review.version}
          </p>
          <p>{review.manifest.description}</p>
          <div className="review-meta">
            <span>发布者：{review.author}</span>
            <span>提交于 {time(review.submittedAt)}</span>
          </div>
          <h3>版本说明</h3>
          <p className="release-notes">{review.notes || "暂无更新说明"}</p>
          <h3>请求权限</h3>
          {review.manifest.permissions.length ? (
            <ul className="permission-list">
              {review.manifest.permissions.map((p) => (
                <li key={p}>
                  <code>{p}</code>
                </li>
              ))}
            </ul>
          ) : (
            <p className="muted">未请求额外权限</p>
          )}
          <h3>展示入口</h3>
          <p>
            {[
              review.manifest.contributes?.sidebar && "左侧应用面板",
              review.manifest.contributes?.tool && "右侧工具面板",
            ]
              .filter(Boolean)
              .join(" · ") || "无入口纯逻辑"}
          </p>
          <details className="integrity-details">
            <summary>分发完整性（SHA-512）</summary>
            <code>{review.integrity}</code>
          </details>
          <a
            className="text-link"
            href={`https://www.npmjs.com/package/${review.packageName}/v/${review.version}`}
            target="_blank"
            rel="noreferrer"
          >
            查看 npm 安装包 <ArrowUpRight size={14} />
          </a>
          <label className="field">
            审核说明
            <UiTextarea
              value={note}
              onChange={(e) => setNote(e.target.value)}
              rows={3}
              maxLength={2000}
              placeholder="说明审核结论，拒绝时需要填写原因…"
              disabled={busy}
            />
          </label>
          {reviewError && <MessageFeedback>{reviewError}</MessageFeedback>}
          <footer className="dialog-actions review-actions">
            <UiButton
              className="button"
              disabled={busy || review.releaseStatus === "withdrawn"}
              onClick={() => void act("withdrawn")}
            >
              下架
            </UiButton>
            <UiButton className="button" disabled={busy} onClick={() => void act("rejected")}>
              拒绝
            </UiButton>
            <UiButton
              className="button primary"
              disabled={busy || review.releaseStatus === "published"}
              onClick={() => void act("published")}
            >
              <Check size={15} />
              通过并上架
            </UiButton>
          </footer>
        </Modal>
      )}
    </div>
  );
}
createRoot(document.getElementById("root")).render(<App />);

import "@lumo/ui/style.less";

function Audit({ request, revision, retention }) {
  const [{ page, pageSize }, setCursor] = useState({ page: 1, pageSize: DEFAULT_PAGE_SIZE });
  const [data, setData] = useState(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  useEffect(() => {
    let active = true;
    setLoading(true);
    setError("");
    request(`/v1/admin/audit?page=${page}&pageSize=${pageSize}`)
      .then((result) => {
        if (active) {
          setData(result);
          if (page !== result.page) setCursor({ page: result.page, pageSize });
        }
      })
      .catch((e) => {
        if (active) setError(e.message);
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [page, pageSize, revision]);
  return (
    <section className="card" aria-busy={loading}>
      <div className="recommendation-bar">
        <h2>管理操作</h2>
        <span className="muted">保留 {retention} 天</span>
      </div>
      {error && <p role="alert">{error}</p>}
      {loading && !data && <p role="status">正在加载记录…</p>}
      {data &&
        (data.total ? (
          <>
            <div className="table-scroll">
              <table>
                <thead>
                  <tr>
                    <th>操作</th>
                    <th>操作者</th>
                    <th>目标</th>
                    <th>时间</th>
                  </tr>
                </thead>
                <tbody>
                  {data.entries.map((a) => (
                    <tr key={a.id}>
                      <td>{actionNames[a.action] || a.action}</td>
                      <td>{a.actor || "—"}</td>
                      <td>{a.target}</td>
                      <td>{time(a.created)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            <AdminPagination
              total={data.total}
              page={data.page}
              pageSize={data.pageSize}
              onChange={(nextPage, nextSize) => setCursor({ page: nextPage, pageSize: nextSize })}
              disabled={loading}
              label="操作记录分页"
            />
          </>
        ) : (
          <Empty title="暂无管理操作" size="compact" />
        ))}
    </section>
  );
}
