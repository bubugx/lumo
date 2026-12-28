const brandedAgents = new Set([
  "antigravity",
  "claude",
  "cline",
  "codebuddy",
  "codex",
  "cursor",
  "deveco",
  "dsh",
  "gemini",
  "hermes",
  "kimi",
  "kimi-code",
  "kiro",
  "omp",
  "openclaude",
  "opencode",
  "pi",
  "qwen",
  "zcode",
]);

export function agentLogoFile(id?: string) {
  return id && brandedAgents.has(id) ? `${id}.png` : undefined;
}
