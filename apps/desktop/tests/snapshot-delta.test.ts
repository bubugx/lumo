import { gunzipSync } from "node:zlib";
import { beforeEach, expect, it, vi } from "vitest";
import { call } from "../src/lib/bridge";
import { diagnostic } from "../src/lib/diagnostics";
import { snapshotBytes } from "../src/lib/snapshot-bytes";

const native = vi.hoisted(() => vi.fn());
vi.mock("@tauri-apps/api/core", () => ({ invoke: native }));
vi.mock("../src/lib/desktop-surface", () => ({ isLumoDesktop: () => true }));
vi.mock("@tauri-apps/plugin-dialog", () => ({ open: vi.fn() }));
vi.mock("../src/lib/diagnostics", () => ({ diagnostic: vi.fn() }));
vi.mock("../src/lib/snapshot-encoding", () => ({
  encodeSnapshot: (value: unknown, gzip: boolean) => snapshotBytes(JSON.stringify(value), gzip),
}));

const save = (snapshot: unknown) => call("save_state", { snapshot });
const load = () => call("load_state");
const message = (id: string, status = "completed") => ({
  id,
  status,
  blocks: [{ id: "block", type: "text", text: "历史 " + id }],
});
const workspace = (...messages: ReturnType<typeof message>[]) => ({
  version: 1,
  hostEventCursor: 42,
  sessions: [{ id: "a", messages }],
});

function wire(index: number) {
  const [command, bytes] = native.mock.calls[index];
  expect(command).toBe("save_state_fast");
  const data = new Uint8Array(bytes);
  return JSON.parse(new TextDecoder().decode(data[0] === 31 ? gunzipSync(data) : data));
}

beforeEach(async () => {
  native.mockReset().mockResolvedValueOnce(new TextEncoder().encode("null").buffer);
  await load();
  native.mockClear().mockResolvedValue({ generation: "g1" });
});

it("reports a rejected merge separately and keeps its unaccepted disk generation out of saves", async () => {
  const original = workspace(message("saved locally"));
  await save(original);
  const disk = { ...workspace(message("saved elsewhere")), _historyBase: "a".repeat(64) };
  native.mockResolvedValueOnce(new TextEncoder().encode(JSON.stringify(disk)).buffer);
  await expect(
    call("load_state", {
      reconcile: () => {
        throw new Error("incompatible changes");
      },
    }),
  ).rejects.toThrow("incompatible changes");
  expect(diagnostic).toHaveBeenLastCalledWith(
    "native_error",
    "workspace_reconcile",
    expect.any(Number),
  );

  await save(original);
  expect(wire(2)._historyDelta.base).toBe("g1");

  native.mockResolvedValueOnce(new TextEncoder().encode(JSON.stringify(disk)).buffer);
  const reconciled = await call<typeof original>("load_state", { reconcile: vi.fn() });
  await save(reconciled);
  expect(wire(4)._historyDelta).toMatchObject({ base: disk._historyBase, histories: [[0, 0]] });
});

it("moves acknowledged blocks with their message, preserving edits, deletions and the new cursor", async () => {
  const original = workspace(message("remove"), message("keep"), message("edit"));
  await save(original);
  expect(wire(0)).toEqual({ ...original, _historyDelta: { base: "missing", reuse: [] } });
  const [, keep, edit] = original.sessions[0].messages;
  const next = {
    ...original,
    hostEventCursor: 43,
    sessions: [
      { id: "new", messages: [message("fresh")] },
      {
        id: "a",
        messages: [{ ...edit, blocks: [...edit.blocks] }, Object.freeze({ ...keep, name: "改名" })],
      },
    ],
  };
  native.mockResolvedValueOnce({ generation: "g2" });
  await save(next);
  expect(wire(1)).toEqual({
    ...next,
    sessions: [
      next.sessions[0],
      {
        id: "a",
        messages: [edit, { id: "keep", status: "completed", name: "改名" }],
      },
    ],
    _historyDelta: { base: "g1", reuse: [[1, 1, 0, 1]] },
  });
  expect(next.sessions[1].messages[1].blocks).toBe(keep.blocks);
  await save(workspace(keep));
  expect(wire(2)._historyDelta).toEqual({ base: "g2", reuse: [[0, 0, 1, 1]] });
});

