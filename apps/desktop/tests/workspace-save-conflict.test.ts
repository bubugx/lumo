import { expect, it } from "vitest";
import { initial } from "../src/lib/hub-defaults";
import { projectHostSessions } from "../src/lib/host-sessions";
import { insertTurnReply } from "../src/lib/sessions";
import { mergeWorkspaceSave, type HostSessionCreation } from "../src/lib/workspace-save-conflict";
import type { ScheduledTask, Session, Snapshot } from "../src/lib/types";

const plan: ScheduledTask = {
  id: "plan",
  name: "Plan",
  prompt: "Fixture",
  agentId: "codex",
  profileId: "",
  workspaceId: "",
  permissionMode: "ask",
  frequency: "once",
  time: "2020-01-01T00:00",
  intervalMinutes: 5,
  nextRun: 0,
  enabled: false,
  runs: [
    {
      id: "first",
      sessionId: "s",
      started: 1,
      status: "completed",
      notification: { state: "sending", channelIds: ["webhook"] },
      result: { text: "result", files: [] },
    },
  ],
};
const delivered = {
  ...plan.runs[0],
  notification: {
    state: "sent" as const,
    channelIds: ["webhook"],
    receipts: [{ channelId: "webhook", name: "Webhook", status: "sent" as const, at: 2 }],
  },
};

it("merges different runs and preserves new plan settings and the existing receipt", () => {
  const base: Snapshot = { ...initial, schedules: [plan] };
  const current = { ...base, schedules: [{ ...plan, runs: [delivered] }] };
  const disk = {
    ...base,
    schedules: [
      {
        ...plan,
        name: "Renamed",
        runs: [
          ...plan.runs,
          { id: "next", sessionId: "next", started: 3, status: "thinking" as const },
        ],
      },
    ],
  };
  expect(mergeWorkspaceSave(base, current, disk)?.schedules).toEqual([
    { ...disk.schedules[0], runs: [delivered, disk.schedules[0].runs[1]] },
  ]);
});

it("protects conflicting receipts and rejects a changed delivery binding", () => {
  const base: Snapshot = { ...initial, schedules: [plan] };
  const current = { ...base, schedules: [{ ...plan, runs: [delivered] }] };
  for (const notification of [
    { state: "error" as const, channelIds: ["webhook"] },
    { state: "sending" as const, channelIds: ["other"] },
  ]) {
    const disk = { ...base, schedules: [{ ...plan, runs: [{ ...plan.runs[0], notification }] }] };
    expect(mergeWorkspaceSave(base, current, disk)).toBeUndefined();
  }
});

const chat = (id: string): Session => ({
  id,
  name: id,
  agentId: "codex",
  profileId: "",
  workspaceId: "",
  mode: "single",
  roleIds: [],
  nativeIds: {},
  status: "completed",
  created: 1,
  messages: [
    {
      id: `${id}-reply`,
      role: "assistant",
      name: "Agent",
      status: "completed",
      time: 1,
      finishedAt: 2,
      blocks: [{ id: "text", type: "text", text: "Initial answer" }],
    },
  ],
});

it("requires the exact observed Host creation before accepting a concurrent insert", () => {
  const created = { ...chat("cli"), messages: [] };
  const edited = chat("cli");
  const base: Snapshot = { ...initial, sessions: [], hostSessionRevision: 3 };
  const disk = { ...base, sessions: [created], hostSessionRevision: 4 };
  const local = { ...disk, sessions: [edited] };
  const seen = (revision: number) =>
    new Map([[created.id, { session: created, revision, cliReplay: true }]]);
  expect(mergeWorkspaceSave(base, local, disk, false, seen(4))).toEqual({});
  expect(mergeWorkspaceSave(base, local, disk)).toBeUndefined();
  for (const revision of [3, 5])
    expect(mergeWorkspaceSave(base, local, disk, false, seen(revision))).toBeUndefined();
  for (const changed of [{ name: "other" }, { messages: [{ ...edited.messages[0], id: "other" }] }])
    expect(
      mergeWorkspaceSave(
        base,
        local,
        { ...disk, sessions: [{ ...created, ...changed }] },
        false,
        seen(4),
      ),
    ).toBeUndefined();
  expect(
    mergeWorkspaceSave(
      base,
      { ...local, sessions: [{ ...edited, created: 10 }] },
      disk,
      false,
      seen(4),
    ),
  ).toBeUndefined();
  expect(mergeWorkspaceSave(base, local, disk, true, seen(4))).toBeUndefined();
});

