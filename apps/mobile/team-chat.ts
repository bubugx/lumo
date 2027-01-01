import { useEffect, useState } from "react";
import { Platform } from "react-native";
import * as Crypto from "expo-crypto";
import * as DocumentPicker from "expo-document-picker";
import { Directory, File, Paths } from "expo-file-system";
import * as Sharing from "expo-sharing";
import {
  teamsWithAccess,
  type CollaborationCommand,
  type CollaborationState,
  type RemoteCollaborationReceipt,
} from "@lumo/protocol/team-collaboration";
import {
  requestTeamWorkspace,
  sendRemoteTeamChat,
  teamChatFileLimit,
  teamChatImageTypes,
  teamChatMentionPattern,
  teamChatMessageReference,
  withRemoteTeamUploads,
  type TeamChatDraft,
  type TeamChatFile,
  type TeamChatState,
  type TeamChatUpload,
} from "@lumo/protocol/team-chat";
import { escapeMentionAttribute, readMentionShortcode } from "@lumo/protocol/message-text";
import { connection } from "./connection";
import { localize } from "./mobile-copy";

export const emptyChat = { messages: [], pending: [], unread: {} } satisfies TeamChatState;
export const lumoChatMention = "lumo:guide";

const teamRequest =
  (deviceId: string) =>
  <T>(method: string, args: Record<string, unknown>) =>
    connection.requestToDevice<T>(deviceId, method, args);

export function teamChatCall<T>(deviceId: string, operation: string, args = {}) {
  return requestTeamWorkspace<T>(teamRequest(deviceId), operation, args);
}

export function useTeamChatIndex(deviceId: string | undefined, poll: boolean) {
  const [current, setCurrent] = useState<{
    deviceId: string;
    snapshot: CollaborationState;
    unread: TeamChatState["unread"];
  }>();
  useEffect(() => {
    if (!deviceId) {
      setCurrent(undefined);
      return;
    }
    if (!poll) return;
    let active = true;
    let busy = false;
    let version: string | undefined;
    let snapshot: CollaborationState | undefined;
    async function refresh() {
      if (busy || !deviceId) return;
      busy = true;
      try {
        const next = await teamChatCall<{ version: string; snapshot?: CollaborationState }>(
          deviceId,
          "team_collaboration_state",
          { version },
        );
        version = next.version;
        snapshot = next.snapshot ?? snapshot;
        if (!active || !snapshot) return;
        const state = snapshot;
        if (!teamsWithAccess(state).length) {
          setCurrent({ deviceId, snapshot: state, unread: {} });
          return;
        }
        setCurrent((previous) => ({
          deviceId,
          snapshot: state,
          unread:
            previous?.deviceId === deviceId && previous.snapshot.memberId === state.memberId
              ? previous.unread
              : {},
        }));
        const { unread } = await teamChatCall<TeamChatState>(deviceId, "team_chat_state");
        if (active) setCurrent({ deviceId, snapshot: state, unread });
      } catch {
        // The thread reports connection errors. Keep its last index while the Host reconnects.
      } finally {
        busy = false;
      }
    }
    void refresh();
    const timer = setInterval(refresh, 4000);
    return () => {
      active = false;
      clearInterval(timer);
    };
  }, [deviceId, poll]);
  return deviceId && current?.deviceId === deviceId ? current : undefined;
}

type ChatReference = { id: string; name: string; start: number; end: number };
export type MobileTeamDraft = {
  text: string;
  references: ChatReference[];
  replyTo?: string;
  files: TeamChatUpload[];
};
export const emptyTeamDraft: MobileTeamDraft = { text: "", references: [], files: [] };

export function replaceTeamText(
  draft: MobileTeamDraft,
  start: number,
  end: number,
  inserted: string,
): MobileTeamDraft {
  const shift = inserted.length - (end - start);
  return {
    ...draft,
    text: draft.text.slice(0, start) + inserted + draft.text.slice(end),
    references: draft.references.flatMap((ref) =>
      ref.end <= start
        ? [ref]
        : ref.start >= end
          ? [{ ...ref, start: ref.start + shift, end: ref.end + shift }]
          : [],
    ),
  };
}

export function editTeamText(
  draft: MobileTeamDraft,
  text: string,
  selection: { start: number; end: number },
) {
  if (draft.text === text) return draft;
  const shift = text.length - draft.text.length;
  const newEndFromSelection = selection.end + shift;
  if (
    newEndFromSelection >= selection.start &&
    newEndFromSelection <= text.length &&
    text.startsWith(draft.text.slice(0, selection.start)) &&
    draft.text.slice(selection.end) === text.slice(newEndFromSelection)
  )
    return replaceTeamText(
      draft,
      selection.start,
      selection.end,
      text.slice(selection.start, newEndFromSelection),
    );
  let start = 0;
  while (start < Math.min(text.length, draft.text.length) && text[start] === draft.text[start])
    start++;
  let end = draft.text.length;
  let newEnd = text.length;
  while (end > start && newEnd > start && draft.text[end - 1] === text[newEnd - 1]) {
    end--;
    newEnd--;
  }
  return replaceTeamText(draft, start, end, text.slice(start, newEnd));
}

