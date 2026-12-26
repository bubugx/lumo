import { t as translate } from "./locale.ts";
import type * as Contract from "../index.d.ts";
import type { ComponentProps, ReactElement, ReactNode } from "react";
import type { LucideIcon } from "lucide-react";
import React, {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  Children,
  cloneElement,
  isValidElement,
} from "react";
import { createRoot } from "react-dom/client";
import { flushSync, createPortal } from "react-dom";
import { useEditor, EditorContent } from "@tiptap/react";
import { TextSelection } from "@tiptap/pm/state";
import { Button, Input, Textarea, message } from "@lumo/ui";
import { useUiLocale } from "@lumo/ui/locale";
import { Select } from "@lumo/ui/select";
import {
  Bold,
  Italic,
  Underline,
  Strikethrough,
  Code,
  Undo2,
  Redo2,
  AlignLeft,
  AlignCenter,
  AlignRight,
  AlignJustify,
  Link2,
  ImagePlus,
  List,
  ListOrdered,
  ListTodo,
  Quote,
  Table2,
  Plus,
  GripVertical,
  ChevronUp,
  ChevronDown,
  Copy,
  Trash2,
  Sparkles,
  Send,
  Search,
  X,
  Check,
  Video,
  Columns2,
  PanelTop,
  Minus,
  FileCode,
  LoaderCircle,
  AtSign,
  Highlighter,
  Superscript as SuperIcon,
  Subscript as SubIcon,
} from "lucide-react";
import { documentExtensions } from "./extensions.ts";
import {
  emptyDocument,
  plainText,
  documentIndex,
  blockRanges,
  moveBlock,
  safeUrl,
} from "./model.ts";
export { documentExtensions } from "./extensions.ts";
export * from "./model.ts";
const invoke = (m: string, a: Record<string, unknown> = {}) => window.lumo.invoke(m, a);
const error = (e) => message(e.message || String(e), "error");
export function useDocumentEditor(options: Parameters<typeof Contract.useDocumentEditor>[0] = {}) {
  const locale = useUiLocale();
  const ref = useRef(options);
  ref.current = options;
  const [extensions] = useState(() =>
    documentExtensions({
      ...options,
      placeholder: () =>
        ref.current.placeholder ||
        translate(
          "输入内容，/ 插入模块，@ 关注角色…",
          "Start typing. Use / to insert a block and @ to mention a role.",
        ),
    }),
  );
  const editor = useEditor({
    extensions,
    content: options.content || emptyDocument(),
    contentType: options.contentType,
    editable: options.editable ?? true,
    editorProps: {
      attributes: {
        "aria-label": options.label || translate("文档正文", "Document body"),
        class: "lde-prose",
      },
      ...options.editorProps,
    },
    onUpdate: (event) => ref.current.onUpdate?.(event),
    onSelectionUpdate: (event) => ref.current.onSelectionUpdate?.(event),
  });
  useEffect(() => {
    if (editor && !editor.isDestroyed) editor.view.updateState(editor.state);
  }, [editor, locale]);
  return editor;
}
function Tool({
  icon: Icon,
  label,
  active,
  onClick,
  disabled,
  ...rest
}: ComponentProps<typeof Button> & { icon: LucideIcon; label: string; active?: boolean }) {
  return (
    <Button
      type="button"
      className="lde-tool"
      aria-label={label}
      title={label}
      aria-pressed={active}
      disabled={disabled}
      onMouseDown={(e) => e.preventDefault()}
      onClick={onClick}
      {...rest}
    >
      <Icon size={16} />
    </Button>
  );
}
// Position overlays in the editor's coordinate system, using the live selection
// and the visible bounds of every scrolling ancestor (including plugin panels).
function AnchoredPanel({
  editor,
  range = undefined,
  revision = undefined,
  className,
  children,
  onClose = undefined,
  title = undefined,
  closeLabel = translate("关闭 AI 辅助", "Close AI assistant"),
}) {
  const ref = useRef(null);
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  useLayoutEffect(() => {
    const panel = ref.current;
    if (!panel || !editor || editor.isDestroyed) return;
    let frame;
    const position = () => {
      if (editor.isDestroyed || !panel.offsetParent) return;
      const parent = panel.offsetParent;
      const base = parent.getBoundingClientRect();
      const bounds = {
        left: 8,
        top: 8,
        right: window.innerWidth - 8,
        bottom: window.innerHeight - 8,
      };
      for (let node = parent; node && node !== document.body; node = node.parentElement) {
        const css = getComputedStyle(node),
          r = node.getBoundingClientRect();
        if (/(auto|scroll|hidden|clip)/.test(css.overflowX)) {
          bounds.left = Math.max(bounds.left, r.left + 8);
          bounds.right = Math.min(bounds.right, r.right - 8);
        }
        if (/(auto|scroll|hidden|clip)/.test(css.overflowY)) {
          bounds.top = Math.max(bounds.top, r.top + 8);
          bounds.bottom = Math.min(bounds.bottom, r.bottom - 8);
        }
      }
      const toolbar = parent.querySelector(":scope > .lde-main > .lde-toolbar");
      if (toolbar) {
        const bar = toolbar.getBoundingClientRect();
        if (bar.bottom > bounds.top && bar.top < bounds.bottom)
          bounds.top = Math.min(bounds.bottom, Math.max(bounds.top, bar.bottom + 6));
      }
      panel.style.maxWidth = Math.max(0, bounds.right - bounds.left) + "px";
      panel.style.maxHeight = Math.max(0, bounds.bottom - bounds.top) + "px";
      const selection = range || editor.state.selection;
      const max = editor.state.doc.content.size;
      const first = editor.view.coordsAtPos(Math.min(selection.from, max));
      const last = editor.view.coordsAtPos(Math.min(selection.to, max));
      const anchor =
        last.top === first.top
          ? {
              left: first.left,
              right: last.right,
              top: first.top,
              bottom: last.bottom,
            }
          : last;
      const { width, height } = panel.getBoundingClientRect();
      const x = Math.max(
        bounds.left,
        Math.min((anchor.left + anchor.right - width) / 2, bounds.right - width),
      );
      const above = anchor.top - height - 8;
      const y = Math.max(
        bounds.top,
        Math.min(above >= bounds.top ? above : anchor.bottom + 8, bounds.bottom - height),
      );
      panel.style.left = x - base.left + parent.scrollLeft - parent.clientLeft + "px";
      panel.style.top = y - base.top + parent.scrollTop - parent.clientTop + "px";
      panel.style.visibility =
        !title && (anchor.bottom < bounds.top || anchor.top > bounds.bottom) ? "hidden" : "visible";
    };
    const schedule = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(position);
    };
    position();
    const resize = new ResizeObserver(schedule);
    resize.observe(panel);
    if (panel.offsetParent) resize.observe(panel.offsetParent);
    window.addEventListener("scroll", schedule, true);
    window.addEventListener("resize", schedule);
    window.visualViewport?.addEventListener("resize", schedule);
    return () => {
      cancelAnimationFrame(frame);
      resize.disconnect();
      window.removeEventListener("scroll", schedule, true);
      window.removeEventListener("resize", schedule);
      window.visualViewport?.removeEventListener("resize", schedule);
    };
  }, [editor, range?.from, range?.to, revision, title]);
  useEffect(() => {
    if (!onClose) return;
    const outside = (e) => {
      if (
        !ref.current?.contains(e.target) &&
        !e.target.closest(
          '[data-radix-popper-content-wrapper], [role="listbox"], .lumo-select-menu',
        )
      )
        closeRef.current?.();
    };
    const key = (e) => {
      if (e.key === "Escape" && !e.defaultPrevented) {
        e.preventDefault();
        closeRef.current?.();
      }
    };
    document.addEventListener("pointerdown", outside);
    document.addEventListener("keydown", key);
    // Quick AI starts generating immediately. Focusing its textarea here would
    // flash the field's focus border just before the pending request disables it.
    ref.current?.focus({ preventScroll: true });
    return () => {
      document.removeEventListener("pointerdown", outside);
      document.removeEventListener("keydown", key);
    };
  }, [!!onClose]);
  return (
    <section
      ref={ref}
      className={className}
      style={{ visibility: "hidden" }}
      role={title ? "dialog" : "toolbar"}
      tabIndex={title ? -1 : undefined}
      aria-label={title || translate("选中文字操作", "Actions for selected text")}
    >
      {title && (
        <header>
          <strong>{title}</strong>
          <Tool icon={X} label={closeLabel} onClick={onClose} />
        </header>
      )}
      {children}
    </section>
  );
}
function AiSuggestion({ value }) {
  const preview = useDocumentEditor({
    content: value,
    contentType: "markdown",
    editable: false,
  });
  useEffect(() => {
    if (preview && !preview.isDestroyed)
      preview.commands.setContent(value, { contentType: "markdown" });
  }, [value, preview]);
  return <EditorContent editor={preview} className="lde-ai-markdown" />;
}
export function DocumentSelectionPopover({ editor, range, composing = false, onClose, children }) {
  if (!editor || !range) return null;
  return (
    <AnchoredPanel
      editor={editor}
      range={range}
      className={"selection-action" + (composing ? " is-compose" : "")}
      title={composing ? translate("评论选中文字", "Comment on selected text") : undefined}
      closeLabel={translate("关闭划线评论", "Close selection comment")}
      onClose={composing ? onClose : undefined}
    >
      {children}
    </AnchoredPanel>
  );
}
function AiSurface({
  editorRoot,
  mode,
  editor,
  range = undefined,
  revision = undefined,
  title,
  onClose,
  children,
}) {
  const ref = useRef(null);
  const [host, setHost] = useState(null);
  useLayoutEffect(() => {
    if (mode !== "chat" || !editorRoot.current) return;
    const scope =
      editorRoot.current.closest(".detail, .main, [data-document-workspace]") ||
      editorRoot.current.parentElement;
    const header = scope.querySelector(":scope > .detail-nav, :scope > .top, :scope > #test-bar");
    const previous = scope.style.getPropertyValue("--lde-assistant-header-height");
    scope.classList.add("lde-assistant-open");
    const measure = () => {
      scope.dataset.assistantCompact = scope.getBoundingClientRect().width < 780 ? "true" : "false";
      scope.style.setProperty(
        "--lde-assistant-header-height",
        Math.max(58, header?.getBoundingClientRect().height || 58) + "px",
      );
    };
    measure();
    setHost(scope);
    const observer = new ResizeObserver(measure);
    observer.observe(scope);
    if (header) observer.observe(header);
    return () => {
      observer.disconnect();
      scope.classList.remove("lde-assistant-open");
      delete scope.dataset.assistantCompact;
      if (previous) scope.style.setProperty("--lde-assistant-header-height", previous);
      else scope.style.removeProperty("--lde-assistant-header-height");
    };
  }, [mode, editorRoot]);
  useEffect(() => {
    if (mode === "chat" && host) ref.current?.querySelector("textarea")?.focus();
  }, [mode, host]);
  if (mode !== "chat")
    return (
      <AnchoredPanel
        editor={editor}
        range={range}
        revision={revision}
        className="lde-sheet lde-ai-popover"
        title={title}
        onClose={onClose}
      >
        {children}
      </AnchoredPanel>
    );
  if (!host) return null;
  return createPortal(
    <div className="lumo-document-editor lde-ai-dock">
      <aside
        ref={ref}
        className="lde-sheet lde-ai-chat"
        aria-label={translate("文档 AI 对话", "Document AI conversation")}
        onKeyDown={(e) => {
          if (e.key === "Escape" && !e.defaultPrevented) onClose();
        }}
      >
        <header>
          <div>
            <strong>{translate("文档 AI 助手", "Document AI assistant")}</strong>
            <p>{translate("围绕当前文档持续讨论与修改", "Discuss and revise this document.")}</p>
          </div>
          <Tool
            icon={X}
            label={translate("关闭 AI 辅助", "Close AI assistant")}
            onClick={onClose}
          />
        </header>
        {children}
      </aside>
    </div>,
    host,
  );
}

