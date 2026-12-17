import { useEffect, useState, type ComponentProps } from "react";
import { useConversationSource } from "../lib/conversation-source";
import { artifactPath } from "../lib/file-preview";
import { errorText } from "../lib/bridge";

export function MarkdownImage({ src, alt, ...props }: ComponentProps<"img">) {
  const source = useConversationSource();
  const path = typeof src === "string" ? artifactPath(src) : null;
  const [url, setUrl] = useState("");
  const [error, setError] = useState("");
  useEffect(() => {
    if (!source || !path) return;
    let active = true,
      objectUrl = "";
    setUrl("");
    setError("");
    void source.call<{ data: string }>("read_preview_asset", { path }).then(
      (file) => {
        if (!active) return;
        const data = Uint8Array.from(atob(file.data), (character) => character.charCodeAt(0));
        const extension = path.split(".").pop()?.toLowerCase();
        objectUrl = URL.createObjectURL(
          new Blob([data], {
            type:
              extension === "svg"
                ? "image/svg+xml"
                : extension === "jpg"
                  ? "image/jpeg"
                  : `image/${extension || "png"}`,
          }),
        );
        setUrl(objectUrl);
      },
      (error) => {
        if (active) setError(errorText(error));
      },
    );
    return () => {
      active = false;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [source?.call, path]);
  if (source && path && !url) return <span role="status">{error || "正在加载图片…"}</span>;
  return <img {...props} src={source && path ? url : src} alt={alt || ""} />;
}
