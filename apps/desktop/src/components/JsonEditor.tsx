import { t as translate } from "../lib/i18n";
import { Button as UiButton, message } from "@lumo/ui";
import { useEffect, useRef, useState } from "react";
import { EditorView, basicSetup } from "codemirror";
import { json, jsonParseLinter } from "@codemirror/lang-json";
import { linter } from "@codemirror/lint";
import { keymap } from "@codemirror/view";
import { indentWithTab } from "@codemirror/commands";

export function JsonEditor({
  value,
  onChange,
  label = translate("JSON 配置", "JSON configuration"),
}: {
  value: string;
  onChange: (value: string) => void;
  label?: string;
}) {
  const host = useRef<HTMLDivElement>(null);
  const view = useRef<EditorView | null>(null);
  const change = useRef(onChange);
  change.current = onChange;
  const [error, setError] = useState("");
  useEffect(() => {
    if (!host.current) return;
    const editor = new EditorView({
      parent: host.current,
      doc: value,
      extensions: [
        basicSetup,
        json(),
        linter(jsonParseLinter()),
        keymap.of([indentWithTab]),
        EditorView.lineWrapping,
        EditorView.contentAttributes.of({ "aria-label": label }),
        EditorView.updateListener.of((u) => {
          if (u.docChanged) change.current(u.state.doc.toString());
        }),
        EditorView.theme({
          "&": {
            fontSize: "12px",
            backgroundColor: "var(--surface)",
            color: "var(--text)",
          },
          ".cm-scroller": {
            fontFamily: "ui-monospace, SFMono-Regular, monospace",
            minHeight: "220px",
            maxHeight: "380px",
            overflow: "auto",
          },
          ".cm-content": { padding: "12px 0" },
          ".cm-gutters": {
            background: "var(--soft)",
            borderRight: "1px solid var(--border)",
            color: "var(--muted)",
          },
          "&.cm-focused": { outline: "none" },
          ".cm-activeLine, .cm-activeLineGutter": {
            background: "var(--hover)",
          },
          ".cm-cursor": { borderLeftColor: "var(--text)" },
          "&.cm-focused .cm-selectionBackground, .cm-selectionBackground, ::selection": {
            background: "var(--selection)",
          },
        }),
      ],
    });
    view.current = editor;
    return () => {
      editor.destroy();
      view.current = null;
    };
  }, []);
  useEffect(() => {
    const editor = view.current;
    if (editor && editor.state.doc.toString() !== value)
      editor.dispatch({
        changes: { from: 0, to: editor.state.doc.length, insert: value },
      });
    try {
      JSON.parse(value);
      setError("");
    } catch (e) {
      setError((e as Error).message);
    }
  }, [value]);
  return (
    <div
      className="json-editor"
      onBlurCapture={(event) => {
        if (error && !event.currentTarget.contains(event.relatedTarget as Node | null))
          message(error, "error");
      }}
    >
      <div className="json-editor-toolbar">
        <span>{label}</span>
        <UiButton
          type="button"
          disabled={!!error}
          onClick={() => onChange(JSON.stringify(JSON.parse(value), null, 2))}
        >
          {translate("格式化", "Formatting")}
        </UiButton>
      </div>
      <div ref={host} />
      <div className="json-editor-status" role="status">
        {error
          ? translate("JSON 格式待修正", "JSON format to be amended")
          : translate("JSON 格式有效", "JSON format is valid")}
      </div>
    </div>
  );
}
