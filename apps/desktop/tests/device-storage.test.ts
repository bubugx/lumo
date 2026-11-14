import { beforeEach, expect, test, vi } from "vitest";
const mock = vi.hoisted(() => ({ call: vi.fn() }));
vi.mock("../src/lib/bridge", () => ({ call: mock.call }));
import { coordinationStorage } from "../src/lib/device-storage";
const data = new Map<string, string>();
beforeEach(() => {
  data.clear();
  mock.call.mockReset();
  mock.call.mockImplementation(async (_command, args) => {
    if (args.action === "read") return data.get(args.key) ?? null;
    if (args.action === "write") {
      expect(Buffer.byteLength(args.value)).toBeLessThan(1024 * 1024);
      data.set(args.key, args.value);
    } else data.delete(args.key);
  });
});
test("large unicode results round trip through the private vault and old chunks are removed after commit", async () => {
  const value = JSON.stringify([{ result: "设计😀输出".repeat(100000) }]);
  await coordinationStorage.write(value);
  expect(await coordinationStorage.read()).toBe(value);
  expect(JSON.parse(data.get("coordination")!).parts.length).toBeGreaterThan(1);
  const previous = [...data.keys()].filter((key) => key !== "coordination");
  await coordinationStorage.write("[]");
  expect(await coordinationStorage.read()).toBe("[]");
  expect(previous.some((key) => data.has(key))).toBe(false);
});
test("interrupted chunk writes and failed manifest commits leave the old generation readable", async () => {
  await coordinationStorage.write('[{"title":"旧记录"}]');
  const previous = data.get("coordination");
  const original = mock.call.getMockImplementation()!;
  let writes = 0;
  mock.call.mockImplementation(async (command, args) => {
    if (args.action === "write" && ++writes === 2) throw Error("disk full");
    return original(command, args);
  });
  await expect(coordinationStorage.write("新".repeat(300000))).rejects.toThrow(
    "disk full",
  );
  expect(data.get("coordination")).toBe(previous);
  expect(await coordinationStorage.read()).toBe('[{"title":"旧记录"}]');
  expect(data.size).toBe(2);
  mock.call.mockImplementation(async (command, args) => {
    if (args.action === "write" && args.key === "coordination")
      throw Error("commit failed");
    return original(command, args);
  });
  await expect(coordinationStorage.write("新记录")).rejects.toThrow(
    "commit failed",
  );
  expect(await coordinationStorage.read()).toBe('[{"title":"旧记录"}]');
  expect(data.size).toBe(2);
});
test("legacy records migrate only after a valid read; missing chunks or foreign keys are never silently replaced", async () => {
  data.set("coordination", "[]");
  expect(await coordinationStorage.read()).toBe("[]");
  data.set(
    "coordination",
    JSON.stringify({ version: 1, parts: ["link.private-device"] }),
  );
  await expect(coordinationStorage.read()).rejects.toThrow("索引无效");
  await expect(coordinationStorage.write("[]")).rejects.toThrow("索引无效");
  data.set(
    "coordination",
    JSON.stringify({
      version: 1,
      parts: ["coordination-part.00000000-0000-4000-8000-000000000000.0"],
    }),
  );
  await expect(coordinationStorage.read()).rejects.toThrow("不完整");
});
