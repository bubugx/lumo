import { RelayUnavailableError } from "./relay-router.ts";

const now = () => Date.now();
const fail = (message, statusCode = 400) => Object.assign(new Error(message), { statusCode });
function encryptedEnvelope(packet) {
  return (
    packet.type === "packet" &&
    !Object.keys(packet).some((k) => !["type", "payload"].includes(k)) &&
    packet.payload?.v === 1 &&
    !Object.keys(packet.payload).some((k) => !["v", "data", "nonce"].includes(k)) &&
    typeof packet.payload.data === "string" &&
    typeof packet.payload.nonce === "string" &&
    /^[A-Za-z0-9+/]{16}$/.test(packet.payload.nonce) &&
    packet.payload.data.length >= 24 &&
    packet.payload.data.length % 4 === 0 &&
    /^[A-Za-z0-9+/]+={0,2}$/.test(packet.payload.data)
  );
}
export function registerRelay(app, { db, hash, token, router }) {
  // Kept separate from legacy room expiry migrations: invitation deadlines
  // must survive a restart and can never turn into permanent authorization.
  db.exec(
    "CREATE TABLE IF NOT EXISTS pairing_lifetimes(room_id TEXT PRIMARY KEY REFERENCES rooms(id) ON DELETE CASCADE,expires INTEGER NOT NULL); CREATE INDEX IF NOT EXISTS pairing_lifetimes_expires ON pairing_lifetimes(expires)",
  );
  app.post(
    "/v1/pairings",
    { config: { rateLimit: { max: 30, timeWindow: "1 hour" } } },
    async (request) => {
      if (
        request.body != null &&
        (typeof request.body !== "object" ||
          Array.isArray(request.body) ||
          Object.keys(request.body).some((key) => key !== "ttlSeconds") ||
          (request.body.ttlSeconds !== undefined &&
            (!Number.isInteger(request.body.ttlSeconds) ||
              request.body.ttlSeconds < 15 ||
              request.body.ttlSeconds > 600)))
      )
        throw fail("配对不接受用户资料或会话内容");
      const expired = db
        .prepare("SELECT room_id FROM pairing_lifetimes WHERE expires<=?")
        .all(now());
      for (const item of expired) {
        db.prepare("DELETE FROM rooms WHERE id=?").run(item.room_id);
        await router.revoke(item.room_id);
      }
      const id = token(18),
        desktopToken = token(),
        mobileToken = token();
      const expires = 0;
      db.prepare("INSERT INTO rooms VALUES(?,?,?,?,0)").run(
        id,
        hash(desktopToken),
        hash(mobileToken),
        expires,
      );
      const invitationExpires = request.body?.ttlSeconds
        ? now() + request.body.ttlSeconds * 1000
        : 0;
      if (invitationExpires)
        db.prepare("INSERT INTO pairing_lifetimes(room_id,expires) VALUES(?,?)").run(
          id,
          invitationExpires,
        );
      return { room: id, desktopToken, mobileToken, expires: invitationExpires };
    },
  );
  app.delete("/v1/pairings/:id", async (request) => {
    const room = db.prepare("SELECT * FROM rooms WHERE id=?").get(request.params.id);
    const bearer = /^Bearer ([A-Za-z0-9_-]{32,100})$/.exec(request.headers.authorization || "");
    if (!bearer) throw fail("配对不存在", 404);
    // A retry after a lost response can safely finish local cleanup.
    if (!room) return { ok: true };
    const credential = hash(bearer[1]);
    if (credential !== room.desktop_hash && credential !== room.mobile_hash)
      throw fail("配对不存在", 404);
    db.prepare("DELETE FROM rooms WHERE id=?").run(room.id);
    await router.revoke(room.id);
    return { ok: true };
  });
  app.get("/v1/relay", { websocket: true }, (socket) => connect(socket, false));
  app.get("/v1/edge-relay", { websocket: true }, (socket) => connect(socket, true));

  function connect(socket: import("@fastify/websocket").WebSocket, edge: boolean) {
    let ready = false,
      handle,
      closed = false,
      accepting = true,
      readPaused = false;
    let invitationDeadline = 0;
    let expiryTimer;
    let messageTokens = 1200,
      messageAt = now(),
      controlTokens = 8,
      controlAt = now();
    let releaseBudget: (() => void) | undefined;
    const end = (code, reason) => {
      if (!accepting) return;
      if (code === 1013 || reason === "rate limit")
        app.log.warn({
          event: "relay_connection_pressure",
          code,
          reason,
          queuedPackets: pending,
          queuedBytes: pendingBytes,
          bufferedBytes: socket.bufferedAmount,
        });
      accepting = false;
      releaseBudget?.();
      // A locally paused reader must still receive the closing handshake.
      if (readPaused) {
        readPaused = false;
        socket.resume();
      }
      socket.close(code, reason);
    };
    const authTimer = setTimeout(() => end(1008, "authentication timeout"), 5000);
    authTimer.unref();
    let alive = true;
    socket.on("pong", () => {
      alive = true;
    });
    const heartbeat = setInterval(() => {
      // Pausing this reader also delays the peer's control pong. Do not judge
      // a peer offline while our own bounded flow control prevents reading it.
      if (!alive && !readPaused) return socket.terminate();
      alive = false;
      socket.ping();
    }, 20000);
    heartbeat.unref();
    const receive = (packet) => {
      if (socket.readyState !== 1) return;
      const encoded = JSON.stringify(packet);
      // Opaque encrypted packets cannot be dropped or coalesced by the relay.
      // Bound each slow consumer rather than retaining an unbounded send queue
      // that can stall unrelated rooms or exhaust the service process.
      if (socket.bufferedAmount + Buffer.byteLength(encoded) > 8 * 1024 * 1024) {
        app.log.warn({
          event: "relay_outbound_backpressure",
          bufferedBytes: socket.bufferedAmount,
        });
        end(1013, "relay outbound backpressure");
        return;
      }
      socket.send(encoded);
    };
    const takeMessageToken = async () => {
      // Preserve the existing 1200/minute average and burst allowance. Pace
      // an established stream at the boundary instead of disconnecting the
      // session at an arbitrary wall-clock minute. TCP backpressure bounds
      // senders while the queue waits for capacity.
      while (accepting && socket.readyState === 1) {
        const time = now();
        messageTokens = Math.min(1200, messageTokens + Math.max(0, time - messageAt) / 50);
        messageAt = time;
        if (messageTokens >= 1) {
          messageTokens--;
          return true;
        }
        await new Promise<void>((resolve) => {
          const timer = setTimeout(
            () => {
              releaseBudget = undefined;
              resolve();
            },
            Math.ceil((1 - messageTokens) * 50),
          );
          releaseBudget = () => {
            clearTimeout(timer);
            releaseBudget = undefined;
            resolve();
          };
        });
      }
      return false;
    };
    // Serialize encrypted packets across asynchronous routers. 32 queued
    // packets pause TCP reads; a small amount already parsed in the current
    // network read may still arrive. Bound that tail by count and bytes.
    // A single worker avoids allocating a Promise-chain node for every stream
    // frame while preserving packet order and the same backpressure limits.
    let pending = 0,
      pendingBytes = 0;
    type QueuedPacket = { packet: any; bytes: number; validated: boolean };
    const queue: QueuedPacket[] = [];
    let worker: Promise<void> | undefined;
    const process = async ({ packet, bytes, validated }: QueuedPacket) => {
      try {
        if (closed || !accepting || socket.readyState !== 1) return;
        if (invitationDeadline && now() >= invitationDeadline) {
          end(1008, "invitation expired");
          return;
        }
        if (!ready) {
          if (packet.type !== "auth" || !["desktop", "mobile"].includes(packet.role))
            throw fail("authentication required");
          let roomId: string;
          if (edge) {
            // The edge owns the routing credentials. The relay derives an opaque
            // address from the receiver's secret and retains only live sockets.
            if (typeof packet.token !== "string" || !/^[a-f0-9]{64}$/.test(packet.token))
              return end(1008, "invalid route");
            roomId = "edge:" + (packet.role === "desktop" ? hash(packet.token) : packet.token);
          } else {
            const room = db
              .prepare("SELECT * FROM rooms WHERE id=? AND (expires=0 OR expires>?)")
              .get(String(packet.room), now());
            if (!room || hash(String(packet.token)) !== room[`${packet.role}_hash`])
              return end(1008, "invalid pairing");
            const lifetime = db
              .prepare("SELECT expires FROM pairing_lifetimes WHERE room_id=?")
              .get(room.id);
            if (lifetime && lifetime.expires <= now()) throw fail("invitation expired");
            invitationDeadline = lifetime?.expires || 0;
            roomId = room.id;
          }
          handle = await router.join(roomId, packet.role, receive, end);
          if (
            closed ||
            !accepting ||
            socket.readyState !== 1 ||
            (invitationDeadline && now() >= invitationDeadline) ||
            (!edge && !db.prepare("SELECT 1 FROM rooms WHERE id=?").get(roomId))
          ) {
            await handle.leave();
            end(1008, "invalid pairing");
            return;
          }
          ready = true;
          if (invitationDeadline) {
            expiryTimer = setTimeout(
              () => end(1008, "invitation expired"),
              Math.max(1, invitationDeadline - now()),
            );
            expiryTimer.unref();
          }
          clearTimeout(authTimer);
          receive({ type: "ready" });
          await handle.activate();
          if (!edge && packet.role === "mobile")
            db.prepare("UPDATE rooms SET paired=1 WHERE id=?").run(roomId);
          return;
        }
        alive = true;
        if (packet.type === "ping" && Object.keys(packet).length === 1) {
          receive({ type: "pong" });
          return;
        }
        // Pre-authentication pipelined frames have not passed the ingress check.
        if (!validated && !encryptedEnvelope(packet)) throw fail("encrypted packet required");
        if (!(await takeMessageToken())) return;
        await handle.send({ type: "packet", payload: packet.payload });
      } catch (error) {
        // A temporary broker failure must never revoke a valid pairing.
        if (error instanceof RelayUnavailableError) end(1013, "relay unavailable");
        else end(1008, "invalid message");
      } finally {
        pending--;
        pendingBytes -= bytes;
        if (readPaused && pending <= 16 && accepting && socket.readyState === 1) {
          readPaused = false;
          socket.resume();
        }
      }
    };
    const pump = async () => {
      try {
        // The queue is capped at 128. Shift releases each payload even when a
        // continuous stream never lets the queue become empty.
        while (queue.length) await process(queue.shift()!);
      } finally {
        worker = undefined;
      }
    };
    socket.on("message", (data) => {
      if (!accepting || socket.readyState !== 1) return;
      let packet;
      let validated = false;
      try {
        packet = JSON.parse(data.toString());
        if (ready && packet?.type === "ping" && Object.keys(packet).length === 1) {
          // Relay liveness cannot queue behind a slow Redis operation. A
          // separate, small control budget prevents ping floods bypassing
          // the encrypted data budget.
          const time = now();
          controlTokens = Math.min(8, controlTokens + Math.max(0, time - controlAt) / 1000);
          controlAt = time;
          if (controlTokens < 1) return end(1008, "rate limit");
          controlTokens--;
          alive = true;
          receive({ type: "pong" });
          return;
        }
        if (ready && !encryptedEnvelope(packet)) return end(1008, "invalid message");
        if (ready) {
          validated = true;
          alive = true;
        }
      } catch {
        end(1008, "invalid message");
        return;
      }
      const bytes = data.byteLength;
      if (pending >= 128 || pendingBytes + bytes > 8 * 1024 * 1024) {
        end(1013, "relay inbound backpressure");
        return;
      }
      pending++;
      pendingBytes += bytes;
      if (!readPaused && pending >= 32) {
        readPaused = true;
        socket.pause();
      }
      queue.push({ packet, bytes, validated });
      if (!worker) worker = pump();
    });
    socket.on("close", () => {
      closed = true;
      accepting = false;
      releaseBudget?.();
      clearTimeout(authTimer);
      clearInterval(heartbeat);
      clearTimeout(expiryTimer);
      void (worker ?? Promise.resolve()).then(() => handle?.leave()).catch(() => {});
    });
  }
}
