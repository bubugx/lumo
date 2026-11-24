/** Keep the user's visible message intact; only the Agent input is contextualized. */
export function taskGuidance(text: string, objective: string) {
  return `[执行中补充引导]\n继续完成正在执行的原任务及尚未完成的验收项，以下补充是对当前工作的引导和追加要求。除非用户明确取消、替换目标或要求只做某项，不得将原任务缩减为只处理最新消息；有冲突时按用户明确的新要求调整。保留已完成的修改，已完成且验证通过的事项不要重复执行；根据实际进展完成剩余内容，最后报告整体进展和未完成项。\n\n原任务：\n${objective}\n\n用户补充：\n${text}`;
}
