import { describe, expect, it } from "vitest";
import fixture from "../../../packages/protocol/fixtures/logical-turn-v1.json";
import {
  turnDigest,
  turnMessage,
  turnReference,
} from "../src/lib/turn-reference";
import type { Message } from "../src/lib/types";

const messages = [
  ...fixture.prefix,
  fixture.user,
  fixture.assistant,
] as Message[];

describe("native task message boundary", () => {
  it("matches the shared Rust/JS UTF-8 digest including Unicode, CRLF and nullable commands", async () => {
    expect(messages.slice(0, -1).map(turnMessage)).toEqual(fixture.semantic);
    expect(
      await turnReference(
        messages,
        "user",
        "answer",
        fixture.reference.nativeKey,
        "single",
      ),
    ).toEqual(fixture.reference);
  });

  it("ignores UI metadata but binds actual text, attachments, rules and commands", async () => {
    const original = await turnDigest(turnMessage(messages[2]));
    const cosmetic = {
      ...messages[2],
      time: 1000,
      status: "completed" as const,
      fileChanges: [{ path: "later.ts", status: "M" }],
      attachments: messages[2].attachments?.map((a) => ({
        ...a,
        preview: "changed-preview",
      })),
    };
    expect(await turnDigest(turnMessage(cosmetic))).toBe(original);
    for (const changed of [
      { ...cosmetic, name: "另一位发言人" },
      {
        ...cosmetic,
        blocks: [{ id: "text", type: "text" as const, text: "changed" }],
      },
      { ...cosmetic, attachments: [] },
      { ...cosmetic, contextIds: ["another-rule"] },
      { ...cosmetic, commands: [] },
    ])
      expect(await turnDigest(turnMessage(changed))).not.toBe(original);
  });

  it("binds the original reply before guidance segments and rejects missing user boundaries", async () => {
    const guidance: Message = {
      id: "guidance",
      role: "user",
      name: "你",
      time: 5,
      blocks: [],
    };
    const continuation = { ...messages[3], id: "continuation", time: 6 };
    expect(
      await turnReference(
        [...messages, guidance, continuation],
        "user",
        "answer",
        fixture.reference.nativeKey,
        "single",
      ),
    ).toEqual(fixture.reference);
    expect(
      await turnReference(messages, "missing", "answer", "key", "single"),
    ).toBeNull();
    expect(
      await turnReference(messages, "answer", "answer", "key", "single"),
    ).toBeNull();
  });
});
