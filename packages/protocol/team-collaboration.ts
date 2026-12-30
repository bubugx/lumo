/** Cross-person collaboration. Native task execution remains owned by each member's Host. */
export type CollaborationRole = "owner" | "admin" | "member";
export type CollaborationStage = "offered" | "clarify" | "ready" | "running" | "review" | "done";
export type CollaborationProfile = { name: string; avatar?: string | null };
export type CollaborationMember = CollaborationProfile & {
  id: string;
  role: CollaborationRole;
  accessDisabled?: boolean;
  updatedAt: number;
};
export type CollaborationTeam = {
  id: string;
  name: string;
  members: CollaborationMember[];
  groups: string[];
  types: string[];
};
export type CollaborationMessage = { id: string; author: string; text: string; at: number };
export type CollaborationThread = {
  id: string;
  anchor: string;
  title: string;
  blocking: boolean;
  resolved: boolean;
  messages: CollaborationMessage[];
  conclusion?: string;
};
export type CollaborationDelivery = {
  version: number;
  author: string;
  summary: string;
  artifacts: string[];
  at: number;
  verdict?: "accept" | "rework";
  feedback?: string;
};
export type CollaborationDeliveryDraft = {
  summary: string;
  artifacts: { id: string; name: string; url?: string | null; size?: number | null }[];
  omitted?: number;
};
export type CollaborationDeliveryFilePage = {
  name: string;
  bytes: number;
  data: string;
  nextOffset: number | null;
};

export function teamDeliveryFileName(artifact: string) {
  return /^lumo-team-file:[\w-]+\/[a-f0-9]{64}\/([^/\\]+)$/.exec(artifact)?.[1];
}

export async function readTeamDeliveryFile(
  pageAt: (offset: number) => Promise<CollaborationDeliveryFilePage>,
) {
  const chunks: ArrayBuffer[] = [];
  let offset = 0;
  let size: number | undefined;
  for (;;) {
    const page = await pageAt(offset);
    const chunk = Uint8Array.from(atob(page.data), (char) => char.charCodeAt(0));
    size ??= page.bytes;
    const end = offset + chunk.length;
    if (
      page.bytes !== size ||
      end > size ||
      (page.nextOffset === null ? end !== size : page.nextOffset !== end || end <= offset)
    ) {
      throw Error("交付文件读取中断");
    }
    chunks.push(chunk.buffer);
    if (page.nextOffset === null) return { chunks, name: page.name };
    offset = page.nextOffset;
  }
}
export type CollaborationContextGrant = {
  id: string;
  title: string;
  source: string;
  reader: string;
  expires: number;
};
export type CollaborationContextSource = { id: string; revision: number; text: string };
export type CollaborationTask = {
  id: string;
  teamId: string;
  parentId?: string;
  title: string;
  instruction: string;
  group: string;
  type: string;
  createdBy: string;
  assigner: string;
  assignee: string;
  reviewer: string;
  stage: CollaborationStage;
  revision: number;
  updatedAt: number;
  progress?: string;
  summaryOnly?: boolean;
  contexts?: CollaborationContextGrant[];
  deliveries: CollaborationDelivery[];
  threads: CollaborationThread[];
  events: CollaborationMessage[];
};
export type CollaborationSnapshot = {
  memberId: string;
  teams: CollaborationTeam[];
  tasks: CollaborationTask[];
};
export type CollaborationBinding = {
  taskId: string;
  localId: string;
  mode: "execution" | "outgoing";
};
export const memberTeamTasksCapability = "member_team_tasks_v1";
export const memberTeamDeliveryCapability = "member_team_delivery_v1";
export const memberTeamTaskPageSize = 30;
export type CollaborationTaskSummary = Pick<
  CollaborationTask,
  | "id"
  | "teamId"
  | "parentId"
  | "title"
  | "group"
  | "type"
  | "assigner"
  | "assignee"
  | "reviewer"
  | "stage"
  | "revision"
  | "updatedAt"
  | "summaryOnly"
