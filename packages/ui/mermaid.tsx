import { useEffect, useId, useState } from "react";
import { mermaidTheme } from "./mermaid-theme";

let renderer: Promise<(typeof import("mermaid"))["default"]> | undefined;
export { isMermaid } from "@lumo/protocol/mermaid";
export function MermaidDiagram({ source }: { source: string }) {
  const id = useId().replace(/[^a-z0-9]/gi, "");
  const [svg, setSvg] = useState("");
  const [error, setError] = useState(false);
  useEffect(() => {
    let alive = true;
    setSvg("");
    setError(false);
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
            const document = new DOMParser().parseFromString(svg, "image/svg+xml");
            document
              .querySelectorAll("style")
              .forEach((style) => style.setAttribute("nonce", nonce));
            setSvg(new XMLSerializer().serializeToString(document.documentElement));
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
    <figure style={{ margin: "12px 0", minWidth: 0 }}>
      {svg ? (
        <div
          role="img"
          aria-label="Mermaid 流程图"
          style={{
            overflow: "auto",
            textAlign: "center",
            maxHeight: 640,
            background: "var(--surface, #fff)",
            border: "1px solid var(--border, #e8e8e8)",
            borderRadius: 12,
            padding: 16,
          }}
          dangerouslySetInnerHTML={{ __html: svg }}
        />
      ) : (
        <pre style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>{source}</pre>
      )}
      {error && <figcaption role="status">图表暂无法解析，已保留源码。</figcaption>}
    </figure>
  );
}
