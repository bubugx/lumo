import { test } from "node:test";
import assert from "node:assert/strict";
import {
  invitationUsable,
  requestCanBeAnswered,
  validateInvitation,
  validateInvitationStatus,
  type PairingConnectionRequest,
  type PairingInvitation,
  type PairingInvitationStatus,
} from "./pairing-delegation.ts";

const invitation: PairingInvitation = {
  id: "invite",
  link: "lumo://invite?test=fixture",
  expiresAt: 2000,
  targetDeviceName: "电脑 A",
  singleUse: true,
};
const request: PairingConnectionRequest = {
  id: "request",
  deviceName: "电脑 B",
  platform: "macOS",
  fingerprint: "SHA256:public-key",
  requestedAt: 1000,
  expiresAt: 1800,
  state: "pending",
  scopeDescription: "允许电脑协作，敏感操作仍按目标审批",
};
const status: PairingInvitationStatus = {
  invitationId: "invite",
  expiresAt: 2000,
  state: "active",
  requests: [request],
};

test("delegated pairing disables expired, consumed, unknown or incomplete approval", () => {
  assert.equal(requestCanBeAnswered(invitation, status, request, 1200), true);
  assert.equal(requestCanBeAnswered(invitation, status, request, 1900), false);
  assert.equal(
    requestCanBeAnswered(invitation, { ...status, state: "used" }, request, 1200),
    false,
  );
  assert.equal(
    requestCanBeAnswered(invitation, { ...status, invitationId: "other" }, request, 1200),
    false,
  );
  assert.equal(
    requestCanBeAnswered(invitation, status, { ...request, fingerprint: "" }, 1200),
    false,
  );
  assert.equal(
    requestCanBeAnswered(invitation, status, { ...request, scopeDescription: "" }, 1200),
    false,
  );
  assert.equal(
    requestCanBeAnswered(invitation, status, { ...request, state: "approved" }, 1200),
    false,
  );
  assert.equal(invitationUsable(invitation, status, 2001), false);
});

test("responses must identify the exact short-lived invitation", () => {
  assert.equal(validateInvitation(invitation), invitation);
  // @ts-expect-error The host may return an invalid single-use flag at runtime.
  assert.throws(() => validateInvitation({ ...invitation, singleUse: false }));
  assert.throws(() => validateInvitationStatus(status, "different"));
  assert.equal(validateInvitationStatus(status, "invite"), status);
});
