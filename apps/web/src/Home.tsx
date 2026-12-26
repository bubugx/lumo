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
import { publicMarketplace, publicPlatformFeatures } from "./site-settings";
import { useWebsiteLanguage } from "./language";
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
  const { t, locale } = useWebsiteLanguage();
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
  useLayoutEffect(() => {
    ScrollTrigger.refresh();
  }, [locale]);
  if (location.hash === "#download") return <Navigate to="/download" replace />;
  return (
    <main className="lumo-home" ref={root}>
      <section className="lh-hero">
        <div className="lh-copy">
          <div className="lh-kicker">
            <span /> {t("好想法，有好搭档。", "YOUR IDEAS. IN GOOD COMPANY.")}
          </div>
          <h1>
            {t("一个想法，", "One idea.")}
            <br />
            {t("无限", "Endless ")}
            <span className="word-purple">
              {t("可能。", "possibilities.")}
              <svg viewBox="0 0 300 18" aria-hidden="true">
                <path d="M4 14 Q140 -5 292 9" />
              </svg>
            </span>
          </h1>
          <p>
            {t(
              "把灵感带进你的个人 AI 工作台。连接 Agent、知识与工具，让想法在同一个工作台成为现实。",
              "Bring inspiration to your personal AI workbench. Connect agents, knowledge, and tools to turn ideas into real work in one place.",
            )}
          </p>
          <div className="lh-actions">
            <Link to="/download" className="lh-button">
              {t("下载 Lumo", "Download Lumo")} <ArrowUpRight size={18} />
            </Link>
            <a href="#workspace" className="lh-secondary">
              {t("探索工作台", "Explore the workbench")} <ArrowDown size={16} />
            </a>
          </div>
          <div className="lh-assurance">
            <ShieldCheck size={14} /> {t("本地优先", "Local-first")} <span>·</span>{" "}
            {t("无需账户", "No account required")} <span>·</span>{" "}
            {t("你的工作，由你掌握", "You control your work")}
          </div>
        </div>
        <div
          className="lh-art"
          aria-label={t(
            "戴着紫色魔法帽、手持魔杖的 Lumo 3D 吉祥物",
            "Lumo’s 3D mascot wearing a purple wizard hat and holding a wand",
          )}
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
              <small>{t("让想法落地", "Bring ideas to life")}</small>
            </div>
            <i />
          </div>
          <div className="agent-float float-claude">
            <span className="agent-logo claude-glyph">✳</span>
            <div>
              <strong>Claude Code</strong>
              <small>{t("多一种思考方式", "Think another way")}</small>
            </div>
          </div>
          <div className="agent-float float-context">
            <Layers size={17} />
            <span>{t("随时接续当前任务", "Resume your task anytime")}</span>
          </div>
          <span className="art-coordinate">
            {t("LUMO / 你的 AI 搭档", "LUMO / YOUR AI COMPANION")}
          </span>
          <span className="scene-hint">
            {t("拖动转一转 · 轻点打招呼", "Drag to rotate · Tap to say hello")}
          </span>
        </div>
        <div className="hero-baseline">
          <span>{t("少一点切换，多一点创造。", "LESS SWITCHING. MORE CREATING.")}</span>
          <a href="#workspace">
            {t("向下探索", "Explore below")} <ArrowDown size={13} />
          </a>
          <span>{t("01 — 从这里开始", "01 — THE BEGINNING")}</span>
        </div>
      </section>
      <section className="lh-agents" aria-label={t("支持的 Agent", "Supported agents")}>
        <p>
          {t("你喜欢的 Agent，", "Your favorite agents,")}
          <br />
          <strong>{t("在同一个工作台使用。", "together in one workbench.")}</strong>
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
          {more ? t("收起列表", "Show fewer agents") : t("更多 Agent", "More agents")}{" "}
          <ChevronDown size={16} />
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
            t("自定义兼容协议 Agent", "Custom protocol-compatible agents"),
          ].map((agent) => (
            <span key={agent}>{agent}</span>
          ))}
        </div>
      </div>
      <section className="lh-workspace lh-container" id="workspace">
        <div className="section-heading" data-reveal>
          <div>
            <span className="lh-kicker">{t("01 / 创造空间", "01 / A SPACE TO CREATE")}</span>
            <h2>
              {t("专注创造，随时接续手头的任务。", "Stay focused. Pick up where you left off.")}
            </h2>
          </div>
          <p>
            {t(
              "对话、终端、浏览器与代码变更，在一个空间自然流动。让想法一步步成为成果。",
              "Move between conversations, terminals, the browser, and code changes in one place. Take an idea through to a finished result.",
            )}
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
                <ShieldCheck size={12} /> {t("你的本地工作台", "Your local workbench")}
              </span>
              <span>Lumo ↗</span>
            </div>
            <Shot
              name="workbench"
              alt={t(
                "Lumo 实际工作台：Agent 会话、任务计划与成果交付界面",
                "The Lumo workbench showing an agent session, task plan, and deliverables",
              )}
            />
          </div>
        </div>
        <div className="workspace-caption">
          <span>
            <i /> {t("真实的工作台，更多可能。", "REAL WORKSPACE. REAL POSSIBILITIES.")}
          </span>
          <span>{t("你的工具，终于在一起。", "Your tools, together at last.")}</span>
        </div>
        <div className="lh-features">
          {(
            [
              [
                Command,
                "01",
                t("熟悉的 Agent，更顺手。", "Familiar agents, easier to use."),
                t(
                  "在客户端管理 Agent 安装与更新，自由切换模型，引用文件、检查变更。",
                  "Install and update agents, switch models, reference files, and review changes from the desktop app.",
                ),
              ],
              [
                Layers,
                "02",
                publicPlatformFeatures
                  ? t("不同的视角，同一个目标。", "Different perspectives, one goal.")
                  : t("任务进展，一目了然。", "See how your tasks are progressing."),
                publicPlatformFeatures
                  ? t(
                      "为不同角色安排任务，在右侧工作流查看依赖、实时执行与复核返工。",
                      "Assign tasks to different roles and follow dependencies, live execution, and review cycles in the workflow panel.",
                    )
                  : t(
                      "在任务列表查看执行进度，回到对应会话继续处理。",
                      "Track progress in the task list and open the linked conversation to continue the work.",
                    ),
              ],
              [
                BookOpen,
                "03",
                t("让积累，成为下一步。", "Build on what you know."),
                t(
                  "本地解析文档，结合全文与语义检索，把属于你的知识带入每一次对话。",
                  "Parse documents locally and bring your knowledge into conversations with full-text and semantic search.",
                ),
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
            <span className="lh-kicker">{t("02 / 你的工作方式", "02 / MAKE IT YOURS")}</span>
            <h2>{t("你的工作方式，不必设限。", "Make the workbench your own.")}</h2>
            <p>
              {t(
                "知识空间、专属工具、下一种灵感。用插件拓展能力，让工作台长成你想要的样子。",
                "Add knowledge spaces, your own tools, and room for the next idea. Plugins make the workbench fit the way you work.",
              )}
            </p>
            {publicMarketplace && (
              <Link to="/plugins" className="lh-button light">
                {t("探索插件市场", "Explore the marketplace")} <Puzzle size={17} />
              </Link>
            )}
            {publicPlatformFeatures && (
              <Link to="/docs/plugins" className="extension-doc">
                {t("也可以，亲手创造一种可能", "Or build a plugin of your own")}{" "}
                <ArrowUpRight size={14} />
              </Link>
            )}
            <div className="extension-tags">
              <span>{t("知识管理", "Knowledge management")}</span>
              <span>{t("工具集成", "Tool integration")}</span>
              <span>{t("自由扩展", "Extensible")}</span>
            </div>
          </div>
          <div className="extension-shot" data-reveal>
            <div className="extension-label">
              <BookOpen size={16} /> {t("知识空间", "Knowledge Space")}{" "}
              <span>{t("插件 / 001", "PLUGIN / 001")}</span>
            </div>
            <Shot
              name="knowledge"
              alt={t(
                "Lumo 知识空间插件的 Markdown 编辑、知识库与预览界面",
                "Markdown editor, knowledge library, and preview in the Lumo Knowledge Space plugin",
              )}
            />
          </div>
        </div>
      </section>
      <section className="lh-mobile lh-container">
        <div className="mobile-art" data-reveal>
          <div className="mobile-orbit" />
          <div className="phone-frame">
            <Shot
              name="mobile-chat"
              alt={t(
                "Lumo 手机端连接桌面后继续 Codex 会话的真实界面",
                "The Lumo mobile app continuing a Codex session from a paired desktop",
              )}
            />
          </div>
          <div className="connection-pill">
            <span /> {t("安全连接到你的桌面", "Securely connected to your desktop")}{" "}
            <Check size={13} />
          </div>
        </div>
        <div className="mobile-copy" data-reveal>
          <span className="lh-kicker">{t("03 / 灵感在线", "03 / STAY IN THE FLOW")}</span>
          <h2>{t("离开桌面，灵感继续在线。", "Step away from the desk. Keep the idea going.")}</h2>
          <p>
            {t(
              "换一块屏幕，不中断思路。在手机上查看任务、继续对话、回应授权，随时回到正在发生的创造。",
              "Switch screens without losing your train of thought. Check tasks, continue conversations, and respond to approval requests on your phone.",
            )}
          </p>
          <ul>
            <li>
              <Smartphone size={17} />{" "}
              {t("iOS 与 Android，随手连接", "Connect from iOS or Android")}
            </li>
            <li>
              <ShieldCheck size={17} />{" "}
              {t(
                "加密配对，桌面确认后开放远程操作",
                "Encrypted pairing with desktop approval for remote access",
              )}
            </li>
          </ul>
          <a href="/connect" className="lh-button mobile-connect-button">
            {t("探索移动连接", "Explore mobile connection")} <ArrowUpRight size={16} />
          </a>
        </div>
      </section>
      <section className="lh-cta">
        <div className="cta-orbit" />
        <div data-reveal>
          <span className="lh-kicker">
            {t("好成果，从一个想法开始。", "GREAT THINGS START WITH AN IDEA.")}
          </span>
          <h2>{t("下一个好想法，我们一起完成。", "Let’s bring your next idea to life.")}</h2>
          <Link to="/download" className="lh-button">
            {t("开始使用 Lumo", "Get started with Lumo")} <Download size={17} />
          </Link>
          <p>{t("为你的下一次创造，留一个位置。", "Make room for your next project.")}</p>
        </div>
        <span className="cta-signature">{t("为你的下一个想法。", "Made for your next idea.")}</span>
      </section>
    </main>
  );
}
