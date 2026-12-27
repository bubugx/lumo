import { validateComposerFiles } from "@lumo/ui/composer-files";
import type { ComposerFile, ComposerUploadProgress } from "@lumo/ui/composer";
import type { MobileAttachment, Snapshot } from "@lumo/protocol/remote-types";
import { create } from "zustand";
import { computerObjectId } from "./computer-identity";
import { computerRequest, useComputerWorkspace } from "./computer-workspace";
import { devices } from "./devices";
import { uploadAttachment } from "@lumo/protocol/attachment-upload";
import { referenceBlock, type TextReference } from "./text-references";
import { isActiveSideChat } from "./tool-dock";

export type ComputerDraft = {
  creationId?: string;
  text: string;
  mentionIds: string[];
  files: ComposerFile[];
  textReferences?: TextReference[];
  pending?: {
    id: string;
    text: string;
    mentionIds: string[];
    attachmentIds: string[];
    fileIds?: string[];
    textReferences?: TextReference[];
    compatibilityText?: string;
  };
  stop?: { token: string };
  upload?: { active: boolean; message: string; files: Record<string, ComposerUploadProgress> };
};
const emptyDraft = (): ComputerDraft => ({ text: "", mentionIds: [], files: [] });
export const useComputerDrafts = create<{ drafts: Record<string, ComputerDraft> }>(() => ({
  drafts: {},
}));
const draftStorageKey = (key: string) => `lumo.computer-draft.v1:${key}`;
export function computerDraft(deviceId: string, sessionId: string): ComputerDraft {
  const key = computerObjectId(deviceId, sessionId || "new");
  const saved = useComputerDrafts.getState().drafts[key];
  if (saved) return saved;
  let draft = emptyDraft();
  try {
    const stored = JSON.parse(localStorage.getItem(draftStorageKey(key)) || "null");
    const strings = (value: unknown): value is string[] =>
      Array.isArray(value) && value.every((item) => typeof item === "string");
    if (stored && typeof stored.text === "string" && strings(stored.mentionIds)) {
      const pending = stored.pending;
      draft = {
        text: stored.text,
        mentionIds: stored.mentionIds,
        textReferences: Array.isArray(stored.textReferences) ? stored.textReferences : undefined,
        files: [],
        creationId: typeof stored.creationId === "string" ? stored.creationId : undefined,
        stop: typeof stored.stop?.token === "string" ? { token: stored.stop.token } : undefined,
        pending:
          pending &&
          typeof pending.id === "string" &&
          typeof pending.text === "string" &&
          strings(pending.mentionIds) &&
          strings(pending.attachmentIds) &&
          (!pending.fileIds || strings(pending.fileIds))
            ? pending
            : undefined,
      };
    }
  } catch {
    // The remote conversation stays usable when local storage is unavailable.
  }
  useComputerDrafts.setState((state) => ({ drafts: { ...state.drafts, [key]: draft } }));
  return draft;
}
export function updateComputerDraft(
  deviceId: string,
  sessionId: string,
  update: Partial<ComputerDraft>,
) {
  const key = computerObjectId(deviceId, sessionId || "new");
  const draft = { ...computerDraft(deviceId, sessionId), ...update };
  useComputerDrafts.setState((state) => ({ drafts: { ...state.drafts, [key]: draft } }));
  try {
    const { files: _files, upload: _upload, ...persisted } = draft;
    localStorage.setItem(draftStorageKey(key), JSON.stringify(persisted));
  } catch {
    // Keep the live draft even when persistence is full.
  }
}

export async function refreshComputerConversation(
  deviceId: string,
  sessionId: string,
  side = false,
) {
  const snapshot = await computerRequest<Snapshot>(
    deviceId,
    "snapshot",
    side ? { sideSessionId: sessionId } : { sessionId },
  );
  devices.updateSnapshotFor(deviceId, snapshot);
  return snapshot.sessions.find((session) => session.id === sessionId);
}

export async function uploadComputerFile(
  deviceId: string,
  file: ComposerFile,
  progress?: (received: number, total: number) => void,
): Promise<MobileAttachment> {
  const previous = uploads.get(deviceId) || Promise.resolve();
  const operation = previous
    .catch(() => {})
    .then(() =>
      uploadAttachment((method, args) => computerRequest(deviceId, method, args), file, progress),
    );
  uploads.set(deviceId, operation);
  try {
    return await operation;
  } finally {
    if (uploads.get(deviceId) === operation) uploads.delete(deviceId);
  }
}

