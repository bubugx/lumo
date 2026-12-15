import { Button, Empty } from "@lumo/ui";
import type { Session } from "../lib/types";
import { visibleTeamText } from "../lib/team-control";
import { revealHistoryMessage } from "../lib/message-focus";
import { patchSession } from "../lib/store";
import { Check, Circle, Loader2 } from "lucide-react";

export function CollaborationSummary({ session }: { session: Session }) {
  const tasks = session.teamRun?.tasks.filter((task) => task.status !== "superseded") || [];
  return (
    <section className="collaboration-summary" aria-label="协作摘要">
      {!tasks.length && (
        <Empty size="compact" title="尚未派工" description="任务和公开结论会随真实执行更新。" />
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
              <span className="muted">{message?.name || "等待执行"}</span>
            </div>
            <p>{task.waitingReason || text.slice(0, 700) || "尚未收到公开结果"}</p>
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
                查看完整记录
              </Button>
            )}
          </article>
        );
      })}
    </section>
  );
}
