import { describe, it, expect, vi } from "vitest";
import {
  ForgeClient,
  forgeRepository,
  forgeState,
  forgeWriteLabel,
  forgeWriteStatus,
  forgeTokenUrl,
} from "../../../plugins/git-workspace/src/forge";

describe("forge repository and request boundary", () => {
  it("supports Gitee and explicit internal hosts without leaking credentials to another instance", async () => {
    expect(forgeRepository("https://gitee.com/acme/app.git", "gitee")).toBe(
      "https://gitee.com/acme/app",
    );
    expect(
      forgeRepository(
        "https://git.company.test:8443/group/sub/app",
        "gitlab",
        "git.company.test:8443",
      ),
    ).toBe("https://git.company.test:8443/group/sub/app");
    expect(() =>
      forgeRepository("https://git.company.test.evil.test/acme/app", "gitlab", "git.company.test"),
    ).toThrow();
    expect(forgeTokenUrl("github")).toBe("https://github.com/settings/tokens?type=beta");
    expect(forgeTokenUrl("gitee")).toBe("https://gitee.com/profile/personal_access_tokens");
    expect(forgeTokenUrl("gitlab", "https://git.company.test:8443/")).toBe(
      "https://git.company.test:8443/-/user_settings/personal_access_tokens",
    );
    expect(() => forgeTokenUrl("gitlab", "user:secret@evil.test")).toThrow();
    const invoke = vi.fn().mockResolvedValue({});
    const client = new ForgeClient(invoke as any);
    await client.connect("gitlab", "local-secret", "git.company.test");
    await client.status("gitlab", "git.other.test");
    expect(invoke.mock.calls[0][1]).toEqual({
      provider: "gitlab",
      rawHost: "git.company.test",
      token: "local-secret",
    });
    expect(invoke.mock.calls[1][1]).toEqual({ provider: "gitlab", rawHost: "git.other.test" });
  });
  it("keeps nested GitLab groups and rejects normalisation tricks and non-repository links", () => {
    expect(forgeRepository("https://gitlab.com/acme/nested/app.git/", "gitlab")).toBe(
      "https://gitlab.com/acme/nested/app",
    );
    for (const value of [
      "https://github.com/acme/app/pull/1",
      "https://github.com/acme/../app",
      "https://github.com/acme/%2e/app",
      "https://github.com:443/acme/app",
      "https://github.com/acme/app?x=y",
      "https://user:secret@github.com/acme/app",
      "https://github.com/acme/app#x",
      "https://gitlab.com/acme/app",
    ])
      expect(() => forgeRepository(value, "github")).toThrow();
  });
  it("separates ephemeral credentials from all read requests and preserves resource-specific pagination", async () => {
    const invoke = vi.fn().mockResolvedValue({});
    const client = new ForgeClient(invoke as any);
    await client.connect("github", "synthetic-secret");
    await client.status("gitlab");
    await client.requests("https://github.com/acme/app", "all", 2);
    await client.detail("https://github.com/acme/app", 7);
    await client.checks("https://github.com/acme/app", 7, 3);
    await client.comments("https://github.com/acme/app", 7, "inline", 4);
    await client.files("https://github.com/acme/app", 7, 5);
    await client.disconnect("github");
    expect(invoke.mock.calls[0]).toEqual([
      "forge_connect",
      { provider: "github", rawHost: "github.com", token: "synthetic-secret" },
    ]);
    expect(JSON.stringify(invoke.mock.calls.slice(1))).not.toContain("synthetic-secret");
    expect(invoke.mock.calls[5]).toEqual([
      "forge_pull_request_comments",
      {
        repositoryUrl: "https://github.com/acme/app",
        number: 7,
        kind: "inline",
        page: 4,
      },
    ]);
    expect(invoke.mock.calls[6][1].page).toBe(5);
  });
  it("translates native status values and gives an explicit unknown fallback", () => {
    expect(forgeState("CHANGES_REQUESTED")).toBe("请求修改");
    expect(forgeState("opened")).toBe("待处理");
    expect(forgeState("arbitrary-provider-value")).toBe("未知状态");
  });
  it("submits a fixed command identity and queries receipts without resending writes", async () => {
    const invoke = vi.fn().mockResolvedValue({});
    const client = new ForgeClient(invoke as any);
    const request = {
      commandId: "fixed-id",
      repositoryUrl: "https://github.com/acme/app",
      accountIdentity: "opaque-native-identity",
      action: { kind: "comment" as const, number: 7, body: "评论" },
    };
    await client.write(request);
    await client.history(request.repositoryUrl);
    await client.acknowledge(request.commandId);
    expect(invoke.mock.calls).toEqual([
      ["forge_write", { request }],
      ["forge_write_history", { repositoryUrl: request.repositoryUrl }],
      ["forge_write_acknowledge", { commandId: request.commandId }],
    ]);
    expect(forgeWriteStatus("uncertain")).toBe("待核对");
    expect(forgeWriteLabel("merge")).toBe("合并请求");
  });
});
