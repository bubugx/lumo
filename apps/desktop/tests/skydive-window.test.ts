// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { SkydiveWindow } from "../src/components/SkydiveWindow";
import type { SkydiveWindowAction, SkydiveWindowState } from "../src/lib/skydive-window";

const fixture = vi.hoisted(() => ({
  call: vi.fn<(command: string, args: { action: SkydiveWindowAction }) => Promise<void>>(),
  receive: undefined as ((event: { payload: SkydiveWindowState }) => void) | undefined,
}));
vi.mock("../src/lib/bridge", () => ({ call: fixture.call, errorText: String }));
vi.mock("@tauri-apps/api/event", () => ({
  listen: async (_event: string, receive: typeof fixture.receive) => {
    fixture.receive = receive;
    return () => {};
  },
}));
vi.mock("@tauri-apps/api/window", () => ({
  getCurrentWindow: () => ({
    onMoved: async () => () => {},
    onFocusChanged: async () => () => {},
  }),
}));

it("keeps a typed command available to retry when the floating window cannot send it", async () => {
  const firstSend = Promise.withResolvers<void>();
  const send = vi
    .fn<(text: string) => Promise<void>>()
    .mockReturnValueOnce(firstSend.promise)
    .mockResolvedValue(undefined);
  fixture.call.mockImplementation(async (_command, { action }) => {
    if (action.kind === "send") await send(action.text);
  });
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  const input = () => container.querySelector<HTMLInputElement>("input");
  const submit = () => container.querySelector<HTMLButtonElement>('button[type="submit"]')!;
  try {
    await act(async () => root.render(createElement(SkydiveWindow)));
    await act(async () =>
      fixture.receive!({
        payload: {
          active: true,
          phase: "review",
          text: "原来的转写",
          level: 0,
          execution: { label: "" },
          running: false,
        },
      }),
    );
    await act(async () =>
      container.querySelector<HTMLButtonElement>('[aria-label="编辑指令"]')!.click(),
    );
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(
        input(),
        "手动编辑的指令",
      );
      input()!.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => submit().click());
    expect(input()?.value).toBe("手动编辑的指令");
    expect(submit().disabled).toBe(true);
    await act(async () => firstSend.reject(Error("指令未发送")));
    expect(container.querySelector('[role="alert"]')?.textContent).toContain("指令未发送");
    expect(input()?.value).toBe("手动编辑的指令");
    expect(submit().disabled).toBe(false);
    await act(async () => submit().click());
    expect(input()).toBeNull();
    expect(send.mock.calls).toEqual([["手动编辑的指令"], ["手动编辑的指令"]]);
  } finally {
    await act(async () => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
  }
});
