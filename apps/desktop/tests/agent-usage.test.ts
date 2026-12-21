import { describe, it, expect } from "vitest";
import {
  recordUsage,
  summarizeUsage,
  quotaWindows,
  mostUsedQuotaWindow,
  formatQuotaPercent,
  quotaRemaining,
  formatUsageNumber,
  usageTrend,
  type UsageRecord,
} from "../src/lib/agent-usage";
describe("reported usage ledger", () => {
  it("keeps a nearly depleted window distinct from zero and expires the cached summary at reset", () => {
    const quota = {
      source: "codex",
      updatedAt: 1,
      limits: [
        { name: "Codex", primary: { usedPercent: 99.98, windowDurationMins: 300, resetsAt: 20 } },
        { secondary: { usedPercent: 70, windowDurationMins: 10080, resetsAt: 40 } },
      ],
    };
    const windows = quotaWindows(quota);
    expect(windows[0].name).toBe("Codex · 五小时额度");
    expect(mostUsedQuotaWindow(windows, 19_999)).toEqual(windows[0]);
    expect(quotaRemaining(99.98)).toBe("<0.1%");
    expect(formatQuotaPercent(99.98)).toBe(">99.9%");
    expect(mostUsedQuotaWindow(windows, 20_000)).toBeUndefined();
  });
  it("does not turn unavailable, partial or invalid subscription buckets into a remaining balance", () => {
    expect(quotaWindows()).toEqual([]);
    expect(
      quotaWindows({
        source: "codex",
        updatedAt: 1,
        limits: [
          {
            id: "account",
            primary: null,
            secondary: null,
            credits: { balance: null },
          },
        ],
      }),
    ).toEqual([]);
    const windows = quotaWindows({
      source: "codex",
      updatedAt: 1,
      limits: [
        {
          primary: { usedPercent: 0 },
          secondary: { usedPercent: 100, windowDurationMins: 10080 },
        },
        { primary: { usedPercent: NaN }, secondary: { usedPercent: -1 } },
        { primary: { usedPercent: 101 } },
      ],
    });
    expect(windows.map((row) => [row.name, row.window.usedPercent])).toEqual([
      ["主要额度", 0],
      ["七天额度", 100],
    ]);
  });
  it("deduplicates resumed thread snapshots and rejects stale lower counts", () => {
    const sample = {
      scope: "thread",
      scopeId: "t",
      source: "codex",
      inputTokens: 100,
      outputTokens: 20,
      totalTokens: 120,
      cachedInputTokens: 80,
      reasoningOutputTokens: 10,
      contextUsed: 100,
    };
    let records = recordUsage({}, "codex", "", sample);
    records = recordUsage(records, "codex", "", sample);
    records = recordUsage(records, "codex", "", {
      ...sample,
      inputTokens: 160,
      totalTokens: 180,
      contextUsed: 52,
    });
    expect(recordUsage(records, "codex", "", sample)).toBe(records);
    expect(Object.values(records)).toHaveLength(1);
    expect(Object.values(records)[0].contextUsed).toBe(52);
    expect(summarizeUsage(Object.values(records))).toMatchObject({
      input: 160,
      output: 20,
      total: 180,
      cached: 80,
      cache: { read: 80, input: 160, ratio: 0.5 },
      reasoning: 10,
    });
  });
  it("keeps cache reads paired with their reported input across partial updates and reloads", () => {
    const thread = { scope: "thread", scopeId: "t", source: "codex" };
    let records = recordUsage({}, "codex", "", {
      ...thread,
      inputTokens: 200,
      cachedInputTokens: 140,
      totalTokens: 230,
    });
    records = recordUsage(records, "codex", "", {
      ...thread,
      inputTokens: 300,
      totalTokens: 340,
      cachedInputTokens: null,
    });
    expect(summarizeUsage(Object.values(JSON.parse(JSON.stringify(records))))).toMatchObject({
      input: 300,
      cache: { read: 140, input: 200, ratio: 0.7 },
    });
    const legacy = { ...Object.values(records)[0], cacheReportedInputTokens: undefined };
    expect(summarizeUsage([legacy])).toMatchObject({ input: 300, cache: undefined });
    records = recordUsage(records, "codex", "", {
      ...thread,
      inputTokens: 300,
      totalTokens: 340,
      cachedInputTokens: 180,
    });
    expect(summarizeUsage(Object.values(records)).cache).toEqual({
      read: 180,
      input: 300,
      ratio: 0.6,
    });
  });
  it("fills a cache reporting gap from a replay without rolling back the thread", () => {
    const thread = { scope: "thread", scopeId: "t", source: "codex" };
    const first = recordUsage(
      {},
      "codex",
      "",
      {
        ...thread,
        inputTokens: 200,
        cachedInputTokens: 150,
        totalTokens: 220,
      },
      1,
    );
    const current = recordUsage(
      first,
      "codex",
      "",
      {
        ...thread,
        inputTokens: 300,
        outputTokens: 21,
        totalTokens: 321,
        contextUsed: 40,
      },
      3,
    );
    const replay = {
      ...thread,
      inputTokens: 250,
      cachedInputTokens: 200,
      outputTokens: 20,
      totalTokens: 270,
      contextUsed: 190,
    };
    const updated = recordUsage(current, "codex", "", replay, 2);
    expect(Object.values(updated)[0]).toEqual({
      ...Object.values(current)[0],
      cacheReportedInputTokens: 250,
      cachedInputTokens: 200,
    });
    expect(summarizeUsage(Object.values(updated)).cache).toEqual({
      input: 250,
      read: 200,
      ratio: 0.8,
    });
    for (const change of [
      {},
      { inputTokens: 240 },
      { inputTokens: 260, cachedInputTokens: 190 },
      { inputTokens: 260, cachedInputTokens: 261 },
      { inputTokens: 260, cachedInputTokens: 200.5 },
      { inputTokens: 280 },
      { inputTokens: 301, totalTokens: 320 },
    ])
      expect(recordUsage(updated, "codex", "", { ...replay, ...change }, 4)).toBe(updated);
  });
  it("weights measured reads by matching input, including zero hits and excluding cache writes", () => {
    let records = recordUsage({}, "codex", "", {
      scope: "thread",
      scopeId: "t",
      inputTokens: 100,
      totalTokens: 120,
      cachedInputTokens: 80,
    });
    const run = { scope: "run", inputTokens: 300, totalTokens: 400 };
    records = recordUsage(records, "claude", "", {
      ...run,
      scopeId: "measured",
      cachedInputTokens: 0,
      cacheWriteInputTokens: 100,
    });
    records = recordUsage(records, "claude", "", { ...run, scopeId: "missing" });
    records = recordUsage(records, "claude", "", {
      ...run,
      scopeId: "invalid",
      cachedInputTokens: 301,
    });
    records = recordUsage(records, "cursor", "", {
      scope: "context",
      scopeId: "acp",
      contextUsed: 40000,
    });
    expect(summarizeUsage(Object.values(records))).toMatchObject({
      input: 1000,
      cacheWrite: 100,
      cache: { read: 80, input: 400, ratio: 0.2 },
    });
  });
  it("separates custom profiles and execution IDs while excluding context occupancy from consumption", () => {
    const sample = {
      scope: "run",
      scopeId: "r",
      source: "claude",
      inputTokens: 3,
      outputTokens: 2,
      totalTokens: 5,
      costUsd: 0.01,
    };
    let records = recordUsage({}, "claude", "", { ...sample, cachedInputTokens: 2 });
    records = recordUsage(records, "claude", "custom", sample);
    records = recordUsage(records, "cursor", "", {
      scope: "context",
      scopeId: "context",
      contextUsed: 50000,
      contextWindow: 200000,
    });
    expect(Object.values(records)).toHaveLength(3);
    expect(summarizeUsage(Object.values(records))).toMatchObject({
      total: 10,
      cost: 0.02,
      cacheByProfile: [
        { profileId: "", read: 2, input: 3, total: 3 },
        { profileId: "custom", read: 0, input: 0, total: 3 },
      ],
    });
    expect(summarizeUsage(Object.values(records).filter((r) => r.agentId === "cursor")).known).toBe(
      false,
    );
  });
  it("retains ledger independently from conversation deletion and rejects malformed counters", () => {
    const records = recordUsage({}, "codex", "", {
      scope: "thread",
      scopeId: "t",
      totalTokens: 200,
      inputTokens: 150,
      outputTokens: 50,
    });
    const persisted = JSON.parse(JSON.stringify(records));
    expect(summarizeUsage(Object.values(persisted))).toMatchObject({
      total: 200,
    });
    expect(
      recordUsage(records, "codex", "", {
        scope: "run",
        scopeId: "x",
        totalTokens: -5,
      }),
    ).toBe(records);
    expect(
      recordUsage(records, "codex", "", {
        scope: "run",
        scopeId: "x",
        totalTokens: Infinity,
      }),
    ).toBe(records);
    expect(summarizeUsage([])).toMatchObject({ known: false, cost: undefined });
  });
});

