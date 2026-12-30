export type ToolJob = {
  sessionId: string;
  commandId: string;
  claim: string;
  request: {
    reference: string;
    scope: Record<string, unknown>;
    tool: string;
    input: unknown;
    readOnly: boolean;
  };
};

/** Keep mutation classification independent of transport and UI. Batch operations
 * can write even when their individual items look like reads. */
export function mutatesPluginState(method: string): boolean {
  return (
    [
      "storage.set",
      "tasks.propose",
      "notifications.send",
      "sidebar.setBadge",
      "concierge.push",
      "storage.delete",
      "storage.batch",
      "knowledge.save",
      "knowledge.pickSources",
      "figma.connect",
      "figma.disconnect",
    ].includes(method) ||
    method.startsWith("composer.") ||
    method.startsWith("agent.") ||
    (method.startsWith("design.") && !["design.get", "design.list"].includes(method))
  );
}

export async function authorizeRuntimeRequest(
  method: string,
  args: Record<string, unknown>,
  runtimeOnly: boolean,
  job: ToolJob | null,
  authorize: (job: ToolJob) => Promise<unknown>,
): Promise<void> {
  if (!runtimeOnly || method === "tools.respond") return;
  if (method.startsWith("execution.")) throw Error("执行分析能力只允许用户在交互面板中调用");
  if (mutatesPluginState(method) && (!job || job.request.readOnly))
    throw Error("当前工具没有写入授权");
  if (!job) return;
  await authorize(job);
  if (
    method.startsWith("design.") &&
    (method === "design.list" || args.projectId !== job.request.scope.projectId)
  )
    throw Error("只能操作此次工具授权的设计项目");
}
