// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { expect, test, vi } from "vitest";
import {
  redactShareText,
  shareLimits,
  shareMaskToken,
  type ShareCall,
  type ShareHistory,
  type ShareRecord,
} from "@lumo/protocol/conversation-share";
import {
  shareMasksInSelection,
  shareSelectionInSource,
  useShareDraft,
  useShareManager,
  type ShareDraftTarget,
} from "@lumo/ui/conversation-share";
import { ShareSelection } from "@lumo/ui/share-selection";
import { dispatchConversationShare } from "../src/lib/conversation-share";
import * as bridge from "../src/lib/bridge";
import type { Message, Session } from "../src/lib/types";

test("overlapping text is masked at the selected position or rejected if ambiguous", () => {
  const selection = { pieces: ["哈哈"], prefix: "哈", suffix: "" };
  expect(shareSelectionInSource("哈哈哈", selection)).toEqual({ start: 1, end: 3 });
  expect(shareSelectionInSource("哈哈哈", { ...selection, prefix: "" })).toBeUndefined();
});

test("a repeated label next to an automatically redacted address stays at its selected position", () => {
  const suffix = " qa@example.test，项目 qa";
  expect(
    shareSelectionInSource(redactShareText("项目" + suffix), {
      pieces: ["项目"],
      prefix: "",
      suffix,
    }),
  ).toEqual({ start: 0, end: 2 });
});

test("reopening share management keeps the cached list and ignores a read overtaken by deletion", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const root = createRoot(document.createElement("div"));
  const share: ShareRecord = {
    id: "example",
    title: "Shared notes",
    url: "https://example.test/share/example",
    createdAt: 1,
    expiresAt: 2,
    closed: false,
    messages: 1,
  };
  let completeRead!: (result: { shares: ShareRecord[] }) => void;
  const backgroundRead = new Promise<{ shares: ShareRecord[] }>((resolve) => {
    completeRead = resolve;
  });
  const call = vi
    .fn<ShareCall>()
    .mockResolvedValueOnce({ shares: [share] })
    .mockReturnValueOnce(backgroundRead)
    .mockResolvedValueOnce(undefined);
  let list!: ReturnType<typeof useShareManager>;
  function Manager({ active }: { active: boolean }) {
    list = useShareManager(call, active);
    return null;
  }
  const render = (active: boolean) =>
    act(async () => root.render(createElement(Manager, { active })));
  try {
    await render(false);
    expect(call).not.toHaveBeenCalled();
    await render(true);
    await render(false);
    await render(true);
    expect(call.mock.calls).toEqual([["share_list"], ["share_list"]]);
    expect(list.shares).toEqual([share]);
    expect(list.working).toBe(false);
    await act(async () => list.remove(share.id));
    expect(call).toHaveBeenLastCalledWith("share_delete", { id: share.id });
    await act(async () => completeRead({ shares: [share] }));
    expect(list.shares).toEqual([]);
  } finally {
    await act(async () => root.unmount());
    vi.unstubAllGlobals();
  }
});

test.each([false, true])(
  "a pending read cannot hide changes made while share management was closed (cached %s)",
  async (cached) => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    const host = document.createElement("div");
    const root = createRoot(host);
    const old = Promise.withResolvers<{ shares: ShareRecord[] }>();
    const call = vi.fn<ShareCall>();
    if (cached) call.mockResolvedValueOnce({ shares: [] });
    call.mockReturnValueOnce(old.promise).mockResolvedValueOnce({ shares: [{ id: "new" }] });
    function Manager({ active }: { active: boolean }) {
      const list = useShareManager(call, active);
      return list.shares?.map((item) => item.id).join();
    }
    const render = (active: boolean) =>
      act(async () => root.render(createElement(Manager, { active })));
    try {
      if (cached) {
        await render(true);
        await render(false);
      }
      await render(true);
      await render(false);
      await render(true);
      await act(async () => old.resolve({ shares: [] }));
      expect(host.textContent).toBe("new");
    } finally {
      await act(async () => root.unmount());
      vi.unstubAllGlobals();
    }
  },
);

