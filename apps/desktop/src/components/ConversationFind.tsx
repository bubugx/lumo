import { t as translate } from "../lib/i18n";
import { Button, Input } from "@lumo/ui";
import { ChevronDown, ChevronUp, Search, X } from "lucide-react";
import {
  useCallback,
  useContext,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type RefObject,
} from "react";
import { createPortal } from "react-dom";
import {
  createConversationFinder,
  findResultAt,
  type FindHistory,
  type FindResults,
} from "../lib/conversation-find";
import {
  conversationFindEvent,
  ConversationFindSlot,
  findBlockKey,
} from "../lib/conversation-find-context";
import type { ConversationTextBlock } from "../lib/conversation-source";
import { revealHistoryMessage } from "../lib/message-focus";
import { canReadFullMessage } from "../lib/message-text";
import { useScopeDismiss } from "../lib/overlay-scope";
import "./ConversationFind.less";

type ActiveMatch = NonNullable<ReturnType<typeof findResultAt>>;

export function useConversationFind(
  history: FindHistory,
  host: RefObject<HTMLDivElement | null>,
  readOlder?: (signal: AbortSignal) => Promise<boolean>,
) {
  const [open, setOpen] = useState(false);
  const [value, setValue] = useState("");
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<FindResults>();
  const [selection, setSelection] = useState<{ query: string; match: ActiveMatch }>();
  const [failed, setFailed] = useState(false);
  const slot = useContext(ConversationFindSlot);
  const toolbarId = useId();
  const input = useRef<HTMLInputElement>(null);
  const previousFocus = useRef<HTMLElement | null>(null);
  const composing = useRef(false);
  const finder = useRef<ReturnType<typeof createConversationFinder> | undefined>(undefined);
  const latest = useRef(history);
  latest.current = history;
  const schedule = useRef<() => void>(() => {});
  const close = useCallback(() => {
    composing.current = false;
    setOpen(false);
    setQuery("");
    setResults(undefined);
    setSelection(undefined);
    const previous = previousFocus.current;
    previousFocus.current = null;
    if (previous?.isConnected && previous.getClientRects().length)
      previous.focus({ preventScroll: true });
  }, []);
  useScopeDismiss(close);

  useEffect(() => {
    const show = (event: Event) => {
      const node = host.current;
      if (
        !slot?.current ||
        !node?.getClientRects().length ||
        node.closest("[inert]") ||
        event.defaultPrevented
      )
        return;
      // An embedded support thread should never steal the main conversation shortcut.
      if (node.closest(".embedded-conversation, .app-tools")) return;
      event.preventDefault();
      if (open) {
        input.current?.focus({ preventScroll: true });
        input.current?.select();
        return;
      }
      previousFocus.current =
        document.activeElement instanceof HTMLElement ? document.activeElement : null;
      const selected = window.getSelection();
      const text =
        node.contains(selected?.anchorNode ?? null) && node.contains(selected?.focusNode ?? null)
          ? selected?.toString().trim()
          : "";
      const initial = text && !text.includes("\n") && text.length <= 500 ? text : "";
      setValue(initial);
      setQuery(initial);
      setOpen(true);
    };
    window.addEventListener(conversationFindEvent, show);
    return () => window.removeEventListener(conversationFindEvent, show);
  }, [host, open, slot]);

  useLayoutEffect(() => {
    const container = slot?.current;
    if (!open || !container) return;
    const root = document.documentElement;
    container.classList.add("is-open");
    root.dataset.conversationFind = toolbarId;
    input.current?.focus({ preventScroll: true });
    input.current?.select();
    return () => {
      container.classList.remove("is-open");
      if (root.dataset.conversationFind === toolbarId) delete root.dataset.conversationFind;
    };
  }, [open, slot, toolbarId]);

  useEffect(() => {
    if (!open) return;
    finder.current = createConversationFinder();
    return () => {
      finder.current?.dispose();
      finder.current = undefined;
    };
  }, [open]);

  useEffect(() => {
    if (!open || !query) return;
    const controller = new AbortController();
    const { signal } = controller;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let running = false;
    let scanned: FindHistory | undefined;
    let historyComplete = !readOlder;
    const run = async () => {
      timer = undefined;
      if (signal.aborted || running || scanned === latest.current) return;
      running = true;
      setFailed(false);
      try {
        if (!historyComplete && readOlder) historyComplete = await readOlder(signal);
        signal.throwIfAborted();
        scanned = latest.current;
        const next = await finder.current?.scan(query, scanned, signal);
        if (next && !signal.aborted) {
          next.incomplete ||= !historyComplete;
          setResults(next);
        }
      } catch {
        if (!signal.aborted) setFailed(true);
      } finally {
        running = false;
        if (scanned && scanned !== latest.current) enqueue();
      }
    };
    const enqueue = () => {
      if (signal.aborted || running || timer !== undefined) return;
      timer = setTimeout(() => void run(), 120);
    };
    schedule.current = enqueue;
    enqueue();
    return () => {
      controller.abort();
      clearTimeout(timer);
      schedule.current = () => {};
    };
  }, [open, query, readOlder]);
  useEffect(() => schedule.current(), [history]);

  const current = results?.query === query ? results : undefined;
  const selected = selection?.query === query ? selection.match : undefined;
  const group = selected ? current?.byKey.get(selected.key) : undefined;
  const index =
    group && selected ? group.start + Math.min(selected.occurrence, group.count - 1) : 0;
  const active = current ? findResultAt(current, index) : undefined;
  const move = (direction: number) => {
    if (!current?.total) return;
    const match = findResultAt(current, (index + direction + current.total) % current.total);
    if (match) setSelection({ query, match });
  };

  const activeKey = active?.key;
  const activeMessage = active?.messageId;
  const activeOccurrence = active?.occurrence;
  useLayoutEffect(() => {
    const node = host.current;
    const scroll = node?.closest<HTMLElement>(".conversation-scroll");
    if (!open || !node || !scroll || !activeMessage || !activeKey) return;
    const { source, session, messages } = latest.current;
    const message = messages.find(({ id }) => id === activeMessage);
    const block =
      message && source
        ? (message.blocks as ConversationTextBlock[]).find(
            (block) =>
              findBlockKey(message.id, block.id) === activeKey && canReadFullMessage(block),
          )
        : undefined;
    let waiting = !!(
      source &&
      block &&
      (source.online || source.messageText.cached(activeMessage, block) !== undefined) &&
      source.messageText.get(activeMessage, block)?.text === undefined
    );
    let frame = 0;
    let disposed = false;
    const observer = new MutationObserver(() => place());
    const place = () => {
      if (disposed || waiting || frame) return;
      frame = requestAnimationFrame(() => {
        frame = 0;
        const row = node.querySelector(
          `:scope > article[data-message-id="${CSS.escape(activeMessage)}"]`,
        );
        const match = row?.querySelector<HTMLElement>("[data-conversation-find-active]");
        if (!match) return;
        observer.disconnect();
        const bounds = scroll.getBoundingClientRect();
        const target = match.getBoundingClientRect();
        scroll.scrollTop += target.top - bounds.top - (bounds.height - target.height) / 2;
        const code = match.closest("pre");
        if (code && code.scrollWidth > code.clientWidth) {
          const area = code.getBoundingClientRect();
          if (target.left < area.left || target.right > area.right)
            code.scrollLeft += target.left - area.left - 16;
        }
      });
    };
    observer.observe(node, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ["data-conversation-find-active"],
    });
    const reveal = () => {
      if (disposed) return;
      waiting = false;
      revealHistoryMessage(session.id, activeMessage);
      place();
    };
    if (waiting && source && block) void source.messageText.load(activeMessage, block).then(reveal);
    else reveal();
    return () => {
      disposed = true;
      observer.disconnect();
      cancelAnimationFrame(frame);
    };
  }, [activeKey, activeMessage, activeOccurrence, host, open, query, selection]);

  const status = query
    ? failed
      ? translate("查找失败", "Search failed")
      : !current
        ? translate("查找中…", "Searching…")
        : current.total
          ? `${index + 1} / ${current.total}`
          : translate("无匹配", "No matches")
    : "";
  const toolbar =
    open &&
    slot?.current &&
    createPortal(
      <div
        className="conversation-find"
        role="search"
        aria-label={translate("在当前会话查找消息", "Find messages in this session")}
        onKeyDown={(event) => {
          if (composing.current || event.nativeEvent.isComposing) return;
          if (event.key === "Escape") {
            event.preventDefault();
            event.stopPropagation();
            close();
          } else if (
            (event.key === "Enter" && event.target === input.current) ||
            event.key === "F3"
          ) {
            event.preventDefault();
            event.stopPropagation();
            move(event.shiftKey ? -1 : 1);
          }
        }}
      >
        <div className="lumo-composite-field lumo-search-input lumo-search-focus conversation-find-field">
          <Search size={14} aria-hidden="true" />
          <Input
            ref={input}
            className="lumo-composite-input"
            type="search"
            aria-label={translate("查找会话消息", "Find messages")}
            placeholder={translate("查找会话消息", "Find messages")}
            maxLength={500}
            value={value}
            onCompositionStart={() => (composing.current = true)}
            onCompositionEnd={(event) => {
              composing.current = false;
              setValue(event.currentTarget.value);
              setQuery(event.currentTarget.value.trim());
            }}
            onChange={(event) => {
              setValue(event.target.value);
              if (!composing.current) setQuery(event.target.value.trim());
            }}
          />
        </div>
        <span className="conversation-find-count" role="status">
          {status}
          {current?.incomplete && (
            <small>{translate("部分记录不可用", "Some records are unavailable")}</small>
          )}
        </span>
        <Button
          className="icon-button"
          type="button"
          aria-label={translate("上一个匹配", "Previous match")}
          title={translate("上一个匹配（Shift+Enter）", "Previous match (Shift+Enter)")}
          disabled={!current?.total}
          onClick={() => move(-1)}
        >
          <ChevronUp size={15} />
        </Button>
        <Button
          className="icon-button"
          type="button"
          aria-label={translate("下一个匹配", "Next match")}
          title={translate("下一个匹配（Enter）", "Next match (Enter)")}
          disabled={!current?.total}
          onClick={() => move(1)}
        >
          <ChevronDown size={15} />
        </Button>
        <Button
          className="icon-button"
          type="button"
          aria-label={translate("关闭会话查找", "Close session search")}
          title={translate("关闭查找（Esc）", "Close search (Esc)")}
          onClick={close}
        >
          <X size={15} />
        </Button>
      </div>,
      slot.current,
    );
  return {
    toolbar,
    decoration: current?.total ? { query, blocks: current.byKey, active } : null,
  };
}