it("keeps active, newly completed, renamed, moved and unidentifiable blocks in the payload", async () => {
  const state = workspace(
    message("1", "approval"),
    message("2", "thinking"),
    message("3"),
    message("4"),
    message("5"),
    message(""),
  );
  await save(state);
  const [approval, thinking, active, rename, move, invalid] = state.sessions[0].messages;
  const next = workspace(
    { ...approval, status: "completed" },
    { ...thinking, status: "completed" },
    { ...active, status: "thinking" },
    { ...rename, id: "renamed" },
    invalid,
  );
  next.sessions.push({ id: "b", messages: [move] });
  await save(next);
  expect(wire(1)).toEqual({ ...next, _historyDelta: { base: "g1", reuse: [] } });
});

it("sends empty blocks and records without stable identifiers in full", async () => {
  const state = workspace({ ...message("empty"), blocks: [] }, message("no-id"));
  Reflect.deleteProperty(state.sessions[0].messages[1], "id");
  state.sessions.push({ id: "", messages: [message("no-session")] });
  await save(state);
  const next = {
    ...state,
    sessions: [
      { ...state.sessions[0], messages: state.sessions[0].messages.map((row) => ({ ...row })) },
      state.sessions[1],
    ],
  };
  await save(next);
  expect(wire(1)).toEqual({ ...next, _historyDelta: { base: "g1", reuse: [] } });
});

function stream(length: number) {
  return {
    ...message("stream", "thinking"),
    blocks: Array.from({ length }, (_, i) => ({
      id: String(i),
      type: "text",
      text: "工具输出 " + i,
    })),
  };
}

it("moves acknowledged active pages with the message and sends its changing tail", async () => {
  const original = stream(129);
  await save(workspace(original));
  const current = {
    ...original,
    status: "approval",
    blocks: [...original.blocks, { ...original.blocks[0], id: "new" }],
  };
  const state = workspace(message("first"), current);
  state.sessions.unshift({ id: "new", messages: [] });
  await save(state);
  expect(wire(1)._historyDelta).toEqual({
    base: "g1",
    reuse: [],
    prefixes: [[1, 1, 0, 0, 2]],
  });
  expect(wire(1).sessions[1].messages[1]).toEqual({
    ...current,
    blocks: current.blocks.slice(128),
  });
  expect(current.blocks).toHaveLength(130);
  await save(workspace(current));
  expect(wire(2)._historyDelta.prefixes).toEqual([[0, 0, 1, 1, 2]]);
});

it.each([
  [64, 65, 0],
  [65, 64, 0],
  [65, 65, 1],
  [128, 129, 1],
  [129, 128, 1],
  [129, 129, 2],
])(
  "keeps the final page of an active message when resizing from %i to %i",
  async (from, to, pages) => {
    const all = stream(129);
    await save(workspace({ ...all, blocks: all.blocks.slice(0, from) }));
    await save(workspace({ ...all, blocks: all.blocks.slice(0, to) }));
    expect(wire(1)._historyDelta.prefixes).toEqual(pages ? [[0, 0, 0, 0, pages]] : undefined);
    expect(wire(1).sessions[0].messages[0].blocks).toEqual(all.blocks.slice(pages * 64, to));
  },
);

it("stops at the first changed page and only advances on an acknowledged save", async () => {
  const original = stream(200);
  await save(workspace(original));
  const edited = { ...original, blocks: [...original.blocks] };
  edited.blocks[100] = { ...edited.blocks[100], text: "edited" };
  native.mockRejectedValueOnce(Error("disk full"));
  await expect(save(workspace(edited))).rejects.toThrow("disk full");
  await save(workspace(edited));
  for (const i of [1, 2]) {
    expect(wire(i)._historyDelta.prefixes).toEqual([[0, 0, 0, 0, 1]]);
    expect(wire(i).sessions[0].messages[0].blocks).toEqual(edited.blocks.slice(64));
  }
  await save(workspace({ ...edited, name: "updated header" }));
  expect(wire(3)._historyDelta.prefixes).toEqual([[0, 0, 0, 0, 3]]);
});

