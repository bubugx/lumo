import { describe, expect, test, vi } from "vitest";
import type { Hub } from "../src/lib/hub-types";
import { PluginDispatcher, type PluginDispatcherDependencies } from "../src/lib/plugins/dispatcher";
import { usePluginArtifact } from "../src/lib/plugin-artifact";
import type { ToolJob } from "../src/lib/plugins/runtime-policy";
import { registerTaskArtifactPreview } from "../src/lib/task-artifact-preview";
import { pluginCompatibilityIssue } from "../src/lib/plugin-permissions";

function fixture(runtimeOnly = false, readOnly?: boolean, pluginId = "test.plugin") {
  let state = {
    plugins: [
      {
        id: pluginId,
        enabled: true,
        manifest: {
          permissions: ["storage", "design.read", "design.write", "session.read"],
        },
      },
    ],
    sessions: [{ id: "session", name: "测试会话" }],
    activeSession: "session",
    page: "plugin",
  } as unknown as Hub;
  let job: ToolJob | null =
    readOnly === undefined
      ? null
      : {
          sessionId: "session",
          commandId: "command",
          claim: "claim",
          request: {
            reference: "reference",
            scope: { projectId: "project" },
            tool: "tool",
            input: {},
            readOnly,
          },
        };
  const call = vi.fn(async () => null);
  const dependencies: PluginDispatcherDependencies = {
    getState: () => state,
    syncState: vi.fn(async () => {}),
    call: call as PluginDispatcherDependencies["call"],
    activeJob: () => job,
    completeJob: () => {
      job = null;
    },
    createChannel: () => ({ onmessage: () => {} }),
    postEvent: vi.fn(),
    emit: vi.fn(),
    storage: { getItem: () => null, removeItem: vi.fn() },
  };
  return {
    dispatcher: new PluginDispatcher(pluginId, runtimeOnly, dependencies),
    dependencies,
    call,
    state: () => state,
    setState: (next: Hub) => {
      state = next;
    },
  };
}

