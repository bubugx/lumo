import { useConversationSource } from "../lib/conversation-source";
import { useEffect, useState } from "react";
import { ErrorState, Button } from "@lumo/ui";
import { call, errorText } from "../lib/bridge";

type Page = { data: string; nextOffset: number | null; bytes: number; revision?: string };

export function PagedFilePreview({
  cwd,
  path,
  artifactMessageId,
}: {
  cwd: string;
  path: string;
  artifactMessageId?: string;
}) {
  const source = useConversationSource();
  const invoke = source?.call || call;
  const [offsets, setOffsets] = useState([0]);
  const offset = offsets.at(-1) ?? 0;
  const [page, setPage] = useState<Page>();
  const [error, setError] = useState("");
  useEffect(() => {
    let active = true;
    setError("");
    setPage(undefined);
    void invoke<Page>("read_preview_page", {
      cwd,
      path,
      offset,
      workspaceOnly: false,
      text: true,
      artifactMessageId,
    })
      .then((result) => {
        if (active) setPage(result);
      })
      .catch((reason) => {
        if (active) setError(errorText(reason));
      });
    return () => {
      active = false;
    };
  }, [cwd, path, offset, artifactMessageId]);
  return (
    <section className="paged-file-preview" aria-label="大文件分段预览">
      <header>
        <span>
          {page
            ? `第 ${offsets.length} 段 · ${(offset / 1048576).toFixed(2)} / ${(page.bytes / 1048576).toFixed(2)} MiB`
            : "正在读取文件…"}
        </span>
        <Button
          disabled={offsets.length < 2}
          onClick={() => setOffsets((items) => items.slice(0, -1))}
        >
          上一段
        </Button>
        <Button
          disabled={page?.nextOffset == null}
          onClick={() => setOffsets((items) => [...items, page!.nextOffset!])}
        >
          下一段
        </Button>
      </header>
      {error ? (
        <ErrorState error={error} title="无法读取文件片段" />
      ) : (
        <pre key={offset} data-selectable="true">
          {page?.data}
        </pre>
      )}
    </section>
  );
}
