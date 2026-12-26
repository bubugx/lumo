export interface ToolBlock {
  id: string;
  type: "text" | "thought" | "tool" | "plan" | "log";
  text: string;
  title?: string;
  status?: string;
  phase?: "commentary" | "partial_answer" | "final_answer";
  summary?: { label: string; detail: string };
  image?: boolean;
}
/** Only explicit image-view tool results are eligible for local image access. */
export function toolImagePath(block: ToolBlock): string {
  if (block.type !== "tool") return "";
  const data = dataFor(block);
  if (
    data.type !== "imageView" &&
    !/^(view_image|image_view)$/i.test(String(data.tool || data.name || block.title))
  )
    return "";
  const input = (data.input || data.arguments) as Record<string, unknown> | undefined;
  const path = data.path || input?.path;
  return typeof path === "string" ? path : "";
}
export function activityLabel(block: ToolBlock): {
  label: string;
  detail: string;
  kind: "thought" | "log" | "compact" | "command" | "read" | "search" | "edit" | "plan" | "tool";
} {
  if (block.type === "thought") {
    const label =
      block.title && block.title !== "工具调用" && block.title !== "reasoning"
        ? block.title
        : "思考摘要";
    return { label, detail: "", kind: "thought" };
  }
  if (block.type === "log") return { label: "连接信息", detail: "", kind: "log" };
  if (block.type === "plan") return { label: "更新执行计划", detail: "", kind: "plan" };
  const data = dataFor(block);
  const type = String(data.type || "");
  if (type === "imageView" || toolImagePath(block))
    return {
      label: "查看图片",
      detail: toolImagePath(block).split(/[\\/]/).pop() || "",
      kind: "tool",
    };
  if (type === "reasoning") return { label: "思考摘要", detail: "", kind: "thought" };
  if (type === "contextCompaction") return { label: "压缩了上下文", detail: "", kind: "compact" };
  const input = data.input || data.arguments || data.args || data.rawInput || {};
  let args = typeof input === "object" && input ? (input as Record<string, unknown>) : {};
  if (typeof input === "string") {
    try {
      args = JSON.parse(input);
    } catch {
      /* Some CLIs use plain text arguments. */
    }
  }
  const command = Array.isArray(data.command)
    ? data.command.join(" ")
    : String(data.command || args.command || args.cmd || "");
  const name = String(
    data.tool || data.toolName || data.name || data.kind || block.title || type || "工具调用",
  );
  if (type === "commandExecution" || /^(bash|shell|terminal|exec_command)$/i.test(name)) {
    const actions = Array.isArray(data.commandActions)
      ? (data.commandActions as Record<string, unknown>[])
      : [];
    if (actions.length && actions.every((a) => a.type === "read"))
      return {
        label: "已读取",
        detail: actions
          .map((a) => String(a.name || a.path || ""))
          .filter(Boolean)
          .join("、"),
        kind: "read",
      };
    if (actions.length && actions.every((a) => a.type === "search" || a.type === "listFiles"))
      return {
        label: "已搜索",
        detail: actions
          .map((a) => String(a.query || a.path || a.command || ""))
          .filter(Boolean)
          .join("、"),
        kind: "search",
      };
    return {
      label: "运行命令",
      detail: command.replace(/\s+/g, " ").trim(),
      kind: "command",
    };
  }
  if (type === "fileChange" || /edit|write|patch/i.test(name)) {
    const changes = Array.isArray(data.changes) ? (data.changes as { path?: string }[]) : [];
    return {
      label: "修改文件",
      detail:
        changes
          .map((c) => c.path)
          .filter(Boolean)
          .join("、") || String(args.path || args.file_path || ""),
      kind: "edit",
    };
  }
  if (/read|file/i.test(name))
    return {
      label: "已读取",
      detail: String(args.path || args.file_path || ""),
      kind: "read",
    };
  if (/search|grep|glob/i.test(name))
    return {
      label: "已搜索",
      detail: String(args.pattern || args.query || ""),
      kind: "search",
    };
  if (type === "mcpToolCall")
    return {
      label: "调用了工具",
      detail: [data.server, data.tool].filter(Boolean).join(" · "),
      kind: "tool",
    };
  return {
    label: block.title === "工具调用" ? "调用了工具" : block.title || "调用了工具",
    detail: "",
    kind: "tool",
  };
}

