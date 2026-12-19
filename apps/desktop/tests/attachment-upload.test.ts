import { expect, test, vi } from "vitest";
import { uploadAttachment } from "@lumo/protocol/attachment-upload";
import { RemoteUploads } from "../src/lib/remoteUploads";

function receiver() {
  const saved: Buffer[] = [];
  const save = vi.fn(async (name: string, data: string) => {
    const bytes = Buffer.from(data, "base64");
    saved.push(bytes);
    return { id: crypto.randomUUID(), name, size: bytes.length, mime: "text/plain", path: "/qa" };
  });
  return { uploads: new RemoteUploads(save), saved, save };
}

test("lost chunk and finish acknowledgements resume without duplicate bytes or imports", async () => {
  const { uploads, saved, save } = receiver();
  const source = Buffer.alloc(1100000, "mobile upload integrity");
  const lost = new Set(["upload_chunk", "upload_finish"]);
  const lengths: number[] = [];
  const request = async <T>(method: string, args: Record<string, unknown>): Promise<T> => {
    let result;
    if (method === "upload_begin") result = uploads.begin(args.name, args.size);
    if (method === "upload_chunk") {
      lengths.push((args.data as string).length);
      result = uploads.chunk(String(args.uploadId), args.offset, args.data);
    }
    if (method === "upload_finish") result = await uploads.finish(String(args.uploadId));
    if (lost.delete(method)) throw Error("桌面连接已断开");
    return result as T;
  };
  const file = await uploadAttachment(request, {
    name: "phone.txt",
    size: source.length,
    data: source.toString("base64"),
  });
  expect(file.size).toBe(source.length);
  expect(saved[0].equals(source)).toBe(true);
  expect(save).toHaveBeenCalledTimes(1);
  expect(lengths).toHaveLength(4);
  expect(Math.max(...lengths)).toBe(524288);
});

test("a batch can contain more than twelve files, and accepted turns release their byte budget", async () => {
  const { uploads } = receiver();
  const ids: string[] = [];
  for (let index = 0; index < 15; index++) {
    const { id } = uploads.begin(`photo-${index}.png`, 3);
    uploads.chunk(id, 0, "YWJj");
    await uploads.finish(id);
    ids.push(id);
  }
  expect(uploads.files(ids)).toHaveLength(15);
  expect(uploads.digest(ids[0])).toBe(
    "sha256-ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
  );
  for (const id of ids) uploads.remove(id);
  for (let batch = 0; batch < 3; batch++) {
    const { id } = uploads.begin("large.txt", 20 * 1024 * 1024);
    uploads.remove(id);
  }
  expect(() => uploads.files([ids[0]])).toThrow("失效");
  expect(() => uploads.begin("too-large.txt", 21 * 1024 * 1024)).toThrow("20 MB");
});

test("finish retries while saving await one import, and changed duplicate chunks are rejected", async () => {
  let complete!: () => void;
  const { uploads, save } = receiver();
  const original = save.getMockImplementation()!;
  save.mockImplementationOnce(async (...args) => {
    await new Promise<void>((resolve) => (complete = resolve));
    return original(...args);
  });
  const { id } = uploads.begin("data.txt", 3);
  uploads.chunk(id, 0, "YWJj");
  expect(() => uploads.chunk(id, 0, "ZGVm")).toThrow("顺序");
  const first = uploads.finish(id);
  const retry = uploads.finish(id);
  complete();
  expect(await first).toEqual(await retry);
  expect(save).toHaveBeenCalledTimes(1);
});

test("old desktops retain their smaller chunks and errors are not blindly retried", async () => {
  const { uploads, saved } = receiver();
  const source = Buffer.alloc(500000, 17);
  const request = async <T>(method: string, args: Record<string, unknown>): Promise<T> => {
    if (method === "upload_begin") return { id: uploads.begin(args.name, args.size).id } as T;
    if (method === "upload_chunk") {
      expect((args.data as string).length).toBeLessThanOrEqual(262144);
      return uploads.chunk(String(args.uploadId), args.offset, args.data) as T;
    }
    return (await uploads.finish(String(args.uploadId))) as T;
  };
  await uploadAttachment(request, {
    name: "legacy.txt",
    size: source.length,
    data: source.toString("base64"),
  });
  expect(saved[0].equals(source)).toBe(true);
  const rejected = vi.fn(async <T>(method: string): Promise<T> => {
    if (method === "upload_begin") return { id: "rejected", resumable: true } as T;
    if (method === "upload_remove") return {} as T;
    throw Error("电脑授权已失效");
  });
  await expect(
    uploadAttachment(rejected, { name: "x.txt", size: 3, data: "YWJj" }),
  ).rejects.toThrow("授权");
  expect(rejected.mock.calls.filter(([method]) => method === "upload_chunk")).toHaveLength(1);
});

test("a lost begin acknowledgement removes the known upload instead of leaving occupied slots", async () => {
  const { uploads } = receiver();
  const seen: string[] = [];
  const request = async <T>(method: string, args: Record<string, unknown>): Promise<T> => {
    if (method === "upload_begin") {
      seen.push(String(args.uploadId));
      uploads.begin(args.name, args.size, args.uploadId);
      throw Error("桌面连接已断开");
    }
    return uploads.remove(String(args.uploadId)) as T;
  };
  for (let index = 0; index < 3; index++)
    await expect(
      uploadAttachment(request, { name: "file.txt", size: 3, data: "YWJj" }),
    ).rejects.toThrow("断开");
  expect(new Set(seen).size).toBe(3);
  expect(() => uploads.begin("next.txt", 3)).not.toThrow();
});

test("replayed begin is idempotent but rejects different files under the same upload ID", () => {
  const { uploads } = receiver();
  const id = crypto.randomUUID();
  const first = uploads.begin("file.txt", 3, id);
  expect(uploads.begin("file.txt", 3, id)).toEqual(first);
  expect(() => uploads.begin("other.txt", 3, id)).toThrow("不同文件");
  expect(() => uploads.begin("file.txt", 3, "not-an-id")).toThrow("标识");
});

test("a late finish after reset leaves a replacement with the same id intact", async () => {
  const { uploads } = receiver();
  const { id } = uploads.begin("old.txt", 0);
  const old = uploads.finish(id);
  uploads.reset();
  uploads.begin("new.txt", 3, id);
  await expect(old).rejects.toThrow("重置");
  uploads.chunk(id, 0, "YWJj");
  await expect(uploads.finish(id)).resolves.toMatchObject({ name: "new.txt", size: 3 });
});
