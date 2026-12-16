import { useEffect, useState } from "react";
import { Button, Empty, MessageFeedback } from "@lumo/ui";
import { Check, Clock3, FileText, MessageSquare, Plus, Unlink } from "lucide-react";
import type { TaskInboxItem } from "@lumo/protocol/task-inbox";
import { taskInboxStage } from "@lumo/protocol/task-inbox";
import { computerObjectId, computerReference } from "../lib/computer-identity";
import {
  computerName,
  computerRequest,
  openComputerSession,
  useComputerWorkspace,
} from "../lib/computer-workspace";
import { computerTaskClient } from "../lib/computer-tasks";
import { refreshComputerConversation } from "../lib/computer-conversation";
import type { DeliverySnapshot, SessionDelivery } from "../lib/session-deliveries";
import { errorText } from "../lib/bridge";
import { useComputerConnection } from "./ComputerConversation";
import { ComputerArtifactPreview, type ComputerArtifact } from "./ComputerArtifactPreview";
import { MessageMarkdown } from "./MessageMarkdown";
import { Select } from "./Select";

export function ComputerTaskReview({
  item,
  busy,
  reworkUnavailable = "",
  onAccept,
  onRework,
  onSession,
}: {
  item: TaskInboxItem;
  busy: boolean;
  reworkUnavailable?: string;
  onAccept: () => void;
  onRework: () => void;
  onSession: () => void;
}) {
  const reference = computerReference(item.id)!;
  const sessionReference = computerReference(item.sessionId);
  const connection = useComputerConnection(reference.deviceId);
  const online = connection?.status === "connected";
  const session = connection?.snapshot.sessions.find(
    (session) => session.id === sessionReference?.id,
  );
  const [artifact, setArtifact] = useState<ComputerArtifact>();
  const [error, setError] = useState("");
  useEffect(() => {
    if (online && sessionReference)
      void refreshComputerConversation(reference.deviceId, sessionReference.id).catch((error) =>
        setError(errorText(error)),
      );
  }, [online, reference.deviceId, sessionReference?.id, item.runId]);
  const messages =
    session?.messages.filter(
      (message) => message.role === "assistant" && (!item.runId || message.runId === item.runId),
    ) || [];
  const latest = [...messages]
    .reverse()
    .find(
      (message) =>
        message.text || message.blocks?.some((block) => block.type === "text" && block.text),
    );
  const text =
    latest?.blocks
      ?.filter((block) => block.type === "text")
      .map((block) => block.text)
      .join("\n\n") || latest?.text;
  const stage = taskInboxStage(item);
  const ready = stage === "review" || stage === "done";
  return (
    <div className="inbox-review-content">
      {!ready ? (
        <Empty
          size="compact"
          image={<FileText />}
          title="交付尚未生成"
          description="执行结束后，结果与产出会显示在这里。"
        />
      ) : (
        <>
          <div className="inbox-review-status">
            {stage === "done" ? <Check size={15} /> : <Clock3 size={15} />}
            <span>{stage === "done" ? "交付已通过审核" : "本轮执行已结束，等待你审核"}</span>
          </div>
          <section>
            <h3>{item.recordedStage ? "登记的交付" : "结果摘要"}</h3>
            {item.recordedStage ? (
              <p className="inbox-readonly">{item.recordedEvidence}</p>
            ) : text ? (
              <MessageMarkdown text={text} remote />
            ) : (
              <p className="inbox-muted">可查看执行会话与执行电脑上的交付文件。</p>
            )}
          </section>
          {messages.flatMap((message) =>
            (message.artifacts || []).map((file) => (
              <Button
                className="session-delivery-card"
                key={`${message.id}:${file.path}`}
                onClick={() => setArtifact({ ...file, type: "artifact", messageId: message.id })}
              >
                <FileText size={18} />
                <span>
                  <strong>{file.name}</strong>
                  <small>{computerName(reference.deviceId)} · 会话成果</small>
                </span>
              </Button>
            )),
          )}
          {messages.flatMap((message) =>
            (message.fileChanges || []).map((file) => (
              <Button
                className="plain"
                key={`${message.id}:diff:${file.path}`}
                onClick={() =>
                  setArtifact({
                    ...file,
                    name: file.path.split("/").at(-1) || file.path,
                    type: "change",
                    messageId: message.id,
                  })
                }
              >
                查看差异：{file.path}
              </Button>
            )),
          )}
        </>
      )}
      {error && <MessageFeedback>{error}</MessageFeedback>}
      {!!item.reviews?.length && (
        <section className="inbox-review-history">
          <h3>审核记录</h3>
          {item.reviews.map((review) => (
            <article key={review.id}>
              <div>
                <strong>
                  {review.verdict === "accept"
                    ? "通过审核"
                    : review.verdict === "rework"
                      ? "要求修改"
                      : "登记交付"}
                </strong>
                <time>{new Date(review.at).toLocaleString("zh-CN")}</time>
              </div>
              <p>{review.note || "交付已确认。"}</p>
            </article>
          ))}
        </section>
      )}
      <footer className="inbox-review-actions">
        {item.sessionId && (
          <Button className="secondary" onClick={onSession}>
            <MessageSquare size={14} />
            查看执行会话
          </Button>
        )}
        {stage === "review" && (
          <>
            <Button
              className="secondary"
              disabled={busy || !online || !!reworkUnavailable}
              onClick={onRework}
            >
              提出修改
            </Button>
            <Button className="primary" disabled={busy || !online} onClick={onAccept}>
              <Check size={14} />
              通过审核
            </Button>
          </>
        )}
      </footer>
      {reworkUnavailable && stage === "review" && (
        <p className="inbox-muted" role="status">
          {reworkUnavailable}
        </p>
      )}
      {artifact && sessionReference && (
        <ComputerArtifactPreview
          deviceId={reference.deviceId}
          sessionId={sessionReference.id}
          artifact={artifact}
          onClose={() => setArtifact(undefined)}
        />
      )}
    </div>
  );
}

