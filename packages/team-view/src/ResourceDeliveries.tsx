import { uiText, useUiLocale } from "@lumo/ui/locale";
import React, { useState } from "react";
import { MessageFeedback, Button } from "@lumo/ui";
import { ArrowUpRight, FileText, Layers, Server } from "lucide-react";

export function ResourceDeliveries({ resources = [] }) {
  useUiLocale();
  const [error, setError] = useState("");
  if (!resources.length) return null;
  const open = async (resource) => {
    try {
      await window.lumo.invoke("collaboration.openResource", { key: resource.key });
      setError("");
    } catch (e) {
      setError(e.message || String(e));
    }
  };
  return (
    <section className="resource-deliveries" aria-label={uiText("插件成果", "Plugin deliverables")}>
      <h3>
        {uiText("插件成果", "Plugin deliverables")}{" "}
        <small>{uiText("当前最新内容", "Latest content")}</small>
      </h3>
      <p>
        {uiText(
          "直接打开需求、设计稿与部署记录，查看正文、版本和处理过程。",
          "Open requirements, designs, and deployment records for content, versions, and activity.",
        )}
      </p>
      <div>
        {resources.map((r) => {
          const Icon = r.kind === "design" ? Layers : r.kind === "deployment" ? Server : FileText;
          return (
            <Button key={r.key} className="resource-delivery" onClick={() => open(r)}>
              <Icon size={16} />
              <span>
                <strong>
                  {r.number ? `${r.number} · ` : ""}
                  {r.title}
                </strong>
                <small>
                  {r.pluginName}
                  {r.documentRevision
                    ? uiText(" · 正文 v{0}", " · Content v{0}", r.documentRevision)
                    : r.revision
                      ? ` · v${r.revision}`
                      : ""}
                  {r.association === "project" ? uiText(" · 项目关联", " · Linked project") : ""}
                </small>
              </span>
              <ArrowUpRight size={13} />
            </Button>
          );
        })}
      </div>
      {error && <MessageFeedback>{error}</MessageFeedback>}
    </section>
  );
}
