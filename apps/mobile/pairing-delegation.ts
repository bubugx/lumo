import { localize } from "./mobile-copy";
export interface PairingInvitation {
  id: string;
  link: string;
  code?: string;
  expiresAt: number;
  targetDeviceName: string;
  singleUse: true;
}
export interface PairingConnectionRequest {
  id: string;
  deviceId?: string;
  deviceName: string;
  platform?: string;
  fingerprint: string;
  requestedAt: number;
  expiresAt: number;
  state: "pending" | "approved" | "rejected" | "expired";
  scopeDescription: string;
}
export interface PairingInvitationStatus {
  invitationId: string;
  expiresAt: number;
  state: "active" | "used" | "consumed" | "revoked" | "expired";
  requests: PairingConnectionRequest[];
  invitation?: PairingInvitation;
}
export type PairingStatusResponse = PairingInvitationStatus | { state: "none"; requests: [] };

/** Expiry only disables local actions. The host is authoritative about whether
 * a request was approved; a failed response is never optimistically replayed. */
export function invitationUsable(
  invitation: PairingInvitation,
  status: PairingInvitationStatus | undefined,
  now = Date.now(),
) {
  return (
    Number.isFinite(invitation.expiresAt) &&
    invitation.expiresAt > now &&
    (!status || status.state === "active") &&
    (!status || status.expiresAt > now)
  );
}

export function requestCanBeAnswered(
  invitation: PairingInvitation,
  status: PairingInvitationStatus,
  request: PairingConnectionRequest,
  now = Date.now(),
) {
  return (
    invitationUsable(invitation, status, now) &&
    status.invitationId === invitation.id &&
    request.state === "pending" &&
    request.expiresAt > now &&
    Boolean(request.id && request.fingerprint && request.deviceName && request.scopeDescription)
  );
}

export function validateInvitation(value: PairingInvitation) {
  if (
    !value ||
    typeof value.id !== "string" ||
    !value.id ||
    typeof value.link !== "string" ||
    !/^lumo:\/\/invite(?:[/?]|$)/i.test(value.link) ||
    value.link.length > 4096 ||
    !Number.isFinite(value.expiresAt) ||
    value.singleUse !== true ||
    typeof value.targetDeviceName !== "string"
  )
    throw Error(
      localize(
        "电脑返回的临时连接邀请无效，请更新电脑端后重试。",
        "The computer returned an invalid temporary invitation. Update Lumo on the computer and try again.",
      ),
    );
  return value;
}

export function validateInvitationStatus(value: PairingInvitationStatus, invitationId: string) {
  if (
    !value ||
    value.invitationId !== invitationId ||
    !["active", "used", "consumed", "revoked", "expired"].includes(value.state) ||
    !Number.isFinite(value.expiresAt) ||
    !Array.isArray(value.requests)
  )
    throw Error(
      localize(
        "连接请求状态无法核实，请重新读取。",
        "The request status could not be verified. Refresh it.",
      ),
    );
  return value;
}
