import type { ScheduledTask, Session, Snapshot } from "./types";
import { pendingBlockPages } from "./snapshot-pages";
import { sessionResult } from "./sessions";

export type HostSessionCreation = { revision: number; session: Session; cliReplay?: boolean };

export function workspaceSaveConflict(message: string) {
  if (message.includes("会话列表尚未同步宿主变更")) return "host";
  if (
    message.startsWith("当前执行投影落后于已保存会话") ||
    message.startsWith("当前会话快照已过期")
  )
    return "cursor";
  if (
    message.startsWith("会话已由其他操作更新，请重新载入后重试") ||
    message.startsWith("会话保存回执未返回有效版本") ||
    message === "保存期间会话发生变化，请同步后重试"
  )
    return "history";
}

function sameValue(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (!a || !b || typeof a !== "object" || typeof b !== "object") return false;
  if (Array.isArray(a) || Array.isArray(b)) {
    return (
      Array.isArray(a) &&
      Array.isArray(b) &&
      a.length === b.length &&
      a.every((value, index) => sameValue(value, b[index]))
    );
  }
  const left = a as Record<string, unknown>;
  const right = b as Record<string, unknown>;
  const keys = new Set([...Object.keys(left), ...Object.keys(right)]);
  for (const key of keys) {
    if (key === "blocks") {
      const old = pendingBlockPages(left);
      const next = pendingBlockPages(right);
      if (
        old &&
        next &&
        old.bytes.length === next.bytes.length &&
        old.bytes.every((byte, i) => byte === next.bytes[i])
      )
        continue;
    }
    if (!sameValue(left[key], right[key])) return false;
  }
  return true;
}

function mergeFields<T extends object>(base: T, current: T, disk: T): T | undefined {
  const merged = { ...current };
  for (const key of new Set([
    ...Object.keys(base),
    ...Object.keys(current),
    ...Object.keys(disk),
  ]) as Set<keyof T>) {
    if (sameValue(disk[key], base[key]) || sameValue(disk[key], current[key])) continue;
    if (!sameValue(current[key], base[key])) return;
    merged[key] = disk[key];
  }
  return merged;
}

function mergeMessages(
  base: Session["messages"],
  current: Session["messages"],
  disk: Session["messages"],
) {
  if (sameValue(disk, base) || sameValue(disk, current)) return current;
  if (sameValue(current, base)) return disk;
  const merged = mergeRecords(base, current, disk);
  if (!merged) return;
  // A queued reply can arrive after the following question. Keep its source turn.
  const owners = new Map<string, string>();
  for (const rows of [current, disk]) {
    let question = "";
    for (const row of rows) {
      if (row.role === "user") question = row.id;
      else {
        if (owners.has(row.id) && owners.get(row.id) !== question) return;
        owners.set(row.id, question);
      }
    }
  }
  const chronological = (rows: Session["messages"]) =>
    rows.every((row, index) => !index || rows[index - 1].time <= row.time);
  const inOrder = chronological(current) && chronological(disk);
  if (inOrder) merged.sort((a, b) => a.time - b.time);
  const turns = new Map<string, Session["messages"]>([["", []]]);
  for (const row of merged) {
    if (row.role === "user") turns.set(row.id, [row]);
    else {
      const turn = turns.get(owners.get(row.id)!);
      if (!turn) return;
      turn.push(row);
    }
  }
  // An earlier queued reply can break timestamp order within the history
  // without changing the order of the questions themselves.
  const ordered = [...turns.values()];
  if (
    !inOrder &&
    [current, disk].every((rows) => chronological(rows.filter((row) => row.role === "user")))
  ) {
    const prefix = ordered.shift()!;
    ordered.sort(([a], [b]) => a.time - b.time);
    ordered.unshift(prefix);
  }
  return ordered.flat();
}

