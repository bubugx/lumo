import { t as translate } from "../lib/i18n";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import type { ReactNode } from "react";
import { call, desktop, errorText } from "../lib/bridge";
import { useHub } from "../lib/store";

function SchedulePromptLink({ href, children }: { href?: string; children?: ReactNode }) {
  if (!href || !/^https?:\/\//i.test(href)) return <span>{children}</span>;
  return (
    <a
      href={href}
      title={href}
      target="_blank"
      rel="noopener noreferrer"
      onClick={
        desktop
          ? (event) => {
              event.preventDefault();
              void call("browser_external", { url: href }).catch((error) =>
                useHub
                  .getState()
                  .notify(translate("打开链接失败：", "Failed to open link:") + errorText(error)),
              );
            }
          : undefined
      }
    >
      {children}
    </a>
  );
}

export function SchedulePrompt({ text, compact = false }: { text: string; compact?: boolean }) {
  return (
    <ReactMarkdown
      remarkPlugins={[remarkGfm]}
      allowedElements={compact ? ["a", "img"] : undefined}
      unwrapDisallowed
      components={{
        a: SchedulePromptLink,
        img: ({ src, alt }) => (
          <SchedulePromptLink href={typeof src === "string" ? src : undefined}>
            {alt || translate("图片", "Image")}
          </SchedulePromptLink>
        ),
      }}
    >
      {text}
    </ReactMarkdown>
  );
}
