// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { ToolImage } from "../src/components/ToolImage";

const { call, getState, source, save } = vi.hoisted(() => ({
  call: vi.fn(),
  getState: vi.fn(),
  source: vi.fn(),
  save: vi.fn(),
}));
vi.mock("../src/lib/bridge", async (original) => ({
  ...(await original<typeof import("../src/lib/bridge")>()),
  call,
  desktop: true,
}));
vi.mock("../src/lib/store", () => ({ useHub: { getState } }));
vi.mock("../src/lib/conversation-source", () => ({ useConversationSource: source }));
vi.mock("../src/components/ImagePreviewDialog", () => ({
  ImagePreviewDialog: ({ trigger }: { trigger: React.ReactElement }) => trigger,
}));

const props = { sessionId: "session", messageId: "message", blockId: "block", path: "image.png" };
const missing = "此图片不属于当前会话的工具产物";
const image = { data: "AQ==", mime: "image/png" };
const container = document.createElement("div");
let root: ReturnType<typeof createRoot>;
const mount = () => act(async () => root.render(createElement(ToolImage, props)));
const hide = () => act(async () => root.render(null));

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("URL", { createObjectURL: vi.fn(() => "blob:preview"), revokeObjectURL: vi.fn() });
  root = createRoot(container);
  const block = {
    id: props.blockId,
    type: "tool",
    text: JSON.stringify({ type: "imageView", path: props.path }),
  };
  const session = { id: props.sessionId, messages: [{ id: props.messageId, blocks: [block] }] };
  getState.mockReturnValue({ ready: true, sessions: [session], save });
  call.mockResolvedValue(image);
});
afterEach(async () => {
  await act(async () => root.unmount());
  vi.unstubAllGlobals();
  vi.resetAllMocks();
});

test("scrolling past saved tool images never flushes the workspace", async () => {
  for (let index = 0; index < 3; index++) {
    await mount();
    expect(container.querySelector("img")?.src).toBe("blob:preview");
    await hide();
  }
  expect(call).toHaveBeenCalledTimes(3);
  expect(call).toHaveBeenCalledWith("read_tool_image", {
    sessionId: props.sessionId,
    path: props.path,
  });
  expect(URL.revokeObjectURL).toHaveBeenCalledTimes(3);
  expect(save).not.toHaveBeenCalled();
});

test.each(["会话不存在", new Error(missing)])(
  "flushes a pending local record once for %s",
  async (error) => {
    call.mockRejectedValueOnce(error);
    await mount();
    expect(call).toHaveBeenCalledTimes(2);
    expect(save).toHaveBeenCalledOnce();
    expect(call.mock.invocationCallOrder[0]).toBeLessThan(save.mock.invocationCallOrder[0]);
    expect(save.mock.invocationCallOrder[0]).toBeLessThan(call.mock.invocationCallOrder[1]);
    expect(container.querySelector("img")?.src).toBe("blob:preview");
  },
);

test("a repeated host denial is final", async () => {
  call.mockRejectedValue(missing);
  await mount();
  expect(save).toHaveBeenCalledOnce();
  expect(call).toHaveBeenCalledTimes(2);
  expect(container.textContent).toContain("无法读取图片");
});

test("a deleted screenshot does not cause a save or a second native decode", async () => {
  call.mockRejectedValue("图片已被移除或暂不可读");
  await mount();
  expect(container.textContent).toContain("无法读取图片");
  expect(save).not.toHaveBeenCalled();
  expect(call).toHaveBeenCalledOnce();
});

test("remote image errors never touch the local workspace", async () => {
  const readImage = vi.fn().mockRejectedValue(missing);
  source.mockReturnValue({ readImage });
  await mount();
  expect(readImage).toHaveBeenCalledWith(props.messageId, props.blockId, false);
  expect(call).not.toHaveBeenCalled();
  expect(save).not.toHaveBeenCalled();
});

test("a stale tool record cannot trigger a flush after local removal", async () => {
  call.mockImplementationOnce(async () => {
    getState.mockReturnValue({
      ready: true,
      sessions: [{ id: props.sessionId, messages: [] }],
      save,
    });
    throw missing;
  });
  await mount();
  expect(call).toHaveBeenCalledOnce();
  expect(save).not.toHaveBeenCalled();
});

test("a failed save stops the retry", async () => {
  call.mockRejectedValueOnce(missing);
  save.mockRejectedValueOnce(new Error("写入失败"));
  await mount();
  expect(call).toHaveBeenCalledOnce();
  expect(save).toHaveBeenCalledOnce();
  expect(container.textContent).toContain("无法读取图片");
});

test("a late denial after unmount does not flush the workspace", async () => {
  const read = Promise.withResolvers<typeof image>();
  call.mockReturnValueOnce(read.promise);
  await mount();
  await hide();
  await act(async () => read.reject(missing));
  expect(save).not.toHaveBeenCalled();
  expect(call).toHaveBeenCalledOnce();
});

test("unmount during a flush cancels the second read", async () => {
  const write = Promise.withResolvers<void>();
  call.mockRejectedValueOnce(missing);
  save.mockReturnValueOnce(write.promise);
  await mount();
  expect(save).toHaveBeenCalledOnce();
  await hide();
  await act(async () => write.resolve());
  expect(call).toHaveBeenCalledOnce();
  expect(URL.createObjectURL).not.toHaveBeenCalled();
});

test("serializes local snapshot reads and skips queued images scrolled out of view", async () => {
  const first = Promise.withResolvers<typeof image>();
  call.mockReturnValueOnce(first.promise);
  const render = (paths: string[]) =>
    act(async () =>
      root.render(paths.map((path) => createElement(ToolImage, { ...props, key: path, path }))),
    );
  await render(["one.png", "two.png", "three.png"]);
  expect(call).toHaveBeenCalledOnce();
  await render(["one.png", "three.png"]);
  await act(async () => first.reject("图片已被移除或暂不可读"));
  expect(call.mock.calls.map(([, args]) => args.path)).toEqual(["one.png", "three.png"]);
  expect(container.querySelector("img")?.src).toBe("blob:preview");
  expect(save).not.toHaveBeenCalled();
});
