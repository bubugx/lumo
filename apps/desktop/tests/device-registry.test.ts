import { expect, test, vi } from "vitest";
import { pairingLink, encode64 } from "@lumo/protocol";
import { DeviceRegistry } from "@lumo/protocol/device-registry";
import { emptySnapshot } from "@lumo/protocol/device-channel";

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
