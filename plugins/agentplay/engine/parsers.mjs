import { safeTool, inputValue, number, errorClass } from "./util.mjs";
export function jsonRows(text) {
  try {
    const value = JSON.parse(text);
    return Array.isArray(value)
      ? value
      : value.messages || value.history || value.events || [value];
  } catch {
    return text.split("\n").flatMap((line) => {
      try {
        return [JSON.parse(line)];
      } catch {
        return [];
      }
    });
  }
}
const timestamp = (value, fallback) => {
  const n = typeof value === "number" ? value : Date.parse(value);
  return Number.isFinite(n) ? (n > 0 && n < 1e11 ? n * 1000 : n) : fallback;
};
/** Decode native history into the same metadata-only records as live Lumo runs.
 * Unknown formats stay unsupported; never manufacture token or cost estimates. */
export function parseHistory(
  text,
  { agent = "unknown", id = "history", modified = 0 } = {},
) {
  let rows = jsonRows(text);
  const updates = new Map();
  rows = rows.filter((row) => {
    if (!row?.id || !["gemini", "assistant"].includes(row.type)) return true;
    const old = updates.get(row.id);
    if (old) {
      Object.assign(old, row);
      return false;
    }
    updates.set(row.id, row);
    return true;
  });
  const records = [];
  let cwd = "",
    model = "",
    started = false,
    title = "",
    last = modified,
    turn = 0;
  const runId = id;
  const push = (kind, data = {}, at = last) =>
    records.push({
      kind,
      runId,
      sessionId: id,
      at,
      seq: records.length,
      ...data,
    });
  const start = (at) => {
    if (started) return;
    started = true;
    push("start", { agentId: agent, cwd, model }, at);
  };
  const usage = (u, at, scopeId, aggregate = false) => {
    if (!u || typeof u !== "object") return;
    const inp = u.input_tokens ?? u.inputTokens ?? u.prompt_tokens ?? u.input;
    const out =
      u.output_tokens ?? u.outputTokens ?? u.completion_tokens ?? u.output;
    if (inp == null && out == null) return;
    push(
      "usage",
      {
        source: agent,
        scope: "usage",
        scopeId: aggregate ? "cumulative" : scopeId,
        inputTokens: number(inp),
        outputTokens: number(out),
        cachedInputTokens: number(
          u.cached_input_tokens ??
            u.cache_read_input_tokens ??
            u.input_tokens_details?.cached_tokens ??
            u.cacheRead ??
            u.cacheReadTokens,
        ),
        cacheWriteInputTokens: number(
          u.cache_creation_input_tokens ?? u.cacheWrite ?? u.cacheWriteTokens,
        ),
        ...(u.costUsd != null ? { costUsd: number(u.costUsd) } : {}),
        model,
      },
      at,
    );
  };
  for (const row of rows) {
    if (!row || typeof row !== "object") continue;
    last = timestamp(
      row.timestamp ??
        row.createdAt ??
        row.created_at ??
        row.createTime ??
        row.time?.created ??
        row.time,
      last,
    );
    const p = row.payload || row;
    if (["USER_INPUT", "PLANNER_RESPONSE", "GENERIC"].includes(row.type)) {
      start(last);
      if (row.type === "USER_INPUT") {
        const prompt = String(row.content || "");
        if (!title) title = prompt.slice(0, 120);
        if (turn++)
          push("event", { eventKind: "user", event: { chars: prompt.length } });
        else records[0].chars = prompt.length;
      }
      if (row.type === "PLANNER_RESPONSE") {
        usage(row, last, "step-" + row.step_index);
        for (const [i, t] of (row.tool_calls || []).entries())
          push(
            "tool",
            safeTool({
              id: "step-" + row.step_index + "-" + i,
              name: t.name,
              input: t.args,
            }),
          );
        if (row.thinking)
          push("thought", { chars: String(row.thinking).length });
        if (row.content) push("text", { chars: String(row.content).length });
      }
      if (row.type === "GENERIC" && row.status === "ERROR")
        push("error", { errorClass: errorClass(row.error) });
      continue;
    }
    if (
      row.attachment &&
      ["hook_blocking_error", "hook_non_blocking_error"].includes(
        row.attachment.type,
      )
    ) {
      start(last);
      push(
        "event",
        {
          eventKind: "error",
          event: {
            err: true,
            source: "hook",
            hook: row.attachment.hookName || "hook",
            srcUuid: row.uuid,
            errClass: "hook_error",
          },
        },
        last,
      );
      continue;
    }
    if (
      row.type === "kiro_session" ||
      row.type === "cursor_store_session" ||
      row.workspacePaths
    ) {
      cwd = row.cwd || row.workspacePaths?.[0] || cwd;
      title = row.title || row.name || title;
      continue;
    }
    if (row.type === "session.start" || row.type === "session.resume") {
      cwd = row.data?.context?.cwd || cwd;
      model = row.data?.selectedModel || model;
      continue;
    }
    if (row.type === "session.shutdown") {
      start(last);
      for (const [name, metric] of Object.entries(
        row.data?.modelMetrics || {},
      )) {
        model = name;
        usage(metric.usage, last, name, true);
      }
      push("done");
      continue;
    }
    if (row.type === "session.model_change") {
      model = row.data?.newModel || model;
      continue;
    }
    if (row.type === "session.truncation") {
      start(last);
      push("compaction");
      continue;
    }
    if (row.type === "abort") {
      start(last);
      push("done", { status: "cancelled" });
      continue;
    }
    if (
      ["tool.execution_start", "tool.execution_complete"].includes(row.type)
    ) {
      start(last);
      const d = row.data || {};
      push(
        "tool",
        row.type.endsWith("start")
          ? safeTool({ name: d.toolName, id: d.toolCallId, input: d.arguments })
          : {
              id: d.toolCallId,
              tool: "tool_result",
              error: d.success === false,
              errorClass: errorClass(d.error?.message),
            },
        last,
      );
      continue;
    }
    if (row.type === "assistant.turn_end") {
      start(last);
      push("done");
      continue;
    }
    if (p.type === "tool_call") {
      start(last);
      push(
        "tool",
        safeTool({
          name: p.toolName,
          id: p.toolCallId,
          input: p.args,
          status: p.status,
        }),
        last,
      );
      continue;
    }
    if (p.type === "tool_result" && row.payload) {
      start(last);
      push(
        "tool",
        { id: p.toolCallId, tool: "tool_result", error: p.success === false },
        last,
      );
      continue;
    }
    if (p.type === "turn_end") {
      start(last);
      push("done", {
        status: p.stopReason === "error" ? "failed" : "completed",
      });
      continue;
    }
    if (row.type === "session_meta") {
      cwd = p.cwd || cwd;
      model = p.model || model;
      continue;
    }
    if (row.type === "turn_context") {
      cwd = p.cwd || cwd;
      model = p.model || model;
      continue;
    }
    cwd = row.cwd || cwd;
    model = row.model || row.message?.model || model;
    if (row.type === "event_msg") {
      if (p.type === "token_count") {
        start(last);
        usage(p.info?.total_token_usage, last, "cumulative", true);
      } else if (p.type === "task_complete") {
        start(last);
        push("done", {}, last);
      } else if (p.type === "context_compacted") {
        start(last);
        push(
          "compaction",
          {
            preTokens: number(p.pre_tokens),
            postTokens: number(p.post_tokens),
          },
          last,
        );
      } else if (p.type === "error") {
        start(last);
        push("error", { errorClass: errorClass(p.message) }, last);
      }
      continue;
    }
    let item = row.type === "response_item" ? p : row;
    if (row.payload && ["user", "assistant"].includes(p.type))
      item = { ...p, role: p.type };
    if (row.type === "user.message" || row.type === "assistant.message")
      item = {
        ...row.data,
        role: row.type.split(".")[0],
        content: row.data?.content,
      };
    if (row.type === "gemini") item = { ...row, role: "assistant" };
    const message = item.message || item;
    if (item.parts && !message.content) message.content = item.parts;
    cwd = message.path?.cwd || cwd;
    model =
      message.modelID || message.providerOptions?.cursor?.modelName || model;
    if (message.tokens) {
      const t = message.tokens;
      start(last);
      usage(
        {
          input_tokens: t.input,
          output_tokens: number(t.output) + number(t.thoughts),
          cached_input_tokens: t.cached ?? t.cache?.read,
        },
        last,
        message.id || String(records.length),
      );
    }
    for (const t of item.toolCalls || item.toolRequests || []) {
      start(last);
      push(
        "tool",
        safeTool({
          name: t.name,
          id: t.id || t.toolCallId,
          input: t.args || t.arguments,
          status: t.status,
        }),
        last,
      );
    }
    if (item.type === "compacted" || item.type === "compact_boundary") {
      start(last);
      push(
        "compaction",
        { preTokens: number(item.compactMetadata?.preTokens) },
        last,
      );
      continue;
    }
    if (item.type === "function_call" || item.type === "custom_tool_call") {
      start(last);
      push(
        "tool",
        safeTool({
          name: item.name,
          id: item.call_id,
          input: item.arguments || item.input,
        }),
        last,
      );
      continue;
    }
    if (
      item.type === "function_call_output" ||
      item.type === "custom_tool_call_output"
    ) {
      start(last);
      push(
        "tool",
        {
          id: item.call_id,
          tool: "tool_result",
          error: /exit code[^0-9]*[1-9]|"is_error"\s*:\s*true/i.test(
            String(item.output || ""),
          ),
        },
        last,
      );
      continue;
    }
    let content = message.content ?? message.parts ?? message.text;
    if (typeof content === "string")
      content = [{ type: "text", text: content }];
    if (!Array.isArray(content)) continue;
    const role = message.role || item.role || item.type;
    if (role === "user" && content.some((c) => c.type === "text" || c.text)) {
      const prompt = content.map((c) => c.text || "").join("");
      if (!title) title = prompt.slice(0, 120).replace(/\s+/g, " ");
      if (!started) start(last);
      else if (turn)
        push(
          "event",
          { eventKind: "user", event: { chars: prompt.length } },
          last,
        );
      turn++;
      if (turn === 1)
        records.find((r) => r.kind === "start").chars = prompt.length;
    } else start(last);
    for (const block of content) {
      if (
        block.type === "tool_use" ||
        block.type === "tool-call" ||
        block.type === "tool" ||
        block.functionCall
      ) {
        const b = block.functionCall || block;
        push(
          "tool",
          safeTool({
            name: b.name,
            id: b.id,
            input: b.input || b.args || b.arguments || b.state?.input,
            status: b.state?.status,
          }),
          last,
        );
      } else if (
        block.type === "tool_result" ||
        block.type === "tool-result" ||
        block.functionResponse
      ) {
        const b = block.functionResponse || block;
        push(
          "tool",
          {
            id: b.tool_use_id || b.id,
            tool: "tool_result",
            error: !!b.is_error || !!b.error,
          },
          last,
        );
      } else if (
        role !== "user" &&
        (block.type === "thinking" ||
          block.type === "reasoning" ||
          block.thought)
      ) {
        push(
          "thought",
          { chars: String(block.thinking || block.text || "").length },
          last,
        );
      } else if (role !== "user" && block.text) {
        push("text", { chars: String(block.text).length }, last);
      }
    }
    const u = message.usage || item.usage;
    if (u && ["claude", "claude-code"].includes(agent))
      usage(
        {
          ...u,
          input_tokens:
            number(u.input_tokens) +
            number(u.cache_read_input_tokens) +
            number(u.cache_creation_input_tokens),
        },
        last,
        message.id || item.uuid || String(records.length),
      );
    else usage(u, last, message.id || item.uuid || String(records.length));
    if (message.stop_reason === "end_turn" || item.type === "result")
      push("done", { status: item.is_error ? "failed" : "completed" }, last);
  }
  if (!started) return null;
  return {
    records,
    title,
    requestsKnown:
      records.some((r) => r.kind === "usage") &&
      [
        "claude",
        "claude-code",
        "gemini",
        "gemini-cli",
        "opencode",
        "command-code",
        "antigravity",
      ].includes(agent),
  };
}
