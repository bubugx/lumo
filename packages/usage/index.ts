export const featureMetrics = [
  "feature_task",
  "feature_team",
  "feature_schedule",
  "feature_plugin",
  "feature_knowledge",
] as const;
export type FeatureMetric = (typeof featureMetrics)[number];
export type UsageMetrics = {
  launch: number;
  task_completed: number;
  task_failed: number;
} & Partial<Record<FeatureMetric, number>>;
export type UsageBatch = {
  id: string;
  metrics: UsageMetrics;
  created?: number;
};
export type UsageQueue = { pending: UsageMetrics; batch?: UsageBatch };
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
const counters = (value?: Partial<UsageMetrics>): UsageMetrics =>
  Object.fromEntries(
    [...Object.keys(empty()), ...featureMetrics.filter((key) => Number(value?.[key]) > 0)].map(
      (k) => [
        k,
        Math.min(10000, Math.max(0, Math.floor(Number(value?.[k as keyof UsageMetrics]) || 0))),
      ],
    ),
  ) as UsageMetrics;
export class UsageReporter {
  enabled = false;
  private pending = empty();
  private batch?: UsageBatch;
  private launched = false;
  private sending = false;
  private generation = 0;
  private timer?: ReturnType<typeof setTimeout>;
  private soon?: ReturnType<typeof setTimeout>;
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
        this.enabled ? { pending: { ...this.pending }, batch: this.batch } : null,
      );
    } catch {
      /* Unavailable/quota-limited storage must never interrupt Agent work. */
    }
  }
  setEnabled(enabled: boolean) {
    if (this.enabled === enabled) {
      if (!enabled) this.save();
      return;
    }
    this.enabled = enabled;
    this.generation++;
    clearTimeout(this.timer);
    clearTimeout(this.soon);
    if (!enabled) {
      this.pending = empty();
      this.batch = undefined;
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
  record(status: string) {
    if (!this.enabled) return;
    const key =
      status === "completed" ? "task_completed" : status === "error" ? "task_failed" : undefined;
    if (!key) return;
    this.increment(key);
  }
  recordFeature(metric: FeatureMetric) {
    if (!this.enabled || !featureMetrics.includes(metric)) return;
    this.increment(metric);
  }
  private increment(key: keyof UsageMetrics) {
    this.pending[key] = Math.min(10000, (this.pending[key] || 0) + 1);
    this.save();
    clearTimeout(this.soon);
    this.soon = setTimeout(() => void this.flush(), this.options.taskDelayMs ?? 2000);
  }
  async flush() {
    if (!this.enabled || this.sending) return;
    if (!this.batch) {
      const metrics = Object.fromEntries(
        Object.entries(this.pending).map(([key, value]) => [
          key,
          Math.min(key === "launch" ? 1 : 100, value),
        ]),
      ) as UsageMetrics;
      for (const key of Object.keys(metrics) as (keyof UsageMetrics)[])
        this.pending[key] = (this.pending[key] || 0) - (metrics[key] || 0);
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
