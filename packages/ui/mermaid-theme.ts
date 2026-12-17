import type { MermaidConfig } from "mermaid";

// CSS variables keep rendered diagrams in sync with the app theme without rerendering SVG.
export const mermaidTheme: MermaidConfig = {
  startOnLoad: false,
  securityLevel: "strict",
  htmlLabels: false,
  theme: "base",
  suppressErrorRendering: true,
  fontFamily: '-apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif',
  themeVariables: {
    fontSize: "14px",
    primaryColor: "#fafafa",
    primaryTextColor: "#272727",
    primaryBorderColor: "#e8e8e8",
    lineColor: "#737373",
    secondaryColor: "#f1f1f1",
    tertiaryColor: "#fafafa",
  },
  flowchart: { curve: "basis", padding: 14, nodeSpacing: 28, rankSpacing: 36 },
  themeCSS: `
    .node rect, .node circle, .node ellipse, .node polygon, .node path {
      fill: var(--soft, #fafafa); stroke: var(--border, #e8e8e8); stroke-width: 1px;
    }
    .node rect { rx: 8px; ry: 8px; }
    .nodeLabel, .label, .label text, .cluster-label text, .edgeLabel text, text { fill: var(--text, #272727); color: var(--text, #272727); }
    .edgePath .path, .flowchart-link { stroke: var(--subtle, #737373); stroke-width: 1.25px; }
    .marker { fill: var(--subtle, #737373); stroke: var(--subtle, #737373); }
    .edgeLabel, .edgeLabel rect, .labelBkg { background-color: var(--surface, #fff); fill: var(--surface, #fff); }
    .cluster rect { fill: var(--accent-soft, #f1f1f1); stroke: var(--border, #e8e8e8); rx: 10px; ry: 10px; }
  `,
};