const uploads = new Map<string, Promise<unknown>>();
function updateUpload(deviceId: string, sessionId: string, upload: ComputerDraft["upload"]) {
  const key = computerObjectId(deviceId, sessionId);
  const draft = computerDraft(deviceId, sessionId);
  // Progress is transient: avoid rewriting local storage on every acknowledged chunk.
  useComputerDrafts.setState((state) => ({
    drafts: { ...state.drafts, [key]: { ...draft, upload } },
  }));
}
const sends = new Map<string, Promise<void>>();
export function sendComputerMessage(
  deviceId: string,
  sessionId: string,
  progress?: (message: string) => void,
  submission?: Pick<ComputerDraft, "text" | "mentionIds" | "files" | "textReferences">,
  side = false,
) {
  const key = computerObjectId(deviceId, sessionId);
  const current = sends.get(key);
  if (current) return current;
  const operation = (async () => {
    const current = computerDraft(deviceId, sessionId);
    if (current.pending) throw Error("上一条消息的发送结果待核对，请先核对原消息。");
    const draft = submission || current;
    const references = draft.textReferences || [];
    const compatibility =
      !!references.length &&
      !devices.snapshotFor(deviceId)?.snapshot?.capabilities?.includes("text_references");
    const formatted = [draft.text, ...references.map((reference) => referenceBlock(reference).text)]
      .filter(Boolean)
      .join("\n\n");
    if (references.length > 100 || formatted.length > 100000)
      throw Error("正文与引用合计最多 100000 字，单条消息最多添加 100 个引用。");
    const attachments: MobileAttachment[] = [];
    const states: Record<string, ComposerUploadProgress> = Object.fromEntries(
      draft.files.map((file) => [
        file.id,
        { received: 0, total: file.size, state: "queued" as const },
      ]),
    );
    const report = (message: string) => {
      updateUpload(deviceId, sessionId, { active: true, message, files: { ...states } });
      progress?.(message);
    };
    report(draft.files.length ? "正在准备附件上传…" : "正在发送至执行电脑…");
    try {
      for (const file of draft.files) {
        attachments.push(
          await uploadComputerFile(deviceId, file, (received, total) => {
            states[file.id] = {
              received,
              total,
              state: received >= total ? "saving" : "uploading",
            };
            report(
              `正在传到执行电脑：${file.name} · ${Math.round((received / Math.max(1, total)) * 100)}%`,
            );
          }),
        );
        states[file.id] = { received: file.size, total: file.size, state: "uploaded" };
        report(`附件已上传：${file.name}`);
      }
    } catch (error) {
      for (const attachment of attachments)
        void computerRequest(deviceId, "upload_remove", { uploadId: attachment.id }).catch(
          () => {},
        );
      updateUpload(deviceId, sessionId, {
        active: false,
        message: "附件上传失败，文件已保留，可重新发送。",
        files: Object.fromEntries(
          Object.entries(states).map(([id, state]) => [id, { ...state, state: "failed" as const }]),
        ),
      });
      throw error;
    }
    const pending = {
      id: crypto.randomUUID(),
      text: draft.text,
      mentionIds: [...draft.mentionIds],
      attachmentIds: attachments.map((attachment) => attachment.id),
      fileIds: draft.files.map((file) => file.id),
      textReferences: references,
      compatibilityText: compatibility ? formatted : undefined,
    };
    updateComputerDraft(deviceId, sessionId, { pending });
    report("正在发送至执行电脑…");
    try {
      await postComputerMessage(deviceId, sessionId, pending);
    } finally {
      updateUpload(deviceId, sessionId, { active: false, message: "", files: { ...states } });
    }
    acceptComputerMessage(deviceId, sessionId, pending.id);
    await refreshComputerConversation(deviceId, sessionId, side).catch(() => {});
  })().finally(() => sends.delete(key));
  sends.set(key, operation);
  return operation;
}

function postComputerMessage(
  deviceId: string,
  sessionId: string,
  pending: NonNullable<ComputerDraft["pending"]>,
) {
  return computerRequest(deviceId, "send_message", {
    sessionId,
    clientMessageId: pending.id,
    text: pending.compatibilityText ?? pending.text,
    mentionIds: pending.mentionIds,
    attachmentIds: pending.attachmentIds,
    ...(pending.compatibilityText === undefined && pending.textReferences?.length
      ? { textReferences: pending.textReferences }
      : {}),
  });
}

export function acceptComputerMessage(deviceId: string, sessionId: string, id: string) {
  const draft = computerDraft(deviceId, sessionId);
  if (draft.pending?.id !== id) return;
  const sameText = draft.text === draft.pending.text;
  const sentReferences = new Set(draft.pending.textReferences?.map((reference) => reference.id));
  for (const uploadId of draft.pending.attachmentIds)
    void computerRequest(deviceId, "upload_remove", { uploadId }).catch(() => {});
  updateComputerDraft(deviceId, sessionId, {
    pending: undefined,
    upload: undefined,
    files: draft.files.filter((file) => !draft.pending?.fileIds?.includes(file.id)),
    textReferences: draft.textReferences?.filter((reference) => !sentReferences.has(reference.id)),
    ...(sameText ? { text: "", mentionIds: [] } : {}),
  });
}

export async function reconcileComputerMessage(deviceId: string, sessionId: string, side = false) {
  const pending = computerDraft(deviceId, sessionId).pending;
  if (!pending) return true;
  const receipt = await computerRequest<{ accepted: boolean }>(deviceId, "message_receipt", {
    sessionId,
    clientMessageId: pending.id,
  });
  if (receipt.accepted) acceptComputerMessage(deviceId, sessionId, pending.id);
  await refreshComputerConversation(deviceId, sessionId, side).catch(() => {});
  return receipt.accepted;
}

/** Retries keep the original identity and immutable payload; this cannot create a second turn. */
export async function retryComputerMessage(deviceId: string, sessionId: string, side = false) {
  const pending = computerDraft(deviceId, sessionId).pending;
  if (!pending || (await reconcileComputerMessage(deviceId, sessionId, side))) return;
  await postComputerMessage(deviceId, sessionId, pending);
  acceptComputerMessage(deviceId, sessionId, pending.id);
  await refreshComputerConversation(deviceId, sessionId, side).catch(() => {});
}

export function appendComputerDraft(
  deviceId: string,
  sessionId: string,
  text: string,
  files: ComposerFile[] = [],
) {
  const active = useComputerWorkspace.getState().active;
  if (
    (active?.deviceId !== deviceId || active.sessionId !== sessionId) &&
    !isActiveSideChat(computerObjectId(deviceId, sessionId))
  )
    throw Error("请在目标会话中重新添加内容");
  const draft = computerDraft(deviceId, sessionId);
  validateComposerFiles([...draft.files, ...files]);
  updateComputerDraft(deviceId, sessionId, {
    text: [draft.text, text].filter(Boolean).join("\n\n"),
    files: [...draft.files, ...files],
  });
}
