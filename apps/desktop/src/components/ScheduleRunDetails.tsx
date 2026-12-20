import { PagedFilePreview } from "./PagedFilePreview";
import { Button, ErrorState, MessageFeedback } from "@lumo/ui";
import { useEffect, useRef, useState } from "react";
import { Copy, FileText } from "lucide-react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import type { ScheduledTask } from "../lib/types";
import { useHub } from "../lib/store";
import { call, desktop, errorText } from "../lib/bridge";
import { sessionBusy } from "../lib/sessions";
import { scheduledRunResult, scheduledRunState, scheduledRunMessages } from "../lib/schedules";
import { artifactPath, artifactUrlTransform, previewKind } from "../lib/file-preview";
import { ArtifactPreview } from "./ArtifactPreview";
import { WorkspaceCode } from "./WorkspaceCode";
import { ApprovalCard } from "./ApprovalCard";
import { ExecutionTrace } from "./ExecutionTrace";
import { RevealFileButton } from "./RevealFileButton";
import { Modal } from "./Modal";
import { openWorkspaceBrowser } from "../lib/browser-navigation";
import "./NotificationSettings.less";
import { computerReference } from "../lib/computer-identity";
import ComputerScheduleRunDetails from "./ComputerScheduleRunDetails";
import type { ComponentProps } from "react";

