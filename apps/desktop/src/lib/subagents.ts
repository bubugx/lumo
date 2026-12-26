import { coldEstimate, pendingBlockPages, readSearchBlocks } from "./snapshot-pages";
import type { Message, Session, ToolBlock } from "./types";

export type Subagent = {
  id: string;
  name: string;
  state: "running" | "completed" | "error" | "interrupted" | "closed" | "unknown";
  task: string;
  result: string;
  model: string;
  reasoningEffort: string;
  records: ToolBlock[];
  owner: Message;
};
export const subagentStateLabels: Record<Subagent["state"], string> = {
  running: "执行中",
  completed: "已完成",
  error: "执行失败",
  interrupted: "已中断",
  closed: "已关闭",
  unknown: "状态未确认",
};
type Data = Record<string, unknown>;
const parsed = new WeakMap<ToolBlock, Data | null>();
const historicalRecords = new WeakMap<Message, ToolBlock[]>();
function record(value: unknown): Data {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Data) : {};
}
function text(value: unknown): string {
  return typeof value === "string" ? value : "";
}
function delegateInput(data: Data): Data {
  const input = data.input || data.rawInput;
  if (typeof input === "string") {
    try {
      return record(JSON.parse(input));
    } catch {
      return {};
    }
  }
  return record(input);
}
function isDelegate(data: Data): boolean {
  const name = text(data.name || data.tool || data.title);
  return (
    /^(Task|Agent)(?:\s*[:(]|$)/i.test(name) &&
    !!text(delegateInput(data).prompt) &&
    (data.type === "tool_use" || !!text(delegateInput(data).subagent_type))
  );
}
function toolData(block: ToolBlock): Data | null {
  if (parsed.has(block)) return parsed.get(block)!;
  let data: Data | null = null;
  if (
    block.type === "tool" &&
    /collabAgentToolCall|subAgentActivity|"(?:Task|Agent)(?:["\s:(])|\\u/i.test(block.text)
  ) {
    try {
      const value = record(JSON.parse(block.text));
      if (
        ["collabAgentToolCall", "subAgentActivity"].includes(text(value.type)) ||
        isDelegate(value)
      )
        data = value;
    } catch {
      // Incomplete tool input is not evidence that a child was dispatched.
    }
  }
  parsed.set(block, data);
  return data;
}

export function subagentToolBlocks(blocks: ToolBlock[]) {
  return blocks.filter(toolData);
}

export function pendingSubagentPages(message: Message) {
  if (
    message.role === "assistant" &&
    !historicalRecords.has(message) &&
    coldEstimate(message)?.lengths.includes(-1)
  )
    return pendingBlockPages(message);
}

export function rememberSubagentRecords(message: Message, blocks: ToolBlock[]) {
  historicalRecords.set(message, blocks);
}
function childState(value: unknown): Subagent["state"] | undefined {
  switch (value) {
    case "pendingInit":
    case "running":
      return "running";
    case "completed":
      return "completed";
    case "errored":
      return "error";
    case "interrupted":
      return "interrupted";
    case "shutdown":
      return "closed";
    case "notFound":
      return "unknown";
  }
}
function outputText(value: unknown): string {
  if (typeof value === "string") return value;
  if (Array.isArray(value))
    return value
      .map((v) => outputText(record(v).text || record(v).content))
      .filter(Boolean)
      .join("\n");
  if (value && typeof value === "object")
    return outputText(record(value).content || record(value).text);
  return "";
}

