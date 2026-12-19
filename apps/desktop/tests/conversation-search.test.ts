import { expect, it, vi } from "vitest";
import { searchConversations } from "../src/lib/conversation-search";
import type { Session } from "../src/lib/types";

const chat = (name: string, ...parts: string[][]): Session =>
  ({
    id: name,
    name,
    messages: parts.map((blocks) => ({ blocks: blocks.map((text) => ({ text })) })),
  }) as Session;

it("preserves title and transcript phrase matches, including spaces between blocks", async () => {
  const sessions = [
    chat("计划İ", ["Alpha", ""], [], ["BETA", "内容\n完成"]),
    chat("Greek AΣ", ["Beta  Alpha"]),
    chat("没有正文"),
    { ...chat("归档", ["Alpha"]), archivedAt: 1 },
    { ...chat("计划任务", ["Alpha"]), scheduleId: "schedule" },
  ];
  const source = (session: Session) =>
    `${session.name} ${session.messages.flatMap((message) => message.blocks.map((block) => block.text)).join(" ")}`;
  const fixture = source(sessions[0]);
  const terms = [
    "",
    " ",
    "missing",
    "ΟΣ",
    ...Array.from(fixture, (_, from) => fixture.slice(from, from + 12)),
  ];
  for (const term of terms) {
    const expected = sessions.filter(
      (session) =>
        !session.archivedAt &&
        !session.scheduleId &&
        source(session).toLowerCase().includes(term.toLowerCase()),
    );
    expect(await searchConversations(sessions, term)).toEqual(expected.map((s) => s.id));
  }
});

it("does not read transcripts for empty queries or title matches", async () => {
  const session = chat("Title");
  Object.defineProperty(session, "messages", {
    get() {
      throw Error("unexpected history read");
    },
  });
  expect(await searchConversations([session], "")).toEqual([session.id]);
  expect(await searchConversations([session], "title")).toEqual([session.id]);
});

it("yields inside long conversations, preserving order and phrase overlap unless cancelled", async () => {
  const session = chat("second", ["Alpha"], ["Beta"]);
  const sessions = [chat("first alpha beta"), session, chat("third", ["ALPHA BETA"])];
  let time = 0;
  const clock = vi.spyOn(performance, "now").mockImplementation(() => time);
  const [first, second] = session.messages.map((m) => m.blocks);
  const readLater = vi.fn(() => second);
  Object.defineProperty(session.messages[0], "blocks", {
    get() {
      time += 6;
      return first;
    },
  });
  Object.defineProperty(session.messages[1], "blocks", { get: readLater });
  try {
    const controller = new AbortController();
    const pending = searchConversations(sessions, "alpha beta", controller.signal);
    controller.abort();
    expect(await pending).toEqual([]);
    expect(readLater).not.toHaveBeenCalled();
    expect(await searchConversations(sessions, "alpha beta")).toEqual(sessions.map((s) => s.id));
    expect(readLater).toHaveBeenCalledOnce();
  } finally {
    clock.mockRestore();
  }
});
