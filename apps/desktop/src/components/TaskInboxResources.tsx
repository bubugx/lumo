import { t as translate } from "../lib/i18n";
import { useEffect, useRef, useState } from "react";
import { Button, Empty, ErrorState } from "@lumo/ui";
import { Check, FileText, Layers, Plus, Unlink, X } from "lucide-react";
import type { TaskInboxItem } from "@lumo/protocol/task-inbox";
import { call, errorText } from "../lib/bridge";
import { taskInbox } from "../lib/task-inbox";
import { useHub } from "../lib/store";
import type { DeliverySnapshot, SessionDelivery } from "../lib/session-deliveries";
import { DeliveryCard, SessionDeliveries } from "./SessionDeliveries";
import { RefreshButton } from "./RefreshButton";
import { Select } from "./Select";
import "./task-connections.less";
import { computerReference } from "../lib/computer-identity";
import { ComputerTaskResources } from "./ComputerTaskDetails";
import type { ComponentProps } from "react";

export function TaskInboxResources(props: ComponentProps<typeof LocalTaskInboxResources>) {
  return computerReference(props.item.id) ? (
    <ComputerTaskResources {...props} />
  ) : (
    <LocalTaskInboxResources {...props} />
  );
}

type Resource = SessionDelivery & { sessionId: string; unavailable?: boolean };
function LocalTaskInboxResources({
  item,
  disabled,
  onChange,
}: {
  item: TaskInboxItem;
  disabled: boolean;
  onChange: (item: TaskInboxItem) => void;
}) {
  const sessions = useHub((s) => s.sessions);
  const executionSession = sessions.find((session) => session.id === item.sessionId);
  const [resources, setResources] = useState<Resource[]>();
  const [deliveries, setDeliveries] = useState<{ sessionId: string; snapshot: DeliverySnapshot }>();
  const [picker, setPicker] = useState(false);
  const [selectedSource, setSource] = useState<string>();
  const [error, setError] = useState("");
  const [sourceError, setSourceError] = useState("");
  const [busy, setBusy] = useState("");
  const [refresh, setRefresh] = useState(0);
  const pending = useRef(false);
  const candidates = sessions.filter((session) => !session.archivedAt && !session.scheduleId);
  const preferredSource =
    [item.sessionId, item.source.sessionId].find((id) =>
      candidates.some((session) => session.id === id),
    ) || candidates.find((session) => session.workspaceId === item.workspaceId)?.id;
  const sourceId = selectedSource ?? preferredSource;
  const source = candidates.find((session) => session.id === sourceId)?.id || "";
  const available = deliveries?.sessionId === source ? deliveries?.snapshot : undefined;
  useEffect(() => {
    let active = true;
    setError("");
    void call<{ resources: Resource[] }>("task_inbox_resources", { id: item.id })
      .then((value) => {
        if (active) setResources(value.resources);
      })
      .catch((e) => {
        if (active) setError(errorText(e));
      });
    return () => {
      active = false;
    };
  }, [item.id, item.revision, refresh]);
  useEffect(() => {
    if (!picker) return;
    let active = true;
    setDeliveries(undefined);
    setSourceError("");
    if (source)
      void call<DeliverySnapshot>("session_deliveries", { sessionId: source })
        .then((value) => {
          if (active) setDeliveries({ sessionId: source, snapshot: value });
        })
        .catch((e) => {
          if (active) setSourceError(errorText(e));
        });
    return () => {
      active = false;
    };
  }, [source, picker, refresh]);
  const update = async (resource: Pick<Resource, "sessionId" | "key">, remove = false) => {
    if (pending.current) return;
    pending.current = true;
    setBusy(resource.key);
    setError("");
    try {
      onChange(await taskInbox.resource(item, resource, remove));
    } catch (e) {
      setError(errorText(e));
      try {
        onChange(await taskInbox.get(item.id));
      } catch {
        /* Keep the task and retry action visible. */
      }
    } finally {
      pending.current = false;
      setBusy("");
    }
  };
  const selected = new Set(item.resources?.map((r) => r.key));
  return (
    <section
      className="task-resources"
      aria-label={translate("任务关联资源", "Computer Task Details · Task Association Resources")}
    >
      <header>
        <h3>
          {translate("关联资源", "Associated resources ")}
          {item.resources?.length ? ` · ${item.resources.length}` : ""}
        </h3>
        <div>
          <RefreshButton
            aria-label={translate("刷新任务资源", "Refresh task resources")}
            onRefresh={async () => {
              const value = await call<{ resources: Resource[] }>("task_inbox_resources", {
                id: item.id,
              });
              setResources(value.resources);
              setError("");
              setRefresh((v) => v + 1);
            }}
          />
          <Button
            className="secondary"
            disabled={disabled || !!busy}
            onClick={() => setPicker(!picker)}
          >
            <Plus size={14} />
            {translate("挂载资源", "Computer Task Details")}
          </Button>
        </div>
      </header>
      <p className="task-connection-hint">
        {translate(
          "把需求文档、设计稿和部署记录放在任务旁，打开时查看最新内容。开始执行或提交补充说明时，关联资源会提供给执行器。",
          "Place requirements documents, design drafts, and deployment records next to tasks, opening them to view the latest content. Resources will be provided to the executor when starting execution or submitting supplementary information.",
        )}
      </p>
      {error && (
        <ErrorState
          title={translate("资源操作未完成", "Resource operation not completed")}
          error={error}
          description={error}
        >
          <Button className="secondary" onClick={() => setRefresh((v) => v + 1)}>
            {translate("重新读取", "Re-read")}
          </Button>
        </ErrorState>
      )}
      {!resources && !error && (
        <p role="status" className="task-connection-hint">
          {translate("正在读取关联资源…", "Reading associated resources…")}
        </p>
      )}
      {resources?.length === 0 && !picker && (
        <Empty
          size="compact"
          image={<Layers />}
          title={translate("把工作资料放到任务里", "Computer Task Details · Move Project Files to Task")}
          description={translate(
            "点击“挂载资源”，从会话中选择插件已有的需求文档、设计稿或部署记录。",
            "Click \"Mount Resources\" to select plugins in the session that have existing requirements documents, design sketches, or deployment records.",
          )}
        />
      )}
      <div className="task-resource-list">
        {resources?.map((resource) => (
          <div className="task-resource-row" key={resource.key}>
            {resource.unavailable ? (
              <div className="task-resource-missing">
                <strong>{resource.title}</strong>
                <small>
                  {resource.pluginName}
                  {translate(
                    " · 暂不可用，请检查插件、来源会话或刷新重试。",
                    " TaskInboxResources · Currently unavailable. Please check the plugins, source session, or refresh and retry.",
                  )}
                </small>
              </div>
            ) : (
              <DeliveryCard resource={resource} sessionId={resource.sessionId} />
            )}
            <Button
              className="icon-button"
              aria-label={translate("移除关联：{0}", "Computer Task Details · Remove Association: {0}", resource.title)}
              title={translate(
                "移除关联，保留原资源",
                "Remove association, keep original resources",
              )}
              disabled={disabled || !!busy}
              loading={busy === resource.key}
              onClick={() => void update(resource, true)}
            >
              <Unlink size={15} />
            </Button>
          </div>
        ))}
      </div>
      {picker && (
        <div className="task-resource-picker">
          <label>
            <span>{translate("资源来源会话", "Task Inbox Resources · Session Source Resources")}</span>
            <Select
              label={translate("资源来源会话", "Task Inbox Resources · Session Source Resources")}
              value={source}
              disabled={!!busy}
              onValueChange={setSource}
              options={[
                { value: "", label: translate("选择来源会话", "Computer Task Details · Select Session Source") },
                ...candidates.map((session) => ({ value: session.id, label: session.name })),
              ]}
            />
          </label>
          {sourceError && (
            <ErrorState
              title={translate("来源资源读取失败", "Failed to read source resources")}
              error={sourceError}
              description={sourceError}
            >
              <Button className="secondary" onClick={() => setRefresh((v) => v + 1)}>
                {translate("重新读取", "Re-read")}
              </Button>
            </ErrorState>
          )}
          {source && !available && !sourceError && (
            <p className="task-connection-hint" role="status">
              {translate("正在读取插件资源…", "Reading plugin resources…")}
            </p>
          )}
          {available?.errors.map((e) => (
            <p className="task-connection-error" role="alert" key={e.pluginId}>
              {e.message}
            </p>
          ))}
          {available?.resources.length === 0 && (
            <p className="task-connection-hint">
              {translate(
                "此会话暂无可挂载资源。可先在需求、设计或部署插件中创建内容，再刷新。",
                "No mounted resources available in this session. You can create content in the requirements, design, or deployment plugins first, then refresh.",
              )}
            </p>
          )}
          <div className="task-resource-list">
            {available?.resources.map((r) => (
              <Button
                key={r.key}
                className="task-resource-choice"
                disabled={disabled || !!busy || selected.has(r.key)}
                loading={busy === r.key}
                aria-label={`${selected.has(r.key) ? translate("已挂载", "Mounted") : translate("挂载", "Mount")}：${r.title}`}
                onClick={() => void update({ ...r, sessionId: source })}
              >
                {r.kind === "design" ? <Layers size={17} /> : <FileText size={17} />}
                <span>
                  <strong>{r.title}</strong>
                  <small>
                    {r.pluginName}
                    {r.documentRevision
                      ? translate(" · 正文 v{0}", " Session Deliveries · Main Content v{0}", r.documentRevision)
                      : ""}
                  </small>
                </span>
                {selected.has(r.key) ? <Check size={15} /> : <Plus size={15} />}
              </Button>
            ))}
          </div>
          <div className="task-resource-picker-actions">
            <Button className="plain" disabled={!!busy} onClick={() => setPicker(false)}>
              <X size={14} />
              {translate("收起选择", "Close Selection")}
            </Button>
          </div>
        </div>
      )}
      {item.executionLinked && (
        <SessionDeliveries session={executionSession} excludeKeys={selected} />
      )}
    </section>
  );
}
