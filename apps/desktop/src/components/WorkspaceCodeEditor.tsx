import { useEffect, useRef, useState } from "react";
import { EditorView, basicSetup } from "codemirror";
import { EditorState } from "@codemirror/state";
import { LanguageDescription, HighlightStyle, syntaxHighlighting } from "@codemirror/language";
import { tags } from "@lezer/highlight";
import { languages } from "@codemirror/language-data";
import { getChunks, unifiedMergeView } from "@codemirror/merge";
import { FileReferenceMenu, type FileReferenceTarget } from "./FileReferenceMenu";
import "../workspace-code.css";

export function WorkspaceCode({
  path,
  value,
  original,
  onChange,
  dark,
  fileReference,
}: {
  path: string;
  value: string;
  original?: string;
  onChange?: (value: string) => void;
  dark: boolean;
  fileReference?: FileReferenceTarget;
}) {
  const host = useRef<HTMLDivElement>(null);
  const view = useRef<EditorView | undefined>(undefined);
  const [changeCount, setChangeCount] = useState<number>();
  const latestValue = useRef(value);
  latestValue.current = value;
  const change = useRef(onChange);
  change.current = onChange;
  useEffect(() => {
    let alive = true;
    let editor: EditorView | undefined;
    setChangeCount(undefined);
    void (async () => {
      const language = LanguageDescription.matchFilename(languages, path);
      const support = await language?.load();
      if (!alive || !host.current) return;
      editor = new EditorView({
        parent: host.current,
        doc: latestValue.current,
        extensions: [
          // Tauri adds a nonce to style-src. CodeMirror's generated base and
          // highlight styles must use that same nonce in packaged applications.
          EditorView.cspNonce.of(document.querySelector<HTMLMetaElement>('meta[name="lumo-plugin-style-nonce"]')?.content || ""),
          basicSetup,
          EditorView.lineWrapping,
          ...(support ? [support] : []),
          syntaxHighlighting(HighlightStyle.define([
            { tag: tags.keyword, color: dark ? "#569cd6" : "#0000ff" },
            { tag: [tags.string, tags.regexp], color: dark ? "#ce9178" : "#a31515" },
            { tag: [tags.number, tags.bool, tags.null], color: dark ? "#b5cea8" : "#098658" },
            { tag: [tags.typeName, tags.className], color: dark ? "#4ec9b0" : "#267f99" },
            { tag: tags.function(tags.variableName), color: dark ? "#dcdcaa" : "#795e26" },
            { tag: [tags.comment, tags.meta], color: dark ? "#6a9955" : "#008000" },
            { tag: tags.propertyName, color: dark ? "#9cdcfe" : "#001080" },
          ])),
          EditorState.readOnly.of(!onChange),
          EditorView.editable.of(!!onChange),
          EditorView.contentAttributes.of({
            "aria-label": original !== undefined ? "文件差异" : "文件代码",
          }),
          ...(original !== undefined
            ? [
                unifiedMergeView({
                  original,
                  mergeControls: false,
                  gutter: true,
                  highlightChanges: true,
                }),
              ]
            : []),
          EditorView.updateListener.of((update) => {
            if (update.docChanged)
              change.current?.(update.state.doc.toString());
            if (update.docChanged && original !== undefined)
              setChangeCount(getChunks(update.state)?.chunks.length ?? 0);
          }),
          EditorView.theme(
            {
              "&": {
                height: "100%",
                backgroundColor: dark ? "#1e1e1e" : "#ffffff",
                color: dark ? "#d4d4d4" : "#1f1f1f",
                fontSize: "13px",
              },
              ".cm-scroller": {
                overflow: "auto",
                fontFamily: "Menlo, Monaco, Consolas, 'Courier New', monospace",
                scrollbarColor: dark ? "#79797966 transparent" : "#79797944 transparent",
              },
              ".cm-gutters": {
                backgroundColor: dark ? "#1e1e1e" : "#ffffff",
                color: dark ? "#858585" : "#8b8b8b",
                border: "none",
              },
              ".cm-activeLine,.cm-activeLineGutter": {
                backgroundColor: dark ? "#ffffff05" : "#00000003",
              },
              ".cm-content": {padding:"14px 0",lineHeight:"1.65"},
              ".cm-line": {padding:"0 14px"},
              ".cm-gutterElement": {padding:"0 10px 0 12px"},
              "&.cm-merge-b .cm-changedLine": { backgroundColor: "var(--diff-added-surface)" },
              ".cm-deletedChunk": { backgroundColor: "var(--diff-removed-surface)" },
              ".cm-cursor": { borderLeftColor: "var(--text)" },
              "&.cm-focused": { outline: "none" },
              ".cm-selectionBackground,&.cm-focused .cm-selectionBackground": {
                backgroundColor: "var(--selection) !important",
              },
            },
            { dark },
          ),
        ],
      });
      view.current = editor;
      if (original !== undefined) {
        const chunks = getChunks(editor.state)?.chunks ?? [];
        setChangeCount(chunks.length);
        const first = chunks[0];
        if (first) {
          const position = Math.min(first.fromB, editor.state.doc.length);
          editor.dispatch({ effects: EditorView.scrollIntoView(position, { y: "center" }) });
        }
      }
    })();
    return () => {
      alive = false;
      editor?.destroy();
      view.current = undefined;
    };
  }, [path, original, dark, !!onChange]);
  useEffect(() => {
    const editor = view.current;
    if (editor && editor.state.doc.toString() !== value)
      editor.dispatch({
        changes: { from: 0, to: editor.state.doc.length, insert: value },
      });
  }, [value]);
  const language = LanguageDescription.matchFilename(languages, path)?.name || "纯文本";
  const selectedCode = () => {
    const state = view.current?.state;
    return state?.selection.ranges
      .filter(range => !range.empty)
      .map(range => state.sliceDoc(range.from, range.to))
      .join("\n") || "";
  };
  const code = <div className="workspace-code-shell" data-color-mode={dark ? "dark" : "light"}>
    <div className="workspace-code-breadcrumb" title={path}>{path.split(/[\\/]/).join("  ›  ")}</div>
    <div ref={host} className="workspace-code" />
    <div className="workspace-code-status">
      <span>{original !== undefined ? "差异 · 只读" : onChange ? "可编辑" : "只读"}</span>
      {original !== undefined && changeCount !== undefined && <span role="status">{changeCount ? `${changeCount} 处差异` : "无内容差异"}</span>}
      <span>{value.split("\n").length} 行</span><span>UTF-8</span><span>{language}</span>
    </div>
  </div>;
  return fileReference ? <FileReferenceMenu target={fileReference} getSelection={selectedCode}>{code}</FileReferenceMenu> : code;
}
