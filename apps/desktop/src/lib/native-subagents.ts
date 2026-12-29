import { useEffect, useMemo, useState } from "react";
import { create } from "zustand";
import { call, desktop, errorText } from "./bridge";
import { sessionBusy } from "./sessions";
import type { Subagent } from "./subagents";
import type { Session } from "./types";
import { useSessionSubagents } from "./use-conversation-tool-records";

type NativeChild = Pick<
  Subagent,
  | "id"
  | "name"
  | "agentRole"
  | "model"
  | "reasoningEffort"
  | "state"
  | "task"
  | "result"
  | "activity"
>;
const empty: NativeChild[] = [];
const useNativeRoster = create<{ sessionId?: string; children: NativeChild[] }>(() => ({
  children: empty,
}));

export function useWatchNativeSubagents(session?: Session) {
  const id = session?.id;
  const hasHistory = !!session?.messages.some((m) => m.role === "assistant");
  const busy = session ? sessionBusy(session) : false;
  useEffect(() => {
    if (!desktop || !id || !hasHistory) return;
    if (useNativeRoster.getState().sessionId !== id)
      useNativeRoster.setState({ sessionId: id, children: empty });
    let disposed = false;
    let timer: ReturnType<typeof setTimeout>;
    const refresh = async () => {
      try {
        const children = await call<NativeChild[]>("read_codex_subagents", { sessionId: id });
        if (!disposed) useNativeRoster.setState({ children });
      } catch {
        // Live transcript records remain available during a temporary native read failure.
      } finally {
        if (!disposed && busy) timer = setTimeout(refresh, 3500);
      }
    };
    void refresh();
    return () => {
      disposed = true;
      clearTimeout(timer);
    };
  }, [id, hasHistory, busy]);
}

export function useConversationSubagents(session?: Session) {
  const records = useSessionSubagents(session?.messages);
  const native = useNativeRoster((state) =>
    state.sessionId === session?.id ? state.children : empty,
  );
  const busy = session ? sessionBusy(session) : false;
  return useMemo(() => mergeNativeSubagents(records, native, busy), [records, native, busy]);
}

export function mergeNativeSubagents(
  records: Subagent[],
  native: NativeChild[],
  busy: boolean,
): Subagent[] {
  const agents = new Map(records.map((agent) => [agent.id, agent]));
  for (const child of native) {
    const live = agents.get(child.id);
    const state = child.state === "running" && !busy ? "unknown" : child.state;
    // A live dispatch can arrive before the child's next turn is written to the rollout.
    const running = busy && live?.state === "running";
    agents.set(child.id, {
      ...child,
      name: child.name === "Codex" && live?.name ? live.name : child.name,
      agentRole: child.agentRole || live?.agentRole,
      state: running ? "running" : state === "unknown" ? (live?.state ?? state) : state,
      task: live?.task || child.task,
      result: running ? live.result : live?.result || child.result,
      model: child.model || live?.model || "",
      reasoningEffort: child.reasoningEffort || live?.reasoningEffort || "",
      records: live?.records ?? [],
      owner: live?.owner,
      nativeCodex: true,
    });
  }
  return [...agents.values()];
}

export function useNativeSubagentDetails(sessionId: string, agent: Subagent, retry: number) {
  const { id, nativeCodex } = agent;
  const live = agent.state === "running";
  const [child, setChild] = useState<NativeChild>();
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  useEffect(() => {
    if (!nativeCodex) return;
    let disposed = false;
    let timer: ReturnType<typeof setTimeout>;
    setLoading(true);
    setError("");
    const refresh = async () => {
      try {
        const children = await call<NativeChild[]>("read_codex_subagents", {
          sessionId,
          childId: id,
        });
        if (!disposed) {
          setChild(children[0]);
          setError("");
        }
      } catch (e) {
        if (!disposed) setError(errorText(e));
      } finally {
        if (!disposed) {
          setLoading(false);
          if (live) timer = setTimeout(refresh, 2500);
        }
      }
    };
    void refresh();
    return () => {
      disposed = true;
      clearTimeout(timer);
    };
  }, [sessionId, id, nativeCodex, live, retry]);
  return { child, loading, error };
}
