import { CatalogPluginIcon } from "@lumo/ui/plugin-icon";
import { Button as UiButton, Empty, SearchInput } from "@lumo/ui";
import React, { useState, useEffect, useRef, lazy, Suspense } from "react";
import { createRoot } from "react-dom/client";
import {
  BrowserRouter,
  Routes,
  Route,
  Link,
  NavLink,
  Navigate,
  useLocation,
} from "react-router-dom";
import { pluginSource } from "./plugin-source.ts";
import { publicMarketplace, publicPlatformFeatures, publicSponsorLink } from "./site-settings";
import { ArrowUpRight, Download, Menu, X, Wand2 } from "lucide-react";
import { api } from "@lumo/web-shared";
import { officialPluginMetadata } from "@lumo/i18n/official-plugins";
import "@lumo/web-shared/style.less";
import "@lumo/ui/style.less";
import "./style.less";
import LanguageSelect from "./LanguageSelect";
import SiteMetadata from "./SiteMetadata";
import { useWebsiteLanguage, watchWebsiteLanguage } from "./language";
const PublisherConsole = publicPlatformFeatures ? lazy(() => import("./PublisherConsole")) : null;
const DownloadPage = lazy(() => import("./DownloadPage"));
const Home = lazy(() => import("./Home"));
const Docs = lazy(() => import("./DocsPage"));
const Sponsors = lazy(() => import("./SponsorsPage"));
const teamManagementPlugins = new Set(["lumo.team-console", "lumo.requirements"]);
type MarketPlugin = React.ComponentProps<typeof CatalogPluginIcon>["plugin"] & {
  author: string;
  version: string;
  packageName: string;
  manifest: { name: string; description?: string };
};
function Header() {
  const { t } = useWebsiteLanguage();
  const [open, setOpen] = useState(false);
  const nav = useRef<HTMLElement>(null);
  const menuButton = useRef<HTMLButtonElement>(null);
  const location = useLocation();
  useEffect(() => {
    window.scrollTo(0, 0);
  }, [location.pathname]);
  useEffect(() => {
    setOpen(false);
  }, [location.pathname, location.hash]);
  useEffect(() => {
    if (open) nav.current?.querySelector("a")?.focus();
  }, [open]);
  return (
    <header
      className="site-header"
      onKeyDown={(event) => {
        if (event.key !== "Escape" || !open) return;
        setOpen(false);
        menuButton.current?.focus();
      }}
    >
      <Link to="/" className="brand-word">
        <Wand2 className="brand-symbol" size={23} aria-hidden="true" /> Lumo
      </Link>
      <nav
        aria-label={t("主导航", "Main navigation")}
        id="site-navigation"
        ref={nav}
        className={open ? "open" : ""}
      >
        {publicMarketplace && <NavLink to="/plugins">{t("插件市场", "Marketplace")}</NavLink>}
        <NavLink to="/docs/guide">{t("使用指南", "User guide")}</NavLink>
        {publicPlatformFeatures && (
          <NavLink to="/docs/plugins">{t("开发文档", "Developer docs")}</NavLink>
        )}
        <NavLink to="/connect">{t("移动连接", "Mobile connection")}</NavLink>
        {publicSponsorLink && <NavLink to="/sponsors">{t("赞助", "Sponsors")}</NavLink>}
        {publicPlatformFeatures && (
          <NavLink to="/console">
            {t("开发者控制台", "Publisher console")} <ArrowUpRight size={12} />
          </NavLink>
        )}
        <a href="https://github.com/bubugx/lumo">
          GitHub <ArrowUpRight size={12} aria-hidden="true" />
        </a>
      </nav>
      <NavLink
        className={({ isActive }) => `button header-download${isActive ? " active" : ""}`}
        to="/download"
        aria-label={t("下载 Lumo", "Download Lumo")}
      >
        <span className="download-label">{t("下载 Lumo", "Download Lumo")}</span>
        <span className="download-label-compact">{t("下载", "Download")}</span>
        <Download size={13} aria-hidden="true" />
      </NavLink>
      <LanguageSelect />
      <UiButton
        ref={menuButton}
        aria-label={open ? t("收起导航", "Close navigation") : t("展开导航", "Open navigation")}
        aria-expanded={open}
        aria-controls="site-navigation"
        className="menu-toggle"
        onClick={() => setOpen(!open)}
      >
        {open ? <X /> : <Menu />}
      </UiButton>
    </header>
  );
}
function Footer() {
  const { t } = useWebsiteLanguage();
  return (
    <footer className="site-footer">
      <Link className="brand-word" to="/">
        <Wand2 className="brand-symbol" size={23} aria-hidden="true" /> Lumo
      </Link>
      <span>{t("为想法留一盏灯。", "Leave a light on for your ideas.")}</span>
      <nav aria-label={t("页脚导航", "Footer navigation")}>
        <Link to="/download">{t("下载客户端", "Download")}</Link>
        {publicMarketplace && <Link to="/plugins">{t("插件市场", "Marketplace")}</Link>}
        <Link to="/docs/guide">{t("使用指南", "User guide")}</Link>
        {publicPlatformFeatures && (
          <>
            <Link to="/docs/plugins">{t("开发文档", "Developer docs")}</Link>
            <Link to="/console">{t("开发者控制台", "Publisher console")}</Link>
            <a href={import.meta.env.VITE_LUMO_ADMIN_URL || "/admin/"}>
              {t("管理中心", "Admin center")}
            </a>
          </>
        )}
      </nav>
      <small className="site-footer-legal">
        <span>© {new Date().getFullYear()} Lumo</span>
        <a href="https://beian.miit.gov.cn/" target="_blank" rel="noopener noreferrer" lang="zh-CN">
          蜀ICP备2026068073号-1
        </a>
      </small>
    </footer>
  );
}
function Market() {
  const { t, locale } = useWebsiteLanguage();
  const [plugins, setPlugins] = useState<MarketPlugin[]>();
  const [query, setQuery] = useState("");
  const [error, setError] = useState(false);
  useEffect(() => {
    api("/v1/plugins")
      .then((d) =>
        setPlugins(
          publicPlatformFeatures
            ? d.plugins
            : d.plugins.filter((p) => !teamManagementPlugins.has(p.id)),
        ),
      )
      .catch(() => setError(true));
  }, []);
  const search = query.trim().toLowerCase();
  const visible = plugins
    ?.map((plugin) => ({
      plugin,
      copy: plugin.official
        ? officialPluginMetadata(locale, plugin.id, plugin.manifest)
        : plugin.manifest,
    }))
    .filter(({ plugin, copy }) =>
      [
        copy.name,
        copy.description,
        plugin.manifest.name,
        plugin.manifest.description,
        plugin.packageName,
      ]
        .join(" ")
        .toLowerCase()
        .includes(search),
    );
  return (
    <main className="market-page">
      <div className="page-heading">
        <span className="eyebrow">MAKE LUMO YOURS</span>
        <h1>{t("扩展你的可能。", "Make Lumo your own.")}</h1>
        <p>
          {t(
            "浏览插件，在 Lumo 客户端安装。",
            "Browse plugins and install them in the Lumo desktop app.",
          )}
        </p>
      </div>
      <div className="market-toolbar">
        <SearchInput
          className="site-search market-search"
          aria-label={t("搜索插件", "Search plugins")}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder={t("搜索你需要的能力…", "Search for a plugin…")}
        />
        {publicPlatformFeatures && (
          <Link to="/console" className="button">
            {t("发布插件", "Publish a plugin")} <ArrowUpRight size={13} />
          </Link>
        )}
      </div>
      {error && (
        <p className="error" role="alert">
          {t(
            "暂时无法加载插件，请稍后重试。",
            "Plugins couldn’t be loaded. Try again in a moment.",
          )}
        </p>
      )}
      <div className="market-cards">
        {visible?.map(({ plugin: p, copy }) => (
          <article className="market-card" key={p.id}>
            <div className="market-card-header">
              <div className="plugin-tile">
                <CatalogPluginIcon plugin={p} size={36} />
              </div>
              <span className="pill">
                {p.official ? t("官方插件", "Official plugin") : t("社区插件", "Community plugin")}
              </span>
            </div>
            <h2>{copy.name}</h2>
            <p>{copy.description}</p>
            <div className="market-card-meta">
              <span>
                {p.author} · v{p.version}
              </span>
              <a href={pluginSource(p).href} target="_blank" rel="noreferrer">
                {pluginSource(p).label} ↗
              </a>
            </div>
            <details>
              <summary>{t("如何安装", "How to install")}</summary>
              <p>
                {t(
                  `在桌面端「工具配置 → 插件 → 插件市场」搜索并安装 ${copy.name}。`,
                  `In the desktop app, open Tools → Plugins → Marketplace and search for ${copy.name} to install it.`,
                )}
              </p>
              <code>{p.packageName}</code>
            </details>
          </article>
        ))}
      </div>
      {visible?.length === 0 && (
        <Empty
          title={
            plugins?.length
              ? t("没有匹配的插件", "No matching plugins")
              : t("暂无公开插件", "No public plugins yet")
          }
        >
          {publicPlatformFeatures && !plugins?.length && (
            <Link to="/docs/plugins" className="text-link">
              {t("阅读插件开发指南 →", "Read the plugin developer guide →")}
            </Link>
          )}
        </Empty>
      )}
      {!plugins && !error && <p role="status">{t("正在加载插件…", "Loading plugins…")}</p>}
    </main>
  );
}

