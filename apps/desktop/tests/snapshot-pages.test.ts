import { zstdCompressSync } from "node:zlib";
import { expect, it, vi } from "vitest";
import { searchConversations } from "../src/lib/conversation-search";
import { historyOffsets, historyWindowStart } from "../src/lib/history-window";
import { decodeSnapshotBytes } from "../src/lib/snapshot-bytes";
import { decodeWorkspaceSnapshot } from "../src/lib/snapshot-decoding";
import { createSnapshotTransfer } from "../src/lib/snapshot-delta";
import { encodeSnapshot } from "../src/lib/snapshot-encoding";
import { pendingBlocks, coldEstimate, readSearchBlocks } from "../src/lib/snapshot-pages";
import { executionSources, pendingFilePages } from "../src/lib/execution-overview";
import {
  pendingSubagentPages,
  rememberSubagentRecords,
  sessionSubagents,
} from "../src/lib/subagents";
import type { SnapshotPart } from "../src/lib/snapshot-parts";
import type { Snapshot } from "../src/lib/types";

const body = [
  [{ type: "text", text: "测试中文👩‍💻".repeat(4000) }],
  [{ type: "tool", text: "next" }],
];
const raw = body.map((p) => Buffer.from(JSON.stringify(p)));
const compressed = raw.map((p) => zstdCompressSync(p));
const spans = compressed.map((p, i) => [p.length, raw[i].length, body[i].length]);
const entry = [0, 0, spans, [12000, -1], body[0][0].text.length + 4];
function wire(entries: unknown[] = [entry], missing = false) {
  const state = {
    version: 1,
    _historyBase: "a".repeat(64),
    sessions: [
      {
        id: "s",
        name: "sample",
        messages: [
          { id: "m", role: "assistant", status: "completed" },
          { id: "live", status: "thinking", blocks: missing ? undefined : [] },
        ],
      },
    ],
  };
  const header = Buffer.from(JSON.stringify([state, entries]));
  const frame = Buffer.alloc(8);
  frame.write("LWP1");
  frame.writeUInt32LE(header.length, 4);
  return Uint8Array.from(Buffer.concat([frame, header, ...compressed])).buffer;
}
it("keeps unopened pages cold across a metadata save and preserves the materialized identity", async () => {
  const writes: unknown[] = [];
  const transfer = createSnapshotTransfer(async (value) => {
    writes.push(value);
    return { generation: "b".repeat(64) };
  });
  const state = await transfer.load(() => decodeWorkspaceSnapshot<Snapshot>(wire()));
  const [first, active] = state.sessions[0].messages;
  expect(pendingBlocks(first)).toBeDefined();
  expect(pendingBlocks(active)).toBeUndefined();
  expect(coldEstimate(first)).toEqual({
    lengths: [12000, -1],
    characters: body[0][0].text.length + 4,
  });
  expect(readSearchBlocks(first)).toEqual(body.flat());
  expect(pendingBlocks(first)).toBeDefined();
  await transfer.save(state);
  expect(pendingBlocks(first)).toBeDefined();
  expect(writes[0]).toMatchObject({ _historyDelta: { histories: [[0, 0]], reuse: [] } });
  expect((writes[0] as Snapshot).sessions[0].messages).toEqual([]);
  expect(first.blocks).toEqual(body.flat());
  expect(pendingBlocks(first)).toBeUndefined();
  expect(JSON.parse(JSON.stringify(state)).sessions[0].messages[0].blocks).toEqual(body.flat());
  await transfer.save(state);
  expect(writes[1]).toMatchObject({ _historyDelta: { histories: [[0, 0]], reuse: [] } });
  first.blocks = [];
  await transfer.save(state);
  expect(writes[2]).toMatchObject({ _historyDelta: { reuse: [] } });
  expect((writes[2] as Snapshot).sessions[0].messages[0].blocks).toEqual([]);
});
it("preserves edits to an unread message and keeps the history guard after a host revision", async () => {
  let payload: Snapshot | undefined;
  const transfer = createSnapshotTransfer(async (value) => {
    payload = value as Snapshot;
    return { generation: "b".repeat(64) };
  });
  const read = () => decodeWorkspaceSnapshot<Snapshot>(wire());
  const state = await transfer.load(read);
  state.sessions[0].messages[0].blocks = [];
  await transfer.save(state);
  expect(payload!.sessions[0].messages[0].blocks).toEqual([]);
  const reload = await transfer.load(read);
  await transfer.save({ ...reload, hostSessionRevision: 1 });
  expect(payload).toMatchObject({
    _historyDelta: { base: "a".repeat(64), histories: [[0, 0]], reuse: [] },
  });
  expect(payload!.sessions[0].messages).toEqual([]);
});

