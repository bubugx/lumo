import { describe, expect, it, vi } from "vitest";
vi.mock("../src/lib/bridge", () => ({ desktop: true, call: vi.fn() }));
vi.mock("../src/lib/store", () => ({ useHub: vi.fn() }));
import { sameArtifactPath, sessionArtifactTurns } from "../src/lib/session-artifacts";
import { initialFileView } from "../src/lib/file-preview";
import type { Message, Session } from "../src/lib/types";
const row = (id: string, role: Message["role"], text: string, runId?: string): Message => ({
  id,
  role,
  name: role === "user" ? "你" : "Agent",
  time: 1,
  status: "completed",
  runId,
  blocks: [{ id: `${id}-text`, type: "text", text }],
});

describe("conversation delivery ownership", () => {
  it("merges segmented replies once and keeps their original user turn after steering", () => {
    const session = {
      id: "chat-a",
      messages: [
        row("u1", "user", "制作方案"),
        row("part", "assistant", "[方案](plan.md)", "run-a"),
        row("steer", "user", "补充审查说明"),
        row("final", "assistant", "[审查](review.md)", "run-a"),
        row("u2", "user", "制作下一份方案"),
        row("result2", "assistant", "[新方案](plan.md)", "run-b"),
      ],
    } as Session;
    const turns = sessionArtifactTurns(session, "/project");
    expect(
      turns.map((turn) => ({
        id: turn.id,
        round: turn.round,
        title: turn.title,
        paths: turn.query.paths,
      })),
    ).toEqual([
      { id: "final", round: 1, title: "制作方案", paths: ["plan.md", "review.md"] },
      { id: "result2", round: 3, title: "制作下一份方案", paths: ["plan.md"] },
    ]);
    expect(turns.every((turn) => turn.query.sessionId === "chat-a")).toBe(true);
  });
  it("excludes user uploads and unfinished deliveries while retaining discoverable run folders", () => {
    const live = {
      ...row("live", "assistant", "[未完成](draft.md)", "live-run"),
      status: "thinking" as const,
    };
    const session = {
      id: "chat-b",
      messages: [
        row("u", "user", "[用户资料](source.md)"),
        live,
        {
          ...row("done", "assistant", "文件已生成", "done-run"),
          fileChanges: [{ path: "apps/desktop/public/agent-logos/codex.png", status: "A" }],
        },
      ],
    } as Session;
    expect(sessionArtifactTurns(session, "/project").map((turn) => turn.query)).toEqual([
      { cwd: "/project", sessionId: "chat-b", runId: "done-run", paths: [] },
    ]);
  });
  it("matches normalized relative and absolute paths without confusing same names in different folders", () => {
    expect(sameArtifactPath("./out/report.md", "/project/out/report.md", "/project/")).toBe(true);
    expect(sameArtifactPath("out\\report.md", "c:\\PROJECT\\out\\report.md", "C:\\Project")).toBe(
      true,
    );
    expect(sameArtifactPath("out/report.md", "/project/archive/report.md", "/project")).toBe(false);
  });
});

it("opens linked source in the code viewer and preserves document previews and source diffs", () => {
  expect(initialFileView("src/LumoTasks.less", false, "preview")).toBe("code");
  expect(initialFileView("src/LumoTasks.less", true)).toBe("diff");
  expect(initialFileView("guide.md", false, "preview")).toBe("preview");
  expect(initialFileView("guide.md")).toBe("code");
  expect(initialFileView("image.png", false, "preview")).toBe("preview");
});

import { useToolDock } from "../src/lib/tool-dock";
it("switches deliveries in one viewer and reopens the grouped list on repeated artifact requests", () => {
  useToolDock.setState({ context: "a", selected: {}, tabs: [], activeId: "" });
  const dock = useToolDock.getState();
  dock.openFile({
    sessionId: "a",
    cwd: "/project",
    path: "plan.md",
    view: "preview",
    artifactMessageId: "turn-a",
  });
  const initial = useToolDock.getState().tabs[0];
  dock.markFileDirty(initial.id, initial.activeFileId!, true);
  dock.openFile({
    sessionId: "a",
    cwd: "/project",
    path: "review.md",
    view: "preview",
    artifactMessageId: "turn-a",
  });
  const next = useToolDock.getState().tabs[0];
  expect(useToolDock.getState().tabs).toHaveLength(1);
  expect(next.files).toHaveLength(2);
  expect(next.files?.find((file) => file.path === "plan.md")?.dirty).toBe(true);
  expect(next.files?.find((file) => file.id === next.activeFileId)?.view).toBe("preview");
  expect(next.artifactRevision).toBeGreaterThan(initial.artifactRevision!);
  dock.openFile({
    sessionId: "a",
    cwd: "/project",
    path: "review.md",
    view: "preview",
    artifactMessageId: "turn-a",
  });
  expect(useToolDock.getState().tabs[0].artifactRevision).toBeGreaterThan(next.artifactRevision!);
});

