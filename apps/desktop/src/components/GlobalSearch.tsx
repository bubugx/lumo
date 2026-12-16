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
import {
  computerNavigation,
  computerRequest,
  useComputerWorkspace,
} from "../lib/computer-workspace";
import { computerObjectId, computerReference } from "../lib/computer-identity";
import { ComputerIndexStatus, ComputerScopePicker } from "./ComputerScopePicker";
import { refreshComputerSchedules, useComputerSchedules } from "../lib/computer-schedules";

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
      page: state.page,
    })),
  );
  const computers = useComputerWorkspace();
  const section =
    data.page === "inbox" ? "tasks" : data.page === "schedules" ? "schedules" : "sessions";
  const computerScope = computers.scopes[section];
  const navigation = useMemo(
    () => computerNavigation(computerScope, sessions, data.workspaces, computers),
    [computerScope, sessions, data.workspaces, computers],
  );
  const schedulePages = useComputerSchedules((state) => state.pages);
  const [remoteMatches, setRemoteMatches] = useState<{
    query: string;
    ids: Set<string>;
    schedules: Set<string>;
    loading: boolean;
    failed: string[];
  }>();
  useEffect(() => {
    let active = true;
    if (computerScope === "local" || !computers.computers.length) {
      setRemoteMatches(undefined);
      return;
    }
    const selected = computers.computers.filter(
      (computer) => computerScope === "all" || computer.id === computerScope,
    );
    for (const computer of selected)
      if (computer.status === "connected") void refreshComputerSchedules(computer.id);
    if (!deferred) return;
    const timer = setTimeout(() => {
      setRemoteMatches({
        query: deferred,
        ids: new Set(),
        schedules: new Set(),
        loading: true,
        failed: [],
      });
      void (async () => {
        const ids = new Set<string>(),
          schedules = new Set<string>(),
          failed: string[] = [];
        const results = await Promise.allSettled(
          selected.map(async (computer) => {
            if (computer.status !== "connected") throw Error(computer.name);
            let offset = 0,
              version = "";
            for (;;) {
              const page = await computerRequest<{
                items: { kind: string; id: string }[];
                total: number;
                version: string;
              }>(computer.id, "workspace_search", { query: deferred, offset });
              if (version && version !== page.version) throw Error(computer.name);
              version = page.version;
              for (const item of page.items)
                (item.kind === "schedule" ? schedules : ids).add(
                  computerObjectId(computer.id, item.id),
                );
              offset += page.items.length;
              if (offset >= page.total) break;
              if (!page.items.length) throw Error(computer.name);
            }
          }),
        );
        results.forEach((result, index) => {
          if (result.status === "rejected") failed.push(selected[index].name);
        });
        if (active) setRemoteMatches({ query: deferred, ids, schedules, loading: false, failed });
      })();
    }, 250);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [deferred, computerScope, computers.computers]);
  const entries = useMemo(() => {
    if (computerScope === "local" || !computers.computers.length) return clientSearchEntries(data);
    const schedules = computerScope === "all" ? [...(data.schedules || [])] : [];
    for (const computer of computers.computers)
      if (computerScope === "all" || computer.id === computerScope)
        schedules.push(...(schedulePages[computer.id]?.items || []));
    return clientSearchEntries({ ...data, schedules });
  }, [data, computerScope, computers.computers, schedulePages]);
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
      navigation.sessions
        .filter(
          (session) =>
            !session.archivedAt &&
            !session.scheduleId &&
            (!deferred ||
              (computerReference(session.id)
                ? session.name.toLocaleLowerCase().includes(deferred.toLocaleLowerCase()) ||
                  (remoteMatches?.query === deferred && remoteMatches.ids.has(session.id))
                : conversationMatches?.query === deferred &&
                  conversationMatches.ids.has(session.id))),
        )
        .sort((a, b) => b.activity - a.activity)
        .map((session) => sessionSearchEntry(session, navigation.workspaces)),
    [navigation, deferred, conversationMatches, remoteMatches],
  );
  const groups = useMemo(
    () =>
      categories.map((item) => ({
        ...item,
        entries:
          item.id === "session"
            ? chats
            : [
                ...matches.filter((entry) => entry.category === item.id),
                ...entries.filter(
                  (entry) =>
                    entry.category === item.id &&
                    !matches.some((match) => match.id === entry.id) &&
                    entry.target.kind === "schedule" &&
                    entry.target.id &&
                    remoteMatches?.query === deferred &&
                    remoteMatches.schedules.has(entry.target.id),
                ),
              ],
      })),
    [chats, matches, entries, remoteMatches, deferred],
  );
  const visibleGroups = groups.filter((group) => category === "all" || group.id === category);
  const visible = visibleGroups.flatMap((group) =>
    category === "all" ? group.entries.slice(0, 6) : group.entries.slice(0, 100),
  );
  const activeId = visible.some((entry) => entry.id === active) ? active : visible[0]?.id;
  const scanning =
    !!deferred &&
    (conversationMatches?.query !== deferred ||
      (computerScope !== "local" &&
        computers.computers.length > 0 &&
        (remoteMatches?.query !== deferred || remoteMatches.loading)));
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
      {computers.computers.length > 0 && (
        <div className="computer-search-scope">
          <ComputerScopePicker section={section} />
          <ComputerIndexStatus section={section} />
        </div>
      )}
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
      {computerScope !== "local" && computers.computers.length > 0 && (
        <p className="computer-index-status">
          会话与定时任务按电脑范围搜索；功能、插件和 Skills 属于这台电脑。
        </p>
      )}
      {remoteMatches?.failed.length ? (
        <p className="computer-index-status" role="status">
          {remoteMatches.failed.join("、")} 未完成搜索，当前结果包含已同步的名称和其他电脑的结果。
        </p>
      ) : null}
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
                ? groups.reduce((total, group) => total + group.entries.length, 0)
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
