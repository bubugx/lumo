import { coldEstimate, pendingBlockPages, readSearchBlocks } from "./snapshot-pages";
import type { Attachment, Message, Session } from "./types";

export type OutputFile = NonNullable<Message["fileChanges"]>[number];
export type SourceFile = Attachment & { messageId: string; time: number };
const inferredFiles = new WeakMap<Message, OutputFile[]>();
const overviewCache = new WeakMap<Message[], ReturnType<typeof summarize>>();
const sourceCache = new WeakMap<Message[], SourceFile[]>();
const emptySources: SourceFile[] = [];

export function executionSources(session?: Pick<Session, "messages">) {
  if (!session) return emptySources;
  const previous = sourceCache.get(session.messages);
  if (previous) return previous;
  const sources = new Map<string, SourceFile>();
  for (const message of session.messages) {
    if (message.role !== "user") continue;
    for (const file of message.attachments || []) {
      if (!sources.has(file.id))
        sources.set(file.id, { ...file, messageId: message.id, time: message.time });
    }
  }
  const result = [...sources.values()].reverse();
  sourceCache.set(session.messages, result);
  return result;
}

/** Non-Git projects also report changes in completed file tool records. */
export function filesFromToolBlocks(blocks: Message["blocks"]) {
  const files = new Map<string, OutputFile>();
  for (const block of blocks) {
    if (block.type !== "tool" || !["completed", "success", "done"].includes(block.status || ""))
      continue;
    // Avoid parsing large command output. Escaped keys still use the JSON parser.
    if (!block.text.includes('"changes"') && !block.text.includes("\\u")) continue;
    try {
      const data = JSON.parse(block.text);
      if (data.type !== "fileChange" || !Array.isArray(data.changes)) continue;
      for (const change of data.changes) {
        if (typeof change.path !== "string" || !change.path) continue;
        const kind = typeof change.kind === "object" ? change.kind?.type : change.kind;
        const lines = typeof change.diff === "string" ? change.diff.split("\n") : undefined;
        files.set(change.path, {
          path: change.path,
          status: kind === "add" ? "A" : kind === "delete" ? "D" : "M",
          additions: lines?.filter(
            (line: string) => line.startsWith("+") && !line.startsWith("+++"),
          ).length,
          deletions: lines?.filter(
            (line: string) => line.startsWith("-") && !line.startsWith("---"),
          ).length,
        });
      }
    } catch {
      /* A partial tool event is not yet an output file. */
    }
  }
  return [...files.values()];
}

// The length metadata uses -1 for non-text blocks. Text-only pages cannot
// supply file changes even when a legacy message has no top-level fileChanges.
export function pendingFilePages(message: Message) {
  if (
    message.role === "assistant" &&
    message.fileChanges === undefined &&
    !inferredFiles.has(message) &&
    coldEstimate(message)?.lengths.includes(-1)
  )
    return pendingBlockPages(message);
}

export function rememberInferredFiles(message: Message, files: OutputFile[]) {
  inferredFiles.set(message, files);
}

function summarize(files: OutputFile[], sources: SourceFile[]) {
  return {
    files,
    sources,
    additions: files.reduce((sum, file) => sum + (file.additions || 0), 0),
    deletions: files.reduce((sum, file) => sum + (file.deletions || 0), 0),
    hasLineCounts: files.some((file) => file.additions != null || file.deletions != null),
  };
}

/** The latest record of each path wins. Repeated turns must not inflate line totals. */
export function executionOverview(session?: Pick<Session, "messages">) {
  const previous = session && overviewCache.get(session.messages);
  if (previous) return previous;
  const outputs = new Map<string, OutputFile>();
  for (const message of session?.messages || []) {
    if (message.role !== "assistant") continue;
    let files =
      message.fileChanges === undefined ? inferredFiles.get(message) : message.fileChanges || [];
    if (!files) {
      files = coldEstimate(message)?.lengths.every((length) => length >= 0)
        ? []
        : filesFromToolBlocks(readSearchBlocks(message));
      rememberInferredFiles(message, files);
    }
    for (const file of files) outputs.set(file.path, file);
  }
  const result = summarize([...outputs.values()], executionSources(session));
  if (session) overviewCache.set(session.messages, result);
  return result;
}