describe("plugin application service", () => {
  test("a sidebar badge is scoped to the caller and accepts an unread count or zero", async () => {
    const f = fixture();
    await expect(f.dispatcher.invoke("sidebar.setBadge", { count: 1 })).rejects.toThrow(
      "sidebar.badge",
    );
    f.state().plugins[0].manifest.permissions.push("sidebar.badge");
    await expect(f.dispatcher.invoke("sidebar.setBadge", { count: -1 })).rejects.toThrow("徽标");
    expect(f.call).not.toHaveBeenCalled();
    for (const count of [1, 24, 0]) {
      await f.dispatcher.invoke("sidebar.setBadge", { count, pluginId: "another.plugin" });
      expect(f.call).toHaveBeenLastCalledWith("plugin_sidebar_set_badge", {
        pluginId: "test.plugin",
        count,
      });
    }
  });

  test("native background processes require a separate opt-in and use the caller's identity", async () => {
    const f = fixture();
    await expect(f.dispatcher.invoke("process.start")).rejects.toThrow("process.background");
    f.state().plugins[0].manifest.permissions.push("process.background");
    await expect(f.dispatcher.invoke("process.start")).rejects.toThrow("后台进程");
    expect(f.call).not.toHaveBeenCalled();
    f.state().plugins[0].settings = { allowBackgroundProcess: true };
    await f.dispatcher.invoke("process.write", {
      text: "hello\n",
      pluginId: "other.plugin",
      command: "ignored",
    });
    expect(f.call).toHaveBeenCalledExactlyOnceWith("plugin_background_process", {
      pluginId: "test.plugin",
      request: { action: "write", text: "hello\n" },
    });
  });

  test("agent tool runtimes cannot control the native background process", async () => {
    const f = fixture(true, false);
    f.state().plugins[0].manifest.permissions.push("process.background");
    f.state().plugins[0].settings = { allowBackgroundProcess: true };
    await expect(f.dispatcher.invoke("process.start")).rejects.toThrow("交互");
    expect(f.call).not.toHaveBeenCalled();
  });

  test("a background process is bound to the host-selected session at launch", async () => {
    const f = fixture();
    f.state().plugins[0].manifest.permissions.push("process.background");
    f.state().plugins[0].settings = { allowBackgroundProcess: true };
    await f.dispatcher.invoke("process.start", { sessionId: "other-session" });
    expect(f.call).toHaveBeenLastCalledWith("plugin_background_process", {
      pluginId: "test.plugin",
      request: { action: "start", sessionId: "session" },
    });
    f.state().activeSession = "";
    await f.dispatcher.invoke("process.start");
    expect(f.call).toHaveBeenLastCalledWith("plugin_background_process", {
      pluginId: "test.plugin",
      request: { action: "start", sessionId: "" },
    });
  });

  test("old tool registrations surface an upgrade instruction", () => {
    expect(
      pluginCompatibilityIssue({
        apiVersion: 1,
        id: "old.plugin",
        name: "旧插件",
        version: "1.0.0",
        description: "",
        permissions: [],
        contributes: { agentTools: [] },
      }),
    ).toContain("请升级插件");
  });
  test("plugin SDK methods dispatch directly through the unified capability service", async () => {
    const f = fixture();
    await f.dispatcher.invoke("storage.get", { key: "one" });
    expect(f.call).toHaveBeenCalledWith(
      "plugin_storage",
      expect.objectContaining({ write: false }),
    );
    f.state().plugins[0].manifest.permissions = [];
    await expect(f.dispatcher.invoke("storage.set", { key: "one", value: 1 })).rejects.toThrow();
  });
  test("refreshes the owning session's file changes after a worktree mutation", async () => {
    const f = fixture(false, undefined, "lumo.git-workspace");
    await f.dispatcher.invoke("git.write", { operation: "discard" });
    expect(f.dependencies.emit).toHaveBeenCalledExactlyOnceWith("lumo:files-changed", {
      sessionId: "session",
    });
    vi.mocked(f.dependencies.emit).mockClear();
    await f.dispatcher.invoke("git.write", { operation: "branchCreate" });
    expect(f.dependencies.emit).toHaveBeenCalledExactlyOnceWith("lumo:project-git-change", {
      sessionId: "session",
      worktreeChanged: false,
    });
    vi.mocked(f.dependencies.emit).mockClear();
    await f.dispatcher.invoke("git.write", { operation: "switch" });
    expect(f.dependencies.emit).toHaveBeenCalledExactlyOnceWith("lumo:project-git-change", {
      sessionId: "session",
      worktreeChanged: true,
    });
  });
  test("gateway discovery and calls use authenticated plugin and bound session identities", async () => {
    const f = fixture();
    f.state().plugins[0].manifest.permissions.push("tools.call");
    await f.dispatcher.invoke("tools.search", { query: "skill" });
    expect(f.call).toHaveBeenLastCalledWith("plugin_tool_gateway", {
      pluginId: "test.plugin",
      sessionId: "session",
      method: "tools_search",
      args: { query: "skill" },
      job: undefined,
    });
    expect(f.dependencies.syncState).not.toHaveBeenCalled();
    await f.dispatcher.invoke("tools.call", {
      module: "resources",
      tool: "resource_create",
      arguments: {},
      commandId: "write",
    });
    expect(f.call).toHaveBeenLastCalledWith(
      "plugin_tool_gateway",
      expect.objectContaining({ pluginId: "test.plugin", method: "tools_call" }),
    );
  });
  test("plugins cannot use the gateway without permission or escalate a readonly runtime", async () => {
    const untrusted = fixture();
    await expect(untrusted.dispatcher.invoke("tools.search")).rejects.toThrow("tools.read");
    const read = fixture();
    read.state().plugins[0].manifest.permissions.push("tools.read");
    await expect(read.dispatcher.invoke("tools.call", {})).rejects.toThrow("写入授权");
    const runtime = fixture(true, true);
    runtime.state().plugins[0].manifest.permissions.push("tools.call");
    await expect(runtime.dispatcher.invoke("tools.call", {})).rejects.toThrow("只读调用链");
    await runtime.dispatcher.invoke("tools.read", {
      module: "resources",
      tool: "resource_list",
      arguments: {},
      commandId: "read",
    });
    expect(runtime.call).toHaveBeenLastCalledWith(
      "plugin_tool_gateway",
      expect.objectContaining({
        sessionId: "session",
        job: expect.objectContaining({ claim: "claim" }),
      }),
    );
  });
  test("workflow authoring forwards selected bytes and rejects forged or excessive attachments", async () => {
    const f = fixture(false, undefined, "lumo.workflow-studio");
    f.setState({
      ...f.state(),
      activeWorkspace: "w",
      workspaces: [{ id: "w", path: "/source" }],
      agents: [{ id: "codex", name: "Codex", protocol: "codex" }],
      detections: [{ id: "codex", installed: true }],
      profiles: [],
      roles: [],
      resources: [],
      sessions: [{ id: "session", workspaceId: "w", agentId: "codex" }],
      plugins: [
        {
          id: "lumo.workflow-studio",
          enabled: true,
          manifest: { permissions: ["storage", "editor.ai"] },
        },
      ],
    } as Hub);
    f.call.mockImplementation(async (command: string) =>
      command === "plugin_database"
        ? ({ items: [], total: 0 } as never)
        : ({ text: JSON.stringify({ question: "需要人工审批吗？" }) } as never),
    );
    const image = { name: "diagram.png", data: "aW1hZ2U=" };
    const request = {
      requestId: "image-request",
      agentId: "codex",
      prompt: "按图编排",
      files: [image],
      history: [
        {
          role: "user",
          content: "参考文件",
          files: [{ name: "notes.md", data: "dGV4dA==", path: "/forged" }],
        },
      ],
    };
    await expect(f.dispatcher.invoke("workflow.generate", request)).resolves.toEqual({
      question: "需要人工审批吗？",
      options: [],
    });
    expect(f.call).toHaveBeenCalledWith(
      "plugin_editor",
      expect.objectContaining({
        action: "workflow",
        args: expect.objectContaining({
          files: [image],
          history: [
            { role: "user", content: "参考文件", files: [{ name: "notes.md", data: "dGV4dA==" }] },
          ],
        }),
      }),
    );
    f.call.mockClear();
    for (const invalid of [
      { files: [{ name: "image.png", path: "/private/file.png" }] },
      { files: [{ name: "image.png", data: "not-base64" }] },
      { files: Array.from({ length: 12 }, () => image) },
      { history: [{ role: "assistant", content: "答复", files: [image] }] },
    ]) {
      await expect(
        f.dispatcher.invoke("workflow.generate", { ...request, ...invalid }),
      ).rejects.toThrow(/附件|附加文件/);
    }
    expect(f.call).not.toHaveBeenCalled();
  });
  test("returns plugin content to an embedded task composer while keeping task navigation", async () => {
    const f = fixture();
    f.state().page = "inbox";
    f.state().roles = [];
    f.state().update = vi.fn();
    f.state().plugins[0].manifest.permissions.push("composer.write");
    const release = registerTaskArtifactPreview("session");
    try {
      await expect(
        f.dispatcher.invoke("composer.write", { text: "请调整这份成果", mode: "append" }),
      ).resolves.toEqual({ ok: true });
      expect(f.state().update).not.toHaveBeenCalled();
      expect(f.dependencies.emit).toHaveBeenCalledWith(
        "lumo:compose",
        expect.objectContaining({ sessionId: "session", text: "请调整这份成果" }),
      );
    } finally {
      release();
    }
  });
  test("proposal submission requires declared permission and cannot be called as a read-only tool", async () => {
    const denied = fixture();
    await expect(denied.dispatcher.invoke("tasks.propose", {})).rejects.toThrow("tasks.propose");
    const allowed = fixture();
    allowed.state().plugins[0].manifest.permissions.push("tasks.propose");
    await allowed.dispatcher.invoke("tasks.propose", {
      idempotencyKey: "one",
      draft: { title: "提案" },
    });
    expect(allowed.call).toHaveBeenCalledWith("task_inbox_plugin_propose", {
      pluginId: "test.plugin",
      proposal: { idempotencyKey: "one", draft: { title: "提案" } },
    });
    const readOnly = fixture(true, true);
    readOnly.state().plugins[0].manifest.permissions.push("tasks.propose");
    await expect(readOnly.dispatcher.invoke("tasks.propose", {})).rejects.toThrow("写入授权");
  });

  test.each(["running", "review", "done"])(
    "passes the requested %s stage and its evidence to the host",
    async (stage) => {
      const f = fixture();
      f.state().plugins[0].manifest.permissions.push("tasks.propose");
      const proposal = {
        idempotencyKey: "report-1",
        draft: { title: "检查同步报告", instruction: "核对外部检查的结果" },
      };
      const evidence = "同步检查服务已返回执行记录";
      await f.dispatcher.invoke("tasks.propose", { ...proposal, stage, evidence });
      expect(f.call).toHaveBeenCalledExactlyOnceWith("task_inbox_plugin_propose", {
        pluginId: "test.plugin",
        proposal,
        stage,
        evidence,
      });
    },
  );

  describe("system notifications", () => {
    const notice = { title: "同步完成", text: "已更新 3 条记录" };

    test("uses the host plugin identity and submits only the notification content", async () => {
      const f = fixture();
      f.state().plugins[0].manifest.permissions.push("notifications.send");
      await expect(
        f.dispatcher.invoke("notifications.send", {
          ...notice,
          pluginId: "other.plugin",
          channelId: "webhook",
        }),
      ).resolves.toBeNull();
      expect(f.call).toHaveBeenCalledExactlyOnceWith("plugin_notification_send", {
        pluginId: "test.plugin",
        notice,
      });
    });

    test("surfaces a native notification failure to the plugin", async () => {
      const f = fixture();
      f.state().plugins[0].manifest.permissions.push("notifications.send");
      f.call.mockRejectedValueOnce(Error("系统通知发送失败"));
      await expect(f.dispatcher.invoke("notifications.send", notice)).rejects.toThrow(
        "系统通知发送失败",
      );
    });

    test("requires current plugin permission and enabled status", async () => {
      const f = fixture();
      await expect(f.dispatcher.invoke("notifications.send", notice)).rejects.toThrow(
        "插件缺少 notifications.send 权限",
      );
      const plugin = f.state().plugins[0];
      plugin.manifest.permissions.push("notifications.send");
      plugin.enabled = false;
      await expect(f.dispatcher.invoke("notifications.send", notice)).rejects.toThrow("已停用");
      expect(f.call).not.toHaveBeenCalled();
    });

    test.each([
      { title: null, text: notice.text },
      { title: notice.title, text: 42 },
    ])(
      "rejects non-text notification fields before reaching the native command (%j)",
      async (args) => {
        const f = fixture();
        f.state().plugins[0].manifest.permissions.push("notifications.send");
        await expect(f.dispatcher.invoke("notifications.send", args)).rejects.toThrow(
          "通知标题和正文必须为字符串",
        );
        expect(f.call).not.toHaveBeenCalled();
      },
    );

    test.each([undefined, true])(
      "rejects background tool notifications without a writable job (readOnly: %s)",
      async (readOnly) => {
        const f = fixture(true, readOnly);
        f.state().plugins[0].manifest.permissions.push("notifications.send");
        await expect(f.dispatcher.invoke("notifications.send", notice)).rejects.toThrow(
          "没有写入授权",
        );
        expect(f.call).not.toHaveBeenCalled();
      },
    );

    test("reauthorizes the active background tool job before sending", async () => {
      const f = fixture(true, false);
      f.state().plugins[0].manifest.permissions.push("notifications.send");
      f.call.mockRejectedValueOnce(Error("工具授权已失效"));
      await expect(f.dispatcher.invoke("notifications.send", notice)).rejects.toThrow("授权已失效");
      const authorization = {
        pluginId: "test.plugin",
        action: "authorize",
        args: f.dependencies.activeJob(),
      };
      expect(f.call).toHaveBeenCalledExactlyOnceWith("plugin_tool_runtime", authorization);

      f.call.mockClear();
      await expect(f.dispatcher.invoke("notifications.send", notice)).resolves.toBeNull();
      expect(f.call).toHaveBeenNthCalledWith(1, "plugin_tool_runtime", authorization);
      expect(f.call).toHaveBeenNthCalledWith(2, "plugin_notification_send", {
        pluginId: "test.plugin",
        notice,
      });
    });
  });

  describe("concierge push", () => {
    const pushArgs = {
      idempotencyKey: "push-1",
      mode: "notify",
      title: "构建完成",
      text: "桌面端构建已通过。",
      sourceRef: { label: "查看流水线", url: "https://example.com/ci/1" },
      workspaceIds: ["workspace-1"],
      desktopNotify: true,
    };

    test("forwards sanitized payload with authenticated plugin identity", async () => {
      const f = fixture();
      f.state().plugins[0].manifest.permissions.push("concierge.push");
      const receipt = {
        sessionId: "manager",
        messageId: "lumo-plugin-push-1",
        mode: "notify",
        deduplicated: false,
        status: "delivered",
      };
      f.call.mockResolvedValueOnce(receipt as never);
      await expect(
        f.dispatcher.invoke("concierge.push", {
          ...pushArgs,
          pluginId: "forged.plugin",
          extra: "ignored",
        }),
      ).resolves.toEqual(receipt);
      expect(f.call).toHaveBeenCalledExactlyOnceWith("plugin_concierge_push", {
        pluginId: "test.plugin",
        request: pushArgs,
      });
    });

    test("requires concierge.push permission and enabled plugin status", async () => {
      const f = fixture();
      await expect(f.dispatcher.invoke("concierge.push", pushArgs)).rejects.toThrow(
        "插件缺少 concierge.push 权限",
      );
      const plugin = f.state().plugins[0];
      plugin.manifest.permissions.push("concierge.push");
      plugin.enabled = false;
      await expect(f.dispatcher.invoke("concierge.push", pushArgs)).rejects.toThrow("已停用");
      expect(f.call).not.toHaveBeenCalled();
    });

    test.each([
      [{ ...pushArgs, idempotencyKey: "  " }, "idempotencyKey"],
      [{ ...pushArgs, mode: "invalid" }, "mode"],
      [{ ...pushArgs, text: "   " }, "正文"],
      [{ ...pushArgs, title: 123 }, "标题"],
      [{ ...pushArgs, sourceRef: { label: 123 } }, "sourceRef"],
      [{ ...pushArgs, workspaceIds: [123] }, "workspaceIds"],
      [{ ...pushArgs, desktopNotify: "yes" }, "desktopNotify"],
    ])("rejects invalid concierge.push fields before native IPC (%j)", async (args, pattern) => {
      const f = fixture();
      f.state().plugins[0].manifest.permissions.push("concierge.push");
      await expect(f.dispatcher.invoke("concierge.push", args)).rejects.toThrow(pattern);
      expect(f.call).not.toHaveBeenCalled();
    });

    test.each([undefined, true])(
      "rejects background tool pushes without a writable job (readOnly: %s)",
      async (readOnly) => {
        const f = fixture(true, readOnly);
        f.state().plugins[0].manifest.permissions.push("concierge.push");
        await expect(f.dispatcher.invoke("concierge.push", pushArgs)).rejects.toThrow(
          "没有写入授权",
        );
        expect(f.call).not.toHaveBeenCalled();
      },
    );

    test("reauthorizes active writable background tool job before pushing", async () => {
      const f = fixture(true, false);
      f.state().plugins[0].manifest.permissions.push("concierge.push");
      await f.dispatcher.invoke("concierge.push", {
        idempotencyKey: "push-bg",
        mode: "wake",
        text: "触发后台巡检事件",
      });
      expect(f.call).toHaveBeenNthCalledWith(1, "plugin_tool_runtime", {
        pluginId: "test.plugin",
        action: "authorize",
        args: f.dependencies.activeJob(),
      });
      expect(f.call).toHaveBeenNthCalledWith(2, "plugin_concierge_push", {
        pluginId: "test.plugin",
        request: {
          idempotencyKey: "push-bg",
          mode: "wake",
          text: "触发后台巡检事件",
        },
      });
    });
  });

  test.each([false, true])(
    "workflow generation keeps its source scope when navigation changes (source moved: %s)",
    async (moved) => {
      const f = fixture(false, undefined, "lumo.workflow-studio");
      f.setState({
        ...f.state(),
        activeWorkspace: "w",
        workspaces: [{ id: "w", path: "/source" }],
        agents: [{ id: "codex", name: "Codex", protocol: "codex" }],
        detections: [{ id: "codex", installed: true }],
        profiles: [],
        roles: [],
        resources: [],
        sessions: [{ id: "session", workspaceId: "w", agentId: "codex" }],
        plugins: [
          {
            id: "lumo.workflow-studio",
            enabled: true,
            manifest: { permissions: ["storage", "editor.ai"] },
          },
        ],
      } as Hub);
      f.call.mockImplementation(async (command: string) => {
        if (command === "plugin_database") return { items: [], total: 0 } as never;
        if (command === "plugin_editor") {
          f.setState({
            ...f.state(),
            activeSession: "other",
            activeWorkspace: "other",
            sessions: f
              .state()
              .sessions.map((session) => (moved ? { ...session, workspaceId: "other" } : session)),
          });
          return {
            text: JSON.stringify({
              workflow: {
                name: "流程",
                start: "work",
                nodes: [{ id: "work", name: "执行", kind: "custom", prompt: "实施并验证" }],
              },
            }),
          } as never;
        }
        return null;
      });
      const result = f.dispatcher.invoke("workflow.generate", {
        requestId: "request",
        agentId: "codex",
        prompt: "生成流程",
      });
      if (moved) await expect(result).rejects.toThrow("会话或项目已变化");
      else await expect(result).resolves.toMatchObject({ workflow: { name: "流程" } });
    },
  );

  test("adds a declared plugin reference to the draft with its native title", async () => {
    const f = fixture();
    const state = f.state();
    state.roles = [];
    state.update = vi.fn();
    state.plugins[0].manifest.permissions.push("composer.write");
    state.plugins[0].manifest.contributes = {
      composerReferences: [{ id: "briefs", label: "简报", source: "storage" }],
    };
    f.dependencies.call = vi.fn(async () => ({
      title: '计划 [终稿] "A"',
    })) as PluginDispatcherDependencies["call"];
    await expect(
      f.dispatcher.invoke("composer.write", {
        mode: "append",
        references: [{ sourceId: "briefs", itemId: "plan" }],
      }),
    ).resolves.toEqual({ ok: true });
    expect(f.dependencies.call).toHaveBeenCalledWith("plugin_composer_reference", {
      pluginId: "test.plugin",
      sourceId: "briefs",
      itemId: "plan",
    });
    expect(f.dependencies.emit).toHaveBeenCalledWith(
      "lumo:compose",
      expect.objectContaining({
        sessionId: "session",
        mentionIds: ["plugin-ref:test.plugin:briefs:plan"],
        text: expect.stringContaining('[@ id="plugin-ref:test.plugin:briefs:plan" label="'),
      }),
    );
    await expect(
      f.dispatcher.invoke("composer.write", {
        references: [{ sourceId: "undeclared", itemId: "plan" }],
      }),
    ).rejects.toThrow("插件未声明此引用来源");
  });

  test("disposing a sandbox cancels calls waiting for persistence", async () => {
    const f = fixture();
    let release!: () => void;
    f.dependencies.syncState = () =>
      new Promise<void>((resolve) => {
        release = resolve;
      });
    const request = f.dispatcher.invoke("storage.delete", { key: "note" });
    f.dispatcher.dispose();
    release();
    await expect(request).rejects.toThrow("运行时已关闭");
    expect(f.call).not.toHaveBeenCalled();
  });
  test.each(["storage.set", "storage.delete", "storage.batch"])(
    "read-only background tools cannot mutate via %s",
    async (method) => {
      const { dispatcher, call } = fixture(true, true);
      await expect(
        dispatcher.invoke(method, {
          key: "note",
          operations: [{ type: "delete", key: "note" }],
        }),
      ).rejects.toThrow("没有写入授权");
      expect(call).not.toHaveBeenCalled();
    },
  );

  test("background writes require a claimed job and reauthorize before dispatch", async () => {
    const unclaimed = fixture(true);
    await expect(unclaimed.dispatcher.invoke("storage.delete", { key: "note" })).rejects.toThrow(
      "没有写入授权",
    );
    const { dispatcher, call } = fixture(true, false);
    await dispatcher.invoke("storage.batch", {
      operations: [{ type: "delete", key: "note" }],
    });
    expect(call.mock.calls.map((args) => args[0])).toEqual([
      "plugin_tool_runtime",
      "plugin_database",
    ]);
  });

  test("a plugin disabled during persistence cannot reach native capabilities", async () => {
    const f = fixture();
    f.dependencies.syncState = async () => f.setState({ ...f.state(), plugins: [] });
    await expect(
      f.dispatcher.invoke("storage.set", { key: "note", value: "saved" }),
    ).rejects.toThrow("插件已停用");
    expect(f.call).not.toHaveBeenCalled();
  });

  test("context projections avoid the persistence barrier and still enforce permission", async () => {
    const f = fixture();
    await expect(f.dispatcher.invoke("context.read")).resolves.toMatchObject({
      sessionId: "session",
      surface: "sidebar",
    });
    expect(f.dependencies.syncState).not.toHaveBeenCalled();
    const plugin = f.state().plugins[0];
    f.setState({
      ...f.state(),
      plugins: [{ ...plugin, manifest: { ...plugin.manifest, permissions: [] } }],
    });
    await expect(f.dispatcher.invoke("context.read")).rejects.toThrow("session.read");
  });

  test("design tools cannot list or access another project", async () => {
    const f = fixture(true, false);
    await expect(f.dispatcher.invoke("design.get", { projectId: "other" })).rejects.toThrow(
      "授权的设计项目",
    );
    await expect(f.dispatcher.invoke("design.list")).rejects.toThrow("授权的设计项目");
    expect(f.call.mock.calls.every((args) => args[0] === "plugin_tool_runtime")).toBe(true);
    await f.dispatcher.invoke("design.get", { projectId: "project" });
    expect(f.call).toHaveBeenLastCalledWith(
      "plugin_design",
      expect.objectContaining({ args: { projectId: "project" } }),
    );
  });

  test("tool responses must match the active claim and retire it after success", async () => {
    const f = fixture(true, false);
    await expect(f.dispatcher.invoke("tools.respond", { claim: "stale" })).rejects.toThrow(
      "没有匹配",
    );
    await f.dispatcher.invoke("tools.respond", { claim: "claim", result: 42 });
    expect(f.dependencies.activeJob()).toBeNull();
  });

  test("invalid payloads and interactive execution APIs cannot dispatch in background", async () => {
    const f = fixture(true, false);
    await expect(f.dispatcher.invoke("storage.get", null as never)).rejects.toThrow(
      "参数必须为对象",
    );
    await expect(f.dispatcher.invoke("execution.apply", {})).rejects.toThrow("交互面板");
    expect(f.call).not.toHaveBeenCalled();
  });
});

