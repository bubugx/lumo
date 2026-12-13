import { ErrorState, Button as UiButton } from "@lumo/ui";
import { useEffect, useState } from "react";
import { call, desktop, errorText } from "../lib/bridge";
import { useHub } from "../lib/store";
import { ImagePreviewDialog } from "./ImagePreviewDialog";
import { openConversationImageInSystem } from "../lib/file-preview";
export { toolImagePath } from "@lumo/protocol/activity";
export function ToolImage({ path, sessionId }: { path: string; sessionId: string }) {
  const [url, setUrl] = useState(""),
    [error, setError] = useState("");
  useEffect(() => {
    let alive = true;
    let objectUrl = "";
    setUrl("");
    setError("");
    void (async () => {
      const hub = useHub.getState(),
        session = hub.sessions.find((s) => s.id === sessionId);
      if (!session) return;
      await hub.save();
      const result = await call<{ data: string }>("read_tool_image", {
        sessionId,
        path,
      });
      if (!alive) return;
      const data = Uint8Array.from(atob(result.data), (c) => c.charCodeAt(0));
      objectUrl = URL.createObjectURL(new Blob([data], { type: "image/png" }));
      setUrl(objectUrl);
    })().catch((e) => alive && setError(errorText(e)));
    return () => {
      alive = false;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [path, sessionId]);
  const name = path.split(/[\\/]/).pop() || "图片";
  return (
    <figure className="tool-image">
      {error ? (
        <ErrorState error={error} title="无法读取图片" />
      ) : url ? (
        <ImagePreviewDialog
          name={name}
          sessionId={sessionId}
          openInSystem={
            desktop
              ? () => openConversationImageInSystem(sessionId, { kind: "tool", path })
              : undefined
          }
          trigger={
            <UiButton className="tool-image-thumbnail" aria-label={`查看大图：${name}`}>
              <img src={url} alt={name} />
            </UiButton>
          }
        >
          <img src={url} alt={name} />
        </ImagePreviewDialog>
      ) : (
        <span className="spin" role="status" aria-label="正在加载图片">
          ◌
        </span>
      )}
    </figure>
  );
}
