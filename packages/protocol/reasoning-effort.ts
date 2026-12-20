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

export function visibleModelReasoningEfforts(
  modelId: string | undefined,
  efforts: ReasoningEffort[],
) {
  // The Codex client omits max from the Sol picker when Ultra is available.
  // Keep the original catalog for validation and previously saved selections.
  if (modelId === "gpt-6.2-sol" && efforts.some((effort) => effort.reasoningEffort === "ultra"))
    return efforts.filter((effort) => effort.reasoningEffort !== "max");
  return efforts;
}
