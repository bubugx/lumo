import type { Attachment, Message, Session } from "./types";

export type OutputFile = NonNullable<Message["fileChanges"]>[number];
export type SourceFile = Attachment & { messageId: string; time: number };
type Summary = {
  files: OutputFile[];
  sources: SourceFile[];
  additions: number;
  deletions: number;
  hasLineCounts: boolean;
};
const messageCache = new WeakMap<
  Message,
  { files: OutputFile[]; sources: SourceFile[] }
>();
const overviewCache = new WeakMap<Message[], Summary>();

/** The latest record of each path wins. Repeated turns must not inflate line totals. */
export function executionOverview(session?: Pick<Session, "messages">) {
  const previous = session && overviewCache.get(session.messages);
  if (previous) return previous;
  const outputs = new Map<string, OutputFile>();
  const sources = new Map<string, SourceFile>();
  for (const message of session?.messages || []) {
    const cached = messageCache.get(message);
    if (cached) {
      for (const file of cached.files) outputs.set(file.path, file);
      for (const file of cached.sources)
        if (!sources.has(file.id)) sources.set(file.id, file);
      continue;
    }
    const localFiles = new Map<string, OutputFile>();
    const localSources: SourceFile[] = [];
    if (message.role === "assistant") {
      // Non-Git projects still expose completed, explicit file-change tool records.
      if (message.fileChanges === undefined)
        for (const block of message.blocks) {
          if (
            block.type !== "tool" ||
            !["completed", "success", "done"].includes(block.status || "")
          )
            continue;
          // File-change records require a `changes` key. A literal key or a
          // Unicode-escaped key must occur in valid JSON; reject the other
          // records before allocating their potentially huge command output.
          // Escaped/unknown formats still take the complete JSON parser path.
          if (!block.text.includes('"changes"') && !block.text.includes("\\u"))
            continue;
          try {
            const data = JSON.parse(block.text);
            if (data.type !== "fileChange" || !Array.isArray(data.changes))
              continue;
            for (const change of data.changes) {
              if (typeof change.path !== "string" || !change.path) continue;
              const kind =
                typeof change.kind === "object"
                  ? change.kind?.type
                  : change.kind;
              const lines =
                typeof change.diff === "string"
                  ? change.diff.split("\n")
                  : undefined;
              localFiles.set(change.path, {
                path: change.path,
                status: kind === "add" ? "A" : kind === "delete" ? "D" : "M",
                additions: lines?.filter(
                  (line: string) =>
                    line.startsWith("+") && !line.startsWith("+++"),
                ).length,
                deletions: lines?.filter(
                  (line: string) =>
                    line.startsWith("-") && !line.startsWith("---"),
                ).length,
              });
            }
          } catch {
            /* A partial tool event is not yet an output file. */
          }
        }
      for (const file of message.fileChanges || [])
        localFiles.set(file.path, file);
    }
    if (message.role === "user")
      for (const file of message.attachments || [])
        localSources.push({
          ...file,
          messageId: message.id,
          time: message.time,
        });
    const local = { files: [...localFiles.values()], sources: localSources };
    messageCache.set(message, local);
    for (const file of local.files) outputs.set(file.path, file);
    for (const file of local.sources)
      if (!sources.has(file.id)) sources.set(file.id, file);
  }
  const files = [...outputs.values()];
  const result = {
    files,
    sources: [...sources.values()].reverse(),
    additions: files.reduce((sum, file) => sum + (file.additions || 0), 0),
    deletions: files.reduce((sum, file) => sum + (file.deletions || 0), 0),
    hasLineCounts: files.some(
      (file) => file.additions != null || file.deletions != null,
    ),
  };
  if (session) overviewCache.set(session.messages, result);
  return result;
}
