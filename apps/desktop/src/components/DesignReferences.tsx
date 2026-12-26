import { t as translate } from "../lib/i18n";
import { Button } from "@lumo/ui";
import { Frame, Loader2, X } from "lucide-react";
import { useHub } from "../lib/store";
import { designReferenceId } from "../lib/design-reference";
import { revealDesignReference } from "../lib/design-navigation";
export function DesignReferences({
  sessionId,
  mentions,
  pending = [],
  onRemove,
}: {
  sessionId: string;
  mentions: string[];
  pending?: string[];
  onRemove?: (mention: string) => void;
}) {
  const references = useHub((s) => s.sessions.find((t) => t.id === sessionId)?.pluginContexts);
  const nodes = mentions.flatMap((mention) => {
    const id = designReferenceId(mention);
    const reference = id && references?.find((r) => r.id === id);
    return reference ? [{ mention, reference }] : [];
  });
  if (!nodes.length) return null;
  return (
    <div
      className="design-reference-chips"
      aria-label={translate("设计节点引用", "Design node references")}
    >
      {nodes.map(({ mention, reference }) => (
        <div className="design-reference-chip" key={reference.id}>
          <Button
            type="button"
            className="design-reference-open"
            title={translate("定位设计节点：{0}", "Positioning Design Node: {0}", reference.label)}
            aria-label={translate(
              "定位设计节点：{0}",
              "Positioning Design Node: {0}",
              reference.label,
            )}
            onClick={() => revealDesignReference(sessionId, reference.id)}
          >
            <Frame size={14} />
            <span>{reference.label}</span>
            {pending.includes(reference.id) && (
              <Loader2
                size={12}
                className="spin"
                aria-label={translate("正在关联设计节点", "Associating design nodes")}
              />
            )}
          </Button>
          {onRemove && (
            <Button
              type="button"
              className="design-reference-remove"
              aria-label={translate(
                "移除设计引用：{0}",
                "Remove design references: {0}",
                reference.label,
              )}
              onClick={() => onRemove(mention)}
            >
              <X size={12} />
            </Button>
          )}
        </div>
      ))}
    </div>
  );
}