/** Native child IDs, rather than tool calls or configured team roles, define the count. */
export function sessionSubagents(session?: Pick<Session, "messages">): Subagent[] {
  const agents = new Map<string, Subagent>();
  const delegateIds = new Map<string, string>();
  const activeRuns = new Set(
    session?.messages
      .filter((m) => ["thinking", "approval"].includes(m.status || ""))
      .map((m) => m.runId || m.id),
  );
  for (const message of session?.messages || []) {
    if (message.role !== "assistant") continue;
    const records =
      historicalRecords.get(message) ??
      (coldEstimate(message)?.lengths.every((length) => length >= 0)
        ? []
        : readSearchBlocks(message));
    for (const block of records) {
      const data = toolData(block);
      if (!data) continue;
      const native = data.type === "collabAgentToolCall";
      const activity = data.type === "subAgentActivity";
      const states = record(data.agentsStates);
      const delegateId = text(
        record(data.result).agentId || data.agentId || delegateInput(data).resume,
      );
      const callId = `delegate:${message.runId || message.id}:${block.id}`;
      const stableId = delegateIds.get(delegateId) || callId;
      if (!native && !activity && delegateId) delegateIds.set(delegateId, stableId);
      const ids = native
        ? [
            ...new Set([
              ...(Array.isArray(data.receiverThreadIds) ? data.receiverThreadIds : []),
              ...Object.keys(states),
            ]),
          ].filter(
            (id): id is string => typeof id === "string" && !!id && id !== data.senderThreadId,
          )
        : [activity ? text(data.agentThreadId) : stableId].filter(Boolean);
      for (const id of ids) {
        let agent = agents.get(id);
        if (!agent) {
          agent = {
            id,
            name: `子智能体 ${agents.size + 1}`,
            state: "unknown",
            task: "",
            result: "",
            model: "",
            reasoningEffort: "",
            records: [],
            owner: message,
          };
          agents.set(id, agent);
        }
        agent.records.push(block);
        agent.owner = message;
        agent.model = text(data.model) || agent.model;
        agent.reasoningEffort = text(data.reasoningEffort) || agent.reasoningEffort;
        if (native) {
          if (
            ["spawnAgent", "sendInput", "followupTask"].includes(text(data.tool)) &&
            !["failed", "interrupted"].includes(text(data.status))
          ) {
            agent.task = text(data.prompt) || agent.task;
            agent.result = "";
          }
          if (
            ["spawnAgent", "resumeAgent", "sendInput", "followupTask"].includes(text(data.tool)) &&
            data.status !== "failed"
          )
            agent.state = "running";
          if (
            data.tool === "closeAgent" &&
            data.status === "completed" &&
            agent.state !== "completed"
          )
            agent.state = "closed";
          const state = record(states[id]);
          agent.state = childState(state.status) || agent.state;
          agent.result = text(state.message) || agent.result;
        } else if (activity) {
          agent.name = text(data.agentPath).split("/").filter(Boolean).at(-1) || agent.name;
          agent.state =
            data.kind === "started" || data.kind === "interacted"
              ? "running"
              : data.kind === "completed"
                ? "completed"
                : data.kind === "interrupted"
                  ? "interrupted"
                  : agent.state;
        } else {
          const input = delegateInput(data);
          agent.name = text(input.description) || agent.name;
          agent.task = text(input.prompt) || agent.task;
          agent.model = text(input.model) || agent.model;
          agent.result =
            outputText(data.output || data.rawOutput || data.result || data.content) ||
            agent.result;
          agent.state =
            data.is_error || ["failed", "error"].includes(block.status || "")
              ? "error"
              : ["cancelled", "interrupted"].includes(block.status || "")
                ? "interrupted"
                : block.status === "completed"
                  ? input.run_in_background
                    ? "unknown"
                    : "completed"
                  : "running";
        }
      }
    }
  }
  for (const agent of agents.values()) {
    // A parent ending does not prove that a child succeeded (or even stopped).
    if (agent.state === "running" && !activeRuns.has(agent.owner.runId || agent.owner.id))
      agent.state = "unknown";
  }
  return [...agents.values()];
}

/** Rebuild the selected child's details after archived payloads are read on demand. */
export function expandedSubagent(agent: Subagent, blocks: ToolBlock[]): Subagent {
  const expanded = sessionSubagents({ messages: [{ ...agent.owner, blocks }] });
  return (
    expanded.find((a) => a.id === agent.id) ||
    (agent.id.startsWith("delegate:") ? expanded[0] : undefined) ||
    agent
  );
}
