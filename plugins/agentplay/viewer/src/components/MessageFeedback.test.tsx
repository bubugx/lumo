import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { Button, ErrorState, MessageFeedback } from "@lumo/ui";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root;
let host: HTMLDivElement;
beforeEach(() => {
  vi.useFakeTimers();
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  document.querySelectorAll(".lumo-messages").forEach((region) => region.remove());
  vi.clearAllTimers();
  vi.useRealTimers();
});

it("announces a complete composed error without inserting an inline row", () => {
  const render = () =>
    act(() =>
      root.render(
        <MessageFeedback>
          保存失败：<span>网络中断</span>
        </MessageFeedback>,
      ),
    );
  render();
  const notification = document.querySelector(".lumo-message");
  expect(notification?.getAttribute("role")).toBe("alert");
  expect(notification?.querySelector(".lumo-message-copy")?.textContent).toBe("保存失败：网络中断");
  expect(host.textContent).toBe("");
  render();
  expect(document.querySelector(".lumo-message")).toBe(notification);
  expect(document.querySelectorAll(".lumo-message")).toHaveLength(1);
});

it("keeps a recovery action while the detailed failure uses a notification", () => {
  const retry = vi.fn();
  act(() =>
    root.render(
      <ErrorState error="服务连接已断开" title="无法读取文件">
        <Button onClick={retry}>重试</Button>
      </ErrorState>,
    ),
  );
  expect(host.textContent).toContain("无法读取文件");
  expect(host.textContent).not.toContain("服务连接已断开");
  expect(document.querySelector(".lumo-message-copy")?.textContent).toBe("服务连接已断开");
  act(() => host.querySelector("button")!.click());
  expect(retry).toHaveBeenCalledOnce();
});
