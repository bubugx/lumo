import { expect, test, vi } from "vitest";
import { pairingLink, parsePairingLink, encode64 } from "@lumo/protocol";
import { DeviceRegistry } from "@lumo/protocol/device-registry";
import { emptySnapshot } from "@lumo/protocol/device-channel";
import { DeviceChannel } from "@lumo/protocol/device-channel";
import type { Snapshot, MobileSession } from "@lumo/protocol/remote-types";

test("a manual disconnect preserves the pairing and blocks automatic restoration until reconnection", async () => {
  const id = "saved-device-0001";
  const link = pairingLink(
    "https://relay.example.com",
    "room".repeat(8),
    "token".repeat(8),
    encode64(new Uint8Array(32)),
  );
  let saved = JSON.stringify({ activeDeviceId: id, devices: [{ id, name: "工作电脑" }] });
  const repository = {
    readRegistry: async () => saved,
    writeRegistry: async (value: string) => {
      saved = value;
    },
    readLink: async () => link,
    writeLink: vi.fn(async () => {}),
    removeLink: vi.fn(async () => {}),
    readLegacy: async () => null,
    removeLegacy: async () => {},
  };
  const client = {
    state: { status: "offline", snapshot: emptySnapshot, error: "" },
    subscribe: vi.fn(),
    connect: vi.fn(async () => {}),
    disconnect: vi.fn(),
  };
  const registry = new DeviceRegistry(
    repository,
    () => client as any,
    () => id,
  );
  await registry.restore();
  expect(client.connect).toHaveBeenCalledExactlyOnceWith(link);
  await registry.disconnect();
  expect(client.disconnect).toHaveBeenCalledOnce();
  expect(JSON.parse(saved).devices[0].paused).toBe(true);
  expect(repository.removeLink).not.toHaveBeenCalled();

  client.connect.mockClear();
  const restarted = new DeviceRegistry(
    repository,
    () => client as any,
    () => id,
  );
  await restarted.restore();
  await restarted.switchDevice(id);
  expect(client.connect).not.toHaveBeenCalled();
  await restarted.connect();
  expect(client.connect).toHaveBeenCalledExactlyOnceWith(link);
  expect(JSON.parse(saved).devices[0].paused).toBeUndefined();
});

async function pairedControllers(revokePairing?: () => Promise<void>) {
  const ids = ["controller-first", "controller-second"];
  const links = new Map(
    ids.map((id) => [
      id,
      pairingLink(
        "https://relay.example.com",
        id.repeat(2),
        "token".repeat(8),
        encode64(new Uint8Array(32)),
      ),
    ]),
  );
  let saved = JSON.stringify({
    activeDeviceId: ids[0],
    devices: ids.map((id) => ({ id, name: id, authorized: true })),
  });
  const registry = new DeviceRegistry(
    {
      revokePairing,
      readRegistry: async () => saved,
      writeRegistry: async (value) => {
        saved = value;
      },
      readLink: async (id) => links.get(id) ?? null,
      removeLink: async (id) => {
        links.delete(id);
      },
      writeLink: async () => {},
      readLegacy: async () => null,
      removeLegacy: async () => {},
    },
    () =>
      new DeviceChannel(
        {
          name: "QA",
          randomBytes: (n) => new Uint8Array(n),
          uuid: () => crypto.randomUUID(),
          storage: {
            getItem: async () => null,
            setItem: async () => {},
            removeItem: async () => {},
          },
        },
        false,
      ),
    () => "unused-device",
  );
  registry.setActive(false);
  await registry.restore();
  for (const id of ids) {
    await registry.switchDevice(id);
    registry.update({ status: "connected", pairing: parsePairingLink(links.get(id)!) });
  }
  return { registry, links, read: () => JSON.parse(saved), id: ids[1], other: ids[0] };
}

