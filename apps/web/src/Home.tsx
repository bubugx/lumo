import { Button as UiButton } from "@lumo/ui";
import React, { lazy, Suspense, useLayoutEffect, useRef, useState } from "react";
import { Link, Navigate, useLocation } from "react-router-dom";
import {
  ArrowRight,
  ArrowUpRight,
  ArrowDown,
  Command,
  Layers,
  BookOpen,
  Puzzle,
  ShieldCheck,
  Smartphone,
  ChevronDown,
  Check,
  Download,
} from "lucide-react";
import { gsap } from "gsap";
import { ScrollTrigger } from "gsap/ScrollTrigger";
import shots from "./product-shots.json";
import "./home.less";
const OrbitScene = lazy(() => import("./OrbitScene"));
gsap.registerPlugin(ScrollTrigger);

function Shot({ name, alt }) {
  const shot = shots[name];
  return (
    <img
      src={shot.src}
      srcSet={shot.srcSet}
      sizes="(max-width: 760px) 94vw, 1100px"
      width={shot.width}
      height={shot.height}
      alt={alt}
      loading="lazy"
      decoding="async"
      onLoad={() => ScrollTrigger.refresh()}
    />
  );
}
export default function Home() {
  const root = useRef(null);
  const agentPanel = useRef(null);
  const [more, setMore] = useState(false);
  const location = useLocation();
  useLayoutEffect(() => {
    const panel = agentPanel.current;
    if (!panel) return;
    const tween = gsap.to(panel, {
      height: more ? "auto" : 0,
      opacity: more ? 1 : 0,
      duration: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? 0 : 0.32,
      ease: "power2.inOut",
      overwrite: true,
      onComplete: () => ScrollTrigger.refresh(),
    });
    return () => {
      tween.kill();
    };
  }, [more]);
  useLayoutEffect(() => {
    if (!root.current) return;
    const mm = gsap.matchMedia();
    mm.add(
      {
        full: "(prefers-reduced-motion: no-preference)",
        reduced: "(prefers-reduced-motion: reduce)",
        desktop: "(min-width: 900px)",
      },
      (context) => {
        if (context.conditions.reduced) return;
        gsap
          .timeline({ defaults: { duration: 1, ease: "power3.out" } })
          .from(".lh-copy > *", { y: 34, autoAlpha: 0, stagger: 0.1 })
          .from(".lh-art", { scale: 0.88, autoAlpha: 0, duration: 1.5 }, 0.15)
          .from(".agent-float", { y: 22, autoAlpha: 0, stagger: 0.15 }, 0.7);
        gsap.utils.toArray<HTMLElement>("[data-reveal]").forEach((el) =>
          gsap.from(el, {
            y: 45,
            autoAlpha: 0,
            duration: 0.85,
            ease: "power3.out",
            scrollTrigger: { trigger: el, start: "top 92%", once: true },
          }),
        );
        if (context.conditions.desktop)
          gsap.fromTo(
            ".workspace-frame",
            { rotationX: 9, y: 35 },
            {
              rotationX: 0,
              y: 0,
              ease: "none",
              scrollTrigger: {
                trigger: ".workspace-perspective",
                start: "top bottom",
                end: "center center",
                scrub: 1,
              },
            },
          );
      },
      root,
    );
    return () => mm.revert();
  }, []);
  if (location.hash === "#download") return <Navigate to="/download" replace />;
  return (
    <main className="lumo-home" ref={root}>
      <section className="lh-hero">
        <div className="lh-copy">
          <div className="lh-kicker">
            <span /> YOUR IDEAS. IN GOOD COMPANY.
          </div>
          <h1>
            一个想法，
            <br />
            无限<span className="word-purple">可能。</span>
            <svg viewBox="0 0 300 18" aria-hidden="true">
              <path d="M4 14 Q140 -5 292 9" />
            </svg>
          </h1>
          <p>
            把灵感交给你和你的 AI 团队。
            <br />
            连接 Agent、知识与工具，
            <br className="mobile-break" />
            让想法在同一个工作台成为现实。
          </p>
          <div className="lh-actions">
            <Link to="/download" className="lh-button">
              下载 Lumo <ArrowUpRight size={18} />
            </Link>
            <a href="#workspace" className="lh-secondary">
              探索工作台 <ArrowDown size={16} />
            </a>
          </div>
          <div className="lh-assurance">
            <ShieldCheck size={14} /> 本地优先 <span>·</span> 无需账户 <span>·</span>{" "}
            你的工作，由你掌握
          </div>
        </div>
        <div
          className="lh-art"
          aria-label="戴着紫色魔法帽、手持魔杖的 Lumo 3D 吉祥物，与多个 Agent 一起协作"
        >
          <div className="art-grid" />
          <div className="art-glow" />
          <Suspense fallback={<div className="scene-loading" />}>
            <OrbitScene />
          </Suspense>
          <div className="agent-float float-codex">
            <span className="agent-logo">
              <Command size={20} />
            </span>
            <div>
              <strong>Codex</strong>
              <small>让想法落地</small>
            </div>
            <i />
          </div>
          <div className="agent-float float-claude">
            <span className="agent-logo claude-glyph">✳</span>
            <div>
              <strong>Claude Code</strong>
              <small>多一种思考方式</small>
            </div>
          </div>
          <div className="agent-float float-context">
            <Layers size={17} />
            <span>共享上下文，协作向前</span>
          </div>
          <span className="art-coordinate">LUMO / YOUR AI COMPANION</span>
          <span className="scene-hint">拖动转一转 · 轻点打招呼</span>
        </div>
        <div className="hero-baseline">
          <span>LESS SWITCHING. MORE CREATING.</span>
          <a href="#workspace">
            向下探索 <ArrowDown size={13} />
          </a>
          <span>01 — THE BEGINNING</span>
        </div>
      </section>
      <section className="lh-agents" aria-label="支持的 Agent">
        <p>
          你喜欢的 Agent，
          <br />
          <strong>现在是一个团队。</strong>
        </p>
        <div className="agent-names">
          <span>
            <Command /> Codex
          </span>
          <span>
            <b className="claude-glyph">✳</b> Claude Code
          </span>
          <span>
            <b>✧</b> Gemini CLI
          </span>
          <span>
            <b>◇</b> OpenCode
          </span>
        </div>
        <UiButton onClick={() => setMore((v) => !v)} aria-expanded={more} aria-controls="lh-more">
          {more ? "收起列表" : "更多 Agent"} <ChevronDown size={16} />
        </UiButton>
      </section>
      <div
        id="lh-more"
        className="lh-more-panel"
        ref={agentPanel}
        aria-hidden={!more}
        inert={!more}
      >
        <div className="lh-more">
          {[
            "Cursor",
            "CodeBuddy",
            "Qwen Code",
            "Cline",
            "Kimi",
            "Kiro CLI",
            "DeepSeek Harness",
            "ZCode",
            "OpenClaude",
            "Pi ACP",
            "oh-my-pi",
            "Hermes Agent",
            "自定义兼容协议 Agent",
          ].map((agent) => (
            <span key={agent}>{agent}</span>
          ))}
        </div>
      </div>
      <section className="lh-workspace lh-container" id="workspace">
        <div className="section-heading" data-reveal>
          <div>
            <span className="lh-kicker">01 / A SPACE TO CREATE</span>
            <h2>
              专注创造，
              <br />
              其余交给你的团队。
            </h2>
          </div>
          <p>
            对话、终端、浏览器与代码变更，
            <br />
            在一个空间自然流动。
            <br />
            从「我有个想法」，到「我们做到了」。
          </p>
        </div>
        <div className="workspace-perspective">
          <div className="workspace-frame">
            <div className="frame-toolbar">
              <span>
                <i />
                <i />
                <i />
              </span>
              <span>
                <ShieldCheck size={12} /> 你的本地工作台
              </span>
              <span>Lumo ↗</span>
            </div>
            <Shot name="workbench" alt="Lumo 实际工作台：Agent 会话、任务计划与成果交付界面" />
          </div>
        </div>
        <div className="workspace-caption">
          <span>
            <i /> REAL WORKSPACE. REAL POSSIBILITIES.
          </span>
          <span>你的工具，终于在一起。</span>
        </div>
        <div className="lh-features">
          {(
            [
              [
                Command,
                "01",
                "熟悉的 Agent，更顺手。",
                "在客户端管理 Agent 安装与更新，自由切换模型，引用文件、检查变更。",
              ],
              [
                Layers,
                "02",
                "不同的视角，同一个目标。",
                "为不同角色安排任务，在右侧工作流查看依赖、实时执行与复核返工。",
              ],
              [
                BookOpen,
                "03",
                "让积累，成为下一步。",
                "本地解析文档，结合全文与语义检索，把属于你的知识带入每一次对话。",
              ],
            ] as const
          ).map(([Icon, n, title, text]) => (
            <article key={n} data-reveal>
              <div>
                <Icon size={21} />
                <span>{n}</span>
              </div>
              <h3>{title}</h3>
              <p>{text}</p>
            </article>
          ))}
        </div>
      </section>
      <section className="lh-extension">
        <div className="lh-container extension-inner">
          <div className="extension-copy" data-reveal>
            <span className="lh-kicker">02 / MAKE IT YOURS</span>
            <h2>
              你的工作方式，
              <br />
              不必设限。
            </h2>
            <p>
              知识空间、专属工具、下一种灵感。
              <br />
              用插件拓展能力，让工作台长成你想要的样子。
            </p>
            <Link to="/plugins" className="lh-button light">
              探索插件市场 <Puzzle size={17} />
            </Link>
            <Link to="/docs/plugins" className="extension-doc">
              也可以，亲手创造一种可能 <ArrowUpRight size={14} />
            </Link>
            <div className="extension-tags">
              <span>知识管理</span>
              <span>工具集成</span>
              <span>自由扩展</span>
            </div>
          </div>
          <div className="extension-shot" data-reveal>
            <div className="extension-label">
              <BookOpen size={16} /> 知识空间 <span>PLUGIN / 001</span>
            </div>
            <Shot name="knowledge" alt="Lumo 知识空间插件的 Markdown 编辑、知识库与预览界面" />
          </div>
        </div>
      </section>
      <section className="lh-mobile lh-container">
        <div className="mobile-art" data-reveal>
          <div className="mobile-orbit" />
          <div className="phone-frame">
            <Shot name="mobile-chat" alt="Lumo 手机端连接桌面后继续 Codex 会话的真实界面" />
          </div>
          <div className="connection-pill">
            <span /> 安全连接到你的桌面 <Check size={13} />
          </div>
        </div>
        <div className="mobile-copy" data-reveal>
          <span className="lh-kicker">03 / STAY IN THE FLOW</span>
          <h2>
            离开桌面，
            <br />
            灵感继续在线。
          </h2>
          <p>
            换一块屏幕，不中断思路。
            <br />
            在手机上查看任务、继续对话、回应授权，
            <br />
            随时回到正在发生的创造。
          </p>
          <ul>
            <li>
              <Smartphone size={17} /> iOS 与 Android，随手连接
            </li>
            <li>
              <ShieldCheck size={17} /> 加密配对，桌面确认后开放远程操作
            </li>
          </ul>
          <a href="/connect" className="lh-button mobile-connect-button">
            探索移动连接 <ArrowUpRight size={16} />
          </a>
        </div>
      </section>
      <section className="lh-cta">
        <div className="cta-orbit" />
        <div data-reveal>
          <span className="lh-kicker">GREAT THINGS START WITH AN IDEA.</span>
          <h2>
            下一个好想法，
            <br />
            我们一起完成。
          </h2>
          <Link to="/download" className="lh-button">
            开始使用 Lumo <Download size={17} />
          </Link>
          <p>为你的下一次创造，留一个位置。</p>
        </div>
        <span className="cta-signature">Made for your next idea.</span>
      </section>
      <footer className="lh-footer lh-container">
        <Link to="/" className="brand-word">
          ✳ Lumo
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
    </main>
  );
}
