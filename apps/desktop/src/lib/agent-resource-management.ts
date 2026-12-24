import { manageSessionTool } from "./session-tool-management";
import { call } from "./bridge";
import { useHub } from "./store";
import { defaultA2aConnection, isLegacyA2aVersion, sameA2aEndpoint } from "./a2a";
import { saveA2aAgent, type A2aAuthView } from "./a2a-configuration";
import { manageTaskCenter, scheduleRevision } from "./task-center";
import { inboxDraft, taskInbox } from "./task-inbox";
import { instanceAgent } from "./provider-instances";
import { saveRole } from "./role-persistence";
import {
  bindWorkflow,
  deleteWorkflow,
  listWorkflows,
  parseWorkflow,
  saveWorkflow,
  workflowEnabled,
  WORKFLOW_CHANGED,
  WORKFLOW_PLUGIN,
} from "./workflows";
import { scheduleSettingsKeys } from "@lumo/protocol/task-center";
import type { TaskInboxPage } from "@lumo/protocol/task-inbox";
import type { Agent, Role, Session } from "./types";
import type { A2aConnection } from "@lumo/protocol/native-wire";

async function revision(value: unknown) {
  const bytes = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(JSON.stringify(value)),
  );
  return Array.from(new Uint8Array(bytes), (b) => b.toString(16).padStart(2, "0")).join("");
}
const locks = new Set<string>();
function workflowWrite(expectedValue: unknown): typeof call {
  return (command, args) =>
    call(
      command,
      command === "plugin_database" && args && ["set", "delete"].includes(String(args.action))
        ? { ...args, args: { ...(args.args as object), expectedValue } }
        : args,
    );
}
const workflowRecord = (id: string) =>
  call<unknown>("plugin_database", {
    pluginId: WORKFLOW_PLUGIN,
    action: "get",
    args: { collection: "workflows", key: id },
  });
export async function manageAgentResource(
  method: string,
  args: Record<string, unknown>,
  sessionId: string,
): Promise<unknown> {
  const key = method.split("_")[0];
  if (locks.has(key)) throw Error("资源正在处理，请稍后重新查询");
  locks.add(key);
  try {
    return await manage(method, args, sessionId);
  } finally {
    locks.delete(key);
  }
}
async function manage(
  method: string,
  args: Record<string, unknown>,
  sessionId: string,
): Promise<unknown> {
  const hub = useHub.getState();
  const session = hub.sessions.find((s) => s.id === sessionId);
  if (!session) throw Error("来源会话不存在");
  if (method.startsWith("session_")) return manageSessionTool(method, args, session);
  if (method.startsWith("schedule_")) return manageSchedules(method, args);
  if (method.startsWith("task_inbox_")) return manageTasks(method, args);
  if (method.startsWith("workflow_")) return manageWorkflows(method, args, session);
  if (method.startsWith("role_")) return manageRoles(method, args, session);
  if (method.startsWith("a2a_")) return manageA2a(method, args);
  throw Error("未知资源管理操作");
}
function a2aSummary({ id, name, description, a2a }: Agent) {
  return { id, name, description, connection: a2a };
}

async function a2aDetails(agent: Agent) {
  const config = a2aSummary(agent);
  const auth = await call<A2aAuthView>("a2a_load_auth", { agent });
  return {
    ...config,
    revision: await revision(config),
    auth: { hasToken: auth.hasToken, headerNames: auth.headers.map(([name]) => name) },
  };
}

