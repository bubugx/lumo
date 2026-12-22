import { describe, expect, it } from "vitest";
import { escapeMentionAttribute } from "@lumo/protocol/message-text";
import { taskInboxNoteText } from "@lumo/protocol/task-inbox";
import {
  mergeTaskTimelineEntries,
  taskSourceUpdates,
  taskTimelineMentionTokens,
} from "../src/lib/task-timeline";

describe("legacy task source updates", () => {
  it("splits dated updates in a single paragraph and keeps their Markdown content", () => {
    const source = taskSourceUpdates(
      "初始发现依据。 变更同步（2026-12-18 15:19）：补充节点。变更同步 (2026-12-21 12:02:17): [查看交付](https://example.test/delivery)",
    );
    expect(source.initial).toBe("初始发现依据。");
    expect(source.updates.map(({ at, text }) => ({ at, text }))).toEqual([
      { at: new Date(2026, 11, 18, 15, 19).getTime(), text: "补充节点。" },
      {
        at: new Date(2026, 11, 21, 12, 2, 17).getTime(),
        text: "[查看交付](https://example.test/delivery)",
      },
    ]);
  });

  it("preserves text without a valid timestamp as discovery evidence", () => {
    const evidence = "## 来源\n\n变更同步（2026-02-30 13:00）：原文待核对。";
    expect(taskSourceUpdates(evidence)).toEqual({ initial: evidence, updates: [] });
    expect(taskSourceUpdates("")).toEqual({ initial: "", updates: [] });
  });
});

it("inserts older pages before later entries and keeps updated records in place", () => {
  const original = { id: "b", at: 20, kind: "note" as const, text: "原记录", revision: 1 };
  const newest = { id: "c", at: 30, kind: "session" as const };
  const older = { id: "a", at: 20, kind: "session" as const };
  const edited = { ...original, text: "已编辑", revision: 2 };
  expect(mergeTaskTimelineEntries([newest, original], [edited, older])).toEqual([
    older,
    edited,
    newest,
  ]);
});

it("recovers the identity and label of a note reference with brackets, quotes and entity text", () => {
  const name = '确认["新版"] & &#93;.md';
  const id = "file:/project/" + name;
  const escaped = `[@ id="${escapeMentionAttribute(id)}" label="${escapeMentionAttribute(name)}" escaped="true"]`;
  const legacy = '[@ id="session:plan" label="交付讨论"]';
  expect(taskTimelineMentionTokens(`${legacy} ${escaped}`)).toEqual([
    { id: "session:plan", name: "交付讨论" },
    { id, name },
  ]);
  expect(taskInboxNoteText(`检查 ${escaped}`)).toBe(`检查 @${name}`);
});
