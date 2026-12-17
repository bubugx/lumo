import type { Session, Snapshot } from "./types";
import type { StoredHostEvent } from "./host-stream";

/** The mutation and its version/cursor advance together. A checkpoint may
 * already contain the mutation; replay must not resurrect a later deletion
 * or overwrite subsequent edits. This projection never changes navigation. */
export function projectHostSessions(
  snapshot: Pick<Snapshot, "sessions" | "hostSessionRevision">,
  event: StoredHostEvent,
): Pick<Snapshot, "sessions" | "hostSessionRevision" | "hostEventCursor"> {
  const revision = event.data.revision;
  if (
    event.kind !== "session.changed" ||
    !Number.isSafeInteger(revision) ||
    (revision as number) < 1
  )
    throw new Error("宿主会话变更版本无效，当前会话未被修改");
  const previous = snapshot.hostSessionRevision ?? 0;
  if (!Number.isSafeInteger(previous) || previous < 0)
    throw new Error("本地会话变更版本无效，当前会话未被修改");
  if ((revision as number) <= previous)
    return {
      sessions: snapshot.sessions,
      hostSessionRevision: previous,
      hostEventCursor: event.sequence,
    };
  if (revision !== previous + 1) throw new Error("宿主会话变更缺失，请重新同步会话");
  const mutation = event.data.mutation as
    | {
        create?: unknown;
        invalidateNative?: unknown;
        archive?: Record<string, number>;
        relocate?: Record<
          string,
          { directory: string; projectDirectories: Session["projectDirectories"] }
        >;
      }
    | undefined;
  if (
    !mutation ||
    !Array.isArray(mutation.create) ||
    !Array.isArray(mutation.invalidateNative) ||
    (mutation.archive !== undefined &&
      (!mutation.archive ||
        typeof mutation.archive !== "object" ||
        Array.isArray(mutation.archive))) ||
    (mutation.relocate !== undefined &&
      (!mutation.relocate ||
        typeof mutation.relocate !== "object" ||
        Array.isArray(mutation.relocate))) ||
    (!mutation.create.length &&
      !mutation.invalidateNative.length &&
      !Object.keys(mutation.archive || {}).length &&
      !Object.keys(mutation.relocate || {}).length)
  )
    throw new Error("宿主会话变更格式无效，当前会话未被修改");
  const validId = (id: unknown): id is string =>
    typeof id === "string" &&
    id.length > 0 &&
    new TextEncoder().encode(id).length <= 200 &&
    // eslint-disable-next-line no-control-regex -- Reject control characters at the input boundary.
    !/[\u0000-\u001f\u007f-\u009f]/u.test(id);
  const ids = new Set(snapshot.sessions.map((s) => s.id));
  if (ids.size !== snapshot.sessions.length || snapshot.sessions.some((s) => !validId(s.id)))
    throw new Error("本地会话列表存在重复或无效标识");
  const invalidated = new Set<string>();
  for (const id of mutation.invalidateNative) {
    if (!validId(id) || !ids.has(id) || invalidated.has(id))
      throw new Error("需要失效的原生会话不存在或重复");
    invalidated.add(id);
  }
  for (const value of mutation.create) {
    const session = value as Session | null;
    if (!session || !validId(session.id) || !Array.isArray(session.messages) || ids.has(session.id))
      throw new Error("新会话无效或标识已存在，原会话未被覆盖");
    ids.add(session.id);
  }
  for (const [id, at] of Object.entries(mutation.archive || {}))
    if (!validId(id) || !ids.has(id) || !Number.isSafeInteger(at) || at <= 0)
      throw new Error("归档会话不存在或时间无效");
  const validPath = (path: unknown): path is string =>
    typeof path === "string" &&
    /^(\/|[A-Za-z]:[\\/]|\\\\)/u.test(path) &&
    // eslint-disable-next-line no-control-regex -- Validate host paths before projection.
    !/[\u0000-\u001f\u007f-\u009f]/u.test(path);
  for (const [id, location] of Object.entries(mutation.relocate || {}))
    if (
      !validId(id) ||
      !snapshot.sessions.some((session) => session.id === id) ||
      !location ||
      !validPath(location.directory) ||
      !Array.isArray(location.projectDirectories) ||
      location.projectDirectories.some((project) => !project || !validPath(project.path))
    )
      throw new Error("迁移会话不存在或执行目录无效");
  const sessions = snapshot.sessions.map((session) =>
    invalidated.has(session.id) || mutation.relocate?.[session.id]
      ? {
          ...session,
          ...(mutation.relocate?.[session.id]
            ? {
                directory: mutation.relocate[session.id].directory,
                projectDirectories: mutation.relocate[session.id].projectDirectories,
              }
            : {}),
          nativeIds: {},
          nativeContextInvalidated: { commandId: event.commandId },
        }
      : session,
  );
  return {
    sessions: [
      ...sessions.map((session) =>
        mutation.archive?.[session.id]
          ? { ...session, archivedAt: mutation.archive[session.id] }
          : session,
      ),
      ...(mutation.create as Session[]),
    ],
    hostSessionRevision: revision as number,
    hostEventCursor: event.sequence,
  };
}
