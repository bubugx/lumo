import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { ComposerFile } from "@lumo/ui/composer-files";
import { RemoteUploads } from "../src/lib/remoteUploads";

const mock = vi.hoisted(() => ({
  request: vi.fn(),
  snapshotFor: vi.fn(),
  storage: new Map<string, string>(),
}));
vi.mock("../src/lib/computer-workspace", () => ({
  computerRequest: mock.request,
  useComputerWorkspace: { getState: () => ({ active: { deviceId: "B", sessionId: "chat" } }) },
}));
vi.mock("../src/lib/devices", () => ({
  devices: { updateSnapshotFor: vi.fn(), snapshotFor: mock.snapshotFor },
}));
import {
  computerDraft,
  updateComputerDraft,
  useComputerDrafts,
  sendComputerMessage,
  retryComputerMessage,
} from "../src/lib/computer-conversation";

function file(id: string): ComposerFile {
  const data = Buffer.alloc(500000, 42);
  return {
    id,
    name: `${id}.png`,
    size: data.length,
    mime: "image/png",
    data: data.toString("base64"),
  };
}

beforeEach(() => {
  useComputerDrafts.setState({ drafts: {} });
  mock.request.mockReset();
  mock.snapshotFor.mockReset();
  mock.storage.clear();
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => mock.storage.get(key),
    setItem: (key: string, value: string) => mock.storage.set(key, value),
  });
});
afterEach(() => vi.unstubAllGlobals());

function transport(hook?: (method: string, args: Record<string, any>) => Promise<void>) {
  const saved: Buffer[] = [];
  const receiver = new RemoteUploads(async (name, data) => {
    const bytes = Buffer.from(data, "base64");
    saved.push(bytes);
    return {
      id: crypto.randomUUID(),
      name,
      size: bytes.length,
      mime: "image/png",
      path: "/remote/owned",
    };
  });
  mock.request.mockImplementation(async (_deviceId, method, args) => {
    await hook?.(method, args);
    if (method === "upload_begin") return receiver.begin(args.name, args.size, args.uploadId);
    if (method === "upload_chunk") return receiver.chunk(args.uploadId, args.offset, args.data);
    if (method === "upload_finish") return receiver.finish(args.uploadId);
    if (method === "upload_remove") return receiver.remove(args.uploadId);
    if (method === "snapshot") return { sessions: [] };
    return { ok: true };
  });
  return { receiver, saved };
}

test("per-file progress persists across views and accepted sends preserve newer draft files", async () => {
  let release!: () => void;
  let finish!: () => void;
  let accept!: () => void;
  const input = file("photo");
  const { saved } = transport(async (method, args) => {
    if (method === "upload_chunk" && args.offset > 0)
      await new Promise<void>((resolve) => {
        release = resolve;
      });
    if (method === "upload_finish")
      await new Promise<void>((resolve) => {
        finish = resolve;
      });
    if (method === "send_message")
      await new Promise<void>((resolve) => {
        accept = resolve;
      });
  });
  updateComputerDraft("B", "chat", { text: "original", files: [input] });
  const sent = sendComputerMessage("B", "chat");
  await vi.waitFor(() => expect(release).toBeTypeOf("function"));
  const progress = computerDraft("B", "chat").upload!;
  expect(progress).toMatchObject({
    active: true,
    files: { photo: { state: "uploading", received: 393216, total: 500000 } },
  });
  expect([...mock.storage.values()].every((value) => !value.includes('"upload"'))).toBe(true);
  updateComputerDraft("C", "chat", { text: "other computer" });
  expect(computerDraft("B", "chat").upload).toBe(progress);
  release();
  await vi.waitFor(() => expect(finish).toBeTypeOf("function"));
  expect(computerDraft("B", "chat").upload?.files.photo.state).toBe("saving");
  finish();
  await vi.waitFor(() => expect(accept).toBeTypeOf("function"));
  expect(computerDraft("B", "chat").upload?.files.photo.state).toBe("uploaded");
  const later = file("later");
  updateComputerDraft("B", "chat", { text: "later draft", files: [input, later] });
  accept();
  await sent;
  expect(saved[0].equals(Buffer.from(input.data, "base64"))).toBe(true);
  expect(computerDraft("B", "chat")).toMatchObject({
    text: "later draft",
    files: [later],
    pending: undefined,
    upload: undefined,
  });
  expect(computerDraft("C", "chat").text).toBe("other computer");
});

test("uploads from concurrent sessions share one device lane and release the receiver budget", async () => {
  let active = 0,
    max = 0;
  transport(async (method) => {
    if (method === "upload_begin") {
      active++;
      max = Math.max(max, active);
    }
    if (method === "upload_finish") active--;
  });
  for (const id of ["one", "two", "three"])
    updateComputerDraft("B", id, { text: id, files: [file(id)] });
  await Promise.all(["one", "two", "three"].map((id) => sendComputerMessage("B", id)));
  expect(max).toBe(1);
  expect(mock.request.mock.calls.filter(([, method]) => method === "send_message")).toHaveLength(3);
});

test("upload failure keeps draft files with visible failure and retry creates one actual message", async () => {
  let fail = true;
  const input = file("retry");
  transport(async (method) => {
    if (method === "upload_chunk" && fail) throw Error("附件测试失败");
  });
  updateComputerDraft("B", "chat", { text: "keep me", files: [input] });
  await expect(sendComputerMessage("B", "chat")).rejects.toThrow("附件测试失败");
  expect(computerDraft("B", "chat")).toMatchObject({
    text: "keep me",
    files: [input],
    upload: { active: false, files: { retry: { state: "failed" } } },
  });
  expect(computerDraft("B", "chat").pending).toBeUndefined();
  fail = false;
  await sendComputerMessage("B", "chat");
  expect(mock.request.mock.calls.filter(([, method]) => method === "send_message")).toHaveLength(1);
  expect(computerDraft("B", "chat").files).toEqual([]);
});

test.each([true, false])(
  "reference-only sends survive a reload and retry with the same payload (structured: %s)",
  async (structured) => {
    mock.snapshotFor.mockReturnValue({
      snapshot: { capabilities: structured ? ["text_references"] : [] },
    });
    let fail = true;
    transport(async (method) => {
      if (method === "send_message" && fail) throw Error("连接中断");
    });
    const quote = {
      id: crypto.randomUUID(),
      sessionId: "computer/B/chat",
      messageId: "reply",
      text: "原回复",
    };
    updateComputerDraft("B", "chat", { textReferences: [quote] });
    await expect(sendComputerMessage("B", "chat")).rejects.toThrow("连接中断");
    useComputerDrafts.setState({ drafts: {} });
    expect(computerDraft("B", "chat").textReferences).toEqual([quote]);
    const later = { ...quote, id: crypto.randomUUID(), text: "新引用" };
    updateComputerDraft("B", "chat", { textReferences: [quote, later] });
    fail = false;
    await retryComputerMessage("B", "chat");
    const sent = mock.request.mock.calls.filter(([, method]) => method === "send_message");
    expect(sent).toHaveLength(2);
    expect(sent[0]).toEqual(sent[1]);
    expect(sent[0][2]).toMatchObject(
      structured
        ? { text: "", textReferences: [quote] }
        : { text: "引用的会话片段（仅供理解本次请求）\n> 原回复" },
    );
    if (!structured) expect(sent[0][2]).not.toHaveProperty("textReferences");
    expect(computerDraft("B", "chat")).toMatchObject({
      textReferences: [later],
      pending: undefined,
    });
  },
);
