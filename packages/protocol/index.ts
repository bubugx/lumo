import { encode64, decode64, normalizeServer, type Pairing } from "./pairing-base.ts";
import type { RemoteTaskCenterBootstrap } from "./remote-types";
export { encode64, decode64, normalizeServer } from "./pairing-base.ts";
export type { Pairing } from "./pairing-base.ts";
export {
  invitationLink,
  isPairingInvitation,
  parsePairingInvitation,
  delegationIdentity,
  delegationFingerprint,
  delegationSecret,
  assistedScreenPermissionCapability,
  pairingDelegationCapability,
} from "./pairing-delegation.ts";
export type {
  PairingInvitationTransport,
  PairingInvitation,
  PairingInvitationStatus,
  PairingJoinRequest,
  AssistedComputer,
} from "./pairing-delegation.ts";
export interface Packet {
  v: number;
  nonce: string;
  data: string;
}
export interface RemoteMessage {
  id?: string;
  type: string;
  method?: string;
  args?: Record<string, unknown>;
  result?: unknown;
  error?: string;
  capabilities?: string[];
  taskCenterBootstrap?: RemoteTaskCenterBootstrap;
  receiptId?: string;
}
export type {
  ContextApplyResult,
  ContextAttachmentRef,
  ContextExecutionPolicy,
  ContextHistory,
  ContextProjectRef,
  ContextProjection,
  ContextResourceRef,
  ContextRuntimeEvent,
  ContextSnapshot,
  ContextSnapshotInput,
  ContextState,
} from "./context-sharing.ts";
import { gcm } from "@noble/ciphers/aes";
export const PROTOCOL_VERSION = 1;
export const REMOTE_PACKET_MAX_AGE_MS = 120_000;
export const REMOTE_METHODS = [
  "snapshot",
  "view_session",
  "mark_session_viewed",
  "message_history",
  "new_session",
  "lumo_open",
  "lumo_work_list",
  "lumo_appearance_get",
  "lumo_settings_get",
  "lumo_settings_save",
  "send_message",
  "get_message",
  "stop_run",
  "respond_approval",
  "upload_begin",
  "upload_chunk",
  "upload_finish",
  "upload_remove",
  "manage_session",
  "browse_projects",
  "select_project",
  "configure_session",
  "manage_queue",
  "manage_team",
  "device_task_state",
  "device_task_events",
];
export function pairingLink(server: string, room: string, token: string, key: string): string {
  return `lumo://pair?${new URLSearchParams({ server: normalizeServer(server), room, token, key })}`;
}
/** Versioned clipboard transport for computer pairing; contains the same private
 * credentials as the mobile QR link and still requires host-side consent. */
export function pairingCode(server: string, room: string, token: string, key: string): string {
  const link = pairingLink(server, room, token, key);
  parsePairingLink(link);
  return (
    "LUMO1." +
    encode64(new TextEncoder().encode(link))
      .replace(/\+/g, "-")
      .replace(/\//g, "_")
      .replace(/=+$/, "")
  );
}
export function parsePairingLink(link: string): Pairing {
  if (typeof link !== "string" || link.length > 4096)
    throw new Error("配对串格式不正确，请重新复制");
  link = link.trim();
  if (link.startsWith("LUMO")) {
    const code = link.replace(/\s/g, "");
    if (!/^LUMO1\.[A-Za-z0-9_-]+$/.test(code))
      throw new Error("配对串版本不支持或内容已损坏，请重新生成");
    const encoded = code.slice(6).replace(/-/g, "+").replace(/_/g, "/");
    try {
      link = new TextDecoder("utf-8", { fatal: true }).decode(
        decode64(encoded.padEnd(Math.ceil(encoded.length / 4) * 4, "=")),
      );
    } catch {
      throw new Error("配对串已损坏，请重新复制");
    }
  }
  let u;
  try {
    u = new URL(link);
  } catch {
    throw new Error("请粘贴 Lumo 电脑端生成的完整配对串");
  }
  if (
    u.protocol !== "lumo:" ||
    u.hostname !== "pair" ||
    u.username ||
    u.password ||
    u.hash ||
    !["", "/"].includes(u.pathname)
  )
    throw new Error("请使用 Lumo 电脑端生成的配对串或手机扫码");
  const get = (name: string) => {
    const value = u.searchParams.get(name);
    if (!value) throw new Error(`配对链接缺少 ${name}`);
    return value;
  };
  const data = {
    server: normalizeServer(get("server")),
    room: get("room"),
    token: get("token"),
    key: get("key"),
  };
  if (
    !/^[a-zA-Z0-9_-]{16,100}$/.test(data.room) ||
    !/^[a-zA-Z0-9_-]{32,100}$/.test(data.token) ||
    !/^[A-Za-z0-9+/]{43}=$/.test(data.key) ||
    decode64(data.key).length !== 32
  )
    throw new Error("配对信息已损坏，请重新复制");
  return data;
}
export function encryptPacket(
  key: string,
  room: string,
  value: unknown,
  random: (n: number) => Uint8Array,
): Packet {
  const nonce = random(12);
  const plaintext = new TextEncoder().encode(JSON.stringify({ time: Date.now(), value }));
  const ciphertext = gcm(decode64(key), nonce, new TextEncoder().encode(room)).encrypt(plaintext);
  return { v: 1, nonce: encode64(nonce), data: encode64(ciphertext) };
}
export function decryptPacket(key: string, room: string, packet: Packet): unknown {
  return decryptPacketDetails(key, room, packet).value;
}
/** Authenticated metadata is retained for replay windows; the wire format is unchanged. */
export function decryptPacketDetails(
  key: string,
  room: string,
  packet: Packet,
): { time: number; value: unknown } {
  if (
    packet?.v !== 1 ||
    typeof packet.nonce !== "string" ||
    typeof packet.data !== "string" ||
    packet.data.length > 1400000
  )
    throw new Error("远程消息格式不正确");
  const plain = gcm(decode64(key), decode64(packet.nonce), new TextEncoder().encode(room)).decrypt(
    decode64(packet.data),
  );
  const body = JSON.parse(new TextDecoder().decode(plain));
  if (!Number.isFinite(body.time) || Math.abs(Date.now() - body.time) > REMOTE_PACKET_MAX_AGE_MS)
    throw new Error("远程消息已过期，请检查设备时间");
  return { time: body.time, value: body.value };
}
