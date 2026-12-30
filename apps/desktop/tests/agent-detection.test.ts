import { describe, expect, it, vi } from "vitest";
import {
  agentDetectionKey,
  agentConnectionStatus,
  createAgentDetector,
  currentAgentDetections,
} from "../src/lib/agent-detection";
import { setLanguagePreference } from "../src/lib/i18n";
import type { Agent, Detection, Message, Session } from "../src/lib/types";

const codex: Agent = {
  id: "codex",
  name: "Codex",
  command: "codex",
  args: [],
  protocol: "codex",
  env: {},
  color: "#777",
  description: "",
};
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((done, fail) => {
    resolve = done;
    reject = fail;
  });
  return { promise, resolve, reject };
}
function fixture() {
  let agents = [codex];
  const probe = vi.fn<(agents: Agent[]) => Promise<Detection[]>>();
  const publish = vi.fn();
  const setDetecting = vi.fn();
  return {
    detector: createAgentDetector({ agents: () => agents, probe, publish, setDetecting }),
    probe,
    publish,
    setDetecting,
    configure: (next: Agent[]) => {
      agents = next;
    },
  };
}

describe("CLI discovery", () => {
  it("isolates the default, work and personal account detection identities", () => {
    const accounts = [
      codex,
      { ...codex, instanceId: "work" },
      { ...codex, instanceId: "personal" },
    ];
    expect(new Set(accounts.map(agentDetectionKey)).size).toBe(3);
    expect(
      currentAgentDetections([accounts[1]], [accounts[2]], [{ id: "codex", installed: true }]),
    ).toEqual([]);
  });
  it("shares a pending refresh and keeps detecting true until the result is published", async () => {
    const f = fixture();
    const pending = deferred<Detection[]>();
    f.probe.mockReturnValue(pending.promise);
    const first = f.detector.refresh();
    const second = f.detector.refresh();
    expect(first).toBe(second);
    await Promise.resolve();
    expect(f.probe).toHaveBeenCalledOnce();
    expect(f.setDetecting.mock.calls).toEqual([[true]]);
    pending.resolve([{ id: "codex", installed: true }]);
    await first;
    expect(f.publish).toHaveBeenCalledWith([{ id: "codex", installed: true }]);
    expect(f.setDetecting.mock.calls).toEqual([[true], [false]]);
  });

  it("rechecks the latest CLI configuration instead of publishing an old positive result", async () => {
    const f = fixture();
    const old = deferred<Detection[]>();
    const latest = deferred<Detection[]>();
    f.probe.mockReturnValueOnce(old.promise).mockReturnValueOnce(latest.promise);
    const refresh = f.detector.refresh();
    await Promise.resolve();
    f.configure([{ ...codex, command: "/new/codex" }]);
    old.resolve([{ id: "codex", installed: true, path: "/old/codex" }]);
    await vi.waitFor(() => expect(f.probe).toHaveBeenCalledTimes(2));
    expect(f.publish).not.toHaveBeenCalled();
    expect(f.detector.refresh()).toBe(refresh);
    expect(f.setDetecting.mock.calls).toEqual([[true]]);
    latest.resolve([{ id: "codex", installed: false }]);
    await refresh;
    expect(f.publish.mock.calls).toEqual([[[{ id: "codex", installed: false }]]]);
    expect(f.probe.mock.calls[1][0][0].command).toBe("/new/codex");
  });

  it.each([false, true])(
    "discards a pre-install probe (rejected: %s) without changing the CLI command",
    async (reject) => {
      const f = fixture();
      const old = deferred<Detection[]>();
      const ready = { id: "codex", installed: true, path: "D:/bin/codex.exe" };
      f.probe.mockReturnValueOnce(old.promise).mockResolvedValueOnce([ready]);
      const pending = f.detector.refresh();
      await Promise.resolve();
      f.detector.invalidate();
      f.detector.invalidate();
      expect(f.detector.refresh()).toBe(pending);
      if (reject) old.reject(Error("old executable is gone"));
      else old.resolve([{ id: "codex", installed: false }]);
      await pending;
      expect(f.probe).toHaveBeenCalledTimes(2);
      expect(f.publish.mock.calls).toEqual([[[ready]]]);
      expect(f.setDetecting.mock.calls).toEqual([[true], [false]]);
    },
  );

  it("does not undo a newer account check when an older scan finishes", async () => {
    const f = fixture();
    const old = deferred<Detection[]>();
    const ready = { id: "codex", installed: true, readiness: "ready" as const };
    f.probe.mockReturnValueOnce(old.promise).mockResolvedValueOnce([ready]);
    const pending = f.detector.refresh();
    await Promise.resolve();
    f.detector.invalidate();
    old.resolve([{ id: "codex", installed: true, readiness: "login_required" }]);
    await pending;
    expect(f.publish.mock.calls).toEqual([[[ready]]]);
  });

  it("preserves successful results on IPC failure and lets a later refresh recover", async () => {
    const f = fixture();
    f.probe.mockRejectedValueOnce(Error("IPC unavailable"));
    await expect(f.detector.refresh()).rejects.toThrow("IPC unavailable");
    expect(f.publish).not.toHaveBeenCalled();
    f.probe.mockResolvedValueOnce([{ id: "codex", installed: true }]);
    await f.detector.refresh();
    expect(f.publish).toHaveBeenCalledWith([{ id: "codex", installed: true }]);
    expect(f.setDetecting.mock.calls).toEqual([[true], [false], [true], [false]]);
  });

  it("invalidates only results whose executable, arguments, protocol or environment changed", () => {
    const other = { ...codex, id: "other" };
    const detections = [
      { id: "codex", installed: true },
      { id: "other", installed: false },
    ];
    for (const change of [
      { command: "/new/codex" },
      { args: ["--acp"] },
      { protocol: "acp" },
      { env: { PATH: "/new" } },
    ]) {
      expect(
        currentAgentDetections([codex, other], [{ ...codex, ...change }, other], detections),
      ).toEqual([detections[1]]);
    }
    expect(
      currentAgentDetections([codex, other], [{ ...codex, name: "Renamed" }], detections),
    ).toEqual([detections[0]]);
    const configured = { ...codex, env: { FIRST: "1", SECOND: "2" } };
    expect(
      currentAgentDetections(
        [configured],
        [{ ...codex, env: { SECOND: "2", FIRST: "1" } }],
        detections,
      ),
    ).toEqual([detections[0]]);
  });
});

