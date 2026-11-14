export interface UsageRecord {
  providerInstanceId?: string;
  agentId: string;
  profileId: string;
  scope: "thread" | "run" | "context";
  scopeId: string;
  source: string;
  inputTokens?: number;
  outputTokens?: number;
  totalTokens?: number;
  cachedInputTokens?: number;
  cacheWriteInputTokens?: number;
  reasoningOutputTokens?: number;
  costUsd?: number;
  contextUsed?: number;
  contextWindow?: number;
  firstSeen: number;
  updatedAt: number;
}
export interface QuotaWindow {
  usedPercent: number;
  windowDurationMins?: number | null;
  resetsAt?: number | string | null;
}
export interface AgentQuota {
  source: string;
  updatedAt: number;
  ordinaryUsageAllowed?: boolean | null;
  limits: {
    id?: string | null;
    name?: string | null;
    primary?: QuotaWindow | null;
    secondary?: QuotaWindow | null;
    credits?: {
      balance?: string | null;
      hasCredits?: boolean | null;
      unlimited?: boolean | null;
    } | null;
    spendControlReached?: boolean | null;
    planType?: string | null;
  }[];
}
/** Persisted/partial responses may contain a bucket without a measured window. */
export function quotaWindows(quota?: AgentQuota) {
  return (quota?.limits || []).flatMap((limit, index) =>
    (["primary", "secondary"] as const).flatMap((kind) => {
      const window = limit[kind];
      if (
        !window ||
        !Number.isFinite(window.usedPercent) ||
        window.usedPercent < 0 ||
        window.usedPercent > 100
      )
        return [];
      return [
        {
          key: `${index}:${kind}`,
          name:
            kind === "primary"
              ? limit.name || "主要额度"
              : window.windowDurationMins === 10080
                ? "七天额度"
                : "次级额度",
          window,
        },
      ];
    }),
  );
}
const numeric = (v: unknown): v is number =>
  typeof v === "number" &&
  Number.isFinite(v) &&
  v >= 0 &&
  v <= Number.MAX_SAFE_INTEGER;
export function recordUsage(
  records: Record<string, UsageRecord>,
  agentId: string,
  profileId: string,
  data: Record<string, unknown>,
  now = Date.now(),
  providerInstanceId?: string,
) {
  if (
    !["thread", "run", "context"].includes(String(data.scope)) ||
    typeof data.scopeId !== "string" ||
    !data.scopeId ||
    data.scopeId.length > 200
  )
    return records;
  const identity = providerInstanceId ? [agentId, providerInstanceId] : agentId;
  const key = JSON.stringify([identity, profileId, data.scope, data.scopeId]);
  const previous = records[key];
  const next: UsageRecord = {
    agentId,
    ...(providerInstanceId ? { providerInstanceId } : {}),
    profileId,
    scope: data.scope as UsageRecord["scope"],
    scopeId: data.scopeId,
    source: String(data.source || "cli").slice(0, 30),
    firstSeen: previous?.firstSeen || now,
    updatedAt: now,
  };
  let valid = false;
  for (const field of [
    "inputTokens",
    "outputTokens",
    "totalTokens",
    "cachedInputTokens",
    "cacheWriteInputTokens",
    "reasoningOutputTokens",
    "costUsd",
    "contextUsed",
    "contextWindow",
  ] as const) {
    const value = data[field];
    if (numeric(value)) {
      next[field] = field.startsWith("context")
        ? value
        : Math.max(value, previous?.[field] || 0);
      valid = true;
    } else if (previous?.[field] !== undefined) next[field] = previous[field];
  }
  if (!valid) return records;
  return { ...records, [key]: next };
}
export function summarizeUsage(records: UsageRecord[]) {
  const tokens = records.filter(
    (r) => r.totalTokens !== undefined && r.scope !== "context",
  );
  const sum = (
    field:
      | "inputTokens"
      | "outputTokens"
      | "totalTokens"
      | "cachedInputTokens"
      | "cacheWriteInputTokens"
      | "reasoningOutputTokens"
      | "costUsd",
  ) => tokens.reduce((n, r) => n + (r[field] || 0), 0);
  return {
    known: tokens.length > 0,
    input: sum("inputTokens"),
    output: sum("outputTokens"),
    total: sum("totalTokens"),
    cached: tokens.some((r) => r.cachedInputTokens !== undefined)
      ? sum("cachedInputTokens")
      : undefined,
    cacheWrite: tokens.some((r) => r.cacheWriteInputTokens !== undefined)
      ? sum("cacheWriteInputTokens")
      : undefined,
    reasoning: tokens.some((r) => r.reasoningOutputTokens !== undefined)
      ? sum("reasoningOutputTokens")
      : undefined,
    cost: tokens.some((r) => r.costUsd !== undefined)
      ? sum("costUsd")
      : undefined,
  };
}
