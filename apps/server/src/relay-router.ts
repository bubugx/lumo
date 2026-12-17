import { randomUUID } from "node:crypto";
import { createClient } from "redis";

export type RelayRole = "desktop" | "mobile";
type RelayPacket = Record<string, unknown>;
type Receive = (packet: RelayPacket) => void;
type Close = (code: number, reason: string) => void;
interface Endpoint {
  receive: Receive;
  close: Close;
}
interface RedisEndpoint extends Endpoint {
  keys: string[];
  active: boolean;
  pending: RelayPacket[];
  peerOwner?: unknown;
}
type RedisClient = ReturnType<typeof createClient>;

export class RelayUnavailableError extends Error {
  constructor() {
    super("relay unavailable");
  }
}

const opposite = (role: RelayRole) => (role === "desktop" ? "mobile" : "desktop");

/** Owns socket membership only. Tokens, authentication and packet validation
 * belong to relay.ts; encrypted payloads are never retained for offline peers. */
export class LocalRelayRouter {
  rooms = new Map<string, Partial<Record<RelayRole, Endpoint>>>();
  async join(room: string, role: RelayRole, receive: Receive, close: Close) {
    const slots = this.rooms.get(room) ?? {};
    const endpoint = { receive, close };
    const previous = slots[role];
    slots[role] = endpoint;
    this.rooms.set(room, slots);
    previous?.close(4001, "replaced");
    const peer = () => slots[opposite(role)];
    // Replacing a live owner does not run its normal leave notification:
    // leave is fenced by the new slot. Invalidate the opposite peer's
    // pending receipts before activating the replacement.
    if (previous) peer()?.receive({ type: "peer_disconnected" });
    return {
      activate: () => {
        if (peer()) {
          peer().receive({ type: "peer_connected" });
          receive({ type: "peer_connected" });
        }
      },
      send: async (packet) => {
        if (slots[role] === endpoint) peer()?.receive(packet);
      },
      leave: async () => {
        if (slots[role] !== endpoint) return;
        delete slots[role];
        peer()?.receive({ type: "peer_disconnected" });
        if (!Object.keys(slots).length) this.rooms.delete(room);
      },
    };
  }
  async revoke(room: string) {
    const slots = this.rooms.get(room);
    this.rooms.delete(room);
    for (const peer of Object.values(slots ?? {})) peer.close(1000, "revoked");
  }
  async shutdown() {
    for (const room of this.rooms.values())
      for (const peer of Object.values(room)) peer.close(1001, "server shutdown");
    this.rooms.clear();
  }
}

// Redis stores only expiring connection ownership. PUBLISH carries encrypted
// envelopes without Streams/lists/persistence. Lua fences replaced connections.
const claim = `
local previous=redis.call('GET',KEYS[1])
local peer=redis.call('GET',KEYS[2])
redis.call('SET',KEYS[1],ARGV[1],'PX',ARGV[2])
if previous then
 redis.call('PUBLISH',ARGV[3],cjson.encode({owner=previous,close=4001,reason='replaced'}))
 if peer then redis.call('PUBLISH',ARGV[3],cjson.encode({owner=peer,packet={type='peer_disconnected'}})) end
end
return peer or ''`;
const send = `
local owner=redis.call('GET',KEYS[1])
if not owner then return -1 end
if owner~=ARGV[1] then return 0 end
local target=redis.call('GET',KEYS[2])
if target then redis.call('PUBLISH',ARGV[2],cjson.encode({owner=target,packet=cjson.decode(ARGV[3])})) end
return 1`;
const leave = `
if redis.call('GET',KEYS[1])~=ARGV[1] then return 0 end
redis.call('DEL',KEYS[1])
local target=redis.call('GET',KEYS[2])
if target then redis.call('PUBLISH',ARGV[2],cjson.encode({owner=target,packet={type='peer_disconnected'}})) end
return 1`;
const renew = `
local owner=redis.call('GET',KEYS[1])
if not owner then return -1 end
if owner==ARGV[1] then return redis.call('PEXPIRE',KEYS[1],ARGV[2]) end
return 0`;
const revoke = `
for _,key in ipairs(KEYS) do
 local owner=redis.call('GET',key)
 redis.call('DEL',key)
 if owner then redis.call('PUBLISH',ARGV[1],cjson.encode({owner=owner,close=1000,reason='revoked'})) end
end return 1`;