test.each(["desktop", "web"])(
  "permanent unpair on %s pauses immediately and keeps the link until the relay confirms a retry",
  async (platform) => {
    const outcome = Promise.withResolvers<void>();
    const revoke = vi.fn().mockReturnValueOnce(outcome.promise).mockResolvedValue(undefined);
    const request = vi.fn().mockReturnValueOnce(outcome.promise).mockResolvedValue({ ok: true });
    vi.stubGlobal("fetch", request);
    try {
      const { registry, links, read, id, other } = await pairedControllers(
        platform === "desktop" ? revoke : undefined,
      );
      const pairing = parsePairingLink(links.get(id)!);
      const pending = registry.revokeDevice(id);
      expect(registry.snapshotFor(id)?.status).toBe("offline");
      await vi.waitFor(() =>
        expect(platform === "desktop" ? revoke : request).toHaveBeenCalledOnce(),
      );
      expect(read().devices.find((device) => device.id === id).paused).toBe(true);
      outcome.reject(Error("offline"));
      await expect(pending).rejects.toThrow("中继未确认永久解除");
      expect(registry.state.devices).toContainEqual(
        expect.objectContaining({ id, status: "offline", paused: true }),
      );
      expect(links.has(id)).toBe(true);
      await registry.revokeDevice(id);
      if (platform === "desktop") {
        expect(request).not.toHaveBeenCalled();
        expect(revoke).toHaveBeenLastCalledWith(pairing);
      } else {
        expect(request).toHaveBeenLastCalledWith(
          pairing.server + "/v1/pairings/" + pairing.room,
          expect.objectContaining({
            method: "DELETE",
            headers: { Authorization: "Bearer " + pairing.token },
            redirect: "error",
          }),
        );
      }
      expect(registry.snapshotFor(id)).toBeUndefined();
      expect([...links.keys()]).toEqual([other]);
      expect(read().devices.map((device) => device.id)).toEqual([other]);
      expect(registry.state).toMatchObject({ activeDeviceId: other, status: "connected" });
    } finally {
      vi.unstubAllGlobals();
    }
  },
);

test("removing only the local pairing never requests permanent unpair", async () => {
  const revoke = vi.fn(async () => {});
  const { registry, links, read, id, other } = await pairedControllers(revoke);
  await registry.removeDevice(id);
  expect(revoke).not.toHaveBeenCalled();
  expect([...links.keys()]).toEqual([other]);
  expect(read().devices.map((device) => device.id)).toEqual([other]);
  expect(registry.state).toMatchObject({ activeDeviceId: other, status: "connected" });
});

test("failed private registry reads prevent adding a device or overwriting pairings, and can be retried", async () => {
  const link = pairingLink(
    "https://relay.example.com",
    "room".repeat(8),
    "token".repeat(8),
    encode64(new Uint8Array(32)),
  );
  const repository = {
    readRegistry: vi.fn().mockRejectedValueOnce(Error("vault locked")).mockResolvedValue(null),
    writeRegistry: vi.fn(async () => {}),
    readLink: vi.fn(async () => null),
    writeLink: vi.fn(async () => {}),
    removeLink: vi.fn(async () => {}),
    readLegacy: vi.fn(async () => null),
    removeLegacy: vi.fn(async () => {}),
  };
  const client = {
    state: { status: "offline", snapshot: emptySnapshot, error: "" },
    subscribe: vi.fn(),
    connect: vi.fn(async () => {}),
    setActive: vi.fn(),
  };
  const create = vi.fn(() => client as any);
  const registry = new DeviceRegistry(repository, create, () => "new-device-0001");
  await expect(registry.connect(link)).rejects.toThrow("无法读取设备列表");
  expect(repository.writeRegistry).not.toHaveBeenCalled();
  expect(repository.writeLink).not.toHaveBeenCalled();
  expect(create).not.toHaveBeenCalled();
  await registry.connect(link);
  expect(repository.readRegistry).toHaveBeenCalledTimes(2);
  expect(registry.state.devices).toHaveLength(1);
  expect(registry.state.error).toBe("");
  expect(client.connect).toHaveBeenCalledExactlyOnceWith(link);
});

