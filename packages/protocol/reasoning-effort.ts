export type ReasoningEffort = { reasoningEffort: string; label?: string; description?: string };

export const usesCursorModelVariants = (agentId?: string) => agentId === "cursor";

export const isReasoningEffort = (value: unknown): value is string =>
  typeof value === "string" && /^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/u.test(value);

export function reasoningEffortLabel(value: string, choices: ReasoningEffort[] = []) {
  const labels: Record<string, string> = {
    off: "关闭",
    on: "开启",
    none: "不使用",
    minimal: "最低",
    low: "低",
    medium: "中",
    high: "高",
    xhigh: "极高",
    "extra-high": "极高",
    max: "最高",
    ultra: "Ultra",
    persistent: "持续执行",
    default: "默认",
    auto: "自动",
  };
  return (
    (Object.hasOwn(labels, value) && labels[value]) ||
    choices.find((choice) => choice.reasoningEffort === value)?.label ||
    value
  );
}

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
  if (protocol !== "codex" && protocol !== "claude" && protocol !== "acp") return [];
  const fallback = agentReasoningEfforts(protocol);
  return model?.supportedReasoningEfforts?.length ? model.supportedReasoningEfforts : fallback;
}

export function visibleModelReasoningEfforts(
  modelId: string | undefined,
  efforts: ReasoningEffort[],
) {
  if (
    (modelId !== "gpt-6.2-sol" && modelId !== "gpt-6.3-astra") ||
    !efforts.some((effort) => effort.reasoningEffort === "ultra")
  )
    return efforts;

  // The Codex client omits max from the Sol picker when Ultra is available.
  // Persistent mode is for long-running work, separate from the depth scale.
  const visible = efforts.filter(
    ({ reasoningEffort }) =>
      reasoningEffort !== "persistent" && (modelId !== "gpt-6.2-sol" || reasoningEffort !== "max"),
  );
  return visible.length === efforts.length ? efforts : visible;
}