function mergeSession(base: Session, current: Session, disk: Session): Session | undefined {
  if (current.created !== base.created || disk.created !== base.created) return;
  const nativeContext = (session: Session) => [
    session.agentId,
    session.profileId,
    session.providerInstanceId,
    session.nativeModel,
    session.reasoningEffort,
    session.permissionMode,
    session.mode,
    session.roleIds,
    session.nativeIds,
    session.nativeContextInvalidated,
    session.directory,
    session.workspaceId,
    session.workspaceIds,
    session.projectDirectories,
  ];
  const before = nativeContext(base),
    local = nativeContext(current),
    remote = nativeContext(disk);
  if (!sameValue(local, before) && !sameValue(remote, before) && !sameValue(local, remote)) return;

  // Preserve both sets of messages when native and renderer changes touch
  // different rows. An edit to the same message must still have a common base.
  const messages = mergeMessages(base.messages, current.messages, disk.messages);
  if (!messages) return;

  // Compare the other fields independently of the read acknowledgement. A
  // new result must never inherit a stale acknowledgement from another writer.
  const merged = mergeFields(
    base,
    { ...current, messages: base.messages, viewedResultId: base.viewedResultId },
    { ...disk, messages: base.messages, viewedResultId: base.viewedResultId },
  );
  if (!merged) return;
  merged.messages = messages;
  const resultId = sessionResult(merged)?.id;
  merged.viewedResultId =
    resultId && [current.viewedResultId, disk.viewedResultId].includes(resultId)
      ? resultId
      : undefined;
  return merged;
}

type Run = ScheduledTask["runs"][number];
function mergeScheduleRun(base: Run, current: Run, disk: Run): Run | undefined {
  // A delivery receipt is independent of a run's diagnostic detail. Do not
  // combine receipts with a different execution outcome or delivery binding.
  if (
    current.status !== disk.status ||
    current.dispatchState !== disk.dispatchState ||
    !sameValue(current.result, disk.result) ||
    !sameValue(current.notification?.channelIds, disk.notification?.channelIds)
  )
    return;
  return mergeFields(base, current, disk);
}

function mergeSchedule(
  base: ScheduledTask,
  current: ScheduledTask,
  disk: ScheduledTask,
): ScheduledTask | undefined {
  const withoutRuns = ({ runs: _runs, ...settings }: ScheduledTask) => settings;
  const before = withoutRuns(base);
  const local = withoutRuns(current);
  const remote = withoutRuns(disk);
  // Schedule timing and its next occurrence are one configuration, while
  // run identities and notification receipts are independent of edits to it.
  if (!sameValue(local, before) && !sameValue(remote, before) && !sameValue(local, remote)) return;
  const settings = sameValue(local, before) ? remote : local;
  const runs = mergeRecords(base.runs, current.runs, disk.runs, mergeScheduleRun);
  if (runs) return { ...settings, runs };
}

function mergeRecords<T extends { id: string }>(
  base: T[],
  current: T[],
  disk: T[],
  reconcile?: (base: T, current: T, disk: T) => T | undefined,
  restoreMissing = false,
  created?: ReadonlyMap<string, T>,
) {
  const original = new Map(base.map((row) => [row.id, row]));
  const local = new Map(current.map((row) => [row.id, row]));
  const remote = new Map(disk.map((row) => [row.id, row]));
  if (original.size !== base.length || local.size !== current.length || remote.size !== disk.length)
    return;
  const merged = new Map(local);
  for (const id of new Set([...original.keys(), ...remote.keys(), ...(created?.keys() ?? [])])) {
    const before = original.get(id) ?? created?.get(id);
    const next = remote.get(id);
    const edited = local.get(id);
    if (sameValue(next, before) || sameValue(next, edited)) continue;
    if (!sameValue(edited, before)) {
      const combined =
        restoreMissing && original.has(id) && !edited && next
          ? next
          : before && edited && next && reconcile?.(before, edited, next);
      if (!combined) return undefined;
      merged.set(id, combined);
    } else if (next) merged.set(id, next);
    else merged.delete(id);
  }
  // Retain explicit reordering by either writer as well as disjoint edits.
  const sharedOrder = (rows: T[]) =>
    rows
      .filter((row) => original.has(row.id) && local.has(row.id) && remote.has(row.id))
      .map((row) => row.id);
  const beforeOrder = sharedOrder(base),
    localOrder = sharedOrder(current),
    diskOrder = sharedOrder(disk);
  const localReordered = !sameValue(beforeOrder, localOrder),
    diskReordered = !sameValue(beforeOrder, diskOrder);
  if (localReordered && diskReordered && !sameValue(localOrder, diskOrder)) return;
  const order =
    !localReordered && (diskReordered || current.every((row) => original.has(row.id)))
      ? disk
      : current;
  const ordered = order.flatMap((row) => {
    const value = merged.get(row.id);
    if (!value) return [];
    merged.delete(row.id);
    return [value];
  });
  return [...ordered, ...merged.values()];
}

