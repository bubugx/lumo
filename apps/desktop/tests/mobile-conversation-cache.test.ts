import { expect, test, vi } from "vitest";
import { HistoryCache, mergeHistory } from "../../../packages/protocol/message-history";
import { createConversationCache } from "../../mobile/conversation-cache";
import type { MobileSession, Snapshot } from "@lumo/protocol/remote-types";

const session = (id: string, version = "host:1"): MobileSession => ({
  id,
  name: id,
  mode: "single",
  status: "completed",
  agentId: "codex",
  workspaceId: "",
  created: 1,
  messageTotal: 2,
  detailVersion: version,
  messageView: "full",
  messages: [1, 2].map((time) => ({
    id: `${id}-${time}`,
    time,
    name: "Agent",
    role: "assistant",
    text: "说明",
    status: "completed",
    blocks: [
      { id: `text-${time}`, type: "text", text: "说明", contentVersion: `text:${time}` },
      { id: `tool-${time}`, type: "tool", text: "检查结果", status: "completed" },
    ],
  })),
});
const snapshot = (sessions: MobileSession[], selectedSessionId = "a"): Snapshot => ({
  sessions,
  selectedSessionId,
  updated: 1,
  agents: [],
  workspaces: [],
});
const preview = (value: MobileSession): MobileSession => ({
  ...value,
  messageView: "preview",
  historyVersion: undefined,
  messages: value.messages.slice(-1).map((message) => ({
    ...message,
    blocks: message.blocks?.filter((block) => block.type === "text"),
  })),
});

test("inactive previews retain complete message structure and previously loaded history", () => {
  const initial = mergeHistory(snapshot([]), snapshot([session("a"), session("b")]));
  const next = mergeHistory(initial, snapshot([preview(session("a")), session("b")], "b"));
  const cached = next.sessions[0];
  expect(cached.messages).toBe(initial.sessions[0].messages);
  expect(cached.messages[0].blocks?.map((block) => block.type)).toEqual(["text", "tool"]);
  expect(cached.messageView).toBe("full");
  expect(cached.historyVersion).toBe("host:1");
});

test("a changed preview retains readable cached content while requiring a new detailed version", () => {
  const old = {
    ...session("a"),
    pendingApprovals: [{ messageId: "a-1", approval: { id: "old" } }],
  } as MobileSession;
  const initial = mergeHistory(snapshot([]), snapshot([old]));
  const next = mergeHistory(initial, snapshot([preview(session("a", "host:3"))], "b"));
  expect(next.sessions[0].detailVersion).toBe("host:3");
  expect(next.sessions[0].historyVersion).toBe("host:1");
  expect(next.sessions[0].pendingApprovals).toBeUndefined();
  const localUpdate = mergeHistory(next, { ...next, selectedSessionId: "a" });
  expect(localUpdate.sessions[0].historyVersion).toBe("host:1");
});

test("a fresh full response replaces changed blocks and late source versions cannot roll it back", () => {
  const initial = mergeHistory(snapshot([]), snapshot([session("a")]));
  const changed = session("a", "host:4");
  changed.messages[1].blocks![0].text = "新的正文";
  const next = mergeHistory(initial, snapshot([changed]));
  expect(next.sessions[0].messages[1].blocks![0].text).toBe("新的正文");
  expect(next.sessions[0].historyVersion).toBe("host:4");
  const delayed = mergeHistory(next, snapshot([session("a", "host:2")]));
  expect(delayed.sessions[0]).toBe(next.sessions[0]);
});

test("deleted sessions disappear and shortened transcripts invalidate cached content", () => {
  const initial = mergeHistory(snapshot([]), snapshot([session("a"), session("b")]));
  expect(mergeHistory(initial, snapshot([session("b")], "b")).sessions.map((s) => s.id)).toEqual([
    "b",
  ]);
  const shortened = { ...preview(session("a", "host:5")), messageTotal: 1 };
  const next = mergeHistory(initial, snapshot([shortened], "b"));
  expect(next.sessions[0].messages).toHaveLength(1);
  expect(next.sessions[0].messageView).toBe("preview");
  expect(next.sessions[0].historyVersion).toBeUndefined();
});

test("legacy hosts use the selected session to distinguish complete transcripts from previews", () => {
  const full = { ...session("a"), messageView: undefined, detailVersion: undefined };
  const initial = mergeHistory(snapshot([]), snapshot([full]));
  const limited = { ...preview(full), messageView: undefined };
  expect(mergeHistory(initial, snapshot([limited], "b")).sessions[0].messages).toHaveLength(2);
});

test("a fully replaced transcript with the same message count does not revive old messages", () => {
  const initial = mergeHistory(snapshot([]), snapshot([session("a")]));
  const replacement = session("a", "host:6");
  replacement.messages = session("replacement").messages;
  const next = mergeHistory(initial, snapshot([replacement]));
  expect(next.sessions[0].messages.map((message) => message.id)).toEqual([
    "replacement-1",
    "replacement-2",
  ]);
});

