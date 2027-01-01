import { useState } from "react";
import { ArrowUpRight, ChevronRight, MessageSquare } from "lucide-react";
import { Button, Empty } from "@lumo/ui";
import { getLocale, t } from "../lib/i18n";
import type { RoleConversationWork, RoleWorkGroup } from "../lib/task-role-view";
import { Modal } from "./Modal";
import { Select } from "./Select";
import "./TaskInboxRoles.less";

const groups: RoleWorkGroup[] = ["attention", "running", "waiting", "history"];
const sectionName = (group: RoleWorkGroup) =>
  ({
    attention: t("需要我处理", "Needs my attention"),
    running: t("进行中", "In progress"),
    waiting: t("排队与待办", "Queue and to-do"),
    history: t("近期记录", "Recent work"),
  })[group];

const sources = ["mention", "fixed", "collaboration", "concierge"] as const;
const sourceLabel = (source: RoleConversationWork["source"]) =>
  ({
    mention: t("聊天点名", "Chat mention"),
    fixed: t("单角色会话", "Single-role chat"),
    collaboration: t("角色协作", "Role collaboration"),
    concierge: t("管家派发", "Concierge dispatch"),
  })[source];

const statusLabels = (): Record<string, string> => ({
  question: t("等待回答", "Awaiting answer"),
  permission: t("等待授权", "Awaiting permission"),
  pending: t("待执行", "Ready to run"),
  queued: t("等待执行", "Waiting to run"),
  "queue-paused": t("队列已暂停", "Queue paused"),
  preparing: t("准备执行", "Preparing"),
  running: t("执行中", "Running"),
  error: t("执行失败", "Execution failed"),
  completed: t("已执行", "Execution ended"),
  cancelled: t("已停止", "Stopped"),
});

function groupWork(rows: RoleConversationWork[], group: RoleWorkGroup) {
  const grouped = new Map<string, RoleConversationWork[]>();
  for (const row of rows) {
    const key =
      group === "history" && (row.source === "mention" || row.source === "fixed")
        ? JSON.stringify([row.session.id, row.source])
        : row.id;
    const existing = grouped.get(key);
    if (existing) existing.push(row);
    else grouped.set(key, [row]);
  }
  return grouped;
}

export function TaskRoleConversations({
  roleName,
  work,
  onOpen,
  onClose,
}: {
  roleName: string;
  work: RoleConversationWork[];
  onOpen: (row: RoleConversationWork) => void;
  onClose: () => void;
}) {
  const [source, setSource] = useState<RoleConversationWork["source"] | "">("");
  const selectedWork = work.filter((row) => !source || row.source === source);
  const date = new Intl.DateTimeFormat(getLocale(), { month: "short", day: "numeric" });
  const statuses = statusLabels();
  const renderRow = (row: RoleConversationWork) => (
    <Button className="plain inbox-role-work-row" onClick={() => onOpen(row)}>
      <span className="inbox-role-work-label">
        <strong>{row.title}</strong>
        <small>
          {row.session.name === row.title
            ? sourceLabel(row.source)
            : `${sourceLabel(row.source)} · ${row.session.name}`}
        </small>
      </span>
      <span className={`inbox-role-work-state ${row.group}`}>
        {row.detail || statuses[row.status] || t("查看记录", "View record")}
      </span>
      <time dateTime={new Date(row.updatedAt).toISOString()}>{date.format(row.updatedAt)}</time>
      <ArrowUpRight size={14} aria-hidden="true" />
    </Button>
  );
  return (
    <Modal
      className="inbox-role-records-dialog"
      title={t("角色会话记录", "Role conversation history")}
      onClose={onClose}
    >
      <div className="inbox-role-records-heading">
        <strong>{roleName}</strong>
        <Select
          label={t("筛选来源", "Filter source")}
          value={source}
          onValueChange={(value) => setSource(sources.find((kind) => kind === value) || "")}
          options={[
            { value: "", label: t("全部来源", "All sources") },
            ...sources.map((kind) => ({ value: kind, label: sourceLabel(kind) })),
          ]}
        />
      </div>
      {!selectedWork.length ? (
        <Empty
          size="compact"
          image={<MessageSquare size={21} aria-hidden="true" />}
          title={t("当前范围暂无会话记录", "No conversation history in this scope")}
        />
      ) : (
        groups.map((group) => {
          const rows = selectedWork
            .filter((row) => row.group === group)
            .sort((a, b) => b.updatedAt - a.updatedAt);
          if (!rows.length) return null;
          return (
            <section key={group} className="inbox-role-work-group">
              <h3>
                {sectionName(group)} <small>{rows.length}</small>
              </h3>
              <ul>
                {[...groupWork(rows, group)].map(([id, [first, ...others]]) => (
                  <li key={id}>
                    {others.length === 0 ? (
                      renderRow(first)
                    ) : (
                      <details className="inbox-role-history">
                        <summary>
                          <ChevronRight size={14} aria-hidden="true" />
                          <span className="inbox-role-work-label">
                            <strong>{first.session.name}</strong>
                            <small>{sourceLabel(first.source)}</small>
                          </span>
                          <span className="inbox-role-work-state">
                            {first.source === "mention"
                              ? t("{0} 次点名", "{0} mentions", 1 + others.length)
                              : t("{0} 轮执行", "{0} turns", 1 + others.length)}
                          </span>
                        </summary>
                        <ul>
                          {[first, ...others].map((row) => (
                            <li key={row.id}>{renderRow(row)}</li>
                          ))}
                        </ul>
                      </details>
                    )}
                  </li>
                ))}
              </ul>
            </section>
          );
        })
      )}
    </Modal>
  );
}
