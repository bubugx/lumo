import { HistoryCache } from "./message-history";
import {
  allowsCollaboration,
  allowsDesktopControl,
  combinedRemoteScopeCapability,
  positionedScrollCapability,
  remoteScope,
  type Snapshot,
  type ConnectionState,
  type RemoteScope,
} from "./remote-types";
import {
  parsePairingLink,
  encryptPacket,
  decryptPacket,
  decryptPacketDetails,
  REMOTE_PACKET_MAX_AGE_MS,
  type RemoteMessage,
} from "./index.ts";
import {
  isPairingInvitation,
  parsePairingInvitation,
  delegationIdentity,
  delegationSecret,
  pairingDelegationCapability,
  assistedScreenPermissionCapability,
} from "./pairing-delegation.ts";
import { pairingLink } from "./index.ts";
export const emptySnapshot: Snapshot = {
  sessions: [],
  agents: [],
  workspaces: [],
  updated: 0,
};
export interface RemoteRuntime {
  createSocket?: (url: string) => DeviceSocket;
  randomBytes: (length: number) => Uint8Array;
  uuid: () => string;
  name: string;
  platform?: string;
  ready?: Promise<void>;
  storage: {
    getItem: (key: string) => Promise<string | null>;
    setItem: (key: string, value: string) => Promise<void>;
    removeItem: (key: string) => Promise<void>;
  };
}
export interface DeviceSocket {
  readonly readyState: number;
  onopen: ((event: Event) => void) | null;
  onmessage: ((event: MessageEvent) => void) | null;
  onerror: ((event: Event) => void) | null;
  onclose: ((event: CloseEvent) => void) | null;
  send(value: string): void;
  close(): void;
}
export type RemoteConnectionErrorCode =
  | "disconnected"
  | "paused"
  | "device_switched"
  | "timeout"
  | "authorization"
  | "unpaired"
  | "replaced";
