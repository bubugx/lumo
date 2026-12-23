import assert from "node:assert/strict";
import { realpath } from "node:fs/promises";

export async function verifyPersonalTools({ tool, raw, info }) {
  const { root, pluginV1, pluginV2, webhook, mode } = info;
  const load = (module, tools) => tool("tools_load", { module, tools });
  const unload = (module) => tool("tools_load", { module, action: "unload" });
  const read = (module, name, args = {}) =>
    tool("tools_read", { module, tool: name, arguments: args });
  const write = (module, name, args = {}) =>
    tool("tools_call", { module, tool: name, arguments: args });
  const denied = async (module, name, args, pattern, entry = "tools_call") => {
    const result = await raw(entry, { module, tool: name, arguments: args });
    assert.equal(result.isError, true, JSON.stringify(result));
    assert.match(result.content[0].text, pattern);
  };
  const defaultSettings = {
    commandId: "personal-defaults",
    revision: 0,
    permissionMode: "ask",
    agentId: "codex",
    nativeModel: "fixture-model",
    reasoningEffort: "high",
  };
  const scheduleRequest = {
    requestId: "personal-schedule",
    name: "自动核对",
    frequency: "interval",
    intervalMinutes: 240,
    prompt: "检查本周工作",
    outputTarget: "task-inbox",
  };
  if (mode === "management") {
    const found = await tool("tools_search", { query: "project_create" });
    assert.equal(found.modules[0].module, "projects");
    await load("projects");
    const create = {
      id: "personal-project",
      commandId: "personal-project-create",
      roots: [{ path: root }],
    };
    await denied("projects", "project_create", create, /只读工具/, "tools_read");
    const project = await write("projects", "project_create", create);
    assert.equal(project.revision, 1);
    assert.equal(project.name, "project");
    assert.deepEqual(await write("projects", "project_create", create), project);
    assert.equal(
      (await read("projects", "project_get", { id: project.id })).roots[0].path,
      await realpath(root),
    );
    await denied(
      "projects",
      "project_update",
      {
        id: project.id,
        commandId: "stale-project",
        name: "过期",
        revision: 0,
      },
      /已更新/,
    );
    const updated = await write("projects", "project_update", {
      id: project.id,
      commandId: "personal-project-update",
      name: "跨端工作台",
      revision: project.revision,
      roots: [{ path: root, name: "验收目录" }],
    });
    assert.equal(updated.name, "跨端工作台");
    assert.equal(updated.roots[0].name, "验收目录");
    const archived = await write("projects", "project_archive", {
      id: project.id,
      commandId: "personal-project-archive",
      revision: updated.revision,
      archived: true,
    });
    assert.ok(
      (await read("projects", "project_list", { archived: true })).items.some(
        ({ id }) => id === project.id,
      ),
    );
    assert.equal(
      (
        await write("projects", "project_delete", {
          id: project.id,
          commandId: "personal-project-delete",
          revision: archived.revision,
        })
      ).deleted,
      true,
    );
    await denied("projects", "project_get", { id: project.id }, /不存在/, "tools_read");

    await load("roles");
    const role = await write("roles", "role_create", {
      id: "personal-role",
      role: { name: "核验员", identity: "核对真实回执和结果" },
    });
    const roleUpdated = await write("roles", "role_update", {
      id: "personal-role",
      revision: role.revision,
      archived: true,
    });
    assert.ok(roleUpdated.role.archivedAt);
    assert.equal(roleUpdated.openUrl, "lumo://open/role/personal-role");
    assert.equal(
      (await read("roles", "role_get", { id: "personal-role" })).revision,
      roleUpdated.revision,
    );

    await load("workflows");
    const definition = {
      version: 1,
      id: "personal-flow",
      name: "验收流程",
      description: "",
      start: "check",
      maxSteps: 10,
      knowledgeIds: [],
      nodes: [
        {
          id: "check",
          name: "验证",
          kind: "task",
          prompt: "核对输出",
          roleId: "personal-role",
          agentId: "",
          skillIds: [],
          mcpIds: [],
          knowledgeIds: [],
          next: "",
          pass: "",
          fail: "",
          x: 0,
          y: 0,
        },
      ],
    };
    const workflow = await write("workflows", "workflow_create", { definition });
    assert.ok(
      (await read("workflows", "workflow_list")).items.some(({ id }) => id === definition.id),
    );
    await denied(
      "roles",
      "role_delete",
      { id: "personal-role", revision: roleUpdated.revision },
      /仍被/,
    );
    await denied(
      "workflows",
      "workflow_update",
      {
        id: definition.id,
        revision: workflow.revision,
        definition: { ...definition, start: "missing" },
      },
      /入口/,
    );
    const changed = await write("workflows", "workflow_update", {
      id: definition.id,
      revision: workflow.revision,
      definition: { ...definition, name: "新版验收流程" },
    });
    assert.equal(
      (await read("workflows", "workflow_get", { id: definition.id })).definition.name,
      "新版验收流程",
    );
    const parent = {
      ...definition,
      id: "personal-parent-flow",
      nodes: [
        {
          ...definition.nodes[0],
          kind: "workflow",
          childId: definition.id,
        },
      ],
    };
    const parentFlow = await write("workflows", "workflow_create", { definition: parent });
    await denied(
      "workflows",
      "workflow_update",
      {
        id: definition.id,
        revision: changed.revision,
        definition: { ...definition, nodes: [{ ...parent.nodes[0], childId: parent.id }] },
      },
      /循环/,
    );
    await denied(
      "workflows",
      "workflow_delete",
      { id: definition.id, revision: changed.revision },
      /父工作流/,
    );
    await write("workflows", "workflow_delete", { id: parent.id, revision: parentFlow.revision });
    assert.equal(
      (
        await write("workflows", "workflow_delete", {
          id: definition.id,
          revision: changed.revision,
        })
      ).deleted,
      true,
    );
    assert.equal(
      (
        await write("roles", "role_delete", {
          id: "personal-role",
          revision: roleUpdated.revision,
        })
      ).deleted,
      true,
    );

    await load("sessions");
    const search = await read("sessions", "session_search", {
      query: "验收来源正文",
      workspaceId: "qa-project",
    });
    assert.equal(search.items[0].messageId, "personal-history-message");
    assert.equal(search.items[0].openUrl, "lumo://open/session/personal-history");
    assert.equal(
      (await read("sessions", "session_search", { query: "NEVER_RETURN_PRIVATE_BLOCK" })).total,
      0,
    );
    const created = await write("sessions", "session_create", {
      id: "personal-chat",
      name: "今日进展",
    });
    const renamed = await write("sessions", "session_update", {
      id: created.session.id,
      revision: created.revision,
      name: "本周进展",
      archived: true,
    });
    assert.equal(
      (await read("sessions", "session_get", { id: created.session.id })).session.name,
      renamed.session.name,
    );
    assert.ok(
      (await read("sessions", "session_list", { archived: true })).items.some(
        (item) => item.id === created.session.id,
      ),
    );
    assert.equal(
      (
        await write("sessions", "session_delete", {
          id: created.session.id,
          revision: renamed.revision,
        })
      ).deleted,
      true,
    );

    await load("schedules");
    const schedule = await write("schedules", "schedule_create", scheduleRequest);
    assert.ok(schedule.nextRun > Date.now());
    assert.equal(schedule.permissionMode, "ask");
    const schedules = await read("schedules", "schedule_list");
    assert.equal(schedules.openUrl, "lumo://open/schedule");
    assert.equal(
      schedules.items.find(({ id }) => id === schedule.id)?.openUrl,
      `lumo://open/schedule/${schedule.id}`,
    );
    const stopped = await write("schedules", "schedule_update", {
      id: schedule.id,
      revision: schedule.revision,
      enabled: false,
    });
    assert.equal((await read("schedules", "schedule_get", { id: schedule.id })).enabled, false);
    assert.equal(stopped.enabled, false);

    await load("task_inbox", [
      "task_inbox_defaults_get",
      "task_inbox_defaults_save",
      "task_inbox_summary",
      "task_inbox_propose",
      "task_inbox_get",
      "task_inbox_update",
      "task_inbox_list",
    ]);
    const defaults = await read("task_inbox", "task_inbox_defaults_get");
    assert.equal(defaults.revision, 0);
    assert.equal(defaults.openUrl, "lumo://open/task-defaults");
    const saved = await write("task_inbox", "task_inbox_defaults_save", defaultSettings);
    assert.equal(saved.revision, defaults.revision + 1);
    assert.equal(saved.agentId, "codex");
    assert.equal(saved.nativeModel, "fixture-model");
    assert.equal(saved.permissionMode, "ask");
    assert.equal((await read("task_inbox", "task_inbox_defaults_get")).reasoningEffort, "high");
    const draft = await write("task_inbox", "task_inbox_summary", {
      sessionId: "personal-history",
      messageId: "personal-history-message",
    });
    assert.equal(draft.status, "draft");
    assert.equal(draft.draft.title, "验收来源任务");
    assert.equal((await read("task_inbox", "task_inbox_list")).total, 0);
    const proposal = await write("task_inbox", "task_inbox_propose", {
      requestId: "personal-task",
      title: draft.draft.title,
      instruction: draft.draft.instruction,
    });
    const pending = await read("task_inbox", "task_inbox_get", { id: proposal.id });
    const tasks = await read("task_inbox", "task_inbox_list");
    assert.equal(tasks.openUrl, "lumo://open/task");
    assert.equal(tasks.items.find(({ id }) => id === pending.id)?.openUrl, pending.openUrl);
    assert.equal(pending.openUrl, `lumo://open/task/${pending.id}`);
    const edit = {
      id: pending.id,
      revision: pending.revision,
      commandId: "personal-inbox-edit",
      action: "edit",
      patch: { title: "新任务名称", note: "PRIVATE_TASK_EDIT_RECEIPT" },
    };
    const item = await write("task_inbox", "task_inbox_update", edit);
    assert.equal(item.title, "新任务名称");
    assert.deepEqual(await write("task_inbox", "task_inbox_update", edit), item);
    const dismissed = await write("task_inbox", "task_inbox_update", {
      id: item.id,
      revision: item.revision,
      action: "dismiss",
    });
    assert.equal(dismissed.state, "dismissed");
    const restored = await write("task_inbox", "task_inbox_update", {
      id: item.id,
      revision: dismissed.revision,
      action: "restore",
    });
    assert.equal(restored.state, "pending");
    await write("task_inbox", "task_inbox_update", {
      id: item.id,
      revision: restored.revision,
      action: "delete",
    });
    const redacted = await write("task_inbox", "task_inbox_update", edit);
    assert.equal(redacted.title, "已删除任务");
    assert.equal(redacted.note, "");
    assert.equal((await read("task_inbox", "task_inbox_list")).total, 0);

    await load("activity");
    const activity = await read("activity", "activity_list");
    assert.ok(
      activity.items.some((item) => item.kind === "agent.run" && item.status === "running"),
    );
    const state = await tool("tools_load", { action: "status" });
    assert.equal(state.limits.modules, 8);
    assert.equal(state.limits.tools, 48);
    assert.ok(Object.keys(state.loaded).length >= 8);
    const overLimit = await raw("tools_load", { module: "lumo" });
    assert.equal(overLimit.isError, true);
    assert.match(overLimit.content[0].text, /加载上限/);
    await unload("activity");
    await load("lumo");
    const guide = await read("lumo", "lumo_guide", {
      question: "新增 A2A，编辑角色，建立周期巡检，启用需求插件",
    });
    for (const module of ["a2a", "roles", "schedules", "plugins"]) {
      assert.ok(guide.suggestedModules.includes(module), module);
    }
    return "PERSONAL_MANAGEMENT_OK";
  }

  await load("schedules");
  const replayedSchedule = await write("schedules", "schedule_create", scheduleRequest);
  const keptSchedule = await read("schedules", "schedule_get", { id: replayedSchedule.id });
  assert.equal(keptSchedule.enabled, false);
  assert.equal(
    (
      await write("schedules", "schedule_delete", {
        id: keptSchedule.id,
        revision: keptSchedule.revision,
      })
    ).deleted,
    true,
  );
  await unload("schedules");
  await load("task_inbox", ["task_inbox_defaults_save"]);
  const replayedDefaults = await write("task_inbox", "task_inbox_defaults_save", defaultSettings);
  assert.equal(replayedDefaults.revision, 1);
  await unload("task_inbox");
  await load("accounts");
  assert.ok((await read("accounts", "account_list")).items.some(({ id }) => id === "codex"));
  const health = await read("accounts", "account_health", { agentId: "codex", includeQuota: true });
  assert.equal(health.installed, true);
  assert.equal(health.quota.reason, "unsupported");
  await denied("accounts", "account_health", { agentId: "missing" }, /执行器不存在/, "tools_read");
  await unload("accounts");

  await load("notifications");
  const selected = {
    commandId: "personal-notification-channel",
    channel: {
      id: "qa-webhook",
      name: "验收通知渠道",
      kind: "webhook",
      enabled: true,
      config: { webhookUrl: webhook },
    },
  };
  const channel = await write("notifications", "notification_channel_save", selected);
  assert.ok(channel.configuredSecrets.includes("webhookUrl"));
  assert.ok(!JSON.stringify(channel).includes(webhook));
  const viewed = await read("notifications", "notification_channel_get", { id: channel.id });
  assert.ok(!JSON.stringify(viewed).includes(webhook));
  assert.ok(
    (await read("notifications", "notification_channel_list")).items.some(
      ({ id }) => id === channel.id,
    ),
  );
  const test = await write("notifications", "notification_channel_test", {
    commandId: "personal-notice-test",
    id: channel.id,
  });
  assert.equal(test.items[0].status, "sent");
  const send = {
    commandId: "personal-notice",
    channelIds: [channel.id],
    title: "验收完成",
    text: "真实回执",
  };
  const sent = await write("notifications", "notification_send", send);
  assert.equal(sent.items[0].status, "sent");
  assert.deepEqual(await write("notifications", "notification_send", send), sent);
  assert.equal(
    (
      await write("notifications", "notification_channel_delete", {
        id: channel.id,
        commandId: "personal-notice-delete",
      })
    ).deleted,
    true,
  );
  await denied(
    "notifications",
    "notification_channel_get",
    { id: channel.id },
    /不存在/,
    "tools_read",
  );

  await load("plugins");
  const installed = await write("plugins", "plugin_install", {
    id: "qa.personal",
    commandId: "personal-plugin-install",
    version: "1.0.0",
    directory: pluginV1,
  });
  assert.equal(installed.enabled, false);
  const enabled = await write("plugins", "plugin_set_enabled", {
    id: installed.id,
    commandId: "personal-plugin-enable",
    revision: installed.revision,
    enabled: true,
  });
  assert.equal(enabled.enabled, true);
  const upgraded = await write("plugins", "plugin_install", {
    id: installed.id,
    commandId: "personal-plugin-upgrade",
    version: "2.0.0",
    directory: pluginV2,
  });
  assert.equal(upgraded.version, "2.0.0");
  assert.equal(upgraded.enabled, true);
  await denied(
    "plugins",
    "plugin_set_enabled",
    {
      id: installed.id,
      commandId: "personal-plugin-stale",
      revision: enabled.revision,
      enabled: false,
    },
    /已更新/,
  );
  assert.equal(
    (
      await write("plugins", "plugin_set_enabled", {
        id: installed.id,
        commandId: "personal-plugin-disable",
        revision: upgraded.revision,
        enabled: false,
      })
    ).enabled,
    false,
  );

  await load("concierge", ["lumo_organize_work", "lumo_organize_apply"]);
  const preview = await read("concierge", "lumo_organize_work");
  const topic = preview.items.find((item) => item.sessionId === "personal-topic");
  assert.equal(topic.topicCandidates[0].workspaceId, "qa-project");
  assert.equal(topic.assignable, false);
  const applied = await write("concierge", "lumo_organize_apply", {
    requestId: "personal-topic-match",
    fingerprint: preview.fingerprint,
    items: [{ sessionId: topic.sessionId, workspaceId: "qa-project" }],
  });
  assert.equal(applied.changed[0].workspaceId, "qa-project");
  return "PERSONAL_OUTBOUND_OK";
}
