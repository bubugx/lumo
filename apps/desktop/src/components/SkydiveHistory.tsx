import { getLocale, t as translate } from "../lib/i18n";
import { Button } from "@lumo/ui";
import {
  activityDetails,
  activityLabel,
  isToolActivity,
  type ToolBlock,
} from "@lumo/protocol/activity";
import { useMemo, useState } from "react";
import { useHub } from "../lib/store";
import { call, errorText } from "../lib/bridge";
import { skydiveTurnStatus } from "../lib/skydive-history";
import type { Message, Session } from "../lib/types";
import { ApprovalCard } from "./ApprovalCard";
import { Modal } from "./Modal";

type Turn = { user: Message; replies: Message[]; session: Session; queued?: boolean };
const pageSize = 30;

function ToolReceipt({ block }: { block: ToolBlock }) {
  const [open, setOpen] = useState(false);
  const { label, detail } = activityLabel(block);
  return (
    <details onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary>{[label, detail].filter(Boolean).join(" · ")}</summary>
      {open &&
        activityDetails(block).map(({ label, text }, index) => (
          <div key={index}>
            <small>{label}</small>
            <pre>{text}</pre>
          </div>
        ))}
    </details>
  );
}

export function SkydiveHistory({ onClose }: { onClose: () => void }) {
  const sessions = useHub((hub) => hub.sessions);
  const [limit, setLimit] = useState(pageSize);
  const turns = useMemo(() => {
    const history: Turn[] = [];
    for (const session of sessions) {
      if (!session.skydive) continue;
      const executed = new Set<string>();
      let turn: Turn | undefined;
      for (const message of session.messages) {
        if (message.role === "user") {
          turn = { user: message, replies: [], session };
          history.push(turn);
          executed.add(message.id);
        } else if (message.role === "assistant") turn?.replies.push(message);
      }
      for (const user of session.queuedMessages || []) {
        if (!executed.has(user.id)) history.push({ user, replies: [], session, queued: true });
      }
    }
    return history.sort((a, b) => b.user.time - a.user.time);
  }, [sessions]);
  const act = (action: () => void | Promise<void>) => {
    void Promise.resolve()
      .then(action)
      .catch((error) => useHub.getState().notify(errorText(error)));
  };
  return (
    <Modal
      title={translate("Skydive 执行历史", "Skydive execution history.")}
      className="skydive-panel-modal"
      onClose={onClose}
    >
      <div className="skydive-history">
        {turns.length === 0 && (
          <p>{translate("暂无执行记录。", "No record of implementation is available.")}</p>
        )}
        {turns.slice(0, limit).map(({ user, replies, session, queued }) => {
          const result = skydiveTurnStatus(user, replies, queued);
          const status =
            queued && session.queuePaused ? translate("队列已暂停", "Queue paused") : result.label;
          const last = replies.at(-1);
          const command = user.blocks
            .filter((block) => block.type === "text")
            .map((block) => block.text)
            .join(" ");
          return (
            <details key={`${session.id}:${user.id}`} className="skydive-history__turn">
              <summary>
                <span title={command}>
                  {command || translate("Skydive 指令", "Skydive History · Skydive Command")}
                </span>
                <small>
                  {status} · {new Date(user.time).toLocaleString(getLocale())}
                </small>
              </summary>
              <div className="skydive-history__details">
                {replies.flatMap((message) =>
                  message.blocks
                    .filter(isToolActivity)
                    .map((block) => (
                      <ToolReceipt key={`${message.id}:${block.id}`} block={block} />
                    )),
                )}
                {result.issue && result.issue.detail && <p role="alert">{result.issue.detail}</p>}
                {result.issue?.permission && (
                  <Button
                    className="secondary"
                    onClick={() =>
                      act(() =>
                        call<void>("skydive_open_permission_settings", {
                          section: result.issue?.permission,
                        }),
                      )
                    }
                  >
                    {translate("打开系统设置", "Skydive History · Open System Settings")}
                  </Button>
                )}
                {last?.status === "approval" && last.approval && <ApprovalCard message={last} />}
                {queued && (
                  <Button
                    className="secondary"
                    onClick={() => act(() => useHub.getState().removeQueued(session.id, user.id))}
                  >
                    {translate("取消排队", "Cancel queuing")}
                  </Button>
                )}
                {queued && session.queuePaused && !session.archivedAt && (
                  <Button
                    className="secondary"
                    onClick={() => act(() => useHub.getState().sendQueued(session.id, user.id))}
                  >
                    {translate("继续执行", "SkydiveHistory continue execution")}
                  </Button>
                )}
                {(last?.status === "thinking" || last?.status === "approval") && (
                  <Button
                    className="secondary"
                    onClick={() => act(() => useHub.getState().stop(session.id))}
                  >
                    {translate("停止执行", "Stop execution")}
                  </Button>
                )}
              </div>
            </details>
          );
        })}
        {turns.length > limit && (
          <Button className="secondary" onClick={() => setLimit(limit + pageSize)}>
            {translate("加载更多", "Load More")}
          </Button>
        )}
      </div>
    </Modal>
  );
}
