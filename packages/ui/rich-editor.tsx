import { uiText, useUiLocale } from "./locale.ts";
import { Button as UiButton } from "./index";
import {
  forwardRef,
  type ReactNode,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import {
  Monitor,
  ChevronDown,
  BookOpen,
  FileCode2,
  FileImage,
  FileText,
  ListTodo,
  FolderClosed,
  MessageSquare,
  Paperclip,
  ScrollText,
  Sparkles,
  Terminal,
  UserRound,
  Workflow,
} from "lucide-react";
import { EditorContent, useEditor, type UseEditorOptions } from "@tiptap/react";
import { Extension } from "@tiptap/core";
import StarterKit from "@tiptap/starter-kit";
import { Markdown } from "@tiptap/markdown";
import Placeholder from "@tiptap/extension-placeholder";
import Mention from "@tiptap/extension-mention";
import { exitSuggestion, type SuggestionProps } from "@tiptap/suggestion";
import { PluginKey } from "@tiptap/pm/state";
import { escapeMentionAttribute, unescapeMentionAttribute } from "@lumo/protocol/message-text";
import {
  mentionGroup,
  mentionGroupLabel,
  mentionMatches,
  mentionPageSize,
  type MentionCandidate,
  type MentionSource,
} from "./mention-suggestions";
export type RichEditorHandle = {
  focus: () => void;
  insertText: (text: string) => void;
  insertMention: (id: string, label: string, position?: "end") => void;
  refreshReferences: () => void;
};
type MentionGroup = {
  id: string;
  label: string;
  items: MentionCandidate[];
  shown: number;
  source?: MentionSource;
  offset?: number;
  hasMore?: boolean;
  loading?: boolean;
  failed?: boolean;
};
type SuggestionRow = { id: string; group: MentionGroup; item?: MentionCandidate };
type SuggestionState = {
  groups: MentionGroup[];
  command: (attrs: { id: string; label: string }) => void;
  mode: "reference" | "command";
  search: { query: string; from: number };
};

const EscapedMention = Mention.extend({
  renderMarkdown(node, helpers, context) {
    const { id, label } = node.attrs || {};
    if (typeof id === "string" && typeof label === "string") {
      const encodedId = escapeMentionAttribute(id);
      const encodedLabel = escapeMentionAttribute(label);
      if (id !== encodedId || label !== encodedLabel)
        return `[@ id="${encodedId}" label="${encodedLabel}" escaped="true"]`;
    }
    return this.parent?.(node, helpers, context) || "";
  },
  parseMarkdown(token, helpers) {
    const { escaped, id, label } = token.attributes || {};
    if (escaped === "true" && typeof id === "string" && typeof label === "string")
      return helpers.createNode("mention", {
        id: unescapeMentionAttribute(id),
        label: unescapeMentionAttribute(label),
      });
    return this.parent?.(token, helpers) || [];
  },
});

function suggestionRows(groups: MentionGroup[]): SuggestionRow[] {
  return groups.flatMap((group) => [
    ...group.items.slice(0, group.shown).map((item) => ({ id: item.id, item, group })),
    ...(group.hasMore || group.shown < group.items.length || group.failed
      ? [{ id: `more:${group.id}`, group }]
      : []),
  ]);
}
// Chat disables list nodes so Enter can send. Keep imported lists as text
// with their original markers and line breaks, including inline mentions.
const LiteralLists = Extension.create({
  name: "literalLists",
  markdownTokenName: "list",
  parseMarkdown(token, helpers) {
    const lines = (token.raw || "").replace(/\n+$/, "").split("\n");
    const content = lines.flatMap((line, index) => {
      const hasBreak = index < lines.length - 1;
      // Tiptap serializes hard breaks as two spaces followed by a newline.
      const text = hasBreak ? line.replace(/ {2,}$/, "") : line;
      const tokens = helpers.tokenizeInline?.(text) ?? [{ type: "text", text }];
      return [...helpers.parseInline(tokens), ...(hasBreak ? [{ type: "hardBreak" }] : [])];
    });
    return helpers.createNode("paragraph", undefined, content);
  },
});
function placeSuggestions(
  popup: HTMLDivElement,
  anchor: { left: number; top: number; bottom: number },
  preferAbove: boolean,
) {
  const margin = 12;
  const gap = 6;
  const preferredHeight = 220;
  const spaceAbove = Math.max(0, anchor.top - gap - margin);
  const spaceBelow = Math.max(0, window.innerHeight - anchor.bottom - gap - margin);
  const above =
    (preferAbove || spaceBelow < preferredHeight) &&
    (spaceAbove >= preferredHeight || spaceAbove > spaceBelow);
  popup.style.maxHeight = Math.min(386, above ? spaceAbove : spaceBelow) + "px";
  const rightLimit = window.innerWidth - popup.offsetWidth - margin;
  popup.style.left = Math.max(margin, Math.min(anchor.left, rightLimit)) + "px";
  popup.style.top =
    (above ? anchor.top - gap : Math.min(window.innerHeight - margin, anchor.bottom + gap)) + "px";
  popup.style.transform = above ? "translateY(-100%)" : "none";
}
export const RichEditor = forwardRef<
  RichEditorHandle,
  {
    value: string;
    label?: string;
    autoFocus?: boolean;
    disabled?: boolean;
    submitOnEnter?: boolean | "modifier";
    formatting?: boolean;
    onChange: (value: string, mentionIds: string[]) => void;
    onSubmit: () => void;
    onFiles?: (files: File[]) => void;
    placeholder: string;
    members?: MentionCandidate[];
    scope?: unknown;
    renderMember?: (member: MentionCandidate) => ReactNode;
    fileActionsOnly?: boolean;
    escapeMentions?: boolean;
    mentionSources?: MentionSource[];
    commands?: { id: string; name: string; description?: string }[];
    resources?: MentionCandidate[];
    suggestionClassName?: string;
    preferSuggestionsAbove?: boolean;
    onAdd?: (kind: "file" | "skill" | "rule" | "knowledge") => void;
  }
>(
  (
    {
      value,
      label: inputLabel,
      autoFocus = false,
      disabled = false,
      submitOnEnter = true,
      formatting = false,
      onChange,
      onSubmit,
      onFiles,
      placeholder,
      members = [],
      scope,
      renderMember,
      fileActionsOnly = false,
      escapeMentions = false,
      mentionSources = [],
      commands = [],
      resources = [],
      suggestionClassName,
      preferSuggestionsAbove = false,
      onAdd,
    },
    ref,
  ) => {
    const locale = useUiLocale();
    const label = inputLabel ?? uiText("任务输入", "Task input");
    const handlers = useRef({
      onChange,
      onSubmit,
      submitOnEnter,
      onFiles,
      members,
      placeholder,
      mentionSources,
      commands,
      resources,
      onAdd,
      fileActionsOnly,
    });
    handlers.current = {
      resources,
      onChange,
      onSubmit,
      submitOnEnter,
      onFiles,
      members,
      placeholder,
      mentionSources,
      commands,
      onAdd,
      fileActionsOnly,
    };
    const popupRef = useRef<HTMLDivElement>(null);
    const [suggestion, setSuggestion] = useState<SuggestionState | null>(null);
    const [selected, setSelected] = useState(0);
    const suggestionRef = useRef<SuggestionState | null>(null);
    const referenceKey = useRef(new PluginKey("lumo-reference"));
    const commandKey = useRef(new PluginKey("lumo-command"));
    const searchTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
    const refreshReferences = useRef<() => void>(undefined);
    useEffect(() => {
      refreshReferences.current?.();
    }, [locale]);
    const resetSuggestions = () => {
      clearTimeout(searchTimer.current);
      refreshReferences.current = undefined;
      suggestionRef.current = null;
      setSuggestion(null);
    };
    const closeSuggestions = () => {
      resetSuggestions();
      const instance = editorRef.current;
      if (instance && !instance.isDestroyed) {
        exitSuggestion(instance.view, referenceKey.current);
        exitSuggestion(instance.view, commandKey.current);
      }
    };
    const positionSuggestions = () => {
      const instance = editorRef.current;
      const popup = popupRef.current;
      const active = suggestionRef.current;
      if (!active || !instance || instance.isDestroyed || !popup) return;
      // Use the trailing edge of @ even when the query wraps to the next line.
      const anchor =
        active.mode === "reference"
          ? instance.view.coordsAtPos(active.search.from + 1, -1)
          : instance.view.coordsAtPos(instance.state.selection.from);
      placeSuggestions(popup, anchor, preferSuggestionsAbove);
    };
    useEffect(() => {
      if (!suggestion) return;
      const reposition = (event: Event) => {
        if (event.target instanceof Element && event.target.closest("[data-editor-suggestions]"))
          return;
        positionSuggestions();
      };
      const escape = (event: KeyboardEvent) => {
        if (event.key !== "Escape" || event.isComposing || !suggestionRef.current) return;
        event.preventDefault();
        event.stopPropagation();
        closeSuggestions();
      };
      document.addEventListener("keydown", escape, true);
      window.addEventListener("resize", reposition);
      document.addEventListener("scroll", reposition, true);
      return () => {
        document.removeEventListener("keydown", escape, true);
        window.removeEventListener("resize", reposition);
        document.removeEventListener("scroll", reposition, true);
      };
    }, [!!suggestion, preferSuggestionsAbove]);
    useLayoutEffect(() => {
      const popup = popupRef.current;
      if (!suggestion || !popup) return;
      // The top layer also escapes a dialog's animated containing block.
      popup.showPopover?.();
      return () => popup.hidePopover?.();
    }, [!!suggestion]);
    useLayoutEffect(positionSuggestions);
    const selectedRef = useRef(0);
    const previousScope = useRef(scope);
    useEffect(() => {
      if (previousScope.current !== scope) {
        previousScope.current = scope;
        closeSuggestions();
        editorRef.current?.commands.blur();
      }
    }, [scope]);
    // The Markdown value is an outward snapshot, not an instruction to rebuild
    // the document on every keystroke (especially during IME composition).
    const emitted = useRef(value);
    const composing = useRef(false);
    const compositionStart = useRef(0);
    const compositionData = useRef("");
    const compositionTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
    const publishSuggestions = (state: SuggestionState, index: number) => {
      suggestionRef.current = state;
      selectedRef.current = index;
      setSelected(index);
      setSuggestion(state);
    };
    const replaceGroup = (state: SuggestionState, group: MentionGroup, selectedId?: string) => {
      const groups = state.groups.map((current) => (current.id === group.id ? group : current));
      const rows = suggestionRows(groups);
      const index = rows.findIndex((row) => row.id === selectedId);
      publishSuggestions(
        { ...state, groups },
        index >= 0 ? index : Math.min(selectedRef.current, Math.max(0, rows.length - 1)),
      );
    };
    const fetchGroup = async (search: SuggestionState["search"], group: MentionGroup) => {
      if (!group.source) return;
      const offset = group.offset || 0;
      let page: MentionCandidate[] = [];
      let failed = false;
      try {
        page = await group.source.search(search.query, offset, mentionPageSize + 1);
      } catch {
        failed = true;
      }
      const current = suggestionRef.current;
      if (current?.search !== search) return;
      const selectedId = suggestionRows(current.groups)[selectedRef.current]?.id;
      const batch = page.slice(0, mentionPageSize);
      const items = [
        ...new Map([...group.items, ...batch].map((item) => [item.id, item])).values(),
      ];
      replaceGroup(
        current,
        {
          ...group,
          items,
          offset: offset + batch.length,
          hasMore: page.length > mentionPageSize,
          loading: false,
          failed,
        },
        selectedId === `more:${group.id}` && batch.length ? batch[0].id : selectedId,
      );
    };
    const choose = (index: number) => {
      const state = suggestionRef.current;
      if (!state) return;
      const row = suggestionRows(state.groups)[index];
      if (!row) return;
      if (row.item) {
        state.command({ id: row.item.id, label: row.item.name });
        return;
      }
      const group = row.group;
      if (group.loading) return;
      if (group.source) {
        replaceGroup(state, { ...group, loading: true, failed: false, hasMore: true }, row.id);
        void fetchGroup(state.search, group);
      } else {
        replaceGroup(
          state,
          { ...group, shown: group.shown + mentionPageSize },
          group.items[group.shown]?.id,
        );
      }
    };
    const referenceItems = (query: string) => [
      ...[
        {
          id: "action:file",
          name: uiText("文件和图片", "Files and images"),
          kind: "action",
          description: uiText("添加本地文件", "Add local files"),
        },
        {
          id: "action:skill",
          name: "Skill",
          kind: "action",
          description: uiText("引用工作技能", "Reference a skill"),
        },
        {
          id: "action:rule",
          name: uiText("文件引导", "File guidance"),
          kind: "action",
          description: uiText("添加任务规则", "Add task rules"),
        },
        {
          id: "action:knowledge",
          name: uiText("知识库", "Knowledge"),
          kind: "action",
          description: uiText("引用知识文档", "Reference a knowledge document"),
        },
      ].filter(
        (item) =>
          handlers.current.onAdd &&
          (!handlers.current.fileActionsOnly || item.id === "action:file") &&
          (!query ||
            `${item.name} ${item.description}`.toLowerCase().includes(query.toLowerCase())),
      ),
      ...handlers.current.members.filter((item) =>
        item.name.toLocaleLowerCase().includes(query.toLocaleLowerCase()),
      ),
      ...handlers.current.resources.filter((item) => mentionMatches(item, query)),
    ];
    const suggestionRenderer = (mode: "reference" | "command") => () => {
      const update = (props: SuggestionProps<MentionCandidate>, refresh = false) => {
        if (!props.editor.isFocused || props.editor.view.dom.closest("[hidden]")) return;
        if (mode === "reference") refreshReferences.current = () => update(props, true);
        const previous = suggestionRef.current;
        const sameSearch =
          !refresh &&
          previous?.mode === mode &&
          previous.search.query === props.query &&
          previous.search.from === props.range.from;
        const search = sameSearch
          ? previous.search
          : { query: props.query, from: props.range.from };
        const selectedId = sameSearch
          ? suggestionRows(previous.groups)[selectedRef.current]?.id
          : undefined;
        const grouped = new Map<string, MentionGroup>();
        for (const item of refresh ? referenceItems(props.query) : props.items) {
          const label = mentionGroup(item);
          let group = grouped.get(label);
          if (!group) {
            const prior = sameSearch
              ? previous.groups.find((group) => group.id === label)
              : undefined;
            group = {
              id: label,
              label,
              items: [],
              shown: prior?.shown ?? (mode === "reference" ? mentionPageSize : Infinity),
            };
            grouped.set(label, group);
          }
          group.items.push(item);
        }
        const remote: MentionGroup[] = sameSearch
          ? previous.groups.filter((group) => group.source)
          : mode === "reference"
            ? handlers.current.mentionSources.map((source) => ({
                id: source.id,
                label: source.label,
                source,
                items: [],
                shown: Infinity,
                loading: true,
              }))
            : [];
        const groups = [...grouped.values(), ...remote];
        const state = {
          groups,
          command: props.command,
          search,
          mode,
        };
        publishSuggestions(
          state,
          Math.max(
            0,
            suggestionRows(groups).findIndex((row) => row.id === selectedId),
          ),
        );
        if (!sameSearch) {
          clearTimeout(searchTimer.current);
          if (popupRef.current) popupRef.current.scrollTop = 0;
          if (remote.length)
            searchTimer.current = setTimeout(
              () => {
                if (suggestionRef.current?.search === search) {
                  for (const group of remote) void fetchGroup(search, group);
                }
              },
              search.query ? 120 : 0,
            );
        }
      };
      return {
        onStart: update,
        onUpdate: update,
        onExit: resetSuggestions,
        onKeyDown: ({ event }: import("@tiptap/suggestion").SuggestionKeyDownProps) => {
          if (event.isComposing || event.keyCode === 229) return false;
          if (event.key === "Escape") {
            closeSuggestions();
            return true;
          }
          if (["ArrowDown", "ArrowUp"].includes(event.key)) {
            const count = suggestionRows(suggestionRef.current?.groups || []).length || 1;
            selectedRef.current =
              (selectedRef.current + (event.key === "ArrowDown" ? 1 : count - 1)) % count;
            setSelected(selectedRef.current);
            return true;
          }
          if (event.key === "Enter" || event.key === "Tab") {
            choose(selectedRef.current);
            return true;
          }
          return false;
        },
      };
    };
    useEffect(() => {
      popupRef.current
        ?.querySelector('[aria-selected="true"]')
        ?.scrollIntoView({ block: "nearest" });
    }, [selected]);
    useEffect(() => () => clearTimeout(searchTimer.current), []);
    const editorRef = useRef<ReturnType<typeof useEditor>>(null);
    // Keep ProseMirror options stable when React receives each edited draft.
    // Event handlers use refs for current props.
    const [initialOptions] = useState<UseEditorOptions>(() => ({
      shouldRerenderOnTransaction: false,
      enableInputRules: formatting,
      extensions: [
        StarterKit.configure({
          // Chat composers with Enter-to-send keep their list prefixes as text.
          ...(!formatting && { bulletList: false, orderedList: false, listItem: false }),
          link: { openOnClick: false, autolink: false, linkOnPaste: false },
          heading: { levels: [2, 3] },
        }),
        Markdown,
        ...(!formatting ? [LiteralLists] : []),
        Placeholder.configure({
          placeholder: () => handlers.current.placeholder,
        }),
        (escapeMentions ? EscapedMention : Mention).configure({
          HTMLAttributes: { class: "member-mention" },
          suggestions: [
            {
              char: "@",
              pluginKey: referenceKey.current,
              allow: () => {
                const { onAdd, members, resources, mentionSources } = handlers.current;
                return !!(onAdd || members.length || resources.length || mentionSources.length);
              },
              items: ({ query }) => referenceItems(query),
              command: ({ editor, range, props }) => {
                if (props.id?.startsWith("action:")) {
                  editor.chain().focus().deleteRange(range).run();
                  handlers.current.onAdd?.(
                    props.id.slice(7) as "file" | "skill" | "rule" | "knowledge",
                  );
                } else
                  editor
                    .chain()
                    .focus()
                    .insertContentAt(range, [
                      { type: "mention", attrs: props },
                      { type: "text", text: " " },
                    ])
                    .run();
              },
              render: suggestionRenderer("reference"),
            },
            {
              char: "/",
              pluginKey: commandKey.current,
              startOfLine: false,
              allow: () =>
                !!(handlers.current.commands.length || handlers.current.resources.length),
              items: ({ query }) =>
                [
                  ...handlers.current.commands,
                  ...handlers.current.resources.filter(
                    (resource) => resource.kind !== "workflow" && resource.kind !== "lumo",
                  ),
                ].filter((c) =>
                  `${c.name} ${c.description || ""}`.toLowerCase().includes(query.toLowerCase()),
                ),
              command: ({ editor, range, props }) => {
                if (props.id?.startsWith("resource:")) {
                  editor
                    .chain()
                    .focus()
                    .insertContentAt(range, [
                      { type: "mention", attrs: props },
                      { type: "text", text: " " },
                    ])
                    .run();
                  return;
                }
                editor.chain().focus().deleteRange(range).insertContent(`/${props.label} `).run();
              },
              render: suggestionRenderer("command"),
            },
          ],
        }),
      ],
      content: value,
      contentType: "markdown",
      onBlur: () => {
        closeSuggestions();
      },
      onUpdate: ({ editor }) => {
        if (composing.current) return;
        const ids = new Set<string>();
        editor.state.doc.descendants((node) => {
          if (node.type.name === "mention" && node.attrs.id) ids.add(node.attrs.id);
        });
        emitted.current = editor.isEmpty ? "" : editor.getMarkdown();
        handlers.current.onChange(emitted.current, [...ids]);
      },
      editorProps: {
        handleDOMEvents: {
          compositionstart: (view) => {
            clearTimeout(compositionTimer.current);
            compositionStart.current = view.state.selection.from;
            compositionData.current = "";
            composing.current = true;
            return false;
          },
          compositionupdate: (_view, event) => {
            compositionData.current = (event as CompositionEvent).data || "";
            return false;
          },
          compositionend: (view, event) => {
            if (!composing.current) return false;
            // WebKit may deliver its final DOM mutation after compositionend.
            // Keep parent snapshots out of the editor until that mutation settles.
            const committed = (event as CompositionEvent).data || compositionData.current;
            compositionTimer.current = setTimeout(() => {
              if (view.isDestroyed || !composing.current) return;
              const end = view.state.selection.from,
                start = Math.min(compositionStart.current, end);
              if (committed && /^[A-Za-z0-9._-]+$/.test(committed) && end > start) {
                const actual = view.state.doc.textBetween(start, end, "", "");
                if (
                  actual !== committed &&
                  actual.replace(/[ \u00a0\u2000-\u200b]/g, "") === committed
                ) {
                  view.dispatch(view.state.tr.insertText(committed, start, end));
                }
              }
              composing.current = false;
              const instance = editorRef.current;
              if (instance) {
                const ids = new Set<string>();
                view.state.doc.descendants((node) => {
                  if (node.type.name === "mention" && node.attrs.id) ids.add(node.attrs.id);
                });
                emitted.current = instance.isEmpty ? "" : instance.getMarkdown();
                handlers.current.onChange(emitted.current, [...ids]);
              }
            }, 0);
            return false;
          },
        },
        handleKeyDown: (view, event) => {
          if (suggestionRef.current) return false;
          if (event.key === "Escape" && !event.isComposing) {
            const dialog = view.dom.closest("dialog");
            if (dialog) {
              // ProseMirror consumes Escape before the native dialog default.
              event.preventDefault();
              if (dialog.dispatchEvent(new Event("cancel", { cancelable: true }))) dialog.close();
              return true;
            }
          }
          const submit = handlers.current.submitOnEnter;
          const modifier = event.metaKey || event.ctrlKey;
          if (
            submit &&
            (submit !== "modifier" || modifier) &&
            event.key === "Enter" &&
            !event.shiftKey &&
            !event.isComposing &&
            event.keyCode !== 229
          ) {
            if (!modifier) {
              const { $from } = view.state.selection;
              for (let d = $from.depth; d > 0; d--)
                if (["codeBlock", "listItem"].includes($from.node(d).type.name)) return false;
            }
            event.preventDefault();
            handlers.current.onSubmit();
            return true;
          }
          return false;
        },
        handlePaste: (_view, event) => {
          const { onFiles } = handlers.current;
          if (!onFiles) return false;
          const files = [...(event.clipboardData?.files || [])];
          if (!files.length) return false;
          event.preventDefault();
          onFiles(files);
          return true;
        },
        handleDrop: (_view, event) => {
          const { onFiles } = handlers.current;
          if (!onFiles) return false;
          const files = [...(event.dataTransfer?.files || [])];
          if (!files.length) return false;
          event.preventDefault();
          onFiles(files);
          return true;
        },
      },
    }));
    const editorProps = useMemo(
      () => ({
        ...initialOptions.editorProps,
        attributes: {
          role: "textbox",
          "aria-label": label,
          "aria-multiline": "true",
          spellcheck: "false",
        },
      }),
      [initialOptions, label],
    );
    const editor = useEditor({
      ...initialOptions,
      editable: !disabled,
      autofocus: autoFocus ? "end" : false,
      editorProps,
    });
    editorRef.current = editor;
    useEffect(() => {
      editor?.setEditable(!disabled, false);
      if (disabled) closeSuggestions();
    }, [editor, disabled]);
    useEffect(() => () => clearTimeout(compositionTimer.current), []);
    useLayoutEffect(() => {
      if (editor && value !== emitted.current) {
        // An external draft replaces the previous composition; a late IME
        // completion must not overwrite the newly restored value.
        clearTimeout(compositionTimer.current);
        composing.current = false;
        emitted.current = value;
        editor.commands.setContent(value, {
          contentType: "markdown",
          emitUpdate: false,
        });
      }
    }, [editor, value]);
    useEffect(() => {
      editor?.view.dispatch(editor.state.tr);
    }, [editor, placeholder]);
    useImperativeHandle(
      ref,
      () => ({
        focus: () => {
          editor?.commands.focus();
        },
        insertText: (text) => {
          if (!editor || !editor.isEditable) return;
          editor.view.focus();
          editor.view.dispatch(editor.state.tr.insertText(text));
        },
        refreshReferences: () => refreshReferences.current?.(),
        insertMention: (id, label, position) => {
          if (!editor?.isEditable) return;
          editor
            .chain()
            .focus(position)
            .command(({ tr, commands }) => {
              const { $from } = tr.selection;
              const before = $from.parent.textBetween(0, $from.parentOffset, undefined, "\ufffc");
              return commands.insertContent([
                ...(position === "end" && /\S$/.test(before) ? [{ type: "text", text: " " }] : []),
                { type: "mention", attrs: { id, label } },
                { type: "text", text: " " },
              ]);
            })
            .run();
        },
      }),
      [editor],
    );
    const rows = suggestion ? suggestionRows(suggestion.groups) : [];
    return (
      <>
        <EditorContent editor={editor} className="rich-editor" />
        {suggestion &&
          createPortal(
            <div
              ref={popupRef}
              className={
                suggestionClassName ? "mention-popup " + suggestionClassName : "mention-popup"
              }
              popover="manual"
              data-editor-suggestions="true"
              role="listbox"
              aria-label={uiText("引用与命令建议", "Reference and command suggestions")}
              style={{
                pointerEvents: "auto",
                position: "fixed",
                inset: "auto",
                margin: 0,
                boxSizing: "border-box",
                width: "max-content",
                minWidth: "min(240px, calc(100vw - 24px))",
                maxWidth: "min(520px, calc(100vw - 24px))",
              }}
            >
              {rows.length ? (
                rows.map(({ id, item: r, group }, i) => {
                  const heading = i === 0 || rows[i - 1].group.id !== group.id;
                  const groupLabel = group.source ? group.label : mentionGroupLabel(group.label);
                  if (!r)
                    return (
                      <div key={id} role="presentation">
                        {heading && <div className="suggestion-group">{groupLabel}</div>}
                        <UiButton
                          type="button"
                          role="option"
                          aria-selected={selected === i}
                          aria-disabled={group.loading}
                          aria-label={
                            group.failed
                              ? uiText(`重新加载${groupLabel}`, `Reload ${groupLabel}`)
                              : uiText(`加载更多${groupLabel}`, `Load more from ${groupLabel}`)
                          }
                          className={`suggestion-more${selected === i ? " active" : ""}`}
                          onMouseDown={(e) => e.preventDefault()}
                          onClick={() => choose(i)}
                        >
                          <ChevronDown size={14} aria-hidden="true" />
                          {group.loading
                            ? uiText("正在加载…", "Loading…")
                            : group.failed
                              ? uiText("重新加载", "Reload")
                              : uiText("加载更多", "Load more")}
                        </UiButton>
                      </div>
                    );
                  const Icon =
                    r.kind === "team-task"
                      ? ListTodo
                      : r.kind === "team-file"
                        ? Paperclip
                        : r.kind === "team-agent"
                          ? Sparkles
                          : r.kind === "session" || r.kind === "team-message"
                            ? MessageSquare
                            : r.kind === "workflow"
                              ? Workflow
                              : r.kind === "device"
                                ? Monitor
                                : r.kind === "requirement" || r.kind === "plugin-reference"
                                  ? FileText
                                  : r.kind === "knowledge" || r.kind === "lumo"
                                    ? BookOpen
                                    : r.kind === "skill"
                                      ? Sparkles
                                      : r.kind === "rule"
                                        ? ScrollText
                                        : r.id === "action:file"
                                          ? Paperclip
                                          : r.id === "action:skill"
                                            ? Sparkles
                                            : r.id === "action:rule"
                                              ? ScrollText
                                              : r.id === "action:knowledge"
                                                ? BookOpen
                                                : r.id.startsWith("command:")
                                                  ? Terminal
                                                  : r.id.startsWith("directory:")
                                                    ? FolderClosed
                                                    : r.id.startsWith("file:")
                                                      ? /\.(png|jpe?g|gif|webp|svg|avif)$/i.test(
                                                          r.name,
                                                        )
                                                        ? FileImage
                                                        : /\.(tsx?|jsx?|html|css|json|rs|py|sh|toml)$/i.test(
                                                              r.name,
                                                            )
                                                          ? FileCode2
                                                          : FileText
                                                      : UserRound;
                  return (
                    <div key={r.id} role="presentation">
                      {heading && <div className="suggestion-group">{groupLabel}</div>}
                      <UiButton
                        type="button"
                        role="option"
                        aria-selected={selected === i}
                        className={selected === i ? "active" : ""}
                        onMouseDown={(e) => e.preventDefault()}
                        onClick={() => choose(i)}
                      >
                        <span className="suggestion-icon">
                          {group.id === "成员" && renderMember ? (
                            renderMember(r)
                          ) : (
                            <Icon size={17} strokeWidth={1.65} />
                          )}
                        </span>
                        <span className="suggestion-label">
                          {r.name}
                          {r.description && (
                            <small className="suggestion-description">{r.description}</small>
                          )}
                        </span>
                      </UiButton>
                    </div>
                  );
                })
              ) : (
                <div className="popover-empty">
                  {suggestion.mode === "command"
                    ? uiText("没有匹配的命令、技能或规则", "No matching commands, skills, or rules")
                    : suggestion.groups.some((group) => group.loading)
                      ? uiText("正在查找引用…", "Searching references…")
                      : uiText("没有匹配的引用", "No matching references")}
                </div>
              )}
            </div>,
            editor?.view.dom.closest("dialog") || document.body,
          )}
      </>
    );
  },
);
