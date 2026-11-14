import { Button as UiButton } from "@lumo/ui";
import { useEffect, useState } from "react";
import { call, errorText } from "../lib/bridge";
import { useHub } from "../lib/store";
import * as Dialog from "@radix-ui/react-dialog";
import { X } from "lucide-react";
import { useOverlayScope } from "../lib/overlay-scope";
export { toolImagePath } from "@lumo/protocol/activity";
export function ToolImage({
  path,
  sessionId,
}: {
  path: string;
  sessionId: string;
}) {
  const scope = useOverlayScope();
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
        <p role="alert">{error}</p>
      ) : url ? (
        <Dialog.Root key={scope}>
          <Dialog.Trigger asChild>
            <UiButton
              className="tool-image-thumbnail"
              aria-label={`查看大图：${name}`}
            >
              <img src={url} alt={name} />
            </UiButton>
          </Dialog.Trigger>
          <Dialog.Portal>
            <Dialog.Overlay className="modal-shade" />
            <Dialog.Content
              className="modal tool-image-modal"
              aria-describedby={undefined}
            >
              <div className="modal-header">
                <Dialog.Title>{name}</Dialog.Title>
                <Dialog.Close asChild>
                  <UiButton className="icon-button" aria-label="关闭图片预览">
                    <X size={18} />
                  </UiButton>
                </Dialog.Close>
              </div>
              <img src={url} alt={name} />
            </Dialog.Content>
          </Dialog.Portal>
        </Dialog.Root>
      ) : (
        <span className="spin" role="status" aria-label="正在加载图片">
          ◌
        </span>
      )}
    </figure>
  );
}
