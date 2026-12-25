import { CatalogPluginIcon } from "@lumo/ui/plugin-icon";
import { Button as UiButton, Empty, SearchInput } from "@lumo/ui";
import React, { useState, useEffect, lazy, Suspense } from "react";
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
import "@lumo/web-shared/style.less";
import "@lumo/ui/style.less";
import "./style.less";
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
  const [open, setOpen] = useState(false);
  const location = useLocation();
  useEffect(() => {
    window.scrollTo(0, 0);
  }, [location.pathname]);
  useEffect(() => {
    setOpen(false);
  }, [location.pathname, location.hash]);
  return (
    <header className="site-header">
      <Link to="/" className="brand-word">
        <Wand2 className="brand-symbol" size={23} aria-hidden="true" /> Lumo
      </Link>
      <nav id="site-navigation" className={open ? "open" : ""}>
        {publicMarketplace && <NavLink to="/plugins">插件市场</NavLink>}
        <NavLink to="/docs/guide">使用指南</NavLink>
        {publicPlatformFeatures && <NavLink to="/docs/plugins">开发文档</NavLink>}
        <NavLink to="/connect">移动连接</NavLink>
        {publicSponsorLink && <NavLink to="/sponsors">赞助</NavLink>}
        {publicPlatformFeatures && (
          <NavLink to="/console">
            开发者控制台 <ArrowUpRight size={12} />
          </NavLink>
        )}
        <a href="https://github.com/bubugx/lumo">
          GitHub <ArrowUpRight size={12} aria-hidden="true" />
        </a>
      </nav>
      <NavLink
        className={({ isActive }) => `button header-download${isActive ? " active" : ""}`}
        to="/download"
      >
        下载 Lumo <Download size={13} />
      </NavLink>
      <UiButton
        aria-label={open ? "收起导航" : "展开导航"}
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
  return (
    <footer className="site-footer">
      <Link className="brand-word" to="/">
        <Wand2 className="brand-symbol" size={23} aria-hidden="true" /> Lumo
      </Link>
      <span>为想法留一盏灯。</span>
      <nav aria-label="页脚导航">
        <Link to="/download">下载客户端</Link>
        {publicMarketplace && <Link to="/plugins">插件市场</Link>}
        <Link to="/docs/guide">使用指南</Link>
        {publicPlatformFeatures && (
          <>
            <Link to="/docs/plugins">开发文档</Link>
            <Link to="/console">开发者控制台</Link>
            <a href={import.meta.env.VITE_LUMO_ADMIN_URL || "/admin/"}>管理中心</a>
          </>
        )}
      </nav>
      <small className="site-footer-legal">
        <span>© {new Date().getFullYear()} Lumo</span>
        <a href="https://beian.miit.gov.cn/" target="_blank" rel="noopener noreferrer">
          蜀ICP备2026068073号-1
        </a>
      </small>
    </footer>
  );
}
function Market() {
  const [plugins, setPlugins] = useState<MarketPlugin[]>();
  const [query, setQuery] = useState("");
  const [error, setError] = useState("");
  useEffect(() => {
    api("/v1/plugins")
      .then((d) =>
        setPlugins(
          publicPlatformFeatures
            ? d.plugins
            : d.plugins.filter((p) => !teamManagementPlugins.has(p.id)),
        ),
      )
      .catch((e) => setError(e.message));
  }, []);
  const search = query.trim().toLowerCase();
  const visible = plugins?.filter((p) =>
    `${p.manifest.name} ${p.manifest.description || ""} ${p.packageName || ""}`
      .toLowerCase()
      .includes(search),
  );
  return (
    <main className="market-page">
      <div className="page-heading">
        <span className="eyebrow">MAKE LUMO YOURS</span>
        <h1>扩展你的可能。</h1>
        <p>浏览插件，在 Lumo 客户端安装。</p>
      </div>
      <div className="market-toolbar">
        <SearchInput
          className="site-search market-search"
          aria-label="搜索插件"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="搜索你需要的能力…"
        />
        {publicPlatformFeatures && (
          <Link to="/console" className="button">
            发布插件 <ArrowUpRight size={13} />
          </Link>
        )}
      </div>
      {error && (
        <p className="error" role="alert">
          {error}。请确认插件服务已启动。
        </p>
      )}
      <div className="market-cards">
        {visible?.map((p) => (
          <article className="market-card" key={p.id}>
            <div className="market-card-header">
              <div className="plugin-tile">
                <CatalogPluginIcon plugin={p} size={36} />
              </div>
              <span className="pill">{p.official ? "官方插件" : "社区插件"}</span>
            </div>
            <h2>{p.manifest.name}</h2>
            <p>{p.manifest.description}</p>
            <div className="market-card-meta">
              <span>
                {p.author} · v{p.version}
              </span>
              <a href={pluginSource(p).href} target="_blank" rel="noreferrer">
                {pluginSource(p).label} ↗
              </a>
            </div>
            <details>
              <summary>如何安装</summary>
              <p>在桌面端「工具配置 → 插件 → 插件市场」搜索并安装 {p.manifest.name}。</p>
              <code>{p.packageName}</code>
            </details>
          </article>
        ))}
      </div>
      {visible?.length === 0 && (
        <Empty title={plugins?.length ? "没有匹配的插件" : "暂无公开插件"}>
          {publicPlatformFeatures && !plugins?.length && (
            <Link to="/docs/plugins" className="text-link">
              阅读插件开发指南 →
            </Link>
          )}
        </Empty>
      )}
      {!plugins && !error && <p role="status">正在加载插件…</p>}
    </main>
  );
}

function App() {
  return (
    <BrowserRouter>
      <Header />
      <Suspense
        fallback={
          <main className="site-loading" role="status" aria-label="正在加载页面">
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
                页面不存在。<Link to="/">返回首页</Link>
              </div>
            }
          />
        </Routes>
        <Footer />
      </Suspense>
    </BrowserRouter>
  );
}
createRoot(document.getElementById("root")).render(<App />);
