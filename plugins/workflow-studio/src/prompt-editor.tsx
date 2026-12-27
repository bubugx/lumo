import { uiText as t } from "@lumo/ui/locale";
import { useEffect, useId, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Extension, Node } from "@tiptap/core";
import { EditorContent, useEditor } from "@tiptap/react";
import StarterKit from "@tiptap/starter-kit";
import Placeholder from "@tiptap/extension-placeholder";
import Suggestion, { exitSuggestion } from "@tiptap/suggestion";
import { Button } from "@lumo/ui";
import { BookOpen, Braces, Plug, Sparkles } from "lucide-react";
import { resourceKeys, resourceLabels } from "./model";

const labelFor = (kind) => resourceLabels[kind] || t("变量", "Variable");
const icons: Record<string, any> = {
  variable: Braces,
  skill: Sparkles,
  mcp: Plug,
  knowledge: BookOpen,
};
const variablePattern = /^(?:input|previous|(?:outputs|context)\.[a-zA-Z0-9_-]+)$/;
const referencePattern =
  /\{\{\s*(input|previous|(?:outputs|context)\.[a-zA-Z0-9_-]+)\s*\}\}|\[@([^\]\r\n]*)\]\(lumo-resource:(skill|mcp|knowledge)\/([^\s)]+)\)/g;
const grammar = StarterKit.configure({
  blockquote: false,
  bold: false,
  bulletList: false,
  code: false,
  codeBlock: false,
  dropcursor: false,
  gapcursor: false,
  heading: false,
  horizontalRule: false,
  italic: false,
  link: false,
  listItem: false,
  listKeymap: false,
  orderedList: false,
  strike: false,
  trailingNode: false,
  underline: false,
});

function wireReference({ id, kind, label }: any) {
  if (kind === "variable") return "{{" + id + "}}";
  const name = label.replace(/[\]\r\n]/g, " ").trim();
  return (
    "[@" +
    name +
    "](lumo-resource:" +
    kind +
    "/" +
    encodeURIComponent(id).replace(/\)/g, "%29") +
    ")"
  );
}

function isReference(kind, id) {
  return (
    typeof id === "string" &&
    id.length > 0 &&
    id.length <= 250 &&
    (kind === "variable" ? variablePattern.test(id) : Object.hasOwn(resourceKeys, kind))
  );
}

const InlineReference = Node.create({
  name: "workflowReference",
  inline: true,
  group: "inline",
  atom: true,
  addAttributes() {
    return Object.fromEntries(
      ["id", "kind", "label"].map((name) => [
        name,
        {
          default: "",
          parseHTML: (element) => element.getAttribute("data-ref-" + name),
          renderHTML: (attrs) => ({ ["data-ref-" + name]: attrs[name] }),
        },
      ]),
    );
  },
  parseHTML() {
    return [
      {
        tag: "span[data-ref-kind]",
        getAttrs: (element) =>
          isReference(element.getAttribute("data-ref-kind"), element.getAttribute("data-ref-id"))
            ? null
            : false,
      },
    ];
  },
  renderHTML({ node, HTMLAttributes }: any) {
    return [
      "span",
      {
        ...HTMLAttributes,
        class: "inline-reference",
        title: labelFor(node.attrs.kind) + " · " + node.attrs.label,
      },
      "@" + node.attrs.label,
    ];
  },
  renderText({ node }: any) {
    return wireReference(node.attrs);
  },
});

function promptDocument(node, candidates) {
  const attached = new Set();
  const lookup = new Map<any, any>(
    candidates.map((item) => [item.kind + "/" + item.id, item.name]),
  );
  const chip = (kind, id, fallback?: string) => {
    if (kind !== "variable") attached.add(kind + "/" + id);
    return {
      type: "workflowReference",
      attrs: { kind, id, label: lookup.get(kind + "/" + id) || fallback || id },
    };
  };
  const paragraphs = node.prompt.split("\n").map((line) => {
    const content: any[] = [];
    let offset = 0;
    for (const match of line.matchAll(referencePattern)) {
      const [literal, variable, label, kind, rawId] = match;
      let id = variable;
      if (!variable) {
        try {
          id = decodeURIComponent(rawId);
        } catch {
          continue;
        }
        if (!isReference(kind, id)) continue;
      }
      if (match.index > offset)
        content.push({ type: "text", text: line.slice(offset, match.index) });
      content.push(chip(variable ? "variable" : kind, id, label));
      offset = match.index + literal.length;
    }
    if (offset < line.length) content.push({ type: "text", text: line.slice(offset) });
    return { type: "paragraph", content };
  });
  // Older definitions only store binding arrays. Let those bindings appear as
  // editable chips when the editor opens, without writing until the user edits.
  for (const [kind, key] of Object.entries(resourceKeys)) {
    for (const id of node[key]) {
      if (attached.has(kind + "/" + id)) continue;
      const content = paragraphs.at(-1).content;
      if (content.length) content.push({ type: "text", text: " " });
      content.push(chip(kind, id));
    }
  }
  return { type: "doc", content: paragraphs };
}