describe("usage display", () => {
  it("formats Chinese units and promotes rounded unit boundaries", () => {
    const cases = [
      [0, "0"],
      [826, "826"],
      [1500, "1,500"],
      [9999, "9,999"],
      [324220, "32.42万"],
      [12345678, "1.23千万"],
      [99500000, "9.95千万"],
      [99999999, "1亿"],
      [1742267290, "17.42亿"],
      [1000000000000, "1万亿"],
      [999999000000, "9999.99亿"],
    ] as const;
    for (const [value, label] of cases) expect(formatUsageNumber(value)).toBe(label);
    for (const value of [NaN, Infinity, -1]) expect(formatUsageNumber(value)).toBe("—");
  });

  const record = (index: number, fields: Partial<UsageRecord> = {}): UsageRecord => ({
    agentId: "codex",
    profileId: "",
    scope: "thread",
    scopeId: `thread-${index}`,
    source: "codex",
    firstSeen: index * 1000,
    updatedAt: index * 1000,
    inputTokens: 100,
    totalTokens: index * 120,
    cachedInputTokens: 80,
    cacheReportedInputTokens: 100,
    ...fields,
  });

  it("keeps the latest 14 measured scopes in time order and excludes context and missing usage", () => {
    const records = Array.from({ length: 18 }, (_, index) => record(18 - index));
    records.push(
      record(25, { scope: "context" }),
      record(24, { totalTokens: undefined }),
      record(23, { totalTokens: -1 }),
      record(22, { updatedAt: NaN, firstSeen: NaN }),
    );
    const before = records.map((item) => item.scopeId);
    const trend = usageTrend(records);
    expect(trend).toHaveLength(14);
    expect(trend[0]).toEqual({ at: 5000, tokens: 600, cacheRatio: 0.8 });
    expect(trend[13]).toEqual({ at: 18000, tokens: 2160, cacheRatio: 0.8 });
    expect(records.map((item) => item.scopeId)).toEqual(before);
  });

  it("keeps measured zero hits while leaving unknown and inconsistent cache samples empty", () => {
    const trend = usageTrend([
      record(1, { cachedInputTokens: 0 }),
      record(2, { cachedInputTokens: undefined }),
      record(3, { cacheReportedInputTokens: undefined }),
      record(4, { cacheReportedInputTokens: 200 }),
      record(5, { cachedInputTokens: 101 }),
      record(6, { inputTokens: 200 }),
    ]);
    expect(trend.map((point) => point.cacheRatio)).toEqual([
      0,
      undefined,
      undefined,
      undefined,
      undefined,
      0.8,
    ]);
    expect(usageTrend([])).toEqual([]);
  });

  it("uses one updated snapshot for resumed threads instead of counting replays as new points", () => {
    let records = recordUsage(
      {},
      "codex",
      "",
      { scope: "thread", scopeId: "t", inputTokens: 100, totalTokens: 110, cachedInputTokens: 80 },
      1000,
    );
    records = recordUsage(
      records,
      "codex",
      "",
      { scope: "thread", scopeId: "t", inputTokens: 200, totalTokens: 220 },
      2000,
    );
    expect(usageTrend(Object.values(records))).toEqual([
      { at: 2000, tokens: 220, cacheRatio: 0.8 },
    ]);
  });
});