describe("explicit delivery file grants", () => {
  function delivery(runtimeOnly = false) {
    const f = fixture(runtimeOnly, undefined, "lumo.figma");
    f.setState({
      ...f.state(),
      workspaces: [{ id: "w", path: "/project" }],
      sessions: [{ id: "session", workspaceId: "w" }],
    } as Hub);
    usePluginArtifact.setState({
      pluginId: "lumo.figma",
      sessionId: "session",
      path: "exports/screen.design",
      revision: 5,
    });
    return f;
  }
  test("reads and reveals the granted path, ignoring plugin-supplied replacement paths", async () => {
    const f = delivery();
    f.call.mockResolvedValue({ data: "e30=" } as never);
    const result = await f.dispatcher.invoke("artifact.read", {
      path: "/secret",
    });
    expect(f.call).toHaveBeenCalledWith("read_workspace_asset", {
      cwd: "/project",
      path: "exports/screen.design",
    });
    expect(result).toMatchObject({
      revision: 5,
      name: "screen.design",
      data: "e30=",
    });
    await f.dispatcher.invoke("artifact.reveal", { path: "/secret" });
    expect(f.call).toHaveBeenLastCalledWith("reveal_workspace_file", {
      cwd: "/project",
      path: "exports/screen.design",
    });
  });
  test("wrong session or plugin has no grant; background runtimes cannot read deliveries", async () => {
    const f = delivery();
    usePluginArtifact.setState({ sessionId: "other" });
    expect(await f.dispatcher.invoke("artifact.read")).toBeNull();
    await expect(f.dispatcher.invoke("artifact.reveal")).rejects.toThrow("交付文件引用已失效");
    expect(f.call).not.toHaveBeenCalled();
    usePluginArtifact.setState({ sessionId: "session", pluginId: "other" });
    expect(await f.dispatcher.invoke("artifact.read")).toBeNull();
    const runtime = delivery(true);
    await expect(runtime.dispatcher.invoke("artifact.read")).rejects.toThrow("交互面板");
  });
  test("a superseded file read never returns stale bytes", async () => {
    const f = delivery();
    f.call.mockImplementation(async () => {
      usePluginArtifact.setState({ revision: 6, path: "new.fig" });
      return { data: "old" } as never;
    });
    expect(await f.dispatcher.invoke("artifact.read")).toBeNull();
  });
  test("a design reference sends the granted file to the active draft", async () => {
    const f = delivery();
    await expect(f.dispatcher.invoke("artifact.reference")).rejects.toThrow("无法添加");
    expect(f.call).not.toHaveBeenCalled();
    f.state().plugins[0].manifest.permissions.push("composer.write");
    const attachment = {
      id: "attachment",
      name: "screen.design",
      mime: "application/json",
      size: 2,
      path: "/project/screen.design",
    };
    f.call
      .mockResolvedValueOnce({ data: "e30=" } as never)
      .mockResolvedValueOnce(attachment as never);
    await expect(f.dispatcher.invoke("artifact.reference", { path: "ignored" })).resolves.toEqual({
      ok: true,
    });
    expect(f.call).toHaveBeenLastCalledWith("import_attachment", {
      sessionId: "session",
      name: "screen.design",
      data: "e30=",
    });
    expect(f.dependencies.emit).toHaveBeenCalledWith(
      "lumo:compose",
      expect.objectContaining({
        sessionId: "session",
        textReferences: [expect.objectContaining({ source: "exports/screen.design", attachment })],
      }),
    );
  });
});

