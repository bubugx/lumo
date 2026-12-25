import { useState } from "react";
import { Button, Textarea } from "@lumo/ui";
import type { TaskInboxItem } from "@lumo/protocol/task-inbox";

export function TaskInboxRecordedDelivery({
  item,
  busy,
  onRecord,
  onAccept,
}: {
  item: TaskInboxItem;
  busy: string;
  onRecord: (note: string) => void;
  onAccept: () => void;
}) {
  const [note, setNote] = useState("");
  const running = item.recordedStage === "running";
  const archived = !!item.management?.archivedAt;
  if (!item.recordedEvidence && (archived || item.recordedStage === "done")) return null;
  return (
    <section>
      {item.recordedEvidence && (
        <>
          <h3>{running ? "外部执行进度" : "交付依据"}</h3>
          <p className="inbox-readonly">{item.recordedEvidence}</p>
        </>
      )}
      {running && !archived && (
        <label className="inbox-field">
          <span>交付结果与依据</span>
          <Textarea
            value={note}
            disabled={!!busy}
            onChange={(event) => setNote(event.target.value)}
          />
        </label>
      )}
      {!archived && (running || item.recordedStage === "review") && (
        <div className="inbox-editor-actions">
          {running ? (
            <Button
              className="primary"
              disabled={!!busy || !note.trim()}
              loading={busy === "record-review"}
              onClick={() => onRecord(note.trim())}
            >
              提交审核
            </Button>
          ) : (
            <Button
              className="primary"
              disabled={!!busy}
              loading={busy === "accept"}
              onClick={onAccept}
            >
              确认完成
            </Button>
          )}
        </div>
      )}
    </section>
  );
}
