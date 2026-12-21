import { useEffect, useState } from "react";
import { Button, Empty, MessageFeedback } from "@lumo/ui";
import { FileText, Plus, Unlink } from "lucide-react";
import type { TaskInboxItem } from "@lumo/protocol/task-inbox";
import { computerObjectId, computerReference } from "../lib/computer-identity";
import {
  computerName,
  computerRequest,
  openComputerSession,
  useComputerWorkspace,
} from "../lib/computer-workspace";
import { computerTaskClient } from "../lib/computer-tasks";
import type { DeliverySnapshot, SessionDelivery } from "../lib/session-deliveries";
import { errorText } from "../lib/bridge";
import { useComputerConnection } from "./ComputerConversation";
import { Select } from "./Select";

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
  const candidates = (indexedSessions || []).filter(
    (session) => !session.archivedAt && !session.scheduleId,
  );
  const [resources, setResources] = useState<Resource[]>();
  const [deliveries, setDeliveries] = useState<{ sessionId: string; snapshot: DeliverySnapshot }>();
  const [selectedSource, setSource] = useState<string>();
  const [picker, setPicker] = useState(false);
  const [error, setError] = useState("");
  const [pending, setPending] = useState(false);
  const [revision, setRevision] = useState(0);
  const online = connection?.status === "connected";
  const preferredSource = [item.sessionId, item.source.sessionId]
    .map((sessionId) => computerReference(sessionId))
    .find(
      (session) =>
        session?.deviceId === deviceId &&
        candidates.some((candidate) => candidate.id === session.id),
    )?.id;
  const sourceId = selectedSource ?? preferredSource;
  const source = candidates.find((session) => session.id === sourceId)?.id || "";
  const available = deliveries?.sessionId === source ? deliveries?.snapshot : undefined;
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
    setDeliveries(undefined);
    void computerRequest<DeliverySnapshot>(deviceId, "session_deliveries", {
      sessionId: source,
    }).then(
      (value) => {
        if (active) setDeliveries({ sessionId: source, snapshot: value });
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
        ，可打开来源会话继续处理。开始执行或提交补充说明时，关联资源会提供给执行器。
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
            options={[
              { value: "", label: "选择来源会话" },
              ...candidates.map((session) => ({ value: session.id, label: session.name })),
            ]}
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
