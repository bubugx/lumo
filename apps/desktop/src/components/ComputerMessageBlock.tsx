import { useState } from "react";
import { Button, MessageFeedback } from "@lumo/ui";
import type { ToolBlock } from "@lumo/protocol/activity";
import { computerRequest } from "../lib/computer-workspace";
import { errorText } from "../lib/bridge";
import { MessageMarkdown } from "./MessageMarkdown";

/** The live snapshot is an excerpt. Expanded content is paged from its owner. */
export function ComputerMessageBlock({
  deviceId,
  sessionId,
  messageId,
  block,
  online,
  streaming,
}: {
  deviceId: string;
  sessionId: string;
  messageId: string;
  block: ToolBlock & { truncated?: boolean };
  online: boolean;
  streaming: boolean;
}) {
  const [expanded, setExpanded] = useState<{
    text: string;
    nextOffset: number | null;
    revision?: string;
  }>();
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const excerpt = !!block.truncated || block.text.includes("[内容已截取]");
  const load = async (restart = false) => {
    if (loading) return;
    setLoading(true);
    setError("");
    const previous = restart ? undefined : expanded;
    try {
      const page = await computerRequest<{
        text: string;
        nextOffset: number | null;
        revision?: string;
      }>(deviceId, "get_message", {
        sessionId,
        messageId,
        blockId: block.id,
        offset: previous?.nextOffset || 0,
        revision: previous?.revision,
      });
      setExpanded({ ...page, text: (previous?.text || "") + page.text });
    } catch (error) {
      setError(errorText(error));
    } finally {
      setLoading(false);
    }
  };
  const content = (
    <>
      {block.type === "text" ? (
        <MessageMarkdown
          text={expanded?.text ?? block.text}
          remote
          streaming={streaming && !expanded}
        />
      ) : (
        <pre className="computer-artifact-text">{expanded?.text ?? block.text}</pre>
      )}
      {error && <MessageFeedback>{error}</MessageFeedback>}
      {(excerpt || expanded) && (
        <div className="computer-remote-actions">
          {(!expanded || expanded.nextOffset !== null) && (
            <Button
              className="plain"
              loading={loading}
              disabled={!online || loading}
              onClick={() => void load()}
            >
              {expanded ? "加载后续内容" : "读取完整内容"}
            </Button>
          )}
          {expanded && (
            <Button className="plain" disabled={!online || loading} onClick={() => void load(true)}>
              重新读取
            </Button>
          )}
        </div>
      )}
    </>
  );
  if (block.type === "text") return content;
  return (
    <details className="tool-call">
      <summary>{block.summary?.label || block.title || "执行记录"}</summary>
      {content}
    </details>
  );
}
