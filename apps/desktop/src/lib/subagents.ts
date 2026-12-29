import { coldEstimate, pendingBlockPages, readSearchBlocks } from "./snapshot-pages";
import type { Message, Session, ToolBlock } from "./types";

export type Subagent = {
  id: string;
  name: string;
  agentRole?: string;
  state: "running" | "completed" | "error" | "interrupted" | "closed" | "unknown";
  task: string;
  result: string;
  model: string;
  reasoningEffort: string;
  records: ToolBlock[];
  owner?: Message;
  nativeCodex?: boolean;
  activity?: { kind: "message" | "tool"; text: string }[];
};
export const subagentStateLabels: Record<Subagent["state"], readonly [string, string]> = {
  running: ["执行中", "Running"],
  completed: ["已完成", "Completed"],
  error: ["执行失败", "Failed"],
  interrupted: ["已中断", "Interrupted"],
  closed: ["已关闭", "Closed"],
  unknown: ["状态未确认", "Status unconfirmed"],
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
    /collabAgentToolCall|subAgentActivity|subagentEvent|"(?:Task|Agent)(?:["\s:(])|\\u/i.test(
      block.text,
    )
  ) {
    try {
      const value = record(JSON.parse(block.text));
      if (
        ["collabAgentToolCall", "subAgentActivity", "subagentEvent"].includes(text(value.type)) ||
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

export function isSubagentDetailActivity(block: ToolBlock) {
  return (
    block.type === "tool" &&
    block.text.includes("subagentEvent") &&
    toolData(block)?.type === "subagentEvent"
  );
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
export function sessionSubagents(
  session?: Pick<Session, "messages">,
  deferCompressed = false,
): Subagent[] {
  const agents = new Map<string, Subagent>();
  const delegateIds = new Map<string, string>();
  const callIds = new Map<string, string>();
  const claudeCalls = new Map<string, string>();
  const lifecycleIds = new Map<string, string>();
  const lifecycleStates = new Set<string>();
  const activeRuns = new Set(
    session?.messages
      .filter((m) => ["thinking", "approval"].includes(m.status || ""))
      .map((m) => m.runId || m.id),
  );
  for (const message of session?.messages || []) {
    if (message.role !== "assistant") continue;
    const estimate = coldEstimate(message);
    const records =
      historicalRecords.get(message) ??
      (estimate && (deferCompressed || !estimate.lengths.includes(-1))
        ? []
        : readSearchBlocks(message));
    for (const block of records) {
      const data = toolData(block);
      if (!data) continue;
      const native = data.type === "collabAgentToolCall";
      const activity = data.type === "subAgentActivity";
      const lifecycle = data.type === "subagentEvent";
      const states = record(data.agentsStates);
      const delegateId = text(
        record(data.result).agentId || data.agentId || delegateInput(data).resume,
      );
      const call = lifecycle ? text(data.callId) : block.id;
      const callId = call ? `delegate:${message.runId || message.id}:${call}` : "";
      const childId = text(data.childId);
      const previousCall = callIds.get(callId);
      const claudeCall = call ? `${message.agentId || ""}:${call}` : "";
      const stableId = lifecycle
        ? lifecycleIds.get(childId) ||
          previousCall ||
          (!childId && claudeCalls.get(claudeCall)) ||
          (data.announced ? childId : "")
        : previousCall || delegateIds.get(delegateId) || callId;
      if (!native && !activity && stableId) {
        if (callId) callIds.set(callId, stableId);
        if (childId) lifecycleIds.set(childId, stableId);
        // Claude can send scoped activity for a background task during a later parent turn.
        if (claudeCall && childId.startsWith("claude:")) claudeCalls.set(claudeCall, stableId);
        if (delegateId) delegateIds.set(delegateId, stableId);
        // A resumed call can be visible before the CLI reports its existing child ID.
        if (previousCall && previousCall !== stableId) {
          const duplicate = agents.get(previousCall);
          const known = agents.get(stableId);
          if (duplicate && known) {
            known.records.push(...duplicate.records);
            known.task = duplicate.task || known.task;
            known.agentRole ||= duplicate.agentRole;
            agents.delete(previousCall);
          }
        }
      }
      const ids = native
        ? [
            ...new Set([
              ...(Array.isArray(data.receiverThreadIds) ? data.receiverThreadIds : []),
              ...Object.keys(states),
            ]),
          ].filter(
            (id): id is string => typeof id === "string" && !!id && id !== data.senderThreadId,
          )
        : [
            activity
              ? data.agentPath === "/root" || data.agentThreadId === data.threadId
                ? ""
                : text(data.agentThreadId)
              : stableId,
          ].filter(Boolean);
      for (const id of ids) {
        let agent = agents.get(id);
        if (!agent) {
          agent = {
            id,
            name: "",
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
        const child = record(states[id]);
        agent.agentRole = text(child.agentRole || data.agentRole).trim() || agent.agentRole;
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
          agent.state = childState(child.status) || agent.state;
          agent.result = text(child.message) || agent.result;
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
        } else if (lifecycle) {
          agent.name = text(data.name) || agent.name;
          agent.task = text(data.task) || agent.task;
          const state = text(data.state);
          if (Object.hasOwn(subagentStateLabels, state)) {
            if (state === "running" && agent.state !== "running") agent.result = "";
            lifecycleStates.add(id);
            agent.state = state as Subagent["state"];
          }
          agent.result = text(data.result) || agent.result;
          const step = record(data.activity);
          if ((step.kind === "message" || step.kind === "tool") && typeof step.text === "string") {
            const items = (agent.activity ??= []);
            if (items.length === 24) items.shift();
            items.push({ kind: step.kind, text: step.text });
          }
        } else {
          const input = delegateInput(data);
          agent.name = text(input.description) || agent.name;
          agent.task = text(input.prompt) || agent.task;
          agent.model = text(input.model) || agent.model;
          agent.agentRole = text(input.subagent_type || input.agent_type).trim() || agent.agentRole;
          if (lifecycleStates.has(id) && !data.is_error && block.status !== "failed") continue;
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
    if (
      agent.state === "running" &&
      agent.owner &&
      !activeRuns.has(agent.owner.runId || agent.owner.id)
    )
      agent.state = "unknown";
  }
  return [...agents.values()];
}

/** Rebuild the selected child's details after archived payloads are read on demand. */
export function expandedSubagent(agent: Subagent, blocks: ToolBlock[]): Subagent {
  if (!agent.owner) return agent;
  const expanded = sessionSubagents({ messages: [{ ...agent.owner, blocks }] });
  return (
    expanded.find((a) => a.id === agent.id) ||
    (expanded.length === 1 ? expanded[0] : undefined) ||
    agent
  );
}
