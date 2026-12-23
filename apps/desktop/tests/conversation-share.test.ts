// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { expect, test, vi } from "vitest";
import { shareLimits, type ShareCall, type ShareHistory } from "@lumo/protocol/conversation-share";
import {
  shareSelectionInSource,
  useShareDraft,
  type ShareDraftTarget,
} from "@lumo/ui/conversation-share";
import { dispatchConversationShare } from "../src/lib/conversation-share";
import type { Message, Session } from "../src/lib/types";

test("overlapping text is masked at the selected position or rejected if ambiguous", () => {
  const selection = { pieces: ["哈哈"], prefix: "哈", suffix: "" };
  expect(shareSelectionInSource("哈哈哈", selection)).toEqual({ start: 1, end: 3 });
  expect(shareSelectionInSource("哈哈哈", { ...selection, prefix: "" })).toBeUndefined();
});

async function mountDraft(call: ShareCall, target: ShareDraftTarget) {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const root = createRoot(document.createElement("div"));
  let draft: ReturnType<typeof useShareDraft>;
  function Draft({ target }: { target?: ShareDraftTarget }) {
    draft = useShareDraft(call, target, () => "test-request");
    return null;
  }
  const render = (target: ShareDraftTarget) =>
    act(async () => root.render(createElement(Draft, { target })));
  await render(target);
  return {
    current: () => draft,
    render,
    async close() {
      await act(async () => root.unmount());
      vi.unstubAllGlobals();
    },
  };
}

test("a repeated history cursor stops loading and leaves reviewed rows selectable", async () => {
  const call = vi.fn<ShareCall>().mockResolvedValue({
    messages: [{ id: "row", role: "user", text: "可分享" }],
    previous: "row",
  });
  const draft = await mountDraft(call, { sessionId: "history" });
  try {
    expect(draft.current().error).toMatch(/历史消息位置/);
    expect(draft.current().working).toBe(false);
    await act(async () => draft.current().include("row", true));
    expect(draft.current().error).toBe("");
    expect(draft.current().content.messages).toEqual([{ role: "user", text: "可分享" }]);
  } finally {
    await draft.close();
  }
});

test("switching sessions stops a multipart share and clears the old preview", async () => {
  let finishPart!: () => void;
  const part = new Promise<void>((resolve) => (finishPart = resolve));
  const call = vi
    .fn<ShareCall>()
    .mockResolvedValueOnce({
      messages: Array.from({ length: 5 }, (_, id) => ({
        id: String(id),
        role: "user",
        text: "a".repeat(30_000),
      })),
      previous: null,
    })
    .mockReturnValueOnce(part)
    .mockResolvedValue({ messages: [], previous: null });
  const title = "文".repeat(shareLimits.title - 1);
  const draft = await mountDraft(call, {
    sessionId: "first",
    transport: "paired",
    title: title + "😀",
  });
  try {
    expect(draft.current().content.title).toBe(title);
    await act(async () => draft.current().toggleAll());
    let pending: Promise<void> | undefined;
    await act(async () => {
      pending = draft.current().publish();
    });
    await draft.render({ sessionId: "second" });
    finishPart();
    await pending;
    expect(call.mock.calls.map(([method]) => method)).toEqual([
      "share_history",
      "share_create_part",
      "share_history",
    ]);
    expect(draft.current().content.messages).toEqual([]);
    expect(draft.current().published).toBeUndefined();
    expect(draft.current().error).toBe("");
  } finally {
    await draft.close();
  }
});

test("a share draft can continue a long message only while its reviewed revision is current", async () => {
  const firstPage = "旧正文".repeat(11_000);
  const row = (text: string) =>
    ({
      id: "reply",
      role: "assistant",
      blocks: [{ id: "body", type: "text", text }],
    }) as Message;
  const source = (message: Message) => [{ id: "source", messages: [message] }] as Session[];
  const sessions = source(row(firstPage + "尾部"));
  const {
    messages: [draft],
  } = (await dispatchConversationShare(
    "share_history",
    { sessionId: "source" },
    sessions,
  )) as ShareHistory;
  expect(draft.truncated).toBe(true);
  expect(draft.revision).toBeTruthy();
  const args = {
    sessionId: "source",
    messageId: "reply",
    offset: draft.text.length,
    revision: draft.revision,
  };
  expect(await dispatchConversationShare("share_text", args, sessions)).toEqual({
    text: (firstPage + "尾部").slice(32_000),
    nextOffset: null,
  });
  await expect(
    dispatchConversationShare("share_text", args, source(row("新" + firstPage.slice(1) + "尾部"))),
  ).rejects.toThrow("这条消息已更新");
});
