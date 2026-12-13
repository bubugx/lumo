import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import "monaco-editor/esm/nls.messages.zh-cn.js";
import { editor, languages, KeyCode, KeyMod } from "monaco-editor/esm/vs/editor/editor.api.js";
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
import "../workspace-code.less";
import { monacoTheme } from "../lib/editor-theme";
import type { CodeLocationReader } from "../lib/editor-extensions";

editor.defineTheme("lumo-light", monacoTheme(false));
editor.defineTheme("lumo-dark", monacoTheme(true));

self.MonacoEnvironment = {
  getWorker: (_, label) => (label === "json" ? new JsonWorker() : new EditorWorker()),
};

const overrides: Record<string, string> = {
  vue: "html",
  svelte: "html",
  tsx: "typescript",
  jsx: "javascript",
  jsonc: "json",
};

function languageFor(path: string) {
  const filename = path.split(/[\\/]/).at(-1)?.toLowerCase() || "";
  const dot = filename.lastIndexOf(".");
  const extension = dot < 0 ? "" : filename.slice(dot);
  const override = overrides[extension.slice(1)];
  const registered = languages.getLanguages();
  return (
    registered.find((item) => item.filenames?.includes(filename)) ||
    registered.find((item) =>
      override ? item.id === override : item.extensions?.includes(extension),
    )
  );
}