export function mergeWorkspaceSave(
  base: Snapshot,
  current: Snapshot,
  disk: Snapshot,
  recoverHost = false,
  hostCreations?: ReadonlyMap<string, HostSessionCreation>,
): Partial<Snapshot> | undefined {
  const baseRevision = base.hostSessionRevision ?? 0;
  const currentRevision = current.hostSessionRevision ?? 0;
  const diskRevision = disk.hostSessionRevision ?? 0;
  const diskBehind = diskRevision < currentRevision;
  // The live projection must consume host events before adopting a newer cursor.
  if (
    diskRevision < baseRevision ||
    (recoverHost
      ? diskBehind
      : diskRevision > currentRevision ||
        (disk.hostEventCursor || 0) > (current.hostEventCursor || 0))
  )
    return;

  let creations: Map<string, Session> | undefined;
  if (diskBehind || (hostCreations?.size && baseRevision < currentRevision)) {
    const original = new Set(base.sessions.map((row) => row.id));
    const local = new Map(current.sessions.map((row) => [row.id, row]));
    const remote = new Map(disk.sessions.map((row) => [row.id, row]));
    for (const [id, { revision, session, cliReplay }] of hostCreations ?? []) {
      if (
        revision <= baseRevision ||
        revision > currentRevision ||
        revision > diskRevision ||
        original.has(id)
      )
        continue;
      // Both projections consumed this creation, which supplies the missing
      // row-level base. The same ID can be reused by a later creation.
      const edited = local.get(id),
        next = remote.get(id);
      if (cliReplay && edited && next && !sameValue(edited, next)) {
        if (recoverHost || !Number.isSafeInteger(next.created)) return;
        const creation = session.hostCreationCommandId;
        if (creation) {
          if (edited.hostCreationCommandId !== creation || next.hostCreationCommandId !== creation)
            return;
        } else if (
          !sameValue(session, next) ||
          !next.messages.every((message, index) => sameValue(message, edited.messages[index]))
        ) {
          return;
        }
      }
      if (
        (edited && edited.created !== session.created) ||
        (next && next.created !== session.created)
      )
        continue;
      (creations ??= new Map()).set(id, session);
    }
    // An older disk projection can still contain a row created and deleted
    // after the last save. Require the creation record to resolve that race.
    if (
      diskBehind &&
      disk.sessions.some(({ id }) => !original.has(id) && !local.has(id) && !creations?.has(id))
    )
      return;
  }

  const patch: Partial<Snapshot> = recoverHost
    ? {
        hostSessionRevision: disk.hostSessionRevision,
        hostEventCursor: Math.max(current.hostEventCursor || 0, disk.hostEventCursor || 0),
      }
    : {};
  for (const key of Object.keys(current) as (keyof Snapshot)[]) {
    if (
      key === "activeSession" ||
      key === "activeWorkspace" ||
      key === "hostEventCursor" ||
      key === "hostSessionRevision"
    )
      continue;
    if (key !== "sessions" || !creations) {
      if (sameValue(disk[key], base[key]) || sameValue(disk[key], current[key])) continue;
      if (sameValue(current[key], base[key])) {
        Object.assign(patch, { [key]: disk[key] });
        continue;
      }
    }
    if (key === "sessions" || key === "schedules") {
      // Concurrent work in separate conversations or plans can be retained independently.
      const rows =
        key === "sessions"
          ? mergeRecords(
              base.sessions,
              current.sessions,
              disk.sessions,
              mergeSession,
              recoverHost,
              creations,
            )
          : mergeRecords(
              base.schedules || [],
              current.schedules || [],
              disk.schedules || [],
              mergeSchedule,
            );
      if (!rows) return;
      if (!sameValue(rows, current[key])) Object.assign(patch, { [key]: rows });
      continue;
    }
    // Do not discard either change when both writers edited the same field.
    return;
  }
  return patch;
}
