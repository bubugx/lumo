import { t as translate } from "../lib/i18n";
import { Button as UiButton } from "@lumo/ui";
import { useEffect, useState } from "react";
import { Download, Loader2, SearchCheck } from "lucide-react";
import { call, desktop, errorText } from "../lib/bridge";
import type { Resource } from "../lib/types";
type Status = {
  state: string;
  model: string;
  downloaded: number;
  total: number;
  message: string;
  chunks?: number;
  indexed?: number;
};

export function KnowledgeRetrieval({ resources }: { resources: Resource[] }) {
  const [status, setStatus] = useState<Status>();
  const [preparing, setPreparing] = useState(false);
  const [error, setError] = useState("");
  const stamp = resources.map((r) => `${r.id}:${r.content.length}`).join("|");
  useEffect(() => {
    if (!desktop) return;
    let alive = true;
    const refresh = () =>
      void call<Status>("knowledge_embedding_status")
        .then((value) => {
          if (alive) setStatus(value);
        })
        .catch((error) => {
          if (alive) setError(errorText(error));
        });
    refresh();
    const timer = window.setInterval(refresh, preparing ? 1000 : 6000);
    return () => {
      alive = false;
      clearInterval(timer);
    };
  }, [preparing, stamp]);
  const ready = status?.state === "ready";
  const active = preparing || ["downloading", "indexing"].includes(status?.state || "");
  return (
    <section
      className="knowledge-retrieval"
      aria-label={translate("本地混合检索", "Local Mixed Search")}
    >
      {active ? <Loader2 size={17} className="spin" /> : <SearchCheck size={17} />}
      <div>
        <strong>
          {ready
            ? translate("混合检索", "Mixed Search")
            : translate("本地语义检索", "Local syntax search")}
        </strong>
        <p role="status">
          {error ||
            (active
              ? status?.message || translate("准备本地模型…", "Prepare local models...")
              : ready
                ? translate(
                    "全文 + 语义 · 已索引 {0} 个片段",
                    "Full text + semantic. Indexed {0} clips",
                    status?.indexed || 0,
                  )
                : status?.message ||
                  translate(
                    "准备开源模型后，在本机进行全文与语义混合检索。",
                    "When open-source models are prepared, the full text and semantic combinations will be performed on this machine.",
                  ))}
        </p>
        {!ready && !active && !error && status?.state !== "error" && (
          <small>
            {translate(
              "首次下载约 465 MiB，之后可离线使用；文档不上传，未准备时使用全文检索。",
              "The first download is about 465 MiB, which can then be used offline; the document is not available and full-text searches are used when not prepared.",
            )}
          </small>
        )}
        {status?.state === "downloading" && (
          <progress
            aria-label={translate("本地模型下载进度", "Local model download progress")}
            value={status.downloaded}
            max={status.total}
          />
        )}
      </div>
      {(!ready || (status?.indexed || 0) < (status?.chunks || 0)) && (
        <UiButton
          className="secondary"
          disabled={active || !desktop}
          onClick={() => {
            setPreparing(true);
            setError("");
            void call<Status>("prepare_knowledge_embeddings", {
              paths: resources.map((r) => r.path),
            })
              .then(setStatus)
              .catch((error) => setError(errorText(error)))
              .finally(() => setPreparing(false));
          }}
        >
          {active ? (
            translate("准备中…", "Ready...")
          ) : ready ? (
            translate("补建索引", "Complementary Index")
          ) : (
            <>
              <Download size={14} />
              {status?.state === "error"
                ? translate("重试", "Try again")
                : translate("准备模型", "Prepare the model.")}
            </>
          )}
        </UiButton>
      )}
    </section>
  );
}
