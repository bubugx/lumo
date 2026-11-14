import type { Role, Session } from './types';
import { visibleTeamText } from './team';
import { teamActivities } from './team-activity';

/** Session-scoped projection: no credentials, provider configuration or role prompts. */
export function collaborationSnapshot(session: Session | undefined, roles: Role[]) {
  if (!session || session.mode !== 'team') return null;
  const run = session.teamRun;
  const ids = new Set([...session.roleIds, ...(run?.memberIds || []), ...(run?.tasks.map(t => t.roleId) || []), ...(run ? [run.coordinatorId] : [])]);
  return {
    version: 1,
    session: { id: session.id, name: session.name },
    roles: [...ids].map(id => { const role = roles.find(r => r.id === id); return {id, name: role?.name || '已移除成员', color: role?.color || '#b8a3cd'}; }),
    run: run ? {
      id: run.id, status: run.status, coordinatorId: run.coordinatorId, detail: run.detail,
      tasks: run.tasks.map(t => ({id:t.id, roleId:t.roleId, title:t.title, instruction:t.instruction, phase:t.phase, status:t.status, dependsOn:t.dependsOn, handoffFrom:t.handoffFrom, waitingReason:t.waitingReason, messageId:t.messageId})),
      timeline: run.timeline || [],
      artifacts: run.governance?.artifacts || [],
      review: run.review ? { verdict: run.review.verdict, evidence: run.review.evidence, checks: run.review.checks } : undefined,
    } : null,
    activities: run ? teamActivities(session, roles).map(({avatar, agentId, ...activity}) => activity) : [],
    messages: session.messages.filter(m => !run || m.teamRunId === run.id || m.id === run.userMessageId).map(m => ({
      id:m.id, roleId:m.roleId, role:m.role, name:m.name, taskId:m.teamTaskId, time:m.time,
      finishedAt:m.finishedAt, status:m.status, mentionIds:m.mentionIds || [], text:m.blocks.filter(b => b.type === "text").map(b => visibleTeamText(b.text)).join("\n"),
      // Tool arguments, full command lines and thinking blocks stay in the conversation.
      tools:m.blocks.filter(b => b.type === "tool").map(t => ({id:t.id, name:t.title || "工具", status:t.status})),
    })),
  };
}
