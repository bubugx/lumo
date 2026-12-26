import { chineseCopy, type Translate } from "./localization.ts";
export const shareLifetimeOptions = [
  { seconds: 3600, label: "1 小时" },
  { seconds: 86400, label: "1 天" },
  { seconds: 604800, label: "7 天" },
  { seconds: 2592000, label: "30 天" },
] as const;
export const shareMaxLifetimeMs = shareLifetimeOptions.at(-1)!.seconds * 1000;
export const shareDefaultLifetimeMs = 7 * 86400 * 1000;

export const shareLimits = {
  title: 120,
  agentName: 120,
  messages: 100,
  message: 32000,
  bytes: 5 * 1024 * 1024,
} as const;

export const shareRequestBytes = shareLimits.bytes + 1024;
export const legacyShareBytes = 128 * 1024;
export const shareUploadCapability = "conversation_share_upload_v1";

export type ShareLifetime = (typeof shareLifetimeOptions)[number]["seconds"];
export type ShareRole = "user" | "assistant" | "system";
export type ShareAgent = { name: string; logo?: string };
export type ShareMessage = { role: ShareRole; text: string; agent?: ShareAgent };
export type ShareContent = { title: string; messages: ShareMessage[] };
export type ShareDraftMessage = ShareMessage & {
  id: string;
  truncated?: boolean;
  revision?: string;
};
export type ShareHistory = { messages: ShareDraftMessage[]; previous: string | null };
export type ShareRecord = {
  id: string;
  url: string;
  title: string;
  createdAt: number;
  expiresAt: number;
  closed: boolean;
  messages: number;
};
export type ShareExpiry =
  { lifetime: ShareLifetime; expiresAt?: never } | { expiresAt: number; lifetime?: never };
export type ShareCreate = ShareContent & ShareExpiry & { requestId: string };
export type ShareCall = <T>(method: string, args?: Record<string, unknown>) => Promise<T>;

export const shareRoleLabels: Record<ShareRole, string> = {
  user: "用户",
  assistant: "助手",
  system: "系统",
};

export function shareRoleLabel(role: ShareRole, translate: Translate = chineseCopy) {
  const english = { user: "user", assistant: "assistant", system: "system" };
  return translate(shareRoleLabels[role], english[role]);
}

export const shareDefaultTitle = "会话分享";
export const shareMaskToken = "【已遮盖】";