it("keeps background deliveries from changing the reader's selected file, preview or artifact group", () => {
  useToolDock.setState({ context: "a", selected: {}, tabs: [], activeId: "" });
  const dock = useToolDock.getState();
  dock.openFile({
    sessionId: "a",
    cwd: "/project",
    path: "plan.md",
    view: "preview",
    artifactMessageId: "turn-a",
  });
  const initial = useToolDock.getState().tabs[0];
  dock.openFile(
    { sessionId: "a", cwd: "/project", path: "plan.md", artifactMessageId: "turn-b" },
    false,
  );
  dock.openFile(
    { sessionId: "a", cwd: "/project", path: "new.md", artifactMessageId: "turn-b" },
    false,
  );
  const after = useToolDock.getState().tabs[0];
  expect(after.activeFileId).toBe(initial.activeFileId);
  expect(after.artifactMessageId).toBe("turn-a");
  expect(after.artifactRevision).toBe(initial.artifactRevision);
  expect(after.files?.find((file) => file.id === after.activeFileId)?.view).toBe("preview");
});

it("combines parallel deliveries and orders rounds by latest delivery, keeping later files first", async () => {
  const { groupSessionArtifacts } = await import("../src/lib/session-artifacts");
  const groups = groupSessionArtifacts(
    [
      { round: 1, time: 10, files: [{ path: "a.md" }] },
      { round: 2, time: 30, files: [{ path: "new.md" }, { path: "old.md" }] },
      { round: 1, time: 20, files: [{ path: "review.md" }, { path: "a.md" }] },
    ],
    "/project",
  );
  expect(groups.map((group) => [group.round, group.files.map((file) => file.path)])).toEqual([
    [2, ["new.md", "old.md"]],
    [1, ["review.md", "a.md"]],
  ]);
});

it("reuses the file viewer for source requests and keeps source and file selection when switching", () => {
  useToolDock.setState({ context: "a", selected: {}, tabs: [], activeId: "" });
  const dock = useToolDock.getState();
  dock.openFile({
    cwd: "/project",
    sessionId: "a",
    path: "plan.md",
    artifactMessageId: "run-a",
    view: "preview",
  });
  const initial = useToolDock.getState().tabs[0];
  dock.markFileDirty(initial.id, initial.activeFileId!, true);
  const source = dock.openSource({ cwd: "/project", sessionId: "a", attachmentId: "source-a" });
  expect(source.id).toBe(initial.id);
  expect(source.files?.[0].dirty).toBe(true);
  expect(source.activeFileId).toBe(initial.activeFileId);
  dock.openFile({
    cwd: "/project",
    sessionId: "a",
    path: "review.md",
    artifactMessageId: "run-a",
    view: "preview",
  });
  const final = useToolDock.getState().tabs[0];
  expect(useToolDock.getState().tabs).toHaveLength(1);
  expect(final.attachmentId).toBe("source-a");
  expect(final.sourceRevision).toBe(source.sourceRevision);
  expect(final.files).toHaveLength(2);
  const again = dock.openSource({ cwd: "/project", sessionId: "a", attachmentId: "source-a" });
  expect(again.sourceRevision).toBeGreaterThan(source.sourceRevision!);
});

it("opens sources without a project and attaches the eventual file request to the same viewer", () => {
  useToolDock.setState({ context: "a", selected: {}, tabs: [], activeId: "" });
  const dock = useToolDock.getState();
  const source = dock.openSource({ sessionId: "a", attachmentId: "source-a" });
  dock.openFile({ cwd: "/project", sessionId: "a", path: "plan.md", artifactMessageId: "run-a" });
  expect(useToolDock.getState().tabs).toHaveLength(1);
  expect(useToolDock.getState().tabs[0].id).toBe(source.id);
  expect(useToolDock.getState().tabs[0].attachmentId).toBe("source-a");
});