export class RedisRelayRouter {
  endpoints = new Map<string, RedisEndpoint>();
  client: RedisClient;
  subscriber: RedisClient;
  prefix: string;
  channel: string;
  timer?: ReturnType<typeof setInterval>;
  stopped = false;
  available = false;
  private subscribed = false;
  private generation = 0;
  private refreshing = false;
  constructor(client: RedisClient, subscriber: RedisClient, prefix: string) {
    this.client = client;
    this.subscriber = subscriber;
    this.prefix = prefix;
    this.channel = `${prefix}:events`;
    for (const connection of [client, subscriber]) {
      for (const name of ["error", "end", "reconnecting"])
        connection.on(name, () => this.failClosed());
      connection.on("ready", () => this.markAvailable());
    }
  }
  static async connect(url: string, prefix = "lumo:relay") {
    let reconnect = false;
    const client = createClient({
      url,
      name: `lumo-relay:${randomUUID()}`,
      disableOfflineQueue: true,
      commandsQueueMaxLength: 1024,
      pingInterval: 5000,
      socket: {
        reconnectStrategy: (attempt) =>
          reconnect ? Math.min(250 * 2 ** Math.min(attempt, 5), 8000) : false,
        connectTimeout: 5000,
        socketTimeout: 15000,
      },
    });
    const subscriber = client.duplicate({ name: `${client.options.name}:subscription` });
    const router = new RedisRelayRouter(client, subscriber, prefix);
    try {
      await router.start();
      reconnect = true;
      return router;
    } catch (error) {
      await router.shutdown();
      throw error;
    }
  }
  async start() {
    await Promise.all([this.client.connect(), this.subscriber.connect()]);
    await this.subscriber.subscribe(this.channel, (text) => {
      const event = JSON.parse(text);
      const endpoint = this.endpoints.get(event.owner);
      if (!endpoint) return;
      if (event.close) endpoint.close(event.close, event.reason);
      else if (endpoint.active) endpoint.receive(event.packet);
      else endpoint.pending.push(event.packet);
    });
    this.subscribed = true;
    this.markAvailable();
    this.timer = setInterval(() => void this.refresh(), 10000);
    this.timer.unref();
  }
  private markAvailable() {
    // node-redis restores subscriptions before emitting ready. Keep admission
    // closed until both command and subscription transports have recovered.
    if (!this.stopped && this.subscribed && this.client.isReady && this.subscriber.isReady)
      this.available = true;
  }
  private async execute<T>(generation: number, operation: () => Promise<T>): Promise<T> {
    if (this.stopped || !this.available || this.generation !== generation)
      throw new RelayUnavailableError();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const deadline = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        if (!this.stopped && this.generation === generation) {
          // TCP can remain open while a broker stops answering. Reset its
          // command transport as well as admission so an old claim cannot be
          // written after a new connection has already taken ownership.
          this.failClosed();
          if (this.client.isOpen) this.client.destroy();
          if (!this.stopped && !this.client.isOpen) void this.client.connect().catch(() => {});
        }
        reject(new RelayUnavailableError());
      }, 10000);
      timer.unref();
    });
    try {
      const result = await Promise.race([operation(), deadline]);
      if (this.stopped || !this.available || this.generation !== generation)
        throw new RelayUnavailableError();
      return result;
    } catch {
      if (this.generation === generation) this.failClosed();
      throw new RelayUnavailableError();
    } finally {
      clearTimeout(timer);
    }
  }
  key(room: string, role: RelayRole) {
    return `${this.prefix}:room:${room}:${role}`;
  }
  failClosed() {
    if (this.stopped) return;
    this.available = false;
    this.generation++;
    for (const endpoint of this.endpoints.values()) endpoint.close(1013, "relay unavailable");
    // The new generation never reuses old ownership or buffers encrypted data
    // during the outage. Old Redis leases expire or are atomically replaced.
    this.endpoints.clear();
  }
  async refresh() {
    if (this.stopped || this.refreshing) return;
    // A broker command can fail without closing either TCP transport (for
    // example during a Redis role transition). Retry admission on a later
    // refresh instead of waiting for a ready event that will never arrive.
    if (!this.available) this.markAvailable();
    if (!this.available) return;
    this.refreshing = true;
    const generation = this.generation;
    try {
      await Promise.all(
        [...this.endpoints].map(async ([owner, endpoint]) => {
          const current = await this.execute(generation, () =>
            this.client.eval(renew, {
              keys: [endpoint.keys[0]],
              arguments: [owner, "45000"],
            }),
          );
          if (this.generation !== generation || !this.available) return;
          if (current !== 1) {
            endpoint.close(
              current === -1 ? 1013 : 4001,
              current === -1 ? "relay lease expired" : "replaced",
            );
            return;
          }
          const peerOwner = await this.execute(generation, () => this.client.get(endpoint.keys[1]));
          if (this.generation !== generation || !this.available) return;
          if (endpoint.active && peerOwner !== endpoint.peerOwner) {
            endpoint.receive({
              type: peerOwner ? "peer_connected" : "peer_disconnected",
            });
          }
          endpoint.peerOwner = peerOwner;
        }),
      );
    } catch {
      if (this.generation === generation) this.failClosed();
    } finally {
      this.refreshing = false;
    }
  }
  async join(room: string, role: RelayRole, receive: Receive, close: Close) {
    if (this.stopped || !this.available) throw new RelayUnavailableError();
    const generation = this.generation;
    const owner = randomUUID();
    const keys = [this.key(room, role), this.key(room, opposite(role))];
    const endpoint: RedisEndpoint = { keys, receive, close, active: false, pending: [] };
    this.endpoints.set(owner, endpoint);
    try {
      const peer = await this.execute(generation, () =>
        this.client.eval(claim, {
          keys,
          arguments: [owner, "45000", this.channel],
        }),
      );
      if (this.generation !== generation || !this.available || this.stopped)
        throw new RelayUnavailableError();
      endpoint.peerOwner = peer || null;
      return {
        activate: async () => {
          if (this.generation !== generation || !this.available || this.stopped)
            throw new RelayUnavailableError();
          endpoint.active = true;
          for (const packet of endpoint.pending.splice(0)) receive(packet);
          if (peer) {
            receive({ type: "peer_connected" });
            await this.execute(generation, () =>
              this.client.eval(send, {
                keys,
                arguments: [owner, this.channel, JSON.stringify({ type: "peer_connected" })],
              }),
            );
          }
        },
        send: async (packet) => {
          if (this.generation !== generation || !this.available || this.stopped)
            throw new RelayUnavailableError();
          const current = await this.execute(generation, () =>
            this.client.eval(send, {
              keys,
              arguments: [owner, this.channel, JSON.stringify(packet)],
            }),
          );
          if (current !== 1)
            close(
              current === -1 ? 1013 : 4001,
              current === -1 ? "relay lease expired" : "replaced",
            );
        },
        leave: async () => {
          this.endpoints.delete(owner);
          if (!this.stopped && this.available && this.generation === generation)
            await this.client.eval(leave, {
              keys,
              arguments: [owner, this.channel],
            });
        },
      };
    } catch (error) {
      this.endpoints.delete(owner);
      if (this.generation !== generation || !this.available || this.stopped)
        throw new RelayUnavailableError();
      throw error;
    }
  }
  async revoke(room: string) {
    await this.client.eval(revoke, {
      keys: (["desktop", "mobile"] as const).map((role) => this.key(room, role)),
      arguments: [this.channel],
    });
  }
  async shutdown() {
    clearInterval(this.timer);
    this.stopped = true;
    this.available = false;
    for (const [owner, endpoint] of this.endpoints) {
      endpoint.close(1001, "server shutdown");
      if (this.client.isReady)
        await this.client
          .eval(leave, {
            keys: endpoint.keys,
            arguments: [owner, this.channel],
          })
          .catch(() => {});
    }
    this.endpoints.clear();
    for (const client of [this.subscriber, this.client]) if (client.isOpen) client.destroy();
  }
}
