import { listen } from "@tauri-apps/api/event";
import {
  delegationIdentity,
  delegationFingerprint,
  delegationSecret,
  invitationLink,
  encryptPacket,
  decryptPacket,
  encode64,
  type PairingInvitation,
  type PairingInvitationStatus,
  type PairingJoinRequest,
  type Packet,
  type AssistedComputer,
} from "@lumo/protocol";
import { allowsDesktopControl, remoteScope, type RemoteScope } from "@lumo/protocol/remote-types";
import { call } from "./bridge";
import { deviceRead, deviceWrite, deviceRemove } from "./device-storage";
import { currentRemoteAccess, requireRemoteAccess } from "./remote-access";

export interface DelegatedRemoteConfig {
  server: string;
  room: string;
  desktopToken: string;
  mobileToken: string;
  key: string;
  expires: number;
  trusted: true;
  peerFingerprint: string;
  peerName: string;
  delegated: true;
  approvedAt?: number;
  revokePending?: boolean;
  scope?: RemoteScope;
}
interface InvitationState {
  invitation: PairingInvitation;
  accessId: string;
  owner: string;
  phoneChannel: string;
  channel: string;
  connectionId: string;
  desktopToken: string;
  room: string;
  server: string;
  secret: string;
  privateKey: CryptoKey;
  state: PairingInvitationStatus["state"];
  requests: PairingJoinRequest[];
  grants: Map<string, Packet>;
  seen: Set<string>;
  timer?: ReturnType<typeof setTimeout>;
}
export type PairingDelegationOptions = {
  server: (phoneChannel: string) => string;
  targetDeviceName: () => string;
  authorizerId: (phoneChannel: string) => string;
  registerHost: (channel: string, config: DelegatedRemoteConfig) => Promise<void>;
  publishDesktopPermission?: (channel: string, room: string, scope: RemoteScope) => Promise<void>;
  stopHost?: (channel: string) => Promise<void>;
};
const scopeDescription = "访问会话、项目与任务。";
const random = (length: number) => crypto.getRandomValues(new Uint8Array(length));
const validChannel = (value: unknown): value is string =>
  typeof value === "string" && /^assisted:[a-f0-9-]{36}$/i.test(value);

/** Only the existing trusted phone channel may call dispatch. Invitation traffic
 * has a separate temporary channel and never enters normal remote dispatch. */
