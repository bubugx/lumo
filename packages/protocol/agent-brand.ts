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
  "pi-roam",
  "qwen",
  "zcode",
]);

export function agentLogoFile(id?: string, preferredFormat: "png" | "svg" = "png") {
  if (!id || !brandedAgents.has(id)) return;
  const format = preferredFormat === "svg" && id === "pi-roam" ? "svg" : "png";
  return `${id}.${format}`;
}