export function makeTeamChatDraft(
  draft: MobileTeamDraft,
  commandId: string,
  members: ReadonlySet<string>,
): TeamChatDraft {
  const refs = [...draft.references].sort((a, b) => a.start - b.start);
  const ids = [...new Set(refs.map(({ id }) => id))];
  let at = 0;
  let text = "";
  for (const { id, name, start, end } of refs) {
    text +=
      draft.text.slice(at, start) +
      `[@ id="${escapeMentionAttribute(id)}" label="${escapeMentionAttribute(name)}" escaped="true"]`;
    at = end;
  }
  text = (text + draft.text.slice(at)).trim();
  return {
    commandId,
    text,
    replyTo: draft.replyTo,
    mentions: ids.filter((id) => members.has(id)),
    taskRefs: ids.filter((id) => id.startsWith("task:")).map((id) => id.slice(5)),
    messageRefs: [...new Set(ids.flatMap((id) => teamChatMessageReference(id) ?? []))],
    agentTarget: ids.includes(lumoChatMention)
      ? "lumo"
      : ids.find((id) => id.startsWith("chat-agent:"))?.slice(11),
    files: draft.files,
  };
}

export function plainTeamChatText(text: string) {
  return text.replace(teamChatMentionPattern, (token) => {
    const { label, id } = readMentionShortcode(token);
    return label ? (id?.startsWith("task:") ? "" : "@") + label : token;
  });
}

export function submitTeamChat(deviceId: string, teamId: string, draft: TeamChatDraft) {
  return sendRemoteTeamChat(teamRequest(deviceId), teamId, draft, Crypto.randomUUID);
}

export async function submitTeamCommentWithImages(
  deviceId: string,
  command: Extract<CollaborationCommand, { action: "comment" | "reply-comment" }>,
) {
  const { images, ...request } = command;
  const { result } = await withRemoteTeamUploads(
    teamRequest(deviceId),
    images,
    Crypto.randomUUID,
    (uploads) =>
      teamChatCall<{ result: RemoteCollaborationReceipt }>(deviceId, "team_collaboration_command", {
        request,
        uploads,
      }),
  );
  return result;
}

function fileBytes({ data }: TeamChatUpload) {
  return Math.floor((data.replace(/=+$/, "").length * 3) / 4);
}

export async function pickTeamChatFiles(current: TeamChatUpload[], imagesOnly = false) {
  const selection = await DocumentPicker.getDocumentAsync({
    ...(imagesOnly ? { type: teamChatImageTypes } : {}),
    multiple: true,
    copyToCacheDirectory: true,
    base64: false,
  });
  if (selection.canceled) return current;
  const tooLarge = () =>
    Error(
      localize(
        "最多添加 4 个非空附件，总大小不超过 2 MiB",
        "Add up to 4 nonempty files, totaling up to 2 MiB",
      ),
    );
  try {
    const sizes = selection.assets.map(
      (asset) =>
        asset.size ?? (Platform.OS === "web" ? asset.file?.size : new File(asset.uri).size) ?? 0,
    );
    const budget = teamChatFileLimit - current.reduce((sum, file) => sum + fileBytes(file), 0);
    if (
      current.length + sizes.length > 4 ||
      sizes.some((size) => size <= 0) ||
      sizes.reduce((sum, size) => sum + size, 0) > budget
    )
      throw tooLarge();
    const files = await Promise.all(
      selection.assets.map(async (asset) => {
        const data =
          Platform.OS === "web"
            ? await new Promise<string>((resolve, reject) => {
                const reader = new FileReader();
                if (!asset.file)
                  return reject(Error(localize("无法读取附件", "Could not read file")));
                reader.onload = () => resolve(String(reader.result).split(",", 2)[1] || "");
                reader.onerror = () => reject(reader.error);
                reader.readAsDataURL(asset.file);
              })
            : await new File(asset.uri).base64();
        return { name: asset.name, data };
      }),
    );
    if (
      files.some((file) => !fileBytes(file)) ||
      files.reduce((sum, file) => sum + fileBytes(file), 0) > budget
    )
      throw tooLarge();
    return [...current, ...files];
  } finally {
    for (const asset of selection.assets) {
      if (Platform.OS === "web") URL.revokeObjectURL(asset.uri);
      else {
        try {
          new File(asset.uri).delete();
        } catch {}
      }
    }
  }
}

export function readTeamChatFile(
  deviceId: string,
  teamId: string,
  messageId: string,
  file: number,
  taskId?: string,
) {
  return teamChatCall<string>(deviceId, taskId ? "team_task_comment_image" : "team_chat_file", {
    teamId,
    messageId,
    file,
    ...(taskId ? { taskId } : {}),
  });
}

export async function saveTeamChatFile(data: string, info: TeamChatFile) {
  // eslint-disable-next-line no-control-regex -- Remove control characters from attachment names.
  const name = info.name.replace(/[/\\\u0000-\u001f:*?"<>|]/g, "_");
  if (Platform.OS === "web") {
    const bytes = Uint8Array.from(atob(data), (char) => char.charCodeAt(0));
    const url = URL.createObjectURL(new Blob([bytes], { type: info.mime }));
    const link = document.createElement("a");
    link.href = url;
    link.download = name;
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    return;
  }
  if (!(await Sharing.isAvailableAsync()))
    throw Error(
      localize("此设备暂不支持保存附件", "Saving attachments is unavailable on this device"),
    );
  const directory = new Directory(Paths.cache, Crypto.randomUUID());
  directory.create();
  const item = new File(directory, name === "." || name === ".." ? "attachment" : name);
  item.write(data, { encoding: "base64" });
  await Sharing.shareAsync(item.uri, { mimeType: info.mime });
}
