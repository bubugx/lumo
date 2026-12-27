import { DataTable } from "./DataTable";
import { adminError } from "./errors";
import { useWebsiteLanguage, getWebsiteLocale } from "@lumo/web-shared/language";
import {
  Button as UiButton,
  Empty,
  MessageFeedback,
  SearchInput,
  Select,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
  Textarea as UiTextarea,
} from "@lumo/web-shared/primitives";
import { AdminPagination, DEFAULT_PAGE_SIZE, useListPagination } from "./AdminPagination";
import React, { lazy, Suspense, useEffect, useState } from "react";
import {
  BarChart3,
  Puzzle,
  ShieldCheck,
  RefreshCw,
  ArrowUpRight,
  LogOut,
  Check,
  ChevronRight,
  PanelLeft,
  ExternalLink,
  MessageSquare,
  Download,
  Megaphone,
  HeartHandshake,
} from "lucide-react";
import { Brand, Modal, type useAccount } from "@lumo/web-shared";
import { LoadingState, SectionLoadBoundary } from "./LoadingState";
import { AdminPreferences, siteUrl } from "./AdminLogin";
const Analytics = lazy(() => import("./Analytics"));
const Feedback = lazy(() => import("./Feedback").then(({ Feedback }) => ({ default: Feedback })));
const ClientReleases = lazy(() =>
  import("./ClientReleases").then(({ ClientReleases }) => ({ default: ClientReleases })),
);
const Recommendations = lazy(() =>
  import("./Recommendations").then(({ Recommendations }) => ({ default: Recommendations })),
);
const Sponsors = lazy(() => import("./Sponsors").then(({ Sponsors }) => ({ default: Sponsors })));

const time = (value) =>
  new Date(value).toLocaleString(getWebsiteLocale(), {
    dateStyle: "medium",
    timeStyle: "short",
  });