test("history cache bounds inactive sessions and bytes while preserving active reading", () => {
  const cache = new HistoryCache(1, 500);
  let state = cache.merge(
    snapshot([]),
    snapshot([session("a"), preview(session("b")), preview(session("c"))]),
  );
  state = cache.merge(
    state,
    snapshot([preview(session("a")), session("b"), preview(session("c"))], "b"),
  );
  state = cache.merge(
    state,
    snapshot([preview(session("a")), preview(session("b")), session("c")], "c"),
  );
  expect(state.sessions.find((s) => s.id === "a")?.messageView).toBe("preview");
  expect(state.sessions.find((s) => s.id === "b")?.messageView).toBe("full");
  const giant = session("c", "host:9");
  giant.messages[0].blocks![0].text = "长正文".repeat(1000);
  state = cache.merge(state, snapshot([preview(session("b")), giant], "c"));
  expect(state.sessions.find((s) => s.id === "c")?.messages[0].blocks![0].text.length).toBe(3000);
  state = cache.merge(state, snapshot([preview(giant), session("b")], "b"));
  expect(state.sessions.find((s) => s.id === "c")?.messageView).toBe("preview");
});

test("reordered catalogs retain each session's own history and evict from its matching preview", () => {
  const originals = Array.from({ length: 80 }, (_, index) => session(`session-${index}`, "host:4"));
  const previous = snapshot(originals, "session-0");
  const incoming = snapshot(
    originals
      .slice()
      .reverse()
      .filter((item) => item.id !== "session-2")
      .map((item) => preview(item)),
    "session-0",
  );
  const initial = JSON.stringify({ previous, incoming });
  const merged = mergeHistory(previous, incoming);
  expect(merged.sessions.map((item) => item.id)).toEqual(incoming.sessions.map((item) => item.id));
  for (const item of merged.sessions) {
    expect(item.messages).toBe(originals.find((old) => old.id === item.id)!.messages);
    expect(item.historyVersion).toBe("host:4");
  }
  const evicted = new HistoryCache(0).merge(previous, incoming);
  for (const item of evicted.sessions) {
    expect(item.messages.every((message) => message.id.startsWith(item.id + "-"))).toBe(true);
    expect(item.messageView).toBe(item.id === "session-0" ? "full" : "preview");
    expect(item.messages).toHaveLength(item.id === "session-0" ? 2 : 1);
  }
  expect(JSON.stringify({ previous, incoming })).toBe(initial);
});

test("duplicate catalog ids retain the first matching history and eviction preview", () => {
  const first = session("a", "host:4");
  const second = session("a", "host:5");
  const incoming = snapshot(
    [preview(session("a", "host:2")), preview(session("a", "host:3"))],
    "b",
  );
  const previous = snapshot([first, second]);
  expect(mergeHistory(previous, incoming).sessions).toEqual([first, first]);
  const evicted = new HistoryCache(0).merge(previous, incoming);
  expect(evicted.sessions.map((item) => item.detailVersion)).toEqual(["host:2", "host:2"]);
});

const scope = {
  deviceId: "computer",
  sessionId: "session",
  messageId: "message",
  blockId: "block",
  version: "v1",
};

test("complete text is reused across remounts, deduplicated and isolated by source and device", async () => {
  const cache = createConversationCache();
  let finish!: (text: string) => void;
  const read = vi.fn(
    () =>
      new Promise<string>((resolve) => {
        finish = resolve;
      }),
  );
  const first = cache.load(scope, read),
    second = cache.load(scope, read);
  expect(first).toBe(second);
  finish("完整正文");
  await first;
  expect(cache.peek(scope)).toBe("完整正文");
  expect(await cache.load(scope, read)).toBe("完整正文");
  expect(read).toHaveBeenCalledOnce();
  for (const change of [
    { deviceId: "other" },
    { sessionId: "other" },
    { messageId: "other" },
    { blockId: "other" },
    { version: "v2" },
  ])
    expect(cache.peek({ ...scope, ...change })).toBeUndefined();
});

test("failed reads never cache incomplete content and can be retried", async () => {
  const cache = createConversationCache();
  await expect(
    cache.load(scope, async () => {
      throw Error("offline");
    }),
  ).rejects.toThrow("offline");
  expect(cache.peek(scope)).toBeUndefined();
  expect(await cache.load(scope, async () => "重新读取的正文")).toBe("重新读取的正文");
});

test("authorization revocation clears private text and view state, and rejects late cache writes", async () => {
  const cache = createConversationCache();
  cache.view(scope.deviceId, scope.sessionId).expanded.add("group");
  let finish!: (text: string) => void;
  const pending = cache.load(
    scope,
    () =>
      new Promise<string>((resolve) => {
        finish = resolve;
      }),
  );
  cache.reconcile({
    status: "offline",
    authorization: "revoked",
    activeDeviceId: "computer",
    devices: [{ id: "computer", name: "电脑", status: "offline", authorized: false }],
    snapshot: snapshot([]),
    error: "",
  });
  finish("迟到的私有正文");
  await expect(pending).rejects.toThrow("授权已变化");
  expect(cache.peek(scope)).toBeUndefined();
  expect(cache.view(scope.deviceId, scope.sessionId).expanded.size).toBe(0);
});

test("text and view caches have bounded retention and oversized text remains usable without retention", async () => {
  const cache = createConversationCache(300, 2);
  await cache.load(scope, async () => "正文");
  await cache.load({ ...scope, version: "v2" }, async () => "新".repeat(60));
  expect(cache.peek(scope)).toBeUndefined();
  const huge = { ...scope, version: "huge" };
  expect((await cache.load(huge, async () => "字".repeat(200))).length).toBe(200);
  expect(cache.peek(huge)).toBeUndefined();
  cache.view("computer", "first").position = { y: 180, height: 1000, follow: false };
  cache.view("computer", "second").expanded.add("process");
  expect(cache.view("computer", "first").position?.y).toBe(180);
  cache.view("computer", "third");
  expect(cache.view("computer", "second").expanded.size).toBe(0);
});
