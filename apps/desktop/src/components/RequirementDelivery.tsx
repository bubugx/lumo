import { useEffect, useState } from "react";
import { Button } from "@lumo/ui";
import { FileText, ArrowUpRight } from "lucide-react";
import { useHub } from "../lib/store";
import { call, desktop } from "../lib/bridge";
import { syncPluginState } from "../lib/plugin-state-sync";
import type { Message } from "../lib/types";

/** Database-backed documents are deliveries too; they have no filesystem path. */
export function RequirementDelivery({
  message,
  sessionId,
}: {
  message: Message;
  sessionId: string;
}) {
  const applicable = useHub(
    (s) =>
      s.sessions
        .find((t) => t.id === sessionId)
        ?.teamRun?.tasks.some(
          (t) => t.id === message.teamTaskId && t.stage === "requirements",
        ) && s.plugins.some((p) => p.id === "lumo.requirements" && p.enabled),
  );
  const [doc, setDoc] = useState<{
    id: string;
    number: string;
    title: string;
    documentRevision: number;
  } | null>(null);
  useEffect(() => {
    let alive = true;
    setDoc(null);
    if (!desktop || !applicable || message.status !== "completed") return;
    void syncPluginState(useHub.getState())
      .then(() =>
        call<{ requirement: typeof doc }>("plugin_requirements", {
          pluginId: "lumo.requirements",
          action: "bound",
          args: {},
          sessionId,
        }),
      )
      .then((result) => {
        if (alive) setDoc(result.requirement);
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [applicable, sessionId, message.id, message.status]);
  if (!doc) return null;
  return (
    <section className="message-artifacts" aria-label="会话关联需求文档">
      <Button
        className="message-artifact-card"
        onClick={() => {
          const hub = useHub.getState();
          if (hub.activeSession !== sessionId) return;
          hub.update({
            tool: "files",
            page: "workbench",
            pluginId: "lumo.requirements",
            pluginSurface: "tool",
          });
        }}
      >
        <span className="message-artifact-icon">
          <FileText size={22} />
        </span>
        <span className="message-artifact-name">
          {doc.number} · {doc.title}
          <small>会话关联需求 · 正文版本 {doc.documentRevision}</small>
        </span>
        <ArrowUpRight size={15} />
      </Button>
    </section>
  );
}