export default function ScheduleRunDetails(props: ComponentProps<typeof LocalScheduleRunDetails>) {
  return computerReference(props.task.id) ? (
    <ComputerScheduleRunDetails {...props} />
  ) : (
    <LocalScheduleRunDetails {...props} />
  );
}
function LocalScheduleRunDetails({
  task,
  run,
  onClose,
  initialPath = "",
}: {
  task: ScheduledTask;
  run: ScheduledTask["runs"][number];
  onClose: () => void;
  initialPath?: string;
}) {
  const s = useHub();
  const session = s.sessions.find((t) => t.id === run.sessionId);
  const state = scheduledRunState(run, session);
  const busy =
    !!session &&
    !(!state.dispatchState && ["completed", "error", "cancelled"].includes(state.status)) &&
    sessionBusy(session);
  const delivery = run.result || scheduledRunResult(session);
  const cwd =
    session?.directory || s.workspaces.find((w) => w.id === session?.workspaceId)?.path || "";
  const [preview, setPreview] = useState(initialPath);
  const kind = previewKind(preview);
  const previewSection = useRef<HTMLElement>(null);
  useEffect(() => {
    if (!preview) return;
    previewSection.current?.scrollIntoView({ block: "start" });
    previewSection.current?.focus({ preventScroll: true });
  }, [preview]);
  const [content, setContent] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [previewError, setPreviewError] = useState("");
  const [stopping, setStopping] = useState(false);
  const [discovered, setDiscovered] = useState<string[]>([]);
  const paths = JSON.stringify(delivery?.files.map((f) => f.path) || []);
  const messages = scheduledRunMessages(session);
  const finalReply = messages.filter((m) => m.role === "assistant").at(-1);
  useEffect(() => {
    let active = true;
    if (!desktop || !cwd || busy) return;
    void call<{ path: string }[]>("list_session_artifacts", {
      cwd,
      sessionId: run.sessionId,
      runId: finalReply?.runId || null,
      paths: JSON.parse(paths),
    })
      .then((files) => {
        if (active) setDiscovered(files.map((f) => f.path));
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [cwd, busy, run.sessionId, finalReply?.runId, paths]);
  const [paged, setPaged] = useState(false);
  useEffect(() => {
    let active = true;
    setPaged(false);
    setContent("");
    setPreviewError("");
    if (!preview || !["markdown", "code", "html"].includes(kind)) {
      setLoading(false);
      return;
    }
    setLoading(true);
    const read = async () => {
      const size = await call<number>("read_preview_size", { cwd, path: preview }).catch(() => 0);
      if (size > (kind === "html" ? 3.5 : 4) * 1024 * 1024) {
        if (active) setPaged(true);
        return "";
      }
      return call<string>("read_preview_file", { cwd, path: preview });
    };
    void read()
      .then((text) => {
        if (active) setContent(text);
      })
      .catch((e) => {
        if (active) setPreviewError(errorText(e));
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [cwd, preview, kind]);
  const files = [...new Set([...(delivery?.files.map((f) => f.path) || []), ...discovered])];
  const trace = messages
    .filter((m) => m.role === "assistant")
    .flatMap((m) => m.blocks.filter((b) => b.type !== "text"));
  return (
    <Modal title={`${task.name} · 执行详情`} onClose={onClose}>
      <div className="schedule-detail">
        <div className="schedule-detail-meta">
          <time>{new Date(run.started).toLocaleString("zh-CN")}</time>
          <span>
            {state.dispatchState === "unknown"
              ? "派发待核对"
              : state.dispatchState === "not-started"
                ? "未启动"
                : busy
                  ? state.status === "approval"
                    ? "等待批准"
                    : "后台执行中"
                  : state.status === "completed"
                    ? "已完成"
                    : state.status === "error"
                      ? "执行失败"
                      : state.status === "cancelled"
                        ? "已停止"
                        : "待执行"}
          </span>
        </div>
        {state.detail && <p className="schedule-muted">{state.detail}</p>}
        {run.notification && (
          <section className="notification-receipts" aria-label="通知发送状态">
            <h3>
              消息通知 ·{" "}
              {
                {
                  pending: "等待任务结束",
                  sending: "发送中",
                  sent: "已提交发送",
                  error: "发送失败或未确认",
                  unknown: "发送结果待核对",
                }[run.notification.state]
              }
            </h3>
            {run.notification.detail && <p className="schedule-muted">{run.notification.detail}</p>}
            {!!run.notification.receipts?.length && (
              <ul>
                {run.notification.receipts.map((receipt) => (
                  <li key={receipt.channelId}>
                    {receipt.name} ·{" "}
                    {receipt.status === "sent"
                      ? "已提交发送"
                      : receipt.status === "unknown"
                        ? "结果待核对"
                        : "发送失败"}
                    {receipt.detail && <p>{receipt.detail}</p>}
                  </li>
                ))}
              </ul>
            )}
          </section>
        )}
        {run.resolution && (
          <details className="schedule-run-evidence">
            <summary>核对依据</summary>
            <p>
              {run.resolution.source === "execution"
                ? "宿主持续任务"
                : run.resolution.source === "command"
                  ? "宿主命令回执"
                  : "宿主未接纳封存"}
              {" · "}
              {run.resolution.id}
              {" · "}
              {run.resolution.state}
              {run.resolution.revision !== undefined ? ` · 版本 ${run.resolution.revision}` : ""}
            </p>
          </details>
        )}
        {messages
          .filter((m) => m.approval)
          .map((m) => (
            <ApprovalCard key={m.id} message={m} />
          ))}
        <section aria-label="任务交付" className="schedule-delivery">
          <div className="schedule-delivery-heading">
            <h3>交付内容</h3>
            {delivery?.text && (
              <Button
                className="text-button"
                onClick={() =>
                  void navigator.clipboard
                    .writeText(delivery.text)
                    .then(() => s.notify("交付内容已复制"))
                    .catch((e) => setError(errorText(e)))
                }
              >
                <Copy size={13} />
                复制
              </Button>
            )}
          </div>
          {delivery?.text ? (
            <div className="markdown">
              <ReactMarkdown
                remarkPlugins={[remarkGfm]}
                urlTransform={artifactUrlTransform}
                components={{
                  a: ({ href, children }) => {
                    const path = artifactPath(href || "");
                    return path ? (
                      <a
                        href={href}
                        onClick={(e) => {
                          e.preventDefault();
                          setPreview(path);
                        }}
                      >
                        {children}
                      </a>
                    ) : (
                      <a
                        href={href}
                        target="_blank"
                        rel="noreferrer"
                        onClick={
                          /^https?:\/\//i.test(href || "")
                            ? (event) => {
                                event.preventDefault();
                                openWorkspaceBrowser(href!, undefined, s.activeSession);
                                onClose();
                              }
                            : undefined
                        }
                      >
                        {children}
                      </a>
                    );
                  },
                }}
              >
                {delivery.text}
              </ReactMarkdown>
            </div>
          ) : (
            <p className="schedule-muted">
              {busy ? "Agent 正在后台执行，输出会在此持续更新。" : "本次执行没有文本交付。"}
            </p>
          )}
        </section>
        {files.length > 0 && (
          <section className="schedule-delivery-file-list" aria-label="交付文件">
            <h3>交付文件 · {files.length}</h3>
            {files.map((path) => (
              <div key={path}>
                <Button
                  className="secondary"
                  aria-pressed={preview === path}
                  title={path}
                  onClick={() => setPreview(path)}
                >
                  <FileText size={15} />
                  <span>{path.split(/[\\/]/).at(-1)}</span>
                </Button>
                <RevealFileButton cwd={cwd} path={path} />
              </div>
            ))}
          </section>
        )}
        {preview && (
          <section
            ref={previewSection}
            tabIndex={-1}
            className="schedule-artifact-preview"
            aria-label="交付文件预览"
          >
            <div className="schedule-delivery-heading">
              <h3>{preview.split(/[\\/]/).at(-1)}</h3>
              <Button className="text-button" onClick={() => setPreview("")}>
                收起预览
              </Button>
            </div>
            {loading ? (
              <p role="status">正在读取文件…</p>
            ) : previewError ? (
              <ErrorState error={previewError} title="无法打开文件" />
            ) : paged ? (
              <PagedFilePreview key={preview} cwd={cwd} path={preview} />
            ) : kind === "code" ? (
              <WorkspaceCode
                path={preview}
                value={content}
                dark={document.documentElement.dataset.theme === "dark"}
              />
            ) : (
              <ArtifactPreview cwd={cwd} path={preview} content={content} />
            )}
          </section>
        )}
        {trace.length > 0 && finalReply && (
          <ExecutionTrace
            blocks={trace}
            message={finalReply}
            active={busy}
            sessionId={run.sessionId}
          />
        )}
        {error && <MessageFeedback>{error}</MessageFeedback>}
      </div>
      <div className="modal-actions">
        {busy && (
          <Button
            loading={stopping}
            className="secondary"
            disabled={stopping}
            onClick={() => {
              setStopping(true);
              void s
                .stop(run.sessionId)
                .catch((e) => setError(errorText(e)))
                .finally(() => setStopping(false));
            }}
          >
            停止执行
          </Button>
        )}
        <Button className="primary" onClick={onClose}>
          关闭
        </Button>
      </div>
    </Modal>
  );
}