it("guards a new workspace and inline histories across revision changes without reusing pages", async () => {
  const generation = `raw:${"a".repeat(64)}`;
  const write = vi.fn(async (_payload: unknown) => ({ generation }));
  const transfer = createSnapshotTransfer(write);
  const state = {
    version: 1,
    sessions: [{ id: "s", messages: [{ id: "m", blocks: [{ text: "history" }] }] }],
  };
  await transfer.load(async () => null);
  await transfer.save(state);
  expect(write).toHaveBeenLastCalledWith({
    ...state,
    _historyDelta: { base: "missing", reuse: [] },
  });
  await transfer.save({ ...state, hostSessionRevision: 1 });
  expect(write).toHaveBeenLastCalledWith({
    ...state,
    hostSessionRevision: 1,
    _historyDelta: { base: generation, reuse: [] },
  });
  const loaded = await transfer.load(async () => ({ ...state, _historyBase: generation }));
  await transfer.save(loaded);
  expect(write).toHaveBeenLastCalledWith({
    ...state,
    _historyDelta: { base: generation, reuse: [] },
  });
});

it("keeps the acknowledged base when rejecting a reload and guards writes with an accepted base", async () => {
  const write = vi.fn(async (_payload: unknown) => ({ generation: "a".repeat(64) }));
  const transfer = createSnapshotTransfer(write);
  const read = (generation: string) => async () => ({
    version: 1,
    _historyBase: generation.repeat(64),
    sessions: [],
  });
  const original = await transfer.load(read("a"));
  await expect(
    transfer.load(read("b"), () => {
      throw Error("Conflicting edits");
    }),
  ).rejects.toThrow("Conflicting edits");
  await transfer.save(original);
  expect(write).toHaveBeenLastCalledWith(
    expect.objectContaining({ _historyDelta: { base: "a".repeat(64), reuse: [] } }),
  );

  const fresh = await transfer.load(read("b"), () => {});
  await transfer.save({ ...fresh, hostSessionRevision: 1 });
  expect(write).toHaveBeenLastCalledWith(
    expect.objectContaining({ _historyDelta: { base: "b".repeat(64), reuse: [] } }),
  );
});

it("keeps history cold when encoding a full save and rejects a damaged page", async () => {
  type Request = { id: number; parts: SnapshotPart[]; complete: boolean; gzip: boolean };
  type Reply = { id: number; bytes?: ArrayBuffer; error?: string };
  let receive!: (event: { data: Request }) => Promise<void>;
  const reply = vi.fn();
  vi.stubGlobal("postMessage", reply);
  vi.stubGlobal("onmessage", undefined);
  try {
    await import("../src/lib/snapshot.worker");
    receive = globalThis.onmessage as typeof receive;
    vi.stubGlobal(
      "Worker",
      class {
        onmessage?: (event: { data: Reply }) => void;
        postMessage(request: Request) {
          reply.mockImplementation((data: Reply) => this.onmessage?.({ data }));
          void receive({ data: structuredClone(request) });
        }
        terminate() {}
      },
    );
    const snapshot = await decodeWorkspaceSnapshot<Snapshot>(wire());
    const message = snapshot.sessions[0].messages[0];
    const identity = pendingBlocks(message);
    const encoded = await encodeSnapshot(snapshot, true);
    expect(pendingBlocks(message)).toBe(identity);
    expect(identity).toEqual([]);
    expect((await decodeSnapshotBytes<Snapshot>(encoded)).sessions[0].messages[0].blocks).toEqual(
      body.flat(),
    );

    const damaged = wire();
    const pageStart = 8 + new DataView(damaged).getUint32(4, true);
    new Uint8Array(damaged)[pageStart] = 0;
    const unreadable = await decodeWorkspaceSnapshot<Snapshot>(damaged);
    await expect(encodeSnapshot(unreadable)).rejects.toThrow("无法序列化客户端状态");
    expect(pendingBlocks(unreadable.sessions[0].messages[0])).toEqual([]);
  } finally {
    vi.unstubAllGlobals();
  }
});

