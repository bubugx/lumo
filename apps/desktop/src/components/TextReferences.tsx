import { Button } from "@lumo/ui";
import { FileText, MessageSquare, Quote, X } from "lucide-react";
import type { TextReference } from "../lib/text-references";
import { Popover } from "./Popover";

export function TextReferences({
  references,
  onRemove,
}: {
  references: TextReference[];
  onRemove?: (ids: string[]) => void;
}) {
  if (!references.length) return null;
  return (
    <div className="text-references" role="group" aria-label="引用">
      {references.map((reference) => {
        const Icon = reference.conversation
          ? MessageSquare
          : reference.pluginReference || (reference.file && !reference.file.excerpt)
            ? FileText
            : Quote;
        const label =
          reference.conversation?.title ||
          reference.pluginReference?.title ||
          (reference.file
            ? reference.file.name + (reference.file.excerpt ? " · 片段" : "")
            : reference.text.trim().replace(/\s+/g, " ") || "会话摘录");
        return (
          <div className="text-reference-chip" key={reference.id}>
            <Popover
              label={
                reference.conversation
                  ? "会话引用"
                  : reference.pluginReference
                    ? "插件引用"
                    : reference.file
                      ? "文件引用"
                      : "文本引用"
              }
              className="text-reference-popover"
              trigger={
                <Button
                  type="button"
                  className="text-reference-trigger"
                  title={reference.source || label}
                >
                  <Icon size={14} aria-hidden="true" />
                  <span>{label}</span>
                </Button>
              }
            >
              <section className="text-reference-entry">
                <header>{reference.source || "会话摘录"}</header>
                <blockquote>{reference.text}</blockquote>
              </section>
            </Popover>
            {onRemove && (
              <Button
                className="text-reference-remove"
                type="button"
                aria-label={`移除引用 ${label}`}
                title="移除引用"
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => onRemove([reference.id])}
              >
                <X size={13} aria-hidden="true" />
              </Button>
            )}
          </div>
        );
      })}
    </div>
  );
}