>;
export type CollaborationTaskFilter = "all" | "assigned" | "sent" | "action";
export type RemoteCollaborationPage = {
  enabled: boolean;
  connected: boolean;
  memberId: string;
  profileName?: string;
  error?: string;
  teams: Pick<CollaborationTeam, "id" | "name">[];
  team?: CollaborationTeam;
  accessDisabled?: boolean;
  tasks: CollaborationTaskSummary[];
  total: number;
};
export type RemoteCollaborationTask = {
  task: Omit<CollaborationTask, "contexts">;
  parent?: Pick<CollaborationTask, "id" | "title">;
  children: Pick<CollaborationTask, "id" | "title" | "stage">[];
  localId?: string;
};
export type RemoteCollaborationReceipt = {
  teamId: string;
  taskId?: string;
  detail?: RemoteCollaborationTask;
};
export type CollaborationState = CollaborationSnapshot & {
  profile?: CollaborationProfile | null;
  bindings: CollaborationBinding[];
  enabled: boolean;
  connected: boolean;
  error?: string;
  syncedAt?: number;
};
export function teamsWithAccess(snapshot: CollaborationState) {
  if (!snapshot.enabled || !snapshot.memberId) return [];
  return snapshot.teams.filter((team) =>
    team.members.some((member) => member.id === snapshot.memberId && !member.accessDisabled),
  );
}

type TaskFields = {
  teamId: string;
  parentId?: string;
  title: string;
  instruction: string;
  group?: string;
  type?: string;
  assignee: string;
};
type TaskRevision = { taskId: string; revision: number };
export type CollaborationCommand = { commandId: string } & (
  | { action: "create-team"; name: string; memberName: string }
  | { action: "join"; code: string; memberName: string }
  | { action: "invite"; teamId: string }
  | { action: "member-role"; teamId: string; memberId: string; role: "member" | "admin" }
  | { action: "member-access"; teamId: string; memberId: string; enabled: boolean }
  | { action: "remove-member"; teamId: string; memberId: string }
  | { action: "leave-team"; teamId: string }
  | { action: "classification"; teamId: string; kind: "groups" | "types"; name: string }
  | ({ action: "create-task" } & TaskFields)
  | ({ action: "assign"; assignee: string } & TaskRevision)
  | ({ action: "accept" | "decline"; note?: string } & TaskRevision)
  | ({
      action: "progress";
      stage: "clarify" | "ready" | "running";
      summary?: string;
    } & TaskRevision)
  | ({ action: "deliver"; summary: string } & (
      { artifacts: string[] } | { artifactIds: string[] }
    ) &
      TaskRevision)
  | ({
      action: "review";
      verdict: "accept" | "rework";
      version: number;
      feedback?: string;
    } & TaskRevision)
  | ({
      action: "discuss";
      title: string;
      anchor: string;
      text: string;
      blocking: boolean;
    } & TaskRevision)
  | ({ action: "reply" | "resolve"; threadId: string; text: string } & TaskRevision)
  | ({ action: "classify-task"; group: string; type: string } & TaskRevision)
);
export type CollaborationCommandInput<T = CollaborationCommand> = T extends CollaborationCommand
  ? Omit<T, "commandId">
  : never;

export function matchesCollaborationTask(
  task: CollaborationTaskSummary,
  memberId: string,
  filter: CollaborationTaskFilter,
) {
  const assigned = task.assignee === memberId;
  if (filter === "assigned") return assigned;
  if (filter === "sent") return task.assigner === memberId && !assigned;
  if (filter === "action")
    return (
      (assigned && ["offered", "clarify", "ready"].includes(task.stage)) ||
      (task.reviewer === memberId && task.stage === "review")
    );
  return true;
}
export const emptyCollaboration = (): CollaborationState => ({
  memberId: "",
  tasks: [],
  teams: [],
  bindings: [],
  enabled: false,
  connected: false,
});
export function collaborationRoot(tasks: CollaborationTask[], task: CollaborationTask) {
  const byId = new Map(tasks.map((entry) => [entry.id, entry]));
  let root = task;
  const visited = new Set<string>();
  while (root.parentId && !visited.has(root.id)) {
    visited.add(root.id);
    const parent = byId.get(root.parentId);
    if (!parent || parent.teamId !== task.teamId) break;
    root = parent;
  }
  return root;
}
