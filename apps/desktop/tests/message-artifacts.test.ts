import { describe, it, expect } from "vitest";
import { artifactFiles, messageArtifacts, runMessageArtifacts } from "../src/lib/message-artifacts";
import type { Message, Session } from "../src/lib/types";
const reply = (patch: Partial<Message> = {}): Message => ({
  id: "m",
  role: "assistant",
  name: "Lumo",
  time: 1,
  status: "completed",
  blocks: [],
  ...patch,
});
describe("deliverables at the end of a response", () => {
  it("selects previewable files from the host's run inventory", () => {
    expect(
      artifactFiles([
        ".lumo/sessions/chat/artifacts/run/需求.md",
        ".lumo/sessions/chat/artifacts/run/完成 100%.pptx",
        "design.fig",
        "index.ts",
      ]).map((f) => f.name),
    ).toEqual(["需求.md", "完成 100%.pptx", "design.fig"]);
  });
  it("excludes unlinked Git changes from a parallel task in the same project", () => {
    const message = reply({
      blocks: [{ id: "t", type: "text", text: "已优化任务管理表单。[实现](TaskInboxFields.tsx)" }],
      fileChanges: [
        { path: "apps/desktop/public/agent-logos/codex.png", status: "A" },
        { path: "docs/task-inbox.md", status: "M" },
        { path: "TaskInboxFields.tsx", status: "M" },
      ],
    });
    expect(messageArtifacts(message)).toEqual([]);
  });
  it("deduplicates explicitly linked paths and rejects URLs, images embedded in prose, traversal and unknown files", () => {
    const m = reply({
      blocks: [
        {
          id: "t",
          type: "text",
          text: "[需求](<docs/需求.md>) [again](./docs/需求.md) [远程](https://x/a.pdf) ![screen](test.png) [bad](../secret.pdf) [code](index.ts) [表格](output.xlsx)",
        },
      ],
    });
    expect(messageArtifacts(m).map((f) => f.path)).toEqual(["docs/需求.md", "output.xlsx"]);
  });
  it("does not mislabel user attachments as outputs; supports team replies and Windows paths", () => {
    expect(
      messageArtifacts(
        reply({ role: "user", blocks: [{ id: "t", type: "text", text: "[上传](a.pdf)" }] }),
      ),
    ).toEqual([]);
    expect(
      messageArtifacts(
        reply({
          teamRunId: "team",
          blocks: [{ id: "t", type: "text", text: "[交付](C:\\work\\brief.pdf)" }],
        }),
      )[0].path,
    ).toBe("C:/work/brief.pdf");
  });
});

it("delivers each run's files on its final reply, retaining earlier links and distinct paths", () => {
  const first = reply({
    id: "first",
    runId: "run-a",
    segmentClosed: true,
    blocks: [
      {
        id: "first-text",
        type: "text",
        text: "[report](file:///project/out/report.md) [notes](notes.md)",
      },
    ],
  });
  const other = reply({
    id: "other",
    runId: "run-b",
    blocks: [{ id: "delivered", type: "text", text: "[本轮报告](out/report.md)" }],
  });
  const last = reply({
    id: "last",
    runId: "run-a",
    blocks: [
      { id: "final-text", type: "text", text: "[报告](out/report.md) [归档](archive/report.md)" },
    ],
    fileChanges: [{ path: "another-run.png", status: "A" }],
  });
  const session = { messages: [first, other, last] } as Session;

  expect(runMessageArtifacts(first, session, "/project")).toBeUndefined();
  expect(
    runMessageArtifacts(last, session, "/project")
      ?.map((file) => file.path)
      .sort(),
  ).toEqual(["archive/report.md", "notes.md", "out/report.md"]);
  expect(runMessageArtifacts(other, session, "/project")?.map((file) => file.path)).toEqual([
    "out/report.md",
  ]);
});
