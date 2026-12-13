import React, { useState } from "react";
import { MessageFeedback,  Button } from "@lumo/ui";
import { ArrowUpRight, FileText, Layers, Server } from "lucide-react";

export function ResourceDeliveries({ resources = [] }) {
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
    <section className="resource-deliveries" aria-label="插件成果">
      <h3>
        插件成果 <small>当前最新内容</small>
      </h3>
      <p>直接打开需求、设计稿与部署记录，查看正文、版本和处理过程。</p>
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
                    ? ` · 正文 v${r.documentRevision}`
                    : r.revision
                      ? ` · v${r.revision}`
                      : ""}
                  {r.association === "project" ? " · 项目关联" : ""}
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
