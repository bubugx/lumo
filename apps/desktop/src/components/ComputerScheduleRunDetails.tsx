import { useEffect, useState } from "react";
import { Button, MessageFeedback } from "@lumo/ui";
import { FileText } from "lucide-react";
import type { ScheduledTask } from "../lib/types";
import { computerReference } from "../lib/computer-identity";
import { computerName, computerRequest, openComputerSession } from "../lib/computer-workspace";
import { refreshComputerConversation } from "../lib/computer-conversation";
import { errorText } from "../lib/bridge";
import { Modal } from "./Modal";
import { ComputerConversation, useComputerConnection } from "./ComputerConversation";
import { ComputerArtifactPreview, type ComputerArtifact } from "./ComputerArtifactPreview";
import { MessageMarkdown } from "./MessageMarkdown";

type Result = {
  text: string;
  nextOffset: number | null;
  files: { path: string; name: string; extension: string }[];
  status: string;
  detail?: string;
  dispatchState?: string;
};
export default function ComputerScheduleRunDetails({
  task,
  run,
  onClose,
}: {
  task: ScheduledTask;
  run: ScheduledTask["runs"][number];
  onClose: () => void;
}) {
  const reference = computerReference(task.id)!;
  const sessionReference = computerReference(run.sessionId)!;
  const runReference = computerReference(run.id)!;
  const connection = useComputerConnection(reference.deviceId);
  const [result, setResult] = useState<Result>();
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const [tab, setTab] = useState(
    ["thinking", "approval"].includes(run.status) ? "session" : "result",
  );
  const [artifact, setArtifact] = useState<ComputerArtifact>();
  const online = connection?.status === "connected";
  const read = async (offset = 0) => {
    if (loading) return;
    setLoading(true);
    setError("");
    try {
      const page = await computerRequest<Result>(reference.deviceId, "schedule_result", {
        id: reference.id,
        runId: runReference.id,
        offset,
      });
      setResult((previous) => ({
        ...page,
        text: offset && previous ? previous.text + page.text : page.text,
      }));
    } catch (error) {
      setError(errorText(error));
    } finally {
      setLoading(false);
    }
  };
  useEffect(() => {
    if (online) {
      void read();
      void refreshComputerConversation(reference.deviceId, sessionReference.id).catch(() => {});
    }
  }, [reference.deviceId, sessionReference.id, runReference.id, online]);
  return (
    <Modal
      title={`${task.name} · 执行详情`}
      className="computer-schedule-run-modal"
      onClose={onClose}
    >
      <div className="schedule-detail-meta">
        <time>{new Date(run.started).toLocaleString("zh-CN")}</time>
        <span>{computerName(reference.deviceId)}</span>
        <span>
          {run.status === "approval"
            ? "等待批准"
            : run.status === "thinking"
              ? "执行中"
              : run.status === "completed"
                ? "已完成"
                : run.detail}
        </span>
      </div>
      <div className="inbox-detail-tabs" role="group" aria-label="执行详情内容">
        <Button className={tab === "result" ? "active" : ""} onClick={() => setTab("result")}>
          交付结果
        </Button>
        <Button className={tab === "session" ? "active" : ""} onClick={() => setTab("session")}>
          执行会话
        </Button>
      </div>
      {tab === "result" && (
        <div className="schedule-detail">
          {error && <MessageFeedback>{error}</MessageFeedback>}
          {loading && <p role="status">正在读取执行电脑上的结果…</p>}
          {result?.detail && <p className="schedule-muted">{result.detail}</p>}
          {result?.text && <MessageMarkdown text={result.text} remote />}
          {!result?.text && !loading && (
            <p className="schedule-muted">暂无交付文字，可查看原执行会话。</p>
          )}
          {result?.nextOffset !== null && result?.nextOffset !== undefined && (
            <Button
              className="secondary"
              disabled={!online || loading}
              onClick={() => void read(result.nextOffset!)}
            >
              继续读取结果
            </Button>
          )}
          {result?.files.map((file) => (
            <Button
              className="secondary"
              key={file.path}
              onClick={() => {
                const session = connection?.snapshot.sessions.find(
                  (session) => session.id === sessionReference.id,
                );
                const message = session?.messages.find(
                  (message) =>
                    message.artifacts?.some((artifact) => artifact.path === file.path) ||
                    message.fileChanges?.some((change) => change.path === file.path),
                );
                if (message) setArtifact({ ...file, messageId: message.id, type: "artifact" });
                else
                  setError("文件保存在执行电脑，原消息尚未取回。可打开原会话读取更早记录后查看。");
              }}
            >
              <FileText size={14} />
              {file.name}
            </Button>
          ))}
        </div>
      )}
      {tab === "session" && (
        <div className="computer-schedule-conversation">
          <ComputerConversation
            key={run.sessionId}
            target={{ deviceId: reference.deviceId, sessionId: sessionReference.id }}
            embedded
          />
        </div>
      )}
      <div className="modal-actions">
        <Button
          className="secondary"
          onClick={() => {
            onClose();
            openComputerSession(reference.deviceId, sessionReference.id);
          }}
        >
          打开原会话
        </Button>
        <Button className="primary" onClick={onClose}>
          关闭
        </Button>
      </div>
      {artifact && (
        <ComputerArtifactPreview
          deviceId={reference.deviceId}
          sessionId={sessionReference.id}
          artifact={artifact}
          onClose={() => setArtifact(undefined)}
        />
      )}
    </Modal>
  );
}
