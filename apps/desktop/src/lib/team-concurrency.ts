import { create } from "zustand";
import type { Hub } from "./hub-types";
import type { Session, Snapshot, TeamConcurrency } from "./types";

export const maxTeamConcurrency = 256;
// A one-shot choice belongs to this renderer, never to the workspace snapshot.
export const useNextTeamConcurrency = create<Map<string, TeamConcurrency>>(() => new Map());

export function consumeTeamConcurrency(sessionId: string, policy?: TeamConcurrency) {
  if (!policy || useNextTeamConcurrency.getState().get(sessionId) !== policy) return;
  const next = new Map(useNextTeamConcurrency.getState());
  next.delete(sessionId);
  useNextTeamConcurrency.setState(next, true);
}

export function validTeamConcurrency(value?: TeamConcurrency): TeamConcurrency | undefined {
  if (value?.mode === "auto" || value?.mode === "unlimited") return { mode: value.mode };
  if (
    value?.mode === "custom" &&
    Number.isInteger(value.limit) &&
    value.limit > 0 &&
    value.limit <= maxTeamConcurrency
  )
    return { mode: "custom", limit: value.limit };
}

/** Snapshot the effective policy when a team starts. Later edits apply to the next run. */
export function resolveTeamConcurrency(
  snapshot: Pick<Snapshot, "teamConcurrency">,
  session?: Pick<Session, "teamConcurrency"> & { id?: string },
): TeamConcurrency {
  return (
    (session?.id ? useNextTeamConcurrency.getState().get(session.id) : undefined) ??
    validTeamConcurrency(session?.teamConcurrency) ??
    validTeamConcurrency(snapshot.teamConcurrency) ?? { mode: "auto" }
  );
}

type Preferences = Pick<Hub, "teamConcurrency" | "sessions" | "update" | "save">;
export async function saveTeamConcurrency(
  get: () => Preferences,
  input: TeamConcurrency | undefined,
  sessionId?: string,
  once = false,
) {
  const next = validTeamConcurrency(input);
  if (!next && (input !== undefined || !sessionId))
    throw Error(`并发数应为 1 到 ${maxTeamConcurrency} 之间的整数。`);
  const target = (hub: Preferences) =>
    sessionId ? hub.sessions.find((s) => s.id === sessionId) : hub;
  const previous = target(get());
  if (!previous) throw Error("此会话已关闭。");
  const pending = sessionId ? useNextTeamConcurrency.getState().get(sessionId) : undefined;
  if (once && sessionId) {
    if (next) {
      useNextTeamConcurrency.setState(
        new Map(useNextTeamConcurrency.getState()).set(sessionId, next),
        true,
      );
    } else consumeTeamConcurrency(sessionId, pending);
    return;
  }
  const apply = (teamConcurrency?: TeamConcurrency) => {
    const hub = get();
    if (sessionId) {
      hub.update({
        sessions: hub.sessions.map((s) => (s.id === sessionId ? { ...s, teamConcurrency } : s)),
      });
    } else hub.update({ teamConcurrency });
  };
  apply(next);
  try {
    await get().save();
    if (sessionId) consumeTeamConcurrency(sessionId, pending);
  } catch (error) {
    // Restore only the edited field. Keep newer changes and live team events.
    const current = target(get());
    if (current && current.teamConcurrency === next) apply(previous.teamConcurrency);
    throw error;
  }
}
