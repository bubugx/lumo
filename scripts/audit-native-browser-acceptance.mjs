// Read-only evidence audit of an ordinary desktop session and the local test website.
// No App replacement, simulated IPC, Agent peer or browser driver is used here.
import { historyMessages } from "./lib/history-messages.mjs";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { gunzipSync } from "node:zlib";

const options = Object.fromEntries(
  process.argv.slice(2).reduce((pairs, value, index, args) => {
    if (value.startsWith("--")) pairs.push([value.slice(2), args[index + 1]]);
    return pairs;
  }, []),
);
const tools = [
  "open",
  "snapshot",
  "click",
  "fill",
  "scroll",
  "hover",
  "press",
  "select",
  "navigate",
  "wait",
  "screenshot",
].map((name) => "browser_" + name);
const gateways = ["tools_search", "tools_load", "tools_read", "tools_call"];
const counts = Object.fromEntries(
  tools.map((name) => [name, { completed: 0, error: 0, inProgress: 0 }]),
);
const gatewayCounts = Object.fromEntries(gateways.map((name) => [name, 0]));
const gatewayStatusCounts = Object.fromEntries(
  gateways.map((name) => [name, { completed: 0, error: 0, inProgress: 0 }]),
);
const navigation = new Set(),
  observations = [],
  unavailablePayloads = [];
