import { useEffect, useRef, useState } from "react";
import { Button, Empty, ErrorState } from "@lumo/ui";
import { Check, FileText, Layers, Plus, Unlink, X } from "lucide-react";
import type { TaskInboxItem } from "@lumo/protocol/task-inbox";
import { call, errorText } from "../lib/bridge";
import { taskInbox } from "../lib/task-inbox";
import { useHub } from "../lib/store";
import type { DeliverySnapshot, SessionDelivery } from "../lib/session-deliveries";
import { DeliveryCard } from "./SessionDeliveries";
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
  const [resources, setResources] = useState<Resource[]>();
  const [available, setAvailable] = useState<DeliverySnapshot>();
  const [picker, setPicker] = useState(false);
  const [source, setSource] = useState(item.sessionId || item.source.sessionId || "");
  const [error, setError] = useState("");
  const [sourceError, setSourceError] = useState("");
  const [busy, setBusy] = useState("");
  const [refresh, setRefresh] = useState(0);
  const pending = useRef(false);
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
    setAvailable(undefined);
    setSourceError("");
    if (source)
      void call<DeliverySnapshot>("session_deliveries", { sessionId: source })
        .then((value) => {
          if (active) setAvailable(value);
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
    <section className="task-resources" aria-label="任务关联资源">
      <header>
        <h3>关联资源{item.resources?.length ? ` · ${item.resources.length}` : ""}</h3>
        <div>
          <RefreshButton
            aria-label="刷新任务资源"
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
            onClick={() => {
              if (!source)
                setSource(
                  sessions.find((s) => !s.archivedAt && s.workspaceId === item.workspaceId)?.id ||
                    "",
                );
              setPicker(!picker);
            }}
          >
            <Plus size={14} />
            挂载资源
          </Button>
        </div>
      </header>
      <p className="task-connection-hint">
        把需求文档、设计稿和部署记录放在任务旁，打开时查看最新内容。通过任务开始执行或提出修改时，关联资源会提供给执行器。
      </p>
      {error && (
        <ErrorState title="资源操作未完成" error={error} description={error}>
          <Button className="secondary" onClick={() => setRefresh((v) => v + 1)}>
            重新读取
          </Button>
        </ErrorState>
      )}
      {!resources && !error && (
        <p role="status" className="task-connection-hint">
          正在读取关联资源…
        </p>
      )}
      {resources?.length === 0 && !picker && (
        <Empty
          size="compact"
          image={<Layers />}
          title="把工作资料放到任务里"
          description="点击“挂载资源”，从会话中选择插件已有的需求文档、设计稿或部署记录。"
        />
      )}
      <div className="task-resource-list">
        {resources?.map((resource) => (
          <div className="task-resource-row" key={resource.key}>
            {resource.unavailable ? (
              <div className="task-resource-missing">
                <strong>{resource.title}</strong>
                <small>{resource.pluginName} · 暂不可用，请检查插件、来源会话或刷新重试。</small>
              </div>
            ) : (
              <DeliveryCard resource={resource} sessionId={resource.sessionId} />
            )}
            <Button
              className="icon-button"
              aria-label={`移除关联：${resource.title}`}
              title="移除关联，保留原资源"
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
            <span>资源来源会话</span>
            <Select
              label="资源来源会话"
              value={source}
              disabled={!!busy}
              onValueChange={setSource}
              options={[
                { value: "", label: "选择来源会话" },
                ...sessions
                  .filter((s) => !s.archivedAt)
                  .map((s) => ({ value: s.id, label: s.name })),
              ]}
            />
          </label>
          {sourceError && (
            <ErrorState title="来源资源读取失败" error={sourceError} description={sourceError}>
              <Button className="secondary" onClick={() => setRefresh((v) => v + 1)}>
                重新读取
              </Button>
            </ErrorState>
          )}
          {source && !available && !sourceError && (
            <p className="task-connection-hint" role="status">
              正在读取插件资源…
            </p>
          )}
          {available?.errors.map((e) => (
            <p className="task-connection-error" role="alert" key={e.pluginId}>
              {e.message}
            </p>
          ))}
          {available?.resources.length === 0 && (
            <p className="task-connection-hint">
              此会话暂无可挂载资源。可先在需求、设计或部署插件中创建内容，再刷新。
            </p>
          )}
          <div className="task-resource-list">
            {available?.resources.map((r) => (
              <Button
                key={r.key}
                className="task-resource-choice"
                disabled={disabled || !!busy || selected.has(r.key)}
                loading={busy === r.key}
                aria-label={`${selected.has(r.key) ? "已挂载" : "挂载"}：${r.title}`}
                onClick={() => void update({ ...r, sessionId: source })}
              >
                {r.kind === "design" ? <Layers size={17} /> : <FileText size={17} />}
                <span>
                  <strong>{r.title}</strong>
                  <small>
                    {r.pluginName}
                    {r.documentRevision ? ` · 正文 v${r.documentRevision}` : ""}
                  </small>
                </span>
                {selected.has(r.key) ? <Check size={15} /> : <Plus size={15} />}
              </Button>
            ))}
          </div>
          <div className="task-resource-picker-actions">
            <Button className="plain" disabled={!!busy} onClick={() => setPicker(false)}>
              <X size={14} />
              收起选择
            </Button>
          </div>
        </div>
      )}
    </section>
  );
}