export class RemoteConnectionError extends Error {
  readonly name = "RemoteConnectionError";
  constructor(
    public readonly code: RemoteConnectionErrorCode,
    message: string,
  ) {
    super(message);
  }
}
export function isRecoverableConnectionError(error: unknown): error is RemoteConnectionError {
  return (
    error instanceof RemoteConnectionError &&
    ["disconnected", "paused", "device_switched", "timeout"].includes(error.code)
  );
}
const replayableReads = new Set([
  "availability_status",
  "native_tasks",
  "native_catalog",
  "native_composer",
  "native_models",
  "native_session_read",
  "native_assistant_work",
  "native_run_status",
  "message_history",
  "session_index",
  "workspace_search",
  "browse_projects",
  "session_environment",
  "lumo_appearance_get",
  "message_receipt",
  "execution_state",
  "device_task_state",
  "device_task_events",
  "get_project_git",
  "get_message_artifact",
  "get_message_image",
  "get_message_diff",
  "get_message_changes",
  "get_message",
  "task_inbox_list",
  "task_inbox_get",
  "task_inbox_timeline",
  "task_inbox_note_attachment",
  "task_inbox_note_catalog",
  "task_inbox_note_mentions",
  "member_teams_list",
  "member_team_task_get",
  "member_team_delivery_draft",
  "member_team_delivery_file",
  "schedule_list",
  "schedule_get",
]);
function mayReplayRequest(method: string, args: Record<string, unknown>) {
  // view_session and snapshot({ sessionId }) also select the host subscription.
  // A superseded conversation must not select itself again after reconnecting.
  return (
    replayableReads.has(method) ||
    // The host compares the exact result, so retrying cannot acknowledge a newer run.
    method === "mark_session_viewed" ||
    (method === "snapshot" && args.sessionId === undefined) ||
    (method === "manage_queue" && args.action === "read")
  );
}
/** One encrypted paired-device channel, shared by desktop and mobile controllers. */
export class DeviceChannel {
  constructor(
    private runtime: RemoteRuntime,
    private persistPairing = true,
  ) {}
  state: ConnectionState = {
    status: "offline",
    connectionEpoch: 0,
    snapshot: emptySnapshot,
    error: "",
  };
  listeners = new Set<(s: ConnectionState) => void>();
  socket?: DeviceSocket;
  private retry?: ReturnType<typeof setTimeout>;
  private setupTimeout?: ReturnType<typeof setTimeout>;
  private helloRetry?: ReturnType<typeof setTimeout>;
  private heartbeat?: ReturnType<typeof setInterval>;
  private attempt = 0;
  private active = true;
  private stopped = false;
  private lastPong = 0;
  private probing?: DeviceSocket;
  private probeFailures = 0;
  private lastPeerMessage = 0;
  private peerVersion = 0;
  private history = new HistoryCache();
  private scope: RemoteScope = "collaboration";
  private invitationSocket?: DeviceSocket;
  private connectionGeneration = 0;
  private storageWrites = Promise.resolve();
  private nextSeenExpiry = Infinity;
  async resolveInvitation(link: string): Promise<string> {
    if (!isPairingInvitation(link)) {
      parsePairingLink(link);
      return link;
    }
    const invitation = parsePairingInvitation(link);
    await this.runtime.ready;
    const identity = await delegationIdentity();
    const requestId = this.runtime.uuid();
    const deviceName = this.runtime.name.trim().slice(0, 80) || "新电脑";
    this.update({
      status: "connecting",
      error: "",
      pairingRequest: {
        requestId,
        deviceName,
        fingerprint: identity.fingerprint,
        expiresAt: invitation.expiresAt,
        targetDeviceName: invitation.targetDeviceName,
      },
    });
    const secret = await delegationSecret(
      identity.privateKey,
      invitation.hostPublicKey,
      invitation.invitationId,
      requestId,
    );
    this.invitationSocket?.close();
    const socket = (this.runtime.createSocket || ((url) => new WebSocket(url)))(
      invitation.server.replace(/^http/, "ws") + "/v1/relay",
    );
    this.invitationSocket = socket;
    return new Promise<string>((resolve, reject) => {
      let settled = false;
      const seen = new Set<string>();
      let retry: ReturnType<typeof setInterval>;
      const timeout = setTimeout(
        () => finish(undefined, "协助配对邀请已过期，请在手机上重新生成"),
        Math.max(1, invitation.expiresAt - Date.now()),
      );
      const finish = (value?: string, error?: string) => {
        if (settled) return;
        settled = true;
        clearTimeout(timeout);
        clearInterval(retry);
        if (this.invitationSocket === socket) this.invitationSocket = undefined;
        socket.close();
        this.update({
          pairingRequest: undefined,
          ...(error ? { status: "offline" as const, error } : {}),
        });
        if (value) resolve(value);
        else reject(Error(error || "协助配对已取消"));
      };
      const send = () => {
        if (Date.now() >= invitation.expiresAt) {
          finish(undefined, "协助配对邀请已过期");
          return;
        }
        if (socket.readyState !== 1) return;
        socket.send(
          JSON.stringify({
            type: "packet",
            payload: encryptPacket(
              invitation.key,
              invitation.room,
              {
                type: "pairing_join",
                invitationId: invitation.invitationId,
                requestId,
                deviceName,
                platform: this.runtime.platform?.slice(0, 40),
                publicKey: identity.publicKey,
              },
              (n) => this.runtime.randomBytes(n),
            ),
          }),
        );
      };
      socket.onopen = () =>
        socket.send(
          JSON.stringify({
            type: "auth",
            role: "mobile",
            room: invitation.room,
            token: invitation.token,
          }),
        );
      socket.onmessage = (event) => {
        try {
          const envelope = JSON.parse(event.data);
          if (["ready", "peer_connected"].includes(envelope.type)) {
            this.update({ status: "waiting", error: "请在已授权的手机上核对本机指纹并批准" });
            send();
            if (!retry) retry = setInterval(send, 8000);
          }
          if (envelope.type !== "packet" || seen.has(envelope.payload.nonce)) return;
          if (Date.now() >= invitation.expiresAt) {
            finish(undefined, "协助配对邀请已过期");
            return;
          }
          const packet = decryptPacket(invitation.key, invitation.room, envelope.payload) as any;
          seen.add(envelope.payload.nonce);
          if (seen.size > 128) seen.delete(seen.values().next().value!);
          if (packet.requestId !== requestId || packet.invitationId !== invitation.invitationId)
            return;
          if (packet.type === "pairing_rejected") {
            finish(undefined, "手机拒绝了此电脑的配对申请");
            return;
          }
          if (packet.type !== "pairing_grant") return;
          const grant = decryptPacket(
            secret,
            `${invitation.invitationId}:${requestId}`,
            packet.sealed,
          ) as any;
          if (
            grant.invitationId !== invitation.invitationId ||
            grant.requestId !== requestId ||
            grant.fingerprint !== identity.fingerprint
          )
            throw Error("获准连接身份不匹配");
          const resolved = pairingLink(grant.server, grant.room, grant.token, grant.key);
          parsePairingLink(resolved);
          finish(resolved);
        } catch {
          finish(undefined, "无法验证手机批准的连接，请重新生成邀请");
        }
      };
      socket.onerror = () => finish(undefined, "无法连接邀请服务，请检查网络后重新生成邀请");
      socket.onclose = () => {
        if (!settled) finish(undefined, "邀请连接已结束，请在手机上重新生成");
      };
    });
  }
  private clearTimers() {
    clearTimeout(this.retry);
    this.retry = undefined;
    clearInterval(this.heartbeat);
    this.heartbeat = undefined;
    clearTimeout(this.setupTimeout);
    this.setupTimeout = undefined;
    clearTimeout(this.helloRetry);
    this.helloRetry = undefined;
  }
  private persist(action: () => Promise<void>) {
    const next = this.storageWrites.catch(() => {}).then(action);
    this.storageWrites = next;
    return next;
  }
  private retryLater() {
    if (this.stopped || !this.active || this.retry || !this.state.pairing) return;
    this.retry = setTimeout(
      () => {
        this.retry = undefined;
        void this.connect().catch(() => this.retryLater());
      },
      Math.min(20000, 750 * 2 ** Math.min(this.attempt++, 5)) + Math.random() * 300,
    );
  }
  private suspendConnection(message: string) {
    this.connectionGeneration++;
    this.invitationSocket?.close();
    this.invitationSocket = undefined;
    this.clearTimers();
    const socket = this.socket;
    this.socket = undefined;
    this.rejectPending(new RemoteConnectionError("paused", message));
    if (socket && socket.readyState < 2) socket.close();
    if (this.state.pairing)
      this.update({ status: "offline", error: "", connectionEpoch: this.nextEpoch() });
  }

