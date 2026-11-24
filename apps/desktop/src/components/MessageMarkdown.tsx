import { memo, useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { Fragment, jsx, jsxs } from "react/jsx-runtime";
import { toJsxRuntime } from "hast-util-to-jsx-runtime";
import { urlAttributes } from "html-url-attributes";
import type { Root, RootContent } from "hast";
import { markdownCache } from "../lib/markdown-cache";
import { artifactUrlTransform } from "../lib/file-preview";
import { ArtifactLink } from "./ArtifactPreview";

function safeTree(root: Root, remote: boolean): Root {
  const visit = (node: RootContent): RootContent => {
    if (node.type !== "element") return node;
    const properties = { ...node.properties };
    for (const [key, tags] of Object.entries(urlAttributes)) {
      if (!(key in properties) || (tags && !tags.includes(node.tagName))) continue;
      const value = String(properties[key] || "");
      properties[key] = remote ? /^https?:\/\//i.test(value) ? value : "" : artifactUrlTransform(value);
    }
    return { ...node, properties, children: node.children.map(visit) as typeof node.children };
  };
  return { ...root, children: root.children.map(visit) };
}
function RemoteLink({ href, children }: { href?: string; children?: React.ReactNode }) {
  return href && /^https?:\/\//i.test(href) ? <a href={href} target="_blank" rel="noreferrer">{children}</a> : <span title="文件保存在执行电脑，请在远程会话中查看">{children}</span>;
}

const rendered = new WeakMap<Root, { local?: ReactNode; remote?: ReactNode }>();
export function renderParsedMarkdown(tree: Root, remote: boolean): ReactNode {
  const key = remote ? "remote" : "local";
  let cache = rendered.get(tree);
  if (cache?.[key]) return cache[key];
  const content = toJsxRuntime(safeTree(tree, remote), {
    Fragment, jsx, jsxs, components: { a: remote ? RemoteLink : ArtifactLink }, ignoreInvalidStyle: true, passKeys: true,
  });
  if (!cache) { cache = {}; rendered.set(tree, cache); }
  cache[key] = content;
  return content;
}

export const MessageMarkdown = memo(function MessageMarkdown({ text, remote = false }: { text: string; remote?: boolean }) {
  const container = useRef<HTMLDivElement>(null);
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    const node = container.current;
    if (!node) return;
    const observer = new IntersectionObserver(entries => {
      if (entries.some(entry => entry.isIntersecting)) {
        setVisible(true);
        observer.disconnect();
      }
    }, { root: node.closest(".conversation-scroll"), rootMargin: "600px 0px" });
    observer.observe(node);
    return () => observer.disconnect();
  }, []);
  const tree = useSyncExternalStore(
    useMemo(() => (listener: () => void) => visible ? markdownCache.subscribe(text, listener) : () => {}, [text, visible]),
    () => markdownCache.read(text),
    () => undefined,
  );
  const content = useMemo(() => tree ? renderParsedMarkdown(tree, remote) : null, [tree, remote]);
  const previous = useRef<{text: string; remote: boolean; content: ReactNode} | undefined>(undefined);
  if (content) previous.current = {text, remote, content};
  const prefix = previous.current;
  const extending = !content && prefix?.remote === remote && text.startsWith(prefix.text);
  // The entire message is readable immediately. Parsing never delays navigation
  // or leaves a white hole while the worker formats tables, links and code.
  return <div ref={container} className="markdown">
    <Fragment key="formatted">{content || (extending ? prefix.content : null)}</Fragment>
    <span key="pending" className="markdown-pending">{content ? "" : extending ? text.slice(prefix.text.length) : text}</span>
  </div>;
});