export function redactShareText(text: string): string {
  return text
    .replace(
      /-----BEGIN [A-Z0-9 ]*PRIVATE KEY(?: BLOCK)?-----[\s\S]*?(?:-----END [A-Z0-9 ]*PRIVATE KEY(?: BLOCK)?-----|$)/g,
      "【私钥】",
    )
    .replace(/\b(?:LUMO1\.[A-Za-z0-9_-]+|(?:lumo|file):\/\/[^\s<>"'\x60]+)/gi, "【私有链接】")
    .replace(/^(\s*(?:cookie|set-cookie)\s*:)[^\r\n]+/gim, "$1 【凭据】")
    .replace(
      /\b((?:proxy-)?authorization\s*[:=]\s*["']?(?:basic|bearer|token)\s+|bearer\s+)[A-Za-z0-9._~+/=-]{6,}/gi,
      "$1【凭据】",
    )
    .replace(
      /\b((?:[\w.-]{0,128}(?:api[_-]?key|password|passwd|secret|token)|cookie|set-cookie)["']?\s*[:=]\s*)(?:"[^"\r\n]*"|'[^'\r\n]*'|\x60[^\x60\r\n]*\x60|[^\s,;\x60}"']+)/gi,
      "$1【凭据】",
    )
    .replace(
      /\b(?:sk-(?:[\w-]{16,})|gh[pousr]_[A-Za-z0-9_]{20,}|github_pat_[A-Za-z0-9_]{25,}|(?:AKIA|ASIA)[A-Z0-9]{16}|xox[baprs]-[A-Za-z0-9-]{10,}|AIza[A-Za-z0-9_-]{35}|eyJ[\w-]+\.[\w-]+\.[\w-]+)\b/g,
      "【凭据】",
    )
    .replace(
      /\b(https?|ftp|ssh|postgres(?:ql)?|mysql|redis(?:s)?):\/\/[^\s<>"'\x60【】]+/gi,
      (link) => {
        try {
          const url = new URL(link);
          if (
            url.username ||
            url.password ||
            url.search ||
            url.hash ||
            /^\/share\/[A-Za-z0-9_-]{32}$/.test(url.pathname)
          )
            return "【含敏感参数的链接】";
        } catch {
          return "【链接】";
        }
        return link;
      },
    )
    .replace(/(^|[^\w.+-])[\w.%+-]{1,64}@[\w.-]{1,253}\.[A-Za-z]{2,63}\b/g, "$1【邮箱】")
    .replace(
      /(^|[^\d.])(?:(?:\+?86[ -]?)?1[3-9]\d{9}|\+\d{1,3}(?:[ -]\d{2,4}){2,4}|\d{3}[ -]\d{3}[ -]\d{4})(?!\d)/g,
      "$1【电话号码】",
    )
    .replace(/(^|\D)\d{17}[\dXx](?![\dXx])/g, "$1【证件号码】")
    .replace(/(^|[^\w.])(?:\d{1,3}\.){3}\d{1,3}(?![\w.])/g, "$1【IP 地址】")
    .replace(/(^|[^\w:])([0-9a-f:]{2,39})(?![\w:])/gi, (match, prefix, address) => {
      if (address.split(":").length < 3) return match;
      try {
        new URL(`http://[${address}]`);
        return prefix + "【IP 地址】";
      } catch {
        return match;
      }
    })
    .replace(/\b[A-Za-z]:[\\/][^\s<>"'\x60【】]+/gi, "【本机路径】")
    .replace(
      /(^|[^\w:/])~?\/(?:Users|home|private|var|tmp|root|mnt|Volumes)\/[^\s<>"'\x60【】]+/gi,
      "$1【本机路径】",
    )
    .replace(/<@mention\b[^>]{0,3000}\/?\s*>|\[mention\b[^\]]{0,3000}\]/gi, "【提及】");
}

export function editShareSelection(
  text: string,
  start: number,
  end: number,
  mode: "mask" | "keep",
): string {
  if (start < 0 || end > text.length || start >= end) return text;
  return mode === "keep"
    ? text.slice(start, end)
    : text.slice(0, start) + shareMaskToken + text.slice(end);
}

export function shareExpiryError(
  expiresAt: number,
  now = Date.now(),
  translate: Translate = chineseCopy,
): string {
  if (!Number.isSafeInteger(expiresAt) || expiresAt <= now)
    return translate("到期时间必须晚于当前时间", "Expiration must be in the future");
  if (expiresAt > now + shareMaxLifetimeMs)
    return translate("到期时间最远可选 30 天后", "Expiration can be set up to 30 days ahead");
  return "";
}

export function shareLocalDateTime(value: number) {
  const time = new Date(value);
  const pad = (part: number) => String(part).padStart(2, "0");
  return `${time.getFullYear()}-${pad(time.getMonth() + 1)}-${pad(time.getDate())}T${pad(time.getHours())}:${pad(time.getMinutes())}`;
}

export function validateShareContent(
  content: ShareContent,
  maxBytes: number = shareLimits.bytes,
  translate: Translate = chineseCopy,
) {
  if (!content.messages.length)
    return {
      error: translate("请至少选择一条有内容的消息。", "Select at least one message with content."),
    };
  if (content.messages.length > shareLimits.messages)
    return {
      error: translate(
        `一次最多分享 ${shareLimits.messages} 条消息，请缩小选择范围。`,
        `Select up to ${shareLimits.messages} messages to share.`,
      ),
    };
  const title = content.title.trim();
  if (!title || /[\r\n]/.test(content.title) || content.messages.some(({ text }) => !text.trim()))
    return {
      error: translate(
        "分享标题或消息为空，或标题包含换行",
        "Provide a single-line title and make sure all selected messages contain text",
      ),
    };
  if (content.messages.some(({ text }) => text.length > shareLimits.message))
    return {
      error: translate(
        "单条消息过长，请仅保留要分享的片段。",
        "One message is too long. Select the excerpt you want to share.",
      ),
    };
  const bytes = new TextEncoder().encode(
    JSON.stringify({ title, messages: content.messages }),
  ).length;
  if (bytes > maxBytes)
    return {
      error:
        maxBytes === legacyShareBytes
          ? translate(
              "当前配对电脑最多支持 128 KB，请缩小选择范围或更新电脑端。",
              "This computer supports shares up to 128 KB. Narrow the selection or update Lumo on the computer.",
            )
          : translate(
              "分享超过 5 MB，请缩小选择范围。",
              "The share exceeds 5 MB. Narrow the selection.",
            ),
    };
  return { error: "", title, bytes };
}

export function shareContentError(
  content: ShareContent,
  maxBytes?: number,
  translate: Translate = chineseCopy,
): string {
  return validateShareContent(content, maxBytes, translate).error;
}

// Even with JSON escaping and the encrypted envelope, a part fits in a 1 MiB relay frame.
const sharePartLength = 96 * 1024;
const sharePartCount = Math.ceil(shareRequestBytes / (sharePartLength - 1));

export async function publishPairedShare(
  call: ShareCall,
  payload: ShareCreate,
  signal?: AbortSignal,
  translate: Translate = chineseCopy,
) {
  if (signal?.aborted) throw Error(translate("分享已取消。", "Share canceled."));
  const body = JSON.stringify(payload);
  if (new TextEncoder().encode(body).length <= legacyShareBytes + 1024)
    return call<{ share: ShareRecord }>("share_create", { payload });

  for (let start = 0, index = 0; start < body.length; index++) {
    let end = Math.min(start + sharePartLength, body.length);
    const last = body.charCodeAt(end - 1);
    if (end < body.length && last >= 0xd800 && last <= 0xdbff) end--;
    const args = { requestId: payload.requestId, index, chunk: body.slice(start, end) };
    if (end === body.length)
      return call<{ share: ShareRecord }>("share_create_part", { ...args, final: true });
    await call("share_create_part", args);
    if (signal?.aborted) throw Error(translate("分享已取消。", "Share canceled."));
    start = end;
  }
  throw Error(translate("分享内容为空。", "The share is empty."));
}

export function createShareUpload() {
  let pending: { id: string; bytes: number; chunks: string[] } | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;

  function reset() {
    clearTimeout(timer);
    pending = undefined;
  }

  function accept({
    requestId,
    index,
    chunk,
    final,
  }: Record<string, unknown>): ShareCreate | undefined {
    if (
      typeof requestId !== "string" ||
      !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(requestId) ||
      typeof index !== "number" ||
      !Number.isInteger(index) ||
      index < 0 ||
      index >= sharePartCount ||
      typeof chunk !== "string" ||
      !chunk.length ||
      chunk.length > sharePartLength ||
      (final !== undefined && final !== true)
    )
      throw Error("分享内容分段无效，请重试。");
    if (index === 0) {
      reset();
      pending = { id: requestId, bytes: 0, chunks: [] };
    }
    if (!pending || pending.id !== requestId || pending.chunks.length !== index)
      throw Error("分享传输已中断，请重试。");
    pending.bytes += new TextEncoder().encode(chunk).length;
    if (pending.bytes > shareRequestBytes) {
      reset();
      throw Error("分享超过 5 MB，请缩小选择范围。");
    }
    pending.chunks.push(chunk);
    if (!final) {
      clearTimeout(timer);
      timer = setTimeout(reset, 30_000);
      return;
    }
    const body = pending.chunks.join("");
    reset();
    const payload: ShareCreate | null = JSON.parse(body);
    if (payload?.requestId !== requestId) throw Error("分享内容分段无效，请重试。");
    return payload;
  }

  return { accept, reset };
}

export function shareExpiryLabel(value: number, locale = "zh-CN"): string {
  return new Date(value).toLocaleString(locale, {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  });
}
