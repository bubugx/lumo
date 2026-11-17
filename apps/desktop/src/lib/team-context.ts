import type { Session } from './types';
import { visibleTeamText } from './team';
/** Immutable team objective plus bounded history. Live member tool transcripts
 * are supplied by host handoffs, never baked into every member template. */
export function teamObjectiveContext(session: Session): string {
  const index = session.messages.findIndex(m => m.id === session.teamRun?.userMessageId);
  const objective = index >= 0 ? session.messages[index] : session.messages.filter(m=>m.role==='user').at(-1);
  const text = (m: Session['messages'][number]) => m.blocks.filter(b=>b.type==='text').map(b=>b.text).join('\n');
  const history = session.messages.slice(0, Math.max(0,index)).filter(m=>m.role==='user'||m.role==='assistant').map(m=>`${m.role==='user'?'用户':'成员已公开结果'}：${visibleTeamText(text(m))}`).join('\n\n').slice(-12000);
  return `此前公开对话背景（按需参考）：\n${history}\n\n群组原始目标（完整）：\n${objective ? text(objective) : ''}\n\n本轮任务由宿主在下文安排，已完成结果从交接中按需读取核验。`;
}
