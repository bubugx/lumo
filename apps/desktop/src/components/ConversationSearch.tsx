import { Button, Input } from "@lumo/ui";
import { MessageSquare, Users } from "lucide-react";
import { memo, useDeferredValue, useEffect, useMemo, useState } from "react";
import { matchConversation } from "../lib/conversation-search";
import type { NavigationSession } from "../lib/navigation-sessions";
import { useHub } from "../lib/store";
import { Modal } from "./Modal";

export function ConversationSearch({ open, sessions, onClose, onSelect }: {
  open: boolean;
  sessions: NavigationSession[];
  onClose: () => void;
  onSelect: (id: string) => void;
}) {
  const [query, setQuery] = useState("");
  const deferred = useDeferredValue(query);
  if (!open) return null;
  return (
    <Modal title="搜索会话" onClose={onClose}>
      <Input
        autoFocus
        placeholder="搜索标题和对话内容"
        value={query}
        onChange={event => setQuery(event.target.value)}
      />
      <SearchResults sessions={sessions} query={deferred} onSelect={onSelect} />
    </Modal>
  );
}

const SearchResults = memo(function SearchResults({ sessions, query, onSelect }: {
  sessions: NavigationSession[];
  query: string;
  onSelect: (id: string) => void;
}) {
  const visible = useMemo(() => sessions.filter(session => !session.archivedAt && !session.scheduleId), [sessions]);
  const [result, setResult] = useState<{ query: string; ids: Set<string> }>();
  useEffect(() => {
    if (!query) return;
    const snapshot = useHub.getState().sessions;
    const matches = matchConversation(query);
    const ids = new Set<string>();
    let index = 0;
    let timer: ReturnType<typeof setTimeout>;
    const scan = () => {
      const deadline = performance.now() + 5;
      while (index < snapshot.length) {
        const session = snapshot[index++];
        if (matches(session)) ids.add(session.id);
        if (performance.now() >= deadline) break;
      }
      if (index < snapshot.length) timer = setTimeout(scan, 0);
      else setResult({ query, ids });
    };
    timer = setTimeout(scan, 0);
    return () => clearTimeout(timer);
  }, [query, sessions]);
  const matches = !query ? visible : result?.query === query ? visible.filter(session => result.ids.has(session.id)) : [];
  return (
    <div className="search-results" aria-busy={!!query && result?.query !== query}>
      {matches.map(session => (
        <Button key={session.id} onClick={() => onSelect(session.id)}>
          {session.mode === "team" ? <Users size={16} /> : <MessageSquare size={16} />}
          <span>{session.name}</span>
        </Button>
      ))}
    </div>
  );
});
