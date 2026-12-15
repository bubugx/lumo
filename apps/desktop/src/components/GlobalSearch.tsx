import { Button, Input } from "@lumo/ui";
import {
  ArrowUpRight,
  Clock3,
  FileText,
  MessageSquare,
  Puzzle,
  Search,
  Settings2,
} from "lucide-react";
import { useDeferredValue, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useShallow } from "zustand/react/shallow";
import { matchConversation } from "../lib/conversation-search";
import {
  clientSearchEntries,
  searchCategories,
  searchClientEntries,
  sessionSearchEntry,
  type SearchCategory,
  type SearchEntry,
  type SearchTarget,
} from "../lib/global-search";
import type { NavigationSession } from "../lib/navigation-sessions";
import { useHub } from "../lib/store";
import { Modal } from "./Modal";
import { preparePluginOverlay } from "../lib/plugins/overlay";

const icons = {
  session: MessageSquare,
  feature: Settings2,
  plugin: Puzzle,
  resource: FileText,
  schedule: Clock3,
};
const categories = searchCategories.filter((category) => category.id !== "all");

export function GlobalSearch({
  sessions,
  onClose,
  onSelect,
  request = 0,
}: {
  sessions: NavigationSession[];
  onClose: () => void;
  onSelect: (target: SearchTarget) => void;
  request?: number;
}) {
  const [open, setOpen] = useState(true);
  const [prepared, setPrepared] = useState(false);
  const closing = useRef<(() => void) | undefined>(undefined);
  useEffect(() => {
    closing.current = undefined;
    setOpen(true);
  }, [request]);
  useLayoutEffect(() => {
    let active = true;
    void preparePluginOverlay().then(() => {
      if (active) setPrepared(true);
    });
    return () => {
      active = false;
    };
  }, []);
  const [query, setQuery] = useState("");
  const deferred = useDeferredValue(query.trim());
  const [category, setCategory] = useState<SearchCategory>("all");
  const [active, setActive] = useState("");
  const list = useRef<HTMLDivElement>(null);
  const previousFocus = useRef(document.activeElement);
  const data = useHub(
    useShallow((state) => ({
      plugins: state.plugins,
      resources: state.resources,
      schedules: state.schedules,
      workspaces: state.workspaces,
    })),
  );
  const entries = useMemo(() => clientSearchEntries(data), [data]);
  const matches = useMemo(() => searchClientEntries(entries, deferred), [entries, deferred]);
  const [conversationMatches, setConversationMatches] = useState<{
    query: string;
    ids: Set<string>;
  }>();
  useEffect(() => {
    if (!deferred) return;
    const snapshot = useHub.getState().sessions,
      match = matchConversation(deferred),
      ids = new Set<string>();
    let index = 0,
      timer: ReturnType<typeof setTimeout>;
    const scan = () => {
      const deadline = performance.now() + 5;
      while (index < snapshot.length) {
        const session = snapshot[index++];
        if (match(session)) ids.add(session.id);
        if (performance.now() >= deadline) break;
      }
      if (index < snapshot.length) timer = setTimeout(scan, 0);
      else setConversationMatches({ query: deferred, ids });
    };
    timer = setTimeout(scan, 0);
    return () => clearTimeout(timer);
  }, [deferred, sessions]);
  const chats = useMemo(
    () =>
      sessions
        .filter(
          (session) =>
            !session.archivedAt &&
            !session.scheduleId &&
            (!deferred ||
              (conversationMatches?.query === deferred && conversationMatches.ids.has(session.id))),
        )
        .sort((a, b) => b.activity - a.activity)
        .map((session) => sessionSearchEntry(session, data.workspaces)),
    [sessions, data.workspaces, deferred, conversationMatches],
  );
  const groups = useMemo(
    () =>
      categories.map((item) => ({
        ...item,
        entries:
          item.id === "session" ? chats : matches.filter((entry) => entry.category === item.id),
      })),
    [chats, matches],
  );
  const visibleGroups = groups.filter((group) => category === "all" || group.id === category);
  const visible = visibleGroups.flatMap((group) =>
    category === "all" ? group.entries.slice(0, 6) : group.entries.slice(0, 100),
  );
  const activeId = visible.some((entry) => entry.id === active) ? active : visible[0]?.id;
  const scanning = !!deferred && conversationMatches?.query !== deferred;
  const pending = query.trim() !== deferred;
  useEffect(() => {
    list.current
      ?.querySelector<HTMLElement>("[aria-selected=true]")
      ?.scrollIntoView({ block: "nearest" });
  }, [activeId]);
  const close = (action: () => void) => {
    if (closing.current) return;
    closing.current = action;
    setOpen(false);
  };
  const select = (entry: SearchEntry) => close(() => onSelect(entry.target));
  const dismiss = () => {
    close(() => {
      onClose();
      requestAnimationFrame(() => {
        if (previousFocus.current instanceof HTMLElement && previousFocus.current.isConnected)
          previousFocus.current.focus({ preventScroll: true });
      });
    });
  };
  return (
    <Modal
      title="全局搜索"
      className="global-search-modal"
      overlayClassName="global-search-shade"
      open={open}
      preparing={!prepared}
      onClose={dismiss}
      onExitComplete={() => {
        const action = closing.current;
        closing.current = undefined;
        action?.();
      }}
    >
      <div className="global-search-field lumo-composite-field">
        <Search size={18} aria-hidden="true" />
        <Input
          className="lumo-composite-input"
          autoFocus
          role="combobox"
          aria-label="搜索客户端"
          aria-autocomplete="list"
          aria-expanded="true"
          aria-controls="global-search-results"
          aria-activedescendant={activeId ? `search-option-${activeId}` : undefined}
          placeholder="搜索会话、功能、插件、Skills、定时任务…"
          value={query}
          onChange={(event) => {
            setQuery(event.target.value);
            setActive("");
          }}
          onKeyDown={(event) => {
            if (event.nativeEvent.isComposing) return;
            if (["ArrowDown", "ArrowUp"].includes(event.key)) {
              event.preventDefault();
              const index = visible.findIndex((entry) => entry.id === activeId),
                delta = event.key === "ArrowDown" ? 1 : -1;
              setActive(visible[(index + delta + visible.length) % visible.length]?.id || "");
            } else if (event.key === "Enter" && !pending) {
              const entry = visible.find((item) => item.id === activeId);
              if (entry) {
                event.preventDefault();
                select(entry);
              }
            }
          }}
        />
      </div>
      <div
        className="global-search-tabs"
        role="tablist"
        aria-label="搜索类别"
        onKeyDown={(event) => {
          if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
          event.preventDefault();
          const index = searchCategories.findIndex((item) => item.id === category);
          const next =
            event.key === "Home"
              ? 0
              : event.key === "End"
                ? searchCategories.length - 1
                : (index + (event.key === "ArrowRight" ? 1 : -1) + searchCategories.length) %
                  searchCategories.length;
          setCategory(searchCategories[next].id);
          setActive("");
          event.currentTarget.querySelectorAll<HTMLButtonElement>("[role=tab]")[next]?.focus();
        }}
      >
        {searchCategories.map((item) => (
          <Button
            key={item.id}
            id={`search-tab-${item.id}`}
            role="tab"
            aria-selected={category === item.id}
            aria-controls="global-search-panel"
            tabIndex={category === item.id ? 0 : -1}
            onClick={() => {
              setCategory(item.id);
              setActive("");
            }}
          >
            {item.label}
            <small>
              {item.id === "all"
                ? chats.length + matches.length
                : groups.find((group) => group.id === item.id)?.entries.length}
            </small>
          </Button>
        ))}
      </div>
      <div id="global-search-panel" role="tabpanel" aria-labelledby={`search-tab-${category}`}>
        <div
          ref={list}
          className="global-search-results"
          id="global-search-results"
          role="listbox"
          aria-label="搜索结果"
          aria-busy={scanning || pending}
        >
          {visibleGroups
            .filter((group) => group.entries.length)
            .map((group) => (
              <div key={group.id} role="group" aria-label={group.label}>
                {category === "all" && (
                  <div className="global-search-group-heading">
                    <span>{group.label}</span>
                    {group.entries.length > 6 && (
                      <Button
                        tabIndex={-1}
                        onClick={() => {
                          setCategory(group.id);
                          setActive("");
                        }}
                      >
                        查看全部 {group.entries.length}
                      </Button>
                    )}
                  </div>
                )}
                {(category === "all" ? group.entries.slice(0, 6) : group.entries.slice(0, 100)).map(
                  (entry) => {
                    const Icon = icons[entry.category];
                    return (
                      <Button
                        key={entry.id}
                        id={`search-option-${entry.id}`}
                        role="option"
                        aria-selected={activeId === entry.id}
                        tabIndex={-1}
                        disabled={pending}
                        className="global-search-result"
                        onMouseEnter={() => setActive(entry.id)}
                        onClick={() => select(entry)}
                      >
                        <Icon size={18} aria-hidden="true" />
                        <span className="global-search-result-text">
                          <strong>{entry.title}</strong>
                          <small>{entry.description}</small>
                        </span>
                        <ArrowUpRight size={14} aria-hidden="true" />
                      </Button>
                    );
                  },
                )}
                {category !== "all" && group.entries.length > 100 && (
                  <p className="global-search-empty">显示前 100 条结果，请输入更多关键词。</p>
                )}
              </div>
            ))}
          {!visible.length && (
            <p className="global-search-empty" role="status">
              {scanning
                ? "正在搜索会话内容…"
                : query.trim()
                  ? "没有匹配的结果，试试其他关键词或类别。"
                  : "此类别暂无内容。"}
            </p>
          )}
        </div>
      </div>
      <div className="global-search-footer">
        <span>
          <kbd>↑</kbd> <kbd>↓</kbd> 选择{"\u3000"}
          <kbd>Enter</kbd> 打开{"\u3000"}
          <kbd>Esc</kbd> 关闭
        </span>
        <span>
          双击 <kbd>Shift</kbd> 唤起
        </span>
      </div>
    </Modal>
  );
}
