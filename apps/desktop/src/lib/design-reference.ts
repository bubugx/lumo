import type { Session } from "./types";
export const designMention = (id: string) => `design:${id}`;
export const designReferenceId = (id: string) =>
  id.startsWith("design:") ? id.slice(7) : undefined;
export function designReferenceInstructions(session: Session, mentions: string[]) {
  const ids = new Set(mentions.map(designReferenceId).filter(Boolean));
  const references =
    session.pluginContexts?.filter((r) => ids.has(r.id) && r.scope.projectId) || [];
  if (!references.length) return "";
  const nodes = references.map((r) => ({
    reference: r.id,
    label: r.label,
    nodeId: r.scope.nodeId,
    projectId: r.scope.projectId,
  }));
  return `## 引用的 Design 节点\n${JSON.stringify(nodes)}\n用 tools_search 查找 design 模块，再用 tools_load 加载 design_document，通过 tools_read 读取节点和最新 revision。用户要求编辑时，用 tools_load 加载 design_edit，在引用权限内通过 tools_call 执行，每次编辑用唯一 commandId，完成后重新读取验证。`;
}