function readPrompt(editor) {
  const bindings: Record<string, Set<string>> = Object.fromEntries(
    Object.values(resourceKeys).map((key) => [key, new Set()]),
  );
  editor.state.doc.descendants((item) => {
    const key = item.type.name === InlineReference.name && resourceKeys[item.attrs.kind];
    if (key && isReference(item.attrs.kind, item.attrs.id)) bindings[key].add(item.attrs.id);
  });
  return {
    prompt: editor.getText({ blockSeparator: "\n" }),
    ...Object.fromEntries(Object.entries(bindings).map(([key, ids]) => [key, [...ids]])),
  };
}

function samePrompt(a, b) {
  return (
    a?.prompt === b.prompt &&
    Object.values(resourceKeys).every((key) => JSON.stringify(a[key]) === JSON.stringify(b[key]))
  );
}

export function PromptEditor({ node, workflow, library, resources, onChange }: any) {
  const inputId = useId();
  const menuId = useId();
  const field = useRef<any>(null);
  const latest = useRef<any>(null);
  const emitted = useRef<any>(null);
  const current = useRef<any>(null);
  const active = useRef(0);
  const [popup, setPopup] = useState<any>(null);
  const [index, setIndex] = useState(0);
  const label =
    node.kind === "ask"
      ? t("向用户提问", "Question to ask")
      : node.kind === "review"
        ? t("审查标准", "Review criteria")
        : node.kind === "workflow"
          ? t("传入子工作流的内容", "Sub-workflow input")
          : t("节点指令", "Node instructions");
  const hint =
    node.kind === "ask"
      ? t(
          "填写对话里显示的问题，输入 @ 引用变量",
          "Enter the question to show in the chat. Type @ to reference a variable.",
        )
      : node.kind === "workflow"
        ? t(
            "输入 @ 引用变量，留空时传入上一步输出",
            "Type @ to reference a variable. Leave this blank to pass through the previous output.",
          )
        : t(
            "编写指令，输入 @ 引用资源或变量",
            "Write instructions, or type @ to reference resources and variables.",
          );
  const candidates: any[] = [
    { id: "input", kind: "variable", name: t("工作流输入", "Workflow input") },
    { id: "previous", kind: "variable", name: t("上一个执行节点的输出", "Previous node output") },
    ...workflow.nodes
      .filter((item) => item.id !== node.id && item.outputKey)
      .map((item) => ({
        id: "outputs." + item.outputKey,
        kind: "variable",
        name: item.name + " · " + item.outputKey,
      })),
    ...[
      ...new Set(
        [workflow, ...library].flatMap((item) =>
          item.nodes.flatMap((step) => (step.shareKey ? [step.shareKey] : [])),
        ),
      ),
    ].map((key) => ({
      id: "context." + key,
      kind: "variable",
      name: key + t(" · 共享上下文", " · Shared context"),
    })),
    ...resources.filter((item) => isReference(item.kind, item.id)),
  ];
  latest.current = { node, onChange, candidates, hint };

  function dismiss() {
    current.current = null;
    setPopup(null);
  }
  function pick(item) {
    if (!item) return;
    current.current?.command({ id: item.id, kind: item.kind, label: item.name });
    dismiss();
  }
  function publish(props) {
    if (!props.editor.isFocused) return;
    current.current = props;
    active.current = 0;
    setIndex(0);
    setPopup(props);
  }

  const editor = useEditor({
    shouldRerenderOnTransaction: false,
    content: promptDocument(node, candidates),
    extensions: [
      grammar,
      InlineReference,
      Placeholder.configure({ placeholder: () => latest.current.hint }),
      Extension.create({
        name: "workflowReferences",
        addProseMirrorPlugins() {
          return [
            Suggestion({
              editor: this.editor,
              char: "@",
              allowedPrefixes: null,
              allow: ({ state, range }: any) => {
                const prefix = state.doc.resolve(range.from);
                return (
                  prefix.parentOffset === 0 ||
                  !/[a-z0-9_@.]/i.test(
                    prefix.parent.textBetween(prefix.parentOffset - 1, prefix.parentOffset),
                  )
                );
              },
              items: ({ query }: any) => {
                const text = query.toLocaleLowerCase();
                return latest.current.candidates
                  .filter((item) =>
                    (item.name + " " + item.id + " " + labelFor(item.kind))
                      .toLocaleLowerCase()
                      .includes(text),
                  )
                  .slice(0, 80);
              },
              command: ({ editor, range, props }: any) =>
                editor
                  .chain()
                  .focus()
                  .insertContentAt(range, [
                    { type: InlineReference.name, attrs: props },
                    { type: "text", text: " " },
                  ])
                  .run(),
              render: () => ({
                onStart: publish,
                onUpdate: publish,
                onExit: dismiss,
                onKeyDown: ({ event, view }: any) => {
                  if (event.isComposing || event.keyCode === 229) return false;
                  if (event.key === "Escape" && current.current) {
                    exitSuggestion(view);
                    dismiss();
                    return true;
                  }
                  const items = current.current?.items;
                  if (!items?.length) return false;
                  if (event.key === "Enter") {
                    pick(items[active.current]);
                    return true;
                  }
                  if (!["ArrowDown", "ArrowUp"].includes(event.key)) return false;
                  active.current =
                    (active.current + (event.key === "ArrowDown" ? 1 : items.length - 1)) %
                    items.length;
                  setIndex(active.current);
                  return true;
                },
              }),
            }),
          ];
        },
      }),
    ],
    editorProps: {
      attributes: {
        id: inputId,
        class: "workflow-prompt",
        role: "textbox",
        "aria-multiline": "true",
        "aria-labelledby": inputId + "-label",
        "aria-autocomplete": "list",
      },
    },
    onUpdate({ editor }: any) {
      emitted.current = readPrompt(editor);
      latest.current.onChange(emitted.current);
    },
    onBlur({ editor, event }: any) {
      if (!field.current?.contains(event.relatedTarget)) {
        exitSuggestion(editor.view);
        dismiss();
      }
    },
  });
  useEffect(() => {
    if (!editor) return;
    if (!emitted.current) {
      emitted.current = latest.current.node;
      return;
    }
    if (samePrompt(emitted.current, latest.current.node)) return;
    const saved = latest.current.node;
    emitted.current = saved;
    editor.commands.setContent(promptDocument(saved, latest.current.candidates), {
      emitUpdate: false,
    });
  }, [editor, node.prompt, node.skillIds, node.mcpIds, node.knowledgeIds]);

  useEffect(() => {
    if (!editor) return;
    const dom = editor.view.dom;
    if (popup) {
      dom.setAttribute("aria-controls", menuId);
      if (popup.items.length) dom.setAttribute("aria-activedescendant", menuId + "-" + index);
      else dom.removeAttribute("aria-activedescendant");
    } else {
      dom.removeAttribute("aria-controls");
      dom.removeAttribute("aria-activedescendant");
    }
  }, [editor, popup, index, menuId]);

  return (
    <div className="field" ref={field}>
      <label id={inputId + "-label"} onClick={() => editor?.commands.focus()}>
        {label}
      </label>
      <EditorContent editor={editor} className="node-composer" />
      {popup && (
        <ReferenceMenu popup={popup} index={index} menuId={menuId} pick={pick} editor={editor} />
      )}
    </div>
  );
}

