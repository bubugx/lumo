import { t as translate } from "../lib/i18n";
import { isReducedMotion } from "@lumo/ui/motion";
import { Button as UiButton } from "@lumo/ui";
import { useState, type ReactNode } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { ArrowLeft, Check, Copy } from "lucide-react";
import guide from "../../../../docs/plugin-api.md?raw";
import { errorText } from "../lib/bridge";
import { useHub } from "../lib/store";
import "../plugin-guide.less";

const sections = [...guide.matchAll(/^## (.+)$/gm)].map((match, index) => ({
  title: match[1],
  id: `plugin-guide-${index}`,
}));

function CodeSample({ children }: { children?: ReactNode }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="plugin-guide-code">
      <UiButton
        className="icon-button"
        title={copied ? translate("已复制", "Copied") : translate("复制代码", "Copy code")}
        onClick={async (event) => {
          const content =
            event.currentTarget.parentElement?.querySelector("pre")?.textContent || "";
          try {
            await navigator.clipboard.writeText(content);
            setCopied(true);
          } catch (error) {
            useHub.getState().notify(errorText(error));
          }
        }}
      >
        {copied ? <Check size={14} /> : <Copy size={14} />}
      </UiButton>
      <pre>{children}</pre>
    </div>
  );
}

export function PluginGuide({ onBack }: { onBack: () => void }) {
  return (
    <section
      className="plugin-guide"
      aria-label={translate("插件开发文档", "Plugin development documentation")}
    >
      <UiButton className="text-button plugin-guide-back" onClick={onBack}>
        <ArrowLeft size={15} />
        {translate("返回插件", "Return Plugin")}
      </UiButton>
      <div className="plugin-guide-layout">
        <nav
          className="plugin-guide-toc"
          aria-label={translate("插件文档目录", "Plugin documentation directory")}
        >
          <span>{translate("开发指南 · API v1", "PluginGuide Developer Guide · API v1")}</span>
          {sections.map((section) => (
            <UiButton
              key={section.id}
              onClick={() =>
                document.getElementById(section.id)?.scrollIntoView({
                  behavior: isReducedMotion() ? "instant" : "smooth",
                  block: "start",
                })
              }
            >
              {section.title}
            </UiButton>
          ))}
        </nav>
        <article className="plugin-guide-content">
          <ReactMarkdown
            remarkPlugins={[remarkGfm]}
            components={{
              h2: ({ children }) => (
                <h2 id={sections.find((section) => section.title === String(children))?.id}>
                  {children}
                </h2>
              ),
              pre: ({ children }) => <CodeSample>{children}</CodeSample>,
            }}
          >
            {guide}
          </ReactMarkdown>
        </article>
      </div>
    </section>
  );
}
