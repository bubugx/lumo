import { CatalogPluginIcon } from "@lumo/ui/plugin-icon";
import { Empty } from "@lumo/ui";
import { Button as UiButton, Input as UiInput } from "@lumo/ui";
import React, { useState, useEffect, lazy, Suspense } from "react";
import { createRoot } from "react-dom/client";
import { BrowserRouter, Routes, Route, Link, NavLink, useLocation } from "react-router-dom";
import { pluginSource } from "./plugin-source.ts";
import { ArrowUpRight, Puzzle, Search, Download, Menu, X, Wand2 } from "lucide-react";
import { api } from "@lumo/web-shared";
import "@lumo/web-shared/style.less";
import "./style.less";
const PublisherConsole = lazy(() => import("./PublisherConsole"));
const DownloadPage = lazy(() => import("./DownloadPage"));
const Home = lazy(() => import("./Home"));
const Docs = lazy(() => import("./DocsPage"));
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
        <NavLink to="/plugins">插件市场</NavLink>
        <NavLink to="/docs/guide">使用指南</NavLink>
        <NavLink to="/docs/plugins">开发文档</NavLink>
        <NavLink to="/connect">移动连接</NavLink>
        <NavLink to="/console">
          开发者控制台 <ArrowUpRight size={12} />
        </NavLink>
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
      <nav>
        <Link to="/download">下载客户端</Link>
        <Link to="/plugins">插件市场</Link>
        <Link to="/docs/plugins">开发文档</Link>
        <Link to="/console">开发者控制台</Link>
        <a href={import.meta.env.VITE_LUMO_ADMIN_URL || "/admin/"}>管理中心</a>
      </nav>
      <small>© {new Date().getFullYear()} Lumo</small>
    </footer>
  );
}
function Market() {
  const [plugins, setPlugins] = useState([]);
  const [query, setQuery] = useState("");
  const [error, setError] = useState("");
  useEffect(() => {
    api("/v1/plugins")
      .then((d) => setPlugins(d.plugins))
      .catch((e) => setError(e.message));
  }, []);
  return (
    <main className="market-page">
      <div className="page-heading">
        <span className="eyebrow">MAKE LUMO YOURS</span>
        <h1>扩展你的可能。</h1>
        <p>发现让工作更顺手的插件。浏览与安装，无需登录。</p>
      </div>
      <div className="market-toolbar">
        <Search size={18} />
        <UiInput
          aria-label="搜索插件"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="搜索你需要的能力…"
        />
        <Link to="/console" className="button">
          发布插件 <ArrowUpRight size={13} />
        </Link>
      </div>
      {error && (
        <p className="error" role="alert">
          {error}。请确认插件服务已启动。
        </p>
      )}
      <div className="market-cards">
        {plugins
          .filter((p) => `${p.manifest.name} ${p.manifest.description}`.includes(query))
          .map((p) => (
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
      {!plugins.length && !error && (
        <Empty title="暂无公开插件" description="也可以成为第一位创造者。">
          <Link to="/docs/plugins" className="text-link">
            阅读插件开发指南 →
          </Link>
        </Empty>
      )}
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
          <Route
            path="/connect"
            element={
              <>
                <DownloadPage key="mobile" mobileOnly />
                <Footer />
              </>
            }
          />
          <Route
            path="/download"
            element={
              <>
                <DownloadPage key="all" />
                <Footer />
              </>
            }
          />
          <Route path="/plugins" element={<Market />} />
          <Route path="/docs/plugins" element={<Docs />} />
          <Route path="/docs/guide" element={<Docs developer={false} />} />
          <Route path="/console" element={<PublisherConsole />} />
          <Route
            path="*"
            element={
              <div className="empty">
                页面不存在。<Link to="/">返回首页</Link>
              </div>
            }
          />
        </Routes>
      </Suspense>
    </BrowserRouter>
  );
}
createRoot(document.getElementById("root")).render(<App />);

import "@lumo/ui/style.less";