async function mountDraft(call: ShareCall, target: ShareDraftTarget, host?: HTMLElement) {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const root = createRoot(document.createElement("div"));
  const ref = { current: host ?? null };
  let draft: ReturnType<typeof useShareDraft>;
  function Draft({ target }: { target?: ShareDraftTarget }) {
    draft = useShareDraft(call, target, () => "test-request");
    return host ? createElement(ShareSelection, { host: ref, draft }) : null;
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

test("masks can be cancelled independently and preserve whole Unicode characters", async () => {
  const agent = { name: "Codex", logo: "codex" };
  const call = vi.fn<ShareCall>().mockResolvedValue({
    messages: [{ id: "reply", role: "assistant", text: "前🙂后🦊尾", agent }],
    previous: null,
  });
  const draft = await mountDraft(call, { sessionId: "history" });
  try {
    await act(async () => {
      draft.current().edit("reply", { start: 2, end: 3 }, "mask", false);
      draft.current().edit("reply", { start: 4, end: 5 }, "mask", false);
    });
    expect(draft.current().included).toEqual([]);
    await act(async () => draft.current().include("reply", true));
    expect(draft.current().content.messages).toEqual([
      { role: "assistant", text: `前${shareMaskToken}后${shareMaskToken}尾`, agent },
    ]);
    const [first, second] = draft.current().included[0].masks;
    expect([first, second]).toEqual([
      { start: 1, end: 3 },
      { start: 4, end: 6 },
    ]);
    const row = draft.current().included[0];
    expect(shareMasksInSelection(row, { start: 2, end: 6 }, false)).toEqual([second]);
    const secondPreviewStart = 2 + shareMaskToken.length;
    expect(shareMasksInSelection(row, { start: 2, end: secondPreviewStart }, true)).toEqual([]);
    expect(
      shareMasksInSelection(
        row,
        { start: 2, end: secondPreviewStart + shareMaskToken.length },
        true,
      ),
    ).toEqual([second]);
    expect(
      shareMasksInSelection(row, { start: 0, end: 3 + 2 * shareMaskToken.length }, true),
    ).toEqual([first, second]);
    await act(async () => draft.current().unmask("reply", [first]));
    expect(draft.current().content.messages[0].text).toBe(`前🙂后${shareMaskToken}尾`);
    await act(async () => draft.current().unmask("reply", [second]));
    expect(draft.current().content.messages[0].text).toBe("前🙂后🦊尾");
    await act(async () => draft.current().edit("reply", { start: 1, end: 2 }, "keep", false));
    expect(draft.current().content.messages[0].text).toBe("🙂");
  } finally {
    await draft.close();
  }
});

test("manual masks stay highlighted in the original text after redaction and trimming", async () => {
  const original = "项目 qa@example.test，项目 qa 确认内部项目代号，再继续";
  const call = vi.fn<ShareCall>().mockResolvedValue({
    messages: [{ id: "reply", role: "assistant", text: redactShareText(original) }],
    previous: null,
  });
  const highlights = new Map<string, Set<Range>>();
  vi.stubGlobal("Highlight", Set);
  vi.stubGlobal("CSS", { highlights });
  const host = document.createElement("div");
  host.innerHTML = '<article data-share-row="reply"><p data-message-body></p></article>';
  host.querySelector("p")!.textContent = original;
  const draft = await mountDraft(call, { sessionId: "history" }, host);
  const marked = () =>
    Array.from(highlights.get("share-annotation") ?? [], (r) => [r.toString(), r.startOffset]);
  const select = (piece: string, mode: "keep" | "mask") =>
    act(async () => {
      const start = original.indexOf(piece);
      const prefix = original.slice(0, start);
      const suffix = original.slice(start + piece.length);
      draft.current().editRendered("reply", { pieces: [piece], prefix, suffix }, mode);
    });
  try {
    await act(async () => draft.current().include("reply", true));
    await select("项目", "mask");
    expect(draft.current().content.messages[0].text).toBe(
      `${shareMaskToken} 【邮箱】，项目 qa 确认内部项目代号，再继续`,
    );
    expect(marked()).toEqual([["项目", 0]]);
    await select("确认内部项目代号", "keep");
    expect(marked()).toEqual([]);
    await select("内部项目代号", "mask");
    expect(draft.current().content.messages[0].text).toBe(`确认${shareMaskToken}`);
    expect(marked()).toEqual([["内部项目代号", original.indexOf("内部项目代号")]]);
  } finally {
    await draft.close();
  }
});

test("publishing to an older server retries with the same request ID and without branding", async () => {
  const request = vi.spyOn(bridge, "call");
  const payload = {
    requestId: "same-request",
    title: "分享",
    lifetime: 3600,
    messages: [{ role: "assistant", text: "公开正文", agent: { name: "Codex", logo: "codex" } }],
  };
  request
    .mockRejectedValueOnce("body/messages/0 must NOT have additional properties")
    .mockResolvedValueOnce({ share: { url: `/share/${"x".repeat(32)}` } });
  try {
    await dispatchConversationShare("share_create", { payload }, []);
    expect(request.mock.calls).toEqual([
      ["remote_conversation_share", { action: "create", id: undefined, payload }],
      [
        "remote_conversation_share",
        {
          action: "create",
          id: undefined,
          payload: { ...payload, messages: [{ role: "assistant", text: "公开正文" }] },
        },
      ],
    ]);
  } finally {
    request.mockRestore();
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
