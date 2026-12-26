import { t as translate } from "../lib/i18n";
import { useConversationSource } from "../lib/conversation-source";
import { ErrorState, Empty } from "@lumo/ui";
import { useCallback, useEffect, useState } from "react";
import { Files } from "lucide-react";
import { useHub } from "../lib/store";
import { call, desktop, errorText } from "../lib/bridge";
import type { SourceFile } from "../lib/execution-overview";
import {
  openChatImagePreview,
  openConversationImageInSystem,
  previewKind,
} from "../lib/file-preview";
import { ArtifactPreview } from "./ArtifactPreview";
import { WorkspaceCode } from "./WorkspaceCode";
import { RevealFileButton } from "./RevealFileButton";
import { FileReferenceButton, FileReferenceMenu } from "./FileReferenceMenu";
import "../tool-workbench.less";

export function SourcePreview({
  sessionId,
  selected,
  visible,
}: {
  sessionId?: string;
  selected?: SourceFile;
  visible: boolean;
}) {
  const source = useConversationSource();
  const [text, setText] = useState(""),
    [error, setError] = useState(""),
    [loading, setLoading] = useState(false);
  const [dark, setDark] = useState(document.documentElement.dataset.theme === "dark");
  const kind = previewKind(selected?.name || "");
  const attachmentId = selected?.id;
  const readAsset = useCallback(async () => {
    if (!attachmentId || !sessionId) throw Error(translate("来源不存在", "Source does not exist"));
    if (!source) await useHub.getState().save();
    return (source?.call || call)<{ data: string }>("read_chat_attachment", {
      sessionId,
      attachmentId,
    });
  }, [attachmentId, sessionId, source?.call]);
  const openImage = useCallback(async () => {
    if (!attachmentId || !sessionId) throw Error(translate("来源不存在", "Source does not exist"));
    return openChatImagePreview(sessionId, attachmentId);
  }, [attachmentId, sessionId]);
  const fileReference =
    selected && sessionId
      ? { cwd: "", path: selected.name, sessionId, attachmentId: selected.id, readAsset }
      : undefined;
  useEffect(() => {
    const update = () => setDark(document.documentElement.dataset.theme === "dark");
    window.addEventListener("lumo:theme-change", update);
    return () => window.removeEventListener("lumo:theme-change", update);
  }, []);
  useEffect(() => {
    let alive = true;
    setText("");
    setError("");
    setLoading(false);
    if (!selected || !["code", "markdown", "html"].includes(kind)) return;
    setLoading(true);
    void readAsset()
      .then((value) => {
        if (alive)
          setText(
            new TextDecoder("utf-8", { fatal: true }).decode(
              Uint8Array.from(atob(value.data), (c) => c.charCodeAt(0)),
            ),
          );
      })
      .catch((e) => alive && setError(errorText(e)))
      .finally(() => alive && setLoading(false));
    return () => {
      alive = false;
    };
  }, [readAsset, kind]);
  return (
    <div className="source-workbench source-preview">
      <section className="source-viewer" aria-label={translate("来源预览", "Source Preview")}>
        {selected ? (
          <>
            <header>
              <div className="source-heading">
                <strong title={selected.name}>{selected.name}</strong>
                <small>
                  {(selected.size / 1024).toFixed(1)} KB · {selected.mime}
                </small>
              </div>
              <div className="source-viewer-actions">
                {!source && <RevealFileButton sessionId={sessionId} attachmentId={selected.id} />}
                <FileReferenceButton target={fileReference} disabled={loading} />
              </div>
            </header>
            {error ? (
              <ErrorState
                error={error}
                title={translate("无法读取来源", "Source Workbench cannot read the source")}
              />
            ) : loading ? (
              <p className="tool-empty" role="status">
                {translate("正在读取来源…", "Source Workbench is reading the source…")}
              </p>
            ) : kind === "code" ? (
              <WorkspaceCode
                path={selected.name}
                value={text}
                dark={dark}
                fileReference={fileReference}
              />
            ) : (
              (kind !== "image" || visible) && (
                <FileReferenceMenu target={fileReference} key={selected.id}>
                  <ArtifactPreview
                    cwd=""
                    path={selected.name}
                    content={text}
                    readAsset={readAsset}
                    openImage={
                      !source && desktop && kind === "image" && !/\.svg$/i.test(selected.name)
                        ? openImage
                        : undefined
                    }
                    openImageInSystem={
                      sessionId && !source
                        ? () =>
                            openConversationImageInSystem(sessionId, {
                              kind: "attachment",
                              attachmentId: selected.id,
                            })
                        : undefined
                    }
                    imageSessionId={sessionId}
                    thumbnail={selected.preview}
                    fileReferenceEnabled={!!fileReference}
                  />
                </FileReferenceMenu>
              )
            )}
          </>
        ) : (
          <Empty
            image={<Files />}
            size="compact"
            title={translate("暂无图片或文件", "Source Workbench shows no images or files")}
            description={translate(
              "本会话使用的资料会显示在这里。",
              "The source workbench will display the materials used in this session.",
            )}
          />
        )}
      </section>
    </div>
  );
}
