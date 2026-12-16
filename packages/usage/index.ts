export const featureMetrics = [
  "feature_task",
  "feature_team",
  "feature_schedule",
  "feature_plugin",
  "feature_knowledge",
] as const;
export const agentMetrics = [
  "agent_codex",
  "agent_claude",
  "agent_cursor",
  "agent_codebuddy",
  "agent_gemini",
  "agent_opencode",
  "agent_other",
] as const;
export type AgentMetric = (typeof agentMetrics)[number];
export type FeatureMetric = (typeof featureMetrics)[number];
export const pluginMetrics = ["opens", "tool_completed", "tool_failed"] as const;
export type PluginMetric = (typeof pluginMetrics)[number];
export type PluginUsage = { id: string } & Record<PluginMetric, number>;
export type UsageMetrics = {
  launch: number;
  task_completed: number;
  task_failed: number;
  plugins?: PluginUsage[];
} & Partial<Record<FeatureMetric | AgentMetric, number>>;
export type UsageBatch = {
  id: string;
  metrics: UsageMetrics;
  created?: number;
};
export type UsageQueue = { pending: UsageMetrics; batch?: UsageBatch; pluginSourceBatch?: string };
export type UsageStatus = {
  enabled: boolean;
  phase: "disabled" | "idle" | "sending" | "sent" | "error";
  lastSent?: number;
  error?: string;
};
const empty = (): UsageMetrics => ({
  launch: 0,
  task_completed: 0,
  task_failed: 0,
});
const bounded = (value: unknown) => Math.min(10000, Math.max(0, Math.floor(Number(value) || 0)));
export const validPluginId = (id: unknown): id is string =>
  typeof id === "string" && /^[a-zA-Z0-9][a-zA-Z0-9.-]{0,159}$/.test(id) && id !== "..";