  disconnect() {
    this.stopped = true;
    this.suspendConnection("本次连接已断开，请重新连接后核对原操作");
  }

  setActive(active: boolean) {
    const wasActive = this.active;
    this.active = active;
    if (!active) {
      this.suspendConnection("连接已暂停，请返回前台后核对原操作");
      return;
    }
    if (!wasActive) this.attempt = 0;
    if (this.state.pairing && !this.stopped) {
      if (
        !this.socket ||
        this.socket.readyState > 1 ||
        (this.socket.readyState === 1 && Date.now() - this.lastPong > 50000)
      )
        void this.connect().catch(() => this.retryLater());
      else if (this.state.status === "connected") this.probe(this.socket);
      else if (this.socket.readyState === 1 && this.state.status === "waiting")
        this.hello(this.socket);
    }
  }

  pending = new Map<
    string,
    {
      resolve: (r: any) => void;
      reject: (e: Error) => void;
      timer: ReturnType<typeof setTimeout>;
      method: string;
    }
  >();
  private seen = new Map<string, number>();
  subscribe = (fn: (s: ConnectionState) => void) => {
    this.listeners.add(fn);
    return () => {
      this.listeners.delete(fn);
    };
  };
  update(p: Partial<ConnectionState>, replaceHistoryFor?: string) {
    if (!allowsCollaboration(this.scope) && p.status && p.status !== "connected")
      p = { ...p, snapshot: emptySnapshot };
    const approvalOnly = p.snapshot?.capabilities?.includes("approval_only_v1");
    if (
      !allowsCollaboration(this.scope) &&
      p.snapshot &&
      p.snapshot !== emptySnapshot &&
      !approvalOnly
    ) {
      p = { ...p };
      delete p.snapshot;
    }
    if (p.snapshot === emptySnapshot || approvalOnly || p.authorization === "revoked")
      this.history.clear();
    if (
      (p.status && p.status !== "connected") ||
      p.snapshot === emptySnapshot ||
      approvalOnly ||
      p.authorization === "revoked"
    )
      p = { snapshotReady: false, taskCenterBootstrap: undefined, ...p };
    this.state = {
      ...this.state,
      ...p,
      ...(p.snapshot && p.snapshot !== emptySnapshot && !approvalOnly
        ? {
            snapshot: this.history.merge(this.state.snapshot, p.snapshot, replaceHistoryFor),
          }
        : {}),
    };
    for (const fn of this.listeners) fn(this.state);
  }
  async restore() {
    try {
      const link = await this.runtime.storage.getItem("lumo.pairing");
      if (link) {
        this.update({ pairing: parsePairingLink(link) });
        await this.connect();
      }
    } catch {
      this.update({ error: "无法恢复配对，请重新添加设备。" });
    }
  }
  async connect(link?: string) {
    const generation = ++this.connectionGeneration;
    if (link && isPairingInvitation(link)) link = await this.resolveInvitation(link);
    if (generation !== this.connectionGeneration) return;
    const pairing = link ? parsePairingLink(link) : this.state.pairing;
    if (!pairing) throw new Error("请先配对电脑");
    if (link) this.scope = "collaboration";
    this.stopped = false;
    this.clearTimers();
    const previous = this.socket;
    this.socket = undefined;
    previous?.close();
    this.rejectPending(new RemoteConnectionError("disconnected", "连接已重置"));
    this.seen.clear();
    this.nextSeenExpiry = Infinity;
    this.probing = undefined;
    this.probeFailures = 0;
    this.lastPeerMessage = 0;
    this.update({
      status: this.active ? "connecting" : "offline",
      connectionEpoch: this.nextEpoch(),
      replaced: undefined,
      pairing,
      error: "",
      ...(link ? { snapshot: emptySnapshot } : {}),
    });
    if (link && this.persistPairing) {
      const savedLink = link;
      await this.persist(() => this.runtime.storage.setItem("lumo.pairing", savedLink));
    }
    if (generation !== this.connectionGeneration || !this.active || this.stopped) return;
    const socket = (this.runtime.createSocket || ((url) => new WebSocket(url)))(
      pairing.server.replace(/^http/, "ws") + "/v1/relay",
    );
    this.socket = socket;
    this.setupTimeout = setTimeout(() => {
      if (this.socket === socket && socket.readyState !== 1) this.recover(socket);
    }, 15000);
    socket.onopen = () => {
      if (this.socket !== socket) return;
      clearTimeout(this.setupTimeout);
      // An open socket and relay pongs do not prove authentication completed.
      // Recover even when the socket implementation never emits a close event.
      this.setupTimeout = setTimeout(() => this.recover(socket), 15000);
      this.lastPong = Date.now();
      this.heartbeat = setInterval(() => {
        if (this.socket !== socket) return;
        if (Date.now() - this.lastPong > 50000) {
          this.recover(socket);
          return;
        }
        if (socket.readyState === 1) {
          try {
            socket.send(JSON.stringify({ type: "ping" }));
            if (this.state.status === "waiting") this.hello(socket);
          } catch {
            this.recover(socket);
            return;
          }
        }
        if (this.state.status === "connected" && this.supportsPing()) this.probe(socket);
      }, 20000);
      socket.send(
        JSON.stringify({
          type: "auth",
          role: "mobile",
          room: pairing.room,
          token: pairing.token,
        }),
      );
    };
    socket.onmessage = (event) => {
      if (this.socket !== socket || (this.stopped && this.state.authorization === "revoked"))
        return;
      try {
        const data = JSON.parse(event.data);
        // Any received relay traffic proves the transport is alive. Peer
        // health is tracked separately after authenticated decryption below.
        const receivedAt = Date.now();
        this.lastPong = receivedAt;
        if (data.type === "ready") {
          clearTimeout(this.setupTimeout);
          this.setupTimeout = undefined;
          this.attempt = 0;
          if (this.state.status !== "connected") this.update({ status: "waiting" });
          this.hello(socket);
        }
        if (data.type === "peer_connected") {
          this.hello(socket);
          // The peer's relay can be present before its workspace is ready to
          // handle hello. Give it another chance before the next heartbeat.
          if (!this.helloRetry && !this.state.snapshotReady && !this.state.taskCenterBootstrap) {
            this.helloRetry = setTimeout(() => {
              this.helloRetry = undefined;
              if (!this.state.snapshotReady && !this.state.taskCenterBootstrap) this.hello(socket);
            }, 2000);
          }
        }
        if (data.type === "peer_disconnected") {
          clearTimeout(this.helloRetry);
          this.helloRetry = undefined;
          this.update({
            status: "waiting",
            error: "桌面暂时离线，等待重新连接。",
            connectionEpoch: this.nextEpoch(),
          });
          this.rejectPending(
            new RemoteConnectionError("disconnected", "桌面暂时离线，草稿可在重连后重试"),
          );
        }
        if (data.type !== "packet") return;
        if (receivedAt > this.nextSeenExpiry) {
          this.nextSeenExpiry = Infinity;
          for (const [nonce, expires] of this.seen) {
            if (expires < receivedAt) this.seen.delete(nonce);
            else this.nextSeenExpiry = Math.min(this.nextSeenExpiry, expires);
          }
        }
        if (this.seen.has(data.payload.nonce)) return;
        const authenticated = decryptPacketDetails(pairing.key, pairing.room, data.payload);
        const message = authenticated.value as RemoteMessage & {
          allowed?: boolean;
          scope?: unknown;
        };
        // Never evict a nonce while its authenticated timestamp is still valid.
        // A long-lived channel discards only expired entries; a genuinely full
        // live window recovers with bounded memory instead of accepting replays.
        if (this.seen.size >= 8192) {
          this.recover(socket);
          return;
        }
        const expires = authenticated.time + REMOTE_PACKET_MAX_AGE_MS;
        this.seen.set(data.payload.nonce, expires);
        this.nextSeenExpiry = Math.min(this.nextSeenExpiry, expires);
        clearTimeout(this.setupTimeout);
        this.setupTimeout = undefined;
        this.lastPeerMessage = Date.now();
        this.peerVersion++;
        this.probeFailures = 0;
        if (message.type === "consent") {
          const scope = remoteScope(message.scope);
          const collaboration = allowsCollaboration(scope);
          const changed = this.scope !== scope;
          const keepsScreen = allowsDesktopControl(this.scope) && allowsDesktopControl(scope);
          const keepsCollaboration = allowsCollaboration(this.scope) && collaboration;
          this.scope = scope;
          if (changed) {
            this.rejectPending(
              new RemoteConnectionError("authorization", "远程权限已变化，请重新读取。"),
              keepsScreen,
              keepsCollaboration,
              keepsScreen && keepsCollaboration,
            );
          }
          const reset =
            (changed && !keepsCollaboration) ||
            (!collaboration && this.state.snapshot === emptySnapshot);
          const previous = this.state.snapshot;
          const taskCenter = message.taskCenterBootstrap;
          this.update({
            authorization: message.allowed ? "authorized" : "revoked",
            ...(message.allowed && collaboration
              ? taskCenter &&
                typeof taskCenter.teamsEnabled === "boolean" &&
                Number.isSafeInteger(taskCenter.teamVersion)
                ? { taskCenterBootstrap: taskCenter }
                : {}
              : { taskCenterBootstrap: undefined }),
            ...((!message.allowed || reset) && { snapshotReady: false }),
            ...(!message.allowed || reset
              ? {
                  snapshot:
                    message.allowed && (!collaboration || allowsDesktopControl(scope))
                      ? {
                          ...emptySnapshot,
                          capabilities: [
                            ...(!collaboration ? ["approval_only_v1"] : []),
                            ...(allowsDesktopControl(scope) ? ["remote_screen_v1"] : []),
                          ],
                        }
                      : emptySnapshot,
                  availability: undefined,
                }
              : changed
                ? {
                    snapshot: {
                      ...previous,
                      capabilities: [
                        ...(previous.capabilities ?? []).filter(
                          (capability) =>
                            capability !== "remote_screen_v1" &&
                            capability !== positionedScrollCapability &&
                            (allowsDesktopControl(scope) ||
                              (capability !== pairingDelegationCapability &&
                                capability !== assistedScreenPermissionCapability)),
                        ),
                        ...(allowsDesktopControl(scope) ? ["remote_screen_v1"] : []),
                      ],
                    },
                  }
                : {}),
            ...(changed && !keepsScreen && !keepsCollaboration
              ? { connectionEpoch: this.nextEpoch() }
              : {}),
            status: message.allowed ? "connected" : "offline",
            error: message.allowed ? "" : "桌面拒绝了这次连接",
          });
          if (!message.allowed) {
            this.stopped = true;
            this.rejectPending(
              new RemoteConnectionError(
                "authorization",
                "电脑授权已失效，请重新授权后核对原操作。",
              ),
            );
            this.clearTimers();
            socket.close();
          }
          if (message.allowed && collaboration)
            void this.request("availability_status")
              .then((availability) => {
                if (
                  this.socket === socket &&
                  allowsCollaboration(this.scope) &&
                  availability?.settings
                )
                  this.update({ availability });
              })
              .catch(() => {});
        }
        if (message.type === "host_status" && allowsCollaboration(this.scope)) {
          const availability = (
            message as unknown as { availability: ConnectionState["availability"] }
          ).availability;
          if (availability?.settings) this.update({ availability, status: "connected", error: "" });
        }
        if (message.type === "snapshot") {
          const snapshot = message.result as Snapshot;
          if (
            !Array.isArray(snapshot?.sessions) ||
            !Array.isArray(snapshot.agents) ||
            !Array.isArray(snapshot.workspaces)
          )
            return;
          if (
            !allowsCollaboration(this.scope) &&
            !snapshot?.capabilities?.includes("approval_only_v1")
          )
            return;
          this.update({
            authorization: "authorized",
            snapshot,
            snapshotReady: true,
            taskCenterBootstrap: undefined,
            status: "connected",
            error: "",
          });
          if (typeof message.receiptId === "string" && message.receiptId.length <= 128) {
            try {
              this.send({ type: "snapshot_ack", id: message.receiptId });
            } catch {
              this.recover(socket);
            }
          }
        }
        if (message.type === "response" && message.id) {
          const p = this.pending.get(message.id);
          if (p) {
            clearTimeout(p.timer);
            this.pending.delete(message.id);
            if (message.error) p.reject(new Error(message.error));
            else p.resolve(message.result);
          }
        }
      } catch {
        this.update({ error: "无法验证消息，请检查设备时间或重新配对。" });
      }
    };
    socket.onerror = () => {
      if (this.socket === socket) this.update({ error: "无法连接服务，请检查网络与服务地址。" });
    };
    socket.onclose = (event) => {
      if (this.socket === socket) {
        this.clearTimers();
        this.socket = undefined;
        const temporaryPolicy = [
          "rate limit",
          "relay backpressure",
          "authentication timeout",
        ].includes(event.reason);
        const permanent =
          (event.code === 1008 && !temporaryPolicy) ||
          event.code === 4001 ||
          event.reason === "revoked";
        if (permanent) this.stopped = true;
        this.rejectPending(
          new RemoteConnectionError(
            permanent ? (event.code === 4001 ? "replaced" : "authorization") : "disconnected",
            permanent ? "电脑授权已失效或连接已被接管，请核对连接。" : "桌面连接已断开",
          ),
        );
        this.update({
          connectionEpoch: this.nextEpoch(),
          replaced: event.code === 4001 ? true : undefined,
          ...(permanent && event.code !== 4001
            ? { authorization: "revoked" as const, snapshot: emptySnapshot }
            : {}),
          status: "offline",
          error: permanent
            ? event.code === 4001
              ? "连接已在另一个窗口打开。"
              : "配对已解除或失效，请扫描电脑端的新二维码。"
            : "网络暂时断开，正在自动恢复连接…",
        });
        if (!permanent) this.retryLater();
      }
    };
  }
  private hello(socket: DeviceSocket) {
    if (this.socket !== socket) return;
    try {
      this.send({
        type: "hello",
        name: this.runtime.name,
        capabilities: ["snapshot_ack", combinedRemoteScopeCapability],
      });
    } catch {
      this.recover(socket);
    }
  }
  private nextEpoch() {
    return (this.state.connectionEpoch || 0) + 1;
  }
  private rejectPending(
    error: RemoteConnectionError,
    keepDesktop = false,
    keepCollaboration = false,
    keepPairingManagement = false,
  ) {
    for (const [id, request] of this.pending) {
      if (
        request.method.startsWith("pairing_")
          ? keepPairingManagement
          : request.method.startsWith("remote_screen_")
            ? keepDesktop
            : keepCollaboration || (keepDesktop && request.method === "desktop_ping")
      )
        continue;
      clearTimeout(request.timer);
      request.reject(error);
      this.pending.delete(id);
    }
  }

