import type { LogicalTurn } from "@lumo/protocol/native-wire";
import type { Message } from "./types";

// This is a versioned semantic record shared with checkpoints/turns.rs. UI
// timing, expanded state, thumbnails and late Git summaries are not context.
export function turnMessage(message: Message): unknown[] {
  return [
    message.id,
    message.role,
    message.runId ?? null,
    message.name ?? null,
    message.blocks.map((block) => [block.id, block.type, block.text]),
    (message.attachments ?? []).map((file) => [
      file.id,
      file.name,
      file.path,
      file.mime,
      file.size,
    ]),
    message.mentionIds ?? [],
    message.contextIds ?? [],
    (message.commands ?? []).map((command) => [
      command.id,
      command.name,
      command.description,
      command.prompt ?? null,
      command.native ?? null,
    ]),
  ];
}

export async function turnDigest(value: unknown): Promise<string> {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(JSON.stringify(value)),
  );
  return [...new Uint8Array(digest)]
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
}

export async function turnReference(
  messages: Message[],
  userId: string,
  assistantId: string,
  nativeKey: string,
  kind: string,
): Promise<LogicalTurn | null> {
  const index = messages.findIndex(
    (message) => message.id === userId && message.role === "user",
  );
  if (index < 0 || messages.length > 20_000 || !globalThis.crypto?.subtle)
    return null;
  const before = messages.slice(0, index);
  const [historyDigest, userDigest] = await Promise.all([
    turnDigest(before.map(turnMessage)),
    turnDigest(turnMessage(messages[index])),
  ]);
  return {
    version: 1,
    kind,
    userMessageId: userId,
    assistantMessageId: assistantId,
    nativeKey,
    beforeIds: before.map((message) => message.id),
    historyDigest,
    userDigest,
  };
}
