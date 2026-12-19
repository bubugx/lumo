// Deterministic workloads shared by scroll, navigation and startup measurements.
// The final assistant answer stays visible even with every tool panel collapsed.
export function historyShape(messages = 96, toolCount = 24) {
  return Array.from({ length: messages }, (_, i) => ({
    role: i % 2 ? "assistant" : "user",
    blocks:
      i % 2
        ? [
            ...Array.from({ length: toolCount }, (_, j) => ({
              type: "tool",
              length: 4096 + ((i * 137 + j * 353) % 6144),
            })),
            { type: "text", length: 280 },
          ]
        : [{ type: "text", length: 72 }],
  }));
}

export function historySessions(count) {
  return Array.from({ length: count }, (_, i) => ({
    id: "qa-shape-" + i,
    name: "合成历史 " + i,
    agentId: "codex",
    profileId: "",
    workspaceId: "",
    directory: "",
    nativeIds: {},
    created: 1,
    mode: "single",
    roleIds: [],
    status: "idle",
    messages: historyShape(12, 36).map((m, j) => ({
      id: "qa-shape-message-" + i + "-" + j,
      role: m.role,
      name: m.role === "user" ? "用户" : "Agent",
      time: j + 1,
      status: "completed",
      agentId: "codex",
      profileId: "",
      runId: m.role === "assistant" ? "qa-run-" + i + "-" + j : undefined,
      blocks: m.blocks.map((b, k) => ({
        id: "b-" + i + "-" + j + "-" + k,
        type: b.type,
        title: b.type === "tool" ? "run_command" : undefined,
        status: "completed",
        text:
          b.type === "tool"
            ? JSON.stringify({
                type: "commandExecution",
                command: "synthetic command",
                aggregatedOutput: "x".repeat(b.length),
              })
            : "合成验收消息。",
      })),
    })),
  }));
}
