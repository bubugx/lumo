import { Button as UiButton } from "@lumo/ui";
import { lazy, useState } from "react";
import ReactMarkdown, { defaultUrlTransform } from "react-markdown";
import remarkGfm from "remark-gfm";
import { publicMarketplace, publicPlatformFeatures } from "./site-settings";
import { useWebsiteLanguage } from "./language";

const guideImages = import.meta.glob<string>("../../../docs/assets/user-guide/*.webp", {
  eager: true,
  import: "default",
  query: "?url",
});

export default function Docs({ developer = true }) {
  const { locale } = useWebsiteLanguage();
  const Guide = developer ? pluginGuides[locale] : userGuides[locale];
  return <Guide />;
}

function lazyGuide(load: () => Promise<{ default: string }>, developer: boolean) {
  return lazy(async () => {
    const { default: source } = await load();
    return { default: () => <GuideContent source={source} developer={developer} /> };
  });
}

const userGuides = {
  "zh-CN": lazyGuide(() => import("../../../docs/user-guide.md?raw"), false),
  en: lazyGuide(() => import("./guides/user-guide.en.md?raw"), false),
};
const pluginGuides = {
  "zh-CN": lazyGuide(() => import("../../../docs/plugin-api.md?raw"), true),
  en: lazyGuide(() => import("./guides/plugin-api.en.md?raw"), true),
};

function GuideContent({ source, developer }: { source: string; developer: boolean }) {
  const { locale, t } = useWebsiteLanguage();
  const roleSection = t("角色模式与自动协作", "Role mode and automatic collaboration");
  const showFullGuide = developer || publicPlatformFeatures;
  const guideContent = showFullGuide
    ? source
    : source
        .split(/(?=^## )/m)
        .filter((section) => !section.startsWith(`## ${roleSection}\n`))
        .join("")
        .replace(t("或团队角色", " or role"), "")
        .replace(
          t(
            "[插件开发指南](https://lumo.org.cn/docs/plugins)",
            "[Plugin developer guide](/docs/plugins)",
          ),
          "",
        )
        .replace(
          locale === "en"
            ? /^See the \[role catalog\].*\n?/m
            : /^内置角色的职责分类及来源映射参见.*\n?/m,
          "",
        );
  const guide = publicMarketplace
    ? guideContent
    : guideContent.replace(
        t("[插件市场](https://lumo.org.cn/plugins)", "[Plugin marketplace](/plugins)"),
        "",
      );
  const title = developer
    ? t("插件开发指南", "Plugin developer guide")
    : t("使用指南", "User guide");
  const sections = [...source.matchAll(/^## (.+)$/gm)]
    .map((m, i) => ({ title: m[1], id: `section-${i}` }))
    .filter((section) => showFullGuide || section.title !== roleSection);
  const [copied, setCopied] = useState("");
  return (
    <main className="docs-page">
      <aside>
        <span className="eyebrow">{developer ? "LUMO DEVELOPERS" : "LUMO"}</span>
        <h3>{title}</h3>
        <small>
          {developer
            ? t("Lumo 桌面插件接口与发布说明", "Desktop plugin API and publishing")
            : t(
                "安装 Agent、管理任务与连接设备",
                "Install agents, manage tasks, and connect devices",
              )}
        </small>
        {sections.map((s) => (
          <a href={`#${s.id}`} key={s.id}>
            {s.title}
          </a>
        ))}
      </aside>
      <article>
        <ReactMarkdown
          remarkPlugins={[remarkGfm]}
          urlTransform={(url) => guideImages[`../../../docs/${url}`] ?? defaultUrlTransform(url)}
          components={{
            h2: ({ children }) => (
              <h2 id={sections.find((s) => s.title === String(children))?.id}>{children}</h2>
            ),
            img: ({ src, alt }) => <img src={src} alt={alt} loading="lazy" decoding="async" />,
            table: ({ children }) => (
              <div
                className="doc-table"
                role="group"
                aria-label={t("可横向滚动的表格", "Horizontally scrollable table")}
                tabIndex={0}
                onKeyDown={(event) => {
                  const { currentTarget, key, target } = event;
                  if (
                    target !== currentTarget ||
                    currentTarget.scrollWidth <= currentTarget.clientWidth ||
                    (key !== "ArrowLeft" && key !== "ArrowRight")
                  ) {
                    return;
                  }
                  event.preventDefault();
                  currentTarget.scrollLeft += key === "ArrowRight" ? 48 : -48;
                }}
              >
                <table>{children}</table>
              </div>
            ),
            pre: ({ children }) => (
              <div className="doc-code">
                <UiButton
                  onClick={async (e) => {
                    const value = e.currentTarget.parentElement.querySelector("pre").textContent;
                    try {
                      await navigator.clipboard.writeText(value);
                      setCopied(value);
                    } catch {
                      setCopied("");
                    }
                  }}
                >
                  {copied === (children as import("react").ReactElement<any>)?.props?.children
                    ? t("已复制", "Copied")
                    : t("复制", "Copy")}
                </UiButton>
                <pre>{children}</pre>
              </div>
            ),
          }}
        >
          {guide}
        </ReactMarkdown>
      </article>
    </main>
  );
}
