import { describe, it, expect } from "vitest";
import {
  recordUsage,
  summarizeUsage,
  quotaWindows,
} from "../src/lib/agent-usage";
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
    };
    let records = recordUsage({}, "codex", "", sample);
    records = recordUsage(records, "codex", "", sample);
    records = recordUsage(records, "codex", "", {
      ...sample,
      inputTokens: 160,
      totalTokens: 180,
    });
    records = recordUsage(records, "codex", "", sample);
    expect(Object.values(records)).toHaveLength(1);
    expect(summarizeUsage(Object.values(records))).toMatchObject({
      input: 160,
      output: 20,
      total: 180,
      cached: 80,
      reasoning: 10,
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
    let records = recordUsage({}, "claude", "", sample);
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
    });
    expect(
      summarizeUsage(
        Object.values(records).filter((r) => r.agentId === "cursor"),
      ).known,
    ).toBe(false);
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
