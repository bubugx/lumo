import { beforeEach, expect, test, vi } from "vitest";
import { copyRemoteFileToClipboard } from "../src/lib/remote-file-clipboard";

const { read, call } = vi.hoisted(() => ({ read: vi.fn(), call: vi.fn() }));
vi.mock("../src/lib/bridge", () => ({ call, uid: () => "transfer-id" }));
vi.mock("../src/lib/computer-session-source", () => ({ readComputerFile: read }));

beforeEach(() => {
  read.mockReset();
  call.mockReset().mockResolvedValue(undefined);
});

test("streams the actual bytes of the selected remote file to clipboard staging", async () => {
  read
    .mockResolvedValueOnce({ data: "AP8=", bytes: 3, revision: "v1", nextOffset: 2 })
    .mockResolvedValueOnce({ data: "Kg==", bytes: 3, revision: "v1", nextOffset: null });
  await copyRemoteFileToClipboard("remote-host", "remote-session", "reports/结果.bin");
  expect(read.mock.calls).toEqual(
    [0, 2].map((offset) => [
      "remote-host",
      "remote-session",
      "read_preview_page",
      { path: "reports/结果.bin", offset, text: false },
    ]),
  );
  expect(call.mock.calls).toEqual(
    [
      { offset: 0, data: "AP8=", complete: false },
      { offset: 2, data: "Kg==", complete: true },
    ].map((page) => [
      "copy_remote_file_to_clipboard",
      { request: { transferId: "transfer-id", name: "结果.bin", size: 3, ...page } },
    ]),
  );
});

test.each([
  { data: "Yg==", bytes: 2, revision: "v2", nextOffset: null },
  { data: "", bytes: 2, revision: "v1", nextOffset: null },
])(
  "discards the local partial file when the remote response changes or ends early",
  async (page) => {
    read.mockResolvedValueOnce({ data: "YQ==", bytes: 2, revision: "v1", nextOffset: 1 });
    read.mockResolvedValueOnce(page);
    await expect(copyRemoteFileToClipboard("remote", "session", "file.bin")).rejects.toThrow();
    expect(call.mock.calls).toHaveLength(2);
    expect(call).toHaveBeenLastCalledWith("copy_remote_file_to_clipboard", {
      request: { transferId: "transfer-id", cancel: true },
    });
  },
);

test("uses the authorized attachment reader and supports empty files", async () => {
  await copyRemoteFileToClipboard("remote", "session", "empty.txt", async () => ({ data: "" }));
  expect(read).not.toHaveBeenCalled();
  expect(call).toHaveBeenCalledWith("copy_remote_file_to_clipboard", {
    request: {
      transferId: "transfer-id",
      name: "empty.txt",
      size: 0,
      offset: 0,
      data: "",
      complete: true,
    },
  });
});