function ReferenceMenu({ popup, index, menuId, pick, editor }: any) {
  const menu = useRef<any>(null);
  const [position, setPosition] = useState<any>(null);
  useEffect(() => {
    const place = (event?: MouseEvent) => {
      if (event?.target === menu.current) return;
      const rect = popup.clientRect?.();
      if (!rect || rect.bottom < 0 || rect.top > innerHeight) {
        setPosition(null);
        return;
      }
      const editorWidth = editor.view.dom.getBoundingClientRect().width;
      const width = Math.min(Math.max(225, editorWidth), innerWidth - 20);
      const below = innerHeight - rect.bottom - 12;
      const above = rect.top - 12;
      const flip = below < 150 && above > below;
      setPosition({
        width,
        left: Math.max(10, Math.min(rect.left, innerWidth - width - 10)),
        maxHeight: Math.min(245, Math.max(45, flip ? above : below)),
        ...(flip ? { bottom: innerHeight - rect.top + 5 } : { top: rect.bottom + 5 }),
      });
    };
    place();
    window.addEventListener("scroll", place, true);
    window.addEventListener("resize", place);
    return () => {
      window.removeEventListener("scroll", place, true);
      window.removeEventListener("resize", place);
    };
  }, [popup, editor]);
  useEffect(() => {
    const list = menu.current;
    const selected = list?.children[index];
    if (selected && selected.offsetTop < list.scrollTop) list.scrollTop = selected.offsetTop;
    else if (
      selected &&
      selected.offsetTop + selected.offsetHeight > list.scrollTop + list.clientHeight
    )
      list.scrollTop = selected.offsetTop + selected.offsetHeight - list.clientHeight;
  }, [index, position]);
  if (!position) return null;
  return createPortal(
    <div
      ref={menu}
      id={menuId}
      role="listbox"
      aria-label={t("可引用的资源和变量", "Resources and variables")}
      className="reference-menu"
      style={position}
    >
      {popup.items.length ? (
        popup.items.map((item, indexOfItem) => {
          const Icon = icons[item.kind];
          return (
            <Button
              key={item.kind + item.id}
              type="button"
              id={menuId + "-" + indexOfItem}
              role="option"
              tabIndex={-1}
              aria-selected={indexOfItem === index}
              className="reference-option"
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => pick(item)}
            >
              <Icon size={15} aria-hidden="true" />
              <span>{item.name}</span>
              <small>{labelFor(item.kind)}</small>
            </Button>
          );
        })
      ) : (
        <p role="status">{t("没有匹配的引用", "No matching references")}</p>
      )}
    </div>,
    document.getElementById("root"),
  );
}
