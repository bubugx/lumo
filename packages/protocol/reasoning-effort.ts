import { chineseCopy, type Translate } from "./localization.ts";
export type ReasoningEffort = { reasoningEffort: string; label?: string; description?: string };

export const usesCursorModelVariants = (agentId?: string) => agentId === "cursor";

export const isReasoningEffort = (value: unknown): value is string =>
  typeof value === "string" && /^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/u.test(value);

export function reasoningEffortLabel(
  value: string,
  choices: ReasoningEffort[] = [],
  translate: Translate = chineseCopy,
) {
  const labels: Record<string, string> = {
    off: translate("关闭", "Off"),
    on: translate("开启", "On"),
    none: translate("不使用", "None"),
    minimal: translate("最低", "Minimal"),
    low: translate("低", "Low"),
    medium: translate("中", "Medium"),
    high: translate("高", "High"),
    xhigh: translate("极高", "Extra high"),
    "extra-high": translate("极高", "Extra high"),
    max: translate("最高", "Maximum"),
    ultra: "Ultra",
    persistent: translate("持续执行", "Persistent"),
    default: translate("默认", "Default"),
    auto: translate("自动", "Automatic"),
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
