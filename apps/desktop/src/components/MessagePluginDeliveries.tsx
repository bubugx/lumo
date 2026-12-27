import { t as translate } from "../lib/i18n";
import { messageFilePreviewLimit } from "@lumo/protocol/message-files";
import { Button } from "@lumo/ui";
import { ChevronDown, ChevronRight } from "lucide-react";
import { useState } from "react";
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
  const [expanded, setExpanded] = useState(false);
  const resources = deliveriesForMessage(snapshot?.resources || [], message).filter((r) =>
    plugins.some((p) => p.id === r.pluginId && p.enabled),
  );
  if (!resources.length) return null;
  return (
    <section
      className="message-plugin-deliveries"
      aria-label={translate("关联插件成果", "Association Plugin Outcome")}
    >
      <small>
        {translate(
          "插件中的原始内容 · 点击查看最新版本与处理记录",
          "Plugin content in the plugin · Click to view latest version and processing records.",
        )}
      </small>
      {(expanded ? resources : resources.slice(0, messageFilePreviewLimit)).map((r) => (
        <DeliveryCard key={r.key} resource={r} sessionId={sessionId} />
      ))}
      {resources.length > messageFilePreviewLimit && (
        <Button
          className="changes-expand"
          aria-expanded={expanded}
          onClick={() => setExpanded(!expanded)}
        >
          {expanded
            ? translate("收起成果", "Collapse results")
            : translate(
                "再显示 {0} 项成果",
                "Show {0} more results",
                resources.length - messageFilePreviewLimit,
              )}
          {expanded ? (
            <ChevronDown size={14} aria-hidden="true" />
          ) : (
            <ChevronRight size={14} aria-hidden="true" />
          )}
        </Button>
      )}
    </section>
  );
}
