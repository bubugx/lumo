// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { MessageMarkdown } from "../src/components/MessageMarkdown";

const { invoke, getState, useSource } = vi.hoisted(() => ({
  invoke: vi.fn(),
  getState: vi.fn(),
  useSource: vi.fn(),
}));
vi.mock("../src/lib/bridge", async (original) => ({
  ...(await original<typeof import("../src/lib/bridge")>()),
  call: invoke,
  desktop: true,
}));
vi.mock("../src/lib/store", () => ({ useHub: { getState } }));
vi.mock("../src/lib/conversation-source", () => ({ useConversationSource: useSource }));

const container = document.createElement("div");
let root: ReturnType<typeof createRoot>;

const render = (text: string, sessionId = "session", remote = false) =>
  act(async () => root.render(createElement(MessageMarkdown, { text, sessionId, remote })));

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal(
    "URL",
    Object.assign(class extends URL {}, {
      createObjectURL: vi.fn(() => "blob:markdown-image"),
      revokeObjectURL: vi.fn(),
    }),
  );
  root = createRoot(container);
  getState.mockReturnValue({
    sessions: [{ id: "session", workspaceId: "project" }],
    workspaces: [{ id: "project", path: "/workspace" }],
  });
  invoke.mockResolvedValue({ data: "AQ==" });
});

afterEach(async () => {
  await act(async () => root.unmount());
  vi.unstubAllGlobals();
  vi.resetAllMocks();
});

it("loads a historical absolute image path from native preview and releases its object URL", async () => {
  await render("![侧栏](/workspace/.lumo/sessions/s/artifacts/run/sidebar-dark.png)");
  expect(invoke).toHaveBeenCalledExactlyOnceWith("read_workspace_asset", {
    cwd: "/workspace",
    path: "/workspace/.lumo/sessions/s/artifacts/run/sidebar-dark.png",
  });
  expect(container.querySelector("img")?.getAttribute("src")).toBe("blob:markdown-image");
  expect(container.querySelector("img")?.alt).toBe("侧栏");

  await render("历史消息没有图片");
  expect(URL.revokeObjectURL).toHaveBeenCalledExactlyOnceWith("blob:markdown-image");
});

it("uses the owning project for encoded relative paths and keeps external URLs in the browser", async () => {
  await render("![本机图](reports/a%20b.jpg) ![网络图](https://example.com/image.png)");
  expect(invoke).toHaveBeenCalledExactlyOnceWith("read_workspace_asset", {
    cwd: "/workspace",
    path: "reports/a b.jpg",
  });
  expect(vi.mocked(URL.createObjectURL).mock.calls[0][0]).toMatchObject({ type: "image/jpeg" });
  expect(container.querySelector('img[alt="网络图"]')?.getAttribute("src")).toBe(
    "https://example.com/image.png",
  );
});

it("uses the connected computer when available and omits device-only paths from remote reports", async () => {
  const call = vi.fn().mockResolvedValue({ data: "AQ==" });
  useSource.mockReturnValue({ deviceId: "computer", session: { id: "remote-session" }, call });
  await render("![远程图](reports/output.png)");
  expect(call).toHaveBeenCalledExactlyOnceWith("read_preview_asset", {
    path: "reports/output.png",
  });
  expect(container.querySelector("img")?.getAttribute("src")).toBe("blob:markdown-image");

  await render("![私有路径](/other/device/image.png)", "session", true);
  expect(call).toHaveBeenCalledTimes(1);
  expect(invoke).not.toHaveBeenCalled();
  expect(container.querySelector("img")).toBeNull();
});

it("uses the managed conversation directory when no project is selected and shows a readable load failure", async () => {
  getState.mockReturnValue({ sessions: [{ id: "session" }], workspaces: [] });
  invoke.mockResolvedValueOnce("/managed/chats/session").mockRejectedValueOnce("文件已移除");
  await render("![缺失图](report.png)");
  expect(invoke.mock.calls).toEqual([
    ["session_directory", { id: "session" }],
    ["read_workspace_asset", { cwd: "/managed/chats/session", path: "report.png" }],
  ]);
  expect(container.querySelector("img")).toBeNull();
  expect(container.querySelector('[role="status"]')?.textContent).toBe("无法显示图片（缺失图）");
  expect(container.querySelector('[role="status"]')?.getAttribute("title")).toBe("文件已移除");
});

it("keeps unrelated local files outside the automatic preview path", async () => {
  invoke.mockRejectedValueOnce("路径超出了已选择的工作区");
  await render("![工作区外的图](/unrelated/private.png)");
  expect(invoke).toHaveBeenCalledExactlyOnceWith("read_workspace_asset", {
    cwd: "/workspace",
    path: "/unrelated/private.png",
  });
  expect(container.querySelector("img")).toBeNull();
  expect(container.querySelector('[role="status"]')?.textContent).toBe(
    "无法显示图片（工作区外的图）",
  );
});