test("a partial restore can retry without duplicating the first device or writing incomplete metadata", async () => {
  const link = (room: string) =>
    pairingLink(
      "https://relay.example.com",
      room.repeat(20),
      "token".repeat(8),
      encode64(new Uint8Array(32)),
    );
  const repository = {
    readRegistry: vi.fn(async () =>
      JSON.stringify({
        devices: [
          { id: "device-first-0001", name: "工作电脑" },
          { id: "device-second-0002", name: "家用电脑" },
        ],
      }),
    ),
    readLink: vi
      .fn()
      .mockResolvedValueOnce(link("a"))
      .mockRejectedValueOnce(Error("temporary vault error"))
      .mockResolvedValue(link("b")),
    writeRegistry: vi.fn(async () => {}),
    writeLink: vi.fn(async () => {}),
    removeLink: vi.fn(async () => {}),
    readLegacy: vi.fn(async () => null),
    removeLegacy: vi.fn(async () => {}),
  };
  const create = vi.fn(
    () =>
      ({
        state: { status: "offline", snapshot: emptySnapshot, error: "" },
        subscribe: vi.fn(),
        connect: vi.fn(async () => {}),
      }) as any,
  );
  const registry = new DeviceRegistry(repository, create, () => "unused-device-id");
  await expect(registry.restore()).rejects.toThrow("无法读取设备列表");
  expect(repository.writeRegistry).not.toHaveBeenCalled();
  await registry.restore();
  expect(create).toHaveBeenCalledTimes(2);
  expect(registry.state.devices?.map((device) => device.id)).toEqual([
    "device-first-0001",
    "device-second-0002",
  ]);
  expect(repository.writeRegistry).not.toHaveBeenCalled();
});

async function viewHarness() {
  const link = pairingLink(
    "https://relay.example.com",
    "room".repeat(8),
    "token".repeat(8),
    encode64(new Uint8Array(32)),
  );
  const repository = {
    readRegistry: async () =>
      JSON.stringify({ devices: [{ id: "view-device-0001", name: "电脑", authorized: true }] }),
    readLink: async () => link,
    readLegacy: async () => null,
    writeRegistry: async () => {},
    writeLink: async () => {},
    removeLink: async () => {},
    removeLegacy: async () => {},
  };
  const client = new DeviceChannel({
    name: "QA",
    randomBytes: (n) => new Uint8Array(n),
    uuid: () => crypto.randomUUID(),
    storage: { getItem: async () => null, setItem: async () => {}, removeItem: async () => {} },
  });
  const registry = new DeviceRegistry(
    repository,
    () => client,
    () => "unused-device",
  );
  registry.setActive(false);
  await registry.restore();
  client.update({ status: "connected", authorization: "authorized" });
  return { registry, client, id: "view-device-0001" };
}
const cachedSession = (id: string): MobileSession => ({
  id,
  name: id,
  agentId: "codex",
  workspaceId: "",
  created: 1,
  mode: "single",
  status: "completed",
  detailVersion: `epoch:${id === "a" ? 1 : 2}`,
  messageView: "full",
  messages: [],
});
const cachedSnapshot = (...ids: string[]): Snapshot => ({
  ...emptySnapshot,
  capabilities: ["session_cache"],
  selectedSessionId: ids[0],
  sessions: ids.map(cachedSession),
});

test("approval access keeps the pairing name but removes cached collaboration controls until an upgrade", async () => {
  const { client, registry } = await viewHarness();
  const device = { id: "computer", name: "Studio" };
  const availability = { settings: { wakeBridge: true }, checkedAt: 1 } as const;
  const full = { ...cachedSnapshot("a"), device };
  client.update({ snapshot: full, availability: availability as typeof client.state.availability });
  expect(registry.state.devices?.[0].computerId).toBe(device.id);
  client.update({
    snapshot: { ...emptySnapshot, device, capabilities: ["approval_only_v1"] },
    availability: undefined,
  });
  expect(registry.state.devices?.[0]).toMatchObject({ name: device.name, authorized: true });
  expect(registry.state.devices?.[0].computerId).toBeUndefined();
  expect(registry.state.availability).toBeUndefined();
  client.update({ snapshot: full });
  expect(registry.state.devices?.[0].computerId).toBe(device.id);
});

