import { expect, test } from "vitest";
import type { ShareHistory } from "@lumo/protocol/conversation-share";
import { dispatchConversationShare } from "../src/lib/conversation-share";
import type { Message, Session } from "../src/lib/types";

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
