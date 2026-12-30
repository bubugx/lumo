import { uiText, useUiLocale } from "./locale.ts";
import { useEffect, useId, useRef, useState, type ComponentType } from "react";
import { Check, Code2, Copy, Maximize2, Workflow } from "lucide-react";
import { Button } from "./index";
import { mermaidTheme } from "./mermaid-theme";
import { MermaidPreview, type MermaidPreviewProps } from "./mermaid-preview";
import "./mermaid-preview.css";

let renderer: Promise<(typeof import("mermaid"))["default"]> | undefined;
export { isMermaid } from "@lumo/protocol/mermaid";
export { MermaidPreview, type MermaidPreviewProps } from "./mermaid-preview";
export function MermaidDiagram({
  source,
  Preview = MermaidPreview,
}: {
  source: string;
  Preview?: ComponentType<MermaidPreviewProps>;
}) {
  useUiLocale();
  const id = useId().replace(/[^a-z0-9]/gi, "");
  const openButton = useRef<HTMLButtonElement>(null);
  const diagram = useRef<HTMLDivElement>(null);
  const [svg, setSvg] = useState("");
  const [preview, setPreview] = useState<{
    source: string;
    width: number;
    height: number;
    inlineHeight: number;
  }>();
  const [error, setError] = useState(false);
  const [showSource, setShowSource] = useState(false);
  const [copiedSource, setCopiedSource] = useState<string>();
  const [copyError, setCopyError] = useState(false);
  const copied = copiedSource === source;
  const expanded = preview?.source === source ? preview : undefined;
  const visible = svg && !showSource;
  function openPreview() {
    const container = diagram.current;
    const vector = container?.querySelector("svg");
    if (!container || !vector) return;
    const { width, height } = vector.viewBox.baseVal;
    if (!width || !height) return;
    openButton.current?.focus({ preventScroll: true });
    setPreview({ source, width, height, inlineHeight: container.offsetHeight });
  }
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
    setPreview(undefined);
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
            if (!diagram)
              throw new Error(
                uiText("流程图未生成有效 SVG", "The diagram did not produce valid SVG."),
              );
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
        {visible && (
          <Button
            ref={openButton}
            type="button"
            aria-haspopup="dialog"
            aria-label={uiText("全屏查看流程图", "View diagram full screen")}
            title={uiText("全屏查看流程图", "View diagram full screen")}
            onClick={openPreview}
            style={{ padding: 6 }}
          >
            <Maximize2 size={14} aria-hidden="true" />
          </Button>
        )}
        <Button
          type="button"
          aria-label={
            showSource
              ? uiText("查看流程图", "View diagram")
              : uiText("查看流程图源码", "View diagram source")
          }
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
          {showSource ? uiText("流程图", "Diagram") : uiText("源码", "Source")}
        </Button>
        <Button
          type="button"
          aria-label={
            copied
              ? uiText("已复制流程图源码", "Diagram source copied")
              : uiText("复制流程图源码", "Copy diagram source")
          }
          title={
            copied ? uiText("已复制", "Copied") : uiText("复制流程图源码", "Copy diagram source")
          }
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
      {visible ? (
        expanded ? (
          <>
            <div aria-hidden="true" style={{ height: expanded.inlineHeight }} />
            <Preview
              svg={svg}
              width={expanded.width}
              height={expanded.height}
              onClose={() => setPreview(undefined)}
            />
          </>
        ) : (
          <div
            ref={diagram}
            role="img"
            aria-label={uiText("Mermaid 流程图", "Mermaid diagram")}
            style={{
              overflow: "auto",
              textAlign: "center",
              maxHeight: 640,
              padding: 16,
              cursor: "zoom-in",
            }}
            onClick={openPreview}
            dangerouslySetInnerHTML={{ __html: svg }}
          />
        )
      ) : (
        <pre
          aria-label={uiText("流程图源码", "Diagram source")}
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
          {uiText(
            "图表暂无法解析，已保留源码。",
            "The diagram could not be rendered. Its source is still available.",
          )}
        </figcaption>
      )}
      {copyError && (
        <figcaption role="alert" style={{ padding: "0 16px 12px" }}>
          {uiText(
            "复制失败，请切换源码后手动复制。",
            "Could not copy. Open the source view to copy it manually.",
          )}
        </figcaption>
      )}
    </figure>
  );
}