const decode = (value) => {
  for (let pass = 0; pass < 3 && typeof value === "string" && /^[\s]*[[{]/.test(value); pass++) {
    try {
      value = JSON.parse(value);
    } catch {
      break;
    }
  }
  return value;
};
const resultError = (value) => {
  value = decode(value);
  if (!value || typeof value !== "object") return false;
  if (
    value.isError === true ||
    (value.error != null && value.error !== false && value.error !== "")
  )
    return true;
  if (
    Array.isArray(value.content) &&
    value.content.some((item) => item.type === "text" && resultError(item.text))
  )
    return true;
  return (
    (value.result != null && resultError(value.result)) ||
    (value.structuredContent != null && resultError(value.structuredContent))
  );
};
const callOutcome = (data) => {
  const status = String(data.status || "").toLowerCase();
  if (
    (data.error != null && data.error !== false && data.error !== "") ||
    data.isError === true ||
    resultError(data.result ?? data.output) ||
    ["failed", "error", "cancelled", "canceled"].includes(status)
  )
    return "error";
  return ["completed", "success", "succeeded", "done"].includes(status) ||
    data.completedAtMs != null
    ? "completed"
    : "inProgress";
};
const browserInvocation = (data) => {
  const outer = String(data.tool || data.name || "").match(
    /(?:^|__|[./])(tools_search|tools_load|tools_read|tools_call)$/,
  )?.[1];
  if (!["tools_read", "tools_call"].includes(outer)) return null;
  const args = decode(data.arguments || data.input || data.args || data.rawInput);
  return args?.module === "browser" && tools.includes(args.tool) ? { outer, args } : null;
};
if (process.argv.includes("--self-test")) {
  assert.equal(
    browserInvocation({ tool: "tools_load", arguments: { module: "browser", tools } }),
    null,
  );
  assert.equal(
    browserInvocation({
      tool: "tools_read",
      arguments: JSON.stringify({ module: "browser", tool: "browser_snapshot", arguments: {} }),
    }).args.tool,
    "browser_snapshot",
  );
  assert.equal(
    browserInvocation({
      tool: "mcp__lumo_tools__tools_call",
      arguments: { module: "browser", tool: "browser_open", arguments: {} },
    }).outer,
    "tools_call",
  );
  assert.equal(
    callOutcome({
      status: "completed",
      result: { isError: true, content: [{ type: "text", text: "rejected" }] },
    }),
    "error",
  );
  assert.equal(
    callOutcome({
      status: "completed",
      result: { content: [{ type: "text", text: JSON.stringify({ isError: true }) }] },
    }),
    "error",
  );
  assert.equal(
    callOutcome({
      status: "completed",
      result: { content: [], structuredContent: { isError: true } },
    }),
    "error",
  );
  assert.equal(
    callOutcome({
      status: "failed",
      error: null,
      result: { content: [{ type: "text", text: "Please open a page first" }] },
    }),
    "error",
  );
  assert.equal(
    callOutcome({
      status: "completed",
      error: null,
      result: {
        content: [{ type: "text", text: JSON.stringify({ result: { url: "http://127.0.0.1" } }) }],
      },
    }),
    "completed",
  );
  assert.equal(callOutcome({ status: "inProgress" }), "inProgress");
  console.log(
    "PASS audit parser only: load is not execution; real Codex status and MCP isError envelopes remain distinct. This is not a desktop acceptance result.",
  );
  process.exit(0);
}
if (!options["state-root"] || !options.session)
  throw Error(
    "Usage: node scripts/audit-native-browser-acceptance.mjs --state-root /isolated/app/root --session ID [--user-message ID] [--site http://127.0.0.1:PORT] [--output report.json]",
  );
const root = resolve(options["state-root"]);
const desktop = JSON.parse(await readFile(join(root, "workspace.json"), "utf8"));
const session = desktop.sessions.find((session) => session.id === options.session);
assert(session, "The requested session is not present in the actual desktop snapshot");
const boundary = options["user-message"]
  ? session.messages.findIndex(
      (message) => message.role === "user" && message.id === options["user-message"],
    )
  : session.messages.findLastIndex((message) => message.role === "user");
assert(boundary >= 0, "The session has no selected user-message boundary");
const nextUser = session.messages.findIndex(
  (message, index) => index > boundary && message.role === "user",
);
const messages = session.messages.slice(boundary, nextUser < 0 ? undefined : nextUser);
const startedAt = Number(messages[0].time);
const endedAt = nextUser < 0 ? Date.now() : Number(session.messages[nextUser].time);
for (const message of historyMessages(root, messages))
  for (const block of message.blocks || []) {
    if (block.type !== "tool") continue;
    let text = block.text;
    if (block.textSource) {
      if (!/^[a-f0-9]{64}$/.test(block.textSource)) {
        unavailablePayloads.push("invalid-reference");
        continue;
      }
      try {
        const stored = await readFile(join(root, "transcript-payloads", block.textSource + ".txt"));
        const bytes = stored[0] === 0x1f && stored[1] === 0x8b ? gunzipSync(stored) : stored;
        assert.equal(createHash("sha256").update(bytes).digest("hex"), block.textSource);
        text = bytes.toString("utf8");
      } catch {
        unavailablePayloads.push(block.textSource);
        continue;
      }
    }
    const data = decode(text);
    if (!data || typeof data !== "object") continue;
    const outer = String(data.tool || data.name || "").match(
      /(?:^|__|[./])(tools_search|tools_load|tools_read|tools_call)$/,
    )?.[1];
    if (!outer) continue;
    gatewayCounts[outer]++;
    const outcome = callOutcome(data);
    gatewayStatusCounts[outer][outcome]++;
    const invocation = browserInvocation(data);
    if (!invocation) continue;
    const args = invocation.args;
    const input = decode(args.arguments) || {};
    const status = String(data.status || "").toLowerCase();
    const failed = outcome === "error",
      completed = outcome === "completed";
    counts[args.tool][outcome]++;
    if (completed && !failed && args.tool === "browser_navigate") navigation.add(input.action);
    observations.push({
      gateway: outer,
      tool: args.tool,
      status,
      error: failed,
      completed,
      ...(args.tool === "browser_navigate" ? { navigation: input.action } : {}),
    });
  }
const config = JSON.parse(
  await readFile("work/deploy/native-browser-acceptance/server.json", "utf8"),
);
const site = await fetch((options.site || config.origin) + "/state").then((response) =>
  response.json(),
);
const currentEvents = site.events.filter((event) => event.at >= startedAt && event.at <= endedAt);
const has = (action, predicate = () => true) =>
  currentEvents.some((event) => event.action === action && predicate(event));
const siteChecks = {
  form: has("submit", (event) => event.value === "native-user"),
  controlled: has("controlled", (event) => event.value === "native-controlled"),
  contenteditable: has("editable", (event) => event.value === "native-editor"),
  single: has("single", (event) => event.values?.join(",") === "test"),
  multiple: has("multiple", (event) => event.values?.join(",") === "alpha,gamma"),
  arrowKey: has(
    "press",
    (event) => event.key === "ArrowDown" && event.keyCode === 40 && event.which === 40,
  ),
  escape: has("press", (event) => event.key === "Escape"),
  hover: has("hover"),
  shadow: has("shadow", (event) => event.value === "native-shadow"),
  sameOriginFrame: has("frame", (event) => event.value === "native-frame"),
  nestedScroll: has("scroll", (event) => event.x > 0 && event.y > 0),
  asynchronousResult: has("delayed"),
};
const report = {
  passed:
    messages.some((message) => message.role === "assistant" && message.status === "completed") &&
    !messages.some(
      (message) =>
        message.role === "assistant" && ["thinking", "approval"].includes(message.status),
    ) &&
    gateways.every((name) => gatewayStatusCounts[name].completed > 0) &&
    tools.every((name) => counts[name].completed > 0) &&
    ["back", "forward", "reload"].every((action) => navigation.has(action)) &&
    Object.values(siteChecks).every(Boolean) &&
    !unavailablePayloads.length,
  sessionId: session.id,
  sessionStatus: session.status,
  userMessageId: messages[0].id,
  boundary: { startedAt, endedAt, messages: messages.length, siteEvents: currentEvents.length },
  gatewayCounts,
  gatewayStatusCounts,
  toolCounts: counts,
  navigation: [...navigation],
  siteChecks,
  observations,
  unavailablePayloads,
  evidence:
    "Actual persisted native desktop session plus ordinary HTTP page event receipts; no replacement App, mocked IPC or synthetic Agent peer.",
  limits: [
    "This audit does not prove composited native pixels; inspect real desktop screenshots separately.",
    "Website events corroborate DOM outcomes; they are not permission grants or proof of trusted native input.",
    "An unflushed desktop snapshot is incomplete evidence; rerun after the App saves the completed task.",
  ],
};
const destination = resolve(
  options.output || "work/deploy/native-browser-acceptance/native-tool-result.json",
);
await writeFile(destination, JSON.stringify(report, null, 2));
console.log(
  JSON.stringify({
    passed: report.passed,
    sessionStatus: report.sessionStatus,
    userMessageId: report.userMessageId,
    gatewayCounts,
    gatewayStatusCounts,
    toolCounts: counts,
    navigation: report.navigation,
    siteChecks,
    unavailablePayloads: unavailablePayloads.length,
    output: destination,
  }),
);
process.exitCode = report.passed ? 0 : 1;
