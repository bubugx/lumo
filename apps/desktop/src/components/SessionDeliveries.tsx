import { t as translate } from "../lib/i18n";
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

const kinds = {
  get requirement() {
    return translate("需求文档", "Required Document");
  },
  get design() {
    return translate("设计稿", "Design Draft");
  },
  get deployment() {
    return translate("部署记录", "Deployment records");
  },
};
const deliveryPermissions = ["requirements.read", "design.read", "deploy.read"];
const statuses: Record<string, string> = {
  get draft() {
    return translate("草稿", "Draft");
  },
  get ready() {
    return translate("待开发", "To be developed");
  },
  get developing() {
    return translate("开发中", "Under development");
  },
  get testing() {
    return translate("测试中", "Testing");
  },
  get done() {
    return translate("已完成", "Done");
  },
  get queued() {
    return translate("排队中", "In queue");
  },
  get running() {
    return translate("执行中", "Running");
  },
  get cancelling() {
    return translate("取消中", "Canceling");
  },
  get succeeded() {
    return translate("已成功", "Success");
  },
  get failed() {
    return translate("失败", "Failure");
  },
  get cancelled() {
    return translate("已取消", "Canceled");
  },
  get interrupted() {
    return translate("已中断", "Interrupted");
  },
  get timed_out() {
    return translate("超时", "Timeout");
  },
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
      title={translate("在{0}打开最新内容", "Open the latest content in {0}", resource.pluginName)}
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
            ? translate(" · 正文 v{0}", " • Text v {0}", resource.documentRevision)
            : resource.revision
              ? ` · v${resource.revision}`
              : ""}
          {resource.status ? ` · ${statuses[resource.status] || resource.status}` : ""}
          {resource.association === "project"
            ? translate(" · 项目关联", " :: Project linkages")
            : ""}
          {resource.canOpen === false
            ? translate(" · 需更新插件", " :: The plugin needs to be updated")
            : ""}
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
      // The host looks up this explicit session, regardless of the workbench selection.
      await syncPluginState(useHub.getState(), { includeSelection: false });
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
    <section className="session-deliveries" aria-label={translate("会话成果", "Session Outcome")}>
      <header>
        <strong>
          {translate("会话成果 ", "Session Outcome ")}
          <span>{resources.length}</span>
        </strong>
        <RefreshButton
          key={id}
          className=""
          title={translate("刷新会话成果", "Refresh Session Outcomes")}
          size={13}
          onRefresh={read}
        />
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
          {expanded
            ? translate("收起", "Collapse")
            : translate("查看全部 {0} 项成果", "View all {0} entries", resources.length)}
        </Button>
      )}
      {(error || !!snapshot?.errors.length) && (
        <MessageFeedback>
          {error ||
            translate(
              "部分插件内容暂时读取失败，可点击刷新重试",
              "Some plugins temporarily read out failed to update the retry by clicking",
            )}
        </MessageFeedback>
      )}
    </section>
  );
}
