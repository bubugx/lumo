import { describe, expect, test, vi } from "vitest";
import type { Hub } from "../src/lib/hub-types";
import {
  PluginDispatcher,
  type PluginDispatcherDependencies,
} from "../src/lib/plugins/dispatcher";
import { usePluginArtifact } from "../src/lib/plugin-artifact";
import type { ToolJob } from "../src/lib/plugins/runtime-policy";

function fixture(
  runtimeOnly = false,
  readOnly?: boolean,
  pluginId = "test.plugin",
) {
  let state = {
    plugins: [
      {
        id: pluginId,
        enabled: true,
        manifest: {
          permissions: [
            "storage",
            "design.read",
            "design.write",
            "session.read",
          ],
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
  test("adds a declared plugin reference to the draft with its native title", async () => {
    const f = fixture();
    const state = f.state();
    state.roles = [];
    state.update = vi.fn();
    state.plugins[0].manifest.permissions.push("composer.write");
    state.plugins[0].manifest.contributes = {
      composerReferences: [{ id: "briefs", label: "简报", source: "storage" }],
    };
    f.dependencies.call = vi.fn(async () => ({ title: '计划 [终稿] "A"' })) as PluginDispatcherDependencies["call"];
    await expect(f.dispatcher.invoke("composer.write", {
      mode: "append",
      references: [{ sourceId: "briefs", itemId: "plan" }],
    })).resolves.toEqual({ ok: true });
    expect(f.dependencies.call).toHaveBeenCalledWith("plugin_composer_reference", {
      pluginId: "test.plugin", sourceId: "briefs", itemId: "plan",
    });
    expect(f.dependencies.emit).toHaveBeenCalledWith("lumo:compose", expect.objectContaining({
      sessionId: "session", mentionIds: ["plugin-ref:test.plugin:briefs:plan"],
      text: expect.stringContaining('[@ id="plugin-ref:test.plugin:briefs:plan" label="'),
    }));
    await expect(f.dispatcher.invoke("composer.write", {
      references: [{ sourceId: "undeclared", itemId: "plan" }],
    })).rejects.toThrow("插件未声明此引用来源");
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
    await expect(
      unclaimed.dispatcher.invoke("storage.delete", { key: "note" }),
    ).rejects.toThrow("没有写入授权");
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
    f.dependencies.syncState = async () =>
      f.setState({ ...f.state(), plugins: [] });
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
      plugins: [
        { ...plugin, manifest: { ...plugin.manifest, permissions: [] } },
      ],
    });
    await expect(f.dispatcher.invoke("context.read")).rejects.toThrow(
      "session.read",
    );
  });

  test("design tools cannot list or access another project", async () => {
    const f = fixture(true, false);
    await expect(
      f.dispatcher.invoke("design.get", { projectId: "other" }),
    ).rejects.toThrow("授权的设计项目");
    await expect(f.dispatcher.invoke("design.list")).rejects.toThrow(
      "授权的设计项目",
    );
    expect(
      f.call.mock.calls.every((args) => args[0] === "plugin_tool_runtime"),
    ).toBe(true);
    await f.dispatcher.invoke("design.get", { projectId: "project" });
    expect(f.call).toHaveBeenLastCalledWith(
      "plugin_design",
      expect.objectContaining({ args: { projectId: "project" } }),
    );
  });

  test("tool responses must match the active claim and retire it after success", async () => {
    const f = fixture(true, false);
    await expect(
      f.dispatcher.invoke("tools.respond", { claim: "stale" }),
    ).rejects.toThrow("没有匹配");
    await f.dispatcher.invoke("tools.respond", { claim: "claim", result: 42 });
    expect(f.dependencies.activeJob()).toBeNull();
  });

  test("invalid payloads and interactive execution APIs cannot dispatch in background", async () => {
    const f = fixture(true, false);
    await expect(
      f.dispatcher.invoke("storage.get", null as never),
    ).rejects.toThrow("参数必须为对象");
    await expect(f.dispatcher.invoke("execution.apply", {})).rejects.toThrow(
      "交互面板",
    );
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
    await expect(runtime.dispatcher.invoke("artifact.read")).rejects.toThrow(
      "交互面板",
    );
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
    const attachment = { id: "attachment", name: "screen.design", mime: "application/json", size: 2, path: "/project/screen.design" };
    f.call.mockResolvedValueOnce({ data: "e30=" } as never).mockResolvedValueOnce(attachment as never);
    await expect(f.dispatcher.invoke("artifact.reference", { path: "ignored" })).resolves.toEqual({ ok: true });
    expect(f.call).toHaveBeenLastCalledWith("import_attachment", { sessionId: "session", name: "screen.design", data: "e30=" });
    expect(f.dependencies.emit).toHaveBeenCalledWith("lumo:compose", expect.objectContaining({
      sessionId: "session",
      textReferences: [expect.objectContaining({ source: "exports/screen.design", attachment })],
    }));
  });
});

test("persisted plugin reads do not wait for transcript saves during streaming", async () => {
  const f = fixture();
  f.dependencies.syncState = vi.fn(() => new Promise<void>(() => {}));
  await expect(
    f.dispatcher.invoke("storage.get", { key: "studio.active" }),
  ).resolves.toBeNull();
  expect(f.dependencies.syncState).not.toHaveBeenCalled();
  expect(f.call).toHaveBeenCalledWith(
    "plugin_storage",
    expect.objectContaining({ write: false }),
  );
});

test("design attachment shows a pending chip before persistence and uses only one barrier", async () => {
  const f = fixture();
  f.state().plugins[0].manifest.permissions.push(
    "agent.tools",
    "composer.write",
  );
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
  f.state().plugins[0].manifest.permissions.push(
    "agent.tools",
    "composer.write",
  );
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

describe('plugin record navigation',()=>{
 test('reads only the selected original record and bypasses transcript persistence',async()=>{
  const {usePluginResourceFocus}=await import('../src/lib/session-deliveries');const f=fixture();
  const resource={key:'test.plugin:design:a',pluginId:'test.plugin',kind:'design',id:'a',title:'原稿'};
  usePluginResourceFocus.setState({pluginId:'test.plugin',sessionId:'session',key:resource.key,revision:4});
  f.call.mockResolvedValue({resources:[resource],errors:[]} as never);
  await expect(f.dispatcher.invoke('resource.read',{id:'arbitrary-other'})).resolves.toMatchObject({id:'a',focusRevision:4});
  expect(f.dependencies.syncState).not.toHaveBeenCalled();
  f.call.mockResolvedValue({resources:[],errors:[]} as never);
  await expect(f.dispatcher.invoke('resource.read')).rejects.toThrow('解除关联');
 });
 test('navigation rejects background calls and changed conversations',async()=>{
  const f=fixture(true);await expect(f.dispatcher.invoke('collaboration.openResource',{key:'any'})).rejects.toThrow('交互面板');expect(f.call).not.toHaveBeenCalled();
  const other=fixture();other.call.mockImplementation(async()=>{other.setState({...other.state(),activeSession:'other'});return {resources:[],errors:[]}as never});
  await expect(other.dispatcher.invoke('collaboration.openResource',{key:'any'})).rejects.toThrow('会话已切换');
 });
});
