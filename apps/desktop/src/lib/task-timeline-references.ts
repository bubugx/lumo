import { taskInboxWorkspaceIds, type TaskInboxItem } from "@lumo/protocol/task-inbox";
import { a2aMentions } from "./a2a";
import { call, desktop } from "./bridge";
import { composerReferenceSources } from "./composer-references";
import { deviceTargets } from "./device-conversation";
import { lumoMention } from "./lumo-guide";
import { resourceMentions, type MentionCandidate, type MentionSource } from "./mention-suggestions";
import { projectResourcePaths, projectRoots } from "./projects";
import { callableRoles } from "./role-mode";
import { sessionMentionSource } from "./session-mentions";
import { useHub } from "./store";
import { workflowAssistantEnabled, WORKFLOW_CAPTURE } from "./workflow-authoring";
import { listWorkflows, workflowEnabled, WORKFLOW_MENTION } from "./workflows";

type SourceDescriptor = Pick<MentionSource, "id" | "label">;
export type TaskTimelineReferenceCatalog = {
  members: MentionCandidate[];
  resources: MentionCandidate[];
  sources: SourceDescriptor[];
};

function taskScope(item: TaskInboxItem) {
  const hub = useHub.getState();
  const session = hub.sessions.find((entry) => entry.id === item.sessionId);
  const ids = taskInboxWorkspaceIds(item);
  const projects = hub.workspaces.filter((project) => ids.includes(project.id));
  const workDirectories = [session?.directory, item.workspacePath].flatMap((path) =>
    path ? [path] : [],
  );
  return {
    session,
    resourcePaths: [...new Set([...workDirectories, ...projects.flatMap(projectResourcePaths)])],
    directories: [
      ...new Set([
        ...workDirectories,
        ...projects.flatMap((p) => projectRoots(p).map((r) => r.path)),
      ]),
    ],
  };
}

export function taskTimelineReferenceSources(item: TaskInboxItem): MentionSource[] {
  const hub = useHub.getState();
  const { directories } = taskScope(item);
  return [
    sessionMentionSource(undefined, useHub.getState),
    ...composerReferenceSources(hub.plugins),
    ...(desktop ? directories : []).map((cwd) => ({
      id: `workspace-files:${cwd}`,
      label:
        directories.length === 1
          ? "项目文件与目录"
          : cwd.split(/[\\/]/).filter(Boolean).at(-1) || "项目文件与目录",
      search: (query: string, offset: number, limit: number) =>
        call<MentionCandidate[]>("search_project_files", { cwd, query, offset, limit }),
    })),
  ];
}

export async function taskTimelineReferenceCatalog(
  item: TaskInboxItem,
): Promise<TaskTimelineReferenceCatalog> {
  const { session, resourcePaths } = taskScope(item);
  const hub = useHub.getState();
  const workflowList = desktop && workflowEnabled(hub) ? listWorkflows(call).catch(() => []) : [];
  const [workflows] = await Promise.all([workflowList, hub.scan(resourcePaths)]);
  const state = useHub.getState();
  return {
    members: callableRoles(state.roles, state.detections).map(
      ({ id, name, avatar, color, identity }) => ({
        id,
        name,
        avatar,
        color,
        kind: "role",
        description: identity.slice(0, 200),
      }),
    ),
    resources: [
      lumoMention,
      ...a2aMentions(state.agents),
      { id: "team:auto", name: "team", kind: "team", description: "团队协作" },
      ...(session && desktop && workflowAssistantEnabled(state)
        ? [{ id: WORKFLOW_CAPTURE, name: "需求整理", kind: "workflow" }]
        : []),
      ...workflows.map((workflow) => ({
        id: WORKFLOW_MENTION + workflow.id,
        name: workflow.name,
        kind: "workflow",
        description: workflow.description,
      })),
      ...(session && !session.deviceTask ? deviceTargets(session) : [])
        .filter((target) => target.online && target.supported)
        .map((target) => ({
          id: `device:${target.deviceId}`,
          name: target.deviceName,
          kind: "device",
        })),
      ...resourceMentions(state.resources, ...resourcePaths, state.libraryRoot),
    ],
    sources: taskTimelineReferenceSources(item).map(({ id, label }) => ({ id, label })),
  };
}
