import { ErrorState, Empty } from "@lumo/ui";
import { Button as UiButton, SearchInput } from "@lumo/ui";
import { useCallback, useEffect, useMemo, useState } from "react";
import { File, Files, Image, Search } from "lucide-react";
import { useHub } from "../lib/store";
import { call, desktop, errorText } from "../lib/bridge";
import { executionOverview } from "../lib/execution-overview";
import {
  openChatImagePreview,
  openConversationImageInSystem,
  previewKind,
} from "../lib/file-preview";
import type { ToolTab } from "../lib/tool-dock";
import { useToolDock } from "../lib/tool-dock";
import { ArtifactPreview } from "./ArtifactPreview";
import { WorkspaceCode } from "./WorkspaceCode";
import { RevealFileButton } from "./RevealFileButton";
import { FileReferenceButton, FileReferenceMenu } from "./FileReferenceMenu";
import "../tool-workbench.less";

export function SourceWorkbench({ tab, visible }: { tab: ToolTab; visible: boolean }) {
  const session = useHub((s) => s.sessions.find((t) => t.id === tab.sessionId));
  const sources = useMemo(() => executionOverview(session).sources, [session?.messages]);
  const [search, setSearch] = useState("");
  const selected = sources.find((s) => s.id === tab.attachmentId) || sources[0];
  const [text, setText] = useState(""),
    [error, setError] = useState(""),
    [loading, setLoading] = useState(false);
  const [dark, setDark] = useState(document.documentElement.dataset.theme === "dark");
  const kind = previewKind(selected?.name || "");
  const attachmentId = selected?.id;
  const sessionId = session?.id;
  const filtered = sources.filter((source) =>
    source.name.toLocaleLowerCase().includes(search.toLocaleLowerCase()),
  );
  const readAsset = useCallback(async () => {
    if (!attachmentId || !sessionId) throw Error("来源不存在");
    await useHub.getState().save();
    return call<{ data: string }>("read_chat_attachment", {
      sessionId,
      attachmentId,
    });
  }, [attachmentId, sessionId]);
  const openImage = useCallback(async () => {
    if (!attachmentId || !sessionId) throw Error("来源不存在");
    return openChatImagePreview(sessionId, attachmentId);
  }, [attachmentId, sessionId]);
  const fileReference =
    selected && session
      ? { cwd: "", path: selected.name, sessionId: session.id, readAsset }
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
    <div className="source-workbench">
      <section className="source-viewer" aria-label="来源预览">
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
                <RevealFileButton sessionId={session?.id} attachmentId={selected.id} />
                <FileReferenceButton target={fileReference} disabled={loading} />
              </div>
            </header>
            {error ? (
              <ErrorState error={error} title="无法读取来源" />
            ) : loading ? (
              <p className="tool-empty" role="status">
                正在读取来源…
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
                      desktop && kind === "image" && !/\.svg$/i.test(selected.name)
                        ? openImage
                        : undefined
                    }
                    openImageInSystem={
                      sessionId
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
            title="暂无图片或文件"
            description="本会话使用的资料会显示在这里。"
          />
        )}
      </section>
      <aside aria-label="来源列表">
        <header className="source-list-heading">
          <strong>资料来源</strong>
          <span>{sources.length}</span>
        </header>
        <SearchInput
          className="source-search"
          aria-label="搜索来源"
          placeholder="搜索来源"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
        />
        <div className="source-list">
          {filtered.map((source) => (
            <UiButton
              key={source.id}
              aria-pressed={selected?.id === source.id}
              onClick={() => useToolDock.getState().patch(tab.id, { attachmentId: source.id })}
              title={source.name}
            >
              {source.preview ? (
                <img src={source.preview} alt="" />
              ) : source.mime.startsWith("image/") ? (
                <Image size={18} />
              ) : (
                <File size={18} />
              )}
              <span className="source-item-copy">
                <strong>{source.name}</strong>
                <small>{(source.size / 1024).toFixed(1)} KB</small>
              </span>
            </UiButton>
          ))}
          {!filtered.length && search && (
            <Empty
              image={<Search />}
              size="compact"
              title="没有匹配的来源"
              description="试试其他文件名。"
            />
          )}
        </div>
      </aside>
    </div>
  );
}