export class PairingDelegationHost {
  constructor(private options: PairingDelegationOptions) {}
  private current?: InvitationState;
  private initialized?: Promise<void>;
  private authorizerQueue: Promise<unknown> = Promise.resolve();
  private sequence: Promise<unknown> = Promise.resolve();
  private enqueue<T>(action: () => Promise<T>) {
    const work = this.sequence.catch(() => {}).then(action);
    this.sequence = work.catch(() => {});
    return work;
  }
  init() {
    return (this.initialized ??= (async () => {
      await listen<{ channel?: string; connectionId: string; type: string; payload?: Packet }>(
        "remote-relay",
        ({ payload }) => {
          const invitation = this.current;
          if (
            !invitation ||
            payload.channel !== invitation.channel ||
            payload.connectionId !== invitation.connectionId ||
            payload.type !== "packet" ||
            !payload.payload
          )
            return;
          void this.enqueue(() => this.receive(invitation, payload.payload!)).catch(() => {});
        },
      );
    })().catch((error) => {
      this.initialized = undefined;
      throw error;
    }));
  }
  async resume() {
    await this.init();
    return this.enqueue(async () => {
      // Unfinished invitations cannot be resumed after restarting the host.
      const pending = await deviceRead("pairing-delegation");
      if (pending && !this.current) {
        const item = JSON.parse(pending);
        if (validChannel(item.channel)) {
          await call("remote_disconnect", { channel: item.channel }).catch(() => {});
          await call("remote_revoke", {
            server: item.server,
            room: item.room,
            token: item.desktopToken,
          }).catch(() => {});
        }
        await deviceRemove("pairing-delegation");
      }
      const raw = await deviceRead("assisted-registry");
      const channels: unknown = raw ? JSON.parse(raw) : [];
      if (!Array.isArray(channels) || channels.length > 32 || !channels.every(validChannel))
        throw Error("获准电脑连接索引无效，请在设备管理中核对");
      let failure: unknown;
      for (const channel of channels) {
        try {
          const config = await call<DelegatedRemoteConfig | null>("remote_credentials", {
            channel,
            clear: false,
          });
          if (
            config?.trusted &&
            config.delegated &&
            config.peerFingerprint &&
            !config.revokePending
          )
            await this.options.registerHost(channel, config);
        } catch (error) {
          failure ??= error;
        }
      }
      if (failure) throw failure;
    });
  }
  suspend(phoneChannel?: string) {
    const invitation = this.current;
    if (!invitation || (phoneChannel && invitation.phoneChannel !== phoneChannel)) return;
    clearTimeout(invitation.timer);
    this.current = undefined;
    void this.enqueue(() =>
      this.close(invitation, invitation.state === "consumed" ? "consumed" : "revoked"),
    ).catch(() => {});
  }
  async authorizedConnections() {
    await this.init();
    return this.enqueue(() => this.readAuthorizedConnections());
  }
  async reconnect(channel: string) {
    await this.init();
    return this.enqueue(async () => {
      if (!(await this.readChannels()).includes(channel)) throw Error("此电脑已解除配对");
      const config = await call<DelegatedRemoteConfig | null>("remote_credentials", {
        channel,
        clear: false,
      });
      if (!config?.delegated || !config.trusted || config.revokePending)
        throw Error("此电脑已解除配对");
      await this.options.registerHost(channel, config);
    });
  }
  private async readChannels(): Promise<string[]> {
    const channels: unknown = JSON.parse((await deviceRead("assisted-registry")) || "[]");
    if (!Array.isArray(channels) || channels.length > 32 || !channels.every(validChannel))
      throw Error("获准电脑连接索引无效");
    return channels;
  }
  private async readAuthorizedConnections(): Promise<AssistedComputer[]> {
    const channels = await this.readChannels();
    const entries = await Promise.all(
      channels.map(async (channel) => {
        const config = await call<DelegatedRemoteConfig | null>("remote_credentials", {
          channel,
          clear: false,
        });
        if (!config?.delegated || (!config.trusted && !config.revokePending)) return null;
        return {
          channel,
          name: config.peerName,
          fingerprint: config.peerFingerprint,
          approvedAt: config.approvedAt,
          revokePending: !!config.revokePending,
          desktopAuthorized: allowsDesktopControl(remoteScope(config.scope)),
        };
      }),
    );
    return entries.filter((entry): entry is NonNullable<typeof entry> => entry !== null);
  }
  async authorizeDesktop(channel: string, enabled = true) {
    await this.init();
    return this.enqueue(() => this.setDesktopPermission(channel, enabled));
  }
  private async setDesktopPermission(
    channel: string,
    enabled: boolean,
    authorizer?: { accessId: string; phoneRoom: string; phoneChannel: string; assert: () => void },
  ) {
    if (!(await this.readChannels()).includes(channel))
      throw Error("此电脑不在已授权连接中，请刷新");
    const config = await call<DelegatedRemoteConfig | null>("remote_credentials", {
      channel,
      clear: false,
    });
    if (!config?.delegated || !config.trusted || config.revokePending)
      throw Error("此电脑的配对已失效，请刷新设备列表");
    authorizer?.assert();
    const scope = await call<RemoteScope>("remote_set_screen_permission", {
      channel,
      room: config.room,
      enabled,
      accessId: authorizer?.accessId,
      phoneRoom: authorizer?.phoneRoom,
      ...(authorizer && authorizer.phoneChannel !== "mobile"
        ? { phoneChannel: authorizer.phoneChannel }
        : {}),
    });
    await this.options.publishDesktopPermission?.(channel, config.room, scope);
    return this.readAuthorizedConnections();
  }
  async revokeAuthorizedConnection(channel: string, revokedRoom?: string) {
    await this.init();
    return this.enqueue(async () => {
      const channels = await this.readChannels();
      if (!channels.includes(channel)) throw Error("此电脑不在已授权连接中，请刷新");
      const config = await call<DelegatedRemoteConfig | null>("remote_credentials", {
        channel,
        clear: false,
      });
      if (revokedRoom && config?.room !== revokedRoom) return;
      if (!config?.delegated) throw Error("获准电脑凭据不可读取，请重新核对");
      await call("remote_credentials", {
        channel,
        clear: false,
        value: { ...config, revokePending: true },
      });
      await this.options.stopHost?.(channel);
      await call("remote_disconnect", { channel });
      try {
        if (!revokedRoom)
          await call("remote_revoke", {
            server: config.server,
            room: config.room,
            token: config.desktopToken,
          });
      } catch {
        throw Error("本机已暂停此连接；服务端尚未确认撤销，请联网后重试解除授权");
      }
      // Publish the index removal last: any interrupted cleanup stays visible
      // as pending instead of silently losing the only revocation credential.
      await call("remote_credentials", { channel, clear: true });
      await deviceWrite(
        "assisted-registry",
        JSON.stringify(channels.filter((item) => item !== channel)),
      );
      return { revoked: true };
    });
  }
  async dispatch(
    method: string,
    args: Record<string, unknown> = {},
    assertPhone?: () => void,
    phoneChannel = "mobile",
  ) {
    const accessId = requireRemoteAccess();
    const owner = this.options.authorizerId(phoneChannel);
    const assertAuthorizer = () => {
      requireRemoteAccess(accessId);
      if (!owner || owner !== this.options.authorizerId(phoneChannel))
        throw Error("手机授权连接已变化，请重新核对");
      assertPhone?.();
    };
    const operation = this.authorizerQueue
      .catch(() => {})
      .then(() =>
        this.dispatchAuthorized(method, args, accessId, owner, phoneChannel, assertAuthorizer),
      );
    this.authorizerQueue = operation.catch(() => {});
    return operation;
  }
  private async dispatchAuthorized(
    method: string,
    args: Record<string, unknown>,
    accessId: string,
    phoneRoom: string,
    phoneChannel: string,
    assertAuthorizer: () => void,
  ) {
    await this.init();
    return this.enqueue(async () => {
      assertAuthorizer();
      if (method === "pairing_assisted_list") return this.readAuthorizedConnections();
      if (method === "pairing_assisted_screen_set") {
        if (!validChannel(args.channel) || typeof args.enabled !== "boolean")
          throw Error("控屏设置无效，请重新选择电脑");
        return this.setDesktopPermission(args.channel, args.enabled, {
          accessId,
          phoneRoom,
          phoneChannel,
          assert: assertAuthorizer,
        });
      }
      if (method === "pairing_invitation_create")
        return this.create(args, accessId, phoneChannel, assertAuthorizer);
      const current = this.current;
      if (!current) {
        if (method === "pairing_invitation_status")
          return { state: "none", requests: [] } satisfies PairingInvitationStatus;
        throw Error("协助配对邀请已结束，请重新生成");
      }
      if (
        current.accessId !== accessId ||
        current.phoneChannel !== phoneChannel ||
        current.owner !== phoneRoom ||
        (args.invitationId !== undefined && args.invitationId !== current.invitation.id)
      )
        throw Error("此邀请不属于当前手机授权连接");
      if (Date.now() >= current.invitation.expiresAt && current.state === "active")
        await this.close(current, "expired");
      if (method === "pairing_invitation_status") return this.status(current);
      if (method === "pairing_invitation_revoke") {
        if (current.state === "consumed")
          throw Error("邀请已使用；如需断开已获准电脑，请在电脑设备管理中解除连接");
        await this.close(current, "revoked");
        return this.status(current);
      }
      if (method === "pairing_request_respond")
        return this.respond(current, args, assertAuthorizer);
      throw Error("不支持的协助配对操作");
    });
  }
  private status(current: InvitationState): PairingInvitationStatus {
    return {
      invitationId: current.invitation.id,
      invitation: current.invitation,
      expiresAt: current.invitation.expiresAt,
      state: current.state,
      requests: current.requests.map(({ publicKey: _, ...request }) => request),
    };
  }
  private async create(
    args: Record<string, unknown>,
    accessId: string,
    phoneChannel: string,
    assertAuthorizer: () => void,
  ) {
    const ttl = args.ttlSeconds ?? 300;
    if (!Number.isInteger(ttl) || Number(ttl) < 15 || Number(ttl) > 600)
      throw Error("邀请有效期需为15至600秒");
    if (this.current?.state === "active" && this.current.phoneChannel !== phoneChannel)
      throw Error("另一台手机正在协助配对，请稍后再试");
    if (this.current)
      await this.close(this.current, this.current.state === "consumed" ? "consumed" : "revoked");
    const existing = JSON.parse((await deviceRead("assisted-registry")) || "[]");
    if (!Array.isArray(existing) || existing.length >= 32)
      throw Error("获准电脑连接已达上限，请先解除不再使用的连接");
    const identity = await delegationIdentity();
    const server = this.options.server(phoneChannel);
    const room = await call<{
      room: string;
      desktopToken: string;
      mobileToken: string;
      expires: number;
    }>("remote_pair", { server, ttlSeconds: ttl, accessId });
    if (
      !Number.isSafeInteger(room.expires) ||
      room.expires <= Date.now() ||
      room.expires > Date.now() + 610000
    ) {
      await call("remote_revoke", { server, room: room.room, token: room.desktopToken }).catch(
        () => {},
      );
      throw Error("当前服务不支持限时协助配对，请更新服务后重试");
    }
    const id = crypto.randomUUID();
    const secret = encode64(random(32));
    const targetDeviceName = this.options.targetDeviceName().trim().slice(0, 80) || "协作电脑";
    const invitation: PairingInvitation = {
      id,
      expiresAt: room.expires,
      targetDeviceName,
      singleUse: true,
      link: invitationLink({
        server,
        room: room.room,
        token: room.mobileToken,
        key: secret,
        invitationId: id,
        expiresAt: room.expires,
        hostPublicKey: identity.publicKey,
        targetDeviceName,
      }),
    };
    const current: InvitationState = {
      invitation,
      accessId,
      owner: this.options.authorizerId(phoneChannel),
      phoneChannel,
      channel: `assisted:${id}`,
      connectionId: crypto.randomUUID(),
      desktopToken: room.desktopToken,
      room: room.room,
      server,
      secret,
      privateKey: identity.privateKey,
      state: "active",
      requests: [],
      grants: new Map(),
      seen: new Set(),
    };
    await deviceWrite(
      "pairing-delegation",
      JSON.stringify({
        channel: current.channel,
        server,
        room: current.room,
        desktopToken: current.desktopToken,
      }),
    );
    try {
      assertAuthorizer();
      this.current = current;
      current.timer = setTimeout(
        () => {
          void this.enqueue(async () => {
            if (this.current === current)
              await this.close(current, current.state === "consumed" ? "consumed" : "expired");
          }).catch(() => {});
        },
        Math.max(1, room.expires - Date.now()),
      );
      await call("remote_connect", {
        server,
        room: current.room,
        token: room.desktopToken,
        key: secret,
        connectionId: current.connectionId,
        channel: current.channel,
        accessId,
      });
    } catch (error) {
      await this.close(current, "revoked");
      throw error;
    }
    return invitation;
  }
  private async send(current: InvitationState, value: unknown) {
    await call("remote_send", {
      channel: current.channel,
      accessId: current.accessId,
      packet: encryptPacket(current.secret, current.room, value, random),
    });
  }
  private async receive(current: InvitationState, packet: Packet) {
    if (
      this.current !== current ||
      !currentRemoteAccess(current.accessId) ||
      current.owner !== this.options.authorizerId(current.phoneChannel) ||
      Date.now() >= current.invitation.expiresAt ||
      current.seen.has(packet.nonce)
    )
      return;
    const message = decryptPacket(current.secret, current.room, packet) as Record<string, unknown>;
    current.seen.add(packet.nonce);
    if (current.seen.size > 256) current.seen.delete(current.seen.values().next().value!);
    if (
      message.type !== "pairing_join" ||
      message.invitationId !== current.invitation.id ||
      typeof message.requestId !== "string" ||
      !/^[a-f0-9-]{36}$/i.test(message.requestId) ||
      typeof message.deviceName !== "string" ||
      !message.deviceName.trim() ||
      message.deviceName.length > 80 ||
      typeof message.publicKey !== "string" ||
      message.publicKey.length !== 88
    )
      return;
    const existing = current.requests.find((request) => request.id === message.requestId);
    if (existing) {
      if (existing.publicKey !== message.publicKey || existing.deviceName !== message.deviceName)
        return;
      const grant = current.grants.get(existing.id);
      if (grant)
        await this.send(current, {
          type: "pairing_grant",
          invitationId: current.invitation.id,
          requestId: existing.id,
          sealed: grant,
        });
      else if (existing.state === "rejected")
        await this.send(current, {
          type: "pairing_rejected",
          invitationId: current.invitation.id,
          requestId: existing.id,
        });
      return;
    }
    if (current.state !== "active" || current.requests.length >= 10) return;
    const fingerprint = await delegationFingerprint(message.publicKey);
    if (current.requests.some((request) => request.fingerprint === fingerprint)) return;
    current.requests.push({
      id: message.requestId,
      deviceName: message.deviceName,
      platform: typeof message.platform === "string" ? message.platform.slice(0, 40) : undefined,
      publicKey: message.publicKey,
      fingerprint,
      state: "pending",
      requestedAt: Date.now(),
      expiresAt: current.invitation.expiresAt,
      scopeDescription,
    });
  }
  private async respond(
    current: InvitationState,
    args: Record<string, unknown>,
    assertAuthorizer: () => void,
  ) {
    if (current.state !== "active" || Date.now() >= current.invitation.expiresAt)
      throw Error("邀请已使用或过期，请重新核对");
    const request = current.requests.find((item) => item.id === args.requestId);
    if (
      !request ||
      request.state !== "pending" ||
      request.fingerprint !== args.fingerprint ||
      typeof args.approve !== "boolean"
    )
      throw Error("申请身份已变化或已处理，请刷新并核对指纹");
    if (!args.approve) {
      request.state = "rejected";
      await this.send(current, {
        type: "pairing_rejected",
        invitationId: current.invitation.id,
        requestId: request.id,
      }).catch(() => {});
      return this.status(current);
    }
    // Consume before any asynchronous network/credential operation; a failure
    // requires a new invitation, never another automatic grant to a new peer.
    current.state = "consumed";
    request.state = "approved";
    const room = await call<{
      room: string;
      desktopToken: string;
      mobileToken: string;
      expires: number;
    }>("remote_pair", { server: current.server, accessId: current.accessId });
    const channel = `assisted:${crypto.randomUUID()}`;
    const config: DelegatedRemoteConfig = {
      ...room,
      server: current.server,
      key: encode64(random(32)),
      trusted: true,
      peerFingerprint: request.fingerprint,
      peerName: request.deviceName,
      delegated: true,
      approvedAt: Date.now(),
    };
    try {
      assertAuthorizer();
      if (
        !currentRemoteAccess(current.accessId) ||
        current.owner !== this.options.authorizerId(current.phoneChannel) ||
        Date.now() >= current.invitation.expiresAt
      )
        throw Error("手机授权或邀请有效期已变化，请重新核对");
      await call("remote_credentials", { channel, value: config, clear: false });
      const registry: string[] = JSON.parse((await deviceRead("assisted-registry")) || "[]");
      if (!Array.isArray(registry) || registry.length >= 32 || !registry.every(validChannel))
        throw Error("获准连接索引异常");
      await deviceWrite("assisted-registry", JSON.stringify([...registry, channel]));
      await this.options.registerHost(channel, config);
      const secret = await delegationSecret(
        current.privateKey,
        request.publicKey,
        current.invitation.id,
        request.id,
      );
      const sealed = encryptPacket(
        secret,
        `${current.invitation.id}:${request.id}`,
        {
          invitationId: current.invitation.id,
          requestId: request.id,
          fingerprint: request.fingerprint,
          server: current.server,
          room: room.room,
          token: room.mobileToken,
          key: config.key,
        },
        random,
      );
      assertAuthorizer();
      current.grants.set(request.id, sealed);
      // A lost delivery can retry the same sealed grant with the same key.
      // It must not revoke an already saved identity or grant a second peer.
      await this.send(current, {
        type: "pairing_grant",
        invitationId: current.invitation.id,
        requestId: request.id,
        sealed,
      }).catch(() => {});
      for (const other of current.requests) if (other.state === "pending") other.state = "rejected";
      return this.status(current);
    } catch (error) {
      await this.options.stopHost?.(channel).catch(() => {});
      await call("remote_disconnect", { channel }).catch(() => {});
      await call("remote_revoke", {
        server: current.server,
        room: room.room,
        token: room.desktopToken,
      }).catch(() => {});
      await call("remote_credentials", { channel, clear: true }).catch(() => {});
      const registry: unknown = JSON.parse((await deviceRead("assisted-registry")) || "[]");
      if (Array.isArray(registry))
        await deviceWrite(
          "assisted-registry",
          JSON.stringify(registry.filter((item) => item !== channel)),
        ).catch(() => {});
      throw error;
    }
  }
  private async close(current: InvitationState, state: InvitationState["state"]) {
    clearTimeout(current.timer);
    current.state = state;
    await call("remote_disconnect", { channel: current.channel }).catch(() => {});
    await call("remote_revoke", {
      server: current.server,
      room: current.room,
      token: current.desktopToken,
    }).catch(() => {});
    await deviceRemove("pairing-delegation");
  }
}