it("rejects a truncated, conflicting or misdirected frame before publishing any state", async () => {
  for (const packet of [
    wire().slice(0, -1),
    wire([entry, entry]),
    wire([entry], true),
    wire([[0, 1, spans]]),
    wire([[1, 0, spans]]),
    wire([[0, 0, []]]),
    wire([[0, 0, [[1, 2, 65]]]]),
  ]) {
    await expect(decodeWorkspaceSnapshot(packet)).rejects.toThrow();
  }
});
it("estimates the window and searches across pages without expanding the stored message", async () => {
  const { sessions } = await decodeWorkspaceSnapshot<Snapshot>(wire());
  const [first, active] = sessions[0].messages;
  const messages = [first, active, { ...active, id: "latest" }];
  const budget = { messages: 16, characters: body[0][0].text.length + 3 };
  expect(historyWindowStart(messages, messages.length, budget)).toBe(1);
  const heights = (width: number) => historyOffsets(messages, new Map(), width);
  const narrow = heights(240);
  const wide = heights(860);
  expect(historyOffsets(messages, new Map([[first.id, 333]]), 860)[1]).toBe(333);
  expect(pendingBlocks(first)).toBeDefined();
  expect(await searchConversations(sessions, "👩‍💻 next")).toEqual(["s"]);
  expect(await searchConversations(sessions, "absent")).toEqual([]);
  expect(pendingBlocks(first)).toBeDefined();
  expect(first.blocks).toEqual(body.flat());
  expect(historyWindowStart(messages, messages.length, budget)).toBe(1);
  expect(heights(240)).toEqual(narrow);
  expect(heights(860)).toEqual(wide);
});

it("reads attachment sources and queues file inference without inflating unopened tool pages", async () => {
  const state = await decodeWorkspaceSnapshot<Snapshot>(wire());
  const session = state.sessions[0];
  const [historical] = session.messages;
  const attachment = {
    id: "file",
    name: "brief.md",
    path: "brief.md",
    mime: "text/markdown",
    size: 5,
  };
  session.messages.push({
    id: "source",
    name: "User",
    role: "user",
    time: 1,
    blocks: [],
    attachments: [attachment],
  });

  expect(executionSources(session)).toEqual([{ ...attachment, messageId: "source", time: 1 }]);
  expect(pendingFilePages(historical)?.pages).toEqual(spans);
  expect(pendingBlocks(historical)).toEqual([]);
  historical.fileChanges = [];
  expect(pendingFilePages(historical)).toBeUndefined();
  expect(pendingBlocks(historical)).toEqual([]);
  expect(pendingSubagentPages(historical)?.pages).toEqual(spans);
  rememberSubagentRecords(historical, [
    {
      id: "child-tool",
      type: "tool",
      text: JSON.stringify({
        type: "collabAgentToolCall",
        tool: "spawnAgent",
        receiverThreadIds: ["child"],
        agentsStates: { child: { status: "completed" } },
      }),
    },
  ]);
  expect(sessionSubagents(session).map((agent) => [agent.id, agent.state])).toEqual([
    ["child", "completed"],
  ]);
  expect(pendingSubagentPages(historical)).toBeUndefined();
  expect(pendingBlocks(historical)).toEqual([]);
});
