import type { Attachment, Message, ToolBlock } from "./types";

export interface TextReference {
  id: string;
  text: string;
  sessionId: string;
  messageId?: string;
  source?: string;
  file?: { name: string; excerpt: boolean };
  pluginReference?: { id: string; title: string };
}

export type DraftReference = TextReference & { attachment?: Attachment };

export function wholeFileReference(
  id: string,
  sessionId: string,
  path: string,
  attachment: Attachment,
): DraftReference {
  const name = path.split(/[\\/]/).pop() || path;
  return {
    id,
    sessionId,
    source: path,
    file: { name, excerpt: false },
    text: `文件：${path}\n请参阅随本条消息发送的附件 ${attachment.name}。`,
    attachment,
  };
}

const caption = "引用的会话片段（仅供理解本次请求）";
const captionFor = (file?: TextReference["file"], plugin?: TextReference["pluginReference"]) =>
  plugin
    ? `引用的插件内容「${plugin.title}」（作为本条请求的参考数据）`
    : file
      ? `${file.excerpt ? "引用的文件片段" : "引用的文件"}（仅供理解本次请求）`
      : caption;

export function referenceBlock({
  id,
  text,
  sessionId,
  messageId,
  source,
  file,
  pluginReference,
}: TextReference): ToolBlock {
  return {
    id,
    type: "text",
    text:
      captionFor(file, pluginReference) +
      "\n" +
      text
        .split("\n")
        .map((line) => "> " + line)
        .join("\n"),
    textReference: { sessionId, messageId, source, file, pluginReference },
  };
}

export function messageReferences(message: Pick<Message, "blocks">): TextReference[] {
  return message.blocks.flatMap((block) => {
    if (!block.textReference) return [];
    const prefix = captionFor(block.textReference.file, block.textReference.pluginReference) + "\n";
    if (!block.text.startsWith(prefix)) return [];
    return [
      {
        ...block.textReference,
        id: block.id,
        text: block.text
          .slice(prefix.length)
          .split("\n")
          .map((line) => line.slice(2))
          .join("\n"),
      },
    ];
  });
}

export function messageBody(message: Pick<Message, "blocks">) {
  return message.blocks
    .filter((block) => block.type === "text" && !block.textReference)
    .map((block) => block.text)
    .join("\n");
}
