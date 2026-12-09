import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { editor, languages } from "monaco-editor/esm/vs/editor/editor.api.js";
import "monaco-editor/esm/vs/editor/editor.all.js";
import EditorWorker from "monaco-editor/esm/vs/editor/editor.worker.js?worker";
import "monaco-editor/esm/vs/basic-languages/cpp/cpp.contribution.js";
import "monaco-editor/esm/vs/basic-languages/csharp/csharp.contribution.js";
import "monaco-editor/esm/vs/basic-languages/css/css.contribution.js";
import "monaco-editor/esm/vs/basic-languages/dockerfile/dockerfile.contribution.js";
import "monaco-editor/esm/vs/basic-languages/go/go.contribution.js";
import "monaco-editor/esm/vs/basic-languages/html/html.contribution.js";
import "monaco-editor/esm/vs/basic-languages/java/java.contribution.js";
import "monaco-editor/esm/vs/basic-languages/javascript/javascript.contribution.js";
import "monaco-editor/esm/vs/basic-languages/less/less.contribution.js";
import "monaco-editor/esm/vs/basic-languages/markdown/markdown.contribution.js";
import "monaco-editor/esm/vs/basic-languages/python/python.contribution.js";
import "monaco-editor/esm/vs/basic-languages/rust/rust.contribution.js";
import "monaco-editor/esm/vs/basic-languages/scss/scss.contribution.js";
import "monaco-editor/esm/vs/basic-languages/shell/shell.contribution.js";
import "monaco-editor/esm/vs/basic-languages/sql/sql.contribution.js";
import "monaco-editor/esm/vs/basic-languages/swift/swift.contribution.js";
import "monaco-editor/esm/vs/basic-languages/typescript/typescript.contribution.js";
import "monaco-editor/esm/vs/basic-languages/xml/xml.contribution.js";
import "monaco-editor/esm/vs/basic-languages/yaml/yaml.contribution.js";
import "monaco-editor/esm/vs/language/json/monaco.contribution.js";
import JsonWorker from "monaco-editor/esm/vs/language/json/json.worker.js?worker";
import { FileReferenceMenu, type FileReferenceTarget } from "./FileReferenceMenu";
import "../workspace-code.css";

self.MonacoEnvironment = { getWorker: (_, label) => label === "json" ? new JsonWorker() : new EditorWorker() };

const overrides: Record<string, string> = {
  vue: "html", svelte: "html", tsx: "typescript", jsx: "javascript", jsonc: "json",
};

function languageFor(path: string) {
  const filename = path.split(/[\\/]/).at(-1)?.toLowerCase() || "";
  const dot = filename.lastIndexOf(".");
  const extension = dot < 0 ? "" : filename.slice(dot);
  const override = overrides[extension.slice(1)];
  const registered = languages.getLanguages();
  return registered.find(item => item.filenames?.includes(filename)) ||
    registered.find(item => override ? item.id === override : item.extensions?.includes(extension));
}

export function WorkspaceCode({ path, value, original, onChange, dark, fileReference }: {
  path: string;
  value: string;
  original?: string;
  onChange?: (value: string) => void;
  dark: boolean;
  fileReference?: FileReferenceTarget;
}) {
  const host = useRef<HTMLDivElement>(null);
  const active = useRef<editor.IStandaloneCodeEditor | null>(null);
  const latest = useRef({ value, onChange });
  latest.current = { value, onChange };
  const syncing = useRef(false);
  const [changeCount, setChangeCount] = useState<number>();
  const language = useMemo(() => languageFor(path), [path]);
  const diff = original !== undefined;
  const editable = !!onChange && !diff;
  const referenceMenu = !!fileReference?.sessionId;

  useEffect(() => {
    editor.setTheme(dark ? "vs-dark" : "vs");
  }, [dark]);

  useLayoutEffect(() => {
    const container = host.current;
    if (!container) return;
    const model = editor.createModel(latest.current.value, language?.id);
    const options: editor.IStandaloneEditorConstructionOptions = {
      automaticLayout: true,
      readOnly: !editable,
      contextmenu: !referenceMenu,
      ariaLabel: diff ? "文件差异" : "文件代码",
      minimap: { enabled: false },
      scrollBeyondLastLine: false,
      fontFamily: "Menlo, Monaco, Consolas, monospace",
      fontSize: 13,
      wordWrap: "off",
      renderWhitespace: "selection",
    };
    const base = diff ? editor.createModel(original, language?.id) : undefined;
    const viewer = base && editor.createDiffEditor(container, {
      ...options,
      renderSideBySide: true,
      originalEditable: false,
      ignoreTrimWhitespace: false,
      renderIndicators: true,
      hideUnchangedRegions: { enabled: true, contextLineCount: 4 },
    });
    const code = viewer ? viewer.getModifiedEditor() : editor.create(container, { ...options, model });
    active.current = code;
    setChangeCount(undefined);
    let initial = true;
    const updated = viewer && viewer.onDidUpdateDiff(() => {
      const changes = viewer.getLineChanges();
      if (!changes) return;
      setChangeCount(changes.length);
      if (initial && changes[0]) {
        code.revealLineInCenter(Math.max(1, changes[0].modifiedStartLineNumber));
      }
      initial = false;
    });
    if (viewer && base) viewer.setModel({ original: base, modified: model });
    const listener = model.onDidChangeContent(() => {
      if (!syncing.current) latest.current.onChange?.(model.getValue());
    });
    return () => {
      active.current = null;
      listener.dispose();
      updated?.dispose();
      if (viewer) viewer.dispose();
      else code.dispose();
      base?.dispose();
      model.dispose();
    };
  }, [path, language?.id, original, diff, editable, referenceMenu]);

  useEffect(() => {
    const model = active.current?.getModel();
    if (!model || model.getValue() === value) return;
    syncing.current = true;
    try {
      model.setValue(value);
    } finally {
      syncing.current = false;
    }
  }, [value]);

  const selectedCode = () => {
    const code = active.current;
    const model = code?.getModel();
    return code?.getSelections()?.map(range => model?.getValueInRange(range) || "").filter(Boolean).join("\n") || "";
  };
  const code = (
    <div className="workspace-code-shell" data-color-mode={dark ? "dark" : "light"}>
      <div className="workspace-code-breadcrumb" title={path}>{path.split(/[\\/]/).join("  ›  ")}</div>
      <div ref={host} className="workspace-code" />
      <div className="workspace-code-status">
        <span>{diff ? "差异 · 只读" : editable ? "可编辑" : "只读"}</span>
        {diff && changeCount !== undefined && <span role="status">{changeCount ? `${changeCount} 处差异` : "无内容差异"}</span>}
        <span>{value.split("\n").length} 行</span><span>UTF-8</span><span>{language?.aliases?.[0] || "纯文本"}</span>
      </div>
    </div>
  );
  return fileReference ? <FileReferenceMenu target={fileReference} getSelection={selectedCode}>{code}</FileReferenceMenu> : code;
}