export default function AdminWorkspace({ account }: { account: ReturnType<typeof useAccount> }) {
  const { t } = useWebsiteLanguage();
  const sections = [
    {
      id: "overview",
      label: t("数据概览", "Overview"),
      icon: BarChart3,
    },
    {
      id: "plugins",
      label: t("插件管理", "Plugins"),
      icon: Puzzle,
    },
    {
      id: "feedback",
      label: t("问题反馈", "Feedback"),
      icon: MessageSquare,
    },
    {
      id: "clients",
      label: t("客户端版本", "Client releases"),
      icon: Download,
    },
    {
      id: "recommendations",
      label: t("推荐管理", "Recommendations"),
      icon: Megaphone,
    },
    {
      id: "sponsors",
      label: t("赞助管理", "Sponsors"),
      icon: HeartHandshake,
    },
    {
      id: "audit",
      label: t("操作记录", "Audit log"),
      icon: ShieldCheck,
    },
  ] as const;

  const statuses = {
    pending: t("待审核", "Pending"),
    published: t("已发布", "Published"),
    rejected: t("未通过", "Rejected"),
    withdrawn: t("已下架", "Withdrawn"),
  };

  type AdminSection = (typeof sections)[number]["id"];

  const sectionGroups = [
    { label: t("运营", "Operations"), sections: sections.slice(0, 3) },
    { label: t("发布与维护", "Publishing"), sections: sections.slice(3) },
  ];

  function sectionFromLocation(): AdminSection {
    const value = new URLSearchParams(window.location.search).get("view");
    return sections.find(({ id }) => id === value)?.id ?? "overview";
  }

  const [compact, setCompact] = useState(false);

  const { user } = account;
  const [tab, setTab] = useState(sectionFromLocation);
  const currentSection = sections.find(({ id }) => id === tab) ?? sections[0];
  const openSection = (next: AdminSection) => {
    if (next === tab) return;
    setSuccess("");
    const url = new URL(window.location.href);
    if (next === "overview") url.searchParams.delete("view");
    else url.searchParams.set("view", next);
    window.history.pushState(null, "", url);
    setTab(next);
    window.scrollTo({ top: 0, behavior: "instant" });
  };
  useEffect(() => {
    const restore = () => setTab(sectionFromLocation());
    window.addEventListener("popstate", restore);
    return () => window.removeEventListener("popstate", restore);
  }, []);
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
      setReviewError(
        t(
          "请填写拒绝原因，便于发布者修改。",
          "Explain why the release was rejected so the publisher can revise it.",
        ),
      );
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
        t(
          `${review.manifest.name} v${review.version}：${statuses[status]}`,
          `${review.manifest.name} v${review.version} · ${statuses[status]}`,
        ),
      );
      await load();
    } catch (e) {
      setReviewError(e.message);
    } finally {
      setBusy(false);
    }
  };
  useEffect(() => {
    document.title = `${currentSection.label} · Lumo Admin`;
  }, [currentSection.label]);
  const logout = (
    <UiButton
      className="icon-button"
      aria-label={t("退出登录", "Sign out")}
      title={t("退出登录", "Sign out")}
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
  );
  const pluginColumns = [
    {
      id: "plugin",
      header: t("插件 / 最近提交", "Plugin / last submission"),
      render: (p) => (
        <>
          <strong>{p.manifest.name}</strong>
          {p.official && <span className="official">{t("官方", "Official")}</span>}
          <small>{p.packageName}</small>
          <small>{time(p.submittedAt)}</small>
        </>
      ),
    },
    {
      id: "publisher",
      header: t("发布者", "Publisher"),
      render: (p) => (
        <>
          <span className="plugin-mobile-label" aria-hidden="true">
            {t("发布者", "Publisher")}
          </span>
          {p.author}
        </>
      ),
    },
    {
      id: "version",
      header: t("最新版本 / 发布记录", "Latest version / history"),
      render: (p) => (
        <>
          <span className="plugin-mobile-label" aria-hidden="true">
            {t("最新版本", "Latest version")}
          </span>
          {p.version}
          <small>
            {p.releases.length} {t("次发布", "releases")}{" "}
            {p.releases.some((r) => r.releaseStatus === "pending")
              ? t(" · 有待审核版本", " · Pending review")
              : ""}
          </small>
        </>
      ),
    },
    {
      id: "status",
      header: t("状态", "Status"),
      render: (p) => (
        <>
          <span className={`release-status ${p.releaseStatus}`}>{statuses[p.releaseStatus]}</span>
        </>
      ),
    },
    {
      id: "actions",
      header: t("操作", "Actions"),
      render: (p) => (
        <>
          <div className="row-actions">
            <UiButton
              size="sm"
              disabled={busy}
              onClick={() => {
                setPluginDetail(p.id);
              }}
            >
              {t("查看详情", "Details")}
            </UiButton>
            <UiButton
              size="sm"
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
                    t(
                      `${p.manifest.name}：${p.official ? "已取消官方标记" : "已标记为官方"}`,
                      `${p.manifest.name} · ${p.official ? "Official label removed" : "Marked as official"}`,
                    ),
                  );
                  await load();
                } catch (e) {
                  setError(e.message);
                } finally {
                  setBusy(false);
                }
              }}
            >
              {p.official
                ? t("取消官方", "Remove official label")
                : t("设为官方", "Mark as official")}
            </UiButton>
          </div>
        </>
      ),
      className: "table-actions",
    },
  ];
  const releaseColumns = [
    { id: "version", header: t("版本", "Version"), render: (release) => release.version },
    {
      id: "status",
      header: t("状态", "Status"),
      render: (release) => (
        <>
          <span className={`release-status ${release.releaseStatus}`}>
            {statuses[release.releaseStatus]}
          </span>
        </>
      ),
    },
    {
      id: "submitted",
      header: t("提交时间", "Submitted"),
      render: (release) => time(release.submittedAt),
    },
    {
      id: "actions",
      header: t("操作", "Actions"),
      render: (release) => (
        <>
          <UiButton
            size="sm"
            onClick={() => {
              setReview(release);
              setNote(release.reviewNotes || "");
              setReviewError("");
            }}
          >
            {t("查看 / 审核", "Review")}
          </UiButton>
        </>
      ),
      className: "table-actions",
    },
  ];
  const displayName = user.name === "管理员" ? t("管理员", "Admin") : user.name;
  return (
    <div className="admin-shell" data-compact={compact}>
      <a href="#admin-content" className="admin-skip">
        {t("跳到正文", "Skip to content")}
      </a>
      <aside className="admin-nav" id="admin-sidebar">
        <a href={siteUrl} className="admin-brand" aria-label={t("Lumo 官网", "Lumo website")}>
          <Brand admin />
          <span>{t("管理中心", "Admin")}</span>
        </a>
        <nav aria-label={t("管理中心导航", "Admin navigation")}>
          {sectionGroups.map((group) => (
            <div
              className="admin-nav-group"
              role="group"
              aria-label={group.label}
              key={group.sections[0].id}
            >
              <p>{group.label}</p>
              {group.sections.map(({ id, label, icon: Icon }) => (
                <UiButton
                  key={id}
                  type="button"
                  title={label}
                  aria-current={tab === id ? "page" : undefined}
                  data-active={tab === id}
                  onClick={() => openSection(id)}
                >
                  <Icon size={17} aria-hidden="true" />
                  <span>{label}</span>
                </UiButton>
              ))}
            </div>
          ))}
        </nav>
        <div className="admin-user">
          <span aria-hidden="true">{displayName.slice(0, 1)}</span>
          <div>
            <strong title={displayName}>{displayName}</strong>
            <small>{t("系统管理员", "Administrator")}</small>
          </div>
          {logout}
        </div>
      </aside>
      <header className="admin-topbar">
        <div className="admin-breadcrumb">
          <UiButton
            size="icon"
            aria-controls="admin-sidebar"
            aria-expanded={!compact}
            aria-label={
              compact ? t("展开侧边栏", "Expand sidebar") : t("折叠侧边栏", "Collapse sidebar")
            }
            onClick={() => setCompact(!compact)}
          >
            <PanelLeft size={17} />
          </UiButton>
          <span>
            {
              sectionGroups.find((group) => group.sections.some((section) => section.id === tab))
                .label
            }
          </span>
          <ChevronRight size={14} aria-hidden="true" />
          <strong>{currentSection.label}</strong>
        </div>
        <Select
          className="admin-mobile-navigation"
          label={t("管理中心导航", "Admin navigation")}
          value={tab}
          options={sections.map(({ id, label }) => ({ value: id, label }))}
          onValueChange={(id) => openSection(id as AdminSection)}
        />
        <div className="admin-tools">
          <a href={siteUrl} className="admin-site-link" target="_blank" rel="noreferrer">
            {t("Lumo 官网", "Lumo website")} <ExternalLink size={14} />
          </a>
          <AdminPreferences />
          {logout}
        </div>
      </header>
      <main className="admin-main" id="admin-content" tabIndex={-1}>
        <header>
          <h1>{currentSection.label}</h1>
          {!(tab === "feedback" || tab === "clients") && (
            <UiButton
              variant="outline"
              className="admin-refresh"
              aria-label={t("刷新", "Refresh")}
              loading={busy}
              onClick={() => void load()}
            >
              {!busy && <RefreshCw size={15} aria-hidden="true" />}
              <span>{t("刷新", "Refresh")}</span>
            </UiButton>
          )}
        </header>
        {error && (
          <p className="error" role="alert">
            {adminError(error)}{" "}
            <UiButton className="text-link" onClick={() => void load()}>
              {t("重试", "Retry")}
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
              <LoadingState label={t("正在加载管理数据…", "Loading admin data…")} overview />
            ) : (
              <Empty
                title={t("管理数据暂时不可用", "Admin data unavailable")}
                description={t("请点击上方重试重新加载。", "Retry using the button above.")}
              />
            )}
          </section>
        ) : (
          <SectionLoadBoundary
            key={tab}
            label={t("页面加载失败", "Could not load this section")}
            loading={t("正在加载页面…", "Loading section…")}
          >
            {tab === "overview" && (
              <Suspense
                fallback={
                  <LoadingState label={t("正在加载数据图表…", "Loading charts…")} overview />
                }
              >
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
                    openSection("plugins");
                    setFilter("pending");
                  }}
                />
              </Suspense>
            )}
            {tab === "plugins" && (
              <section className="plugin-table">
                <Tabs value={filter} onValueChange={setFilter}>
                  <div className="table-toolbar">
                    <TabsList
                      className="admin-tabs-list"
                      aria-label={t("筛选审核状态", "Filter by review status")}
                    >
                      {[["all", t("全部", "All")], ...Object.entries(statuses)].map(
                        ([id, label]) => (
                          <TabsTrigger key={id} value={id}>
                            {label}
                          </TabsTrigger>
                        ),
                      )}
                    </TabsList>
                    <SearchInput
                      className="admin-search"
                      aria-label={t(
                        "搜索插件、包名或发布者",
                        "Search plugins, packages or publishers",
                      )}
                      placeholder={t(
                        "搜索插件、包名或发布者…",
                        "Search plugins, packages or publishers…",
                      )}
                      value={query}
                      onChange={(e) => setQuery(e.target.value)}
                    />
                  </div>
                  <TabsContent value={filter}>
                    <DataTable
                      className="plugin-catalog"
                      label={t("插件列表", "Plugin list")}
                      columns={pluginColumns}
                      data={pluginPages.items}
                      getRowId={(plugin) => plugin.id}
                    />
                    <AdminPagination
                      {...pluginPages.pagination}
                      label={t("插件分页", "Plugin pages")}
                    />
                    {!shown.length && (
                      <Empty
                        title={
                          plugins.length
                            ? t("没有匹配的插件", "No matching plugins")
                            : t("尚无插件提交", "No submissions yet")
                        }
                        description={
                          plugins.length
                            ? t("试试调整筛选条件。", "Try another filter.")
                            : t(
                                "新版本提交后会在这里等待审核。",
                                "Submitted releases will appear here for review.",
                              )
                        }
                      />
                    )}
                  </TabsContent>
                </Tabs>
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
          </SectionLoadBoundary>
        )}
      </main>
      {detailPlugin && !review && (
        <Modal
          title={t("插件详情", "Plugin details")}
          className="plugin-detail-dialog"
          busy={busy}
          onClose={() => setPluginDetail(null)}
        >
          <h3>{detailPlugin.manifest.name}</h3>
          <p className="muted">
            {detailPlugin.packageName} · {detailPlugin.author}
          </p>
          <p>{detailPlugin.manifest.description}</p>
          <h3>
            {t(
              `发布记录（${detailPlugin.releases.length}）`,
              `Release history (${detailPlugin.releases.length})`,
            )}
          </h3>
          <DataTable
            label={t("发布记录", "Release history")}
            columns={releaseColumns}
            data={releasePages.items}
            getRowId={(release) => release.version}
          />
          <AdminPagination
            {...releasePages.pagination}
            label={t("插件发布记录分页", "Release history pages")}
          />
        </Modal>
      )}
      {review && (
        <Modal
          title={t("插件审核", "Plugin review")}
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
            <span>
              {t("发布者：", "Publisher · ")}
              {review.author}
            </span>
            <span>
              {t("提交于", "Submitted")} {time(review.submittedAt)}
            </span>
          </div>
          <h3>{t("版本说明", "Release notes")}</h3>
          <p className="release-notes">{review.notes || t("暂无更新说明", "No release notes")}</p>
          <h3>{t("请求权限", "Requested permissions")}</h3>
          {review.manifest.permissions.length ? (
            <ul className="permission-list">
              {review.manifest.permissions.map((p) => (
                <li key={p}>
                  <code>{p}</code>
                </li>
              ))}
            </ul>
          ) : (
            <p className="muted">{t("未请求额外权限", "No additional permissions")}</p>
          )}
          <h3>{t("展示入口", "Entry points")}</h3>
          <p>
            {[
              review.manifest.contributes?.sidebar && t("左侧应用面板", "Left app panel"),
              review.manifest.contributes?.tool && t("右侧工具面板", "Right tool panel"),
            ]
              .filter(Boolean)
              .join(" · ") || t("无入口纯逻辑", "Logic only")}
          </p>
          <details className="integrity-details">
            <summary>{t("分发完整性（SHA-512）", "Package integrity (SHA-512)")}</summary>
            <code>{review.integrity}</code>
          </details>
          <a
            className="text-link"
            href={`https://www.npmjs.com/package/${review.packageName}/v/${review.version}`}
            target="_blank"
            rel="noreferrer"
          >
            {t("查看 npm 安装包", "View package on npm")} <ArrowUpRight size={14} />
          </a>
          <label className="field">
            {t("审核说明", "Review notes")}{" "}
            <UiTextarea
              value={note}
              onChange={(e) => setNote(e.target.value)}
              rows={3}
              maxLength={2000}
              placeholder={t(
                "说明审核结论，拒绝时需要填写原因…",
                "Describe the decision. Include a reason for rejection…",
              )}
              disabled={busy}
            />
          </label>
          {reviewError && <MessageFeedback>{adminError(reviewError)}</MessageFeedback>}
          <footer className="dialog-actions review-actions">
            <UiButton
              className="button"
              disabled={busy || review.releaseStatus === "withdrawn"}
              onClick={() => void act("withdrawn")}
            >
              {t("下架", "Withdraw")}
            </UiButton>
            <UiButton className="button" disabled={busy} onClick={() => void act("rejected")}>
              {t("拒绝", "Reject")}
            </UiButton>
            <UiButton
              className="button primary"
              disabled={busy || review.releaseStatus === "published"}
              onClick={() => void act("published")}
            >
              <Check size={15} />
              {t("通过并上架", "Approve and publish")}
            </UiButton>
          </footer>
        </Modal>
      )}
    </div>
  );
}

