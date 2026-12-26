import { t as translate, useLocale } from "../lib/i18n";
import { settingsMessage } from "../lib/settings-messages";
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
  const locale = useLocale();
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
    <Modal
      title={translate("{0} · 执行详情", "{0} Implementation Details", task.name)}
      onClose={onClose}
    >
      <div className="schedule-detail">
        <div className="schedule-detail-meta">
          <time>{new Date(run.started).toLocaleString(locale)}</time>
          <span>
            {state.dispatchState === "unknown"
              ? translate("派发待核对", "Dispatch for review")
              : state.dispatchState === "not-started"
                ? translate("未启动", "Not started")
                : busy
                  ? state.status === "approval"
                    ? translate("等待批准", "Pending approval")
                    : translate("后台执行中", "Backstage execution in progress")
                  : state.status === "completed"
                    ? translate("已完成", "Done")
                    : state.status === "error"
                      ? translate("执行失败", "Run failed")
                      : state.status === "cancelled"
                        ? translate("已停止", "Stopped")
                        : translate("待执行", "Ready to run")}
          </span>
        </div>
        {state.detail && <p className="schedule-muted">{settingsMessage(state.detail)}</p>}
        {run.notification && (
          <section
            className="notification-receipts"
            aria-label={translate("通知发送状态", "Notification delivery")}
          >
            <h3>
              {translate("消息通知 ·", "Message notification ·")}{" "}
              {
                {
                  pending: translate("等待任务结束", "Waiting for the task to finish"),
                  sending: translate("发送中", "Sending"),
                  sent: translate("已提交发送", "Sent"),
                  error: translate("发送失败或未确认", "Failed or unconfirmed"),
                  unknown: translate("发送结果待核对", "Delivery needs verification"),
                }[run.notification.state]
              }
            </h3>
            {run.notification.detail && (
              <p className="schedule-muted">{settingsMessage(run.notification.detail)}</p>
            )}
            {!!run.notification.receipts?.length && (
              <ul>
                {run.notification.receipts.map((receipt) => (
                  <li key={receipt.channelId}>
                    {receipt.channelId === "system"
                      ? translate("系统通知", "System notification")
                      : receipt.name === "渠道已删除" &&
                          receipt.detail === "通知渠道已删除，请重新绑定"
                        ? translate("渠道已删除", "Deleted channel")
                        : receipt.name}{" "}
                    ·{" "}
                    {receipt.status === "sent"
                      ? translate("已提交发送", "Sent")
                      : receipt.status === "unknown"
                        ? translate("结果待核对", "Delivery unconfirmed")
                        : translate("发送失败", "Delivery failed")}
                    {receipt.detail && <p>{settingsMessage(receipt.detail)}</p>}
                  </li>
                ))}
              </ul>
            )}
          </section>
        )}
        {run.resolution && (
          <details className="schedule-run-evidence">
            <summary>{translate("核对依据", "Check the basis")}</summary>
            <p>
              {run.resolution.source === "execution"
                ? translate("宿主持续任务", "Hosts' ongoing assignment")
                : run.resolution.source === "command"
                  ? translate("宿主命令回执", "The host's orders are returned.")
                  : translate("宿主未接纳封存", "Host not accepted sealed")}
              {" · "}
              {run.resolution.id}
              {" · "}
              {run.resolution.state}
              {run.resolution.revision !== undefined
                ? translate(" · 版本 {0}", " • Version {0}", run.resolution.revision)
                : ""}
            </p>
          </details>
        )}
        {messages
          .filter((m) => m.approval)
          .map((m) => (
            <ApprovalCard key={m.id} message={m} />
          ))}
        <section aria-label={translate("任务交付", "Task delivery")} className="schedule-delivery">
          <div className="schedule-delivery-heading">
            <h3>{translate("交付内容", "Delivery content")}</h3>
            {delivery?.text && (
              <Button
                className="text-button"
                onClick={() =>
                  void navigator.clipboard
                    .writeText(delivery.text)
                    .then(() => s.notify(translate("交付内容已复制", "Delivery copied")))
                    .catch((e) => setError(errorText(e)))
                }
              >
                <Copy size={13} />
                {translate("复制", "Copy")}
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
              {busy
                ? translate(
                    "Agent 正在后台执行，输出会在此持续更新。",
                    "The Agent is running in the background, and output will be updated continuously here.",
                  )
                : translate(
                    "本次执行没有文本交付。",
                    "There is no text delivery for this implementation.",
                  )}
            </p>
          )}
        </section>
        {files.length > 0 && (
          <section
            className="schedule-delivery-file-list"
            aria-label={translate("交付文件", "Delivery content")}
          >
            <h3>
              {translate("交付文件 · ", "Delivery documents. ")}
              {files.length}
            </h3>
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
            aria-label={translate("交付文件预览", "Delivery File Preview")}
          >
            <div className="schedule-delivery-heading">
              <h3>{preview.split(/[\\/]/).at(-1)}</h3>
              <Button className="text-button" onClick={() => setPreview("")}>
                {translate("收起预览", "Close Preview")}
              </Button>
            </div>
            {loading ? (
              <p role="status">{translate("正在读取文件…", "Reading file...")}</p>
            ) : previewError ? (
              <ErrorState
                error={previewError}
                title={translate("无法打开文件", "Could not open file")}
              />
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
            {translate("停止执行", "Stop execution")}
          </Button>
        )}
        <Button className="primary" onClick={onClose}>
          {translate("关闭", "Close")}
        </Button>
      </div>
    </Modal>
  );
}
