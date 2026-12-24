import type { RemoteComposerCatalog } from "@lumo/protocol/remote-types";
import type { Hub } from "./hub-types";
import type { Session } from "./types";
import { call } from "./bridge";
import { builtinCommands, type AgentCommand } from "./commands";
import { resourceInScope, resourceMentions } from "./mention-suggestions";
import { projectResourcePaths } from "./projects";
import { callableRoles } from "./role-mode";
import { lumoMention } from "./lumo-guide";
import { useHub } from "./store";

type Scope = Pick<Session, "agentId" | "workspaceId" | "directory">;
const commands = new Map<string, { at: number; value: Promise<AgentCommand[]> }>();
export async function remoteComposer(hub: Hub, scope: Scope, refresh = false) {
  const agent = hub.agents.find((agent) => agent.id === scope.agentId);
  if (!agent) throw Error("执行器已移除，请重新选择");
  const workspace = hub.workspaces.find(
    (workspace) => workspace.id === scope.workspaceId && !workspace.hidden,
  );
  if (scope.workspaceId && !workspace) throw Error("项目已移除，请重新选择");
  const cwd = scope.directory || workspace?.path;
  const roots = workspace ? projectResourcePaths(workspace) : cwd ? [cwd] : [];
  await hub.scan(roots);
  const current = useHub.getState();
  const key = JSON.stringify([cwd, agent.protocol]);
  let saved = commands.get(key);
  if (refresh || !saved || Date.now() - saved.at >= 60000) {
    const value = cwd
      ? call<AgentCommand[]>("agent_commands", { cwd, protocol: agent.protocol }).catch((error) => {
          commands.delete(key);
          throw error;
        })
      : Promise.resolve([]);
    saved = { at: Date.now(), value };
    if (commands.size >= 32) commands.delete(commands.keys().next().value!);
    commands.set(key, saved);
  }
  const base = builtinCommands(agent.protocol);
  const allCommands = [
    ...base,
    ...(await saved.value),
    ...(hub.reportedCommands[agent.id] || []),
  ].filter((item, index, items) => items.findIndex((other) => other.name === item.name) === index);
  const roles = callableRoles(hub.roles, hub.detections);
  // Managed project homes may sit inside the global library.
  const otherHomes = current.workspaces.flatMap((project) =>
    project.id !== workspace?.id && project.homePath ? [project.homePath] : [],
  );
  const resources = current.resources.filter(
    (resource) => !resourceInScope(resource, ...otherHomes),
  );
  const mentions = [
    lumoMention,
    ...roles.map(({ id, name, identity }) => ({
      id,
      name,
      kind: "role",
      description: identity.slice(0, 200),
    })),
    ...(roles.length
      ? [{ id: "team:auto", name: "team", kind: "team", description: "启动团队协作" }]
      : []),
    ...resourceMentions(resources, ...roots, current.libraryRoot),
  ];
  const catalog: RemoteComposerCatalog = {
    mentions: mentions.map(({ id, name, kind, description }) => ({
      id,
      name,
      kind,
      description: description?.slice(0, 200),
    })),
    commands: allCommands.map(({ id, name, description, native }) => ({
      id,
      name,
      description: description.slice(0, 200),
      native,
    })),
  };
  return { catalog, commands: allCommands };
}
export function remoteMentionIds(value: unknown, catalog: RemoteComposerCatalog): string[] {
  if (
    !Array.isArray(value) ||
    value.length > 30 ||
    value.some((id) => typeof id !== "string" || !catalog.mentions.some((item) => item.id === id))
  )
    throw Error("引用内容已变更，请刷新建议后重新选择");
  return [...new Set(value)];
}
