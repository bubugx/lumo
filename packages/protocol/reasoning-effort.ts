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
  if (!efforts.some((effort) => effort.reasoningEffort === "ultra")) return efforts;

  // The Codex client omits max from the Sol picker when Ultra is available.
  // Persistent mode is for long-running work, separate from the depth scale.
  const visible = efforts.filter(
    ({ reasoningEffort }) =>
      reasoningEffort !== "persistent" && (modelId !== "gpt-6.2-sol" || reasoningEffort !== "max"),
  );
  return visible.length === efforts.length ? efforts : visible;
}