it("sends full blocks across changes of identity, first page, or active status", async () => {
  const original = stream(129);
  const edited = { ...original, blocks: [...original.blocks] };
  edited.blocks[63] = { ...edited.blocks[63] };
  const moved = workspace(edited);
  moved.sessions[0].id = "other";
  const states = [
    workspace(original),
    workspace(edited),
    moved,
    workspace(edited),
    workspace({ ...edited, id: "renamed" }),
    workspace(edited),
    workspace({ ...edited, status: "completed" }),
    workspace(edited),
  ];
  for (const [i, state] of states.entries()) {
    await save(state);
    expect(wire(i).sessions).toEqual(state.sessions);
    expect(wire(i)._historyDelta?.prefixes).toBeUndefined();
  }
});

it.each([null, { generation: "" }, { generation: 1 }])(
  "keeps the last guard and sends full snapshots until a usable receipt arrives (%j)",
  async (response) => {
    const state = workspace(message("a"));
    native.mockResolvedValueOnce(response);
    await expect(save(state)).rejects.toThrow("会话保存回执未返回有效版本");
    await save(state);
    expect(wire(1)).toEqual({ ...state, _historyDelta: { base: "missing", reuse: [] } });
  },
);

it.each(["HISTORY_BASE_CHANGED", "会话记录已改变，请重新加载"])(
  "never retries an obsolete generation unconditionally (%s)",
  async (error) => {
    const state = workspace(message("a"));
    await save(state);
    native.mockRejectedValue(error);
    await expect(save(state)).rejects.toBe(error);
    expect(native).toHaveBeenCalledTimes(2);
    expect(wire(1)._historyDelta.base).toBe("g1");
    const edited = workspace(message("new"));
    await expect(save(edited)).rejects.toBe(error);
    expect(wire(2)).toEqual({ ...edited, _historyDelta: { base: "g1", reuse: [] } });
    native.mockResolvedValueOnce(new TextEncoder().encode("null").buffer);
    await load();
    native.mockResolvedValueOnce({ generation: "g3" });
    await save(edited);
    expect(wire(4)).toEqual({ ...edited, _historyDelta: { base: "missing", reuse: [] } });
    native.mockResolvedValueOnce({ generation: "g4" });
    await save(edited);
    expect(wire(5)._historyDelta.base).toBe("g3");
  },
);

it("retains the acknowledged generation across a newly published host session revision", async () => {
  const state = workspace(message("a"));
  await save(state);
  const published = { ...state, hostSessionRevision: 1 };
  native.mockResolvedValueOnce({ generation: "g2" });
  await save(published);
  expect(wire(1)._historyDelta).toEqual({ base: "g1", reuse: [], histories: [[0, 0]] });
  expect(wire(1).hostSessionRevision).toBe(1);
  native.mockResolvedValueOnce({ generation: "g3" });
  await save({ ...published, hostEventCursor: 46 });
  expect(wire(2)._historyDelta.base).toBe("g2");
  native.mockRejectedValueOnce("old session revision");
  await expect(save(state)).rejects.toBe("old session revision");
  expect(wire(3)._historyDelta.base).toBe("g3");
  await save(published);
  expect(wire(4)._historyDelta.base).toBe("g3");
});

it("does not retry other errors or advance the acknowledged base on a failed save", async () => {
  const kept = message("kept");
  await save(workspace(kept));
  const pending = workspace(message("pending"), kept);
  native.mockRejectedValueOnce("disk full");
  await expect(save(pending)).rejects.toBe("disk full");
  await save(pending);
  expect(wire(2)._historyDelta).toEqual({ base: "g1", reuse: [[0, 1, 0, 0]] });
  expect(wire(2).sessions[0].messages[0]).toEqual(pending.sessions[0].messages[0]);
});

