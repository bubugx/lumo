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
redis.call('SET',KEYS[1],ARGV[1],'PX',ARGV[2])
if previous then redis.call('PUBLISH',ARGV[3],cjson.encode({owner=previous,close=4001,reason='replaced'})) end
return redis.call('GET',KEYS[2]) or ''`;
const send = `
if redis.call('GET',KEYS[1])~=ARGV[1] then return 0 end
local target=redis.call('GET',KEYS[2])
if target then redis.call('PUBLISH',ARGV[2],cjson.encode({owner=target,packet=cjson.decode(ARGV[3])})) end
return 1`;
const leave = `
if redis.call('GET',KEYS[1])~=ARGV[1] then return 0 end
redis.call('DEL',KEYS[1])
local target=redis.call('GET',KEYS[2])
if target then redis.call('PUBLISH',ARGV[2],cjson.encode({owner=target,packet={type='peer_disconnected'}})) end
return 1`;
const renew = `if redis.call('GET',KEYS[1])==ARGV[1] then return redis.call('PEXPIRE',KEYS[1],ARGV[2]) end return 0`;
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
  constructor(client: RedisClient, subscriber: RedisClient, prefix: string) {
    this.client = client;
    this.subscriber = subscriber;
    this.prefix = prefix;
    this.channel = `${prefix}:events`;
  }
  static async connect(url: string, prefix = "lumo:relay") {
    const client = createClient({
      url,
      disableOfflineQueue: true,
      socket: { reconnectStrategy: false, connectTimeout: 5000 },
    });
    const subscriber = client.duplicate();
    const router = new RedisRelayRouter(client, subscriber, prefix);
    const unavailable = () => router.failClosed();
    client.on("error", unavailable);
    subscriber.on("error", unavailable);
    client.on("end", unavailable);
    subscriber.on("end", unavailable);
    try {
      await Promise.all([client.connect(), subscriber.connect()]);
      await subscriber.subscribe(router.channel, (text) => {
        const event = JSON.parse(text);
        const endpoint = router.endpoints.get(event.owner);
        if (!endpoint) return;
        if (event.close) endpoint.close(event.close, event.reason);
        else if (endpoint.active) endpoint.receive(event.packet);
        else endpoint.pending.push(event.packet);
      });
      router.timer = setInterval(() => void router.refresh(), 10000);
      router.timer.unref();
      return router;
    } catch (error) {
      await router.shutdown();
      throw error;
    }
  }
  key(room: string, role: RelayRole) {
    return `${this.prefix}:room:${room}:${role}`;
  }
  failClosed() {
    if (this.stopped) return;
    this.stopped = true;
    for (const endpoint of this.endpoints.values()) endpoint.close(1011, "relay unavailable");
  }
  async refresh() {
    if (this.stopped) return;
    try {
      await Promise.all(
        [...this.endpoints].map(async ([owner, endpoint]) => {
          const current = await this.client.eval(renew, {
            keys: [endpoint.keys[0]],
            arguments: [owner, "45000"],
          });
          if (!current) {
            endpoint.close(4001, "replaced");
            return;
          }
          const peerOwner = await this.client.get(endpoint.keys[1]);
          if (endpoint.active && peerOwner !== endpoint.peerOwner) {
            endpoint.receive({
              type: peerOwner ? "peer_connected" : "peer_disconnected",
            });
          }
          endpoint.peerOwner = peerOwner;
        }),
      );
    } catch {
      this.failClosed();
    }
  }
  async join(room: string, role: RelayRole, receive: Receive, close: Close) {
    if (this.stopped) throw new Error("relay unavailable");
    const owner = randomUUID();
    const keys = [this.key(room, role), this.key(room, opposite(role))];
    const endpoint: RedisEndpoint = { keys, receive, close, active: false, pending: [] };
    this.endpoints.set(owner, endpoint);
    try {
      const peer = await this.client.eval(claim, {
        keys,
        arguments: [owner, "45000", this.channel],
      });
      endpoint.peerOwner = peer || null;
      return {
        activate: async () => {
          endpoint.active = true;
          for (const packet of endpoint.pending.splice(0)) receive(packet);
          if (peer) {
            receive({ type: "peer_connected" });
            await this.client.eval(send, {
              keys,
              arguments: [owner, this.channel, JSON.stringify({ type: "peer_connected" })],
            });
          }
        },
        send: async (packet) => {
          const current = await this.client.eval(send, {
            keys,
            arguments: [owner, this.channel, JSON.stringify(packet)],
          });
          if (!current) close(4001, "replaced");
        },
        leave: async () => {
          this.endpoints.delete(owner);
          if (!this.stopped)
            await this.client.eval(leave, {
              keys,
              arguments: [owner, this.channel],
            });
        },
      };
    } catch (error) {
      this.endpoints.delete(owner);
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
    for (const [owner, endpoint] of this.endpoints) {
      endpoint.close(1001, "server shutdown");
      if (!this.stopped)
        await this.client
          .eval(leave, {
            keys: endpoint.keys,
            arguments: [owner, this.channel],
          })
          .catch(() => {});
    }
    this.endpoints.clear();
    this.stopped = true;
    for (const client of [this.subscriber, this.client]) if (client.isOpen) client.destroy();
  }
}
