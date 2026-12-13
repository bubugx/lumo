import { expect, test, vi } from "vitest";
import { encode64, decryptPacket, encryptPacket, pairingLink } from "@lumo/protocol";
import { DeviceChannel, emptySnapshot, type DeviceSocket } from "@lumo/protocol/device-channel";

test("a responsive relay cannot mask an unresponsive desktop", async () => {
  vi.useFakeTimers();
  const server = "http://127.0.0.1:4545";
  const room = "aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa";
  const key = encode64(new Uint8Array(32));
  const randomBytes = (length: number) => crypto.getRandomValues(new Uint8Array(length));
  const sockets: DeviceSocket[] = [];
  const methods: string[] = [];
  const channel = new DeviceChannel(
    {
      randomBytes,
      uuid: () => crypto.randomUUID(),
      name: "Phone",
      storage: { getItem: async () => null, setItem: async () => {}, removeItem: async () => {} },
      createSocket() {
        const socket: DeviceSocket = {
          readyState: 1,
          onopen: null,
          onmessage: null,
          onerror: null,
          onclose: null,
          send(raw) {
            const data = JSON.parse(raw);
            if (data.type === "ping") deliver(socket, { type: "pong" });
            if (data.type === "packet") {
              const body = decryptPacket(key, room, data.payload) as { method?: string };
              if (body.method) methods.push(body.method);
            }
          },
          close: vi.fn(),
        };
        sockets.push(socket);
        return socket;
      },
    },
    false,
  );
  function deliver(socket: DeviceSocket, value: object) {
    socket.onmessage?.({ data: JSON.stringify(value) } as MessageEvent);
  }
  try {
    const link = pairingLink(server, room, "a".repeat(32), key);
    await channel.connect(link);
    const [socket] = sockets;
    socket.onopen?.({} as Event);
    deliver(socket, {
      type: "packet",
      payload: encryptPacket(
        key,
        room,
        {
          type: "snapshot",
          result: { ...emptySnapshot, capabilities: ["desktop_ping"] },
        },
        randomBytes,
      ),
    });
    expect(channel.state.status).toBe("connected");
    const pending = channel.request("send_message", { text: "保留的草稿" });
    const rejected = expect(pending).rejects.toThrow("重连");
    await vi.advanceTimersByTimeAsync(28_000);
    await rejected;
    expect(methods).toEqual(["send_message", "desktop_ping"]);
    expect(socket.close).toHaveBeenCalledOnce();
    expect(channel.state.status).toBe("offline");
    // The first reconnect waits 750ms plus up to 300ms of jitter.
    await vi.advanceTimersByTimeAsync(1_050);
    expect(sockets).toHaveLength(2);
    expect(channel.state.status).toBe("connecting");
  } finally {
    await channel.forget();
    vi.useRealTimers();
  }
});
