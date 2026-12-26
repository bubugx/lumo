import { t as translate } from "../lib/i18n";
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
    <div className="text-references" role="group" aria-label={translate("引用", "Reference")}>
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
            ? reference.file.name +
              (reference.file.excerpt ? translate(" · 片段", " :: Snippets") : "")
            : reference.text.trim().replace(/\s+/g, " ") ||
              translate("会话摘录", "TextReferences session references"));
        return (
          <div className="text-reference-chip" key={reference.id}>
            <Popover
              label={
                reference.conversation
                  ? translate("会话引用", "Session Reference")
                  : reference.pluginReference
                    ? translate("插件引用", "Plugin Reference")
                    : reference.file
                      ? translate("文件引用", "Document references")
                      : translate("文本引用", "Text Reference")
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
                <header>{reference.source || translate("会话摘录", "TextReferences session references")}</header>
                <blockquote>{reference.text}</blockquote>
              </section>
            </Popover>
            {onRemove && (
              <Button
                className="text-reference-remove"
                type="button"
                aria-label={translate("移除引用 {0}", "Remove reference to {0} in Composer Controls.", label)}
                title={translate("移除引用", "Remove Reference")}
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
