import { Button as UiButton } from "@lumo/ui";
import {
  forwardRef,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import {
  Monitor,
  BookOpen,
  FileCode2,
  FileImage,
  FileText,
  FolderClosed,
  Paperclip,
  ScrollText,
  Sparkles,
  Terminal,
  UserRound,
} from "lucide-react";
import { EditorContent, useEditor } from "@tiptap/react";
import StarterKit from "@tiptap/starter-kit";
import { Markdown } from "@tiptap/markdown";
import Placeholder from "@tiptap/extension-placeholder";
import Mention from "@tiptap/extension-mention";
import { exitSuggestion, type SuggestionProps } from "@tiptap/suggestion";
import { PluginKey } from "@tiptap/pm/state";
import type { AgentCommand } from "../lib/commands";
import type { Role } from "../lib/types";
import { Avatar } from "./Avatar";
import { useScopeDismiss } from "../lib/overlay-scope";
export type RichEditorHandle = { focus: () => void; insertMention: (id: string, label: string) => void };
export type MentionCandidate = {
  id: string;
  name: string;
  kind?: string;
  color?: string;
  description?: string;
  avatar?: string;
};
type SuggestionState = {
  items: MentionCandidate[];
  command: (attrs: { id: string; label: string }) => void;
  left: number;
  top: number;
  width: number;
  maxHeight: number;
  above: boolean;
  mode: "reference" | "command";
};
function suggestionLayout(caret: {left: number; top: number; bottom: number}, menuWidth = 240) {
  const margin = 12;
  const gap = 6;
  const width = Math.min(menuWidth, window.innerWidth - margin * 2);
  const spaceAbove = Math.max(0, caret.top - gap - margin);
  const spaceBelow = Math.max(0, window.innerHeight - caret.bottom - gap - margin);
  const above = spaceBelow < 220 && spaceAbove > spaceBelow;
  return {
    left: Math.min(Math.max(margin, caret.left), window.innerWidth - width - margin),
    top: above ? Math.max(margin, caret.top - gap) : Math.min(window.innerHeight - margin, caret.bottom + gap),
    width,
    maxHeight: Math.min(386, above ? spaceAbove : spaceBelow),
    above,
  };
}
export const RichEditor = forwardRef<
  RichEditorHandle,
  {
    value: string;
    label?: string;
    autoFocus?: boolean;
    submitOnEnter?: boolean;
    onChange: (value: string, mentionIds: string[]) => void;
    onSubmit: () => void;
    onFiles?: (files: File[]) => void;
    placeholder: string;
    members?: Role[];
    findFiles?: (query: string) => Promise<MentionCandidate[]>;
    commands?: AgentCommand[];
    resources?: MentionCandidate[];
    onAdd?: (kind: "file" | "skill" | "rule" | "knowledge") => void;
  }
>(
  (
    {
      value,
      label = "任务输入",
      autoFocus = false,
      submitOnEnter = true,
      onChange,
      onSubmit,
      onFiles,
      placeholder,
      members = [],
      findFiles,
      commands = [],
      resources = [],
      onAdd,
    },
    ref,
  ) => {
    const handlers = useRef({
      onChange,
      onSubmit,
      submitOnEnter,
      onFiles,
      members,
      placeholder,
      findFiles,
      commands,
      resources,
      onAdd,
    });
    handlers.current = {
      resources,
      onChange,
      onSubmit,
      submitOnEnter,
      onFiles,
      members,
      placeholder,
      findFiles,
      commands,
      onAdd,
    };
    const popupRef = useRef<HTMLDivElement>(null);
    const [suggestion, setSuggestion] = useState<SuggestionState | null>(null);
    const [selected, setSelected] = useState(0);
    const suggestionRef = useRef<SuggestionState | null>(null);
    const referenceKey = useRef(new PluginKey("lumo-reference"));
    const commandKey = useRef(new PluginKey("lumo-command"));
    const closeSuggestions = () => {
      suggestionRef.current = null;
      setSuggestion(null);
      const instance = editorRef.current;
      if (instance && !instance.isDestroyed) {
        exitSuggestion(instance.view, referenceKey.current);
        exitSuggestion(instance.view, commandKey.current);
      }
    };
    useEffect(() => {
      if (!suggestion) return;
      const reposition = (event: Event) => {
        if (event.target instanceof Element && event.target.closest("[data-editor-suggestions]")) return;
        const instance = editorRef.current;
        if (instance) setSuggestion(current => current ? {...current, ...suggestionLayout(instance.view.coordsAtPos(instance.state.selection.from), popupRef.current?.offsetWidth)} : null);
      };
      const escape = (event: KeyboardEvent) => {
        if (event.key !== "Escape" || event.isComposing) return;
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
    }, [!!suggestion]);
    useLayoutEffect(() => {
      const instance = editorRef.current;
      if (!suggestion || !instance || !popupRef.current) return;
      const layout = suggestionLayout(instance.view.coordsAtPos(instance.state.selection.from), popupRef.current.offsetWidth);
      setSuggestion(current => current ? {...current, ...layout} : null);
    }, [suggestion?.items]);
    const selectedRef = useRef(0);
    useScopeDismiss(() => {
      closeSuggestions();
      editorRef.current?.commands.blur();
    });
    // The Markdown value is an outward snapshot, not an instruction to rebuild
    // the document on every keystroke (especially during IME composition).
    const emitted = useRef(value);
    const composing = useRef(false);
    const compositionStart=useRef(0);
    const compositionData=useRef('');
    const compositionTimer=useRef<ReturnType<typeof setTimeout>|undefined>(undefined);
    const choose = (index: number) => {
      const state = suggestionRef.current;
      const item = state?.items[index];
      if (item) state!.command({ id: item.id, label: item.name });
    };
    const suggestionRenderer = (mode: "reference" | "command") => () => {
      const update = (props: SuggestionProps<MentionCandidate>) => {
        if (!props.editor.isFocused || props.editor.view.dom.closest('[hidden]')) return;
        const state = {
          items: props.items,
          command: props.command,
          ...suggestionLayout(props.clientRect?.() || props.editor.view.coordsAtPos(props.range.to), popupRef.current?.offsetWidth),
          mode,
        };
        suggestionRef.current = state;
        selectedRef.current = 0;
        setSelected(0);
        setSuggestion(state);
      };
      return {
        onStart: update,
        onUpdate: update,
        onExit: () => {
          suggestionRef.current = null;
          setSuggestion(null);
        },
        onKeyDown: ({
          event,
        }: import("@tiptap/suggestion").SuggestionKeyDownProps) => {
          if (event.isComposing || event.keyCode === 229) return false;
          if (event.key === "Escape") {
            closeSuggestions();
            return true;
          }
          if (["ArrowDown", "ArrowUp"].includes(event.key)) {
            const n = suggestionRef.current?.items.length || 1;
            selectedRef.current =
              (selectedRef.current + (event.key === "ArrowDown" ? 1 : n - 1)) %
              n;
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
      document
        .querySelector('.mention-popup [aria-selected="true"]')
        ?.scrollIntoView({ block: "nearest" });
    }, [selected]);
    const editorRef=useRef<ReturnType<typeof useEditor>>(null);
    const editor = useEditor({
      shouldRerenderOnTransaction: false,
      autofocus: autoFocus ? "end" : false,
      enableInputRules: false,
      extensions: [
        StarterKit.configure({
          link: { openOnClick: false, autolink: false, linkOnPaste: false },
          heading: { levels: [2, 3] },
        }),
        Markdown,
        Placeholder.configure({
          placeholder: () => handlers.current.placeholder,
        }),
        Mention.configure({
          HTMLAttributes: { class: "member-mention" },
          suggestions: [
            {
              char: "@",
              pluginKey: referenceKey.current,
              allow: () => {
                const { onAdd, members, resources, findFiles } = handlers.current;
                return !!(onAdd || members.length || resources.length || findFiles);
              },
              items: async ({ query }) => [
                ...[
                  {
                    id: "action:file",
                    name: "文件和图片",
                    kind: "action",
                    description: "添加本地文件",
                  },
                  {
                    id: "action:skill",
                    name: "Skill",
                    kind: "action",
                    description: "引用工作技能",
                  },
                  {
                    id: "action:rule",
                    name: "文件引导",
                    kind: "action",
                    description: "添加任务规则",
                  },
                  {
                    id: "action:knowledge",
                    name: "知识库",
                    kind: "action",
                    description: "引用知识文档",
                  },
                ].filter(
                  (item) =>
                    handlers.current.onAdd &&
                    (!query ||
                      `${item.name} ${item.description}`
                        .toLowerCase()
                        .includes(query.toLowerCase())),
                ),
                ...handlers.current.members.filter((r) =>
                  r.name
                    .toLocaleLowerCase()
                    .includes(query.toLocaleLowerCase()),
                ),
                ...handlers.current.resources.filter(r=>r.name.toLocaleLowerCase().includes(query.toLocaleLowerCase())),
                ...((await handlers.current.findFiles?.(query)) || []),
              ],
              command: ({ editor, range, props }) => {
                if (props.id?.startsWith("action:")) {
                  editor.chain().focus().deleteRange(range).run();
                  handlers.current.onAdd?.(
                    props.id.slice(7) as
                      "file" | "skill" | "rule" | "knowledge",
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
              allow: () => !!(handlers.current.commands.length || handlers.current.resources.length),
              items: ({ query }) =>
                [...handlers.current.commands,...handlers.current.resources].filter((c) =>
                  `${c.name} ${c.description||""}`.toLowerCase().includes(query.toLowerCase()),
                ),
              command: ({ editor, range, props }) => {
                if(props.id?.startsWith('resource:')){
                  editor.chain().focus().insertContentAt(range,[{type:'mention',attrs:props},{type:'text',text:' '}]).run();return;
                }
                editor
                  .chain()
                  .focus()
                  .deleteRange(range)
                  .insertContent(`/${props.label} `)
                  .run();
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
        if(composing.current)return;
        const ids = new Set<string>();
        editor.state.doc.descendants((node) => {
          if (node.type.name === "mention" && node.attrs.id)
            ids.add(node.attrs.id);
        });
        emitted.current = editor.isEmpty ? "" : editor.getMarkdown();
        handlers.current.onChange(emitted.current, [...ids]);
      },
      editorProps: {
        handleDOMEvents: {
          compositionstart: (view) => {
            clearTimeout(compositionTimer.current);
            compositionStart.current=view.state.selection.from;
            compositionData.current='';
            composing.current = true;
            return false;
          },
          compositionupdate: (_view,event) => {
            compositionData.current=(event as CompositionEvent).data||'';
            return false;
          },
          compositionend: (view,event) => {
            // WebKit may deliver its final DOM mutation after compositionend.
            // Keep parent snapshots out of the editor until that mutation settles.
            const committed=(event as CompositionEvent).data||compositionData.current;
            compositionTimer.current=setTimeout(()=>{
              if(view.isDestroyed)return;
              const end=view.state.selection.from,start=Math.min(compositionStart.current,end);
              if(committed&&/^[A-Za-z0-9._-]+$/.test(committed)&&end>start){
                const actual=view.state.doc.textBetween(start,end,'','');
                if(actual!==committed&&actual.replace(/[ \u00a0\u2000-\u200b]/g,'')===committed){
                  view.dispatch(view.state.tr.insertText(committed,start,end));
                }
              }
              composing.current=false;
              const instance=editorRef.current;
              if(instance){
                const ids=new Set<string>();view.state.doc.descendants(node=>{if(node.type.name==='mention'&&node.attrs.id)ids.add(node.attrs.id);});
                emitted.current=instance.isEmpty?'':instance.getMarkdown();
                handlers.current.onChange(emitted.current,[...ids]);
              }
            },0);
            return false;
          },
        },
        attributes: {
          role: "textbox",
          "aria-label": label,
          "aria-multiline": "true",
          spellcheck: "false",
        },
        handleKeyDown: (view, event) => {
          if (suggestionRef.current) return false;
          if (
            handlers.current.submitOnEnter &&
            event.key === "Enter" &&
            !event.shiftKey &&
            !event.isComposing &&
            event.keyCode !== 229
          ) {
            if (!event.metaKey && !event.ctrlKey) {
              const { $from } = view.state.selection;
              for (let d = $from.depth; d > 0; d--)
                if (["codeBlock", "listItem"].includes($from.node(d).type.name))
                  return false;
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
    });
    editorRef.current=editor;
    useEffect(()=>()=>clearTimeout(compositionTimer.current),[]);
    useEffect(() => {
      if (editor && value !== emitted.current && !composing.current) {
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
        insertMention: (id, label) => {
          editor?.chain().focus().insertContent([{type:"mention",attrs:{id,label}},{type:"text",text:" "}]).run();
        },
      }),
      [editor],
    );
    return (
      <>
        <EditorContent editor={editor} className="rich-editor" />
        {suggestion &&
          createPortal(
            <div
              ref={popupRef}
              className="mention-popup"
              data-editor-suggestions="true"
              role="listbox"
              aria-label="引用与命令建议"
              style={{
                pointerEvents: "auto",
                transform: suggestion.above ? "translateY(-100%)" : "none",
                left: Math.max(12, suggestion.left),
                top: suggestion.top,
                width: "max-content",
                minWidth: Math.min(240, window.innerWidth - 24),
                maxWidth: Math.min(520, window.innerWidth - 24),
                maxHeight: suggestion.maxHeight,
              }}
            >
              {suggestion.items.length ? (
                suggestion.items.map((r, i) => {
                  const group = (item: MentionCandidate) =>
                    item.id.startsWith("action:")
                      ? "添加"
                      : item.id.startsWith("file:") ||
                          item.id.startsWith("directory:")
                        ? "项目文件与目录"
                        : item.id.startsWith("command:")
                          ? "Agent 命令"
                          : item.kind === "team" ? "团队协作" : item.kind === "device" ? "协作电脑" : item.kind === "requirement" ? "需求文档" : item.kind === "knowledge" ? "知识库" : item.kind === "skill" ? "技能" : item.kind === "rule" ? "规则" : "成员";
                  const currentGroup = group(r);
                  const Icon = r.kind === "device" ? Monitor : r.kind === "requirement" ? FileText : r.kind === "knowledge" ? BookOpen : r.kind === "skill" ? Sparkles : r.kind === "rule" ? ScrollText :
                    r.id === "action:file"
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
                      {(!i ||
                        group(suggestion.items[i - 1]) !== currentGroup) && (
                        <div className="suggestion-group">{currentGroup}</div>
                      )}
                      <UiButton
                        type="button"
                        role="option"
                        aria-selected={selected === i}
                        className={selected === i ? "active" : ""}
                        onMouseDown={(e) => e.preventDefault()}
                        onClick={() => choose(i)}
                      >
                        <span className="suggestion-icon">
                          {currentGroup === "成员" ? (
                            <Avatar avatar={r.avatar} name={r.name} size={22} />
                          ) : (
                            <Icon size={17} strokeWidth={1.65} />
                          )}
                        </span>
                        <span className="suggestion-label">
                          {r.name}
                          {r.description && (
                            <small className="suggestion-description">
                              {r.description}
                            </small>
                          )}
                        </span>
                      </UiButton>
                    </div>
                  );
                })
              ) : (
                <div className="popover-empty">
                  {suggestion.mode === "command"
                    ? "没有匹配的命令、技能或规则"
                    : "没有匹配的成员或文件"}
                </div>
              )}
            </div>,
            document.body,
          )}
      </>
    );
  },
);
