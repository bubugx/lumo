import type { ConversationSource } from "./conversation-source";
import { useEffect, useMemo, useState } from "react";
import { artifactInventory, cachedArtifactInventory } from "./artifact-inventory";
import { desktop } from "./bridge";
import { messageArtifacts, runMessageArtifacts, type MessageArtifact } from "./message-artifacts";
import { useHub } from "./store";
import type { Session } from "./types";

function inventoryFiles(entries: { path: string; modified?: number }[]) {
  const ordered = entries
    .map((entry, index) => ({ ...entry, index }))
    .sort((a, b) => (b.modified || 0) - (a.modified || 0) || b.index - a.index);
  return messageArtifacts({
    id: "inventory",
    role: "assistant",
    name: "",
    time: 0,
    blocks: [],
    fileChanges: ordered.map((entry) => ({ path: entry.path, status: "A" })),
  });
}

export function sessionArtifactTurns(session: Session | undefined, cwd: string) {
  let round = 0;
  let prompt = "";
  const runContext = new Map<string, { round: number; title: string }>();
  const turns: {
    id: string;
    round: number;
    title: string;
    time: number;
    query: { cwd: string; sessionId: string; runId: string | null; paths: string[] };
    candidates: MessageArtifact[];
  }[] = [];
  for (const message of session?.messages || []) {
    if (message.role === "user") {
      round++;
      prompt = message.blocks
        .filter((b) => b.type === "text")
        .map((b) => b.text)
        .join(" ")
        .replace(/\s+/g, " ")
        .trim()
        .slice(0, 80);
      continue;
    }
    if (message.role !== "assistant") continue;
    if (message.runId && !runContext.has(message.runId))
      runContext.set(message.runId, {
        round: Math.max(1, round),
        title: prompt || message.name || "Agent 交付",
      });
    if (["thinking", "approval"].includes(message.status || "")) continue;
    const candidates = runMessageArtifacts(message, session, desktop ? "" : cwd);
    if (!candidates || (!message.runId && !candidates.length)) continue;
    turns.push({
      id: message.id,
      round: runContext.get(message.runId || "")?.round || Math.max(1, round),
      title: runContext.get(message.runId || "")?.title || prompt || message.name || "Agent 交付",
      time: message.time,
      query: {
        cwd,
        sessionId: session!.id,
        runId: message.runId || null,
        paths: candidates.map((f) => f.path),
      },
      candidates,
    });
  }
  return turns;
}

/** Inventory stays scoped to each run, including deliveries outside the mounted history window. */
export function useSessionArtifacts(
  sessionId: string | undefined,
  cwd: string,
  visible: boolean,
  source?: ConversationSource,
) {
  const localSession = useHub((s) => s.sessions.find((t) => t.id === sessionId));
  const session = source?.session || localSession;
  const turns = useMemo(() => sessionArtifactTurns(session, cwd), [session?.messages, cwd]);
  const queries = JSON.stringify(turns.map((turn) => turn.query));
  const [loaded, setLoaded] = useState<Record<string, MessageArtifact[]>>({});
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    if ((!desktop && !source) || !cwd || !visible) return;
    let active = true;
    setLoading(true);
    setError("");
    const requests = JSON.parse(queries) as (typeof turns)[number]["query"][];
    void Promise.all(
      requests.map(async (query) => {
        try {
          const entries = source
            ? await source.call<{ path: string; modified?: number }[]>(
                "list_session_artifacts",
                query,
              )
            : await artifactInventory(query);
          if (!active) return;
          const files = inventoryFiles(entries);
          setLoaded((previous) => ({ ...previous, [JSON.stringify(query)]: files }));
        } catch (e) {
          if (active) setError(String(e));
        }
      }),
    ).finally(() => {
      if (active) setLoading(false);
    });
    return () => {
      active = false;
    };
  }, [queries, visible, cwd]);
  const deliveries = turns
    .map((turn) => {
      const entries = source ? undefined : cachedArtifactInventory(turn.query);
      const files =
        !desktop && !source
          ? [...turn.candidates].reverse()
          : loaded[JSON.stringify(turn.query)] || (entries ? inventoryFiles(entries) : []);
      return { ...turn, files: files.map((file) => ({ ...file, messageId: turn.id })) };
    })
    .filter((turn) => turn.files.length);
  return { groups: groupSessionArtifacts(deliveries, cwd), loading, error };
}

export function groupSessionArtifacts<
  T extends { round: number; time: number; files: { path: string }[] },
>(deliveries: T[], cwd: string): T[] {
  const grouped = new Map<number, T>();
  for (const delivery of deliveries) {
    const previous = grouped.get(delivery.round);
    grouped.set(
      delivery.round,
      previous
        ? {
            ...previous,
            time: Math.max(previous.time, delivery.time),
            files: [
              ...delivery.files,
              ...previous.files.filter(
                (file) =>
                  !delivery.files.some((next) => sameArtifactPath(next.path, file.path, cwd)),
              ),
            ],
          }
        : delivery,
    );
  }
  return [...grouped.values()].sort((a, b) => b.time - a.time || b.round - a.round);
}

export function sameArtifactPath(a: string, b: string, cwd: string) {
  const normalize = (path: string) => {
    const normalized = path.replaceAll("\\", "/").replace(/^\.\//, "");
    const base = cwd.replaceAll("\\", "/").replace(/\/+$/, "");
    const absolute = /^(?:[a-z]:)?\//i.test(normalized) ? normalized : `${base}/${normalized}`;
    return /^[a-z]:\//i.test(absolute) ? absolute.toLowerCase() : absolute;
  };
  return normalize(a) === normalize(b);
}
