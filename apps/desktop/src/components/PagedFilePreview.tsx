import { t as translate } from "../lib/i18n";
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
    <section
      className="paged-file-preview"
      aria-label={translate("大文件分段预览", "Large file fragment preview")}
    >
      <header>
        <span>
          {page
            ? translate(
                "第 {0} 段 · {1} / {2} MiB",
                "PagedFilePreview {0} segment · {1} / {2} MiB",
                offsets.length,
                (offset / 1048576).toFixed(2),
                (page.bytes / 1048576).toFixed(2),
              )
            : translate("正在读取文件…", "Paged File Preview · Reading File…")}
        </span>
        <Button
          disabled={offsets.length < 2}
          onClick={() => setOffsets((items) => items.slice(0, -1))}
        >
          {translate("上一段", "Previous paragraph")}
        </Button>
        <Button
          disabled={page?.nextOffset == null}
          onClick={() => setOffsets((items) => [...items, page!.nextOffset!])}
        >
          {translate("下一段", "Next paragraph")}
        </Button>
      </header>
      {error ? (
        <ErrorState
          error={error}
          title={translate("无法读取文件片段", "Unable to read file fragment")}
        />
      ) : (
        <pre key={offset} data-selectable="true">
          {page?.data}
        </pre>
      )}
    </section>
  );
}
