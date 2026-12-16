import { HistoryCache } from "./message-history";
import type { Snapshot, ConnectionState } from "./remote-types";
import { parsePairingLink, encryptPacket, decryptPacket, type RemoteMessage } from "./index.ts";
import {
  isPairingInvitation,
  parsePairingInvitation,
  delegationIdentity,
  delegationSecret,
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
/** One encrypted paired-device channel, shared by desktop and mobile controllers. */
export class DeviceChannel {
  constructor(
    private runtime: RemoteRuntime,
    private persistPairing = true,
  ) {}
  state: ConnectionState = {
    status: "offline",
    snapshot: emptySnapshot,
    error: "",
  };
  listeners = new Set<(s: ConnectionState) => void>();
  socket?: DeviceSocket;
  private retry?: ReturnType<typeof setTimeout>;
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
  private invitationSocket?: DeviceSocket;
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
  setActive(active: boolean) {
    const wasActive = this.active;
    this.active = active;
    if (!active) {
      this.invitationSocket?.close();
      this.invitationSocket = undefined;
      this.clearTimers();
      const socket = this.socket;
      this.socket = undefined;
      this.rejectPending("连接已暂停，请返回前台后核对原操作");
      if (socket && socket.readyState < 2) socket.close();
      if (this.state.pairing) this.update({ status: "offline", error: "" });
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
    }
  }

  pending = new Map<
    string,
    {
      resolve: (r: any) => void;
      reject: (e: Error) => void;
      timer: ReturnType<typeof setTimeout>;
    }
  >();
  seen = new Set<string>();
  subscribe = (fn: (s: ConnectionState) => void) => {
    this.listeners.add(fn);
    return () => {
      this.listeners.delete(fn);
    };
  };
  update(p: Partial<ConnectionState>) {
    if (p.snapshot === emptySnapshot || p.authorization === "revoked") this.history.clear();
    this.state = {
      ...this.state,
      ...p,
      ...(p.snapshot && p.snapshot !== emptySnapshot
        ? { snapshot: this.history.merge(this.state.snapshot, p.snapshot) }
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
    if (link && isPairingInvitation(link)) link = await this.resolveInvitation(link);
    const pairing = link ? parsePairingLink(link) : this.state.pairing;
    if (!pairing) throw new Error("请先配对电脑");
    this.stopped = false;
    this.clearTimers();
    const previous = this.socket;
    this.socket = undefined;
    previous?.close();
    this.rejectPending("连接已重置");
    this.seen.clear();
    this.probing = undefined;
    this.probeFailures = 0;
    this.lastPeerMessage = 0;
    this.update({
      status: "connecting",
      pairing,
      error: "",
      ...(link ? { snapshot: emptySnapshot } : {}),
    });
    if (link && this.persistPairing) {
      await this.runtime.storage.setItem("lumo.pairing", link);
    }
    const socket = (this.runtime.createSocket || ((url) => new WebSocket(url)))(
      pairing.server.replace(/^http/, "ws") + "/v1/relay",
    );
    this.socket = socket;
    const openTimeout = setTimeout(() => {
      if (this.socket === socket && socket.readyState !== 1) socket.close();
    }, 15000);
    socket.onopen = () => {
      if (this.socket !== socket) return;
      clearTimeout(openTimeout);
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
          } catch {
            this.recover(socket);
            return;
          }
        }
        if (
          this.state.status === "connected" &&
          this.state.snapshot.capabilities?.includes("desktop_ping")
        )
          this.probe(socket);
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
    const hello = () =>
      this.send({
        type: "hello",
        name: this.runtime.name,
      });
    socket.onmessage = (event) => {
      if (this.socket !== socket || (this.stopped && this.state.authorization === "revoked"))
        return;
      try {
        const data = JSON.parse(event.data);
        // Any received relay traffic proves the transport is alive. Peer
        // health is tracked separately after authenticated decryption below.
        this.lastPong = Date.now();
        if (data.type === "ready") {
          this.attempt = 0;
          this.update({ status: "waiting" });
          hello();
        }
        if (data.type === "peer_connected") hello();
        if (data.type === "peer_disconnected") {
          this.update({ status: "waiting", error: "桌面暂时离线，等待重新连接。" });
          this.rejectPending("桌面暂时离线，草稿可在重连后重试");
        }
        if (data.type !== "packet") return;
        if (this.seen.has(data.payload.nonce)) return;
        const message = decryptPacket(pairing.key, pairing.room, data.payload) as RemoteMessage & {
          allowed?: boolean;
        };
        this.lastPeerMessage = Date.now();
        this.peerVersion++;
        this.probeFailures = 0;
        this.seen.add(data.payload.nonce);
        if (this.seen.size > 2000) this.seen.delete(this.seen.values().next().value!);
        if (message.type === "consent") {
          this.update({
            authorization: message.allowed ? "authorized" : "revoked",
            ...(!message.allowed ? { snapshot: emptySnapshot } : {}),
            status: message.allowed ? "connected" : "offline",
            error: message.allowed ? "" : "桌面拒绝了这次连接",
          });
          if (!message.allowed) {
            this.stopped = true;
            this.rejectPending("电脑授权已失效，请重新授权后核对原操作。");
            this.clearTimers();
            socket.close();
          }
          if (message.allowed)
            void this.request("availability_status")
              .then((availability) => {
                if (this.socket === socket && availability?.settings) this.update({ availability });
              })
              .catch(() => {});
        }
        if ((message as { type: string }).type === "host_status") {
          const availability = (
            message as unknown as { availability: ConnectionState["availability"] }
          ).availability;
          if (availability?.settings) this.update({ availability, status: "connected", error: "" });
        }
        if (message.type === "snapshot")
          this.update({
            authorization: "authorized",
            snapshot: message.result as Snapshot,
            status: "connected",
            error: "",
          });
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
      clearTimeout(openTimeout);
      if (this.socket === socket) {
        this.clearTimers();
        this.socket = undefined;
        this.rejectPending("桌面连接已断开");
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
        this.update({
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
  private rejectPending(message: string) {
    for (const request of this.pending.values()) {
      clearTimeout(request.timer);
      request.reject(new Error(message));
    }
    this.pending.clear();
  }

  private recover(socket: DeviceSocket) {
    if (this.socket !== socket) return;
    this.socket = undefined;
    this.clearTimers();
    socket.close();
    this.update({ status: "offline", error: "桌面连接中断，正在自动重连…" });
    this.rejectPending("桌面连接中断，请在重连后重试");
    this.retryLater();
  }

  private probe(socket: DeviceSocket) {
    if (
      this.probing === socket ||
      this.socket !== socket ||
      this.state.status !== "connected" ||
      Date.now() - this.lastPeerMessage < 20000
    )
      return;
    this.probing = socket;
    const peerVersion = this.peerVersion;
    const ping = this.state.snapshot.capabilities?.includes("desktop_ping");
    const check = ping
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
    if (!pairing || this.socket?.readyState !== 1) throw new Error("桌面连接不可用");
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
    if (this.state.status !== "connected") return Promise.reject(new Error("请等待桌面确认连接"));
    const id = this.runtime.uuid();
    const socket = this.socket;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error("电脑响应超时，请重试"));
        if (method === "send_message" && socket) this.probe(socket);
      }, timeout);
      this.pending.set(id, { resolve, reject, timer });
      try {
        this.send({ type: "request", id, method, args });
      } catch (e) {
        clearTimeout(timer);
        this.pending.delete(id);
        reject(e as Error);
        if (socket) this.recover(socket);
      }
    });
  }
  async forget() {
    this.invitationSocket?.close();
    this.invitationSocket = undefined;
    this.stopped = true;
    this.clearTimers();
    const socket = this.socket;
    this.socket = undefined;
    socket?.close();
    this.rejectPending("配对已解除");
    if (this.persistPairing) {
      await this.runtime.storage.removeItem("lumo.pairing");
    }
    this.update({
      pairing: undefined,
      status: "offline",
      snapshot: emptySnapshot,
      error: "",
    });
  }
}