function Sheet({ title, onClose, children }) {
  const ref = useRef<any>(null);
  useEffect(() => {
    const before = document.activeElement;
    ref.current?.querySelector("input,textarea,button")?.focus();
    return () => (before as HTMLElement | null)?.focus?.();
  }, []);
  return (
    <div
      className="lde-backdrop"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <section
        className="lde-sheet"
        ref={ref}
        role="dialog"
        aria-modal="true"
        aria-label={title}
        onKeyDown={(e) => {
          if (e.key === "Escape") {
            e.stopPropagation();
            onClose();
          }
          if (e.key === "Tab") {
            const all = [
              ...ref.current.querySelectorAll(
                'button:not(:disabled),input,textarea,[tabindex="0"]',
              ),
            ];
            if (e.shiftKey && document.activeElement === all[0]) {
              e.preventDefault();
              all.at(-1)?.focus();
            } else if (!e.shiftKey && document.activeElement === all.at(-1)) {
              e.preventDefault();
              all[0]?.focus();
            }
          }
        }}
      >
        <header>
          <strong>{title}</strong>
          <Tool
            icon={X}
            label={translate("关闭编辑弹窗", "Close editing dialog")}
            onClick={onClose}
          />
        </header>
        {isValidElement(children) && children.type === "form"
          ? cloneElement(
              children,
              {},
              <div className="lde-sheet-body">
                {Children.toArray(
                  (children as ReactElement<{ children?: ReactNode }>).props.children,
                ).filter((c) => !isValidElement(c) || c.type !== "footer")}
              </div>,
              Children.toArray(
                (children as ReactElement<{ children?: ReactNode }>).props.children,
              ).filter((c) => isValidElement(c) && c.type === "footer"),
            )
          : children}
      </section>
    </div>
  );
}
const inserts = () => [
  ["paragraph", translate("文本", "Text"), PanelTop],
  ["heading", translate("标题", "Heading"), PanelTop],
  ["bulletList", translate("无序列表", "Bulleted list"), List],
  ["orderedList", translate("有序列表", "Numbered list"), ListOrdered],
  ["taskList", translate("任务清单", "Checklist"), ListTodo],
  ["blockquote", translate("引用", "Quote"), Quote],
  ["codeBlock", translate("代码块", "Code block"), FileCode],
  ["table", translate("表格", "Table"), Table2],
  ["callout", translate("提示模块", "Callout"), Highlighter],
  ["toggleBlock", translate("折叠模块", "Collapsible block"), ChevronDown],
  ["columns", translate("双栏排版", "Two columns"), Columns2],
  ["horizontalRule", translate("分隔线", "Divider"), Minus],
  ["image", translate("图片", "Image"), ImagePlus],
  ["video", translate("视频", "Video"), Video],
  ["role", translate("关注角色", "Mention a role"), AtSign],
  ["ai", translate("AI 辅助", "AI assistant"), Sparkles],
];
const paragraph = (text) => ({
  type: "paragraph",
  ...(text ? { content: [{ type: "text", text }] } : {}),
});
export function DocumentEditor({
  editor,
  roles = [],
  assist = true,
  onSave = undefined,
  label = translate("文档正文", "Document body"),
  contextTitle = "",
  onMention = undefined,
  toolbarContainer = undefined,
}) {
  useUiLocale();
  const renderToolbar = (node) => (toolbarContainer ? createPortal(node, toolbarContainer) : node);
  const [tick, update] = useState(0),
    [dialog, setDialog] = useState(null),
    [menu, setMenu] = useState(null),
    [query, setQuery] = useState(""),
    [selected, setSelected] = useState(0),
    [block, setBlock] = useState(null),
    [blockDrag, setBlockDrag] = useState(null),
    [blockMenu, setBlockMenu] = useState(false),
    [link, setLink] = useState(""),
    [mediaUrl, setMediaUrl] = useState(""),
    [caption, setCaption] = useState(""),
    [uploading, setUploading] = useState(false),
    [find, setFind] = useState(""),
    [replace, setReplace] = useState(""),
    [matches, setMatches] = useState(0),
    [ai, setAi] = useState(null),
    [prompt, setPrompt] = useState(""),
    [busy, setBusy] = useState(false),
    [answer, setAnswer] = useState(""),
    [quickContent, setQuickContent] = useState(""),
    [conversation, setConversation] = useState([]),
    [aiError, setAiError] = useState(""),
    [aiContext, setAiContext] = useState({ profiles: [], roles: [] }),
    [profile, setProfile] = useState(""),
    [role, setRole] = useState("");
  const root = useRef<any>(null),
    aiMessages = useRef(null),
    drag = useRef(null),
    suppressBlockClick = useRef(false),
    savedRange = useRef(null),
    aiBase = useRef(""),
    aiTarget = useRef(null),
    alive = useRef(true),
    generation = useRef(0),
    aiRequest = useRef(null),
    aiHistory = useRef([]),
    current = useRef<any>({});
  const activeRoles = roles.length ? roles : aiContext.roles || [];
  const cancelAi = () => {
    if (aiRequest.current) {
      void invoke("editor.cancel", { requestId: aiRequest.current }).catch(() => {});
      aiRequest.current = null;
    }
    generation.current++;
    setBusy(false);
  };
  const close = () => {
    cancelAi();
    generation.current++;
    setBusy(false);
    setDialog(null);
    setMenu(null);
  };
  const entries = (
    menu?.kind === "role"
      ? activeRoles.map((r) => [r.id, r.name, AtSign])
      : inserts().filter((x) => assist || x[0] !== "ai")
  ).filter((x) => x[1].toLowerCase().includes(query.toLowerCase()));
  current.current = { menu, entries, selected, onSave };
  const restore = () => {
    if (savedRange.current) editor.commands.setTextSelection(savedRange.current);
  };
  const capture = () => {
    savedRange.current = {
      from: editor.state.selection.from,
      to: editor.state.selection.to,
    };
  };
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      if (aiRequest.current)
        void invoke("editor.cancel", { requestId: aiRequest.current }).catch(() => {});
      generation.current++;
    };
  }, []);
  useEffect(() => {
    if (!editor) return;
    let mounted = true;
    invoke("editor.context")
      .then((value) => {
        if (!mounted || !value || typeof value !== "object") return;
        setAiContext(value);
        setProfile(value.profileId || value.profiles?.[0]?.id || "");
      })
      .catch(() => {});
    return () => {
      mounted = false;
    };
  }, [editor]);
  useEffect(() => {
    if (!editor) return;
    const change = () => {
      update((v) => v + 1);
      if (!editor.isEditable || editor.view.composing) return;
      const { selection } = editor.state;
      if (!selection.empty) {
        setMenu(null);
        return;
      }
      const { $from } = selection,
        text = $from.parent.textBetween(0, $from.parentOffset, "", "\ufffc"),
        match = text.match(/(?:^|\s)([/@])([^\s/@]{0,30})$/);
      if (match) {
        setMenu({
          kind: match[1] === "@" ? "role" : "slash",
          from: $from.pos - match[2].length - 1,
          to: $from.pos,
        });
        setQuery(match[2]);
        setSelected(0);
      } else setMenu((m) => (m?.typed ? m : null));
    };
    const key = (view, event) => {
      if (event.isComposing || view.composing) return false;
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "s") {
        event.preventDefault();
        current.current.onSave?.();
        return true;
      }
      const state = current.current;
      if (!state.menu) return false;
      if (event.key === "Escape") {
        setMenu(null);
        return true;
      }
      if (["ArrowDown", "ArrowUp"].includes(event.key)) {
        setSelected(
          (v) =>
            (v + (event.key === "ArrowDown" ? 1 : -1) + Math.max(1, state.entries.length)) %
            Math.max(1, state.entries.length),
        );
        return true;
      }
      if (event.key === "Enter" && state.entries[state.selected]) {
        chooseRef.current(state.entries[state.selected][0]);
        return true;
      }
      return false;
    };
    const previous = editor.options.editorProps.handleKeyDown;
    editor.setOptions({
      editorProps: {
        ...editor.options.editorProps,
        handleKeyDown: (view, event) => key(view, event) || previous?.(view, event) || false,
      },
    });
    editor.on("transaction", change);
    return () => {
      editor.off("transaction", change);
      editor.setOptions({
        editorProps: { ...editor.options.editorProps, handleKeyDown: previous },
      });
    };
  }, [editor]);
  useEffect(() => {
    if (!editor) return;
    const dismiss = () => {
      cancelBlockDrag();
      setBlockMenu(false);
      setBlock(null);
    };
    const outside = (e) => {
      if (!root.current?.contains(e.target)) dismiss();
    };
    const key = (e) => {
      if (e.key === "Escape") dismiss();
    };
    const change = ({ transaction }) => {
      if (transaction.docChanged) dismiss();
    };
    const blur = () => {
      requestAnimationFrame(() => {
        if (!drag.current && !root.current?.contains(document.activeElement)) dismiss();
      });
    };
    const cancel = () => dismiss();
    window.addEventListener("blur", cancel);
    document.addEventListener("pointerdown", outside);
    document.addEventListener("focusin", outside);
    document.addEventListener("keydown", key);
    editor.on("transaction", change);
    editor.on("blur", blur);
    return () => {
      cancelBlockDrag();
      window.removeEventListener("blur", cancel);
      document.removeEventListener("pointerdown", outside);
      document.removeEventListener("focusin", outside);
      document.removeEventListener("keydown", key);
      editor.off("transaction", change);
      editor.off("blur", blur);
    };
  }, [editor]);
  useEffect(() => {
    if (dialog === "ai" && ai?.automatic && profile) {
      setAi((value) => ({ ...value, automatic: false }));
      void runAi();
    }
  }, [dialog, ai?.automatic, profile]);
  useEffect(() => {
    if (aiMessages.current) aiMessages.current.scrollTop = aiMessages.current.scrollHeight;
  }, [conversation.length, busy]);
  const chooseRef = useRef<any>(null);
  chooseRef.current = choose;
  if (!editor)
    return (
      <div className="lde-loading" role="status">
        {translate("加载编辑器…", "Loading editor…")}
      </div>
    );
  const editing = editor.isEditable;
  // Pointer capture works inside the desktop WebView, whose native file-drop
  // handler can intercept HTML drag/drop before it reaches the editor iframe.
  function cancelBlockDrag() {
    const session = drag.current;
    drag.current = null;
    if (session) {
      cancelAnimationFrame(session.frame);
      if (session.handle.hasPointerCapture?.(session.pointerId))
        session.handle.releasePointerCapture(session.pointerId);
    }
    setBlockDrag(null);
  }
  function updateBlockDrag(session) {
    const rows = blockRanges(editor.state.doc);
    const nodes = rows.map((row) => editor.view.nodeDOM(row.pos));
    const canvas = root.current.querySelector(".lde-canvas").getBoundingClientRect();
    const prose = editor.view.dom.getBoundingClientRect();
    let slot = nodes.findIndex((node) => {
      const rect = node.getBoundingClientRect();
      return session.y < (rect.top + rect.bottom) / 2;
    });
    if (slot < 0) slot = nodes.length;
    session.slot = slot;
    session.valid =
      session.x >= canvas.left - 32 &&
      session.x <= canvas.right + 32 &&
      session.y >= canvas.top - 20 &&
      session.y <= canvas.bottom + 20;
    const target = nodes[Math.min(slot, nodes.length - 1)].getBoundingClientRect();
    setBlockDrag({
      x: session.x + 16,
      y: session.y + 12,
      width: Math.min(session.width, 600),
      line: session.valid
        ? {
            left: prose.left,
            top: slot === nodes.length ? target.bottom : target.top,
            width: prose.width,
          }
        : null,
    });
  }
  function startBlockDrag(event) {
    if (event.button !== 0 || !editor.isEditable) return;
    event.preventDefault();
    suppressBlockClick.current = false;
    const row = blockRanges(editor.state.doc)[block.index];
    const element = editor.view.nodeDOM(row.pos);
    drag.current = {
      index: block.index,
      pointerId: event.pointerId,
      handle: event.currentTarget,
      element,
      preview: element.cloneNode(true),
      doc: editor.state.doc,
      width: element.getBoundingClientRect().width,
      startX: event.clientX,
      startY: event.clientY,
      x: event.clientX,
      y: event.clientY,
      active: false,
      frame: 0,
    };
    event.currentTarget.setPointerCapture(event.pointerId);
  }
  function moveBlockDrag(event) {
    const session = drag.current;
    if (!session || session.pointerId !== event.pointerId) return;
    session.x = event.clientX;
    session.y = event.clientY;
    if (!session.active && Math.hypot(session.x - session.startX, session.y - session.startY) < 5)
      return;
    event.preventDefault();
    if (!session.active) {
      session.active = true;
      suppressBlockClick.current = true;
      setBlockMenu(false);
      let scroller = root.current;
      while (
        scroller &&
        !(
          scroller.scrollHeight > scroller.clientHeight &&
          /auto|scroll/.test(getComputedStyle(scroller).overflowY)
        )
      )
        scroller = scroller.parentElement;
      session.scroller = scroller;
      const scroll = () => {
        if (drag.current !== session) return;
        if (session.scroller) {
          const rect = session.scroller.getBoundingClientRect();
          const speed = session.y < rect.top + 48 ? -12 : session.y > rect.bottom - 48 ? 12 : 0;
          if (speed) {
            session.scroller.scrollTop += speed;
            updateBlockDrag(session);
          }
        }
        session.frame = requestAnimationFrame(scroll);
      };
      session.frame = requestAnimationFrame(scroll);
    }
    updateBlockDrag(session);
  }
  function finishBlockDrag(event) {
    const session = drag.current;
    if (!session || session.pointerId !== event.pointerId) return;
    const shouldMove = session.active && session.valid && editor.state.doc === session.doc;
    const target = session.slot > session.index ? session.slot - 1 : session.slot;
    cancelBlockDrag();
    if (shouldMove) {
      moveBlock(editor, session.index, target);
      setBlock(null);
    }
  }
  const handoffPrompt =
    prompt.trim() ||
    [...conversation].reverse().find((item) => item.role === "user")?.content ||
    "";
  function openAi(mode: "chat" | "continue" | "polish" = "chat") {
    capture();
    aiTarget.current = { ...savedRange.current };
    aiBase.current = JSON.stringify(editor.getJSON());
    aiHistory.current = [];
    setAi({
      mode,
      automatic: mode !== "chat",
      scope: mode === "chat" || editor.state.selection.empty ? "document" : "selection",
    });
    setConversation([]);
    setQuickContent(
      editor.state.selection.empty
        ? plainText(editor.getJSON())
        : editor.state.doc.textBetween(
            editor.state.selection.from,
            editor.state.selection.to,
            "\n",
          ),
    );
    setAiError("");
    setPrompt(
      mode === "chat"
        ? ""
        : mode === "continue"
          ? translate("根据选中文字继续写作", "Continue writing from the selected text.")
          : translate("润色并保留原意", "Polish the text while preserving its meaning."),
    );
    setAnswer("");
    setMenu(null);
    setDialog("ai");
  }
  function choose(id) {
    const selection = current.current.menu;
    if (selection?.from !== undefined)
      editor.chain().focus().deleteRange({ from: selection.from, to: selection.to }).run();
    setMenu(null);
    if (selection?.kind === "role") {
      const r = activeRoles.find((r) => r.id === id);
      if (r) {
        editor
          .chain()
          .focus()
          .insertContent([
            { type: "roleMention", attrs: { id: r.id, label: r.name } },
            { type: "text", text: " " },
          ])
          .run();
        onMention?.(r);
      }
      return;
    }
    if (id === "ai") return openAi();
    if (id === "role") {
      setMenu({ kind: "role", typed: true });
      setQuery("");
      setSelected(0);
      return;
    }
    if (id === "image" || id === "video") {
      capture();
      setMediaUrl("");
      setCaption("");
      setDialog(id);
      return;
    }
    const c = editor.chain().focus();
    if (id === "heading") c.setHeading({ level: 2 }).run();
    else if (id === "paragraph") c.setParagraph().run();
    else if (id === "table") c.insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run();
    else if (id === "horizontalRule") c.setHorizontalRule().run();
    else if (["bulletList", "orderedList", "taskList", "blockquote", "codeBlock"].includes(id))
      c[
        {
          bulletList: "toggleBulletList",
          orderedList: "toggleOrderedList",
          taskList: "toggleTaskList",
          blockquote: "toggleBlockquote",
          codeBlock: "toggleCodeBlock",
        }[id]
      ]().run();
    else
      c.insertContent(
        id === "columns"
          ? {
              type: "columns",
              content: [
                { type: "column", content: [paragraph(translate("左栏内容", "Left column"))] },
                { type: "column", content: [paragraph(translate("右栏内容", "Right column"))] },
              ],
            }
          : {
              type: id,
              content: [
                paragraph(
                  id === "callout"
                    ? translate("提示内容", "Callout content")
                    : translate("模块内容", "Block content"),
                ),
              ],
            },
      ).run();
  }
  function locateBlock(event) {
    if (!editing || drag.current !== null || blockMenu || event.target.closest(".lde-block-handle"))
      return;
    const prose = root.current.querySelector(".tiptap");
    if (!prose) return;
    const el = event.target.closest(".tiptap > *");
    if (!el || el.parentNode !== prose) return;
    const index = [...prose.children].indexOf(el);
    const node = editor.state.doc.child(index);
    if (node.type.name === "paragraph" && node.content.size === 0 && !editor.isFocused) {
      setBlock(null);
      setBlockMenu(false);
      return;
    }
    const base = root.current.getBoundingClientRect();
    const b = blockRanges(editor.state.doc)[index];
    const line = editor.view.coordsAtPos(
      Math.min(b.pos + (node.isLeaf ? 0 : 1), editor.state.doc.content.size),
    );
    const top = (line.top + line.bottom) / 2 - 16 - base.top + root.current.scrollTop;
    if (block?.index !== index) setBlockMenu(false);
    setBlock((old) =>
      old?.index === index && Math.abs(old.top - top) < 0.5 ? old : { index, top },
    );
  }

  async function insertAsset(file) {
    if (!file) return;
    if (!/^(image\/(png|jpeg|webp|gif)|video\/(mp4|webm|quicktime))$/.test(file.type))
      return message(
        translate(
          "支持 PNG、JPEG、WebP、GIF、MP4、WebM 和 MOV",
          "Supported formats are PNG, JPEG, WebP, GIF, MP4, WebM, and MOV.",
        ),
        "info",
      );
    if (file.size > 24 * 1024 * 1024)
      return message(
        translate("单个媒体文件最多 24 MB", "Media files must be 24 MB or smaller."),
        "info",
      );
    setUploading(true);
    try {
      const data = await new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result).split(",")[1]);
        reader.onerror = reject;
        reader.readAsDataURL(file);
      });
      const value = await invoke("editor.asset", {
        action: "put",
        name: file.name,
        mime: file.type,
        data,
      });
      if (!alive.current) return;
      restore();
      editor
        .chain()
        .focus()
        .insertContent({
          type: "media",
          attrs: {
            assetId: value.id,
            mime: file.type,
            name: file.name,
            caption,
          },
        })
        .run();
      setDialog(null);
    } catch (e) {
      error(e);
    } finally {
      if (alive.current) setUploading(false);
    }
  }
  async function runAi(e?: import("react").FormEvent) {
    e?.preventDefault();
    if (busy || !prompt.trim()) return;
    const gen = ++generation.current;
    setBusy(true);
    setAnswer("");
    if (ai.mode !== "chat") setQuickContent("");
    setAiError("");
    if (ai.mode === "chat") {
      aiBase.current = JSON.stringify(editor.getJSON());
      setConversation((items) => [...items, { role: "user", content: prompt.trim() }]);
      setPrompt("");
    }
    const requestId = crypto.randomUUID();
    aiRequest.current = requestId;
    let streamed = "",
      frame = 0;
    const renderStream = () => {
      frame = 0;
      if (!alive.current || gen !== generation.current) return;
      setAnswer(streamed);
      if (ai.mode !== "chat") setQuickContent(streamed);
    };
    const off = window.lumo.on("editor.assist.delta", (event) => {
      if (event?.requestId !== requestId || !alive.current || gen !== generation.current) return;
      streamed += event.delta || "";
      if (!frame) frame = requestAnimationFrame(renderStream);
    });
    try {
      const value = await invoke("editor.assist", {
        requestId,
        profileId: profile,
        roleId: role,
        prompt: prompt.trim(),
        text:
          ai.scope === "selection"
            ? editor.state.doc.textBetween(aiTarget.current.from, aiTarget.current.to, "\n")
            : plainText(editor.getJSON()),
        title: contextTitle,
        history: aiHistory.current.slice(-6),
      });
      if (!alive.current || gen !== generation.current) return;
      setAnswer(value.text);
      if (ai.mode !== "chat") setQuickContent(value.text);
      if (ai.mode === "chat")
        setConversation((items) => [...items, { role: "assistant", content: value.text }]);
      aiHistory.current.push(
        { role: "user", content: prompt.trim() },
        { role: "assistant", content: value.text },
      );
    } catch (e) {
      if (alive.current && gen === generation.current) {
        setAiError(e.message || String(e));
        error(e);
      }
    } finally {
      off();
      if (frame) cancelAnimationFrame(frame);
      if (aiRequest.current === requestId) aiRequest.current = null;
      if (alive.current && gen === generation.current) setBusy(false);
    }
  }
  function applyAi(mode) {
    if (JSON.stringify(editor.getJSON()) !== aiBase.current) {
      message(
        translate(
          "文档已变化，请基于最新内容重新生成，当前建议已保留",
          "The document changed. Regenerate with the latest content. Your current suggestion was kept.",
        ),
        "info",
      );
      return;
    }
    const range = aiTarget.current,
      from = ai.scope === "document" ? 0 : range.from,
      to = ai.scope === "document" ? editor.state.doc.content.size : range.to;
    const content = editor.markdown.parse(ai.mode === "chat" ? answer : quickContent).content;
    editor
      .chain()
      .focus()
      .insertContentAt(mode === "replace" ? { from, to } : to, content)
      .run();
    if (ai.mode !== "chat") {
      setDialog(null);
      setAi(null);
    } else {
      aiBase.current = JSON.stringify(editor.getJSON());
      setPrompt("");
    }
    setAnswer("");
  }
  function findNext(all = false) {
    if (!find) return;
    const hits = [];
    const { text, positions } = documentIndex(editor.state.doc);
    let offset = 0;
    while ((offset = text.indexOf(find, offset)) !== -1) {
      const from = positions[offset],
        to = positions[offset + find.length - 1] + 1;
      if (to - from === find.length) hits.push({ from, to });
      offset += find.length;
    }
    setMatches(hits.length);
    if (all) {
      const tr = editor.state.tr;
      for (const hit of [...hits].reverse()) tr.insertText(replace, hit.from, hit.to);
      editor.view.dispatch(tr);
      return;
    }
    const hit = hits.find((h) => h.from > editor.state.selection.from) || hits[0];
    if (hit) editor.chain().focus().setTextSelection(hit).scrollIntoView().run();
  }
  const selectedCharacters = editor.state.selection.to - editor.state.selection.from;
  return (
    <div
      className={
        "lumo-document-editor " +
        (editing ? "is-editing" : "is-reading") +
        (dialog === "ai" && ai?.mode === "chat" ? " has-ai-chat" : "")
      }
      ref={root}
      data-editor-version="1"
      onMouseMove={locateBlock}
      onClick={locateBlock}
      onMouseLeave={() => {
        if (drag.current === null && !blockMenu) {
          setBlockMenu(false);
          setBlock(null);
        }
      }}
    >
      <div className="lde-main">
        {editing &&
          renderToolbar(
            <div
              className="lde-toolbar"
              role="toolbar"
              aria-label={translate("正文格式", "Text formatting")}
            >
              <Tool
                icon={Undo2}
                label={translate("撤销编辑", "Undo")}
                disabled={!editor.can().undo()}
                onClick={() => editor.chain().focus().undo().run()}
              />
              <Tool
                icon={Redo2}
                label={translate("重做编辑", "Redo")}
                disabled={!editor.can().redo()}
                onClick={() => editor.chain().focus().redo().run()}
              />
              <i />
              <Select
                label={translate("段落样式", "Paragraph style")}
                value={
                  editor.isActive("heading") ? "h" + editor.getAttributes("heading").level : "p"
                }
                options={[
                  { value: "p", label: translate("正文", "Paragraph") },
                  ...[1, 2, 3, 4].map((v) => ({
                    value: "h" + v,
                    label: translate("{0} 级标题", "Heading {0}", v),
                  })),
                ]}
                onValueChange={(v) =>
                  v === "p"
                    ? editor.chain().focus().setParagraph().run()
                    : editor
                        .chain()
                        .focus()
                        .setHeading({ level: Number(v.slice(1)) })
                        .run()
                }
              />
              <Select
                label={translate("字体", "Font")}
                value={editor.getAttributes("textStyle").fontFamily || "system"}
                options={[
                  { value: "system", label: translate("默认字体", "Default font") },
                  { value: "serif", label: translate("宋体 / 衬线", "Serif") },
                  { value: "monospace", label: translate("等宽字体", "Monospace") },
                ]}
                onValueChange={(v) =>
                  v === "system"
                    ? editor.chain().focus().unsetFontFamily().run()
                    : editor.chain().focus().setFontFamily(v).run()
                }
              />
              <Select
                label={translate("字号", "Font size")}
                value={editor.getAttributes("textStyle").fontSize || "16px"}
                options={["12px", "14px", "16px", "18px", "20px", "24px", "32px"].map((v) => ({
                  value: v,
                  label: v.slice(0, -2),
                }))}
                onValueChange={(v) => editor.chain().focus().setFontSize(v).run()}
              />
              <i />
              {[
                [Bold, translate("加粗", "Bold"), "bold", "toggleBold"],
                [Italic, translate("斜体", "Italic"), "italic", "toggleItalic"],
                [Underline, translate("下划线", "Underline"), "underline", "toggleUnderline"],
                [Strikethrough, translate("删除线", "Strikethrough"), "strike", "toggleStrike"],
                [Code, translate("行内代码", "Inline code"), "code", "toggleCode"],
                [SuperIcon, translate("上标", "Superscript"), "superscript", "toggleSuperscript"],
                [SubIcon, translate("下标", "Subscript"), "subscript", "toggleSubscript"],
              ].map(([Icon, title, name, command]: [LucideIcon, string, string, string]) => (
                <Tool
                  key={name}
                  icon={Icon}
                  label={title}
                  active={editor.isActive(name)}
                  onClick={() => editor.chain().focus()[command]().run()}
                />
              ))}
              <Select
                label={translate("文字颜色", "Text color")}
                value={editor.getAttributes("textStyle").color || "default"}
                options={[
                  { value: "default", label: translate("文字色", "Text color") },
                  { value: "#d14343", label: translate("红色", "Red") },
                  { value: "#2766cf", label: translate("蓝色", "Blue") },
                  { value: "#397a54", label: translate("绿色", "Green") },
                  { value: "#8b55ba", label: translate("紫色", "Purple") },
                ]}
                onValueChange={(v) =>
                  v === "default"
                    ? editor.chain().focus().unsetColor().run()
                    : editor.chain().focus().setColor(v).run()
                }
              />
              <Tool
                icon={Highlighter}
                label={translate("高亮", "Highlight")}
                active={editor.isActive("highlight")}
                onClick={() => editor.chain().focus().toggleHighlight({ color: "#fff1a8" }).run()}
              />
              <i />
              {[
                [AlignLeft, translate("左对齐", "Align left"), "left"],
                [AlignCenter, translate("居中", "Align center"), "center"],
                [AlignRight, translate("右对齐", "Align right"), "right"],
                [AlignJustify, translate("两端对齐", "Justify"), "justify"],
              ].map(([Icon, label, value]: [LucideIcon, string, string]) => (
                <Tool
                  key={value}
                  icon={Icon}
                  label={label}
                  active={editor.isActive({ textAlign: value })}
                  onClick={() => editor.chain().focus().setTextAlign(value).run()}
                />
              ))}
              <Tool
                icon={Link2}
                label={translate("编辑链接", "Edit link")}
                active={editor.isActive("link")}
                onClick={() => {
                  capture();
                  setLink(editor.getAttributes("link").href || "");
                  setDialog("link");
                }}
              />
              <Tool
                icon={Search}
                label={translate("查找与替换", "Find and replace")}
                onClick={() => setDialog("find")}
              />
              <Button
                className="lde-insert"
                type="button"
                aria-expanded={!!menu}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => {
                  setMenu(menu ? null : { kind: "slash", typed: true });
                  setQuery("");
                  setSelected(0);
                }}
              >
                <Plus size={15} />
                {translate("插入", "Insert")}
              </Button>
              {assist && (
                <Button
                  className="lde-ai-button"
                  type="button"
                  aria-pressed={dialog === "ai" && ai?.mode === "chat"}
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => (dialog === "ai" && ai?.mode === "chat" ? close() : openAi())}
                >
                  <Sparkles size={15} />
                  {translate("AI 辅助", "AI assistant")}
                </Button>
              )}
            </div>,
          )}
        {editing && editor.isActive("table") && (
          <div
            className="lde-table-tools"
            role="toolbar"
            aria-label={translate("表格操作", "Table actions")}
          >
            {[
              [translate("增加行", "Add row"), "addRowAfter"],
              [translate("增加列", "Add column"), "addColumnAfter"],
              [translate("删除行", "Delete row"), "deleteRow"],
              [translate("删除列", "Delete column"), "deleteColumn"],
              [translate("合并单元格", "Merge cells"), "mergeCells"],
              [translate("拆分单元格", "Split cell"), "splitCell"],
              [translate("删除表格", "Delete table"), "deleteTable"],
            ].map(([label, command]) => (
              <Button
                key={command}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => editor.chain().focus()[command]().run()}
              >
                {label}
              </Button>
            ))}
          </div>
        )}
        {editing && editor.isActive("media") && (
          <div className="lde-table-tools">
            <span>{translate("媒体宽度", "Media width")}</span>
            {["50%", "75%", "100%"].map((width) => (
              <Button
                key={width}
                onClick={() => editor.chain().focus().updateAttributes("media", { width }).run()}
              >
                {width}
              </Button>
            ))}
          </div>
        )}
        <div className="lde-canvas">
          <EditorContent editor={editor} aria-label={label} />
        </div>
        {editing && block && (
          <div className="lde-block-handle" style={{ top: block.top }}>
            <Button
              aria-label={translate("拖动或管理内容块", "Move or manage block")}
              title={translate(
                "拖动排序，点击管理模块",
                "Drag to reorder or click to manage the block",
              )}
              aria-expanded={blockMenu}
              aria-haspopup="menu"
              onPointerDown={startBlockDrag}
              onPointerMove={moveBlockDrag}
              onPointerUp={finishBlockDrag}
              onPointerCancel={cancelBlockDrag}
              onLostPointerCapture={() => {
                if (drag.current) cancelBlockDrag();
              }}
              onClick={(event) => {
                if (!suppressBlockClick.current || event.detail === 0) setBlockMenu(!blockMenu);
                suppressBlockClick.current = false;
              }}
            >
              <GripVertical size={16} />
            </Button>
            {blockMenu && (
              <div className="lde-block-menu" role="menu">
                {[
                  [
                    ChevronUp,
                    translate("上移块", "Move block up"),
                    () => moveBlock(editor, block.index, block.index - 1),
                  ],
                  [
                    ChevronDown,
                    translate("下移块", "Move block down"),
                    () => moveBlock(editor, block.index, block.index + 1),
                  ],
                  [
                    Copy,
                    translate("复制块", "Duplicate block"),
                    () => {
                      const b = blockRanges(editor.state.doc)[block.index];
                      editor.chain().focus().insertContentAt(b.end, b.node.toJSON()).run();
                    },
                  ],
                  [
                    Trash2,
                    translate("删除块", "Delete block"),
                    () => {
                      const b = blockRanges(editor.state.doc)[block.index];
                      editor.chain().focus().deleteRange({ from: b.pos, to: b.end }).run();
                    },
                  ],
                ].map(([Icon, title, action]: [LucideIcon, string, () => void]) => (
                  <Button
                    key={title}
                    onClick={() => {
                      action();
                      setBlockMenu(false);
                    }}
                  >
                    <Icon size={14} />
                    {title}
                  </Button>
                ))}
              </div>
            )}
          </div>
        )}
        {editing && menu && (
          <div
            className="lde-command-menu"
            role="dialog"
            aria-label={
              menu.kind === "role"
                ? translate("选择关注角色", "Choose a role to mention")
                : translate("插入模块", "Insert block")
            }
          >
            <header>
              <Input
                aria-label={translate("搜索模块或角色", "Search blocks or roles")}
                placeholder={
                  menu.kind === "role"
                    ? translate("搜索角色…", "Search roles…")
                    : translate("搜索模块…", "Search blocks…")
                }
                value={query}
                onChange={(e) => {
                  setQuery(e.target.value);
                  setSelected(0);
                }}
                onKeyDown={(e) => {
                  if (e.key === "Escape") setMenu(null);
                  if (e.key === "Enter" && entries[selected]) {
                    e.preventDefault();
                    choose(entries[selected][0]);
                  }
                }}
              />
              <Tool
                icon={X}
                label={translate("关闭模块菜单", "Close block menu")}
                onClick={() => setMenu(null)}
              />
            </header>
            <div role="listbox">
              {entries.map(([id, label, Icon], index) => (
                <Button
                  key={id}
                  role="option"
                  aria-selected={selected === index}
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => choose(id)}
                >
                  <Icon size={16} />
                  {label}
                </Button>
              ))}
              {!entries.length && (
                <p>
                  {menu.kind === "role"
                    ? translate("没有匹配的角色", "No matching roles")
                    : translate("没有匹配的模块", "No matching blocks")}
                </p>
              )}
            </div>
          </div>
        )}
        {!editor.state.selection.empty && editing && !dialog && !menu && (
          <AnchoredPanel editor={editor} revision={tick} className="lde-selection-tools">
            <span>
              {translate(
                "已选 {0} 字符",
                selectedCharacters === 1 ? "Selected {0} character" : "Selected {0} characters",
                selectedCharacters,
              )}
            </span>
            <Tool
              icon={Bold}
              label={translate("选区加粗", "Bold selection")}
              onClick={() => editor.chain().focus().toggleBold().run()}
            />
            {assist && (
              <Button onMouseDown={(e) => e.preventDefault()} onClick={() => openAi("polish")}>
                <Sparkles size={14} />
                {translate("润色", "Polish")}
              </Button>
            )}
            {assist && (
              <Button onMouseDown={(e) => e.preventDefault()} onClick={() => openAi("continue")}>
                <Plus size={14} />
                {translate("续写", "Continue writing")}
              </Button>
            )}
          </AnchoredPanel>
        )}
        {dialog === "link" && (
          <Sheet title={translate("编辑链接", "Edit link")} onClose={close}>
            <form
              onSubmit={(e) => {
                e.preventDefault();
                if (link && !safeUrl(link)) {
                  message(
                    translate(
                      "请输入有效的 http、https 或 mailto 链接",
                      "Enter a valid http, https, or mailto link.",
                    ),
                    "info",
                  );
                  return;
                }
                restore();
                const chain = editor.chain().focus().extendMarkRange("link");
                if (link) chain.setLink({ href: safeUrl(link) }).run();
                else chain.unsetLink().run();
                close();
              }}
            >
              <label>
                {translate("链接地址", "Link address")}
                <Input
                  aria-label={translate("链接地址", "Link address")}
                  value={link}
                  onChange={(e) => setLink(e.target.value)}
                  placeholder="https://"
                />
              </label>
              <footer>
                <Button type="button" onClick={close}>
                  {translate("取消", "Cancel")}
                </Button>
                <Button className="primary" type="submit">
                  {translate("应用链接", "Apply link")}
                </Button>
              </footer>
            </form>
          </Sheet>
        )}
        {["image", "video"].includes(dialog) && (
          <Sheet
            title={
              dialog === "image"
                ? translate("插入图片", "Insert image")
                : translate("插入视频", "Insert video")
            }
            onClose={close}
          >
            <form
              onSubmit={async (e) => {
                e.preventDefault();
                if (uploading) return;
                const url = safeUrl(mediaUrl, true);
                if (!url)
                  return message(
                    translate("请输入有效的媒体地址", "Enter a valid media address."),
                    "info",
                  );
                setUploading(true);
                try {
                  const value = await invoke("editor.asset", {
                    action: "import",
                    url,
                    name: caption || translate("网络媒体", "Online media"),
                  });
                  if (!alive.current) return;
                  restore();
                  editor
                    .chain()
                    .focus()
                    .insertContent({
                      type: "media",
                      attrs: {
                        assetId: value.id,
                        mime: value.mime,
                        name: value.name,
                        caption,
                      },
                    })
                    .run();
                  close();
                } catch (e) {
                  error(e);
                } finally {
                  if (alive.current) setUploading(false);
                }
              }}
            >
              <label>
                {translate("本地文件", "Local file")}
                <input
                  aria-label={translate("上传媒体", "Upload media")}
                  type="file"
                  accept={
                    dialog === "image"
                      ? "image/png,image/jpeg,image/webp,image/gif"
                      : "video/mp4,video/webm,video/quicktime"
                  }
                  disabled={uploading}
                  onChange={(e) => void insertAsset(e.target.files[0])}
                />
              </label>
              <p>
                {translate(
                  "文件保存在客户端统一存储中，不上传到第三方。",
                  "Files are stored by Lumo on this computer and are never uploaded to a third party.",
                )}
              </p>
              <label>
                {translate("或使用媒体链接", "Or use a media link")}
                <Input
                  aria-label={translate("媒体链接", "Media link")}
                  value={mediaUrl}
                  onChange={(e) => setMediaUrl(e.target.value)}
                  placeholder="https://"
                />
              </label>
              <label>
                {translate("说明", "Caption")}
                <Input
                  aria-label={translate("媒体说明", "Media caption")}
                  value={caption}
                  onChange={(e) => setCaption(e.target.value)}
                />
              </label>
              <footer>
                <Button type="button" onClick={close} disabled={uploading}>
                  {translate("取消", "Cancel")}
                </Button>
                <Button className="primary" type="submit" disabled={!mediaUrl || uploading}>
                  {uploading
                    ? translate("正在存储…", "Storing…")
                    : translate("插入链接媒体", "Insert linked media")}
                </Button>
              </footer>
            </form>
          </Sheet>
        )}
        {dialog === "find" && (
          <Sheet title={translate("查找与替换", "Find and replace")} onClose={close}>
            <form
              onSubmit={(e) => {
                e.preventDefault();
                findNext();
              }}
            >
              <label>
                {translate("查找", "Find")}
                <Input
                  aria-label={translate("查找文本", "Find text")}
                  value={find}
                  onChange={(e) => setFind(e.target.value)}
                />
              </label>
              {editing && (
                <label>
                  {translate("替换为", "Replace with")}
                  <Input
                    aria-label={translate("替换文本", "Replacement text")}
                    value={replace}
                    onChange={(e) => setReplace(e.target.value)}
                  />
                </label>
              )}
              <p role="status">
                {matches}
                {translate(" 处匹配", " matches")}
              </p>
              <footer>
                <Button type="submit">{translate("查找下一处", "Find next")}</Button>
                {editing && (
                  <Button type="button" disabled={!find} onClick={() => findNext(true)}>
                    {translate("全部替换", "Replace all")}
                  </Button>
                )}
              </footer>
            </form>
          </Sheet>
        )}
      </div>
      {blockDrag &&
        createPortal(
          <>
            <div
              className="lumo-document-editor lde-drag-preview"
              aria-hidden="true"
              inert
              style={{ left: blockDrag.x, top: blockDrag.y, width: blockDrag.width }}
            >
              <div
                className="lde-prose"
                ref={(node) => {
                  if (node && drag.current)
                    node.replaceChildren(drag.current.preview.cloneNode(true));
                }}
              />
            </div>
            {blockDrag.line && (
              <div className="lde-block-drop-line" aria-hidden="true" style={blockDrag.line} />
            )}
          </>,
          document.body,
        )}
      {dialog === "ai" && (
        <AiSurface
          editorRoot={root}
          mode={ai.mode}
          editor={editor}
          range={aiTarget.current}
          revision={tick}
          title={
            ai.mode === "continue"
              ? translate("续写选中文字", "Continue selected text")
              : translate("润色选中文字", "Polish selected text")
          }
          onClose={() => {
            generation.current++;
            setBusy(false);
            close();
          }}
        >
          <form onSubmit={runAi}>
            {ai.mode === "chat" && (
              <>
                <div className="lde-ai-selectors">
                  <Select
                    label={translate("文档辅助模型", "Document assistant model")}
                    value={profile}
                    options={
                      aiContext.profiles.length
                        ? aiContext.profiles.map((p) => ({
                            value: p.id,
                            label: p.name,
                          }))
                        : [
                            {
                              value: "",
                              label: translate(
                                "请先在客户端配置模型",
                                "Configure a model in the Lumo client first",
                              ),
                            },
                          ]
                    }
                    onValueChange={setProfile}
                  />
                  <Select
                    label={translate("分析角色", "Role")}
                    value={role}
                    options={[
                      { value: "", label: translate("文档助手", "Document assistant") },
                      ...activeRoles.map((r) => ({
                        value: r.id,
                        label: r.name,
                      })),
                    ]}
                    onValueChange={setRole}
                  />
                </div>
                <p className="lde-ai-scope">
                  {ai.scope === "selection"
                    ? translate("仅发送所选文字", "Send selected text")
                    : translate("发送当前文档正文", "Send document contents")}
                  {translate(" · 使用客户端模型配置", " · Uses the model configured in Lumo")}
                </p>
              </>
            )}
            {ai.mode === "chat" && (
              <div className="lde-ai-messages" ref={aiMessages} aria-live="polite">
                {!conversation.length && (
                  <div className="lde-ai-welcome">
                    <Sparkles size={24} />
                    <strong>{translate("一起完善这篇文档", "Improve this document")}</strong>
                    <p>
                      {translate(
                        "可以提问、检查遗漏或描述修改要求。生成后由你确认应用。",
                        "Ask a question, check for gaps, or describe an edit. Review suggestions before applying them.",
                      )}
                    </p>
                  </div>
                )}
                {conversation.map((item, index) => (
                  <div
                    key={index}
                    aria-label={
                      item.role === "assistant" && index === conversation.length - 1
                        ? translate("AI 编辑建议", "AI editing suggestion")
                        : undefined
                    }
                    className={"lde-ai-message " + item.role}
                  >
                    <small>
                      {item.role === "user"
                        ? translate("你", "You")
                        : translate("文档助手", "Document assistant")}
                    </small>
                    <div>
                      {item.role === "assistant" ? (
                        <AiSuggestion value={item.content} />
                      ) : (
                        item.content
                      )}
                    </div>
                    {item.role === "assistant" &&
                      index === conversation.length - 1 &&
                      answer &&
                      !busy && (
                        <div className="lde-ai-reply-actions">
                          <Button type="button" onClick={() => applyAi("append")}>
                            {translate("插入到后面", "Insert after")}
                          </Button>
                          <Button type="button" onClick={() => applyAi("replace")}>
                            {translate("替换全文", "Replace entire document")}
                          </Button>
                        </div>
                      )}
                  </div>
                ))}
                {busy && answer && (
                  <div
                    className="lde-ai-message assistant"
                    aria-label={translate("AI 流式建议", "Streaming AI suggestion")}
                  >
                    <small>{translate("文档助手", "Document assistant")}</small>
                    <AiSuggestion value={answer} />
                  </div>
                )}
                {busy && (
                  <p role="status">
                    <LoaderCircle size={14} className="lde-spin" />
                    {translate(" 正在分析文档…", " Analyzing document…")}
                  </p>
                )}
              </div>
            )}
            {busy && ai.mode === "chat" && (
              <div className="lde-ai-stream-status">
                <span role="status">
                  {answer
                    ? translate("正在输出…", "Writing…")
                    : translate("正在连接模型…", "Connecting to model…")}
                </span>
                <Button type="button" onClick={cancelAi}>
                  {translate("停止生成", "Stop generation")}
                </Button>
              </div>
            )}
            {aiError && (
              <p className="lde-ai-error" role="alert">
                {aiError}
              </p>
            )}
            {ai.mode === "chat" ? (
              <div className="lde-ai-composer">
                <label>
                  <span className="lde-sr-only">{translate("你的要求", "Your request")}</span>
                  <Textarea
                    aria-label={translate("AI 编辑要求", "AI edit request")}
                    value={prompt}
                    onChange={(e) => setPrompt(e.target.value)}
                    placeholder={translate(
                      "描述想法，或提出文档修改要求…",
                      "Describe your idea or request a change…",
                    )}
                  />
                </label>
                <Button
                  type="submit"
                  className="lde-ai-send primary"
                  aria-label={translate("发送", "Send")}
                  disabled={busy || !profile || !prompt.trim()}
                >
                  {busy ? <LoaderCircle size={16} className="lde-spin" /> : <Send size={16} />}
                </Button>
              </div>
            ) : (
              <Textarea
                className="lde-quick-content"
                aria-label={translate("AI 编辑建议", "AI editing suggestion")}
                data-generated={!!answer}
                value={quickContent}
                onChange={(e) => setQuickContent(e.target.value)}
                disabled={busy}
                placeholder={
                  busy
                    ? translate("正在生成内容…", "Generating content…")
                    : translate("在这里调整生成的内容…", "Edit the generated text here…")
                }
              />
            )}
            {ai.mode !== "chat" && (
              <footer>
                <Button
                  type="button"
                  disabled={!handoffPrompt || busy}
                  onClick={async () => {
                    try {
                      await invoke("composer.write", {
                        mode: "append",
                        text: translate(
                          "{0}请协助文档「{1}」：{2}\n\n{3}",
                          "{0}Please help with the document “{1}”: {2}\n\n{3}",
                          role
                            ? "@" +
                                (activeRoles.find((r) => r.id === role)?.name ||
                                  translate("角色", "role")) +
                                " "
                            : "",
                          contextTitle || translate("未命名文档", "Untitled document"),
                          handoffPrompt,
                          ai.scope === "selection"
                            ? editor.state.doc.textBetween(
                                aiTarget.current.from,
                                aiTarget.current.to,
                                "\n",
                              )
                            : plainText(editor.getJSON()),
                        ),
                      });
                      close();
                    } catch (e) {
                      error(e);
                    }
                  }}
                >
                  {translate("交由会话 Agent 处理", "Send to session agent")}
                </Button>
                {!busy && answer && quickContent.trim() && (
                  <>
                    {ai.mode !== "polish" && (
                      <Button type="button" onClick={() => applyAi("append")}>
                        {translate("插入到后面", "Insert after")}
                      </Button>
                    )}
                    {ai.mode !== "continue" && (
                      <Button type="button" onClick={() => applyAi("replace")}>
                        {translate("替换", "Replace ")}
                        {ai.scope === "selection"
                          ? translate("选区", "selection")
                          : translate("全文", "entire document")}
                      </Button>
                    )}
                  </>
                )}
                <Button
                  type="submit"
                  className="primary"
                  aria-busy={busy}
                  disabled={busy || !profile || !prompt.trim()}
                >
                  {busy ? <LoaderCircle size={14} className="lde-spin" /> : <Sparkles size={14} />}{" "}
                  {busy
                    ? translate("生成中…", "Generating…")
                    : ai.mode === "chat"
                      ? translate("发送", "Send")
                      : answer
                        ? translate("重新生成", "Regenerate")
                        : translate("重试生成", "Retry")}
                </Button>
              </footer>
            )}
          </form>
        </AiSurface>
      )}
    </div>
  );
}
function roleDocument(value) {
  return {
    type: "doc",
    content: String(value || "")
      .split("\n")
      .map((line) => {
        const content = [];
        let offset = 0;
        for (const m of line.matchAll(/@\[([^\]]+)\]\(role:([^)]+)\)/g)) {
          if (m.index > offset) content.push({ type: "text", text: line.slice(offset, m.index) });
          content.push({
            type: "roleMention",
            attrs: { id: m[2], label: m[1] },
          });
          offset = m.index + m[0].length;
        }
        if (offset < line.length) content.push({ type: "text", text: line.slice(offset) });
        return { type: "paragraph", content };
      }),
  };
}
function roleValue(doc) {
  const inline = (n) =>
    n.type === "roleMention"
      ? `@[${n.attrs.label}](role:${n.attrs.id})`
      : n.type === "text"
        ? n.text
        : n.type === "hardBreak"
          ? "\n"
          : (n.content || []).map(inline).join("");
  return (doc.content || []).map(inline).join("\n");
}
export function RoleInput({
  value,
  onChange,
  roles = [],
  label = translate("讨论内容", "Discussion"),
  ...props
}) {
  const [menu, setMenu] = useState(null),
    [index, setIndex] = useState(0),
    latest = useRef<any>({});
  const options = roles.filter((r) => r.name.includes(menu?.query || ""));
  const editor = useDocumentEditor({
    content: roleDocument(value),
    placeholder:
      props.placeholder ||
      translate("输入评论，@ 关注角色…", "Write a comment. Use @ to mention a role."),
    label: props["aria-label"] || label,
    onUpdate: ({ editor }) => onChange(roleValue(editor.getJSON())),
    editorProps: {
      attributes: {
        role: "textbox",
        "aria-multiline": "true",
        "aria-label": props["aria-label"] || label,
        id: props.id || "",
        class: "lde-role-prose",
        "data-placeholder":
          props.placeholder ||
          translate("输入讨论，@关注角色…", "Write a comment. Use @ to mention a role."),
      },
    },
  });
  latest.current = { menu, options, index };
  const choose = (r) => {
    if (!editor || !menu) return;
    editor
      .chain()
      .focus()
      .insertContentAt({ from: menu.from, to: menu.to }, [
        { type: "roleMention", attrs: { id: r.id, label: r.name } },
        { type: "text", text: " " },
      ])
      .run();
    setMenu(null);
  };
  const chooseRef = useRef<any>(null);
  chooseRef.current = choose;
  useEffect(() => {
    if (!editor) return;
    const current = roleValue(editor.getJSON());
    if (value !== current) editor.commands.setContent(roleDocument(value), { emitUpdate: false });
  }, [value, editor]);
  useEffect(() => {
    if (!editor) return;
    const change = () => {
      if (editor.view.composing) return;
      const { selection } = editor.state;
      if (!selection.empty) {
        setMenu(null);
        return;
      }
      const text = selection.$from.parent.textBetween(
          0,
          selection.$from.parentOffset,
          "",
          "\ufffc",
        ),
        m = text.match(/@([^\s@]*)$/);
      setMenu(
        m
          ? {
              query: m[1],
              from: selection.from - m[0].length,
              to: selection.from,
            }
          : null,
      );
      setIndex(0);
    };
    editor.on("transaction", change);
    const before = editor.options.editorProps.handleKeyDown;
    editor.setOptions({
      editorProps: {
        ...editor.options.editorProps,
        handleKeyDown: (view, event) => {
          const state = latest.current;
          if (!event.isComposing && state.menu) {
            if (event.key === "Escape") {
              setMenu(null);
              return true;
            }
            if (["ArrowDown", "ArrowUp"].includes(event.key)) {
              setIndex(
                (i) =>
                  (i + (event.key === "ArrowDown" ? 1 : -1) + Math.max(1, state.options.length)) %
                  Math.max(1, state.options.length),
              );
              return true;
            }
            if (event.key === "Enter" && state.options[state.index]) {
              chooseRef.current(state.options[state.index]);
              return true;
            }
          }
          return before?.(view, event) || false;
        },
      },
    });
    return () => {
      editor.off("transaction", change);
      editor.setOptions({
        editorProps: { ...editor.options.editorProps, handleKeyDown: before },
      });
    };
  }, [editor]);
  return (
    <div className="lde-role-input">
      <EditorContent editor={editor} />
      {menu && (
        <div className="lde-role-options" role="listbox">
          {options.map((r, i) => (
            <Button
              key={r.id}
              type="button"
              role="option"
              aria-selected={index === i}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => choose(r)}
            >
              <AtSign size={14} />
              {r.name}
            </Button>
          ))}
          {!options.length && <p>{translate("没有匹配的角色", "No matching roles")}</p>}
        </div>
      )}
    </div>
  );
}
export function mountDocumentEditor({
  parent,
  document,
  value = "",
  onChange,
  onSave = undefined,
  label,
  contextTitle = "",
}) {
  const root = createRoot(parent);
  let instance;
  function Mounted() {
    useUiLocale();
    const editorLabel = label || translate("笔记正文", "Note body");
    const editor = useDocumentEditor({
      content: document || value,
      contentType: document ? "json" : "markdown",
      label: editorLabel,
      onUpdate: ({ editor }) =>
        onChange?.({
          document: editor.getJSON(),
          text: plainText(editor.getJSON()),
          markdown: exportMarkdown(editor),
        }),
    });
    instance = editor;
    return (
      <DocumentEditor
        editor={editor}
        onSave={onSave}
        label={editorLabel}
        contextTitle={contextTitle}
      />
    );
  }
  flushSync(() => root.render(<Mounted />));
  return {
    getValue: () => (instance ? exportMarkdown(instance) : ""),
    getDocument: () => instance?.getJSON(),
    focus: () => instance?.commands.focus(),
    destroy: () => root.unmount(),
  };
}

function exportMarkdown(editor) {
  try {
    return editor.getMarkdown?.() || plainText(editor.getJSON());
  } catch {
    return plainText(editor.getJSON());
  }
}
