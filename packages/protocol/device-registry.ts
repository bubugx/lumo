import { parsePairingLink, isPairingInvitation } from "./index.ts";
import { DeviceChannel, emptySnapshot, RemoteConnectionError } from "./device-channel";
import type {
  SavedDevice,
  ConnectionState,
  Snapshot,
  RemoteSessionView,
  MobileSession,
} from "./remote-types";
export interface DeviceRepository {
  revokePairing?: (pairing: ReturnType<typeof parsePairingLink>) => Promise<void>;
  readRegistry(): Promise<string | null>;
  writeRegistry(value: string): Promise<void>;
  readLink(id: string): Promise<string | null>;
  writeLink(id: string, value: string): Promise<void>;
  removeLink(id: string): Promise<void>;
  readLegacy(): Promise<string | null>;
  removeLegacy(): Promise<void>;
}
type HistoryRepair = {
  throughMessageId: string;
  isCurrent: () => boolean;
  waitForScroll: () => Promise<void>;
};
export class DeviceRegistry {
  constructor(
    private repository: DeviceRepository,
    private makeClient: () => DeviceChannel,
    private uuid: () => string,
  ) {}
  state: ConnectionState = {
    status: "offline",
    snapshot: emptySnapshot,
    error: "",
    devices: [],
  };
  private records: SavedDevice[] = [];
  private links = new Map<string, string>();
  private clients = new Map<string, DeviceChannel>();
  private listeners = new Set<(state: ConnectionState) => void>();
  private restoring?: Promise<void>;
  private writes = Promise.resolve();
  private generation = 0;
  private foreground = true;
  private views = new Map<
    string,
    { sessionId: string; epoch: number | undefined; promise: Promise<boolean> }
  >();
  private get current() {
    return this.clients.get(this.state.activeDeviceId || "");
  }
  subscribe = (fn: (state: ConnectionState) => void) => {
    this.listeners.add(fn);
    return () => {
      this.listeners.delete(fn);
    };
  };
  private publish() {
    this.state = {
      ...(this.current?.state || {
        status: "offline" as const,
        snapshot: emptySnapshot,
        error: "",
      }),
      activeDeviceId: this.state.activeDeviceId,
      availability:
        this.current?.state.availability ||
        this.records.find((d) => d.id === this.state.activeDeviceId)?.availability,
      devices: this.records.map((d) => ({
        ...d,
        status: this.clients.get(d.id)?.state.status || "offline",
      })),
    };
    this.listeners.forEach((fn) => fn(this.state));
  }
  private persist() {
    const metadata = JSON.stringify({
      activeDeviceId: this.state.activeDeviceId,
      devices: this.records.map(({ status, ...d }) => d),
    });
    const next = this.writes.catch(() => {}).then(() => this.repository.writeRegistry(metadata));
    this.writes = next;
    return next;
  }
  private attach(record: SavedDevice) {
    const client = this.makeClient();
    this.clients.set(record.id, client);
    client.subscribe((s) => {
      let changed = false;
      if (s.authorization && record.authorized !== (s.authorization === "authorized")) {
        record.authorized = s.authorization === "authorized";
        changed = true;
      }
      const restricted = s.snapshot.capabilities?.includes("approval_only_v1");
      if (restricted) {
        if (record.availability || record.computerId) changed = true;
        delete record.availability;
        delete record.computerId;
      } else if (
        s.availability &&
        (!record.availability ||
          JSON.stringify(record.availability.settings) !==
            JSON.stringify(s.availability.settings) ||
          s.availability.checkedAt - record.availability.checkedAt > 60000)
      ) {
        record.availability = s.availability;
        changed = true;
      }
      const computer = s.snapshot.device;
      if (computer && typeof computer.id === "string" && typeof computer.name === "string") {
        if (!restricted && record.computerId !== computer.id) {
          record.computerId = computer.id;
          changed = true;
        }
        const name = computer.name.trim().slice(0, 60);
        if (!record.customName && name && record.name !== name) {
          record.name = name;
          changed = true;
        }
      }
      if (changed) void this.persist().catch(() => {});
      this.publish();
    });
    return client;
  }
  restore() {
    return (this.restoring ??= (async () => {
      try {
        const raw = await this.repository.readRegistry();
        const saved = raw ? JSON.parse(raw) : null;
        for (const item of (Array.isArray(saved?.devices) ? saved.devices : []).slice(0, 20)) {
          if (
            !/^[a-zA-Z0-9_-]{10,80}$/.test(item.id) ||
            typeof item.name !== "string" ||
            this.clients.has(item.id)
          )
            continue;
          const link = await this.repository.readLink(item.id);
          if (!link) continue;
          try {
            parsePairingLink(link);
          } catch {
            continue;
          }
          const record: SavedDevice = {
            id: item.id,
            name: item.name.slice(0, 60),
            customName: !!item.customName,
            computerId: item.computerId,
            authorized: typeof item.authorized === "boolean" ? item.authorized : undefined,
            paused: item.paused === true ? true : undefined,
            availability: item.availability?.settings ? item.availability : undefined,
            status: "offline",
          };
          this.records.push(record);
          this.links.set(record.id, link);
          this.attach(record);
        }
        this.state.activeDeviceId = this.records.some((d) => d.id === saved?.activeDeviceId)
          ? saved.activeDeviceId
          : this.records[0]?.id;
        // Migrate the existing single pairing once, without requiring another scan.
        if (!raw) {
          const legacy = await this.repository.readLegacy();
          if (legacy) {
            await this.add(legacy);
            await this.repository.removeLegacy();
          }
        }
        this.publish();
        if (this.foreground)
          await Promise.allSettled(
            this.records
              .filter((record) => !record.paused)
              .map(({ id }) => this.clients.get(id)!.connect(this.links.get(id))),
          );
      } catch {
        this.state = { ...this.state, error: "无法读取设备列表，请重试。" };
        this.listeners.forEach((fn) => fn(this.state));
        this.restoring = undefined;
        throw new Error(this.state.error);
      }
    })());
  }
  private async add(link: string) {
    const pairing = parsePairingLink(link);
    let record = this.records.find((d) => {
      const old = parsePairingLink(this.links.get(d.id)!);
      return old.room === pairing.room && old.server === pairing.server;
    });
    if (!record) {
      if (this.records.length >= 20) throw new Error("最多保存 20 台电脑，请先移除不再使用的设备");
      record = {
        id: this.uuid(),
        name: `电脑 ${this.records.length + 1}`,
        status: "offline",
      };
      await this.repository.writeLink(record.id, link);
      this.records.push(record);
      this.attach(record);
    } else await this.repository.writeLink(record.id, link);
    delete record.paused;
    this.links.set(record.id, link);
    this.state.activeDeviceId = record.id;
    this.generation++;
    await this.persist();
    this.publish();
    return this.clients.get(record.id)!;
  }
  async connect(link?: string) {
    await this.restore();
    if (link) {
      if (isPairingInvitation(link)) {
        if (this.records.length >= 20)
          throw new Error("最多保存 20 台电脑，请先移除不再使用的设备");
        const negotiation = this.makeClient();
        const unsubscribe = negotiation.subscribe((state) => {
          this.state = {
            ...this.state,
            status: state.status,
            error: state.error,
            pairingRequest: state.pairingRequest,
          };
          this.listeners.forEach((listener) => listener(this.state));
        });
        try {
          link = await negotiation.resolveInvitation(link);
        } finally {
          unsubscribe();
          this.publish();
        }
      }
      const client = await this.add(link);
      await client.connect(link);
    } else {
      const id = this.state.activeDeviceId;
      const client = this.current;
      if (!id || !client) throw new Error("请先通过配对串或扫码添加电脑");
      if (this.records.find((record) => record.id === id)?.paused) await this.reconnectDevice(id);
      else await client.connect(client.state.pairing ? undefined : this.links.get(id));
    }
  }
  async switchDevice(id: string) {
    await this.restore();
    const client = this.clients.get(id);
    const record = this.records.find((item) => item.id === id);
    if (!client || !record) throw new Error("设备不存在");
    this.generation++;
    this.state.activeDeviceId = id;
    this.publish();
    await this.persist();
    if (
      this.state.activeDeviceId === id &&
      client.state.status === "offline" &&
      this.foreground &&
      !record.paused
    )
      await client.connect(this.links.get(id));
  }
  async renameDevice(id: string, name: string) {
    name = name.trim();
    if (!name || name.length > 60) throw new Error("设备名称需为 1–60 个字符");
    const record = this.records.find((d) => d.id === id);
    if (!record) throw new Error("设备不存在");
    record.name = name;
    record.customName = true;
    await this.persist();
    this.publish();
  }
  async revokeDevice(id: string) {
    const link = this.links.get(id);
    if (!link) throw Error("配对记录不存在");
    const pairing = parsePairingLink(link);
    await this.disconnect(id);
    try {
      if (this.repository.revokePairing) await this.repository.revokePairing(pairing);
      else {
        const controller = new AbortController();
        const timeout = setTimeout(() => controller.abort(), 10000);
        try {
          const response = await fetch(`${pairing.server}/v1/pairings/${pairing.room}`, {
            method: "DELETE",
            headers: { Authorization: `Bearer ${pairing.token}` },
            redirect: "error",
            signal: controller.signal,
          });
          if (!response.ok) throw Error("中继未确认");
        } finally {
          clearTimeout(timeout);
        }
      }
    } catch {
      throw Error("已断开连接，但中继未确认永久解除。请联网重试或在被控电脑上解除配对。");
    }
    if (this.links.get(id) === link) await this.removeDevice(id);
  }
  async removeDevice(id: string) {
    const client = this.clients.get(id);
    if (!client) return;
    await client.forget();
    this.clients.delete(id);
    this.links.delete(id);
    this.records = this.records.filter((d) => d.id !== id);
    if (this.state.activeDeviceId === id) {
      this.state.activeDeviceId = this.records[0]?.id;
      this.generation++;
    }
    this.publish();
    await this.persist();
    await this.repository.removeLink(id);
  }
  snapshotFor(id: string) {
    return this.clients.get(id)?.state;
  }
  updateSnapshotFor(id: string, snapshot: Snapshot) {
    const client = this.clients.get(id);
    if (
      client?.state.authorization !== "revoked" &&
      this.records.find((record) => record.id === id)?.authorized !== false
    )
      client?.update({ snapshot });
  }
  async reconnectDevice(id: string) {
    await this.restore();
    const client = this.clients.get(id);
    const record = this.records.find((item) => item.id === id);
    if (!client || !record) throw new Error("设备不存在");
    if (record.paused) {
      delete record.paused;
      try {
        await this.persist();
      } catch (error) {
        record.paused = true;
        throw error;
      }
      if (record.paused || this.clients.get(id) !== client) return;
    }
    await client.connect(this.links.get(id));
  }
  async disconnect(id = this.state.activeDeviceId) {
    const client = id ? this.clients.get(id) : undefined;
    const record = this.records.find((item) => item.id === id);
    if (!client || !record) return;
    record.paused = true;
    client.disconnect();
    this.publish();
    await this.persist();
  }
  viewSession(
    id: string,
    sessionId: string,
    force: boolean | HistoryRepair = false,
  ): Promise<boolean> {
    const client = this.clients.get(id);
    if (!client) return Promise.reject(new Error("设备不存在"));
    const repair = typeof force === "object" ? force : undefined;
    const running = this.views.get(id);
    if (
      !force &&
      running?.sessionId === sessionId &&
      running.epoch === client.state.connectionEpoch
    )
      return running.promise;
    const pairing = client.state.pairing;
    const initialSession = client.state.snapshot.sessions.find(
      (session) => session.id === sessionId,
    );
    const current = () =>
      this.clients.get(id) === client &&
      client.state.pairing === pairing &&
      client.state.connectionEpoch === view.epoch &&
      client.state.authorization !== "revoked" &&
      this.views.get(id) === view &&
      (!repair || repair.isCurrent());
    const load = async () => {
      let snapshot: Snapshot | undefined;
      if (client.state.snapshot.capabilities?.includes("session_cache")) {
        const cached = client.state.snapshot.sessions.find((session) => session.id === sessionId);
        const result = await client.request<RemoteSessionView>("view_session", {
          sessionId,
          ...(!force && cached?.messageView === "full"
            ? { version: cached.historyVersion || cached.detailVersion }
            : {}),
        });
        if (!current()) return false;
        if (result?.sessionId !== sessionId || typeof result.version !== "string")
          throw Error("电脑返回的会话无效");
        if (result.unchanged) {
          const latest = client.state.snapshot.sessions.find((session) => session.id === sessionId);
          if (
            latest?.messageView === "full" &&
            latest.historyVersion === result.version &&
            latest.detailVersion === result.version
          )
            snapshot = { ...client.state.snapshot, selectedSessionId: sessionId };
          else {
            // The cache may have been evicted while its conditional read was in flight.
            const full = await client.request<RemoteSessionView>("view_session", { sessionId });
            snapshot = full.snapshot;
          }
        } else snapshot = result.snapshot;
      } else snapshot = await client.request<Snapshot>("snapshot", { sessionId });
      if (!current()) return false;
      if (!snapshot || !Array.isArray(snapshot.sessions)) throw new Error("电脑返回的会话无效");
      const refreshed = snapshot.sessions.find((session) => session.id === sessionId);
      if (!refreshed) throw new Error("电脑返回的会话无效");
      const liveSession = () =>
        client.state.snapshot.sessions.find((session) => session.id === sessionId);
      let replacement = refreshed;
      if (repair) {
        // Keep the visible history mounted until the refreshed window has been rebuilt.
        const pages = [refreshed.messages];
        const ids = new Set(refreshed.messages.map(({ id }) => id));
        while (
          !ids.has(repair.throughMessageId) &&
          ids.size < (refreshed.messageTotal ?? Infinity)
        ) {
          const before = pages.at(-1)?.[0]?.id;
          if (!before) break;
          const page = await client.request<MobileSession>("message_history", {
            sessionId,
            before,
          });
          if (!current()) return false;
          if (page?.id !== sessionId || !Array.isArray(page.messages))
            throw Error("电脑返回的历史消息无效，请重新同步会话。");
          if (page.detailVersion !== undefined && page.detailVersion !== refreshed.detailVersion)
            return false;
          if (!page.messages.length) break;
          if (page.messages.some(({ id }) => ids.has(id))) return false;
          for (const message of page.messages) ids.add(message.id);
          pages.push(page.messages);
        }
        await repair.waitForScroll();
        if (!current()) return false;
        const latest = liveSession();
        if (
          !latest ||
          (latest.detailVersion !== initialSession?.detailVersion &&
            latest.detailVersion !== refreshed.detailVersion)
        )
          return false;
        replacement = { ...refreshed, messages: pages.reverse().flat() };
        snapshot = {
          ...client.state.snapshot,
          selectedSessionId: sessionId,
          sessions: client.state.snapshot.sessions.map((session) =>
            session === latest ? replacement : session,
          ),
        };
      }
      // Legacy peers have no sortable revision. Do not replace a newer live
      // view with a refresh that began before that view arrived.
      if (force && !refreshed.detailVersion && liveSession() !== initialSession) return false;
      // An explicit refresh must discard stale retained history, including
      // gaps caused by replies inserted into older turns outside the live window.
      client.update({ snapshot }, force ? sessionId : undefined);
      return !force || liveSession()?.messages === replacement.messages;
    };
    const view = {
      sessionId,
      epoch: client.state.connectionEpoch,
      promise: Promise.resolve(false),
    };
    this.views.set(id, view);
    view.promise = load().finally(() => {
      if (this.views.get(id) === view) this.views.delete(id);
    });
    return view.promise;
  }
  requestToDevice<T = any>(
    id: string,
    method: string,
    args: Record<string, unknown> = {},
    timeout?: number,
  ): Promise<T> {
    const client = this.clients.get(id);
    if (!client) return Promise.reject(new Error("设备不存在"));
    return client.request<T>(method, args, timeout);
  }
  forget() {
    return this.state.activeDeviceId
      ? this.removeDevice(this.state.activeDeviceId)
      : Promise.resolve();
  }
  setActive(active: boolean) {
    this.foreground = active;
    this.clients.forEach((c) => c.setActive(active));
  }
  update(partial: Partial<ConnectionState>) {
    this.current?.update(partial);
  }
  async request<T = any>(method: string, args: Record<string, unknown> = {}) {
    const client = this.current,
      generation = this.generation;
    if (!client) throw new Error("请先选择电脑");
    try {
      const result = await client.request<T>(method, args);
      if (generation !== this.generation)
        throw new RemoteConnectionError("device_switched", "操作设备已切换，请在当前设备重试");
      return result;
    } catch (error) {
      if (generation !== this.generation)
        throw new RemoteConnectionError("device_switched", "操作设备已切换，请在当前设备重试");
      throw error;
    }
  }
}