test("persisted plugin reads do not wait for transcript saves during streaming", async () => {
  const f = fixture();
  f.dependencies.syncState = vi.fn(() => new Promise<void>(() => {}));
  await expect(f.dispatcher.invoke("storage.get", { key: "studio.active" })).resolves.toBeNull();
  expect(f.dependencies.syncState).not.toHaveBeenCalled();
  expect(f.call).toHaveBeenCalledWith("plugin_storage", expect.objectContaining({ write: false }));
});

test("design attachment shows a pending chip before persistence and uses only one barrier", async () => {
  const f = fixture();
  f.state().plugins[0].manifest.permissions.push("agent.tools", "composer.write");
  f.state().update = (data) => f.setState({ ...f.state(), ...data });
  let release!: () => void;
  const sync = vi.fn(
    () =>
      new Promise<void>((resolve) => {
        release = resolve;
      }),
  );
  f.dependencies.syncState = sync;
  const request = f.dispatcher.invoke("agent.attachContext", {
    compose: true,
    label: "画板 / 标题",
    dataKey: "studio:project",
    scope: {
      fileKey: "project",
      projectId: "project",
      nodeId: "node",
      access: "write",
    },
  });
  await vi.waitFor(() =>
    expect(f.dependencies.emit).toHaveBeenCalledWith(
      "lumo:compose",
      expect.objectContaining({
        text: "",
        pendingReferenceId: expect.any(String),
        mentionIds: [expect.stringMatching(/^design:/)],
      }),
    ),
  );
  expect(sync).toHaveBeenCalledTimes(1);
  expect(f.dependencies.emit).not.toHaveBeenCalledWith(
    "lumo:design-reference-ready",
    expect.anything(),
  );
  release();
  await request;
  expect(f.dependencies.emit).toHaveBeenCalledWith(
    "lumo:design-reference-ready",
    expect.objectContaining({ sessionId: "session", id: expect.any(String) }),
  );
});

