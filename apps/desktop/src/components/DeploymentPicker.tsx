import { MessageFeedback } from "@lumo/ui";
import { useEffect, useState } from "react";
import { call, desktop, errorText } from "../lib/bridge";
import { useHub } from "../lib/store";
export function DeploymentContext({ sessionId }: { sessionId: string }) {
  const plugin = useHub((s) => s.plugins.find((p) => p.id === "lumo.deploy" && p.enabled));
  const [environment, setEnvironment] = useState<{
    id: string;
    name: string;
  } | null>();
  const [error, setError] = useState("");
  useEffect(() => {
    if (!desktop || !plugin) return;
    let active = true;
    setEnvironment(undefined);
    setError("");
    void useHub
      .getState()
      .save()
      .then(() =>
        call<{ environment: { id: string; name: string } | null }>("plugin_deploy", {
          pluginId: plugin.id,
          action: "context",
          args: {},
          sessionId,
        }),
      )
      .then((result) => {
        if (active) setEnvironment(result.environment);
      })
      .catch((e) => {
        if (active) setError(errorText(e));
      });
    return () => {
      active = false;
    };
  }, [plugin?.id, sessionId]);
  if (!plugin) return <p>尚未启用部署空间插件。</p>;
  if (error) return <MessageFeedback>{error}</MessageFeedback>;
  return (
    <div className="session-deployment-context">
      <p>
        {environment === undefined
          ? "正在读取关联环境…"
          : environment
            ? `当前关联：${environment.name}`
            : "此会话尚未关联部署环境。"}
      </p>
      <p className="muted">在部署空间内管理环境和会话绑定。</p>
    </div>
  );
}
