export interface AgentCommand {
  id: string;
  name: string;
  description: string;
  prompt?: string;
  native?: boolean;
}
export function builtinCommands(protocol?: string): AgentCommand[] {
  return [
    {
      id: "command:goal",
      name: "goal",
      description: "设置持续执行的目标 · /goal 目标内容",
    },
    {
      id: "command:loop",
      name: "loop",
      description: "循环执行任务 · /loop 5m 任务内容",
    },
    { id: "command:new", name: "new", description: "开始一个新的会话" },
    {
      id: "command:status",
      name: "status",
      description: "查看当前 Agent、模型和任务状态",
    },
    ...(protocol === "codex" || protocol === "claude"
      ? [
          {
            id: "command:compact",
            name: "compact",
            description: "压缩当前 Agent 的会话上下文",
            native: true,
          },
        ]
      : []),
    ...(protocol === "codex"
      ? [
          {
            id: "command:review",
            name: "review",
            description: "让 Codex 审查当前项目的未提交变更",
            native: true,
          },
        ]
      : []),
  ];
}
export function expandCommand(text: string, commands: AgentCommand[]) {
  const match = text.trim().match(/^\/([^\s]+)(?:\s+([\s\S]*))?$/);
  if (!match) return text;
  const command = commands.find((c) => c.name === match[1] && c.prompt);
  if (!command?.prompt) return text;
  const args = match[2] || "";
  const content = command.prompt.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n/, "");
  return (
    content.replace(/\$ARGUMENTS|\$([1-9])\b/g, (token, n) =>
      token === "$ARGUMENTS" ? args : args.split(/\s+/)[Number(n) - 1] || "",
    ) +
    (args && !content.includes("$ARGUMENTS") && !/\$[1-9]\b/.test(content)
      ? `\n\n${args}`
      : "")
  );
}