export function WorkspaceCode({
  path,
  value,
  original,
  onChange,
  dark,
  fileReference,
  onLocationReady,
  reveal,
}: {
  path: string;
  value: string;
  original?: string;
  onChange?: (value: string) => void;
  dark: boolean;
  fileReference?: FileReferenceTarget;
  onLocationReady?: (read: CodeLocationReader | undefined) => void;
  reveal?: { line: number; id: string };
}) {
  const host = useRef<HTMLDivElement>(null);
  const active = useRef<editor.IStandaloneCodeEditor | null>(null);
  const baseModel = useRef<editor.ITextModel | undefined>(undefined);
  const latest = useRef({ value, original, onChange, onLocationReady });
  latest.current = { value, original, onChange, onLocationReady };
  const syncing = useRef(false);
  const [changeCount, setChangeCount] = useState<number>();
  const language = useMemo(() => languageFor(path), [path]);
  const diff = original !== undefined;
  const editable = !!onChange && !diff;
  const referenceMenu = !!fileReference?.sessionId;

  useEffect(() => {
    editor.setTheme(dark ? "lumo-dark" : "lumo-light");
  }, [dark]);

  useLayoutEffect(() => {
    const container = host.current;
    if (!container) return;
    const model = editor.createModel(latest.current.value, language?.id);
    const options: editor.IStandaloneEditorConstructionOptions = {
      automaticLayout: true,
      fixedOverflowWidgets: true,
      overflowWidgetsDomNode: document.body,
      readOnly: !editable,
      contextmenu: !referenceMenu,
      ariaLabel: diff ? "文件差异" : "文件代码",
      minimap: { enabled: false },
      scrollBeyondLastLine: false,
      fontFamily: "SFMono-Regular, Menlo, Monaco, Consolas, monospace",
      overviewRulerBorder: false,
      fontSize: 13,
      wordWrap: "off",
      renderWhitespace: "selection",
    };
    const base = diff ? editor.createModel(latest.current.original!, language?.id) : undefined;
    baseModel.current = base;
    const viewer =
      base &&
      editor.createDiffEditor(container, {
        ...options,
        renderSideBySide: true,
        originalEditable: false,
        ignoreTrimWhitespace: false,
        renderIndicators: true,
        hideUnchangedRegions: { enabled: true, contextLineCount: 4 },
      });
    const code = viewer
      ? viewer.getModifiedEditor()
      : editor.create(container, { ...options, model });
    active.current = code;
    if (/Mac/.test(navigator.platform)) {
      code.addCommand(
        KeyMod.WinCtrl | KeyCode.KeyZ,
        () => code.trigger("keyboard", "undo", null),
        "editorTextFocus && !editorReadonly",
      );
      code.addCommand(
        KeyMod.WinCtrl | KeyMod.Shift | KeyCode.KeyZ,
        () => code.trigger("keyboard", "redo", null),
        "editorTextFocus && !editorReadonly",
      );
    }
    const readLocation: CodeLocationReader = () => {
      const selection = code.getSelection();
      if (!selection) return;
      return {
        line: selection.positionLineNumber,
        column: selection.positionColumn,
        anchorLine: selection.selectionStartLineNumber,
        anchorColumn: selection.selectionStartColumn,
        topLine: code.getVisibleRanges()[0]?.startLineNumber || 1,
        focused: code.hasTextFocus() && document.hasFocus(),
      };
    };
    latest.current.onLocationReady?.(readLocation);
    setChangeCount(undefined);
    let initial = true;
    const updated =
      viewer &&
      viewer.onDidUpdateDiff(() => {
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
      baseModel.current = undefined;
      listener.dispose();
      latest.current.onLocationReady?.(undefined);
      updated?.dispose();
      if (viewer) viewer.dispose();
      else code.dispose();
      base?.dispose();
      model.dispose();
    };
  }, [path, language?.id, diff, referenceMenu]);

  // Permission checks must not rebuild the document and reset its viewport.
  useEffect(() => {
    active.current?.updateOptions({ readOnly: !editable });
  }, [editable]);

  useEffect(() => {
    const code = active.current;
    const model = code?.getModel();
    if (!code || !model) return;
    const viewState = code.saveViewState();
    syncing.current = true;
    try {
      syncModel(model, value);
      if (baseModel.current && original !== undefined) syncModel(baseModel.current, original);
      if (viewState) code.restoreViewState(viewState);
    } finally {
      syncing.current = false;
    }
  }, [value, original]);

  useEffect(() => {
    const code = active.current;
    if (!code || !reveal) return;
    code.setPosition({ lineNumber: reveal.line, column: 1 });
    code.revealLineInCenter(reveal.line);
  }, [reveal]);

  const selectedCode = () => {
    const code = active.current;
    const model = code?.getModel();
    return (
      code
        ?.getSelections()
        ?.map((range) => model?.getValueInRange(range) || "")
        .filter(Boolean)
        .join("\n") || ""
    );
  };
  const code = (
    <div className="workspace-code-shell" data-color-mode={dark ? "dark" : "light"}>
      <div className="workspace-code-breadcrumb" title={path}>
        {path.split(/[\\/]/).join("  ›  ")}
      </div>
      <div ref={host} className="workspace-code" />
      <div className="workspace-code-status">
        <span>{diff ? "差异 · 只读" : editable ? "可编辑" : "只读"}</span>
        {diff && changeCount !== undefined && (
          <span role="status">{changeCount ? `${changeCount} 处差异` : "无内容差异"}</span>
        )}
        <span>{value.split("\n").length} 行</span>
        <span>UTF-8</span>
        <span>{language?.aliases?.[0] || "纯文本"}</span>
      </div>
    </div>
  );
  return fileReference ? (
    <FileReferenceMenu target={fileReference} getSelection={selectedCode}>
      {code}
    </FileReferenceMenu>
  ) : (
    code
  );
}

// Update only the changed span: flushing a model discards tokens, decorations and undo history.
function syncModel(model: editor.ITextModel, value: string) {
  const eol = value.match(/\r\n|\r|\n/)?.[0];
  if (eol) {
    const sequence = eol === "\r\n" ? editor.EndOfLineSequence.CRLF : editor.EndOfLineSequence.LF;
    if (model.getEOL() !== eol) model.pushEOL(sequence);
    value = value.replace(/\r\n|\r|\n/g, model.getEOL());
  }
  const previous = model.getValue();
  if (previous === value) return;
  let start = 0;
  while (start < previous.length && start < value.length && previous[start] === value[start])
    start++;
  let end = previous.length;
  let nextEnd = value.length;
  while (end > start && nextEnd > start && previous[end - 1] === value[nextEnd - 1]) {
    end--;
    nextEnd--;
  }
  const from = model.getPositionAt(start);
  const to = model.getPositionAt(end);
  model.pushEditOperations(
    [],
    [
      {
        range: {
          startLineNumber: from.lineNumber,
          startColumn: from.column,
          endLineNumber: to.lineNumber,
          endColumn: to.column,
        },
        text: value.slice(start, nextEnd),
      },
    ],
    () => null,
  );
}