  private recover(socket: DeviceSocket) {
    if (this.socket !== socket) return;
    this.socket = undefined;
    this.clearTimers();
    socket.close();
    this.update({
      status: "offline",
      error: "桌面连接中断，正在自动重连…",
      connectionEpoch: this.nextEpoch(),
    });
    this.rejectPending(new RemoteConnectionError("disconnected", "桌面连接中断，请在重连后重试"));
    this.retryLater();
  }

  private supportsPing() {
    return (
      this.scope !== "collaboration" || this.state.snapshot.capabilities?.includes("desktop_ping")
    );
  }

  private probe(socket: DeviceSocket, idleBeforeProbe = 20000) {
    if (
      this.probing === socket ||
      this.socket !== socket ||
      this.state.status !== "connected" ||
      Date.now() - this.lastPeerMessage < idleBeforeProbe
    )
      return;
    this.probing = socket;
    const peerVersion = this.peerVersion;
    const check = this.supportsPing()
      ? this.request("desktop_ping", {}, 8000)
      : this.request<Snapshot>("snapshot", {}, 8000).then((snapshot) => {
          if (this.socket === socket) this.update({ snapshot });
        });
    void check
      .catch(() => {
        if (
          this.socket !== socket ||
          this.state.status !== "connected" ||
          this.peerVersion !== peerVersion
        )
          return;
        // One slow response is common during a network handover or a busy
        // host. Require two failed probes without any authenticated traffic.
        if (++this.probeFailures >= 2) this.recover(socket);
      })
      .finally(() => {
        if (this.probing === socket) this.probing = undefined;
      });
  }

