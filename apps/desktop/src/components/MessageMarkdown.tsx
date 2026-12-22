import {
  memo,
  Children,
  isValidElement,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ComponentProps,
  type CSSProperties,
  type ReactNode,
} from "react";
import { Fragment, jsx, jsxs } from "react/jsx-runtime";
import { toJsxRuntime } from "hast-util-to-jsx-runtime";
import { urlAttributes } from "html-url-attributes";
import type { Root, RootContent } from "hast";
import { MermaidDiagram, isMermaid } from "@lumo/ui/mermaid";
import { markdownCache } from "../lib/markdown-cache";
import { artifactUrlTransform } from "../lib/file-preview";
import { ArtifactLink } from "./ArtifactPreview";
import { MarkdownImage, MarkdownImageSession } from "./MarkdownImage";
import { Button } from "@lumo/ui";
import { Check, Copy } from "lucide-react";
import { useHub } from "../lib/store";
import { errorText } from "../lib/bridge";
import { highlightMessageMentions } from "../lib/message-mentions";
import "../message-mentions.less";

export function MarkdownCodeBlock({ children, className }: ComponentProps<"pre">) {
  const code = useRef<HTMLPreElement>(null);
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 2000);
    return () => clearTimeout(timer);
  }, [copied]);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(code.current?.textContent || "");
      setCopied(true);
    } catch (error) {
      useHub.getState().notify("复制代码失败：" + errorText(error));
    }
  };
  const child = Children.toArray(children)[0];
  if (isValidElement<{ className?: string; children?: ReactNode }>(child)) {
    const source = String(child.props.children || "").trimEnd();
    const language = child.props.className?.replace(/^language-/, "") || "";
    if (isMermaid(source, language)) return <MermaidDiagram source={source} />;
  }
  return (
    <div className="markdown-code-block">
      <div className="markdown-code-toolbar">
        <Button
          type="button"
          className="markdown-code-copy"
          aria-label="复制代码"
          title={copied ? "已复制" : "复制代码"}
          onClick={() => void copy()}
        >
          {copied ? <Check size={13} /> : <Copy size={13} />}
        </Button>
      </div>
      <pre className={className} ref={code}>
        {children}
      </pre>
    </div>
  );
}

function MarkdownTable({ children }: ComponentProps<"table">) {
  const head = Children.toArray(children)
    .filter(isValidElement<{ children?: ReactNode }>)
    .find((child) => child.type === "thead");
  const row = Children.toArray(head?.props.children)
    .filter(isValidElement<{ children?: ReactNode }>)
    .find((child) => child.type === "tr");
  const columns = Children.toArray(row?.props.children).filter(isValidElement).length;

  return (
    <div
      className="markdown-table-scroll"
      tabIndex={0}
      role="group"
      aria-label="消息表格"
      style={{ "--markdown-table-columns": columns } as CSSProperties}
    >
      <table>{children}</table>
    </div>
  );
}

function safeTree(root: Root, remote: boolean): Root {
  const visit = (node: RootContent): RootContent => {
    if (node.type !== "element") return node;
    const properties = { ...node.properties };
    for (const [key, tags] of Object.entries(urlAttributes)) {
      if (!(key in properties) || (tags && !tags.includes(node.tagName))) continue;
      const value = String(properties[key] || "");
      properties[key] = remote
        ? /^https?:\/\//i.test(value)
          ? value
          : ""
        : artifactUrlTransform(value);
    }
    return { ...node, properties, children: node.children.map(visit) as typeof node.children };
  };
  return { ...root, children: root.children.map(visit) };
}
function RemoteLink({ href, children }: { href?: string; children?: React.ReactNode }) {
  return href && /^https?:\/\//i.test(href) ? (
    <a href={href} target="_blank" rel="noreferrer">
      {children}
    </a>
  ) : (
    <span title="文件保存在执行电脑，请在远程会话中查看">{children}</span>
  );
}

const rendered = new WeakMap<Root, { local?: ReactNode; remote?: ReactNode }>();
export function renderParsedMarkdown(
  tree: Root,
  remote: boolean,
  mentionNames?: readonly string[],
): ReactNode {
  const key = remote ? "remote" : "local";
  let cache = rendered.get(tree);
  if (mentionNames === undefined && cache?.[key]) return cache[key];
  const safe = safeTree(tree, remote);
  const content = toJsxRuntime(
    mentionNames === undefined ? safe : highlightMessageMentions(safe, mentionNames),
    {
      Fragment,
      jsx,
      jsxs,
      components: {
        a: remote ? RemoteLink : ArtifactLink,
        pre: MarkdownCodeBlock,
        img: MarkdownImage,
        table: MarkdownTable,
      },
      ignoreInvalidStyle: true,
      passKeys: true,
    },
  );
  if (mentionNames !== undefined) return content;
  if (!cache) {
    cache = {};
    rendered.set(tree, cache);
  }
  cache[key] = content;
  return content;
}

export const MessageMarkdown = memo(function MessageMarkdown({
  text,
  remote = false,
  streaming = false,
  mentionNames,
  sessionId,
  messageBody,
}: {
  text: string;
  remote?: boolean;
  streaming?: boolean;
  mentionNames?: readonly string[];
  sessionId?: string;
  messageBody?: boolean;
}) {
  const container = useRef<HTMLDivElement>(null);
  // Completed history must be formatted on its first paint, including device switches.
  const complete = useMemo(
    () => (streaming ? undefined : markdownCache.parse(text)),
    [text, streaming],
  );
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    const node = container.current;
    if (!node || !streaming) return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          setVisible(true);
          observer.disconnect();
        }
      },
      { root: node.closest(".conversation-scroll"), rootMargin: "600px 0px" },
    );
    observer.observe(node);
    return () => observer.disconnect();
  }, [streaming]);
  const parsed = useSyncExternalStore(
    useMemo(
      () => (listener: () => void) =>
        !streaming || visible ? markdownCache.subscribe(text, listener) : () => {},
      [text, streaming, visible],
    ),
    () => complete ?? markdownCache.readLatest(text),
    () => complete,
  );
  const content = useMemo(
    () => (parsed ? renderParsedMarkdown(parsed.tree, remote, mentionNames) : null),
    [parsed, remote, mentionNames],
  );
  // Retain the latest parsed revision while the worker catches up. Appending
  // raw table/code tails and replacing them a frame later changes height twice
  // per token. The first unparsed text remains readable if workers are absent.
  return (
    <div
      ref={container}
      className={`markdown${streaming ? " is-streaming" : ""}`}
      data-message-body={messageBody || undefined}
    >
      <MarkdownImageSession.Provider key="formatted" value={sessionId}>
        {content}
      </MarkdownImageSession.Provider>
      <span key="pending" className="markdown-pending">
        {content ? "" : text}
      </span>
    </div>
  );
});
