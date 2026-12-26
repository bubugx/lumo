import { getLocale, t as translate } from "../lib/i18n";
import { useEffect, useState } from "react";
import { Button, MessageFeedback } from "@lumo/ui";
import { Download } from "lucide-react";
import { Modal } from "./Modal";
import { MessageMarkdown } from "./MessageMarkdown";
import { ImageCopyMenu } from "./ImageCopyMenu";
import { computerName, computerRequest, useComputerWorkspace } from "../lib/computer-workspace";
import { errorText } from "../lib/bridge";
import { isDelimitedSpreadsheet, previewKind } from "../lib/file-preview";
import { ArtifactPreview } from "./ArtifactPreview";

export type ComputerArtifact = {
  path: string;
  name: string;
  messageId: string;
  type: "artifact" | "change";
};
type ArtifactPage = { data: string; bytes: number; revision?: string; nextOffset: number | null };
type Preview = {
  text?: string;
  data?: Uint8Array;
  mime?: string;
  at: number;
  nextOffset?: number | null;
  revision?: string;
  head?: string;
};
const cache = new Map<string, Preview>();
const remoteFileLimit = 128 * 1024 * 1024;
function remember(key: string, value: Preview) {
  cache.delete(key);
  cache.set(key, value);
  let binaryBytes = 0;
  for (const item of cache.values()) binaryBytes += item.data?.byteLength ?? 0;
  for (const [id, item] of cache) {
    if (cache.size <= 12 && binaryBytes <= remoteFileLimit) break;
    binaryBytes -= item.data?.byteLength ?? 0;
    cache.delete(id);
  }
}
const imageMime: Record<string, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  webp: "image/webp",
  gif: "image/gif",
};

