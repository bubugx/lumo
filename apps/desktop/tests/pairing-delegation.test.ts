import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  delegationIdentity,
  delegationSecret,
  encryptPacket,
  decryptPacket,
  parsePairingInvitation,
  invitationLink,
  encode64,
} from "@lumo/protocol";
import { DeviceChannel } from "@lumo/protocol/device-channel";
import { DeviceRegistry } from "@lumo/protocol/device-registry";
import { PairingDelegationHost } from "../src/lib/pairing-delegation";

const native = vi.hoisted(() => ({
  storage: new Map<string, string>(),
  calls: [] as { method: string; args: any }[],
  listener: undefined as undefined | ((event: { payload: any }) => void),
  counter: 0,
  controller: undefined as undefined | ((value: unknown) => void),
  revokeFailure: false,
}));
vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(async (_event, listener) => {
    native.listener = listener;
    return () => {};
  }),
}));
vi.mock("../src/lib/device-storage", () => ({
  deviceRead: async (key: string) => native.storage.get(key) || null,
  deviceWrite: async (key: string, value: string) => {
    native.storage.set(key, value);
  },
  deviceRemove: async (key: string) => {
    native.storage.delete(key);
  },
}));
vi.mock("../src/lib/bridge", () => ({
  call: async (method: string, args: any) => {
    native.calls.push({ method, args });
    if (method === "remote_revoke" && native.revokeFailure) throw Error("offline");
    if (method === "remote_send") native.controller?.({ type: "packet", payload: args.packet });
    if (method === "remote_pair")
      return {
        room: `room${String(++native.counter).padStart(20, "0")}`,
        desktopToken: "d".repeat(40),
        mobileToken: "m".repeat(40),
        expires: args.ttlSeconds ? Date.now() + args.ttlSeconds * 1000 : 0,
      };
    if (method === "remote_credentials") {
      const key = `credentials:${args.channel}`;
      if (args.clear) native.storage.delete(key);
      else if (args.value) native.storage.set(key, JSON.stringify(args.value));
      return native.storage.has(key) ? JSON.parse(native.storage.get(key)!) : null;
    }
    if (method === "remote_set_screen_permission") {
      const key = `credentials:${args.channel}`;
      const current = JSON.parse(native.storage.get(key)!);
      expect(current.room).toBe(args.room);
      current.scope = args.enabled ? "collaboration_screen" : "collaboration";
      native.storage.set(key, JSON.stringify(current));
      return current.scope;
    }
  },
}));
const random = (length: number) => crypto.getRandomValues(new Uint8Array(length));
import { useRemoteAccess } from "../src/lib/remote-access";
beforeEach(() => {
  useRemoteAccess.setState({ access: { id: "test-access", accepting: true } });
  native.storage.clear();
  native.calls = [];
  native.counter = 0;
  native.listener = undefined;
  native.controller = undefined;
  native.revokeFailure = false;
});

