import { expect, it } from "vitest";
import { matchConversation } from "../src/lib/conversation-search";
import type { Session } from "../src/lib/types";

const chat = (name: string, ...parts: string[][]): Session =>
  ({
    id: name,
    name,
    messages: parts.map((blocks) => ({ blocks: blocks.map((text) => ({ text })) })),
  }) as Session;

it("preserves title and transcript phrase matches, including spaces between blocks", () => {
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
    expect(sessions.filter(matchConversation(term))).toEqual(expected);
  }
});

it("does not read transcripts for empty queries or title matches", () => {
  const session = chat("Title");
  Object.defineProperty(session, "messages", {
    get() {
      throw Error("unexpected history read");
    },
  });
  expect(matchConversation("")(session)).toBe(true);
  expect(matchConversation("title")(session)).toBe(true);
});
