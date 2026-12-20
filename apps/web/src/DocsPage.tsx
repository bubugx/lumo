import { Button as UiButton } from "@lumo/ui";
import { useState } from "react";
import ReactMarkdown, { defaultUrlTransform } from "react-markdown";
import remarkGfm from "remark-gfm";
import pluginGuide from "../../../docs/plugin-api.md?raw";
import userGuide from "../../../docs/user-guide.md?raw";

const guideImages = import.meta.glob<string>("../../../docs/assets/user-guide/*.webp", {
  eager: true,
  import: "default",
  query: "?url",
});

export default function Docs({ developer = true }) {
  const guide = developer ? pluginGuide : userGuide;
  const title = developer ? "插件开发指南" : "使用指南";
  const sections = [...guide.matchAll(/^## (.+)$/gm)].map((m, i) => ({
    title: m[1],
    id: `section-${i}`,
  }));
  const [copied, setCopied] = useState("");
  return (
    <main className="docs-page">
      <aside>
        <span className="eyebrow">{developer ? "LUMO DEVELOPERS" : "LUMO"}</span>
        <h3>{title}</h3>
        <small>{developer ? "与桌面内文档使用同一份源文件" : "从安装 Agent 到多角色协作"}</small>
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
                    ? "已复制"
                    : "复制"}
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