it("rejects missing timestamps and any truncation or replacement of the creation messages", () => {
  const created = chat("cli");
  const base: Snapshot = { ...initial, sessions: [], hostSessionRevision: 0 };
  function merge(original: Session, edited: Session) {
    const disk = { ...base, hostSessionRevision: 1, sessions: [original] };
    return mergeWorkspaceSave(
      base,
      { ...disk, sessions: [edited] },
      disk,
      false,
      new Map([[original.id, { session: original, revision: 1, cliReplay: true }]]),
    );
  }
  const extra = { ...created.messages[0], id: "next" };
  const extended = { ...created, messages: [...created.messages, extra] };
  expect(merge(created, extended)).toEqual({});
  expect(merge(created, { ...created, messages: [] })).toBeUndefined();
  expect(merge(created, { ...created, messages: [extra] })).toBeUndefined();
  expect(
    merge({ ...created, created: Number.NaN }, { ...extended, created: Number.NaN }),
  ).toBeUndefined();
  expect(
    merge(
      { ...created, created: undefined } as unknown as Session,
      { ...extended, created: undefined } as unknown as Session,
    ),
  ).toBeUndefined();
});

it("merges an evolved CLI chat only when both copies share its native creation command", () => {
  const created = { ...chat("cli"), messages: [], hostCreationCommandId: "remote.create.original" };
  const base = { ...initial, sessions: [], hostSessionRevision: 3 };
  const disk = { ...base, hostSessionRevision: 4, sessions: [{ ...created, name: "CLI thread" }] };
  const local = { ...disk, sessions: [{ ...created, pinnedAt: 12 }] };
  const creations = new Map([[created.id, { session: created, revision: 4, cliReplay: true }]]);
  expect(mergeWorkspaceSave(base, local, disk, false, creations)).toMatchObject({
    sessions: [{ ...created, name: "CLI thread", pinnedAt: 12 }],
  });
  expect(
    mergeWorkspaceSave(
      base,
      local,
      {
        ...disk,
        sessions: [{ ...disk.sessions[0], hostCreationCommandId: "remote.create.other" }],
      },
      false,
      creations,
    ),
  ).toBeUndefined();
});

it("preserves independent session reordering and never acknowledges a newer result by mistake", () => {
  const first = chat("first"),
    other = chat("other");
  const base: Snapshot = { ...initial, sessions: [first, other] };
  const current = {
    ...base,
    sessions: [
      { ...first, viewedResultId: JSON.stringify(["completed", "first-reply", 2]) },
      other,
    ],
  };
  const revised = {
    ...first,
    messages: [...first.messages, { ...first.messages[0], id: "new-result", finishedAt: 4 }],
  };
  const disk = { ...base, sessions: [other, revised] };
  expect(mergeWorkspaceSave(base, current, disk)?.sessions).toEqual([
    other,
    { ...revised, viewedResultId: undefined },
  ]);
});

function hostCreation() {
  const base: Snapshot = {
    ...initial,
    hostSessionRevision: 5,
    hostEventCursor: 10,
    sessions: [chat("parent")],
  };
  const created: Session = {
    ...chat("delegated"),
    created: 20,
    directory: "/tmp/new-host-session",
    lumoDelegation: { parentSessionId: "parent", sourceRunId: "run", kind: "session" },
    status: "idle",
    messages: [],
  };
  const event = {
    sequence: 11,
    at: 20,
    kind: "session.changed",
    commandId: "create",
    sessionId: created.id,
    data: { revision: 6, mutation: { create: [created], invalidateNative: [] } },
  };
  const projected = { ...base, ...projectHostSessions(base, event) };
  const creations = new Map<string, HostSessionCreation>([
    [created.id, { revision: 6, session: created }],
  ]);
  return { base, created, projected, creations };
}