test("failed design persistence retracts the pending reference and surfaces the error", async () => {
  const f = fixture();
  f.state().plugins[0].manifest.permissions.push("agent.tools", "composer.write");
  f.state().update = (data) => f.setState({ ...f.state(), ...data });
  f.dependencies.syncState = vi.fn(async () => {
    throw Error("disk failed");
  });
  await expect(
    f.dispatcher.invoke("agent.attachContext", {
      compose: true,
      dataKey: "studio:project",
      scope: { fileKey: "project", projectId: "project", nodeId: "node" },
    }),
  ).rejects.toThrow("disk failed");
  expect(f.dependencies.emit).toHaveBeenCalledWith(
    "lumo:design-reference-ready",
    expect.objectContaining({ error: expect.stringContaining("disk failed") }),
  );
});

describe("plugin record navigation", () => {
  test("reads only the selected original record and bypasses transcript persistence", async () => {
    const { usePluginResourceFocus } = await import("../src/lib/session-deliveries");
    const f = fixture();
    const resource = {
      key: "test.plugin:design:a",
      pluginId: "test.plugin",
      kind: "design",
      id: "a",
      title: "原稿",
    };
    usePluginResourceFocus.setState({
      pluginId: "test.plugin",
      sessionId: "session",
      key: resource.key,
      revision: 4,
    });
    f.call.mockResolvedValue({ resources: [resource], errors: [] } as never);
    await expect(
      f.dispatcher.invoke("resource.read", { id: "arbitrary-other" }),
    ).resolves.toMatchObject({ id: "a", focusRevision: 4 });
    expect(f.dependencies.syncState).not.toHaveBeenCalled();
    f.call.mockResolvedValue({ resources: [], errors: [] } as never);
    await expect(f.dispatcher.invoke("resource.read")).rejects.toThrow("解除关联");
  });
  test("navigation rejects background calls and changed conversations", async () => {
    const f = fixture(true);
    await expect(f.dispatcher.invoke("collaboration.openResource", { key: "any" })).rejects.toThrow(
      "交互面板",
    );
    expect(f.call).not.toHaveBeenCalled();
    const other = fixture();
    other.call.mockImplementation(async () => {
      other.setState({ ...other.state(), activeSession: "other" });
      return { resources: [], errors: [] } as never;
    });
    await expect(
      other.dispatcher.invoke("collaboration.openResource", { key: "any" }),
    ).rejects.toThrow("会话已切换");
  });
});