describe("phone-delegated pairing identities", () => {
  it("changes only an indexed assisted computer's screen permission and returns public data", async () => {
    const channel = `assisted:${crypto.randomUUID()}`;
    const other = `assisted:${crypto.randomUUID()}`;
    native.storage.set("assisted-registry", JSON.stringify([channel]));
    const saved = {
      delegated: true,
      trusted: true,
      peerName: "电脑 B",
      peerFingerprint: "fingerprint",
      room: "original-room",
      key: "private-key",
      desktopToken: "private-token",
    };
    for (const item of [channel, other])
      native.storage.set(`credentials:${item}`, JSON.stringify(saved));
    const publishDesktopPermission = vi.fn(async () => {});
    const host = new PairingDelegationHost({
      server: () => "https://relay.example.com",
      targetDeviceName: () => "电脑 A",
      authorizerId: () => "phone",
      registerHost: vi.fn(async () => {}),
      publishDesktopPermission,
    });
    const set = (enabled: boolean, target = channel) =>
      host.dispatch("pairing_assisted_screen_set", { channel: target, enabled });
    await expect(set(true, other)).rejects.toThrow("不在已授权连接中");
    await expect(set(true, "mobile")).rejects.toThrow("控屏设置无效");
    await expect(set(true)).resolves.toEqual([
      {
        channel,
        name: "电脑 B",
        fingerprint: "fingerprint",
        approvedAt: undefined,
        revokePending: false,
        desktopAuthorized: true,
      },
    ]);
    await expect(set(false)).resolves.toMatchObject([{ channel, desktopAuthorized: false }]);
    expect(publishDesktopPermission.mock.calls).toEqual([
      [channel, saved.room, "collaboration_screen"],
      [channel, saved.room, "collaboration"],
    ]);
    expect(JSON.parse(native.storage.get(`credentials:${channel}`)!)).toEqual({
      ...saved,
      scope: "collaboration",
    });
    expect(JSON.parse(native.storage.get(`credentials:${other}`)!)).toEqual(saved);
    expect(
      native.calls.some(
        ({ method }) => method === "remote_disconnect" || method === "remote_connect",
      ),
    ).toBe(false);
  });

  it("removes the matching assisted computer once the relay confirms a remote unpair", async () => {
    const channel = `assisted:${crypto.randomUUID()}`;
    const other = `assisted:${crypto.randomUUID()}`;
    native.storage.set("assisted-registry", JSON.stringify([channel, other]));
    native.storage.set(
      `credentials:${channel}`,
      JSON.stringify({ delegated: true, trusted: true, room: "current-room" }),
    );
    const stopHost = vi.fn(async () => {});
    const host = new PairingDelegationHost({
      server: () => "https://relay.example.com",
      targetDeviceName: () => "A",
      authorizerId: () => "phone",
      registerHost: async () => {},
      stopHost,
    });
    await host.revokeAuthorizedConnection(channel, "old-room");
    expect(stopHost).not.toHaveBeenCalled();
    await host.revokeAuthorizedConnection(channel, "current-room");
    expect(stopHost).toHaveBeenCalledWith(channel);
    expect(native.storage.has(`credentials:${channel}`)).toBe(false);
    expect(JSON.parse(native.storage.get("assisted-registry")!)).toEqual([other]);
    expect(native.calls.some(({ method }) => method === "remote_revoke")).toBe(false);
  });

  it("restores the remaining computers even when one saved connection fails", async () => {
    const channels = [`assisted:${crypto.randomUUID()}`, `assisted:${crypto.randomUUID()}`];
    native.storage.set("assisted-registry", JSON.stringify(channels));
    for (const channel of channels)
      native.storage.set(
        `credentials:${channel}`,
        JSON.stringify({ trusted: true, delegated: true, peerFingerprint: channel }),
      );
    const registerHost = vi.fn(async () => {}).mockRejectedValueOnce(Error("offline"));
    const host = new PairingDelegationHost({
      server: () => "https://relay.example.com",
      targetDeviceName: () => "A",
      authorizerId: () => "phone",
      registerHost,
    });
    await expect(host.resume()).rejects.toThrow("offline");
    expect(registerHost).toHaveBeenLastCalledWith(channels[1], expect.any(Object));
  });

  it("retains a visible revocation-pending credential until the relay confirms revocation", async () => {
    const channel = `assisted:${crypto.randomUUID()}`;
    native.storage.set("assisted-registry", JSON.stringify([channel]));
    native.storage.set(
      `credentials:${channel}`,
      JSON.stringify({
        server: "https://relay.example.com",
        room: "room-approved",
        desktopToken: "private-revocation-token",
        trusted: true,
        delegated: true,
        peerFingerprint: "PUBLIC-FINGERPRINT",
        peerName: "电脑 B",
        key: "private-key",
      }),
    );
    const stopHost = vi.fn(async () => {});
    const host = new PairingDelegationHost({
      server: () => "https://relay.example.com",
      targetDeviceName: () => "A",
      authorizerId: () => "phone",
      registerHost: async () => {},
      stopHost,
    });
    await host.init();
    native.revokeFailure = true;
    await expect(host.revokeAuthorizedConnection(channel)).rejects.toThrow("服务端尚未确认");
    expect(stopHost).toHaveBeenCalledWith(channel);
    expect((await host.authorizedConnections())[0]).toMatchObject({
      name: "电脑 B",
      revokePending: true,
    });
    expect(JSON.parse(native.storage.get(`credentials:${channel}`)!).desktopToken).toBe(
      "private-revocation-token",
    );
    expect(native.storage.get("assisted-registry")).toContain(channel);
    native.revokeFailure = false;
    await expect(host.revokeAuthorizedConnection(channel)).resolves.toEqual({ revoked: true });
    expect(await host.authorizedConnections()).toEqual([]);
    expect(native.storage.has(`credentials:${channel}`)).toBe(false);
  });

  it("negotiates through the real device client and persists only the newly approved permanent link", async () => {
    const host = new PairingDelegationHost({
      server: () => "https://relay.example.com",
      targetDeviceName: () => "电脑 A",
      authorizerId: () => "trusted-phone",
      registerHost: async () => {},
    });
    const invitation = (await host.dispatch("pairing_invitation_create", {})) as any;
    const transport = native.calls.find((entry) => entry.method === "remote_connect")!.args;
    class Socket {
      readyState = 0;
      onopen: any = null;
      onmessage: any = null;
      onclose: any = null;
      onerror: any = null;
      constructor() {
        queueMicrotask(() => {
          this.readyState = 1;
          this.onopen?.(new Event("open"));
        });
      }
      send(raw: string) {
        const value = JSON.parse(raw);
        if (value.type === "auth") {
          if (value.room === transport.room)
            native.controller = (packet) =>
              queueMicrotask(() => this.onmessage?.({ data: JSON.stringify(packet) }));
          queueMicrotask(() => this.onmessage?.({ data: '{"type":"ready"}' }));
        } else if (value.type === "packet" && this === invitationSocket)
          native.listener!({
            payload: {
              type: "packet",
              channel: transport.channel,
              connectionId: transport.connectionId,
              payload: value.payload,
            },
          });
      }
      close() {
        this.readyState = 3;
        this.onclose?.({ code: 1000, reason: "" });
      }
    }
    let invitationSocket: Socket | undefined;
    let sockets = 0;
    const repository = {
      readRegistry: async () => null,
      writeRegistry: async () => {},
      readLink: async () => null,
      writeLink: vi.fn(async () => {}),
      removeLink: async () => {},
      readLegacy: async () => null,
      removeLegacy: async () => {},
    };
    const clients: DeviceChannel[] = [];
    const registry = new DeviceRegistry(
      repository,
      () => {
        const channel = new DeviceChannel(
          {
            name: "MacBook B",
            platform: "macOS",
            uuid: () => crypto.randomUUID(),
            randomBytes: random,
            storage: {
              getItem: async () => null,
              setItem: async () => {},
              removeItem: async () => {},
            },
            createSocket: () => {
              const socket = new Socket();
              if (++sockets === 1) invitationSocket = socket;
              return socket;
            },
          },
          false,
        );
        clients.push(channel);
        return channel;
      },
      () => crypto.randomUUID(),
    );
    const connecting = registry.connect(invitation.link);
    await vi.waitFor(async () =>
      expect(((await host.dispatch("pairing_invitation_status", {})) as any).requests).toHaveLength(
        1,
      ),
    );
    expect(repository.writeLink).not.toHaveBeenCalled();
    const pending = ((await host.dispatch("pairing_invitation_status", {})) as any).requests[0];
    expect(pending.deviceName).toBe("MacBook B");
    expect(registry.state.pairingRequest?.fingerprint).toBe(pending.fingerprint);
    await host.dispatch("pairing_request_respond", {
      invitationId: invitation.id,
      requestId: pending.id,
      fingerprint: pending.fingerprint,
      approve: true,
    });
    await connecting;
    const saved = repository.writeLink.mock.calls[0] as unknown as [string, string];
    expect(saved[1]).toMatch(/^lumo:\/\/pair\?/);
    expect(saved[1]).not.toContain("invite");
    expect(saved[1]).not.toContain(encodeURIComponent(transport.room));
    expect(registry.state.devices).toHaveLength(1);
    for (const channel of clients) await channel.forget();
    await host.dispatch("pairing_invitation_create", { ttlSeconds: 15 });
  });

  it("binds the final connection to the explicitly approved ECDH identity and consumes the invitation", async () => {
    const registerHost = vi.fn(async () => {});
    const host = new PairingDelegationHost({
      server: () => "https://relay.example.com",
      targetDeviceName: () => "电脑 A",
      authorizerId: () => "trusted-phone-room",
      registerHost,
    });
    const invitation = (await host.dispatch("pairing_invitation_create", {
      ttlSeconds: 300,
    })) as any;
    const parsed = parsePairingInvitation(invitation.link);
    const candidate = await delegationIdentity();
    const attacker = await delegationIdentity();
    const transport = native.calls.find((entry) => entry.method === "remote_connect")!.args;
    const requestId = crypto.randomUUID();
    async function submit(identity, id = requestId, name = "电脑 B") {
      native.listener!({
        payload: {
          channel: transport.channel,
          connectionId: transport.connectionId,
          type: "packet",
          payload: encryptPacket(
            parsed.key,
            parsed.room,
            {
              type: "pairing_join",
              invitationId: invitation.id,
              requestId: id,
              publicKey: identity.publicKey,
              deviceName: name,
              platform: "macOS",
            },
            random,
          ),
        },
      });
      return host.dispatch("pairing_invitation_status", {}) as Promise<any>;
    }
    expect((await submit(candidate)).requests[0].fingerprint).toBe(candidate.fingerprint);
    await expect(
      host.dispatch("pairing_request_respond", {
        invitationId: invitation.id,
        requestId,
        fingerprint: attacker.fingerprint,
        approve: true,
      }),
    ).rejects.toThrow("申请身份已变化");
    expect(registerHost).not.toHaveBeenCalled();
    await host.dispatch("pairing_request_respond", {
      invitationId: invitation.id,
      requestId,
      fingerprint: candidate.fingerprint,
      approve: true,
    });
    expect(registerHost).toHaveBeenCalledTimes(1);
    const grantPacket = native.calls.filter((entry) => entry.method === "remote_send").at(-1)!.args
      .packet;
    const grant = decryptPacket(parsed.key, parsed.room, grantPacket) as any;
    const candidateSecret = await delegationSecret(
      candidate.privateKey,
      parsed.hostPublicKey,
      parsed.invitationId,
      requestId,
    );
    const permanent = decryptPacket(
      candidateSecret,
      `${parsed.invitationId}:${requestId}`,
      grant.sealed,
    ) as any;
    expect(permanent.fingerprint).toBe(candidate.fingerprint);
    expect(permanent.key).not.toBe(parsed.key);
    expect(permanent.room).not.toBe(parsed.room);
    const attackerSecret = await delegationSecret(
      attacker.privateKey,
      parsed.hostPublicKey,
      parsed.invitationId,
      requestId,
    );
    expect(() =>
      decryptPacket(attackerSecret, `${parsed.invitationId}:${requestId}`, grant.sealed),
    ).toThrow();
    const state = await submit(attacker, crypto.randomUUID(), "伪装电脑 B");
    expect(state.state).toBe("consumed");
    expect(state.requests).toHaveLength(1);
    await expect(
      host.dispatch("pairing_request_respond", {
        invitationId: invitation.id,
        requestId,
        fingerprint: candidate.fingerprint,
        approve: true,
      }),
    ).rejects.toThrow("邀请已使用");
    const registry = JSON.parse(native.storage.get("assisted-registry")!);
    expect(registry).toHaveLength(1);
    expect(registry[0]).toMatch(/^assisted:/);
    expect(
      native.calls
        .filter((entry) => entry.method === "remote_disconnect")
        .some((entry) => ["mobile", "desktop"].includes(entry.args.channel)),
    ).toBe(false);
    await host.dispatch("pairing_invitation_create", { ttlSeconds: 15 });
  });

  it("does not expose or approve an invitation through a replaced phone authorization", async () => {
    let owner = "old-phone";
    const host = new PairingDelegationHost({
      server: () => "https://relay.example.com",
      targetDeviceName: () => "A",
      authorizerId: () => owner,
      registerHost: async () => {},
    });
    await host.dispatch("pairing_invitation_create", {});
    owner = "new-phone";
    await expect(host.dispatch("pairing_invitation_status", {})).rejects.toThrow("不属于当前手机");
  });

  it("rejects expired invitations and pins the inviting host key into the link", async () => {
    const identity = await delegationIdentity();
    const now = Date.now();
    const link = invitationLink({
      server: "https://relay.example.com",
      room: "r".repeat(20),
      token: "t".repeat(40),
      key: encode64(random(32)),
      invitationId: crypto.randomUUID(),
      expiresAt: now + 300000,
      hostPublicKey: identity.publicKey,
      targetDeviceName: "A",
    });
    expect(parsePairingInvitation(link, now).hostPublicKey).toBe(identity.publicKey);
    expect(() => parsePairingInvitation(link, now + 300001)).toThrow("过期");
  });
});
