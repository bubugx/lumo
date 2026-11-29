import type { Attachment } from "./types";
export interface PluginDraft {
  text: string;
  mode: "append" | "replace";
  sessionId: string;
  attachments: Attachment[];
  textReferences?: import("./text-references").DraftReference[];
  mentionIds?: string[];
  pendingReferenceId?: string;
  referenceStartedAt?: number;
}
export async function preparePluginDraft(
  args: Record<string, unknown>,
  sessionId: string,
  importFile: (name: string, data: string) => Promise<Attachment>,
): Promise<PluginDraft> {
  const files = args.files === undefined ? [] : args.files;
  if (!Array.isArray(files) || files.length > 8)
    throw Error("一次最多添加 8 个设计附件");
  let size = 0;
  for (const file of files) {
    if (
      !file ||
      typeof file.name !== "string" ||
      !file.name.trim() ||
      file.name.length > 200 ||
      typeof file.data !== "string" ||
      !/^[A-Za-z0-9+/]*={0,2}$/.test(file.data)
    )
      throw Error("插件附件无效");
    size += file.data.length;
    if (size > 24 * 1024 * 1024) throw Error("插件附件总大小不能超过 18 MB");
  }
  return {
    text: String(args.text || "").slice(0, 50000),
    mode: args.mode === "append" ? "append" : "replace",
    sessionId,
    mentionIds: Array.isArray(args.mentionIds)
      ? [
          ...new Set(
            args.mentionIds.filter(
              (id): id is string => typeof id === "string" && id.length <= 200,
            ),
          ),
        ].slice(0, 30)
      : [],
    attachments: await Promise.all(
      files.map((file) => importFile(file.name, file.data)),
    ),
  };
}