describe("workflow MCP tool discovery", () => {
  function tools() {
    const f = fixture(false, undefined, "lumo.workflow-studio");
    f.setState({
      ...f.state(),
      workspaces: [{ id: "w", path: "/project" }],
      sessions: [{ id: "session", workspaceId: "w" }],
      resources: [
        {
          id: "mcp",
          name: "Project MCP",
          kind: "mcp",
          path: "/project/.lumo/mcp/tools.json",
          content: JSON.stringify({
            mcpServers: { workspace: { command: "node", args: ["server.js"] } },
          }),
        },
      ],
    } as Hub);
    return f;
  }
  test("reads only the selected project server and returns tool names with descriptions", async () => {
    const f = tools();
    f.call.mockResolvedValue({
      tools: 1,
      toolList: [{ name: "search", description: "Find project notes", extra: "not exposed" }],
    } as never);
    await expect(
      f.dispatcher.invoke("workflow.tools", {
        resourceId: "mcp",
        server: "workspace",
        command: "injected",
      }),
    ).resolves.toEqual([{ name: "search", description: "Find project notes" }]);
    expect(f.call).toHaveBeenCalledWith("mcp_inspect", {
      server: { command: "node", args: ["server.js"], name: "workspace" },
    });
    await expect(
      f.dispatcher.invoke("workflow.tools", { resourceId: "mcp", server: "other" }),
    ).rejects.toThrow("已不存在");
    await expect(
      f.dispatcher.invoke("workflow.tools", { resourceId: "outside", server: "workspace" }),
    ).rejects.toThrow("当前项目");
  });
  test("does not return an old inventory after session navigation", async () => {
    const f = tools();
    f.call.mockImplementation(async () => {
      f.setState({ ...f.state(), activeSession: "other" });
      return { toolList: [{ name: "old" }] } as never;
    });
    await expect(
      f.dispatcher.invoke("workflow.tools", { resourceId: "mcp", server: "workspace" }),
    ).rejects.toThrow("已变化");
  });
});
