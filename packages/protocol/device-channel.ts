import { mergeHistory } from "./message-history";
import type { Snapshot, ConnectionState } from "./remote-types";
import { parsePairingLink, encryptPacket, decryptPacket, type RemoteMessage } from "./index.ts";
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
  private probing = false;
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
    this.active = active;
    if (!active) {
      this.clearTimers();
      if (this.socket && this.socket.readyState < 2) this.socket.close();
      return;
    }
    if (this.state.pairing && !this.stopped && (!this.socket || this.socket.readyState > 1))
      void this.connect().catch(() => this.retryLater());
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
    this.state = {
      ...this.state,
      ...p,
      ...(p.snapshot && p.snapshot !== emptySnapshot
        ? { snapshot: mergeHistory(this.state.snapshot, p.snapshot) }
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
    const pairing = link ? parsePairingLink(link) : this.state.pairing;
    if (!pairing) throw new Error("请先配对电脑");
    this.stopped = false;
    this.clearTimers();
    const previous = this.socket;
    this.socket = undefined;
    previous?.close();
    this.rejectPending("连接已重置");
    this.seen.clear();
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
      if (this.socket !== socket) return;
      try {
        const data = JSON.parse(event.data);
        if (data.type === "pong") this.lastPong = Date.now();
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
        this.seen.add(data.payload.nonce);
        if (this.seen.size > 2000) this.seen.delete(this.seen.values().next().value!);
        if (message.type === "consent") {
          this.update({
            status: message.allowed ? "connected" : "offline",
            error: message.allowed ? "" : "桌面拒绝了这次连接",
          });
          if (!message.allowed) {
            this.stopped = true;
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
        const permanent = event.code === 1008 || event.code === 4001 || event.reason === "revoked";
        if (permanent) this.stopped = true;
        this.update({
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
    if (this.probing || this.socket !== socket || this.state.status !== "connected") return;
    this.probing = true;
    const ping = this.state.snapshot.capabilities?.includes("desktop_ping");
    const check = ping
      ? this.request("desktop_ping", {}, 8000)
      : this.request<Snapshot>("snapshot", {}, 8000).then((snapshot) => {
          if (this.socket === socket) this.update({ snapshot });
        });
    void check
      .catch(() => this.recover(socket))
      .finally(() => {
        this.probing = false;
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
