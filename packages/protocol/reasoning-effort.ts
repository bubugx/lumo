export type ReasoningEffort = { reasoningEffort: string; description?: string };

/** Adapter capabilities also apply to models supplied through a custom provider. */
export function agentReasoningEfforts(protocol?: string): ReasoningEffort[] {
  return protocol === "codex"
    ? ["low", "medium", "high", "xhigh"].map((reasoningEffort) => ({ reasoningEffort }))
    : [];
}

export function modelReasoningEfforts(
  protocol: string | undefined,
  model?: { supportedReasoningEfforts?: ReasoningEffort[] },
): ReasoningEffort[] {
  const fallback = agentReasoningEfforts(protocol);
  if (!fallback.length) return [];
  return model?.supportedReasoningEfforts?.length ? model.supportedReasoningEfforts : fallback;
}