const counters = (value?: Partial<UsageMetrics>): UsageMetrics => {
  const metrics = empty();
  for (const key of [
    ...Object.keys(empty()),
    ...[...featureMetrics, ...agentMetrics].filter((key) => Number(value?.[key]) > 0),
  ] as Exclude<keyof UsageMetrics, "plugins">[])
    metrics[key] = bounded(value?.[key]);
  const plugins = new Map<string, PluginUsage>();
  for (const row of Array.isArray(value?.plugins) ? value.plugins.slice(0, 200) : []) {
    if (!validPluginId(row?.id)) continue;
    const prior = plugins.get(row.id);
    const counts = Object.fromEntries(
      pluginMetrics.map((key) => [key, bounded((prior?.[key] || 0) + bounded(row[key]))]),
    );
    if (Object.values(counts).some(Boolean))
      plugins.set(row.id, { id: row.id, ...counts } as PluginUsage);
  }
  if (plugins.size) metrics.plugins = [...plugins.values()];
  return metrics;
};
export class UsageReporter {
  enabled = false;
  private pending = empty();
  private batch?: UsageBatch;
  private launched = false;
  private sending = false;
  private generation = 0;
  private timer?: ReturnType<typeof setTimeout>;
  private soon?: ReturnType<typeof setTimeout>;
  pluginSourceBatch?: string;
  constructor(
    private send: (metrics: UsageMetrics, batchId: string) => Promise<unknown>,
    private intervalMs = 10 * 60 * 1000,
    private options: {
      initial?: UsageQueue;
      id?: () => string;
      persist?: (queue: UsageQueue | null) => void;
      status?: (status: UsageStatus) => void;
      taskDelayMs?: number;
    } = {},
  ) {
    this.pending = counters(options.initial?.pending);
    this.pluginSourceBatch = options.initial?.pluginSourceBatch;
    const saved = options.initial?.batch;
    if (
      saved &&
      /^[a-zA-Z0-9_-]{20,80}$/.test(saved.id) &&
      Date.now() - (saved.created ?? Date.now()) < 7 * 86400000
    )
      this.batch = {
        id: saved.id,
        metrics: counters(saved.metrics),
        created: saved.created ?? Date.now(),
      };
  }
  private save() {
    try {
      this.options.persist?.(
        this.enabled
          ? {
              pending: {
                ...this.pending,
                ...(this.pending.plugins
                  ? { plugins: this.pending.plugins.map((row) => ({ ...row })) }
                  : {}),
              },
              batch: this.batch,
              pluginSourceBatch: this.pluginSourceBatch,
            }
          : null,
      );
      return true;
    } catch {
      /* Unavailable/quota-limited storage must never interrupt Agent work. */
      return false;
    }
  }
  setEnabled(enabled: boolean) {
    if (this.enabled === enabled) {
      if (!enabled) {
        this.pending = empty();
        this.batch = undefined;
        this.pluginSourceBatch = undefined;
        this.save();
      }
      return;
    }
    this.enabled = enabled;
    this.generation++;
    clearTimeout(this.timer);
    clearTimeout(this.soon);
    if (!enabled) {
      this.pending = empty();
      this.batch = undefined;
      this.pluginSourceBatch = undefined;
      this.save();
      this.options.status?.({ enabled: false, phase: "disabled" });
      return;
    }
    if (!this.launched) {
      this.pending.launch++;
      this.launched = true;
    }
    this.save();
    void this.flush();
    this.schedule();
  }
  record(status: string, agentId?: string) {
    if (!this.enabled) return;
    const key =
      status === "completed" ? "task_completed" : status === "error" ? "task_failed" : undefined;
    if (!key) return;
    this.increment(key);
    if (agentId)
      this.increment(agentMetrics.find((metric) => metric === `agent_${agentId}`) || "agent_other");
  }
  recordFeature(metric: FeatureMetric) {
    if (!this.enabled || !featureMetrics.includes(metric)) return;
    this.increment(metric);
  }
  recordPlugin(id: string, metric: PluginMetric, count = 1) {
    if (!this.enabled || !validPluginId(id) || !pluginMetrics.includes(metric)) return;
    const plugins = (this.pending.plugins ??= []);
    let row = plugins.find((row) => row.id === id);
    if (!row) {
      if (plugins.length >= 200) return;
      row = { id, opens: 0, tool_completed: 0, tool_failed: 0 };
      plugins.push(row);
    }
    row[metric] = bounded(row[metric] + bounded(count));
    this.save();
    this.flushSoon();
  }
  acceptPluginBatch(batch: { id: string; plugins: PluginUsage[] }) {
    if (!this.enabled || batch.id === this.pluginSourceBatch) return;
    const counts = counters({ plugins: batch.plugins }).plugins || [];
    const merged = new Map((this.pending.plugins || []).map((row) => [row.id, { ...row }]));
    for (const row of counts) {
      const prior = merged.get(row.id) || {
        id: row.id,
        opens: 0,
        tool_completed: 0,
        tool_failed: 0,
      };
      for (const key of pluginMetrics) prior[key] = bounded(prior[key] + row[key]);
      merged.set(row.id, prior);
    }
    if (merged.size > 200) return;
    const previous = this.pending;
    const previousId = this.pluginSourceBatch;
    this.pending = { ...this.pending, plugins: [...merged.values()] };
    this.pluginSourceBatch = batch.id;
    if (!this.save()) {
      this.pending = previous;
      this.pluginSourceBatch = previousId;
      return;
    }
    this.flushSoon();
  }
  private flushSoon() {
    clearTimeout(this.soon);
    this.soon = setTimeout(() => void this.flush(), this.options.taskDelayMs ?? 2000);
  }
  private increment(key: Exclude<keyof UsageMetrics, "plugins">) {
    this.pending[key] = Math.min(10000, (this.pending[key] || 0) + 1);
    this.save();
    this.flushSoon();
  }
  async flush() {
    if (!this.enabled || this.sending) return;
    if (!this.batch) {
      const metrics = empty();
      for (const [key, value] of Object.entries(this.pending)) {
        if (key !== "plugins")
          metrics[key as Exclude<keyof UsageMetrics, "plugins">] = Math.min(
            key === "launch" ? 1 : 100,
            value as number,
          );
      }
      for (const key of Object.keys(metrics) as Exclude<keyof UsageMetrics, "plugins">[])
        this.pending[key] = (this.pending[key] || 0) - (metrics[key] || 0);
      if (this.pending.plugins?.length) {
        metrics.plugins = this.pending.plugins.slice(0, 20).map((row) => ({
          id: row.id,
          opens: Math.min(100, row.opens),
          tool_completed: Math.min(100, row.tool_completed),
          tool_failed: Math.min(100, row.tool_failed),
        }));
        for (const row of metrics.plugins) {
          const pending = this.pending.plugins.find((item) => item.id === row.id)!;
          for (const key of pluginMetrics) pending[key] -= row[key];
        }
        this.pending.plugins = this.pending.plugins.filter((row) =>
          pluginMetrics.some((key) => row[key] > 0),
        );
        if (!this.pending.plugins.length) delete this.pending.plugins;
      }
      this.batch = {
        id: this.options.id?.() ?? crypto.randomUUID(),
        metrics,
        created: Date.now(),
      };
      this.save();
    }
    const batch = this.batch,
      generation = this.generation;
    this.sending = true;
    this.options.status?.({ enabled: true, phase: "sending" });
    try {
      await this.send(batch.metrics, batch.id);
      if (this.enabled && generation === this.generation) {
        this.batch = undefined;
        this.save();
        this.options.status?.({
          enabled: true,
          phase: "sent",
          lastSent: Date.now(),
        });
      }
    } catch (error) {
      if (this.enabled && generation === this.generation)
        this.options.status?.({
          enabled: true,
          phase: "error",
          error: error instanceof Error ? error.message : String(error),
        });
    } finally {
      this.sending = false;
      if (
        this.enabled &&
        generation === this.generation &&
        !this.batch &&
        Object.values(this.pending).some(Boolean)
      ) {
        clearTimeout(this.soon);
        this.soon = setTimeout(() => void this.flush(), this.options.taskDelayMs ?? 2000);
      }
    }
  }
  private schedule() {
    this.timer = setTimeout(() => {
      if (!this.enabled) return;
      void this.flush();
      this.schedule();
    }, this.intervalMs);
  }
}