type Resource = SessionDelivery & { sessionId: string; unavailable?: boolean };
export function ComputerTaskResources({
  item,
  disabled,
  onChange,
}: {
  item: TaskInboxItem;
  disabled: boolean;
  onChange: (item: TaskInboxItem) => void;
}) {
  const { deviceId, id } = computerReference(item.id)!;
  const connection = useComputerConnection(deviceId);
  const indexedSessions = useComputerWorkspace((state) => state.indexes[deviceId]?.items);
  const sessions = indexedSessions || [];
  const [resources, setResources] = useState<Resource[]>();
  const [available, setAvailable] = useState<DeliverySnapshot>();
  const [source, setSource] = useState(
    computerReference(item.sessionId || item.source.sessionId)?.id || "",
  );
  const [picker, setPicker] = useState(false);
  const [error, setError] = useState("");
  const [pending, setPending] = useState(false);
  const [revision, setRevision] = useState(0);
  const online = connection?.status === "connected";
  useEffect(() => {
    let active = true;
    if (!online) return;
    void computerRequest<{ resources: Resource[] }>(deviceId, "task_inbox_resources", { id }).then(
      (value) => {
        if (active) {
          setResources(value.resources);
          setError("");
        }
      },
      (error) => {
        if (active) setError(errorText(error));
      },
    );
    return () => {
      active = false;
    };
  }, [deviceId, id, item.revision, online, revision]);
  useEffect(() => {
    let active = true;
    if (!picker || !source || !online) return;
    setAvailable(undefined);
    void computerRequest<DeliverySnapshot>(deviceId, "session_deliveries", {
      sessionId: source,
    }).then(
      (value) => {
        if (active) setAvailable(value);
      },
      (error) => {
        if (active) setError(errorText(error));
      },
    );
    return () => {
      active = false;
    };
  }, [deviceId, source, picker, online]);
  const update = async (resource: Pick<Resource, "sessionId" | "key">, remove = false) => {
    if (pending) return;
    setPending(true);
    setError("");
    try {
      onChange(
        await computerTaskClient(deviceId).resource(
          item,
          { ...resource, sessionId: computerObjectId(deviceId, resource.sessionId) },
          remove,
        ),
      );
    } catch (error) {
      setError(errorText(error));
    } finally {
      setPending(false);
    }
  };
  return (
    <section className="task-resources" aria-label="任务关联资源">
      <header>
        <h3>关联资源{item.resources?.length ? ` · ${item.resources.length}` : ""}</h3>
        <div>
          <Button
            className="secondary"
            disabled={!online || pending}
            onClick={() => setRevision((value) => value + 1)}
          >
            刷新
          </Button>
          <Button
            className="secondary"
            disabled={disabled || !online || pending}
            onClick={() => setPicker((value) => !value)}
          >
            <Plus size={14} />
            挂载资源
          </Button>
        </div>
      </header>
      <p className="task-connection-hint">
        资源保存在 {computerName(deviceId)}
        ，可打开来源会话继续处理。通过任务开始执行或提出修改时，关联资源会提供给执行器。
      </p>
      {error && <MessageFeedback>{error}</MessageFeedback>}
      {!online && <p className="inbox-muted">执行电脑暂时无法连接，连接后可读取最新资源。</p>}
      <div className="task-resource-list">
        {(
          resources ||
          item.resources?.map((resource) => ({
            ...resource,
            sessionId: computerReference(resource.sessionId)?.id || resource.sessionId,
            association: "session" as const,
          }))
        )?.map((resource) => (
          <div className="task-resource-row" key={resource.key}>
            <Button
              className="session-delivery-card"
              onClick={() => openComputerSession(deviceId, resource.sessionId)}
            >
              <FileText size={18} />
              <span>
                <strong>{resource.title}</strong>
                <small>{resource.pluginName} · 打开来源会话</small>
              </span>
            </Button>
            <Button
              className="icon-button"
              aria-label={`移除关联：${resource.title}`}
              disabled={disabled || !online || pending}
              onClick={() => void update(resource, true)}
            >
              <Unlink size={15} />
            </Button>
          </div>
        ))}
      </div>
      {picker && (
        <>
          <Select
            label="来源会话"
            value={source}
            onValueChange={setSource}
            options={sessions
              .filter((session) => !session.archivedAt)
              .map((session) => ({ value: session.id, label: session.name }))}
          />
          {available?.resources.map((resource) => (
            <div className="task-resource-row" key={resource.key}>
              <span>
                {resource.title} · {resource.pluginName}
              </span>
              <Button
                className="secondary"
                disabled={
                  disabled || pending || item.resources?.some((item) => item.key === resource.key)
                }
                onClick={() => void update({ ...resource, sessionId: source })}
              >
                挂载资源
              </Button>
            </div>
          ))}
        </>
      )}
      {resources?.length === 0 && !picker && (
        <Empty
          size="compact"
          title="把工作资料放到任务里"
          description="从执行电脑的来源会话选择已有资源。"
        />
      )}
    </section>
  );
}