describe("connection status after a native conversation", () => {
  const detection: Detection = {
    id: "cline",
    installed: true,
    readiness: "unknown",
    detail: "首次对话将验证模型访问。",
  };
  function history(patch: Partial<Message> = {}): Session[] {
    return [
      {
        id: "history",
        name: "Native conversation",
        workspaceId: "",
        agentId: "cline",
        profileId: "",
        mode: "single",
        roleIds: [],
        nativeIds: {},
        created: 1,
        status: "completed",
        messages: [
          {
            id: "reply",
            role: "assistant",
            name: "Cline",
            agentId: "cline",
            runId: "native-run",
            nativeKey: "cline//",
            profileId: "",
            blocks: [{ id: "answer", type: "text", text: "Native answer" }],
            status: "completed",
            time: 1,
            finishedAt: 2,
            ...patch,
          },
        ],
      },
    ];
  }

  it("uses saved successful conversations after refresh and restart without changing native auth results", () => {
    const sessions = JSON.parse(JSON.stringify(history())) as Session[];
    for (const result of [{ ...detection }, { ...detection, version: "updated" }]) {
      expect(agentConnectionStatus("cline", result, sessions)).toMatchObject({
        state: "verified",
        detail: expect.stringContaining("成功完成对话"),
      });
      expect(result.readiness).toBe("unknown");
    }
  });

  it.each([
    { status: "thinking" },
    { status: "cancelled" },
    { status: "error" },
    { blocks: [] },
    { runId: undefined },
    { nativeKey: undefined },
    { role: "user" },
    { agentId: "kimi" },
    { profileId: "custom-api", nativeKey: "cline/custom-api/" },
    { providerInstanceId: "other-account", nativeKey: "cline/instance:other-account//" },
    { sendError: "Connection closed" },
    { segmentClosed: true },
  ] satisfies Partial<Message>[])(
    "does not verify from an unrelated or unsuccessful record %j",
    (patch) => {
      expect(agentConnectionStatus("cline", detection, history(patch))).toEqual({
        state: "unknown",
        detail: detection.detail,
      });
    },
  );

  it.each(["login_required", "unavailable", "ready"] as const)(
    "preserves a current %s result over previous success",
    (readiness) => {
      const current = { ...detection, readiness, detail: "Current native result" };
      expect(agentConnectionStatus("cline", current, history())).toEqual({
        state: readiness,
        detail: current.detail,
      });
    },
  );

  it("does not turn a missing installation into a usable connection", () => {
    expect(
      agentConnectionStatus("cline", { ...detection, installed: false }, history()).state,
    ).toBe("unknown");
  });

  it("uses durable visible-progress evidence without decompressing archived message bodies", () => {
    const sessions = history({ agentVisibleProgressAt: 2 });
    Object.defineProperty(sessions[0].messages[0], "blocks", {
      get() {
        throw Error("Archived body must remain deferred");
      },
    });
    expect(agentConnectionStatus("cline", detection, sessions).state).toBe("verified");
  });

  it("keeps an untested connection pending", () => {
    expect(agentConnectionStatus("cline", detection, [])).toEqual({
      state: "unknown",
      detail: detection.detail,
    });
  });

  it("explains successful native conversations in English", async () => {
    vi.stubGlobal("localStorage", { setItem() {} });
    await setLanguagePreference("en");
    try {
      expect(agentConnectionStatus("cline", detection, history()).detail).toBe(
        "A conversation completed successfully in Lumo. The native client manages account and model settings.",
      );
    } finally {
      await setLanguagePreference("system");
      vi.unstubAllGlobals();
    }
  });
});
