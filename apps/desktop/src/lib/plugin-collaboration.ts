import type { Role, Session } from "./types";
import { visibleTeamText } from "./team";
import { teamActivities } from "./team-activity";
import type { SessionDelivery } from "./session-deliveries";
import { executionProjection, type CollaborationProjectionContext } from "./collaboration-data";

/** Session-scoped projection: no credentials, provider configuration or role prompts. */
export function collaborationSnapshot(
  session: Session | undefined,
  roles: Role[],
  resources: SessionDelivery[] = [],
  context: CollaborationProjectionContext = {},
) {
  if (!session) return null;
  const execution = executionProjection(session, roles, context);
  if (session.mode !== "team" && !execution.remoteTasks.length) return null;
  const run = session.teamRun;
  const nextRun =
    session.execution?.kind === "loop" && session.execution.status === "active"
      ? session.execution.nextRun
      : undefined;
  const ids = new Set([
    ...(run?.selectionMode === "auto" ? [] : session.roleIds),
    ...(run?.memberIds || []),
    ...(run?.tasks.map((t) => t.roleId) || []),
    ...(run ? [run.coordinatorId] : []),
  ]);
  return {
    version: 2,
    availableRoleCount: run?.availableRoleIds?.length || roles.length,
    session: { id: session.id, name: session.name },
    devices: execution.devices,
    attempts: execution.attempts,
    actionRequests: execution.actionRequests,
    handoffs: execution.handoffs,
    manifests: execution.manifests,
    integration: execution.integration,
    capabilities: {
      exactExecutionNavigation: true,
      actions: [
        "focus",
        "supplement",
        "reconcile",
        "source-session",
        "changes",
        "artifact",
        "manage-role",
      ],
    },
    resources,
    roles: [
      ...[...ids].map((id) => {
        const role = roles.find((r) => r.id === id);
        return {
          id,
          name: role?.name || "已移除成员",
          color: role?.color || "#b8a3cd",
          manageable: !!role,
        };
      }),
      ...execution.remoteRoles,
    ],
    run: run
      ? {
          id: run.id,
          status: run.status,
          coordinatorId: run.coordinatorId,
          detail: run.detail,
          selectionMode: run.selectionMode,
          context: run.context,
          nextRun,
          planning: run.governance
            ? {
                kind: run.governance.kind,
                complexity: run.governance.complexity,
                brief: run.governance.brief,
                reason: run.governance.reason,
                reviewerId: run.governance.reviewerId,
              }
            : undefined,
          tasks: [
            ...run.tasks.map((t) => ({
              id: t.id,
              roleId: t.roleId,
              title: t.title,
              instruction: t.instruction,
              contextSources: t.contextSources,
              phase: t.phase,
              stage: t.stage,
              status: t.status,
              dependsOn: t.dependsOn,
              dependencyCount: t.dependencyCount,
              handoffFrom: t.handoffFrom,
              handoffCount: t.handoffCount,
              waitingReason: t.waitingReason,
              messageId: t.messageId,
              attemptId: execution.localAttempts.get(t.id)?.id,
              deviceId: "local",
              deviceName: "本机",
            })),
            ...execution.remoteTasks,
          ],
          timeline: run.timeline || [],
          requirements: run.requirements || [],
          artifacts: run.governance?.artifacts || [],
          review: run.review
            ? {
                verdict: run.review.verdict,
                evidence: run.review.evidence,
                checks: run.review.checks,
              }
            : undefined,
        }
      : execution.remoteTasks.length
        ? {
            id: `devices:${session.id}`,
            status: execution.remoteTasks.some(
              (t) => t.status === "running" || t.status === "pending",
            )
              ? "active"
              : execution.remoteTasks.some((t) => t.status === "error")
                ? "error"
                : "complete",
            coordinatorId: "",
            tasks: execution.remoteTasks,
            timeline: [],
            requirements: [],
            artifacts: [],
          }
        : null,
    activities: run
      ? teamActivities(session, roles).map(({ avatar, agentId, ...activity }) => activity)
      : [],
    messages: session.messages
      .filter(
        (m) => !run || m.teamRunId === run.id || m.id === run.userMessageId || !!m.deviceExecution,
      )
      .map((m) => ({
        id: m.id,
        roleId: m.roleId,
        role: m.role,
        name: m.name,
        taskId: m.deviceExecution?.taskId || m.teamTaskId,
        attemptId: m.runId || m.deviceExecution?.taskId,
        time: m.time,
        finishedAt: m.finishedAt,
        status: m.status,
        mentionIds: m.mentionIds || [],
        text: visibleTeamText(
          m.blocks
            .filter((b) => b.type === "text")
            .map((b) => b.text)
            .join("\n"),
        ),
        health: m.agentHealth,
        configuration: m.agentConfiguration,
        roleExecution: m.roleExecution,
        // Tool arguments, full command lines and thinking blocks stay in the conversation.
        tools: m.blocks
          .filter((b) => b.type === "tool")
          .map((t) => ({ id: t.id, name: t.title || "工具", status: t.status })),
      })),
  };
}
