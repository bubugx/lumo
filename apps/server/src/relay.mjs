const now = () => Date.now();
const fail = (message, statusCode = 400) =>
  Object.assign(new Error(message), { statusCode });
function encryptedEnvelope(packet) {
  return (
    packet.type === "packet" &&
    !Object.keys(packet).some((k) => !["type", "payload"].includes(k)) &&
    packet.payload?.v === 1 &&
    !Object.keys(packet.payload).some(
      (k) => !["v", "data", "nonce"].includes(k),
    ) &&
    typeof packet.payload.data === "string" &&
    typeof packet.payload.nonce === "string" &&
    /^[A-Za-z0-9+/]{16}$/.test(packet.payload.nonce) &&
    packet.payload.data.length >= 24 &&
    packet.payload.data.length % 4 === 0 &&
    /^[A-Za-z0-9+/]+={0,2}$/.test(packet.payload.data)
  );
}
export function registerRelay(app, { db, hash, token, router }) {
  app.post(
    "/v1/pairings",
    { config: { rateLimit: { max: 30, timeWindow: "1 hour" } } },
    async (request) => {
      if (
        request.body != null &&
        (typeof request.body !== "object" ||
          Array.isArray(request.body) ||
          Object.keys(request.body).length)
      )
        throw fail("配对不接受用户资料或会话内容");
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
      return { room: id, desktopToken, mobileToken, expires };
    },
  );
  app.delete("/v1/pairings/:id", async (request) => {
    const room = db
      .prepare("SELECT * FROM rooms WHERE id=?")
      .get(request.params.id);
    if (
      !room ||
      hash(
        String(request.headers.authorization || "").replace(/^Bearer /, ""),
      ) !== room.desktop_hash
    )
      throw fail("配对不存在", 404);
    db.prepare("DELETE FROM rooms WHERE id=?").run(room.id);
    await router.revoke(room.id);
    return { ok: true };
  });
  app.get("/v1/relay", { websocket: true }, (socket) => {
    let ready = false,
      handle,
      closed = false;
    let messages = 0,
      windowStart = now();
    const authTimer = setTimeout(
      () => socket.close(1008, "authentication timeout"),
      5000,
    );
    authTimer.unref();
    let alive = true;
    socket.on("pong", () => {
      alive = true;
    });
    const heartbeat = setInterval(() => {
      if (!alive) return socket.terminate();
      alive = false;
      socket.ping();
    }, 20000);
    heartbeat.unref();
    const receive = (packet) => {
      if (socket.readyState === 1) socket.send(JSON.stringify(packet));
    };
    // Serialize per-socket authentication and packets across asynchronous routers.
    let pending = 0,
      sequence = Promise.resolve();
    socket.on("message", (data) => {
      if (++pending > 32) {
        socket.close(1008, "relay backpressure");
        return;
      }
      sequence = sequence
        .then(async () => {
          if (closed) return;
          if (now() - windowStart > 60000) {
            messages = 0;
            windowStart = now();
          }
          if (++messages > 300) {
            socket.close(1008, "rate limit");
            return;
          }
          const packet = JSON.parse(data.toString());
          if (!ready) {
            if (
              packet.type !== "auth" ||
              !["desktop", "mobile"].includes(packet.role)
            )
              throw fail("authentication required");
            const room = db
              .prepare(
                "SELECT * FROM rooms WHERE id=? AND (expires=0 OR expires>?)",
              )
              .get(String(packet.room), now());
            if (
              !room ||
              hash(String(packet.token)) !== room[`${packet.role}_hash`]
            )
              throw fail("invalid pairing");
            handle = await router.join(
              room.id,
              packet.role,
              receive,
              (code, reason) => socket.close(code, reason),
            );
            // Revocation can race asynchronous admission; recheck before accepting.
            if (
              closed ||
              !db.prepare("SELECT 1 FROM rooms WHERE id=?").get(room.id)
            ) {
              await handle.leave();
              socket.close(1008, "invalid pairing");
              return;
            }
            ready = true;
            clearTimeout(authTimer);
            receive({ type: "ready" });
            await handle.activate();
            if (packet.role === "mobile")
              db.prepare("UPDATE rooms SET paired=1 WHERE id=?").run(room.id);
            return;
          }
          if (packet.type === "ping" && Object.keys(packet).length === 1) {
            receive({ type: "pong" });
            return;
          }
          if (!encryptedEnvelope(packet))
            throw fail("encrypted packet required");
          await handle.send({ type: "packet", payload: packet.payload });
        })
        .catch(() => socket.close(1008, "invalid message"))
        .finally(() => {
          pending--;
        });
    });
    socket.on("close", () => {
      closed = true;
      clearTimeout(authTimer);
      clearInterval(heartbeat);
      void sequence.then(() => handle?.leave()).catch(() => {});
    });
  });
}
