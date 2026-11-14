import { sha256 } from "@noble/hashes/sha2.js";
import { hmac as sign } from "@noble/hashes/hmac.js";
import { bytesToHex, utf8ToBytes } from "@noble/hashes/utils.js";
export const nonCalls = new Set([
  "user",
  "llm",
  "thinking",
  "llm_output",
  "run_end",
  "approval",
  "approval_resolved",
  "context",
  "compaction",
  "delay",
  "error",
  "model",
]);
export const now = () => new Date().toISOString();
export const number = (v) =>
  typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : 0;
export const sha = async (text) => bytesToHex(sha256(utf8ToBytes(text)));
export const hmac = async (text, key) =>
  bytesToHex(sign(sha256, utf8ToBytes(key), utf8ToBytes(text))).slice(0, 10);
export const uuid = () => {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return bytesToHex(bytes);
};
export const normalize = (p) =>
  String(p || "")
    .replaceAll("\\", "/")
    .replace(/\/$/, "");
export const basename = (p) => normalize(p).split("/").at(-1) || "项目";
export const errorClass = (value) =>
  /quota|rate.?limit|usage limit/i.test(String(value))
    ? "rate_limit"
    : /auth|login|api.?key|unauthorized/i.test(String(value))
      ? "authentication"
      : /permission|denied/i.test(String(value))
        ? "permission_denied"
        : /not found|ENOENT/i.test(String(value))
          ? "not_found"
          : "tool_error";
export function purpose(verb) {
  const words = String(verb)
    .toLowerCase()
    .replaceAll("type-check", "typecheck")
    .split(/[^a-z0-9]+/);
  for (const [kind, names] of [
    ["test", ["test", "vitest", "jest", "pytest", "mocha", "spec"]],
    ["lint", ["lint", "ruff", "eslint", "clippy", "flake8", "biome"]],
    ["typecheck", ["tsc", "mypy", "pyright", "typecheck"]],
    ["build", ["build", "compile"]],
  ])
    if (
      words.some(
        (w) => names.includes(w) || names.includes(w.replace(/s$/, "")),
      )
    )
      return kind;
  return null;
}
export function commandVerb(command) {
  const words = String(command || "")
    .trim()
    .split(/\s+/);
  const first = basename(words[0]);
  const second = words[1];
  return first &&
    [
      "git",
      "gh",
      "glab",
      "npm",
      "pnpm",
      "yarn",
      "cargo",
      "go",
      "uv",
      "npx",
      "bun",
    ].includes(first) &&
    /^[a-z][a-z_-]{0,24}$/.test(second || "")
    ? first + " " + second
    : first;
}
export function toolKind(name, input = {}) {
  const low = String(name).toLowerCase();
  if (low.startsWith("mcp__") || low === "mcp") return "mcp";
  if (/spawn_agent|task$|subagent|delegate/.test(low)) return "subagent";
  if (/skill/.test(low)) return "skill";
  if (/grep|glob|find|search/.test(low) && !/web/.test(low)) return "search";
  if (/write|edit|patch|filechange|create_file|delete_file/.test(low))
    return "edit";
  if (/read|view|open_file/.test(low)) return "read";
  if (/exec|shell|bash|terminal|command/.test(low))
    return purpose(commandVerb(input.command || input.cmd || input.verb))
      ? "verify"
      : "exec";
  if (/web|fetch|browse/.test(low)) return "web";
  return "tool";
}
export function inputValue(input) {
  if (typeof input === "string") {
    try {
      return JSON.parse(input);
    } catch {
      return {};
    }
  }
  return input && typeof input === "object" ? input : {};
}
export function safeTool(tool) {
  const input = inputValue(
    tool.input || tool.arguments || tool.rawInput || tool,
  );
  const name = String(
    tool.name || tool.tool || tool.toolName || tool.type || "tool",
  ).slice(0, 120);
  const status = tool.status;
  const out = {
    id: tool.id || tool.toolCallId || tool.tool_use_id,
    tool: name,
    status,
  };
  for (const key of ["file_path", "path", "paths", "skill", "subagent_type"])
    if (input[key]) out[key] = input[key];
  const command = input.command || input.cmd;
  if (command) out.verb = commandVerb(command);
  if (
    tool.error ||
    tool.isError ||
    ["failed", "error"].includes(status) ||
    Number(tool.exitCode) > 0
  ) {
    out.error = true;
    out.errorClass = errorClass(tool.error || tool.message || status);
  }
  if (tool.durationMs) out.dur = number(tool.durationMs);
  return out;
}
export const round = (n) => Math.round(n * 1e6) / 1e6;