async function manageA2a(method: string, args: Record<string, unknown>) {
  const hub = useHub.getState();
  if (method === "a2a_list") {
    const agents = hub.agents.filter((item) => item.protocol === "a2a" && item.a2a);
    const offset = Number(args.offset || 0);
    return {
      total: agents.length,
      items: agents.slice(offset, offset + Number(args.limit || 20)).map(a2aSummary),
    };
  }
  const id = String(args.id);
  const current = hub.agents.find((item) => item.id === id);
  const previous = current?.protocol === "a2a" ? current : undefined;
  if (method === "a2a_get") {
    if (!previous) throw Error("A2A Agent 不存在");
    return a2aDetails(previous);
  }
  if (method === "a2a_create") {
    if (current) throw Error("Agent ID 已存在，请查询后更新");
  } else if (method === "a2a_update") {
    if (!previous || (await revision(a2aSummary(previous))) !== args.revision)
      throw Error("A2A 配置已更新，请重新读取并合并");
  } else {
    throw Error("未知 A2A 配置操作");
  }

  const card = args.agentCardUrl
    ? await call<{ name: string; description: string; connection: A2aConnection }>("a2a_discover", {
        address: String(args.agentCardUrl).trim(),
      })
    : undefined;
  const connection = {
    ...(card?.connection ?? previous?.a2a ?? defaultA2aConnection),
    ...(args.connection as Partial<A2aConnection> | undefined),
  };
  const version = connection.version.trim();
  const agent: Agent = {
    id,
    protocol: "a2a",
    command: "",
    args: [],
    env: {},
    color: "var(--accent)",
    ...previous,
    name: String(args.name ?? card?.name ?? previous?.name ?? "").trim(),
    description: card?.description.trim() ?? previous?.description ?? "",
    a2a: {
      ...connection,
      url: connection.url.trim(),
      version,
      tenant: isLegacyA2aVersion(version) ? undefined : connection.tenant?.trim() || undefined,
    },
  };
  if (!agent.name || !agent.a2a?.url) throw Error("请填写 A2A Agent 名称和服务地址");
  const headers = args.headers as { name: string; value: string }[] | undefined;
  const changingEndpoint = !!previous?.a2a && !sameA2aEndpoint(previous.a2a.url, agent.a2a.url);
  await saveA2aAgent(previous, agent, {
    token: (args.token as string | undefined)?.trim() ?? (changingEndpoint ? "" : undefined),
    headers:
      headers?.map(({ name, value }) => [name.trim(), value]) ??
      (changingEndpoint ? [] : undefined),
  });
  return a2aDetails(agent);
}
async function manageSchedules(method: string, args: Record<string, unknown>) {
  const hub = useHub.getState();
  if (method === "schedule_create")
    return manageTaskCenter("schedule_action", {
      action: "create",
      id: args.scheduleId,
      draft: args.draft,
    });
  if (method === "schedule_list") {
    const items = hub.schedules || [],
      offset = Number(args.offset || 0);
    return {
      total: items.length,
      items: items
        .slice(offset, offset + Number(args.limit || 20))
        .map(({ id, name, frequency, time, enabled, nextRun }) => ({
          id,
          name,
          frequency,
          time,
          enabled,
          nextRun,
        })),
      timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    };
  }
  if (method === "schedule_get") return manageTaskCenter(method, args);
  if (method === "schedule_update" || method === "schedule_delete") {
    const task = hub.schedules?.find((t) => t.id === args.id);
    if (!task || args.revision !== scheduleRevision(task)) throw Error("计划已更新，请重新读取");
    if (method === "schedule_delete")
      return manageTaskCenter("schedule_action", { ...args, action: "delete" });
    if (args.enabled !== undefined && args.patch !== undefined)
      throw Error("请分开修改计划内容和启用状态，每次重新读取 revision");
    if (args.enabled !== undefined)
      return manageTaskCenter("schedule_action", { ...args, action: "toggle" });
    const draft = {
      ...Object.fromEntries(scheduleSettingsKeys.map((key) => [key, task[key]])),
      ...(args.patch as object),
    };
    return manageTaskCenter("schedule_action", { ...args, action: "save", draft });
  }
  throw Error("未知定时任务操作");
}
async function manageTasks(method: string, args: Record<string, unknown>) {
  if (method === "task_inbox_list") {
    const page = await call<TaskInboxPage>(method, {
      offset: args.offset,
      limit: args.limit || 20,
    });
    return {
      ...page,
      items: page.items.map((item) => ({
        id: item.id,
        title: item.title,
        state: item.state,
        stage: item.stage,
        revision: item.revision,
      })),
    };
  }
  if (method === "task_inbox_get") return taskInbox.get(String(args.id));
  if (method === "task_inbox_update") {
    const item = await taskInbox.get(String(args.id));
    if (item.revision !== args.revision) throw Error("任务已更新，请重新读取");
    if (args.action === "delete") return taskInbox.action(item, { action: "delete" });
    return manageTaskCenter(method, {
      ...args,
      draft: { ...inboxDraft(item), ...(args.patch as object) },
    });
  }
  throw Error("未知任务操作");
}
async function manageWorkflows(method: string, args: Record<string, unknown>, session: Session) {
  const hub = useHub.getState();
  if (!workflowEnabled(hub)) throw Error("请先安装并启用工作流插件");
  if (method === "workflow_list") {
    const items = await listWorkflows(call),
      offset = Number(args.offset || 0);
    return {
      total: items.length,
      items: items
        .slice(offset, offset + Number(args.limit || 20))
        .map(({ id, name, description }) => ({ id, name, description })),
    };
  }
  if (method === "workflow_get") {
    const value = await workflowRecord(String(args.id));
    return { definition: parseWorkflow(value), revision: await revision(value) };
  }
  if (method === "workflow_create") {
    const definition = parseWorkflow(args.definition);
    bindWorkflow(definition, hub, session);
    if ((await listWorkflows(call)).some((w) => w.id === definition.id))
      throw Error("工作流 ID 已存在，请读取后更新");
    const saved = await saveWorkflow(workflowWrite(null), definition);
    window.dispatchEvent(new Event(WORKFLOW_CHANGED));
    return { definition: saved, revision: await revision(saved) };
  }
  const value = await workflowRecord(String(args.id));
  const previous = parseWorkflow(value);
  if ((await revision(value)) !== args.revision) throw Error("工作流已更新，请重新读取并合并");
  if (method === "workflow_delete") {
    await deleteWorkflow(workflowWrite(value), previous.id);
    window.dispatchEvent(new Event(WORKFLOW_CHANGED));
    return { deleted: true };
  }
  if (method !== "workflow_update") throw Error("未知工作流操作");
  const definition = parseWorkflow(args.definition);
  bindWorkflow(definition, hub, session);
  if (definition.id !== previous.id) throw Error("更新时不能改变工作流 ID");
  const saved = await saveWorkflow(workflowWrite(value), definition);
  window.dispatchEvent(new Event(WORKFLOW_CHANGED));
  return { definition: saved, revision: await revision(saved) };
}
async function manageRoles(method: string, args: Record<string, unknown>, session: Session) {
  const hub = useHub.getState();
  if (method === "role_list") {
    const offset = Number(args.offset || 0);
    return {
      total: hub.roles.length,
      items: hub.roles
        .slice(offset, offset + Number(args.limit || 20))
        .map(({ id, name, agentId, profileId, archivedAt }) => ({
          id,
          name,
          agentId,
          profileId,
          archivedAt,
        })),
      agents: hub.agents
        .filter((a) => hub.detections.some((d) => d.id === a.id && d.installed))
        .map(({ id, name }) => ({ id, name })),
      profiles: hub.profiles.map(({ id, name }) => ({ id, name })),
    };
  }
  const previous = hub.roles.find((r) => r.id === args.id);
  if (method === "role_get") {
    if (!previous) throw Error("角色不存在");
    return { role: previous, revision: await revision(previous) };
  }
  if (method === "role_create") {
    if (previous) throw Error("角色 ID 已存在，请读取后更新");
  } else {
    if (!previous || (await revision(previous)) !== args.revision)
      throw Error("角色已更新，请重新读取并合并");
    if (useHub.getState().roles.find((r) => r.id === args.id) !== previous)
      throw Error("角色已更新，请重新读取");
  }
  if (method === "role_delete") {
    if (hub.plugins.some((p) => p.id === WORKFLOW_PLUGIN) && !workflowEnabled(hub))
      throw Error("工作流插件未启用，无法核对引用，请归档角色或启用插件后重试");
    if (hub.schedules?.some((s) => s.mentionIds?.includes(previous!.id)))
      throw Error("角色仍被定时任务引用，请归档角色");
    if (
      hub.sessions.some(
        (s) =>
          s.roleIds.includes(previous!.id) || s.messages.some((m) => m.roleId === previous!.id),
      )
    )
      throw Error("角色仍被会话引用，请归档角色");
    if (
      workflowEnabled(hub) &&
      (await listWorkflows(call)).some((w) => w.nodes.some((n) => n.roleId === previous!.id))
    )
      throw Error("角色仍被工作流引用，请归档角色");
    const tasks = await taskInbox.listAll();
    if (
      tasks.items.some(
        (item) =>
          item.automation?.roleId === previous!.id || item.mentionIds?.includes(previous!.id),
      )
    )
      throw Error("角色仍被任务引用，请归档角色");
    const current = useHub.getState();
    if (current.roles.find((r) => r.id === args.id) !== previous)
      throw Error("角色已更新，请重新读取");
    current.update({ roles: current.roles.filter((r) => r.id !== args.id) });
    try {
      await useHub.getState().save();
    } catch (error) {
      const latest = useHub.getState();
      if (!latest.roles.some((r) => r.id === args.id)) {
        latest.update({ roles: [...latest.roles, previous!] });
        await useHub
          .getState()
          .save()
          .catch(() => {});
      }
      throw error;
    }
    return { deleted: true };
  }
  if (method !== "role_create" && method !== "role_update") throw Error("未知角色操作");
  const patch = args.role as Partial<Role> | undefined;
  const role: Role = {
    id: String(args.id),
    name: "",
    identity: "",
    color: "#64748b",
    agentId: session.agentId,
    profileId: session.profileId,
    nativeModel: session.nativeModel,
    reasoningEffort: session.reasoningEffort,
    providerInstanceId: session.providerInstanceId,
    ...previous,
    ...patch,
    ...(typeof args.archived === "boolean"
      ? { archivedAt: args.archived ? Date.now() : undefined }
      : {}),
  };
  if ((!previous || patch) && (!role.name.trim() || !role.identity.trim()))
    throw Error("请填写角色名称和职责");
  if (
    !previous ||
    ["agentId", "profileId", "providerInstanceId", "nativeModel", "reasoningEffort"].some(
      (key) => patch && key in patch,
    )
  ) {
    const agent = hub.agents.find((a) => a.id === role.agentId);
    if (!agent || !hub.detections.some((d) => d.id === role.agentId && d.installed))
      throw Error("角色执行器不可用");
    instanceAgent(agent, hub.providerInstances, role.providerInstanceId);
    if (
      role.profileId &&
      (!hub.profiles.some((p) => p.id === role.profileId) || agent.protocol === "acp")
    )
      throw Error("角色模型配置不可用");
  }
  if (patch?.mentionIds?.some((id) => !hub.resources.some((r) => r.id === id)))
    throw Error("角色引用的资源不存在，请先查询资源");
  const saved = await saveRole(role);
  return { role: saved, revision: await revision(saved) };
}
