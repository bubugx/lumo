import { Empty } from "@lumo/ui";
import { MessageFeedback } from "@lumo/ui";
import { Button as UiButton, Input as UiInput, Textarea as UiTextarea } from "@lumo/ui";
import React, { useEffect, useState } from "react";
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
} from "lucide-react";
import { Auth, Brand, Modal, useAccount } from "@lumo/web-shared";
import "@lumo/web-shared/style.css";
import "./style.css";
import { Feedback } from "./Feedback";
import { ClientReleases } from "./ClientReleases";

const statuses = {
  pending: "待审核",
  published: "已发布",
  rejected: "未通过",
  withdrawn: "已下架",
};
const platforms = {
  all: "全部平台",
  macos: "macOS",
  windows: "Windows",
  linux: "Linux",
  ios: "iOS",
  android: "Android",
};
const metricNames = {
  active_installations: "活跃安装量",
  launch: "应用启动",
  task_completed: "任务完成",
  task_failed: "任务失败",
};
const actionNames = {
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
const sum = (rows, metric) =>
  rows
    ?.filter((r) => r.metric === metric)
    .reduce((n, row) => n + row.value, 0) || 0;

function App() {
  const account = useAccount({ admin: true });
  const { user } = account;
  const [tab, setTab] = useState("overview");
  const [stats, setStats] = useState(null);
  const [plugins, setPlugins] = useState([]);
  const [audit, setAudit] = useState([]);
  const [error, setError] = useState("");
  const [success, setSuccess] = useState("");
  const [busy, setBusy] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [days, setDays] = useState(30);
  const [platform, setPlatform] = useState("all");
  const [selectedChartPoint, setSelectedChartPoint] = useState(null);
  const [chartMetric, setChartMetric] = useState("active_installations");
  const [filter, setFilter] = useState("all");
  const [query, setQuery] = useState("");
  const [review, setReview] = useState(null);
  const [pluginDetail, setPluginDetail] = useState(null);
  const [note, setNote] = useState("");
  const [reviewError, setReviewError] = useState("");
  const analyticsPath = `/v1/admin/analytics?days=${days}&platform=${platform}`;
  const load = async () => {
    setBusy(true);
    setError("");
    try {
      const [analytics, catalog, log] = await Promise.all([
        account.request(analyticsPath),
        account.request("/v1/admin/plugins"),
        account.request("/v1/admin/audit"),
      ]);
      setStats(analytics);
      setPlugins(catalog.plugins);
      setAudit(log.entries);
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
      setAudit([]);
      setLoaded(false);
      return;
    }
    let current = true;
    setBusy(true);
    setError("");
    Promise.all([
      account.request(analyticsPath),
      account.request("/v1/admin/plugins"),
      account.request("/v1/admin/audit"),
    ])
      .then(([analytics, catalog, log]) => {
        if (current) {
          setStats(analytics);
          setPlugins(catalog.plugins);
          setAudit(log.entries);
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
      setSuccess(
        `${review.manifest.name} v${review.version}：${statuses[status]}`,
      );
      await load();
    } catch (e) {
      setReviewError(e.message);
    } finally {
      setBusy(false);
    }
  };
  if (account.state === "loading")
    return (
      <main className="empty" role="status">
        正在恢复管理员登录…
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
  const pending = plugins.filter((p) => p.releaseStatus === "pending").length;
  const total = (metric) => sum(stats?.days, metric);
  const completed = total("task_completed"),
    failed = total("task_failed");
  const cards = [
    [
      `近 ${days} 天活跃安装估计`,
      (stats?.activeInstallations || 0).toLocaleString(),
      "所选平台 · 期间去重，同一安装跨天只计一次",
    ],
    [
      "累计安装估计",
      (stats?.estimatedInstallations || 0).toLocaleString(),
      "所有平台 · HLL 估计，约 1.6% 标准误差",
    ],
    [
      "已完成任务",
      completed.toLocaleString(),
      `失败 ${failed.toLocaleString()} 次 · 按单次 Agent 执行计数`,
    ],
    [
      "任务成功率",
      completed + failed
        ? `${((completed / (completed + failed)) * 100).toFixed(1)}%`
        : "—",
      completed + failed ? "完成 /（完成 + 失败）" : "尚无任务上报",
    ],
  ];
  const chartDays = stats?.range
    ? Array.from({ length: stats.range.days }, (_, i) =>
        new Date(Date.parse(stats.range.since) + i * 86400000)
          .toISOString()
          .slice(0, 10),
      )
    : [];
  const chart = chartDays.map((day) =>
    sum(
      stats?.days?.filter((r) => r.day === day),
      chartMetric,
    ),
  );
  const max = Math.max(1, ...chart);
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
      (filter === "all" ||
        p.releases.some((r) => r.releaseStatus === filter)) &&
      `${p.manifest.name} ${p.packageName} ${p.author}`
        .toLowerCase()
        .includes(query.trim().toLowerCase()),
  );
  const detailPlugin = grouped.find((p) => p.id === pluginDetail);
  return (
    <div className="admin-shell">
      <aside className="admin-nav">
        <Brand admin />
        <nav aria-label="管理中心导航">
          {[
            ["overview", "数据概览", BarChart3],
            ["plugins", "插件管理", Puzzle],
            ["feedback", "问题反馈", MessageSquare],
            ["clients", "客户端版本", Download],
            ["audit", "操作记录", ShieldCheck],
          ].map(([id, label, Icon]) => (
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
                  audit: "操作记录",
                  feedback: "问题反馈",
                  clients: "客户端版本",
                }[tab]
              }
            </h1>
          </div>
          <UiButton
            className="button"
            disabled={busy}
            onClick={() => void load()}
          >
            <RefreshCw size={15} />
            {busy ? "正在加载…" : "刷新"}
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
          <section className="card empty" role="status">
            {busy ? "正在加载管理数据…" : "管理数据暂时不可用，请重新加载。"}
          </section>
        ) : (
          <>
            {tab === "overview" && (
              <>
                <div className="analytics-filters">
                  <div
                    className="segmented"
                    role="group"
                    aria-label="统计时间范围"
                  >
                    {[7, 30, 90].map((n) => (
                      <UiButton
                        key={n}
                        disabled={busy}
                        aria-pressed={days === n}
                        onClick={() => setDays(n)}
                      >
                        近 {n} 天
                      </UiButton>
                    ))}
                  </div>
                  <div
                    className="platform-filters"
                    role="group"
                    aria-label="筛选统计平台"
                  >
                    {Object.entries(platforms).map(([id, label]) => (
                      <UiButton
                        key={id}
                        disabled={busy}
                        aria-pressed={platform === id}
                        onClick={() => setPlatform(id)}
                      >
                        {label}
                      </UiButton>
                    ))}
                  </div>
                </div>
                {!stats?.days?.length && (
                  <div className="analytics-notice" role="status">
                    <strong>当前范围尚未收到匿名统计</strong>
                    <p>
                      新版客户端默认开启匿名统计；用户可在设置中关闭。旧版需在「设置
                      → 移动连接 →
                      匿名使用统计」开启。任务计数在完成后短暂合并上传，关闭统计的设备不会计入。
                    </p>
                  </div>
                )}
                {stats?.lastReportAt && (
                  <p className="muted analytics-received">
                    最近收到上报：{time(stats.lastReportAt)}
                  </p>
                )}
                <section className="metric-grid" aria-label="使用统计">
                  {cards.map(([title, value, caption]) => (
                    <article className="card" key={title}>
                      <span>{title}</span>
                      <strong>{value}</strong>
                      <small>{caption}</small>
                    </article>
                  ))}
                </section>
                <div className="analytics-columns">
                  <section className="card chart">
                    <header>
                      <h2>使用趋势</h2>
                      <span className="muted">{platforms[platform]} · UTC</span>
                    </header>
                    <div
                      className="chart-metrics"
                      role="group"
                      aria-label="趋势指标"
                    >
                      {Object.entries(metricNames).map(([id, label]) => (
                        <UiButton
                          key={id}
                          aria-pressed={chartMetric === id}
                          onClick={() => {
                            setChartMetric(id);
                            setSelectedChartPoint(null);
                          }}
                        >
                          {label}
                        </UiButton>
                      ))}
                    </div>
                    <div
                      className="chart-bars"
                      role="group"
                      aria-label={`${metricNames[chartMetric]}，近 ${days} 天每日趋势`}
                    >
                      {chart.map((n, i) => (
                        <UiButton
                          key={chartDays[i]}
                          type="button"
                          aria-label={`${chartDays[i]} ${metricNames[chartMetric]}：${n}`}
                          aria-pressed={
                            selectedChartPoint?.day === chartDays[i] &&
                            selectedChartPoint?.metric === chartMetric
                          }
                          onMouseEnter={() =>
                            setSelectedChartPoint({
                              day: chartDays[i],
                              value: n,
                              metric: chartMetric,
                            })
                          }
                          onFocus={() =>
                            setSelectedChartPoint({
                              day: chartDays[i],
                              value: n,
                              metric: chartMetric,
                            })
                          }
                          onClick={() =>
                            setSelectedChartPoint({
                              day: chartDays[i],
                              value: n,
                              metric: chartMetric,
                            })
                          }
                        >
                          {n > 0 && <span className="chart-value">{n}</span>}
                          <i style={{ height: `${(n / max) * 160}px` }} />
                        </UiButton>
                      ))}
                    </div>
                    <p
                      className="chart-reading"
                      role="status"
                      aria-live="polite"
                    >
                      {selectedChartPoint &&
                      chartDays.includes(selectedChartPoint.day) &&
                      selectedChartPoint.metric === chartMetric
                        ? `${selectedChartPoint.day}（UTC） · ${metricNames[chartMetric]}：${chart[chartDays.indexOf(selectedChartPoint.day)].toLocaleString()}`
                        : "悬停、点击或触摸柱形查看每日数值"}
                    </p>
                    {!chart.some(Boolean) && (
                      <p className="chart-empty">所选范围暂无上报数据</p>
                    )}
                    <div className="chart-axis">
                      <span>{chartDays[0]}</span>
                      <span>{chartDays.at(-1)}</span>
                    </div>
                    <details className="daily-data">
                      <summary>查看每日数值</summary>
                      <div className="table-scroll">
                        <table>
                          <thead>
                            <tr>
                              <th>日期（UTC）</th>
                              <th>{metricNames[chartMetric]}</th>
                            </tr>
                          </thead>
                          <tbody>
                            {chartDays.map((day, i) => (
                              <tr key={day}>
                                <td>{day}</td>
                                <td>{chart[i]}</td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    </details>
                  </section>
                  <section className="card storage-card">
                    <ShieldCheck size={26} />
                    <h2>数据与保留</h2>
                    <p>
                      聊天、项目、文件和模型配置保留在用户设备。统计只保存数值聚合及固定
                      4 KB 基数草图。
                    </p>
                    <dl>
                      <div>
                        <dt>原始标识与事件</dt>
                        <dd>不保存</dd>
                      </div>
                      <div>
                        <dt>每日聚合</dt>
                        <dd>{stats?.retention?.aggregates || 400} 天</dd>
                      </div>
                      <div>
                        <dt>管理操作记录</dt>
                        <dd>{stats?.retention?.audit || 90} 天</dd>
                      </div>
                      <div>
                        <dt>当前数据库</dt>
                        <dd>
                          {((stats?.databaseBytes || 0) / 1024 / 1024).toFixed(
                            2,
                          )}{" "}
                          MB
                        </dd>
                      </div>
                    </dl>
                    <small>
                      设备统计不等于注册用户数；关闭上报的设备不会计入。
                    </small>
                  </section>
                </div>
                <section className="card platform-summary">
                  <div className="table-toolbar">
                    <h2>平台分布</h2>
                    <span className="muted">近 {days} 天 · 全部平台</span>
                  </div>
                  <div className="table-scroll">
                    <table>
                      <thead>
                        <tr>
                          <th>平台</th>
                          <th>活跃安装日</th>
                          <th>启动次数</th>
                          <th>任务完成</th>
                          <th>任务失败</th>
                        </tr>
                      </thead>
                      <tbody>
                        {Object.entries(platforms)
                          .filter(([id]) => id !== "all")
                          .map(([id, label]) => {
                            const rows = stats?.platforms?.filter(
                              (r) => r.platform === id,
                            );
                            return (
                              <tr key={id}>
                                <td>{label}</td>
                                {[
                                  "active_installations",
                                  "launch",
                                  "task_completed",
                                  "task_failed",
                                ].map((metric) => (
                                  <td key={metric}>
                                    {sum(rows, metric).toLocaleString()}
                                  </td>
                                ))}
                              </tr>
                            );
                          })}
                      </tbody>
                    </table>
                  </div>
                </section>
                <section className="card pending-summary">
                  <div>
                    <h2>插件与发布者</h2>
                    <p>
                      {stats?.plugins || 0} 个插件 · {stats?.publishers || 0}{" "}
                      个发布者账户 · {pending} 个版本待审核
                    </p>
                  </div>
                  <UiButton
                    className="button"
                    onClick={() => {
                      setTab("plugins");
                      setFilter("pending");
                    }}
                  >
                    查看审核队列 <ArrowUpRight size={15} />
                  </UiButton>
                </section>
              </>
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
                <div
                  className="status-tabs"
                  role="group"
                  aria-label="筛选审核状态"
                >
                  {[["all", "全部"], ...Object.entries(statuses)].map(
                    ([id, label]) => (
                      <UiButton
                        key={id}
                        aria-pressed={filter === id}
                        onClick={() => setFilter(id)}
                      >
                        {label}
                      </UiButton>
                    ),
                  )}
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
                      {shown.map((p) => (
                        <tr key={p.id}>
                          <td>
                            <strong>{p.manifest.name}</strong>
                            {p.official && (
                              <span className="official">官方</span>
                            )}
                            <small>{p.packageName}</small>
                            <small>{time(p.submittedAt)}</small>
                          </td>
                          <td>{p.author}</td>
                          <td>
                            {p.version}
                            <small>
                              {p.releases.length} 次发布
                              {p.releases.some(
                                (r) => r.releaseStatus === "pending",
                              )
                                ? " · 有待审核版本"
                                : ""}
                            </small>
                          </td>
                          <td>
                            <span
                              className={`release-status ${p.releaseStatus}`}
                            >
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
                                    await account.request(
                                      `/v1/admin/plugins/${p.id}/official`,
                                      {
                                        method: "POST",
                                        body: JSON.stringify({
                                          official: !p.official,
                                        }),
                                      },
                                    );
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
                {!shown.length && (
                  <Empty title={plugins.length ? "没有匹配的插件" : "尚无插件提交"} description={plugins.length ? "试试调整筛选条件。" : "新版本提交后会在这里等待审核。"} />
                )}
              </section>
            )}
            {tab === "feedback" && <Feedback request={account.request} />}
            {tab === "clients" && <ClientReleases request={account.request} />}
            {tab === "audit" && (
              <section className="card">
                <h2>最近 100 条管理操作</h2>
                <p className="muted">
                  保留 {stats?.retention?.audit || 90} 天，用于追踪市场变更。
                </p>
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
                      {audit.map((a, i) => (
                        <tr key={i}>
                          <td>{actionNames[a.action] || a.action}</td>
                          <td>{a.actor || "—"}</td>
                          <td>{a.target}</td>
                          <td>{time(a.created)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                {!audit.length && <Empty title="暂无管理操作" size="compact" />}
              </section>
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
                {detailPlugin.releases.map((release) => (
                  <tr key={release.version}>
                    <td>{release.version}</td>
                    <td>
                      <span
                        className={`release-status ${release.releaseStatus}`}
                      >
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
          {reviewError && (
            <MessageFeedback>{reviewError}</MessageFeedback>
          )}
          <footer className="dialog-actions review-actions">
            <UiButton
              className="button"
              disabled={busy || review.releaseStatus === "withdrawn"}
              onClick={() => void act("withdrawn")}
            >
              下架
            </UiButton>
            <UiButton
              className="button"
              disabled={busy}
              onClick={() => void act("rejected")}
            >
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

import "@lumo/ui/style.css";