function App() {
  const { t } = useWebsiteLanguage();
  return (
    <BrowserRouter>
      <SiteMetadata />
      <Header />
      <Suspense
        fallback={
          <main
            className="site-loading"
            role="status"
            aria-label={t("正在加载页面", "Loading page")}
          >
            <span className="site-loading-spinner" />
          </main>
        }
      >
        <Routes>
          <Route path="/" element={<Home />} />
          <Route path="/connect" element={<DownloadPage key="mobile" mobileOnly />} />
          <Route path="/download" element={<DownloadPage key="all" />} />
          <Route path="/sponsors" element={<Sponsors />} />
          <Route
            path="/plugins"
            element={publicMarketplace ? <Market /> : <Navigate to="/" replace />}
          />
          <Route
            path="/docs/plugins"
            element={publicPlatformFeatures ? <Docs /> : <Navigate to="/docs/guide" replace />}
          />
          <Route path="/docs/guide" element={<Docs developer={false} />} />
          <Route
            path="/console/*"
            element={
              PublisherConsole ? (
                <PublisherConsole />
              ) : (
                <Navigate to={publicMarketplace ? "/plugins" : "/"} replace />
              )
            }
          />
          <Route
            path="*"
            element={
              <div className="empty">
                {t("页面不存在。", "Page not found.")}{" "}
                <Link to="/">{t("返回首页", "Back to home")}</Link>
              </div>
            }
          />
        </Routes>
        <Footer />
      </Suspense>
    </BrowserRouter>
  );
}
watchWebsiteLanguage();
createRoot(document.getElementById("root")).render(<App />);
