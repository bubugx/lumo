import { lazy, Suspense, useEffect, useState } from "react";
import { Button, MessageFeedback } from "@lumo/ui";
import { Download } from "lucide-react";
import { Modal } from "./Modal";
import { MessageMarkdown } from "./MessageMarkdown";
import { ImageCopyMenu } from "./ImageCopyMenu";
import { computerName, computerRequest, useComputerWorkspace } from "../lib/computer-workspace";
import { errorText } from "../lib/bridge";
import { isDelimitedSpreadsheet, previewKind } from "../lib/file-preview";

const SpreadsheetPreview = lazy(() => import("./SpreadsheetPreview"));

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
function remember(key: string, value: Preview) {
  if (cache.size >= 12) cache.delete(cache.keys().next().value!);
  cache.set(key, value);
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
  const spreadsheet = isDelimitedSpreadsheet(kind);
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
      if (!spreadsheet && !imageMime[extension] && extension !== "pdf") return { at: Date.now() };
      return readBinary(spreadsheet ? 50 : 128);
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
    if (!known || !preview.data || spreadsheet) {
      setUrl("");
      return;
    }
    const objectUrl = URL.createObjectURL(
      new Blob([preview.data as BlobPart], { type: preview.mime }),
    );
    setUrl(objectUrl);
    return () => URL.revokeObjectURL(objectUrl);
  }, [preview, known, spreadsheet]);
  const readBinary = async (limit = 128): Promise<Preview> => {
    const parts: Uint8Array[] = [];
    let offset = 0,
      revision: string | undefined,
      bytes: number | undefined;
    for (;;) {
      const page = await computerRequest<ArtifactPage>(deviceId, "get_message_artifact", {
        sessionId,
        messageId: artifact.messageId,
        path: artifact.path,
        offset,
        format: "binary",
      });
      if (page.bytes > limit * 1024 * 1024) throw Error("文件超过远程取回上限，请在执行电脑处理。");
      if (bytes !== undefined && (bytes !== page.bytes || revision !== page.revision))
        throw Error("文件已变化，请重新读取。");
      bytes = page.bytes;
      revision = page.revision;
      parts.push(Uint8Array.from(atob(page.data), (character) => character.charCodeAt(0)));
      if (page.nextOffset === null) break;
      if (page.nextOffset <= offset) throw Error("文件传输未完成，请重新读取。");
      offset = page.nextOffset;
    }
    const data = new Uint8Array(parts.reduce((size, part) => size + part.length, 0));
    let position = 0;
    for (const part of parts) {
      data.set(part, position);
      position += part.length;
    }
    return { data, mime, at: Date.now() };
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
        if (first.text !== preview.head) throw Error("工作区差异已变化，请重新读取。");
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
        if (page.revision !== preview.revision) throw Error("文件已变化，请重新读取。");
        text = page.data;
        nextOffset = page.nextOffset;
      }
      if (nextOffset !== null && nextOffset <= preview.nextOffset)
        throw Error("后续内容未读取完整，请重试。");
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
        {artifact.type === "change" ? "当前工作区与 Git HEAD 的差异" : "会话成果"}
        {preview.at ? ` · 取回于 ${new Date(preview.at).toLocaleTimeString("zh-CN")}` : ""}
      </p>
      {!known ? (
        <MessageFeedback>电脑授权已失效，无法继续查看该来源的预览。</MessageFeedback>
      ) : (
        <>
          {error && <MessageFeedback>{error}</MessageFeedback>}
          {loading && <p role="status">正在从执行电脑读取…</p>}
          {spreadsheet && preview.data && (
            <Suspense fallback={<p role="status">正在加载表格查看器…</p>}>
              <SpreadsheetPreview
                data={preview.data}
                delimiter={kind === "tsv" ? "\t" : kind === "csv" ? "," : undefined}
                sheetName={artifact.name}
              />
            </Suspense>
          )}
          {preview.text !== undefined &&
            (extension === "md" && artifact.type !== "change" ? (
              <MessageMarkdown text={preview.text} remote />
            ) : (
              <pre className="computer-artifact-text">
                {preview.text || "此页没有可显示的内容。"}
              </pre>
            ))}
          {preview.nextOffset !== undefined && preview.nextOffset !== null && (
            <Button className="secondary" disabled={loading} onClick={() => void more()}>
              加载后续内容
            </Button>
          )}
          {url &&
            (mime.startsWith("image/") ? (
              <ImageCopyMenu>
                <img
                  tabIndex={0}
                  className="computer-artifact-image"
                  src={url}
                  alt={artifact.name}
                />
              </ImageCopyMenu>
            ) : (
              <iframe
                title={artifact.name}
                src={url}
                style={{ width: "100%", height: "60vh", border: 0 }}
              />
            ))}
          {!loading && !error && preview.text === undefined && !preview.data && !url && (
            <p>此文件可取回到当前电脑查看。</p>
          )}
        </>
      )}
      <div className="modal-actions">
        <Button className="secondary" onClick={onClose}>
          关闭
        </Button>
        <Button
          className="secondary"
          disabled={!known || loading}
          onClick={() => setRetry((value) => value + 1)}
        >
          重新读取
        </Button>
        {artifact.type === "artifact" && (
          <Button className="primary" disabled={!known || loading} onClick={() => void download()}>
            <Download size={14} />
            下载副本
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
