import {
  redactShareText,
  shareLimits,
  type ShareCreate,
  type ShareDraftMessage,
  type ShareHistory,
  type ShareRecord,
} from "@lumo/protocol/conversation-share";
import { agentLogoFile } from "@lumo/protocol/agent-brand";
import { isLumoReceiptMessage } from "@lumo/protocol/message-text";
import { call } from "./bridge";
import { AGENTS } from "./hub-defaults";
import { messageMarkdownText, messageTextRevision } from "./message-text";
import { serviceAddress } from "./service";
import { readTranscriptBlock } from "./transcript-text";
import type { Agent, Message, Session } from "./types";

const pageSize = 6;
const textPageSize = 32000;
const publicPath = /^\/share\/[A-Za-z0-9_-]{32}$/;

function sourceMessages(session: Session) {
  return session.messages.filter(
    (message) =>
      !message.removedFromConversation &&
      !isLumoReceiptMessage(message) &&
      message.blocks.some((block) => block.type === "text" && !block.textReference),
  );
}

async function shareText(message: Message) {
  const blocks = message.blocks.filter((block) => block.type === "text" && !block.textReference);
  const body = (await Promise.all(blocks.map(readTranscriptBlock)))
    .map((block) => block.text)
    .join("\n");
  // Keep visible prose only and remove direction controls that can obscure the preview.
  return redactShareText(
    messageMarkdownText(body, message.role === "assistant")
      // eslint-disable-next-line no-control-regex
      .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u202a-\u202e\u2066-\u2069]/g, "")
      .replace(/\p{Surrogate}/gu, "")
      .trim(),
  );
}

function textPage(text: string, offset = 0) {
  let end = Math.min(offset + textPageSize, text.length);
  const last = text.charCodeAt(end - 1);
  if (end < text.length && last >= 0xd800 && last <= 0xdbff) end--;
  return { text: text.slice(offset, end), nextOffset: end < text.length ? end : null };
}

function shareAgent(message: Message, session: Session, agents: readonly Agent[]) {
  if (message.role !== "assistant") return;
  const id = message.agentId || (session.mode === "team" ? undefined : session.agentId);
  const agent = agents.find((agent) => agent.id === id) || AGENTS.find((agent) => agent.id === id);
  const name = redactShareText(agent?.name || message.name || "")
    .replace(/[\s\u202a-\u202e\u2066-\u2069]+/g, " ")
    .slice(0, shareLimits.agentName)
    .replace(/\p{Surrogate}/gu, "")
    .trim();
  if (!name) return;
  return { name, ...(agentLogoFile(id) ? { logo: id } : {}) };
}

async function history(
  session: Session,
  before: unknown,
  agents: readonly Agent[],
): Promise<ShareHistory> {
  const messages = sourceMessages(session);
  const end =
    before === undefined ? messages.length : messages.findIndex((message) => message.id === before);
  if (end < 0) throw Error("历史消息位置已失效，请重新打开分享预览。");
  const start = Math.max(0, end - pageSize);
  const rows = await Promise.all(
    messages.slice(start, end).map(async (message): Promise<ShareDraftMessage | undefined> => {
      const full = await shareText(message);
      const { text, nextOffset } = textPage(full);
      const agent = shareAgent(message, session, agents);
      return text.trim()
        ? {
            id: message.id,
            role: message.role,
            text,
            ...(agent ? { agent } : {}),
            ...(nextOffset === null
              ? {}
              : { truncated: true, revision: messageTextRevision(full) }),
          }
        : undefined;
    }),
  );
  return {
    messages: rows.filter((message) => message !== undefined),
    previous: start ? messages[start].id : null,
  };
}

export async function dispatchConversationShare(
  method: string,
  args: Record<string, unknown>,
  sessions: readonly Session[],
  agents: readonly Agent[] = AGENTS,
): Promise<unknown> {
  if (method === "share_history" || method === "share_text") {
    const session = sessions.find((item) => item.id === args.sessionId);
    if (!session) throw Error("会话不存在，请重新选择。");
    if (method === "share_history") return history(session, args.before, agents);
    const message = sourceMessages(session).find((item) => item.id === args.messageId);
    const offset = args.offset;
    if (!message || typeof offset !== "number" || !Number.isSafeInteger(offset) || offset < 0)
      throw Error("消息位置已失效，请重新打开分享预览。");
    const text = await shareText(message);
    if (args.revision !== undefined && args.revision !== messageTextRevision(text))
      throw Error("这条消息已更新，请重新打开分享以读取最新正文。");
    return textPage(text, offset);
  }
  const action = (
    {
      share_list: "list",
      share_create: "create",
      share_update: "update",
      share_delete: "delete",
    } as const
  )[method];
  if (!action) throw Error("未知的会话分享操作。");
  const id = action === "update" || action === "delete" ? args.id : undefined;
  const request = (payload?: unknown) =>
    call<{ shares?: ShareRecord[]; share?: ShareRecord } | null>("remote_conversation_share", {
      action,
      id,
      payload,
    });
  const payload = action === "create" || action === "update" ? args.payload : undefined;
  const result = await request(payload).catch((error: unknown) => {
    const detail = error instanceof Error ? error.message : error;
    const share = payload as ShareCreate | undefined;
    if (
      action !== "create" ||
      typeof detail !== "string" ||
      !/^body\/messages\/\d+ must NOT have additional properties$/.test(detail) ||
      !share?.messages?.some((item) => item.agent)
    )
      throw error;
    // Older share servers validate the message fields before processing the request ID.
    return request({
      ...share,
      messages: share.messages.map(({ role, text }) => ({ role, text })),
    });
  });
  for (const share of result?.shares ?? (result?.share ? [result.share] : [])) {
    if (!publicPath.test(share.url)) throw Error("分享服务返回了无效的链接。");
    share.url = new URL(share.url, serviceAddress()).href;
  }
  return result;
}
