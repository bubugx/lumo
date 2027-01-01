import type {
  TaskInboxItem,
  TaskTimelineCursor,
  TaskTimelineNote,
  TaskTimelineNoteInput,
  TaskTimelinePage,
} from "@lumo/protocol/task-inbox";
import { readMentionShortcode } from "@lumo/protocol/message-text";
import { call } from "./bridge";
import { computerReference } from "./computer-identity";
import { computerRequest, leaveComputerSession, openComputerSession } from "./computer-workspace";
import { readComposerFile } from "@lumo/ui/composer-files";
import { readLocalComposerFile } from "./composer-local-files";
import { uploadComputerFile } from "./computer-conversation";
import { useHub } from "./store";
import { revealHistoryMessage } from "./message-focus";
import type { Attachment } from "./types";
import type { MentionCandidate, MentionSource } from "./mention-suggestions";
import {
  taskTimelineReferenceCatalog,
  taskTimelineReferenceSources,
  type TaskTimelineReferenceCatalog,
} from "./task-timeline-references";

export type TaskTimelineSavedNote = TaskTimelineCursor & TaskTimelineNote;
export type TaskTimelineReferenceOptions = Awaited<
  ReturnType<typeof readTaskTimelineReferenceCatalog>
>;

function taskRecordRequest<T>(taskId: string, method: string, args: Record<string, unknown>) {
  const owner = computerReference(taskId);
  return owner
    ? computerRequest<T>(owner.deviceId, method, { ...args, id: owner.id })
    : call<T>(method, { ...args, id: taskId });
}

export function readTaskTimeline(taskId: string, before?: TaskTimelineCursor | null) {
  return taskRecordRequest<TaskTimelinePage>(taskId, "task_inbox_timeline", { before });
}

export function saveTaskTimelineNote(taskId: string, note: TaskTimelineNoteInput) {
  return taskRecordRequest<TaskTimelineSavedNote>(taskId, "task_inbox_note_save", {
    note,
  });
}

export function openTaskTimelineSession(sessionId: string, messageId?: string) {
  const remote = computerReference(sessionId);
  if (remote) {
    openComputerSession(remote.deviceId, remote.id);
    return;
  }
  const hub = useHub.getState();
  const source = hub.sessions.find((session) => session.id === sessionId);
  if (!source) throw Error("引用会话已移除，任务记录仍然保留。");
  leaveComputerSession();
  hub.update({
    page: "workbench",
    activeSession: source.id,
    activeWorkspace: source.workspaceId,
  });
  if (messageId && source.messages.some((message) => message.id === messageId))
    revealHistoryMessage(source.id, messageId);
}

export async function readTaskTimelineReferenceCatalog(item: TaskInboxItem) {
  if (!computerReference(item.id)) {
    const catalog = await taskTimelineReferenceCatalog(item);
    return { ...catalog, sources: taskTimelineReferenceSources(item) };
  }
  const catalog = await taskRecordRequest<TaskTimelineReferenceCatalog>(
    item.id,
    "task_inbox_note_catalog",
    {},
  );
  return {
    ...catalog,
    sources: catalog.sources.map(({ id, label }): MentionSource => ({
      id,
      label,
      search: (query, offset, limit) =>
        taskRecordRequest<MentionCandidate[]>(item.id, "task_inbox_note_mentions", {
          sourceId: id,
          query,
          offset,
          limit,
        }),
    })),
  };
}

export async function importComputerTaskAttachment(deviceId: string, input: File | string) {
  const file =
    typeof input === "string" ? await readLocalComposerFile(input) : await readComposerFile(input);
  const uploaded = await uploadComputerFile(deviceId, file);
  try {
    return await computerRequest<Attachment>(deviceId, "task_inbox_import_attachment", {
      uploadId: uploaded.id,
    });
  } finally {
    void computerRequest(deviceId, "upload_remove", { uploadId: uploaded.id }).catch(() => {});
  }
}

export async function readTaskTimelineAttachment(
  taskId: string,
  noteId: string,
  attachment: Attachment,
) {
  const chunks: Uint8Array<ArrayBuffer>[] = [];
  let offset: number | null = 0;
  while (offset !== null) {
    const page: { data: string; nextOffset: number | null } = await taskRecordRequest(
      taskId,
      "task_inbox_note_attachment",
      { noteId, attachmentId: attachment.id, offset },
    );
    const bytes = Uint8Array.from(atob(page.data), (char) => char.charCodeAt(0));
    const end: number = offset + bytes.length;
    if (
      page.nextOffset !== (end === attachment.size ? null : end) ||
      end > attachment.size ||
      (page.nextOffset !== null && !bytes.length)
    )
      throw Error("附件读取未完成，请重试");
    chunks.push(bytes);
    offset = page.nextOffset;
  }
  return new File(chunks, attachment.name, { type: attachment.mime });
}

export function taskTimelineMentionTokens(text: string) {
  return [...text.matchAll(/\[@ [^\]\n]+\]/g)].flatMap(([token]) => {
    const { id, label } = readMentionShortcode(token);
    return id && label ? [{ id, name: label }] : [];
  });
}

/** Older integrations appended dated updates to the discovery evidence. */
export function taskSourceUpdates(evidence: string) {
  const markers = Array.from(
    evidence.matchAll(
      /变更同步\s*[（(](\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})(?::(\d{2}))?[）)]\s*[：:]/g,
    ),
    (match) => {
      const [year, month, day, hour, minute, second = 0] = match
        .slice(1)
        .map((part) => Number(part ?? 0));
      const date = new Date(year, month - 1, day, hour, minute, second);
      if (
        date.getFullYear() !== year ||
        date.getMonth() !== month - 1 ||
        date.getDate() !== day ||
        date.getHours() !== hour ||
        date.getMinutes() !== minute ||
        date.getSeconds() !== second
      )
        return undefined;
      return { at: date.getTime(), start: match.index, end: match.index + match[0].length };
    },
  ).filter((marker) => marker !== undefined);
  return {
    initial: evidence.slice(0, markers[0]?.start).trim(),
    updates: markers.map(({ at, start, end }, index) => ({
      id: `source-update/${start}`,
      at,
      text: evidence.slice(end, markers[index + 1]?.start).trim(),
    })),
  };
}

export function taskTimelineOrder(a: TaskTimelineCursor, b: TaskTimelineCursor) {
  return a.at - b.at || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
}

export function mergeTaskTimelineEntries<T extends TaskTimelineCursor>(current: T[], page: T[]) {
  return [...new Map([...current, ...page].map((entry) => [entry.id, entry])).values()].sort(
    taskTimelineOrder,
  );
}
