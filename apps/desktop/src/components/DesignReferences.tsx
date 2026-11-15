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
  const references = useHub(
    (s) => s.sessions.find((t) => t.id === sessionId)?.pluginContexts,
  );
  const nodes = mentions.flatMap((mention) => {
    const id = designReferenceId(mention);
    const reference = id && references?.find((r) => r.id === id);
    return reference ? [{ mention, reference }] : [];
  });
  if (!nodes.length) return null;
  return (
    <div className="design-reference-chips" aria-label="设计节点引用">
      {nodes.map(({ mention, reference }) => (
        <div className="design-reference-chip" key={reference.id}>
          <Button
            type="button"
            className="design-reference-open"
            title={`定位设计节点：${reference.label}`}
            aria-label={`定位设计节点：${reference.label}`}
            onClick={() => revealDesignReference(sessionId, reference.id)}
          >
            <Frame size={14} />
            <span>{reference.label}</span>
            {pending.includes(reference.id) && (
              <Loader2
                size={12}
                className="spin"
                aria-label="正在关联设计节点"
              />
            )}
          </Button>
          {onRemove && (
            <Button
              type="button"
              className="design-reference-remove"
              aria-label={`移除设计引用：${reference.label}`}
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
