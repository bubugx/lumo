// @vitest-environment jsdom
import { expect, it, vi } from "vitest";
import {
  createConversationScroll,
  preserveConversationScroll,
  reconcileConversationScroll,
} from "@lumo/ui/conversation-scroll";

it("restores the row inside the viewport when another pane has the same message ID", () => {
  vi.stubGlobal("CSS", { escape: (id: string) => id });
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      disconnect() {}
    },
  );
  const otherRow = document.createElement("article");
  otherRow.id = "message-shared";
  const viewport = document.createElement("div");
  const content = viewport.appendChild(document.createElement("div"));
  Object.defineProperties(viewport, {
    clientWidth: { value: 500 },
    clientHeight: { value: 300 },
    scrollHeight: { value: 1000 },
  });
  document.body.append(otherRow, viewport);
  const scroll = createConversationScroll(viewport, content);
  try {
    viewport.scrollTop = 240;
    preserveConversationScroll(viewport, { id: otherRow.id, offset: 20 });
    const mounted = content.appendChild(document.createElement("article"));
    mounted.id = otherRow.id;
    mounted.getBoundingClientRect = () => new DOMRect(0, 420 - viewport.scrollTop, 500, 100);
    reconcileConversationScroll(viewport);
    expect(viewport.scrollTop).toBe(400);
    expect(mounted.getBoundingClientRect().top).toBe(20);
  } finally {
    scroll.destroy();
    viewport.remove();
    otherRow.remove();
    vi.unstubAllGlobals();
  }
});
