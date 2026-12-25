import { decode64, encode64, normalizeServer, type Pairing } from "./pairing-base.ts";

export interface PairingInvitationTransport extends Pairing {
  invitationId: string;
  expiresAt: number;
  hostPublicKey: string;
  targetDeviceName: string;
}
export interface PairingInvitation {
  id: string;
  link: string;
  expiresAt: number;
  targetDeviceName: string;
  singleUse: true;
}
export interface PairingJoinRequest {
  id: string;
  deviceName: string;
  platform?: string;
  publicKey: string;
  fingerprint: string;
  requestedAt: number;
  expiresAt: number;
  state: "pending" | "approved" | "rejected";
  scopeDescription: string;
}
export interface PairingInvitationStatus {
  invitationId?: string;
  invitation?: PairingInvitation;
  expiresAt?: number;
  state: "none" | "active" | "consumed" | "expired" | "revoked";
  requests: Omit<PairingJoinRequest, "publicKey">[];
}

export const assistedScreenPermissionCapability = "assisted_screen_permission_v1";
export const pairingDelegationCapability = "pairing-delegation";

export interface AssistedComputer {
  channel: string;
  name: string;
  fingerprint: string;
  approvedAt?: number;
  revokePending: boolean;
  desktopAuthorized: boolean;
}

export function invitationLink(invitation: PairingInvitationTransport): string {
  return `lumo://invite?${new URLSearchParams({
    server: normalizeServer(invitation.server),
    room: invitation.room,
    token: invitation.token,
    key: invitation.key,
    id: invitation.invitationId,
    expires: String(invitation.expiresAt),
    publicKey: invitation.hostPublicKey,
    name: invitation.targetDeviceName,
  })}`;
}
export function isPairingInvitation(input: string): boolean {
  return /^lumo:\/\/invite(?:[/?]|$)/i.test(input.trim());
}
export function parsePairingInvitation(
  input: string,
  now = Date.now(),
): PairingInvitationTransport {
  if (typeof input !== "string" || input.length > 4096) throw Error("协助配对邀请格式无效");
  const url = new URL(input.trim());
  if (
    url.protocol !== "lumo:" ||
    url.hostname !== "invite" ||
    url.username ||
    url.password ||
    url.hash ||
    !["", "/"].includes(url.pathname)
  )
    throw Error("请使用手机生成的协助配对邀请");
  const required = (key: string) => {
    const value = url.searchParams.get(key);
    if (!value) throw Error("协助配对邀请不完整");
    return value;
  };
  const result = {
    server: normalizeServer(required("server")),
    room: required("room"),
    token: required("token"),
    key: required("key"),
    invitationId: required("id"),
    expiresAt: Number(required("expires")),
    hostPublicKey: required("publicKey"),
    targetDeviceName: required("name"),
  };
  if (
    !/^[a-zA-Z0-9_-]{16,100}$/.test(result.room) ||
    !/^[a-zA-Z0-9_-]{32,100}$/.test(result.token) ||
    !/^[a-f0-9-]{36}$/i.test(result.invitationId) ||
    !Number.isSafeInteger(result.expiresAt) ||
    result.expiresAt <= now ||
    result.expiresAt > now + 610000 ||
    result.targetDeviceName.length > 80 ||
    !/^[A-Za-z0-9+/]{43}=$/.test(result.key) ||
    decode64(result.key).length !== 32 ||
    !/^[A-Za-z0-9+/]{87}=$/.test(result.hostPublicKey) ||
    decode64(result.hostPublicKey).length !== 65
  )
    throw Error("协助配对邀请已过期或内容无效，请重新生成");
  return result;
}
export async function delegationIdentity() {
  if (!globalThis.crypto?.subtle) throw Error("当前环境不支持安全设备身份，请更新客户端");
  const keys = await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, false, [
    "deriveBits",
  ]);
  const publicKey = encode64(new Uint8Array(await crypto.subtle.exportKey("raw", keys.publicKey)));
  return {
    privateKey: keys.privateKey,
    publicKey,
    fingerprint: await delegationFingerprint(publicKey),
  };
}
export async function delegationFingerprint(publicKey: string) {
  const raw = decode64(publicKey);
  if (raw.length !== 65 || raw[0] !== 4) throw Error("申请电脑的公钥无效");
  await crypto.subtle.importKey(
    "raw",
    Uint8Array.from(raw).buffer,
    { name: "ECDH", namedCurve: "P-256" },
    false,
    [],
  );
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", Uint8Array.from(raw).buffer));
  return [...digest]
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("")
    .match(/.{4}/g)!
    .join(" ")
    .toUpperCase();
}
export async function delegationSecret(
  privateKey: CryptoKey,
  peerPublicKey: string,
  invitationId: string,
  requestId: string,
) {
  const peer = await crypto.subtle.importKey(
    "raw",
    Uint8Array.from(decode64(peerPublicKey)).buffer,
    { name: "ECDH", namedCurve: "P-256" },
    false,
    [],
  );
  const bits = await crypto.subtle.deriveBits({ name: "ECDH", public: peer }, privateKey, 256);
  const material = await crypto.subtle.importKey("raw", bits, "HKDF", false, ["deriveBits"]);
  const key = await crypto.subtle.deriveBits(
    {
      name: "HKDF",
      hash: "SHA-256",
      salt: new TextEncoder().encode(invitationId),
      info: new TextEncoder().encode(`lumo-pairing-delegation-v1:${requestId}`),
    },
    material,
    256,
  );
  return encode64(new Uint8Array(key));
}
