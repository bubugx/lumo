import { beforeEach, expect, test } from "vitest";
import { mergeHistory } from "../../../packages/protocol/message-history";
import { outgoingByAnchor } from "../../../apps/mobile/outgoing-message";
import { teamTargets } from "../src/lib/team-targets";
import { recordTeamFrames } from "../src/lib/team-events";
import { replayTeam } from "../../../plugins/office/src/model.mjs";
import { useToolDock } from "../src/lib/tool-dock";
import type { Snapshot } from "../../../packages/protocol/remote-types";
import type { TeamRun } from "../src/lib/types";
const snapshot = (ids: number[]): Snapshot => ({
  updated: 1,
  agents: [],
  workspaces: [],
  sessions: [
    {
      id: "s",
      name: "会话",
      workspaceId: "w",
      agentId: "a",
      created: 1,
      status: "thinking",
      mode: "single",
      messageTotal: 80,
      messages: ids.map((time) => ({
        id: String(time),
        name: "",
        role: "assistant",
        text: "回复" + time,
        time,
      })),
    },
  ],
});
beforeEach(() =>
  useToolDock.setState({ tabs: [], activeId: "", context: "", selected: {} }),
);
test("live bounded snapshots preserve paged mobile history and update active chunks without duplication", () => {
  let state = snapshot(Array.from({ length: 25 }, (_, i) => i + 30));
  const history = snapshot(Array.from({ length: 30 }, (_, i) => i));
  state = mergeHistory(state, {
    ...state,
    sessions: [
      {
        ...state.sessions[0],
        messages: [
          ...history.sessions[0].messages,
          ...state.sessions[0].messages,
        ],
      },
    ],
  });
  state = mergeHistory(
    state,
    snapshot(Array.from({ length: 25 }, (_, i) => i + 45)),
  );
  expect(state.sessions[0].messages.map((m) => Number(m.id))).toEqual(
    Array.from({ length: 70 }, (_, i) => i),
  );
  const tail = snapshot([69, 70]);
  tail.sessions[0].messages[0].text = "新流式内容";
  state = mergeHistory(state, tail);
  expect(state.sessions[0].messages.find((m) => m.id === "69")?.text).toBe(
    "新流式内容",
  );
  expect(new Set(state.sessions[0].messages.map((m) => m.id)).size).toBe(71);
});
test("mobile preserves host turn order and inserts an unsynced send before a newly received reply", () => {
  const previous = snapshot([1, 3]);
  const incoming = snapshot([1, 5, 3]);
  incoming.sessions[0].messages[1].role = "user";
  const messages = mergeHistory(previous, incoming).sessions[0].messages;
  expect(messages.map(message => message.id)).toEqual(["1", "5", "3"]);
  const outgoing = { id: "local", afterId: "1", sessionId: "s", deviceId: "desktop", text: "hello", attachments: [], accepted: true };
  expect(outgoingByAnchor(previous.sessions[0].messages, [outgoing]).get("1")).toEqual([outgoing]);
});
test("switching tool contexts preserves each file/tab and background opens cannot steal focus", () => {
  const dock = useToolDock.getState();
  dock.activateContext("a");
  dock.openFile({ sessionId: "a", cwd: "/a", path: "/a/file.ts" });
  const a = useToolDock.getState().tabs[0];
  const draft = a.files![0].id;
  dock.markFileDirty(a.id, draft, true);
  dock.activateContext("b");
  expect(useToolDock.getState().activeId).toBe("");
  const b = dock.open("browser", { url: "http://localhost:3000" });
  dock.open("terminal", { sessionId: "a", terminalId: "bg", shell: true });
  dock.openFile({ sessionId: "a", cwd: "/a", path: "/a/other.ts" }, false);
  expect(useToolDock.getState().activeId).toBe(b.id);
  dock.activateContext("a");
  expect(useToolDock.getState().activeId).toBe(a.id);
  const viewer = useToolDock.getState().tabs.find((t) => t.id === a.id);
  expect(viewer?.activeFileId).toBe(draft);
  expect(viewer?.files?.map(file => [file.path, !!file.dirty])).toEqual([["/a/file.ts", true], ["/a/other.ts", false]]);
  dock.activateContext("b");
  expect(useToolDock.getState().activeId).toBe(b.id);
});
test("explicit member identities and pasted Chinese mentions bypass coordinator without partial-name matches", () => {
  const roles = [
    { id: "a", name: "产品战略负责人" },
    { id: "b", name: "产品探索顾问" },
    { id: "c", name: "产品" },
  ];
  expect(teamTargets(roles, ["a"], "请汇总")).toEqual(["a"]);
  expect(teamTargets(roles, [], "@产品战略负责人 请汇总")).toEqual(["a"]);
  expect(teamTargets(roles, [], "请转交 @产品探索顾问：分析")).toEqual(["b"]);
  expect(teamTargets(roles, [], "普通消息")).toEqual([]);
});
test("replay follows recorded assignment and simultaneous activations, without projecting future results", () => {
  const base: TeamRun = {
    id: "r",
    userMessageId: "u",
    coordinatorId: "a",
    status: "active",
    revision: 1,
    tasks: [
      {
        id: "t1",
        roleId: "a",
        title: "分析",
        phase: "work",
        instruction: "",
        access: "read",
        paths: [],
        dependsOn: [],
        status: "pending",
      },
      {
        id: "t2",
        roleId: "b",
        title: "验证",
        phase: "review",
        instruction: "",
        access: "read",
        paths: [],
        dependsOn: [],
        status: "pending",
      },
    ],
  };
  const frames = recordTeamFrames(undefined, base, 100);
  const active = {
    ...base,
    revision: 2,
    timeline: frames,
    tasks: base.tasks.map((t) => ({ ...t, status: "running" as const })),
  };
  const running = recordTeamFrames(base, active, 200); // Use the actual prior saved frames below.
  const events = [...frames, ...running];
  expect(
    replayTeam(active, events, 1).tasks.every((t) => t.status === "pending"),
  ).toBe(true);
  expect(
    replayTeam(active, events, events.length - 1).tasks.filter(
      (t) => t.status === "running",
    ),
  ).toHaveLength(2);
  const completed = {
    ...active,
    revision: 3,
    tasks: active.tasks.map((t) => ({ ...t, status: "completed" as const })),
  };
  const final = recordTeamFrames(
    { ...active, timeline: events },
    completed,
    300,
  );
  expect(
    replayTeam(completed, final, final.length - 1).tasks.every(
      (t) => t.status === "completed",
    ),
  ).toBe(true);
});
