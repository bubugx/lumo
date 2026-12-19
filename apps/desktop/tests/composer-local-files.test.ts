import { beforeEach, expect, test, vi } from "vitest";
const mock = vi.hoisted(() => ({ call: vi.fn(), open: vi.fn() }));
vi.mock("../src/lib/bridge", () => ({ call: mock.call }));
vi.mock("@tauri-apps/plugin-dialog", () => ({ open: mock.open }));
import { readLocalComposerFile, pickLocalComposerFiles } from "../src/lib/composer-local-files";
beforeEach(() => {
  mock.call.mockReset();
  mock.open.mockReset();
});

test("native file drops import bytes locally and use full image data for preview", async () => {
  mock.call.mockImplementation(async (command, args) => {
    if (command === "inspect_attachment_path") return { path: args.path, directory: false };
    if (command === "import_attachment_path")
      return {
        id: "local",
        name: "image.png",
        size: 3,
        mime: "image/png",
        path: "/local/imported",
        preview: "thumbnail",
      };
    if (command === "read_preview_asset") return { data: "YWJj" };
  });
  expect(await readLocalComposerFile("/selected/image.png")).toMatchObject({
    id: "local",
    data: "YWJj",
    preview: "data:image/png;base64,YWJj",
  });
  expect(mock.call).toHaveBeenLastCalledWith("read_preview_asset", {
    cwd: "",
    path: "/local/imported",
  });
});

test("local folders cannot silently become inaccessible remote directory references", async () => {
  mock.call.mockResolvedValue({ path: "/selected/folder", directory: true });
  await expect(readLocalComposerFile("/selected/folder")).rejects.toThrow("本机文件夹");
  expect(mock.call).toHaveBeenCalledTimes(1);
});

test("native picker cancellation and multiple file selection keep the same import path", async () => {
  mock.open.mockResolvedValueOnce(null).mockResolvedValueOnce(["/a.png", "/b.txt"]);
  expect(await pickLocalComposerFiles()).toBeNull();
  expect(await pickLocalComposerFiles()).toEqual(["/a.png", "/b.txt"]);
});
