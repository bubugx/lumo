import { chineseCopy, type Translate } from "./localization.ts";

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
const activityLabels: Readonly<Record<string, string>> = {
  思考摘要: "Reasoning summary",
  连接信息: "Connection details",
  更新执行计划: "Updated execution plan",
  查看图片: "View image",
  压缩了上下文: "Compacted context",
  已读取: "Read",
  已搜索: "Searched",
  运行命令: "Run command",
  修改文件: "Edit files",
  调用了工具: "Tool call",
  工具调用: "Tool call",
  执行计划: "Execution plan",
  命令: "Command",
  参数: "Arguments",
  错误: "Error",
  输出: "Output",
  退出码: "Exit code",
  详细信息: "Details",
};

export function activityLabelText(label: string, translate: Translate = chineseCopy) {
  return Object.hasOwn(activityLabels, label) ? translate(label, activityLabels[label]) : label;
}

export function activityLabel(
  block: ToolBlock,
  translate: Translate = chineseCopy,
): {
  label: string;
  detail: string;
  kind: "thought" | "log" | "compact" | "command" | "read" | "search" | "edit" | "plan" | "tool";
} {
  if (block.type === "thought") {
    const label =
      block.title && block.title !== "工具调用" && block.title !== "reasoning"
        ? activityLabelText(block.title, translate)
        : activityLabelText("思考摘要", translate);
    return { label, detail: "", kind: "thought" };
  }
  if (block.type === "log")
    return { label: activityLabelText("连接信息", translate), detail: "", kind: "log" };
  if (block.type === "plan")
    return { label: activityLabelText("更新执行计划", translate), detail: "", kind: "plan" };
  const data = dataFor(block);
  const type = String(data.type || "");
  if (type === "imageView" || toolImagePath(block))
    return {
      label: activityLabelText("查看图片", translate),
      detail: toolImagePath(block).split(/[\\/]/).pop() || "",
      kind: "tool",
    };
  if (type === "reasoning")
    return { label: activityLabelText("思考摘要", translate), detail: "", kind: "thought" };
  if (type === "contextCompaction")
    return { label: activityLabelText("压缩了上下文", translate), detail: "", kind: "compact" };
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
        label: activityLabelText("已读取", translate),
        detail: actions
          .map((a) => String(a.name || a.path || ""))
          .filter(Boolean)
          .join(translate("、", ", ")),
        kind: "read",
      };
    if (actions.length && actions.every((a) => a.type === "search" || a.type === "listFiles"))
      return {
        label: activityLabelText("已搜索", translate),
        detail: actions
          .map((a) => String(a.query || a.path || a.command || ""))
          .filter(Boolean)
          .join(translate("、", ", ")),
        kind: "search",
      };
    return {
      label: activityLabelText("运行命令", translate),
      detail: command.replace(/\s+/g, " ").trim(),
      kind: "command",
    };
  }
  if (type === "fileChange" || /edit|write|patch/i.test(name)) {
    const changes = Array.isArray(data.changes) ? (data.changes as { path?: string }[]) : [];
    return {
      label: activityLabelText("修改文件", translate),
      detail:
        changes
          .map((c) => c.path)
          .filter(Boolean)
          .join(translate("、", ", ")) || String(args.path || args.file_path || ""),
      kind: "edit",
    };
  }
  if (/read|file/i.test(name))
    return {
      label: activityLabelText("已读取", translate),
      detail: String(args.path || args.file_path || ""),
      kind: "read",
    };
  if (/search|grep|glob/i.test(name))
    return {
      label: activityLabelText("已搜索", translate),
      detail: String(args.pattern || args.query || ""),
      kind: "search",
    };
  if (type === "mcpToolCall")
    return {
      label: activityLabelText("调用了工具", translate),
      detail: [data.server, data.tool].filter(Boolean).join(" · "),
      kind: "tool",
    };
  return {
    label:
      block.title === "工具调用"
        ? activityLabelText("调用了工具", translate)
        : activityLabelText(block.title || "调用了工具", translate),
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
export function activityDetails(
  block: ToolBlock,
  translate: Translate = chineseCopy,
): { label: string; text: string }[] {
  const data = dataFor(block),
    { kind, label } = activityLabel(block, translate);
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
    return text.trim() ? [{ label: activityLabelText("连接信息", translate), text }] : [];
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
    return text ? [{ label: activityLabelText("执行计划", translate), text }] : [];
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
  if (command) sections.push({ label: activityLabelText("命令", translate), text: command });
  else if (input && (typeof input === "string" || Object.keys(input).length))
    sections.push({ label: activityLabelText("参数", translate), text: contentText(input) });
  if (output)
    sections.push({
      label:
        data.is_error || data.error
          ? activityLabelText("错误", translate)
          : activityLabelText("输出", translate),
      text: output,
    });
  if (data.exitCode != null)
    sections.push({ label: activityLabelText("退出码", translate), text: String(data.exitCode) });
  if (!sections.length && Object.keys(data).length)
    sections.push({
      label: activityLabelText("详细信息", translate),
      text: JSON.stringify(data, null, 2),
    });
  if (!sections.length && block.text.trim())
    sections.push({ label: activityLabelText("输出", translate), text: block.text });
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
