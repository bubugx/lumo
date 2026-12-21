import type { Message } from "./types";

const invalidArgumentCode = /\bINVALID_ARGUMENT\b/;
const invalidArgument = /\bINVALID_ARGUMENT\b|\bRequest contains an invalid argument\b/i;
const fieldPath = /^[a-z_]\w*(?:\[\d{1,8}\])*(?:\.[a-z_]\w*(?:\[\d{1,8}\])*)*$/i;

function invalidArgumentFields(details: unknown): string[] {
  const fields = new Set<string>();
  if (!Array.isArray(details)) return [];
  for (const detail of details) {
    if (
      detail?.["@type"] !== "type.googleapis.com/google.rpc.BadRequest" ||
      !Array.isArray(detail.fieldViolations)
    )
      continue;
    for (const violation of detail.fieldViolations) {
      const field = violation?.field;
      if (typeof field === "string" && field.length <= 120 && fieldPath.test(field))
        fields.add(field);
      if (fields.size === 5) return [...fields];
    }
  }
  return [...fields];
}

export function agentFailureText(error: unknown): string {
  return failureText(error, 8);
}

function failureText(error: unknown, depth: number, invalidOnly = false): string {
  if (!depth) return "";
  if (typeof error === "string") {
    try {
      return failureText(JSON.parse(error), depth - 1, invalidOnly);
    } catch {
      return !invalidOnly || invalidArgument.test(error) ? error : "";
    }
  }
  if (error && typeof error === "object") {
    const value = error as Record<string, unknown>;
    const message = typeof value.message === "string" ? value.message : "";
    if (
      value.status === "INVALID_ARGUMENT" ||
      value.code === "INVALID_ARGUMENT" ||
      invalidArgument.test(message)
    ) {
      const fields = invalidArgumentFields(value.details);
      const diagnostic = invalidArgumentCode.test(message)
        ? message
        : ["INVALID_ARGUMENT", message].filter(Boolean).join(" · ");
      return fields.length ? `${diagnostic}（涉及字段 ${fields.join("、")}）` : diagnostic;
    }
    // ACP may wrap a provider rejection in the data of a JSON-RPC error.
    for (const nested of [value.error, value.data, value.details]) {
      const diagnostic = failureText(nested, depth - 1, true);
      if (diagnostic) return diagnostic;
    }
    if (!invalidOnly) {
      if (!message && value.error) return failureText(value.error, depth - 1);
      if (typeof value.message === "string") return message;
    }
  }
  return invalidOnly || error == null ? "" : JSON.stringify(error);
}

export function agentFailureGuidance(
  diagnostic: string | undefined,
  hasToolActivity = false,
): string | undefined {
  if (!diagnostic || !invalidArgument.test(diagnostic)) return;
  return hasToolActivity
    ? "模型服务在本次执行过程中拒绝了请求。请先核对执行记录和文件变更，再根据下方诊断调整请求并继续。"
    : "模型服务拒绝了本次请求。请根据下方诊断检查模型配置、附件或工具参数，再重试。";
}

export function agentHealthLabel(message: Pick<Message, "agentHealth">): string | undefined {
  const state = message.agentHealth?.state;
  return state
    ? (
        {
          retrying: "模型连接重试中",
          model_wait: "等待模型响应",
          compacting: "正在整理上下文",
          checkpoint: "正在阶段交接",
          tool_wait: "等待工具返回",
          stopped_pending_record: "已停止，等待保存记录",
        } as Record<string, string>
      )[state]
    : undefined;
}
