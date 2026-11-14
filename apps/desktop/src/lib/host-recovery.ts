import type { Snapshot } from "./types";

/** Validate the complete replacement before touching Zustand. Recovery is
 * atomic; UI-only page/tool/draft state is deliberately outside this value. */
export function validateHostSnapshot(snapshot: Snapshot): void {
  if (
    snapshot?.version !== 1 ||
    !Number.isSafeInteger(snapshot.hostEventCursor) ||
    snapshot.hostEventCursor! < 0 ||
    (snapshot.hostSessionRevision !== undefined &&
      (!Number.isSafeInteger(snapshot.hostSessionRevision) || snapshot.hostSessionRevision < 0)) ||
    (snapshot.providerInstances !== undefined && !Array.isArray(snapshot.providerInstances)) ||
    ![
      snapshot.sessions,
      snapshot.workspaces,
      snapshot.agents,
      snapshot.profiles,
      snapshot.roles,
      snapshot.resources,
      snapshot.plugins,
    ].every(Array.isArray) ||
    snapshot.sessions.some(
      (session) =>
        !session ||
        typeof session.id !== "string" ||
        !Array.isArray(session.messages),
    )
  )
    throw new Error("宿主恢复快照格式无效，当前会话未被替换");
}
