import { t as translate } from "../lib/i18n";
import type { Message } from "../lib/types";
import { useHub } from "../lib/store";
import { deliveriesForMessage, useSessionDeliveries } from "../lib/session-deliveries";
import { DeliveryCard } from "./SessionDeliveries";

/** Plugin records keep stable identities even when no file was exported. */
export function MessagePluginDeliveries({
  message,
  sessionId,
}: {
  message: Message;
  sessionId: string;
}) {
  const snapshot = useSessionDeliveries((s) => s.sessions[sessionId]);
  const plugins = useHub((s) => s.plugins);
  const resources = deliveriesForMessage(snapshot?.resources || [], message).filter((r) =>
    plugins.some((p) => p.id === r.pluginId && p.enabled),
  );
  if (!resources.length) return null;
  return (
    <section
      className="message-plugin-deliveries"
      aria-label={translate("关联插件成果", "Message Plugin Deliveries · Associate Plugin Deliverables")}
    >
      <small>
        {translate(
          "插件中的原始内容 · 点击查看最新版本与处理记录",
          "Plugin content in the plugin · Click to view latest version and processing records.",
        )}
      </small>
      {resources.map((r) => (
        <DeliveryCard key={r.key} resource={r} sessionId={sessionId} />
      ))}
    </section>
  );
}
