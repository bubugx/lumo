export type TeamChatFile = { name: string; size: number; mime: string };
export type TeamChatUpload = { name: string; data: string };

export const teamChatFileLimit = 2 * 1024 * 1024;
export const teamChatTextLimit = 4000;
export const teamChatImageTypes = ["image/png", "image/jpeg", "image/webp", "image/gif"];

export function teamChatFilePreviewKind({ mime, name }: TeamChatFile) {
  if (teamChatImageTypes.includes(mime)) return "image";
  if (mime === "application/pdf" || /\.pdf$/i.test(name)) return "pdf";
  if (
    mime.startsWith("text/") ||
    /\.(txt|md|mdx|markdown|csv|tsv|jsonl?|log|xml|ya?ml|toml|ini|diff|patch|html?|css|jsx?|tsx?|py|rs|sh|sql)$/i.test(
      name,
    )
  )
    return "text";
  return "unsupported";
}

export function decodeTeamChatFile(data: string) {
  return Uint8Array.from(atob(data), (character) => character.charCodeAt(0));
}

export function teamChatDates(locale: string) {
  const options = { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" } as const;
  return {
    thisYear: new Intl.DateTimeFormat(locale, options),
    otherYear: new Intl.DateTimeFormat(locale, { ...options, year: "numeric" }),
  };
}

export type TeamChatDraft = {
  commandId: string;
  text: string;
  replyTo?: string;
  mentions: string[];
  taskRefs?: string[];
  messageRefs?: string[];
  agentTarget?: string;
  files?: TeamChatUpload[];
};

export type TeamChatMessage = {
  id: string;
  seq: number;
  author: string;
  text: string;
  at: number;
  replyTo: string | null;
  mentions: string[];
  taskRefs?: string[] | null;
  messageRefs?: string[] | null;
  agentTarget?: string | null;
  agent?: "lumo" | "member" | null;
  attachments?: TeamChatFile[] | null;
  discussion?: TeamChatDiscussion | null;
  recalled?: true;
};

export type TeamChatDiscussion = {
  taskId: string;
  taskTitle: string;
  title: string;
  text: string;
};

export type TeamChatDiscussionReplies = {
  messages: TeamChatMessage[];
  hasOlder: boolean;
  recalledIds?: string[];
};

export type TeamChatPending = Omit<TeamChatMessage, "seq"> & { error: string | null };

export type TeamChatState = {
  unread: Record<string, number>;
  messages: TeamChatMessage[];
  pending: TeamChatPending[];
  hasOlder?: boolean;
  recalledIds?: string[];
};
export type TeamChatHistory = {
  messages: TeamChatMessage[];
  hasOlder: boolean;
  hasNewer: boolean;
};

export function applyTeamChatRecalls(messages: TeamChatMessage[], recalledIds?: readonly string[]) {
  if (!recalledIds?.length) return messages;
  const recalled = new Set(recalledIds);
  return messages.map((message) =>
    !message.recalled && recalled.has(message.id)
      ? {
          id: message.id,
          seq: message.seq,
          author: message.author,
          text: "",
          at: message.at,
          replyTo: message.replyTo,
          mentions: [],
          recalled: true as const,
        }
      : message,
  );
}

export const teamWorkspaceCapability = "team_workspace_v1";
export const teamChatMentionPattern = /(\[@[ \t]+[^\]\r\n]+\])/g;

export function teamChatMessageReference(id: string) {
  return /^chat-message:(.*)$/.exec(id)?.[1] ?? /^chat-file:\d+:(.*)$/.exec(id)?.[1];
}

type Request = <T>(method: string, args: Record<string, unknown>) => Promise<T>;

export async function requestTeamWorkspace<T>(
  request: Request,
  operation: string,
  args: Record<string, unknown>,
): Promise<T> {
  type Page = { value: T } | { id: string; page: string; next: number | null };
  let response = await request<Page>("native_team_workspace", { operation, args });
  if ("value" in response) return response.value;
  const id = response.id;
  let size = 0;
  const pages: Uint8Array[] = [];
  for (;;) {
    if (!("page" in response) || response.id !== id) throw Error("团队响应分页无效");
    const bytes = Uint8Array.from(atob(response.page), (char) => char.charCodeAt(0));
    size += bytes.length;
    if (!bytes.length || size > 16 * 1024 * 1024) throw Error("团队响应长度无效");
    pages.push(bytes);
    if (response.next === null) {
      // React Native's TextDecoder polyfill decodes complete buffers.
      const body = new Uint8Array(size);
      let offset = 0;
      for (const page of pages) {
        body.set(page, offset);
        offset += page.length;
      }
      return JSON.parse(new TextDecoder().decode(body)) as T;
    }
    if (response.next !== size) throw Error("团队响应分页顺序无效");
    response = await request<Page>("native_team_workspace", {
      operation: "page",
      args: { id, offset: size },
    });
  }
}

export async function sendRemoteTeamChat(
  request: Request,
  teamId: string,
  draft: TeamChatDraft,
  newId: () => string,
) {
  const { files, ...message } = draft;
  return withRemoteTeamUploads(request, files, newId, (uploads) =>
    requestTeamWorkspace<void>(request, "team_chat_send", {
      teamId,
      draft: message,
      ...(uploads.length ? { uploads } : {}),
    }),
  );
}

export async function withRemoteTeamUploads<T>(
  request: Request,
  files: TeamChatUpload[] | undefined,
  newId: () => string,
  send: (uploads: { id: string; name: string }[]) => Promise<T>,
) {
  const uploads: { id: string; name: string }[] = [];
  try {
    for (const file of files ?? []) {
      const id = newId();
      uploads.push({ id, name: file.name });
      const size = Math.floor((file.data.replace(/=+$/, "").length * 3) / 4);
      const { chunkSize } = await request<{ chunkSize: number }>("native_upload_begin", {
        uploadId: id,
        name: "team-chat-attachment",
        size,
      });
      if (!Number.isSafeInteger(chunkSize) || chunkSize < 4 || chunkSize > 262144)
        throw Error("附件分块大小无效");
      const chunk = chunkSize - (chunkSize % 4);
      for (let at = 0; at < file.data.length; at += chunk)
        await request("native_upload_chunk", {
          uploadId: id,
          offset: (at / 4) * 3,
          data: file.data.slice(at, at + chunk),
        });
    }
    return await send(uploads);
  } finally {
    await Promise.allSettled(
      uploads.map(({ id }) => request("native_upload_remove", { uploadId: id })),
    );
  }
}
