import { t as translate } from "../lib/i18n";
import { Button, Empty } from "@lumo/ui";
import type { Session } from "../lib/types";
import { visibleTeamText } from "../lib/team-control";
import { revealHistoryMessage } from "../lib/message-focus";
import { patchSession } from "../lib/store";
import { Check, Circle, Loader2 } from "lucide-react";

export function CollaborationSummary({ session }: { session: Session }) {
  const tasks = session.teamRun?.tasks.filter((task) => task.status !== "superseded") || [];
  return (
    <section
      className="collaboration-summary"
      aria-label={translate("协作摘要", "CollaborationSummary collaboration summary")}
    >
      {!tasks.length && (
        <Empty
          size="compact"
          title={translate("尚未派工", "CollaborationSummary no task assigned")}
          description={translate(
            "任务和公开结论会随真实执行更新。",
            "CollaborationSummary Task and public conclusions will be updated based on the actual execution.",
          )}
        />
      )}
      {tasks.map((task) => {
        const message = session.messages.find((m) => m.id === task.messageId);
        const text = visibleTeamText(
          message?.blocks
            .filter((b) => b.type === "text")
            .map((b) => b.text)
            .join("\n") || "",
        );
        return (
          <article key={task.id} className="collaboration-summary-item">
            <div>
              {task.status === "completed" ? (
                <Check size={15} />
              ) : task.status === "running" ? (
                <Loader2 size={15} className="spin" />
              ) : (
                <Circle size={13} />
              )}
              <strong>{task.title}</strong>
              <span className="muted">
                {message?.name || translate("等待执行", "Wait for execution")}
              </span>
            </div>
            <p>
              {task.waitingReason ||
                text.slice(0, 700) ||
                translate("尚未收到公开结果", "No public results yet received")}
            </p>
            {message && (
              <Button
                className="plain"
                onClick={() => {
                  patchSession(session.id, (current) => ({
                    ...current,
                    collaborationView: "full",
                  }));
                  revealHistoryMessage(session.id, message.id);
                }}
              >
                {translate("查看完整记录", "View full records")}
              </Button>
            )}
          </article>
        );
      })}
    </section>
  );
}