it("rebases a running host-created conversation on its shared creation, keeping disk metadata and local history", () => {
  const { base, created, projected, creations } = hostCreation();
  const running: Session = {
    ...created,
    status: "thinking",
    nativeIds: { codex: "thread" },
    messages: [
      { ...chat("delegated").messages[0], id: "question", role: "user", time: 22 },
      { ...chat("delegated").messages[0], status: "thinking", time: 23 },
    ],
  };
  const current = { ...projected, hostEventCursor: 14, sessions: [base.sessions[0], running] };
  const disk = {
    ...projected,
    hostEventCursor: 10,
    sessions: [base.sessions[0], { ...created, name: "Renamed on host", pinnedAt: 21 }],
  };
  expect(mergeWorkspaceSave(base, current, disk)).toBeUndefined();
  const patch = mergeWorkspaceSave(base, current, disk, false, creations);
  expect(patch).toEqual({
    sessions: [base.sessions[0], { ...running, name: "Renamed on host", pinnedAt: 21 }],
  });
  expect(patch?.sessions?.[1].messages).toBe(running.messages);
  expect(mergeWorkspaceSave(disk, { ...current, ...patch }, disk, false, creations)).toEqual({});
  const relocated = {
    ...disk,
    sessions: [base.sessions[0], { ...created, directory: "/tmp/other-host-session" }],
  };
  expect(mergeWorkspaceSave(base, current, relocated, false, creations)).toBeUndefined();
});

it("keeps shared messages once and retains independent additions, refusing a divergent edit to one message", () => {
  const { base, created, projected, creations } = hostCreation();
  const question = {
    ...chat("shared").messages[0],
    id: "question",
    role: "user" as const,
    time: 22,
  };
  const answer = { ...chat("local").messages[0], time: 23 };
  const progress = { ...chat("disk").messages[0], time: 24 };
  const running = { ...created, messages: [question, answer] };
  const current = { ...projected, sessions: [base.sessions[0], running] };
  const disk = {
    ...projected,
    sessions: [base.sessions[0], { ...created, messages: [{ ...question }, progress] }],
  };
  expect(mergeWorkspaceSave(base, current, disk, false, creations)?.sessions).toEqual([
    base.sessions[0],
    { ...running, viewedResultId: undefined, messages: [question, answer, progress] },
  ]);
  const conflicting = {
    ...disk,
    sessions: [base.sessions[0], { ...created, messages: [{ ...question, name: "Other" }] }],
  };
  expect(mergeWorkspaceSave(base, current, conflicting, false, creations)).toBeUndefined();
});

it("keeps earlier host output before the latest local question when both writers append", () => {
  const session = chat("same");
  const base = { ...initial, sessions: [session] };
  const earlier = { ...session.messages[0], id: "progress", time: 3 };
  const later = { ...session.messages[0], id: "question", role: "user" as const, time: 4 };
  const local = { ...session, messages: [...session.messages, later] };
  const disk = { ...session, messages: [...session.messages, earlier] };
  for (const [a, b] of [
    [local, disk],
    [disk, local],
  ]) {
    const result = mergeWorkspaceSave(base, { ...base, sessions: [a] }, { ...base, sessions: [b] });
    expect(result?.sessions?.[0].messages).toEqual([...session.messages, earlier, later]);
  }
});

it("never carries a pending message into a replacement of an already saved conversation", () => {
  const session = chat("reused");
  const base = { ...initial, sessions: [session] };
  const pending = { ...session, messages: [...session.messages, ...chat("pending").messages] };
  const replacement = { ...session, created: 30, messages: chat("replacement").messages };
  expect(
    mergeWorkspaceSave(
      base,
      { ...base, sessions: [pending] },
      { ...base, sessions: [replacement] },
    ),
  ).toBeUndefined();
});

it.each([false, true])(
  "keeps a late reply in its original turn (queued question: %s)",
  (queued) => {
    const session = chat("turns");
    const question = { ...session.messages[0], id: "first", role: "user" as const };
    const second = { ...question, id: "second", time: 2 };
    const answer = { ...session.messages[0], time: 3 };
    const third = { ...question, id: "third", time: 4 };
    const messages = queued ? [question, second] : [question];
    const base = { ...initial, sessions: [{ ...session, messages }] };
    const local = { ...session, messages: [question, second, third] };
    const disk = { ...session, messages: insertTurnReply(messages, question.id, answer) };
    for (const [a, b] of [
      [local, disk],
      [disk, local],
    ]) {
      const result = mergeWorkspaceSave(
        base,
        { ...base, sessions: [a] },
        { ...base, sessions: [b] },
      );
      expect(result?.sessions?.[0].messages).toEqual([question, answer, second, third]);
    }
  },
);