type ActivityData = Record<string, unknown>;
// Stream updates replace blocks. Cache parsing for the unchanged tool results
// shared by the timeline, floating activity, terminal history and mobile UI.
const parsedActivities = new WeakMap<ToolBlock, { text: string; data: ActivityData }>();
function dataFor(block: ToolBlock): ActivityData {
  const cached = parsedActivities.get(block);
  if (cached?.text === block.text) return cached.data;
  let data: ActivityData = {};
  try {
    const value = JSON.parse(block.text);
    data = value && typeof value === "object" && !Array.isArray(value) ? value : {};
  } catch {
    /* Non-JSON tool output remains readable. */
  }
  parsedActivities.set(block, { text: block.text, data });
  return data;
}
function contentText(value: unknown): string {
  if (typeof value === "string") {
    // Some ACP adapters wrap the actual output in a JSON string inside a text
    // content block. Decode just recognized envelopes, preserving plain JSON.
    if (/^\s*[[{]/.test(value)) {
      try {
        const decoded = JSON.parse(value);
        if (
          Array.isArray(decoded) ||
          (decoded &&
            typeof decoded === "object" &&
            (typeof decoded.content === "string" || typeof decoded.text === "string"))
        )
          return contentText(decoded.content ?? decoded.text ?? decoded);
      } catch {
        /* Output may simply begin with a brace. */
      }
    }
    return value;
  }
  if (Array.isArray(value))
    return value
      .map((v) => (typeof v === "string" ? v : contentText(v?.text ?? v?.content)))
      .filter(Boolean)
      .join("\n");
  return value == null ? "" : JSON.stringify(value, null, 2);
}
export function activityDetails(block: ToolBlock): { label: string; text: string }[] {
  const data = dataFor(block),
    { kind, label } = activityLabel(block);
  if (kind === "thought") {
    const text =
      contentText(data.summary || data.content || data.text) ||
      (data.type === "reasoning" ? "" : block.text);
    return text ? [{ label, text }] : [];
  }
  if (kind === "compact") return [];
  if (kind === "log") {
    const text = block.text
      .split("\n")
      .map((line) => {
        try {
          const v = JSON.parse(line);
          return contentText(v.text || v.message || v.error || v);
        } catch {
          return line;
        }
      })
      .join("\n");
    return text.trim() ? [{ label: "连接信息", text }] : [];
  }
  if (kind === "plan") {
    const steps = data.plan || data.entries;
    const text = Array.isArray(steps)
      ? steps
          .map(
            (s) =>
              `${s.status === "completed" ? "✓" : s.status === "in_progress" ? "◉" : "○"} ${s.step || s.content || ""}`,
          )
          .join("\n")
      : contentText(data.explanation || data);
    return text ? [{ label: "执行计划", text }] : [];
  }
  const input = data.input || data.arguments || data.args || data.rawInput;
  const args = typeof input === "object" && input ? (input as Record<string, unknown>) : {};
  const command = contentText(data.command || args.command || args.cmd);
  const result = data.result as { content?: { type?: string; text?: string }[] } | undefined;
  const mcpText =
    data.type === "mcpToolCall" &&
    Array.isArray(result?.content) &&
    result.content.some((item) => item?.type === "text" && typeof item.text === "string")
      ? result.content
      : undefined;
  const output = contentText(
    data.aggregatedOutput ??
      data.output ??
      mcpText ??
      data.result ??
      data.content ??
      data.rawOutput ??
      data.error,
  );
  const sections: { label: string; text: string }[] = [];
  if (command) sections.push({ label: "命令", text: command });
  else if (input && (typeof input === "string" || Object.keys(input).length))
    sections.push({ label: "参数", text: contentText(input) });
  if (output)
    sections.push({
      label: data.is_error || data.error ? "错误" : "输出",
      text: output,
    });
  if (data.exitCode != null) sections.push({ label: "退出码", text: String(data.exitCode) });
  if (!sections.length && Object.keys(data).length)
    sections.push({ label: "详细信息", text: JSON.stringify(data, null, 2) });
  if (!sections.length && block.text.trim()) sections.push({ label: "输出", text: block.text });
  return sections;
}
export function isToolActivity(block: ToolBlock): boolean {
  return block.type === "tool" && !["thought", "compact"].includes(activityLabel(block).kind);
}
export function activityFailed(block: ToolBlock): boolean {
  const data = dataFor(block);
  return (
    ["failed", "error", "declined", "denied"].includes(block.status || String(data.status)) ||
    data.is_error === true ||
    (typeof data.exitCode === "number" && data.exitCode !== 0)
  );
}
export function activityRunning(block: ToolBlock): boolean {
  return ["inProgress", "in_progress", "pending", "running"].includes(
    block.status || String(dataFor(block).status),
  );
}
/** A partial ACP update or Claude tool result updates the existing call. */
export function mergeToolActivity(
  previous: ToolBlock | undefined,
  id: string,
  incoming: ActivityData,
): ToolBlock {
  const before = previous ? dataFor(previous) : {};
  const data = { ...before, ...incoming };
  if (incoming.type === "tool_result") {
    data.type = before.type || "tool_result";
    data.status = incoming.is_error ? "failed" : "completed";
    data.output = incoming.content;
  }
  return {
    id,
    type: "tool",
    text: JSON.stringify(data, null, 2),
    title: String(
      data.title || data.command || data.name || previous?.title || data.type || "工具调用",
    ),
    status: String(data.status || previous?.status || ""),
  };
}
