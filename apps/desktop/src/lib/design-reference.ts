import type { Session } from "./types";
export const designMention = (id: string) => `design:${id}`;
export const designReferenceId = (id: string) =>
  id.startsWith("design:") ? id.slice(7) : undefined;
export function designReferenceInstructions(
  session: Session,
  mentions: string[],
) {
  const ids = new Set(mentions.map(designReferenceId).filter(Boolean));
  const references =
    session.pluginContexts?.filter((r) => ids.has(r.id) && r.scope.projectId) ||
    [];
  if (!references.length) return "";
  return `用户引用的 Design 节点：${JSON.stringify(references.map((r) => ({ reference: r.id, label: r.label, nodeId: r.scope.nodeId, projectId: r.scope.projectId })))}。按用户要求直接编辑 Design 插件画布。先 tools_search 查询 design，再 tools_load 加载 design_document 和 design_edit；读取最新 revision 后编辑实际节点，遵守引用权限，每次操作使用唯一 commandId，完成后重新读取验证。不要生成网页或 HTML 来替代设计稿。`;
}
