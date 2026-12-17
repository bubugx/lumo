import { useEffect, useId, useState } from "react";
import { Check, Code2, Copy, Workflow } from "lucide-react";
import { Button } from "./index";
import { mermaidTheme } from "./mermaid-theme";

let renderer: Promise<(typeof import("mermaid"))["default"]> | undefined;
export { isMermaid } from "@lumo/protocol/mermaid";
export function MermaidDiagram({ source }: { source: string }) {
  const id = useId().replace(/[^a-z0-9]/gi, "");
  const [svg, setSvg] = useState("");
  const [error, setError] = useState(false);
  const [showSource, setShowSource] = useState(false);
  const [copiedSource, setCopiedSource] = useState<string>();
  const [copyError, setCopyError] = useState(false);
  const copied = copiedSource === source;
  useEffect(() => {
    if (copiedSource === undefined) return;
    const timer = setTimeout(() => setCopiedSource(undefined), 2000);
    return () => clearTimeout(timer);
  }, [copiedSource]);
  const copy = async () => {
    setCopyError(false);
    try {
      await navigator.clipboard.writeText(source);
      setCopiedSource(source);
    } catch {
      setCopyError(true);
    }
  };
  useEffect(() => {
    let alive = true;
    setSvg("");
    setError(false);
    setCopyError(false);
    const timer = setTimeout(() => {
      renderer ??= import("mermaid")
        .then(({ default: mermaid }) => {
          mermaid.initialize(mermaidTheme);
          return mermaid;
        })
        .catch((error) => {
          renderer = undefined;
          throw error;
        });
      void renderer
        .then((mermaid) => mermaid.render(`diagram${id}`, source))
        .then(({ svg }) => {
          if (!alive) return;
          const nonce =
            document.querySelector<HTMLMetaElement>('meta[name="lumo-plugin-style-nonce"]')
              ?.content || document.querySelector<HTMLStyleElement>("style[nonce]")?.nonce;
          if (nonce) {
            // Tauri's nonce policy also applies to Mermaid's dynamically generated SVG styles.
            // Mermaid's HTML labels can contain <br>, which is not valid XML.
            const document = new DOMParser().parseFromString(svg, "text/html");
            document
              .querySelectorAll("style")
              .forEach((style) => style.setAttribute("nonce", nonce));
            const diagram = document.querySelector("svg");
            if (!diagram) throw new Error("流程图未生成有效 SVG");
            setSvg(new XMLSerializer().serializeToString(diagram));
          } else setSvg(svg);
        })
        .catch(() => {
          if (alive) setError(true);
        });
    }, 180);
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, [source, id]);
  return (
    <figure
      style={{
        margin: "12px 0",
        minWidth: 0,
        background: "var(--surface, #fff)",
        color: "var(--text, #272727)",
        border: "1px solid var(--border, #e8e8e8)",
        borderRadius: 12,
        overflow: "hidden",
      }}
    >
      <div style={{ display: "flex", justifyContent: "flex-end", gap: 4, padding: "6px 8px" }}>
        <Button
          type="button"
          aria-label={showSource ? "查看流程图" : "查看流程图源码"}
          aria-pressed={showSource}
          onClick={() => setShowSource((value) => !value)}
          style={{
            display: "inline-flex",
            alignItems: "center",
            gap: 5,
            padding: "5px 8px",
            fontSize: 12,
          }}
        >
          {showSource ? (
            <Workflow size={14} aria-hidden="true" />
          ) : (
            <Code2 size={14} aria-hidden="true" />
          )}
          {showSource ? "流程图" : "源码"}
        </Button>
        <Button
          type="button"
          aria-label={copied ? "已复制流程图源码" : "复制流程图源码"}
          title={copied ? "已复制" : "复制流程图源码"}
          onClick={() => void copy()}
          style={{
            display: "inline-flex",
            alignItems: "center",
            justifyContent: "center",
            padding: 6,
          }}
        >
          {copied ? <Check size={14} aria-hidden="true" /> : <Copy size={14} aria-hidden="true" />}
        </Button>
      </div>
      {svg && !showSource ? (
        <div
          role="img"
          aria-label="Mermaid 流程图"
          style={{
            overflow: "auto",
            textAlign: "center",
            maxHeight: 640,
            padding: 16,
          }}
          dangerouslySetInnerHTML={{ __html: svg }}
        />
      ) : (
        <pre
          aria-label="流程图源码"
          style={{
            margin: 0,
            padding: 16,
            maxHeight: 640,
            overflow: "auto",
            whiteSpace: "pre-wrap",
            overflowWrap: "anywhere",
          }}
        >
          {source}
        </pre>
      )}
      {error && (
        <figcaption role="status" style={{ padding: "0 16px 12px" }}>
          图表暂无法解析，已保留源码。
        </figcaption>
      )}
      {copyError && (
        <figcaption role="alert" style={{ padding: "0 16px 12px" }}>
          复制失败，请切换源码后手动复制。
        </figcaption>
      )}
    </figure>
  );
}
