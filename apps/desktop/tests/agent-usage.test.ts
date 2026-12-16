import { describe, it, expect } from "vitest";
import { recordUsage, summarizeUsage, quotaWindows } from "../src/lib/agent-usage";
describe("reported usage ledger", () => {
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