export function ComputerArtifactPreview({
  deviceId,
  sessionId,
  artifact,
  onClose,
}: {
  deviceId: string;
  sessionId: string;
  artifact: ComputerArtifact;
  onClose: () => void;
}) {
  const key = JSON.stringify([
    deviceId,
    sessionId,
    artifact.messageId,
    artifact.path,
    artifact.type,
  ]);
  const known = useComputerWorkspace((state) =>
    state.computers.some((computer) => computer.id === deviceId),
  );
  const [preview, setPreview] = useState<Preview>(() => cache.get(key) || { at: 0 });
  const [url, setUrl] = useState("");
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const [retry, setRetry] = useState(0);
  const extension = artifact.path.split(".").at(-1)?.toLowerCase() || "";
  const kind = previewKind(artifact.path);
  const office = isDelimitedSpreadsheet(kind) || ["docx", "pptx", "xlsx"].includes(kind);
  const sharedPreview = office || kind === "pdf";
  const mime =
    imageMime[extension] || (extension === "pdf" ? "application/pdf" : "application/octet-stream");
  const textFile =
    /^(txt|md|json|ya?ml|toml|log|tsx?|jsx?|css|less|html?|rs|py|sh|xml|sql|go|swift|vue|svelte|conf|ini)$/.test(
      extension,
    );
  useEffect(() => {
    let active = true;
    if (!known) {
      cache.delete(key);
      setPreview({ at: 0 });
      return;
    }
    const saved = cache.get(key);
    if (!retry && saved && Date.now() - saved.at < 600000) {
      setPreview(saved);
      return;
    }
    setLoading(true);
    setError("");
    setPreview(saved || { at: 0 });
    void (async () => {
      if (artifact.type === "change") {
        const page = await computerRequest<{ text: string; nextOffset: number | null }>(
          deviceId,
          "get_message_diff",
          { sessionId, messageId: artifact.messageId, path: artifact.path, offset: 0 },
        );
        return { text: page.text, head: page.text, nextOffset: page.nextOffset, at: Date.now() };
      }
      if (textFile) {
        const page = await computerRequest<ArtifactPage>(deviceId, "get_message_artifact", {
          sessionId,
          messageId: artifact.messageId,
          path: artifact.path,
          offset: 0,
          format: "text",
        });
        return {
          text: page.data,
          revision: page.revision,
          nextOffset: page.nextOffset,
          at: Date.now(),
        };
      }
      if (!sharedPreview && !imageMime[extension]) return { at: Date.now() };
      return readBinary(office ? 50 * 1024 * 1024 : remoteFileLimit, () => active);
    })()
      .then(
        (value) => {
          if (active) {
            remember(key, value);
            setPreview(value);
          }
        },
        (error) => {
          if (active) setError(errorText(error));
        },
      )
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [key, retry, known]);
  useEffect(() => {
    if (!known || !preview.data || sharedPreview) {
      setUrl("");
      return;
    }
    const objectUrl = URL.createObjectURL(
      new Blob([preview.data as BlobPart], { type: preview.mime }),
    );
    setUrl(objectUrl);
    return () => URL.revokeObjectURL(objectUrl);
  }, [preview, known, sharedPreview]);
  const readBinary = async (limit = remoteFileLimit, active = () => true): Promise<Preview> => {
    let data: Uint8Array | undefined;
    let offset = 0,
      revision: string | undefined;
    for (;;) {
      const page = await computerRequest<ArtifactPage>(deviceId, "get_message_artifact", {
        sessionId,
        messageId: artifact.messageId,
        path: artifact.path,
        offset,
        format: "binary",
      });
      if (!active()) throw Error(translate("预览已关闭", "Preview closed"));
      if (!Number.isSafeInteger(page.bytes) || page.bytes < 0)
        throw Error(
          translate("文件大小无效，请重新读取。", "ComputerArtifactPreview The file size is invalid. Please re-read."),
        );
      if (page.bytes > limit)
        throw Error(
          translate(
            "文件超过远程取回上限，请在执行电脑处理。",
            "Files exceed the remote recovery limit and please perform computer processing.",
          ),
        );
      if (data && (data.length !== page.bytes || revision !== page.revision))
        throw Error(
          translate(
            "文件已变化，请重新读取。",
            "The previewed file has changed, please re-read it.",
          ),
        );
      data ??= new Uint8Array(page.bytes);
      revision = page.revision;
      const chunk = atob(page.data);
      const end = offset + chunk.length;
      if (
        end > data.length ||
        (page.nextOffset === null ? end !== data.length : end <= offset || end !== page.nextOffset)
      )
        throw Error(
          translate(
            "文件传输未完成，请重新读取。",
            "ComputerArtifactPreview The file transfer has not completed. Please re-read.",
          ),
        );
      for (let index = 0; index < chunk.length; index++)
        data[offset + index] = chunk.charCodeAt(index);
      if (page.nextOffset === null) return { data, mime, at: Date.now() };
      offset = end;
    }
  };
  const more = async () => {
    if (loading || !known || preview.nextOffset == null) return;
    setLoading(true);
    setError("");
    try {
      let text: string, nextOffset: number | null;
      if (artifact.type === "change") {
        const first = await computerRequest<{ text: string }>(deviceId, "get_message_diff", {
          sessionId,
          messageId: artifact.messageId,
          path: artifact.path,
          offset: 0,
        });
        if (first.text !== preview.head)
          throw Error(
            translate(
              "工作区差异已变化，请重新读取。",
              "ComputerArtifactPreview The workspace differences have changed. Please re-read.",
            ),
          );
        const page = await computerRequest<{ text: string; nextOffset: number | null }>(
          deviceId,
          "get_message_diff",
          {
            sessionId,
            messageId: artifact.messageId,
            path: artifact.path,
            offset: preview.nextOffset,
          },
        );
        text = page.text;
        nextOffset = page.nextOffset;
      } else {
        const page = await computerRequest<ArtifactPage>(deviceId, "get_message_artifact", {
          sessionId,
          messageId: artifact.messageId,
          path: artifact.path,
          offset: preview.nextOffset,
          format: "text",
        });
        if (page.revision !== preview.revision)
          throw Error(
            translate(
              "文件已变化，请重新读取。",
              "The previewed file has changed, please re-read it.",
            ),
          );
        text = page.data;
        nextOffset = page.nextOffset;
      }
      if (nextOffset !== null && nextOffset <= preview.nextOffset)
        throw Error(
          translate(
            "后续内容未读取完整，请重试。",
            "ComputerArtifactPreview The preview of the file has not been fully read. Please try again.",
          ),
        );
      const value = { ...preview, text: (preview.text || "") + text, nextOffset, at: Date.now() };
      remember(key, value);
      setPreview(value);
    } catch (error) {
      setError(errorText(error));
    } finally {
      setLoading(false);
    }
  };
  const download = async () => {
    if (loading || !known) return;
    setLoading(true);
    setError("");
    try {
      const file = preview.data ? preview : await readBinary();
      const blob = new Blob([file.data! as BlobPart], { type: file.mime });
      const objectUrl = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = objectUrl;
      link.download = artifact.name;
      link.click();
      setTimeout(() => URL.revokeObjectURL(objectUrl), 1000);
    } catch (error) {
      setError(errorText(error));
    } finally {
      setLoading(false);
    }
  };
  return (
    <Modal title={artifact.name} className="task-inbox-artifact-modal" onClose={onClose}>
      <p className="inbox-muted">
        {computerName(deviceId)} ·{" "}
        {artifact.type === "change"
          ? translate(
              "当前工作区与 Git HEAD 的差异",
              "Difference between the current workspace and Git HEAD",
            )
          : translate("会话成果", "Session Outcome")}
        {preview.at
          ? translate(
              " · 取回于 {0}",
              " • Recapitulate from {0}",
              new Date(preview.at).toLocaleTimeString(getLocale()),
            )
          : ""}
      </p>
      {!known ? (
        <MessageFeedback>
          {translate(
            "电脑授权已失效，无法继续查看该来源的预览。",
            "Computer authorization has expired and it is not possible to continue looking at the preview of this source.",
          )}
        </MessageFeedback>
      ) : (
        <>
          {error && <MessageFeedback>{error}</MessageFeedback>}
          {loading && (
            <p role="status">
              {translate("正在从执行电脑读取…", "Reading from executable computer...")}
            </p>
          )}
          {sharedPreview && preview.data && (
            <ArtifactPreview
              cwd=""
              path={artifact.path}
              content=""
              assetData={preview.data}
              revision={preview.at}
            />
          )}
          {preview.text !== undefined &&
            (extension === "md" && artifact.type !== "change" ? (
              <MessageMarkdown text={preview.text} remote />
            ) : (
              <pre className="computer-artifact-text">
                {preview.text ||
                  translate("此页没有可显示的内容。", "This page does not have anything to show.")}
              </pre>
            ))}
          {preview.nextOffset !== undefined && preview.nextOffset !== null && (
            <Button className="secondary" disabled={loading} onClick={() => void more()}>
              {translate("加载后续内容", "Loading of follow-up")}
            </Button>
          )}
          {url && (
            <ImageCopyMenu>
              <img tabIndex={0} className="computer-artifact-image" src={url} alt={artifact.name} />
            </ImageCopyMenu>
          )}
          {!loading && !error && preview.text === undefined && !preview.data && !url && (
            <p>
              {translate(
                "此文件可取回到当前电脑查看。",
                "ComputerArtifactPreview This file can be retrieved and viewed on the current computer.",
              )}
            </p>
          )}
        </>
      )}
      <div className="modal-actions">
        <Button className="secondary" onClick={onClose}>
          {translate("关闭", "Preview Artifact")}
        </Button>
        <Button
          className="secondary"
          disabled={!known || loading}
          onClick={() => setRetry((value) => value + 1)}
        >
          {translate("重新读取", "Re-read")}
        </Button>
        {artifact.type === "artifact" && (
          <Button className="primary" disabled={!known || loading} onClick={() => void download()}>
            <Download size={14} />
            {translate("下载副本", "Download Copy")}
          </Button>
        )}
      </div>
    </Modal>
  );
}

useComputerWorkspace.subscribe((state) => {
  const ids = new Set(state.computers.map((computer) => computer.id));
  for (const key of cache.keys()) if (!ids.has(JSON.parse(key)[0])) cache.delete(key);
});