test("duplicate switch reads share a request, and a cached view uses its detailed source revision", async () => {
  const h = await viewHarness();
  h.client.update({ snapshot: cachedSnapshot("a") });
  let finish!: (value: any) => void;
  const read = vi.spyOn(h.client, "request").mockImplementation(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  const first = h.registry.viewSession(h.id, "a"),
    second = h.registry.viewSession(h.id, "a");
  expect(first).toBe(second);
  expect(read).toHaveBeenCalledExactlyOnceWith("view_session", {
    sessionId: "a",
    version: "epoch:1",
  });
  finish({ sessionId: "a", version: "epoch:1", unchanged: true });
  await first;
  expect(h.client.state.snapshot.sessions[0].historyVersion).toBe("epoch:1");
});

test("out-of-order switch responses cannot replace the latest selected conversation", async () => {
  const h = await viewHarness();
  h.client.update({ snapshot: { ...emptySnapshot, capabilities: ["session_cache"] } });
  const replies: ((value: unknown) => void)[] = [];
  vi.spyOn(h.client, "request").mockImplementation(
    () =>
      new Promise((resolve) => {
        replies.push(resolve);
      }),
  );
  const a = h.registry.viewSession(h.id, "a"),
    b = h.registry.viewSession(h.id, "b");
  replies[1]({
    sessionId: "b",
    version: "epoch:2",
    unchanged: false,
    snapshot: cachedSnapshot("b", "a"),
  });
  await b;
  replies[0]({
    sessionId: "a",
    version: "epoch:1",
    unchanged: false,
    snapshot: cachedSnapshot("a", "b"),
  });
  await a;
  expect(h.client.state.snapshot.selectedSessionId).toBe("b");
});

test("revoking authorization while a switch is pending prevents cached transcript revival", async () => {
  const h = await viewHarness();
  h.client.update({ snapshot: cachedSnapshot("a") });
  let finish!: (value: any) => void;
  vi.spyOn(h.client, "request").mockImplementation(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  const pending = h.registry.viewSession(h.id, "a");
  h.client.update({ authorization: "revoked", snapshot: emptySnapshot });
  finish({ sessionId: "a", version: "epoch:1", unchanged: false, snapshot: cachedSnapshot("a") });
  await pending;
  expect(h.client.state.snapshot).toBe(emptySnapshot);
});

test("legacy hosts still load a snapshot and an explicit refresh bypasses the conditional cache", async () => {
  const h = await viewHarness();
  const read = vi.spyOn(h.client, "request").mockResolvedValue(cachedSnapshot("a"));
  await h.registry.viewSession(h.id, "a");
  expect(read).toHaveBeenCalledWith("snapshot", { sessionId: "a" });
  read.mockResolvedValue({
    sessionId: "a",
    version: "epoch:1",
    unchanged: false,
    snapshot: cachedSnapshot("a"),
  });
  expect(await h.registry.viewSession(h.id, "a", true)).toBe(true);
  expect(read).toHaveBeenLastCalledWith("view_session", { sessionId: "a" });
});

test("an unchanged receipt arriving after a newer preview cannot mark stale content as fresh", async () => {
  const h = await viewHarness();
  h.client.update({ snapshot: cachedSnapshot("a") });
  let finish!: (value: any) => void;
  const read = vi.spyOn(h.client, "request").mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  const pending = h.registry.viewSession(h.id, "a");
  const changed = cachedSnapshot("a");
  changed.sessions[0] = {
    ...changed.sessions[0],
    detailVersion: "epoch:9",
    messageView: "preview",
  };
  h.client.update({ snapshot: changed });
  const full = cachedSnapshot("a");
  full.sessions[0].detailVersion = "epoch:9";
  read.mockResolvedValueOnce({
    sessionId: "a",
    version: "epoch:9",
    unchanged: false,
    snapshot: full,
  });
  finish({ sessionId: "a", version: "epoch:1", unchanged: true });
  await pending;
  expect(read).toHaveBeenCalledTimes(2);
  expect(read).toHaveBeenLastCalledWith("view_session", { sessionId: "a" });
  expect(h.client.state.snapshot.sessions[0].historyVersion).toBe("epoch:9");
});

test("an explicit refresh replaces only the target transcript after cached history develops a gap", async () => {
  const h = await viewHarness();
  const message = (id: string) => ({ id, role: "assistant", name: "Agent", text: id, time: 1 });
  const a: MobileSession = {
    ...cachedSession("a"),
    messageTotal: 4,
    messages: [message("first"), message("old-middle"), message("last")],
  };
  const b: MobileSession = {
    ...cachedSession("b"),
    messageTotal: 2,
    messages: [message("b-first"), message("b-last")],
  };
  h.client.update({ snapshot: { ...cachedSnapshot("a", "b"), sessions: [a, b] } });
  const updated: Snapshot = {
    ...cachedSnapshot("a", "b"),
    sessions: [
      { ...a, detailVersion: "epoch:3", messages: [message("inserted-middle"), message("last")] },
      { ...b, messageView: "preview", messages: [message("b-last")] },
    ],
  };
  const read = vi.spyOn(h.client, "request").mockResolvedValue({
    sessionId: "a",
    version: "epoch:3",
    unchanged: false,
    snapshot: updated,
  });
  await h.registry.viewSession(h.id, "a");
  expect(h.client.state.snapshot.sessions[0].messages.map((item) => item.id)).toEqual([
    "first",
    "old-middle",
    "inserted-middle",
    "last",
  ]);
  await h.registry.viewSession(h.id, "a", true);
  expect(read).toHaveBeenLastCalledWith("view_session", { sessionId: "a" });
  expect(h.client.state.snapshot.sessions[0].messages.map((item) => item.id)).toEqual([
    "inserted-middle",
    "last",
  ]);
  expect(h.client.state.snapshot.sessions[0].messageTotal).toBe(4);
  expect(h.client.state.snapshot.sessions[1].messages).toBe(b.messages);
});

test("a delayed explicit refresh cannot overwrite a newer broadcast or revive its approvals", async () => {
  const h = await viewHarness();
  h.client.update({ snapshot: cachedSnapshot("a") });
  let finish!: (value: unknown) => void;
  vi.spyOn(h.client, "request").mockImplementation(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  const pending = h.registry.viewSession(h.id, "a", true);
  const latest = {
    ...cachedSession("a"),
    detailVersion: "epoch:4",
    status: "completed",
    pendingApprovals: [],
  };
  h.client.update({ snapshot: { ...cachedSnapshot("a"), sessions: [latest] } });
  finish({
    sessionId: "a",
    version: "epoch:3",
    unchanged: false,
    snapshot: {
      ...cachedSnapshot("a"),
      sessions: [{ ...cachedSession("a"), detailVersion: "epoch:3", status: "approval" }],
    },
  });
  expect(await pending).toBe(false);
  expect(h.client.state.snapshot.sessions[0]).toMatchObject({
    detailVersion: "epoch:4",
    status: "completed",
    pendingApprovals: [],
  });
});

test("legacy unversioned refreshes preserve a live view received while the read was in flight", async () => {
  const h = await viewHarness();
  const initial = { ...cachedSession("a"), detailVersion: undefined };
  h.client.update({ snapshot: { ...emptySnapshot, sessions: [initial] } });
  let finish!: (value: unknown) => void;
  vi.spyOn(h.client, "request").mockImplementation(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  const pending = h.registry.viewSession(h.id, "a", true);
  h.client.update({
    snapshot: { ...emptySnapshot, sessions: [{ ...initial, name: "live name" }] },
  });
  finish({ ...emptySnapshot, sessions: [{ ...initial, name: "old refresh" }] });
  expect(await pending).toBe(false);
  expect(h.client.state.snapshot.sessions[0].name).toBe("live name");
});

test("a restored connection cannot reuse the previous connection's rejected view promise", async () => {
  const h = await viewHarness();
  h.client.update({ snapshot: cachedSnapshot("a"), connectionEpoch: 10 });
  let failOld!: (error: Error) => void;
  let finishCurrent!: (value: any) => void;
  const request = vi
    .spyOn(h.client, "request")
    .mockImplementationOnce(
      () =>
        new Promise((_resolve, reject) => {
          failOld = reject;
        }),
    )
    .mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finishCurrent = resolve;
        }),
    );
  const old = h.registry.viewSession(h.id, "a");
  const rejected = expect(old).rejects.toThrow("old socket closed");
  failOld(Error("old socket closed"));
  // Reconnection publishes synchronously, before the rejected view's finally
  // microtask has removed its in-flight entry.
  h.client.update({ status: "connected", connectionEpoch: 11 });
  const current = h.registry.viewSession(h.id, "a");
  expect(current).not.toBe(old);
  expect(request).toHaveBeenCalledTimes(2);
  await rejected;
  expect(h.registry.viewSession(h.id, "a")).toBe(current);
  finishCurrent({ sessionId: "a", version: "epoch:1", unchanged: true });
  await current;
  expect(h.client.state.snapshot.selectedSessionId).toBe("a");
});

test("a late view result cannot overwrite a snapshot from a newer connection epoch", async () => {
  const h = await viewHarness();
  h.client.update({ snapshot: cachedSnapshot("a"), connectionEpoch: 1 });
  let finish!: (value: any) => void;
  vi.spyOn(h.client, "request").mockImplementation(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  const old = h.registry.viewSession(h.id, "a");
  h.client.update({ snapshot: cachedSnapshot("b"), connectionEpoch: 2 });
  finish({ sessionId: "a", version: "epoch:1", snapshot: cachedSnapshot("a") });
  await old;
  expect(h.client.state.snapshot.selectedSessionId).toBe("b");
});

test.each(["resolve", "reject"])(
  "switching computers classifies a late %s as device_switched",
  async (outcome) => {
    const link = pairingLink(
      "https://relay.example.com",
      "room".repeat(8),
      "token".repeat(8),
      encode64(new Uint8Array(32)),
    );
    const clients: DeviceChannel[] = [];
    const registry = new DeviceRegistry(
      {
        readRegistry: async () =>
          JSON.stringify({
            devices: [
              { id: "switch-first-0001", name: "第一台" },
              { id: "switch-second-0002", name: "第二台" },
            ],
          }),
        readLink: async () => link,
        readLegacy: async () => null,
        writeRegistry: async () => {},
        writeLink: async () => {},
        removeLink: async () => {},
        removeLegacy: async () => {},
      },
      () => {
        const client = new DeviceChannel({
          name: "QA",
          randomBytes: (n) => new Uint8Array(n),
          uuid: () => crypto.randomUUID(),
          storage: {
            getItem: async () => null,
            setItem: async () => {},
            removeItem: async () => {},
          },
        });
        clients.push(client);
        return client;
      },
      () => "unused-id",
    );
    registry.setActive(false);
    await registry.restore();
    clients.forEach((client) => client.update({ status: "connected" }));
    let finish!: () => void;
    vi.spyOn(clients[0], "request").mockImplementation(
      () =>
        new Promise((resolve, reject) => {
          finish = () => (outcome === "resolve" ? resolve("old history") : reject(Error("closed")));
        }),
    );
    const old = registry.request("message_history");
    const rejection = expect(old).rejects.toMatchObject({ code: "device_switched" });
    await registry.switchDevice("switch-second-0002");
    finish();
    await rejection;
    expect(registry.state.activeDeviceId).toBe("switch-second-0002");
  },
);
