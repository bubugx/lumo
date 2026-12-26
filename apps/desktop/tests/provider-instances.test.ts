import { describe, it, expect } from "vitest";
import {
  accountKey,
  instanceAgent,
  validInstances,
  invalidateInstanceSessions,
} from "../src/lib/provider-instances";
import { AGENTS } from "../src/lib/hub-defaults";
import { recordUsage } from "../src/lib/agent-usage";
describe("provider account identity", () => {
  const codex = AGENTS.find((a) => a.id === "codex")!;
  const first = {
    id: "f8e038db-4859-42fd-a92a-f32ba7cf8932",
    agentId: "codex",
    name: "工作账号",
    createdAt: 1,
  };
  const second = {
    ...first,
    id: "a31f8cb1-dca6-4815-9d59-3cf5d1f9d86b",
    name: "私人账号",
  };
  it("resolves referenced instances without changing the provider or falling back to a different account", () => {
    expect(instanceAgent(codex, [first], first.id)).toMatchObject({
      id: "codex",
      instanceId: first.id,
    });
    expect(
      instanceAgent({ ...codex, instanceId: first.id }, [], undefined).instanceId,
    ).toBeUndefined();
    expect(() => instanceAgent(codex, [], first.id)).toThrow("重新选择账号");
    expect(() => instanceAgent(codex, [{ ...first, agentId: "claude" }], first.id)).toThrow();
    expect(
      validInstances({
        agents: AGENTS,
        providerInstances: [
          first,
          first,
          { ...first, id: "../escape" },
          { ...second, agentId: "cursor" },
        ],
      }),
    ).toEqual([first]);
  });
  it("keeps native session, quota and usage identities separate even when CLIs return the same thread ID", () => {
    expect(accountKey("codex")).toBe("codex");
    expect(accountKey("codex", first.id)).not.toBe(accountKey("codex", second.id));
    const sample = {
      scope: "thread",
      scopeId: "same-thread",
      totalTokens: 10,
      source: "codex",
    };
    let ledger = recordUsage({}, "codex", "", sample, 1);
    ledger = recordUsage(ledger, "codex", "", sample, 2, first.id);
    ledger = recordUsage(ledger, "codex", "", { ...sample, totalTokens: 20 }, 3, second.id);
    ledger = recordUsage(ledger, "codex", "", sample, 4, first.id);
    expect(Object.values(ledger)).toHaveLength(3);
    expect(Object.values(ledger).find((r) => r.providerInstanceId === second.id)?.totalTokens).toBe(
      20,
    );
  });
  it("invalidates only the reauthenticated instance and preserves other accounts' restore identities", () => {
    const session = {
      id: "s",
      agentId: "codex",
      providerInstanceId: first.id,
      nativeModel: "old-model",
      nativeIds: {
        "codex//": "default",
        [accountKey("codex", first.id) + "//"]: "work",
        [accountKey("codex", second.id) + "//"]: "private",
        [`/role-history-v1/${accountKey("codex", first.id)}//reviewer`]: "work-role-history",
        [`/role-history-v1/${accountKey("codex", second.id)}//reviewer`]: "private-role-history",
      },
    } as any;
    const [next] = invalidateInstanceSessions([session], "codex", first.id);
    expect(next.nativeIds).toEqual({
      "codex//": "default",
      [accountKey("codex", second.id) + "//"]: "private",
      [`/role-history-v1/${accountKey("codex", second.id)}//reviewer`]: "private-role-history",
    });
    expect(next.nativeModel).toBeUndefined();
  });
  it("invalidates default native threads after reauthentication while preserving named accounts and custom models", () => {
    const session = {
      agentId: "codex",
      profileId: "",
      nativeModel: "old-model",
      nativeIds: {
        "codex//": "default",
        "codex/custom/": "custom-model",
        [accountKey("codex", first.id) + "//"]: "work",
        "claude//": "other-agent",
        "/role-history-v1/codex//": "default-role-history",
        "/role-history-v1/codex/custom/": "custom-model-role-history",
      },
    } as any;
    const [next] = invalidateInstanceSessions([session], "codex");
    expect(next.nativeModel).toBeUndefined();
    expect(next.nativeIds).toEqual({
      "codex/custom/": "custom-model",
      [accountKey("codex", first.id) + "//"]: "work",
      "claude//": "other-agent",
      "/role-history-v1/codex/custom/": "custom-model-role-history",
    });
  });
});
