import { describe, expect, it } from "vitest";
import { normalizeBrowserUrl } from "../src/lib/browser";
import {
  activityLabel,
  activityDetails,
  activityFailed,
  mergeToolActivity,
} from "../src/lib/activity";
describe("Browser addresses", () => {
  it("accepts domains and local development addresses while preserving explicit protocols", () => {
    expect(normalizeBrowserUrl(" example.com/docs?q=1 ")).toBe(
      "https://example.com/docs?q=1",
    );
    expect(normalizeBrowserUrl("localhost:1432")).toBe(
      "http://localhost:1432/",
    );
    expect(normalizeBrowserUrl("http://127.0.0.1:1432/a")).toBe(
      "http://127.0.0.1:1432/a",
    );
    for (const url of [
      "",
      "file://remote/etc/passwd",
      "ftp://example.com",
      "https://user:secret@example.com",
    ])
      expect(() => normalizeBrowserUrl(url)).toThrow();
  });
  it("preserves a Claude call's name and arguments when its result arrives", () => {
    const started = mergeToolActivity(undefined, "read-1", {
      id: "read-1",
      type: "tool_use",
      name: "Read",
      input: { file_path: "src/App.tsx" },
    });
    const complete = mergeToolActivity(started, "read-1", {
      type: "tool_result",
      tool_use_id: "read-1",
      content: [{ type: "text", text: "file contents" }],
    });
    expect(activityLabel(complete)).toMatchObject({
      kind: "read",
      detail: "src/App.tsx",
    });
    expect(activityDetails(complete)).toContainEqual({
      label: "输出",
      text: "file contents",
    });
    expect(complete.status).toBe("completed");
  });
  it("retains ACP partial metadata and marks non-zero exits as failed", () => {
    const started = mergeToolActivity(undefined, "cmd", {
      toolCallId: "cmd",
      title: "Bash",
      rawInput: { command: "printf hello" },
      status: "in_progress",
    });
    const complete = mergeToolActivity(started, "cmd", {
      toolCallId: "cmd",
      status: "completed",
      rawOutput: "hello",
      exitCode: 1,
    });
    expect(activityLabel(complete)).toMatchObject({
      kind: "command",
      detail: "printf hello",
    });
    expect(activityDetails(complete)).toContainEqual({
      label: "输出",
      text: "hello",
    });
    expect(activityFailed(complete)).toBe(true);
  });
  it("uses Codex semantic actions for concise file summaries while retaining the command", () => {
    const block = {
      id: "read",
      type: "tool" as const,
      text: JSON.stringify({
        type: "commandExecution",
        command: "sed -n '1,50p' src/App.tsx",
        commandActions: [
          { type: "read", name: "App.tsx", path: "src/App.tsx" },
        ],
        aggregatedOutput: "source output",
      }),
    };
    expect(activityLabel(block)).toMatchObject({
      kind: "read",
      detail: "App.tsx",
    });
    expect(activityDetails(block)).toContainEqual({
      label: "命令",
      text: "sed -n '1,50p' src/App.tsx",
    });
    expect(activityDetails(block)).toContainEqual({
      label: "输出",
      text: "source output",
    });
  });
});
describe("Compact execution descriptions", () => {
  it("keeps actual commands readable and separates reasoning/compaction from tool calls", () => {
    expect(
      activityLabel({
        id: "1",
        type: "tool",
        text: JSON.stringify({
          type: "commandExecution",
          command: "rg -n TODO src",
        }),
      }),
    ).toMatchObject({ kind: "command", detail: "rg -n TODO src" });
    expect(
      activityLabel({ id: "2", type: "tool", text: '{"type":"reasoning"}' })
        .kind,
    ).toBe("thought");
    expect(
      activityLabel({
        id: "3",
        type: "tool",
        text: '{"type":"contextCompaction"}',
      }).label,
    ).toBe("压缩了上下文");
  });
});
