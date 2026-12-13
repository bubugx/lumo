import { describe, it, expect } from "vitest";
import { sessionExplorerSessionSchema, sessionMapSchema } from "./schema";
import { fmtTok, fmtUsd, NON_CALL } from "./sessionMapModel";
describe("Lumo usage availability", () => {
  it("accepts unknown usage in session lists without dropping the session", () => {
    const row = sessionExplorerSessionSchema.parse({
      sessionId: "lumo:s",
      startedAt: "2026-11-02T00:00:00Z",
      tokens: null,
      costUsd: null,
      requests: null,
    });
    expect(row.tokens).toBeNull();
    expect(row.requests).toBeNull();
    expect(row.costUsd).toBeNull();
  });
  it("preserves unknown usage in maps and agent lanes", () => {
    const map = sessionMapSchema.parse({
      schema: "agentplay/v1",
      session: { id: "lumo:s", startedAt: "2026-11-02T00:00:00Z" },
      totals: { tokens: null, costUsd: null, requests: null },
      agents: [{ id: "main", tokens: null, requests: null, cost: null }],
      events: [],
    });
    expect(map.totals.tokens).toBeNull();
    expect(map.agents[0].cost).toBeNull();
  });
  it("does not display missing usage as a zero bill", () => {
    expect(fmtUsd(null)).toBe("—");
    expect(fmtTok(null)).toBe("—");
    expect(fmtUsd(0)).toBe("$0.00");
  });
  it("does not count streaming text and control metadata as tools", () => {
    for (const kind of [
      "thinking",
      "llm_output",
      "context",
      "run_end",
      "approval",
      "approval_resolved",
    ])
      expect(NON_CALL.has(kind)).toBe(true);
  });
});
