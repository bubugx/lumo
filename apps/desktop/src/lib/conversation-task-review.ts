import { useEffect } from "react";
import {
  inboxCollaborationTaskId,
  taskInboxStage,
  type TaskInboxItem,
} from "@lumo/protocol/task-inbox";
import { computerObjectId } from "./computer-identity";
import { refreshComputerTasks, useComputerTasks } from "./computer-tasks";
import { useComputerConnection, useComputerWorkspace } from "./computer-workspace";
import { useTaskInbox } from "./task-inbox-state";
import { useTeamCollaboration } from "./team-collaboration";

function findReview(
  items: readonly TaskInboxItem[],
  sessionId: string,
  teamIds?: ReadonlySet<string>,
) {
  let accepted: TaskInboxItem | undefined;
  for (const item of items) {
    if (
      item.sessionId !== sessionId ||
      inboxCollaborationTaskId(item) !== undefined ||
      teamIds?.has(item.id) ||
      item.state !== "started" ||
      !item.runId ||
      item.executionLinked === false ||
      item.recordedStage ||
      item.controlPending ||
      item.management?.archivedAt
    )
      continue;

    const stage = taskInboxStage(item);
    if (stage === "review") return item;
    if (
      stage === "done" &&
      item.reviews?.some((review) => review.verdict === "accept" && review.runId === item.runId)
    )
      accepted ??= item;
  }
  return accepted;
}

export function useConversationTaskReview(
  sessionId?: string,
  deviceId?: string,
  enabled = true,
): TaskInboxItem | undefined {
  const bindings = useTeamCollaboration((state) => state.snapshot.bindings);
  const local = useTaskInbox((state) =>
    enabled && sessionId && !deviceId
      ? findReview(state.page.items, sessionId, new Set(bindings.map((binding) => binding.localId)))
      : undefined,
  );
  const remoteDevice = enabled && sessionId && deviceId ? deviceId : "";
  const authorized = useComputerWorkspace((state) =>
    state.computers.some(
      (computer) => computer.id === remoteDevice && computer.authorized !== false,
    ),
  );
  const connection = useComputerConnection(authorized ? remoteDevice : "");
  const available =
    connection?.authorization !== "revoked" &&
    connection?.snapshot.capabilities?.some(
      (capability) => capability === "desktop_workspace_v1" || capability === "task_inbox_v1",
    );
  const online = available && connection?.status === "connected";
  const version = connection?.snapshot.taskCenterVersion;
  const remoteSession =
    remoteDevice && sessionId && available ? computerObjectId(remoteDevice, sessionId) : "";
  const remote = useComputerTasks((state) => {
    const page = state.pages[remoteDevice]?.page;
    return remoteSession && page ? findReview(page.items, remoteSession) : undefined;
  });

  // Direct conversations also need task updates when the task board is closed.
  useEffect(() => {
    if (online) void refreshComputerTasks(remoteDevice).catch(() => {});
  }, [online, remoteDevice, version]);

  return local ?? remote;
}