it("orders overlapping saves and invalidates a late receipt on reload", async () => {
  const state = workspace(message("a"));
  const first = Promise.withResolvers<{ generation: string }>();
  native.mockReturnValueOnce(first.promise);
  const saved = save(state);
  const later = save(state);
  await vi.waitFor(() => expect(native).toHaveBeenCalledTimes(1));
  first.resolve({ generation: "confirmed" });
  await Promise.all([saved, later]);
  expect(wire(1)._historyDelta.base).toBe("confirmed");
  const pending = Promise.withResolvers<{ generation: string }>();
  native.mockReturnValueOnce(pending.promise);
  const last = save(state);
  await vi.waitFor(() => expect(native).toHaveBeenCalledTimes(3));
  native.mockResolvedValueOnce(new TextEncoder().encode("null").buffer);
  const reloaded = load();
  const next = save(state);
  pending.resolve({ generation: "stale" });
  await Promise.all([last, reloaded, next]);
  expect(native.mock.calls[3][0]).toBe("load_state_fast");
  expect(wire(4)).toEqual({ ...state, _historyDelta: { base: "missing", reuse: [] } });
});

it("avoids re-encoding a multi-megabyte history for an unrelated edit", async () => {
  const state = workspace(
    ...Array.from({ length: 256 }, (_, i) => {
      const m = message(String(i));
      m.blocks[0].text = Array.from({ length: 640 }, (_, n) => "工具记录" + (i * 640 + n)).join(
        " ",
      );
      return m;
    }),
  );
  await save(state);
  await save({ ...state, activeSession: "a" });
  const full = native.mock.calls[0][1].byteLength;
  const delta = native.mock.calls[1][1].byteLength;
  expect(wire(0)).toEqual({ ...state, _historyDelta: { base: "missing", reuse: [] } });
  expect(wire(1).sessions).toEqual([{ id: "a", messages: [] }]);
  expect(wire(1)._historyDelta).toEqual({ base: "g1", reuse: [], histories: [[0, 0]] });
  expect(full).toBeGreaterThan(250_000);
  expect(delta).toBeLessThan(500);
});

it("reuses an unchanged history across session reorder and tracks subsequent message edits", async () => {
  const first = { id: "a", messages: [message("first")] };
  const second = { id: "b", messages: [message("second")] };
  const state = { ...workspace(), sessions: [first, second] };
  await save(state);
  const reordered = { ...state, sessions: [{ ...second, name: "renamed" }, first] };
  await save(reordered);
  expect(wire(1).sessions).toEqual([
    { id: "b", name: "renamed", messages: [] },
    { id: "a", messages: [] },
  ]);
  expect(wire(1)._historyDelta.histories).toEqual([
    [0, 1],
    [1, 0],
  ]);

  const edit = { ...first.messages[0], name: "edited message" };
  await save({ ...reordered, sessions: [second, { ...first, messages: [edit] }] });
  expect(wire(2)._historyDelta).toEqual({
    base: "g1",
    histories: [[0, 0]],
    reuse: [[1, 0, 1, 0]],
  });
  expect(wire(2).sessions[1].messages).toEqual([
    { id: "first", status: "completed", name: "edited message" },
  ]);
});

it("seeds a reload from the native receipt without leaking it into application state", async () => {
  const snapshot = workspace(message("one"), message("two"));
  native.mockResolvedValueOnce(
    new TextEncoder().encode(JSON.stringify({ ...snapshot, _historyBase: "a".repeat(64) })).buffer,
  );
  const state = await call<typeof snapshot>("load_state");
  expect(state).toEqual(snapshot);
  state.sessions[0].messages[1] = message("changed");
  await save(state);
  expect(wire(1)._historyDelta).toEqual({ base: "a".repeat(64), reuse: [[0, 0, 0, 0]] });
  expect(wire(1).sessions[0].messages[1]).toEqual(message("changed"));
  expect(wire(1)).not.toHaveProperty("_historyBase");
});

it("reports post-commit failures while using the already published generation on retry", async () => {
  const state = workspace(message("one"));
  await save(state);
  native.mockResolvedValueOnce({ generation: "g2", postCommitError: "projection unavailable" });
  await expect(save(state)).rejects.toThrow("projection unavailable");
  await save(state);
  expect(wire(2)._historyDelta).toEqual({ base: "g2", reuse: [], histories: [[0, 0]] });
});
