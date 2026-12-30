import { t as translate } from "../lib/i18n";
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
import { PanelLoading } from "./PanelLoading";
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
  const [sourceError, setSourceError] = useState("");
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
    setSourceError("");
    void computerRequest<DeliverySnapshot>(deviceId, "session_deliveries", {
      sessionId: source,
    }).then(
      (value) => {
        if (active) setDeliveries({ sessionId: source, snapshot: value });
      },
      (error) => {
        if (active) setSourceError(errorText(error));
      },
    );
    return () => {
      active = false;
    };
  }, [deviceId, source, picker, online, revision]);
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
    <section
      className="task-resources"
      aria-label={translate("任务关联资源", "Task Association Resources")}
    >
      <header>
        <h3>
          {translate("关联资源", "Associated resources")}
          {item.resources?.length ? ` · ${item.resources.length}` : ""}
        </h3>
        <div>
          <Button
            className="secondary"
            disabled={!online || pending}
            onClick={() => {
              setError("");
              setRevision((value) => value + 1);
            }}
          >
            {translate("刷新", "Refresh")}
          </Button>
          <Button
            className="secondary"
            disabled={disabled || !online || pending}
            onClick={() => setPicker((value) => !value)}
          >
            <Plus size={14} />
            {translate("挂载资源", "Mount Resource")}
          </Button>
        </div>
      </header>
      <p className="task-connection-hint">
        {translate("资源保存在 ", "Saved in ")}
        {computerName(deviceId)}
        {translate(
          "，可打开来源会话继续处理。开始执行或提交补充说明时，关联资源会提供给执行器。",
          ", you can open the source session to continue processing. The associated resources will be made available to the executor when starting or submitting additional instructions.",
        )}
      </p>
      {error && <MessageFeedback>{error}</MessageFeedback>}
      {online && !resources && !error && (
        <PanelLoading label={translate("正在读取关联资源", "Reading associated resources")} />
      )}
      {!online && (
        <p className="inbox-muted">
          {translate(
            "执行电脑暂时无法连接，连接后可读取最新资源。",
            "The execution computer is offline. Reconnect to load the latest resources.",
          )}
        </p>
      )}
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
                <small>
                  {resource.pluginName}
                  {translate(" · 打开来源会话", " • Open source session")}
                </small>
              </span>
            </Button>
            <Button
              className="icon-button"
              aria-label={translate("移除关联：{0}", "Remove association: {0}", resource.title)}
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
            label={translate("来源会话", "Source Session")}
            value={source}
            onValueChange={setSource}
            options={[
              { value: "", label: translate("选择来源会话", "Select Session Source") },
              ...candidates.map((session) => ({ value: session.id, label: session.name })),
            ]}
          />
          {sourceError && <MessageFeedback>{sourceError}</MessageFeedback>}
          {online && source && !available && !sourceError && (
            <PanelLoading label={translate("正在读取插件资源", "Reading plugin resources")} />
          )}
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
                {translate("挂载资源", "Mount Resource")}
              </Button>
            </div>
          ))}
        </>
      )}
      {resources?.length === 0 && !picker && (
        <Empty
          size="compact"
          title={translate("把工作资料放到任务里", "Put your work in the mission.")}
          description={translate(
            "从执行电脑的来源会话选择已有资源。",
            "Resources are selected from the source session of an executing computer.",
          )}
        />
      )}
    </section>
  );
}