function Audit({ request, revision, retention }) {
  const { t } = useWebsiteLanguage();
  const actionNames = {
    recommendation_created: t("新增推荐", "New recommendation"),
    recommendation_updated: t("更新推荐", "Update recommendation"),
    recommendation_limit_updated: t("更新默认展示数量", "Update default count"),
    recommendation_reordered: t("调整推荐顺序", "Reorder recommendations"),
    recommendation_deleted: t("删除推荐", "Delete recommendation"),
    sponsor_created: t("新增赞助条目", "Add sponsor entry"),
    sponsor_updated: t("更新赞助条目", "Update sponsor entry"),
    sponsor_deleted: t("删除赞助条目", "Delete entry"),
    official_plugin_published: t("发布官方插件", "Publish official plugin"),
    submit: t("提交版本", "Submit release"),
    published: t("审核通过", "Approve release"),
    rejected: t("审核拒绝", "Reject release"),
    withdrawn: t("下架版本", "Withdraw release"),
    official: t("调整官方标记", "Change official status"),
    feedback_update: t("更新反馈处理记录", "Update feedback notes"),
    feedback_delete: t("删除反馈", "Delete feedback"),
    client_release_created: t("登记客户端版本", "Register client version"),
    client_release_published: t("发布客户端版本", "Publish client release"),
    client_release_withdrawn: t("下架客户端版本", "Withdraw client release"),
  };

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
  const columns = [
    {
      id: "action",
      header: t("操作", "Action"),
      render: (entry) => actionNames[entry.action] || entry.action,
    },
    { id: "actor", header: t("操作者", "Actor"), render: (entry) => entry.actor || "—" },
    { id: "target", header: t("目标", "Target"), render: (entry) => entry.target },
    { id: "time", header: t("时间", "Time"), render: (entry) => time(entry.created) },
  ];
  return (
    <section aria-busy={loading}>
      <p className="admin-retention muted">
        {t(`保留 ${retention} 天`, `Retained for ${retention} days`)}
      </p>
      {error && <p role="alert">{adminError(error)}</p>}
      {loading && !data && <p role="status">{t("正在加载记录…", "Loading activity…")}</p>}
      {data &&
        (data.total ? (
          <>
            <DataTable
              label={t("操作记录", "Audit log")}
              columns={columns}
              data={data.entries}
              getRowId={(entry) => String(entry.id)}
            />

            <AdminPagination
              total={data.total}
              page={data.page}
              pageSize={data.pageSize}
              onChange={(nextPage, nextSize) => setCursor({ page: nextPage, pageSize: nextSize })}
              disabled={loading}
              label={t("操作记录分页", "Audit log pages")}
            />
          </>
        ) : (
          <Empty title={t("暂无管理操作", "No activity yet")} size="compact" />
        ))}
    </section>
  );
}