it("merges questions in time order even when an earlier turn already has a late reply", () => {
  const session = chat("history");
  const first = { ...session.messages[0], id: "first", role: "user" as const };
  const second = { ...first, id: "second", time: 2 };
  const messages = insertTurnReply([first, second], first.id, { ...session.messages[0], time: 3 });
  const base = { ...initial, sessions: [{ ...session, messages }] };
  const earlier = { ...first, id: "earlier", time: 4 };
  const later = { ...first, id: "later", time: 5 };
  const append = (row: typeof first) => ({
    ...base,
    sessions: [{ ...session, messages: [...messages, row] }],
  });
  for (const [a, b] of [
    [earlier, later],
    [later, earlier],
  ]) {
    const merged = mergeWorkspaceSave(base, append(a), append(b));
    expect(merged?.sessions?.[0].messages).toEqual([...messages, earlier, later]);
  }
});

it("rejects a reply with conflicting or deleted parent questions", () => {
  const session = chat("missing");
  const question = { ...session.messages[0], id: "first", role: "user" as const };
  const second = { ...question, id: "second", time: 2 };
  const answer = { ...session.messages[0], time: 3 };
  const snapshot = (messages: Session["messages"]) => ({
    ...initial,
    sessions: [{ ...session, messages }],
  });
  const base = snapshot([question, second]);
  const reply = snapshot([question, answer, second]);
  for (const other of [snapshot([question, second, answer]), snapshot([second])]) {
    expect(mergeWorkspaceSave(base, reply, other)).toBeUndefined();
    expect(mergeWorkspaceSave(base, other, reply)).toBeUndefined();
  }
});

it("rejects overlapping saves with duplicate message IDs instead of dropping a row", () => {
  const session = chat("duplicate");
  const base = { ...initial, sessions: [session] };
  const local = { ...session, messages: [...session.messages, ...session.messages] };
  const disk = { ...session, messages: [...session.messages, ...chat("other").messages] };
  expect(
    mergeWorkspaceSave(base, { ...base, sessions: [local] }, { ...base, sessions: [disk] }),
  ).toBeUndefined();
});

it("rejects concurrent reuse of a session ID and protects a deleted host-created row", () => {
  const { base, created, projected, creations } = hostCreation();
  const edited = { ...created, messages: chat("delegated").messages };
  const current = { ...projected, sessions: [base.sessions[0], edited] };
  const recreated = {
    ...projected,
    sessions: [base.sessions[0], { ...created, created: 30, name: "Different session" }],
  };
  expect(mergeWorkspaceSave(base, current, recreated, false, creations)).toBeUndefined();

  const deleted = { ...projected, sessions: base.sessions };
  expect(mergeWorkspaceSave(base, deleted, projected, false, creations)).toEqual({});
  const deletionAfterCreation = { ...deleted, hostSessionRevision: 7 };
  expect(mergeWorkspaceSave(base, deletionAfterCreation, projected, false, creations)).toEqual({});
  expect(mergeWorkspaceSave(base, deletionAfterCreation, projected)).toBeUndefined();
  expect(mergeWorkspaceSave(base, deleted, projected)?.sessions).toEqual(projected.sessions);
  expect(mergeWorkspaceSave(base, projected, deleted, false, creations)?.sessions).toEqual(
    base.sessions,
  );
  expect(mergeWorkspaceSave(base, current, deleted, false, creations)).toBeUndefined();
});

it("keeps newer renderer structure when the competing save holds an older host revision", () => {
  const { base, created, projected, creations } = hostCreation();
  const disk = {
    ...base,
    sessions: [{ ...base.sessions[0], pinnedAt: 12 }],
  };
  const current = { ...projected, hostEventCursor: 15 };
  expect(mergeWorkspaceSave(base, current, disk, false, creations)).toEqual({
    sessions: [disk.sessions[0], created],
  });
  expect(
    mergeWorkspaceSave(base, current, { ...disk, hostSessionRevision: 4 }, false, creations),
  ).toBeUndefined();
  expect(
    mergeWorkspaceSave(base, current, { ...disk, hostEventCursor: 16 }, false, creations),
  ).toBeUndefined();
});
