import { describe, expect, it } from "vitest";
import { roleDeviceBlockReason, roleDeviceTargets } from "../src/lib/role-device-policy";

const targets = [
  { deviceId: "a", enabled: true },
  { deviceId: "b", enabled: true },
  { deviceId: "unauthorized", enabled: false },
];

describe("role device scope and execution preference", () => {
  it("keeps legacy roles compatible and cannot grant access outside the session", () => {
    expect(roleDeviceTargets(targets).map((target) => target.deviceId)).toEqual(["a", "b"]);
    expect(
      roleDeviceTargets(targets, { preferredDeviceId: "unauthorized" }).map(
        (target) => target.deviceId,
      ),
    ).toEqual(["a", "b"]);
  });

  it("distinguishes an unconfigured scope from an explicit empty remote scope", () => {
    expect(roleDeviceBlockReason("a")).toBeUndefined();
    expect(roleDeviceTargets(targets, { allowedDeviceIds: [] })).toEqual([]);
    expect(
      roleDeviceTargets(targets, { allowedDeviceIds: ["b"] }).map((target) => target.deviceId),
    ).toEqual(["b"]);
  });

  it("intersects launch scope with current revocations without expanding the old execution", () => {
    const launched = { allowedDeviceIds: ["a"] };
    const changed = { execution: { allowedDeviceIds: ["b"] } };
    expect(roleDeviceBlockReason("a", launched, changed)).toContain("当前已不允许");
    expect(roleDeviceBlockReason("b", launched, changed)).toContain("该次执行固定");
    expect(roleDeviceTargets(targets, launched, changed)).toEqual([]);
  });

  it("orders explicit user choices before a soft preference without bypassing scope", () => {
    expect(
      roleDeviceTargets(targets, { preferredDeviceId: "b" }).map((target) => target.deviceId),
    ).toEqual(["b", "a"]);
    const explicit = roleDeviceTargets(targets, { preferredDeviceId: "b" }, undefined, ["a"]);
    expect(explicit.map((target) => target.deviceId)).toEqual(["a", "b"]);
    expect(explicit[0]).toMatchObject({ explicitlyRequested: true, preferred: false });
    expect(
      roleDeviceTargets(targets, { allowedDeviceIds: ["b"] }, undefined, ["a"]).map(
        (target) => target.deviceId,
      ),
    ).toEqual(["b"]);
  });

  it("explains local preference without hiding authorized remote choices and blocks new archived dispatch", () => {
    const local = roleDeviceTargets(targets, { preferredDeviceId: "local" });
    expect(local).toHaveLength(2);
    expect(local[0].rolePolicyNote).toContain("不会自动迁移");
    expect(roleDeviceTargets(targets, undefined, { archivedAt: 1 })).toEqual([]);
    expect(roleDeviceBlockReason("a", undefined, { archivedAt: 1 })).toContain(
      "已有执行仍可核对和取回",
    );
  });
});