  send(value: unknown) {
    const { pairing } = this.state;
    if (!pairing) throw new RemoteConnectionError("unpaired", "请先配对电脑");
    if (!this.active) throw new RemoteConnectionError("paused", "连接已暂停，请返回前台后重试");
    if (this.socket?.readyState !== 1)
      throw new RemoteConnectionError("disconnected", "桌面连接不可用");
    this.socket.send(
      JSON.stringify({
        type: "packet",
        payload: encryptPacket(pairing.key, pairing.room, value, (n) =>
          this.runtime.randomBytes(n),
        ),
      }),
    );
  }
  request<T = any>(
    method: string,
    args: Record<string, unknown> = {},
    timeout = 30000,
  ): Promise<T> {
    const pairing = this.state.pairing;
    const replayArgs = { ...args };
    const deadline = Date.now() + timeout;
    const request = this.requestOnce<T>(method, args, timeout);
    if (!mayReplayRequest(method, replayArgs)) return request;
    return request.catch(async (error: unknown) => {
      if (!(error instanceof RemoteConnectionError) || error.code !== "disconnected") throw error;
      await this.waitForConnection(Math.min(deadline, Date.now() + 8000), pairing);
      const remaining = deadline - Date.now();
      if (remaining <= 0) throw new RemoteConnectionError("timeout", "电脑响应超时，请重试");
      return this.requestOnce<T>(method, replayArgs, remaining);
    });
  }
  private waitForConnection(deadline: number, pairing: ConnectionState["pairing"]) {
    return new Promise<void>((resolve, reject) => {
      let unsubscribe = () => {};
      const finish = (error?: RemoteConnectionError) => {
        clearTimeout(timer);
        unsubscribe();
        if (error) reject(error);
        else resolve();
      };
      const check = () => {
        const current = this.state.pairing;
        if (this.state.authorization === "revoked")
          return finish(new RemoteConnectionError("authorization", "电脑授权已失效，请重新授权"));
        if (!this.active)
          return finish(new RemoteConnectionError("paused", "连接已暂停，请返回前台后重试"));
        if (!current || !pairing)
          return finish(new RemoteConnectionError("unpaired", "配对已解除"));
        if (
          current.server !== pairing.server ||
          current.room !== pairing.room ||
          current.key !== pairing.key ||
          current.token !== pairing.token
        )
          return finish(new RemoteConnectionError("device_switched", "操作设备已切换，请重新读取"));
        if (this.stopped)
          return finish(new RemoteConnectionError("replaced", "连接已被接管，请核对连接"));
        if (this.state.status === "connected") finish();
      };
      const timer = setTimeout(
        () => finish(new RemoteConnectionError("timeout", "等待电脑恢复连接超时，请稍后重试")),
        Math.max(1, deadline - Date.now()),
      );
      unsubscribe = this.subscribe(check);
      check();
    });
  }
  private requestOnce<T>(
    method: string,
    args: Record<string, unknown>,
    timeout: number,
  ): Promise<T> {
    if (this.state.authorization === "revoked")
      return Promise.reject(
        new RemoteConnectionError("authorization", "电脑授权已失效，请重新授权"),
      );
    if (!this.active)
      return Promise.reject(new RemoteConnectionError("paused", "连接已暂停，请返回前台后重试"));
    if (!this.state.pairing)
      return Promise.reject(new RemoteConnectionError("unpaired", "请先配对电脑"));
    if (this.stopped)
      return Promise.reject(new RemoteConnectionError("replaced", "连接已被接管，请核对连接"));
    if (this.state.status !== "connected")
      return Promise.reject(new RemoteConnectionError("disconnected", "请等待桌面确认连接"));
    const id = this.runtime.uuid();
    const socket = this.socket;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new RemoteConnectionError("timeout", "电脑响应超时，请重试"));
        if (socket) {
          if (method === "remote_screen_frame" || method === "remote_screen_open")
            this.probe(socket, 8000);
          else if (method === "send_message") this.probe(socket);
        }
      }, timeout);
      this.pending.set(id, { resolve, reject, timer, method });
      try {
        this.send({ type: "request", id, method, args });
      } catch (e) {
        clearTimeout(timer);
        this.pending.delete(id);
        reject(new RemoteConnectionError("disconnected", (e as Error).message || "桌面连接不可用"));
        if (socket) this.recover(socket);
      }
    });
  }
  async forget() {
    this.connectionGeneration++;
    this.invitationSocket?.close();
    this.invitationSocket = undefined;
    this.stopped = true;
    this.clearTimers();
    const socket = this.socket;
    this.socket = undefined;
    socket?.close();
    this.rejectPending(new RemoteConnectionError("unpaired", "配对已解除"));
    this.update({
      pairing: undefined,
      status: "offline",
      connectionEpoch: this.nextEpoch(),
      snapshot: emptySnapshot,
      error: "",
    });
    if (this.persistPairing) {
      await this.persist(() => this.runtime.storage.removeItem("lumo.pairing"));
    }
  }
}
