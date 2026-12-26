import { t as translate } from "../lib/i18n";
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
  if (!plugin)
    return (
      <p>
        {translate(
          "尚未启用部署空间插件。",
          "The deployment space plugin has not yet been enabled.",
        )}
      </p>
    );
  if (error) return <MessageFeedback>{error}</MessageFeedback>;
  return (
    <div className="session-deployment-context">
      <p>
        {environment === undefined
          ? translate("正在读取关联环境…", "Reading association environment...")
          : environment
            ? translate("当前关联：{0}", "Current association: {0}", environment.name)
            : translate(
                "此会话尚未关联部署环境。",
                "This session has not been linked to the deployment environment.",
              )}
      </p>
      <p className="muted">
        {translate(
          "在部署空间内管理环境和会话绑定。",
          "Manage the environment and bind conversations within deployment space.",
        )}
      </p>
    </div>
  );
}
