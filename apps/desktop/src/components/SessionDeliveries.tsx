import { useCallback, useEffect, useRef, useState } from "react";
import { ArrowUpRight, FileText, Layers, Server } from "lucide-react";
import { Button, MessageFeedback } from "@lumo/ui";
import { call, desktop, errorText } from "../lib/bridge";
import { useHub } from "../lib/store";
import { openSessionDelivery } from "../lib/delivery-navigation";
import { syncPluginState } from "../lib/plugin-state-sync";
import {
  refreshSessionDeliveries,
  useSessionDeliveries,
  type DeliverySnapshot,
  type SessionDelivery,
} from "../lib/session-deliveries";
import type { Session } from "../lib/types";
import { RefreshButton } from "./RefreshButton";
import "../session-deliveries.less";

const kinds = { requirement: "需求文档", design: "设计稿", deployment: "部署记录" };
const deliveryPermissions = ["requirements.read", "design.read", "deploy.read"];
const statuses: Record<string, string> = {
  draft: "草稿",
  ready: "待开发",
  developing: "开发中",
  testing: "测试中",
  done: "已完成",
  queued: "排队中",
  running: "执行中",
  cancelling: "取消中",
  succeeded: "已成功",
  failed: "失败",
  cancelled: "已取消",
  interrupted: "已中断",
  timed_out: "超时",
};
export function DeliveryCard({
  resource,
  sessionId,
}: {
  resource: SessionDelivery;
  sessionId: string;
}) {
  const Icon =
    resource.kind === "design" ? Layers : resource.kind === "deployment" ? Server : FileText;
  return (
    <Button
      className="session-delivery-card"
      onClick={() => {
        try {
          openSessionDelivery(resource, sessionId);
        } catch (e) {
          useHub.getState().notify(errorText(e));
        }
      }}
      title={`在${resource.pluginName}打开最新内容`}
    >
      <Icon size={18} aria-hidden="true" />
      <span>
        <strong>
          {resource.number ? `${resource.number} · ` : ""}
          {resource.title}
        </strong>
        <small>
          {resource.pluginName} · {kinds[resource.kind]}
          {resource.documentRevision
            ? ` · 正文 v${resource.documentRevision}`
            : resource.revision
              ? ` · v${resource.revision}`
              : ""}
          {resource.status ? ` · ${statuses[resource.status] || resource.status}` : ""}
          {resource.association === "project" ? " · 项目关联" : ""}
          {resource.canOpen === false ? " · 需更新插件" : ""}
        </small>
      </span>
      <ArrowUpRight size={14} aria-hidden="true" />
    </Button>
  );
}

/** One reader for the visible conversation, shared with every message card. */
export function SessionDeliveries({
  session,
  excludeKeys,
}: {
  session?: Session;
  excludeKeys?: ReadonlySet<string>;
}) {
  const plugins = useHub((s) => s.plugins);
  const snapshot = useSessionDeliveries((s) => (session ? s.sessions[session.id] : undefined));
  const [failure, setFailure] = useState<{ id: string; text: string }>();
  const [expanded, setExpanded] = useState(false);
  const id = session?.id;
  const displayedId = useRef(id);
  displayedId.current = id;
  useEffect(
    () => () => {
      displayedId.current = undefined;
    },
    [],
  );
  const signature = plugins
    .filter(
      (p) =>
        p.enabled &&
        p.manifest.permissions.some((permission) => deliveryPermissions.includes(permission)),
    )
    .map((p) => p.id + p.manifest.version + p.manifest.permissions.join(","))
    .join("|");
  const status = session?.status;
  const context = session?.pluginContexts;
  useEffect(() => setExpanded(false), [id]);
  const read = useCallback(() => {
    if (!desktop || !id || !signature) return Promise.resolve();
    return refreshSessionDeliveries(id, async () => {
      await syncPluginState(useHub.getState());
      return call<DeliverySnapshot>("session_deliveries", { sessionId: id });
    }).then(
      () => {
        if (displayedId.current === id) setFailure(undefined);
      },
      (error) => {
        if (displayedId.current === id) setFailure({ id, text: errorText(error) });
      },
    );
  }, [id, signature]);
  useEffect(() => {
    if (!desktop || !id || !signature) return;
    const refresh = () => {
      if (!document.hidden) void read();
    };
    refresh();
    const timer = setInterval(
      refresh,
      status === "thinking" || status === "approval" ? 3000 : 12000,
    );
    window.addEventListener("lumo:requirements-change", refresh);
    window.addEventListener("lumo:deliveries-change", refresh);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      clearInterval(timer);
      window.removeEventListener("lumo:requirements-change", refresh);
      window.removeEventListener("lumo:deliveries-change", refresh);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [id, status, signature, context, read]);
  const error = failure?.id === id ? failure?.text : "";
  const resources =
    snapshot?.resources.filter(
      (r) => !excludeKeys?.has(r.key) && plugins.some((p) => p.id === r.pluginId && p.enabled),
    ) || [];
  if (!id || !signature || (!resources.length && !error && !snapshot?.errors.length)) return null;
  return (
    <section className="session-deliveries" aria-label="会话成果">
      <header>
        <strong>
          会话成果 <span>{resources.length}</span>
        </strong>
        <RefreshButton key={id} className="" title="刷新会话成果" size={13} onRefresh={read} />
      </header>
      <div className="session-deliveries-list">
        {(expanded ? resources : resources.slice(0, 3)).map((r) => (
          <DeliveryCard key={r.key} resource={r} sessionId={id} />
        ))}
      </div>
      {resources.length > 3 && (
        <Button
          className="changes-expand"
          aria-expanded={expanded}
          onClick={() => setExpanded(!expanded)}
        >
          {expanded ? "收起" : `查看全部 ${resources.length} 项成果`}
        </Button>
      )}
      {(error || !!snapshot?.errors.length) && (
        <MessageFeedback>{error || "部分插件内容暂时读取失败，可点击刷新重试"}</MessageFeedback>
      )}
    </section>
  );
}
