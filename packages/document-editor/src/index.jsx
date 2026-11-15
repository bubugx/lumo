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
import { documentExtensions } from "./extensions.js";
import {
  emptyDocument,
  plainText,
  documentIndex,
  blockRanges,
  moveBlock,
  safeUrl,
} from "./model.js";
export { documentExtensions } from "./extensions.js";
export * from "./model.js";
const invoke = (m, a = {}) => window.lumo.invoke(m, a);
const error = (e) => message(e.message || String(e), "error");
export function useDocumentEditor(options = {}) {
  const ref = useRef(options);
  ref.current = options;
  const [extensions] = useState(() => documentExtensions(options));
  return useEditor({
    extensions,
    content: options.content || emptyDocument(),
    contentType: options.contentType,
    editable: options.editable ?? true,
    editorProps: {
      attributes: {
        "aria-label": options.label || "文档正文",
        class: "lde-prose",
      },
      ...options.editorProps,
    },
    onUpdate: (event) => ref.current.onUpdate?.(event),
    onSelectionUpdate: (event) => ref.current.onSelectionUpdate?.(event),
  });
}
function Tool({ icon: Icon, label, active, onClick, disabled, ...rest }) {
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
  range,
  revision,
  className,
  children,
  onClose,
  title,
  closeLabel = "关闭 AI 辅助",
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
      let bounds = {
        left: 8,
        top: 8,
        right: window.innerWidth - 8,
        bottom: window.innerHeight - 8,
      };
      for (
        let node = parent;
        node && node !== document.body;
        node = node.parentElement
      ) {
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
          bounds.top = Math.min(
            bounds.bottom,
            Math.max(bounds.top, bar.bottom + 6),
          );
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
        Math.min(
          (anchor.left + anchor.right - width) / 2,
          bounds.right - width,
        ),
      );
      const above = anchor.top - height - 8;
      const y = Math.max(
        bounds.top,
        Math.min(
          above >= bounds.top ? above : anchor.bottom + 8,
          bounds.bottom - height,
        ),
      );
      panel.style.left =
        x - base.left + parent.scrollLeft - parent.clientLeft + "px";
      panel.style.top =
        y - base.top + parent.scrollTop - parent.clientTop + "px";
      panel.style.visibility =
        !title && (anchor.bottom < bounds.top || anchor.top > bounds.bottom)
          ? "hidden"
          : "visible";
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
      aria-label={title || "选中文字操作"}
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
export function DocumentSelectionPopover({editor, range, composing = false, onClose, children}) {
  if (!editor || !range) return null;
  return <AnchoredPanel editor={editor} range={range}
    className={"selection-action" + (composing ? " is-compose" : "")}
    title={composing ? "评论选中文字" : undefined}
    closeLabel="关闭划线评论"
    onClose={composing ? onClose : undefined}>
    {children}
  </AnchoredPanel>;
}
function AiSurface({
  editorRoot,
  mode,
  editor,
  range,
  revision,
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
    const header = scope.querySelector(
      ":scope > .detail-nav, :scope > .top, :scope > #test-bar",
    );
    const previous = scope.style.getPropertyValue(
      "--lde-assistant-header-height",
    );
    scope.classList.add("lde-assistant-open");
    const measure = () => {
      scope.dataset.assistantCompact =
        scope.getBoundingClientRect().width < 780 ? "true" : "false";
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
      if (previous)
        scope.style.setProperty("--lde-assistant-header-height", previous);
      else scope.style.removeProperty("--lde-assistant-header-height");
    };
  }, [mode, editorRoot]);
  useEffect(() => {
    if (mode === "chat" && host)
      ref.current?.querySelector("textarea")?.focus();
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
        aria-label="文档 AI 对话"
        onKeyDown={(e) => {
          if (e.key === "Escape" && !e.defaultPrevented) onClose();
        }}
      >
        <header>
          <div>
            <strong>文档 AI 助手</strong>
            <p>围绕当前文档持续讨论与修改</p>
          </div>
          <Tool icon={X} label="关闭 AI 辅助" onClick={onClose} />
        </header>
        {children}
      </aside>
    </div>,
    host,
  );
}

function Sheet({ title, onClose, children }) {
  const ref = useRef();
  useEffect(() => {
    const before = document.activeElement;
    ref.current?.querySelector("input,textarea,button")?.focus();
    return () => before?.focus?.();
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
          <Tool icon={X} label="关闭编辑弹窗" onClick={onClose} />
        </header>
        {isValidElement(children) && children.type === "form"
          ? cloneElement(
              children,
              {},
              <div className="lde-sheet-body">
                {Children.toArray(children.props.children).filter(
                  (c) => !isValidElement(c) || c.type !== "footer",
                )}
              </div>,
              Children.toArray(children.props.children).filter(
                (c) => isValidElement(c) && c.type === "footer",
              ),
            )
          : children}
      </section>
    </div>
  );
}
const inserts = [
  ["paragraph", "文本", PanelTop],
  ["heading", "标题", PanelTop],
  ["bulletList", "无序列表", List],
  ["orderedList", "有序列表", ListOrdered],
  ["taskList", "任务清单", ListTodo],
  ["blockquote", "引用", Quote],
  ["codeBlock", "代码块", FileCode],
  ["table", "表格", Table2],
  ["callout", "提示模块", Highlighter],
  ["toggleBlock", "折叠模块", ChevronDown],
  ["columns", "双栏排版", Columns2],
  ["horizontalRule", "分隔线", Minus],
  ["image", "图片", ImagePlus],
  ["video", "视频", Video],
  ["role", "关注角色", AtSign],
  ["ai", "AI 辅助", Sparkles],
];
const paragraph = (text) => ({
  type: "paragraph",
  ...(text ? { content: [{ type: "text", text }] } : {}),
});
export function DocumentEditor({
  editor,
  roles = [],
  assist = true,
  onSave,
  label = "文档正文",
  contextTitle = "",
  onMention,
  toolbarContainer,
}) {
  const renderToolbar = node => toolbarContainer ? createPortal(node, toolbarContainer) : node;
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
  const root = useRef(),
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
    current = useRef({});
  const activeRoles = roles.length ? roles : aiContext.roles || [];
  const cancelAi = () => {
    if (aiRequest.current) { void invoke("editor.cancel",{requestId:aiRequest.current}).catch(()=>{}); aiRequest.current=null; }
    generation.current++; setBusy(false);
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
      : inserts.filter((x) => assist || x[0] !== "ai")
  ).filter((x) => x[1].toLowerCase().includes(query.toLowerCase()));
  current.current = { menu, entries, selected, onSave };
  const restore = () => {
    if (savedRange.current)
      editor.commands.setTextSelection(savedRange.current);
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
      if(aiRequest.current) void invoke("editor.cancel",{requestId:aiRequest.current}).catch(()=>{});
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
            (v +
              (event.key === "ArrowDown" ? 1 : -1) +
              Math.max(1, state.entries.length)) %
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
        handleKeyDown: (view, event) =>
          key(view, event) || previous?.(view, event) || false,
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
    if (aiMessages.current)
      aiMessages.current.scrollTop = aiMessages.current.scrollHeight;
  }, [conversation.length, busy]);
  const chooseRef = useRef();
  chooseRef.current = choose;
  if (!editor)
    return (
      <div className="lde-loading" role="status">
        加载编辑器…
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
    const nodes = rows.map(row => editor.view.nodeDOM(row.pos));
    const canvas = root.current.querySelector(".lde-canvas").getBoundingClientRect();
    const prose = editor.view.dom.getBoundingClientRect();
    let slot = nodes.findIndex(node => {
      const rect = node.getBoundingClientRect();
      return session.y < (rect.top + rect.bottom) / 2;
    });
    if (slot < 0) slot = nodes.length;
    session.slot = slot;
    session.valid = session.x >= canvas.left - 32 && session.x <= canvas.right + 32 &&
      session.y >= canvas.top - 20 && session.y <= canvas.bottom + 20;
    const target = nodes[Math.min(slot, nodes.length - 1)].getBoundingClientRect();
    setBlockDrag({
      x: session.x + 16, y: session.y + 12,
      width: Math.min(session.width, 600),
      line: session.valid ? {left: prose.left, top: slot === nodes.length ? target.bottom : target.top, width: prose.width} : null,
    });
  }
  function startBlockDrag(event) {
    if (event.button !== 0 || !editor.isEditable) return;
    event.preventDefault();
    suppressBlockClick.current = false;
    const row = blockRanges(editor.state.doc)[block.index];
    const element = editor.view.nodeDOM(row.pos);
    drag.current = {
      index: block.index, pointerId: event.pointerId, handle: event.currentTarget,
      element, preview: element.cloneNode(true), doc: editor.state.doc,
      width: element.getBoundingClientRect().width,
      startX: event.clientX, startY: event.clientY, x: event.clientX, y: event.clientY,
      active: false, frame: 0,
    };
    event.currentTarget.setPointerCapture(event.pointerId);
  }
  function moveBlockDrag(event) {
    const session = drag.current;
    if (!session || session.pointerId !== event.pointerId) return;
    session.x = event.clientX; session.y = event.clientY;
    if (!session.active && Math.hypot(session.x - session.startX, session.y - session.startY) < 5) return;
    event.preventDefault();
    if (!session.active) {
      session.active = true;
      suppressBlockClick.current = true;
      setBlockMenu(false);
      let scroller = root.current;
      while (scroller && !(scroller.scrollHeight > scroller.clientHeight && /auto|scroll/.test(getComputedStyle(scroller).overflowY))) scroller = scroller.parentElement;
      session.scroller = scroller;
      const scroll = () => {
        if (drag.current !== session) return;
        if (session.scroller) {
          const rect = session.scroller.getBoundingClientRect();
          const speed = session.y < rect.top + 48 ? -12 : session.y > rect.bottom - 48 ? 12 : 0;
          if (speed) {session.scroller.scrollTop += speed; updateBlockDrag(session);}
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
  function openAi(action = "自定义") {
    capture();
    aiTarget.current = { ...savedRange.current };
    aiBase.current = JSON.stringify(editor.getJSON());
    aiHistory.current = [];
    const mode =
      action === "自定义"
        ? "chat"
        : action.includes("继续")
          ? "continue"
          : "polish";
    setAi({
      mode,
      automatic: mode !== "chat",
      scope:
        mode === "chat" || editor.state.selection.empty
          ? "document"
          : "selection",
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
    setPrompt(action === "自定义" ? "" : action);
    setAnswer("");
    setMenu(null);
    setDialog("ai");
  }
  function choose(id) {
    const selection = current.current.menu;
    if (selection?.from !== undefined)
      editor
        .chain()
        .focus()
        .deleteRange({ from: selection.from, to: selection.to })
        .run();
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
    else if (id === "table")
      c.insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run();
    else if (id === "horizontalRule") c.setHorizontalRule().run();
    else if (
      [
        "bulletList",
        "orderedList",
        "taskList",
        "blockquote",
        "codeBlock",
      ].includes(id)
    )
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
                { type: "column", content: [paragraph("左栏内容")] },
                { type: "column", content: [paragraph("右栏内容")] },
              ],
            }
          : {
              type: id,
              content: [paragraph(id === "callout" ? "提示内容" : "模块内容")],
            },
      ).run();
  }
  function locateBlock(event) {
    if (!editing || drag.current !== null || blockMenu || event.target.closest(".lde-block-handle")) return;
    const prose = root.current.querySelector(".tiptap");
    if (!prose) return;
    let el = event.target.closest(".tiptap > *");
    if (!el || el.parentNode !== prose) return;
    const index = [...prose.children].indexOf(el);
    const node = editor.state.doc.child(index);
    if (
      node.type.name === "paragraph" &&
      node.content.size === 0 &&
      !editor.isFocused
    ) {
      setBlock(null);
      setBlockMenu(false);
      return;
    }
    const base = root.current.getBoundingClientRect();
    const b = blockRanges(editor.state.doc)[index];
    const line = editor.view.coordsAtPos(
      Math.min(b.pos + (node.isLeaf ? 0 : 1), editor.state.doc.content.size),
    );
    const top =
      (line.top + line.bottom) / 2 - 16 - base.top + root.current.scrollTop;
    if (block?.index !== index) setBlockMenu(false);
    setBlock((old) =>
      old?.index === index && Math.abs(old.top - top) < 0.5
        ? old
        : { index, top },
    );
  }

  async function insertAsset(file) {
    if (!file) return;
    if (
      !/^(image\/(png|jpeg|webp|gif)|video\/(mp4|webm|quicktime))$/.test(
        file.type,
      )
    )
      return message("支持 PNG、JPEG、WebP、GIF、MP4、WebM 和 MOV", "info");
    if (file.size > 24 * 1024 * 1024)
      return message("单个媒体文件最多 24 MB", "info");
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
  async function runAi(e) {
    e?.preventDefault();
    if (busy || !prompt.trim()) return;
    const gen = ++generation.current;
    setBusy(true);
    setAnswer("");
    if (ai.mode !== "chat") setQuickContent("");
    setAiError("");
    if (ai.mode === "chat") {
      aiBase.current = JSON.stringify(editor.getJSON());
      setConversation((items) => [
        ...items,
        { role: "user", content: prompt.trim() },
      ]);
      setPrompt("");
    }
    const requestId=crypto.randomUUID();aiRequest.current=requestId;
    let streamed="",frame=0;
    const renderStream=()=>{frame=0;if(!alive.current||gen!==generation.current)return;setAnswer(streamed);if(ai.mode!=="chat")setQuickContent(streamed);};
    const off=window.lumo.on("editor.assist.delta", event=>{
      if(event?.requestId!==requestId||!alive.current||gen!==generation.current)return;
      streamed+=event.delta||"";if(!frame)frame=requestAnimationFrame(renderStream);
    });
    try {
      const value = await invoke("editor.assist", {
        requestId,
        profileId: profile,
        roleId: role,
        prompt: prompt.trim(),
        text:
          ai.scope === "selection"
            ? editor.state.doc.textBetween(
                aiTarget.current.from,
                aiTarget.current.to,
                "\n",
              )
            : plainText(editor.getJSON()),
        title: contextTitle,
        history: aiHistory.current.slice(-6),
      });
      if (!alive.current || gen !== generation.current) return;
      setAnswer(value.text);
      if (ai.mode !== "chat") setQuickContent(value.text);
      if (ai.mode === "chat")
        setConversation((items) => [
          ...items,
          { role: "assistant", content: value.text },
        ]);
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
      off();if(frame)cancelAnimationFrame(frame);
      if(aiRequest.current===requestId)aiRequest.current=null;
      if (alive.current && gen === generation.current) setBusy(false);
    }
  }
  function applyAi(mode) {
    if (JSON.stringify(editor.getJSON()) !== aiBase.current) {
      message("文档已变化，请基于最新内容重新生成，当前建议已保留", "info");
      return;
    }
    const range = aiTarget.current,
      from = ai.scope === "document" ? 0 : range.from,
      to = ai.scope === "document" ? editor.state.doc.content.size : range.to;
    const content = editor.markdown.parse(
      ai.mode === "chat" ? answer : quickContent,
    ).content;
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
      for (const hit of [...hits].reverse())
        tr.insertText(replace, hit.from, hit.to);
      editor.view.dispatch(tr);
      return;
    }
    const hit =
      hits.find((h) => h.from > editor.state.selection.from) || hits[0];
    if (hit)
      editor.chain().focus().setTextSelection(hit).scrollIntoView().run();
  }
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
        {editing && renderToolbar(
          <div className="lde-toolbar" role="toolbar" aria-label="正文格式">
            <Tool
              icon={Undo2}
              label="撤销编辑"
              disabled={!editor.can().undo()}
              onClick={() => editor.chain().focus().undo().run()}
            />
            <Tool
              icon={Redo2}
              label="重做编辑"
              disabled={!editor.can().redo()}
              onClick={() => editor.chain().focus().redo().run()}
            />
            <i />
            <Select
              label="段落样式"
              value={
                editor.isActive("heading")
                  ? "h" + editor.getAttributes("heading").level
                  : "p"
              }
              options={[
                { value: "p", label: "正文" },
                ...[1, 2, 3, 4].map((v) => ({
                  value: "h" + v,
                  label: v + " 级标题",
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
              label="字体"
              value={editor.getAttributes("textStyle").fontFamily || "system"}
              options={[
                { value: "system", label: "默认字体" },
                { value: "serif", label: "宋体 / 衬线" },
                { value: "monospace", label: "等宽字体" },
              ]}
              onValueChange={(v) =>
                v === "system"
                  ? editor.chain().focus().unsetFontFamily().run()
                  : editor.chain().focus().setFontFamily(v).run()
              }
            />
            <Select
              label="字号"
              value={editor.getAttributes("textStyle").fontSize || "16px"}
              options={[
                "12px",
                "14px",
                "16px",
                "18px",
                "20px",
                "24px",
                "32px",
              ].map((v) => ({ value: v, label: v.slice(0, -2) }))}
              onValueChange={(v) => editor.chain().focus().setFontSize(v).run()}
            />
            <i />
            {[
              [Bold, "加粗", "bold", "toggleBold"],
              [Italic, "斜体", "italic", "toggleItalic"],
              [Underline, "下划线", "underline", "toggleUnderline"],
              [Strikethrough, "删除线", "strike", "toggleStrike"],
              [Code, "行内代码", "code", "toggleCode"],
              [SuperIcon, "上标", "superscript", "toggleSuperscript"],
              [SubIcon, "下标", "subscript", "toggleSubscript"],
            ].map(([Icon, title, name, command]) => (
              <Tool
                key={name}
                icon={Icon}
                label={title}
                active={editor.isActive(name)}
                onClick={() => editor.chain().focus()[command]().run()}
              />
            ))}
            <Select
              label="文字颜色"
              value={editor.getAttributes("textStyle").color || "default"}
              options={[
                { value: "default", label: "文字色" },
                { value: "#d14343", label: "红色" },
                { value: "#2766cf", label: "蓝色" },
                { value: "#397a54", label: "绿色" },
                { value: "#8b55ba", label: "紫色" },
              ]}
              onValueChange={(v) =>
                v === "default"
                  ? editor.chain().focus().unsetColor().run()
                  : editor.chain().focus().setColor(v).run()
              }
            />
            <Tool
              icon={Highlighter}
              label="高亮"
              active={editor.isActive("highlight")}
              onClick={() =>
                editor
                  .chain()
                  .focus()
                  .toggleHighlight({ color: "#fff1a8" })
                  .run()
              }
            />
            <i />
            {[
              [AlignLeft, "左对齐", "left"],
              [AlignCenter, "居中", "center"],
              [AlignRight, "右对齐", "right"],
              [AlignJustify, "两端对齐", "justify"],
            ].map(([Icon, label, value]) => (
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
              label="编辑链接"
              active={editor.isActive("link")}
              onClick={() => {
                capture();
                setLink(editor.getAttributes("link").href || "");
                setDialog("link");
              }}
            />
            <Tool
              icon={Search}
              label="查找与替换"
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
              插入
            </Button>
            {assist && (
              <Button
                className="lde-ai-button"
                type="button"
                aria-pressed={dialog === "ai" && ai?.mode === "chat"}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() =>
                  dialog === "ai" && ai?.mode === "chat" ? close() : openAi()
                }
              >
                <Sparkles size={15} />
                AI 辅助
              </Button>
            )}
          </div>
        )}
        {editing && editor.isActive("table") && (
          <div className="lde-table-tools" role="toolbar" aria-label="表格操作">
            {[
              ["增加行", "addRowAfter"],
              ["增加列", "addColumnAfter"],
              ["删除行", "deleteRow"],
              ["删除列", "deleteColumn"],
              ["合并单元格", "mergeCells"],
              ["拆分单元格", "splitCell"],
              ["删除表格", "deleteTable"],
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
            <span>媒体宽度</span>
            {["50%", "75%", "100%"].map((width) => (
              <Button
                key={width}
                onClick={() =>
                  editor
                    .chain()
                    .focus()
                    .updateAttributes("media", { width })
                    .run()
                }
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
              aria-label="拖动或管理内容块"
              title="拖动排序，点击管理模块"
              aria-expanded={blockMenu}
              aria-haspopup="menu"
              onPointerDown={startBlockDrag}
              onPointerMove={moveBlockDrag}
              onPointerUp={finishBlockDrag}
              onPointerCancel={cancelBlockDrag}
              onLostPointerCapture={() => { if (drag.current) cancelBlockDrag(); }}
              onClick={event => {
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
                    "上移块",
                    () => moveBlock(editor, block.index, block.index - 1),
                  ],
                  [
                    ChevronDown,
                    "下移块",
                    () => moveBlock(editor, block.index, block.index + 1),
                  ],
                  [
                    Copy,
                    "复制块",
                    () => {
                      const b = blockRanges(editor.state.doc)[block.index];
                      editor
                        .chain()
                        .focus()
                        .insertContentAt(b.end, b.node.toJSON())
                        .run();
                    },
                  ],
                  [
                    Trash2,
                    "删除块",
                    () => {
                      const b = blockRanges(editor.state.doc)[block.index];
                      editor
                        .chain()
                        .focus()
                        .deleteRange({ from: b.pos, to: b.end })
                        .run();
                    },
                  ],
                ].map(([Icon, title, action]) => (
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
            aria-label={menu.kind === "role" ? "选择关注角色" : "插入模块"}
          >
            <header>
              <Input
                aria-label="搜索模块或角色"
                placeholder={menu.kind === "role" ? "搜索角色…" : "搜索模块…"}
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
                label="关闭模块菜单"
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
                <p>没有匹配的{menu.kind === "role" ? "角色" : "模块"}</p>
              )}
            </div>
          </div>
        )}
        {!editor.state.selection.empty && editing && !dialog && !menu && (
          <AnchoredPanel
            editor={editor}
            revision={tick}
            className="lde-selection-tools"
          >
            <span>
              已选 {editor.state.selection.to - editor.state.selection.from}{" "}
              字符
            </span>
            <Tool
              icon={Bold}
              label="选区加粗"
              onClick={() => editor.chain().focus().toggleBold().run()}
            />
            {assist && (
              <Button
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => openAi("润色并保留原意")}
              >
                <Sparkles size={14} />
                润色
              </Button>
            )}
            {assist && (
              <Button
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => openAi("根据选中文字继续写作")}
              >
                <Plus size={14} />
                续写
              </Button>
            )}
          </AnchoredPanel>
        )}
        {dialog === "link" && (
          <Sheet title="编辑链接" onClose={close}>
            <form
              onSubmit={(e) => {
                e.preventDefault();
                if (link && !safeUrl(link)) {
                  message("请输入有效的 http、https 或 mailto 链接", "info");
                  return;
                }
                restore();
                link
                  ? editor
                      .chain()
                      .focus()
                      .extendMarkRange("link")
                      .setLink({ href: safeUrl(link) })
                      .run()
                  : editor
                      .chain()
                      .focus()
                      .extendMarkRange("link")
                      .unsetLink()
                      .run();
                close();
              }}
            >
              <label>
                链接地址
                <Input
                  aria-label="链接地址"
                  value={link}
                  onChange={(e) => setLink(e.target.value)}
                  placeholder="https://"
                />
              </label>
              <footer>
                <Button type="button" onClick={close}>
                  取消
                </Button>
                <Button className="primary" type="submit">
                  应用链接
                </Button>
              </footer>
            </form>
          </Sheet>
        )}
        {["image", "video"].includes(dialog) && (
          <Sheet
            title={dialog === "image" ? "插入图片" : "插入视频"}
            onClose={close}
          >
            <form
              onSubmit={async (e) => {
                e.preventDefault();
                if (uploading) return;
                const url = safeUrl(mediaUrl, true);
                if (!url) return message("请输入有效的媒体地址", "info");
                setUploading(true);
                try {
                  const value = await invoke("editor.asset", {
                    action: "import",
                    url,
                    name: caption || "网络媒体",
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
                本地文件
                <input
                  aria-label="上传媒体"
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
              <p>文件保存在客户端统一存储中，不上传到第三方。</p>
              <label>
                或使用媒体链接
                <Input
                  aria-label="媒体链接"
                  value={mediaUrl}
                  onChange={(e) => setMediaUrl(e.target.value)}
                  placeholder="https://"
                />
              </label>
              <label>
                说明
                <Input
                  aria-label="媒体说明"
                  value={caption}
                  onChange={(e) => setCaption(e.target.value)}
                />
              </label>
              <footer>
                <Button type="button" onClick={close} disabled={uploading}>
                  取消
                </Button>
                <Button
                  className="primary"
                  type="submit"
                  disabled={!mediaUrl || uploading}
                >
                  {uploading ? "正在存储…" : "插入链接媒体"}
                </Button>
              </footer>
            </form>
          </Sheet>
        )}
        {dialog === "find" && (
          <Sheet title="查找与替换" onClose={close}>
            <form
              onSubmit={(e) => {
                e.preventDefault();
                findNext();
              }}
            >
              <label>
                查找
                <Input
                  aria-label="查找文本"
                  value={find}
                  onChange={(e) => setFind(e.target.value)}
                />
              </label>
              {editing && (
                <label>
                  替换为
                  <Input
                    aria-label="替换文本"
                    value={replace}
                    onChange={(e) => setReplace(e.target.value)}
                  />
                </label>
              )}
              <p role="status">{matches} 处匹配</p>
              <footer>
                <Button type="submit">查找下一处</Button>
                {editing && (
                  <Button
                    type="button"
                    disabled={!find}
                    onClick={() => findNext(true)}
                  >
                    全部替换
                  </Button>
                )}
              </footer>
            </form>
          </Sheet>
        )}
      </div>
      {blockDrag && createPortal(<>
        <div className="lumo-document-editor lde-drag-preview" aria-hidden="true" inert style={{left:blockDrag.x,top:blockDrag.y,width:blockDrag.width}}>
          <div className="lde-prose" ref={node => {if (node && drag.current) node.replaceChildren(drag.current.preview.cloneNode(true));}} />
        </div>
        {blockDrag.line && <div className="lde-block-drop-line" aria-hidden="true" style={blockDrag.line} />}
      </>, document.body)}
      {dialog === "ai" && (
        <AiSurface
          editorRoot={root}
          mode={ai.mode}
          editor={editor}
          range={aiTarget.current}
          revision={tick}
          title={ai.mode === "continue" ? "续写选中文字" : "润色选中文字"}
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
                    label="文档辅助模型"
                    value={profile}
                    options={
                      aiContext.profiles.length
                        ? aiContext.profiles.map((p) => ({
                            value: p.id,
                            label: p.name,
                          }))
                        : [{ value: "", label: "请先在客户端配置模型" }]
                    }
                    onValueChange={setProfile}
                  />
                  <Select
                    label="分析角色"
                    value={role}
                    options={[
                      { value: "", label: "文档助手" },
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
                    ? "仅发送所选文字"
                    : "发送当前文档正文"}{" "}
                  · 使用客户端模型配置
                </p>
              </>
            )}
            {ai.mode === "chat" && (
              <div
                className="lde-ai-messages"
                ref={aiMessages}
                aria-live="polite"
              >
                {!conversation.length && (
                  <div className="lde-ai-welcome">
                    <Sparkles size={24} />
                    <strong>一起完善这篇文档</strong>
                    <p>
                      可以提问、检查遗漏或描述修改要求。生成后由你确认应用。
                    </p>
                  </div>
                )}
                {conversation.map((item, index) => (
                  <div
                    key={index}
                    aria-label={
                      item.role === "assistant" &&
                      index === conversation.length - 1
                        ? "AI 编辑建议"
                        : undefined
                    }
                    className={"lde-ai-message " + item.role}
                  >
                    <small>{item.role === "user" ? "你" : "文档助手"}</small>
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
                          <Button
                            type="button"
                            onClick={() => applyAi("append")}
                          >
                            插入到后面
                          </Button>
                          <Button
                            type="button"
                            onClick={() => applyAi("replace")}
                          >
                            替换全文
                          </Button>
                        </div>
                      )}
                  </div>
                ))}
                {busy && answer && <div className="lde-ai-message assistant" aria-label="AI 流式建议"><small>文档助手</small><AiSuggestion value={answer}/></div>}
                {busy && (
                  <p role="status">
                    <LoaderCircle size={14} className="lde-spin" />{" "}
                    正在分析文档…
                  </p>
                )}
              </div>
            )}
            {busy && ai.mode === "chat" && <div className="lde-ai-stream-status"><span role="status">{answer ? "正在输出…" : "正在连接模型…"}</span><Button type="button" onClick={cancelAi}>停止生成</Button></div>}
            {aiError && (
              <p className="lde-ai-error" role="alert">
                {aiError}
              </p>
            )}
            {ai.mode === "chat" ? (
              <div className="lde-ai-composer">
                <label>
                  <span className="lde-sr-only">你的要求</span>
                  <Textarea
                    aria-label="AI 编辑要求"
                    value={prompt}
                    onChange={(e) => setPrompt(e.target.value)}
                    placeholder="描述想法，或提出文档修改要求…"
                  />
                </label>
                <Button
                  type="submit"
                  className="lde-ai-send primary"
                  aria-label="发送"
                  disabled={busy || !profile || !prompt.trim()}
                >
                  {busy ? (
                    <LoaderCircle size={16} className="lde-spin" />
                  ) : (
                    <Send size={16} />
                  )}
                </Button>
              </div>
            ) : (
              <Textarea
                className="lde-quick-content"
                aria-label="AI 编辑建议"
                data-generated={!!answer}
                value={quickContent}
                onChange={(e) => setQuickContent(e.target.value)}
                disabled={busy}
                placeholder={busy ? "正在生成内容…" : "在这里调整生成的内容…"}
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
                        text: `${role ? "@" + (activeRoles.find((r) => r.id === role)?.name || "角色") + " " : ""}请协助文档「${contextTitle || "未命名文档"}」：${handoffPrompt}\n\n${ai.scope === "selection" ? editor.state.doc.textBetween(aiTarget.current.from, aiTarget.current.to, "\n") : plainText(editor.getJSON())}`,
                      });
                      close();
                    } catch (e) {
                      error(e);
                    }
                  }}
                >
                  交由会话 Agent 处理
                </Button>
                {!busy && answer && quickContent.trim() && (
                  <>
                    {ai.mode !== "polish" && (
                      <Button type="button" onClick={() => applyAi("append")}>
                        插入到后面
                      </Button>
                    )}
                    {ai.mode !== "continue" && (
                      <Button type="button" onClick={() => applyAi("replace")}>
                        替换{ai.scope === "selection" ? "选区" : "全文"}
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
                  {busy ? (
                    <LoaderCircle size={14} className="lde-spin" />
                  ) : (
                    <Sparkles size={14} />
                  )}{" "}
                  {busy
                    ? "生成中…"
                    : ai.mode === "chat"
                      ? "发送"
                      : answer
                        ? "重新生成"
                        : "重试生成"}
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
          if (m.index > offset)
            content.push({ type: "text", text: line.slice(offset, m.index) });
          content.push({
            type: "roleMention",
            attrs: { id: m[2], label: m[1] },
          });
          offset = m.index + m[0].length;
        }
        if (offset < line.length)
          content.push({ type: "text", text: line.slice(offset) });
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
  label = "讨论内容",
  ...props
}) {
  const [menu, setMenu] = useState(null),
    [index, setIndex] = useState(0),
    latest = useRef({});
  const options = roles.filter((r) => r.name.includes(menu?.query || ""));
  const editor = useDocumentEditor({
    content: roleDocument(value),
    placeholder: props.placeholder || "输入评论，@ 关注角色…",
    label: props["aria-label"] || label,
    onUpdate: ({ editor }) => onChange(roleValue(editor.getJSON())),
    editorProps: {
      attributes: {
        role: "textbox",
        "aria-multiline": "true",
        "aria-label": props["aria-label"] || label,
        id: props.id || "",
        class: "lde-role-prose",
        "data-placeholder": props.placeholder || "输入讨论，@关注角色…",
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
  const chooseRef = useRef();
  chooseRef.current = choose;
  useEffect(() => {
    if (!editor) return;
    const current = roleValue(editor.getJSON());
    if (value !== current)
      editor.commands.setContent(roleDocument(value), { emitUpdate: false });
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
                  (i +
                    (event.key === "ArrowDown" ? 1 : -1) +
                    Math.max(1, state.options.length)) %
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
          {!options.length && <p>没有匹配的角色</p>}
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
  onSave,
  label = "笔记正文",
  contextTitle = "",
}) {
  const root = createRoot(parent);
  let instance;
  function Mounted() {
    const editor = useDocumentEditor({
      content: document || value,
      contentType: document ? "json" : "markdown",
      label,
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
        label={label}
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
