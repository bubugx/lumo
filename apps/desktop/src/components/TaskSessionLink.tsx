import { t as translate } from "../lib/i18n";
import { useId, useRef, useState } from "react";
import { Button, SearchInput } from "@lumo/ui";
import { Check, Link2, Lock, MessageSquare } from "lucide-react";
import type { TaskInboxItem } from "@lumo/protocol/task-inbox";
import { useHub } from "../lib/store";
import { computerObjectId, computerReference } from "../lib/computer-identity";
import {
  computerName,
  refreshComputerIndex,
  useComputerConnection,
  useComputerWorkspace,
} from "../lib/computer-workspace";
import { errorText } from "../lib/bridge";
import { taskLinkSessions } from "../lib/task-session-link";
import { Popover } from "./Popover";

export function TaskSessionLink({
  item,
  tasks,
  disabled,
  onLink,
}: {
  item: TaskInboxItem;
  tasks: TaskInboxItem[];
  disabled: boolean;
  onLink: (sessionId: string) => Promise<void>;
}) {
  const hub = useHub();
  const indexes = useComputerWorkspace((state) => state.indexes);
  const computers = useComputerWorkspace((state) => state.computers);
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [selected, setSelected] = useState("");
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const optionsId = useId();
  const submitting = useRef(false);
  const owner = computerReference(item.id)?.deviceId;
  const connection = useComputerConnection(owner || "");
  const online =
    !owner ||
    computers.some((computer) => computer.id === owner && computer.status === "connected");
  const name = (id: string, kind: "workspaces" | "agents") => {
    const source = computerReference(id);
    const catalog = source ? connection?.snapshot[kind] : hub[kind];
    return (
      catalog?.find((entry) => entry.id === (source?.id || id))?.name ||
      (kind === "workspaces"
        ? translate("独立会话", "Computer Conversation")
        : translate("执行助手", "Computer Conversation"))
    );
  };
  const sessions = owner
    ? (indexes[owner]?.items || []).map((session) => ({
        ...session,
        id: computerObjectId(owner, session.id),
        workspaceId: session.workspaceId ? computerObjectId(owner, session.workspaceId) : "",
        agentId: computerObjectId(owner, session.agentId),
      }))
    : hub.sessions.map((session) => ({
        ...session,
        activity: session.messages.at(-1)?.time || session.created,
      }));
  const candidates = taskLinkSessions(sessions, tasks, item).filter((session) =>
    `${session.name} ${name(session.workspaceId, "workspaces")} ${name(session.agentId, "agents")}`
      .toLocaleLowerCase()
      .includes(query.trim().toLocaleLowerCase()),
  );
  const candidate = candidates.find((session) => session.id === selected);
  const changeOpen = async (next: boolean) => {
    if (disabled) return;
    setOpen(next);
    setQuery("");
    setSelected("");
    setError("");
    if (next && owner) {
      setLoading(true);
      try {
        await refreshComputerIndex(owner, true);
      } catch (reason) {
        setError(errorText(reason));
      } finally {
        setLoading(false);
      }
    }
  };
  return (
    <Popover
      label={translate("关联已有会话", "Link existing session in Task Inbox Composer.")}
      side="bottom"
      align="start"
      className="inbox-session-picker"
      open={open}
      onOpenChange={(next) => void changeOpen(next)}
      trigger={
        <Button type="button" className="secondary" disabled={disabled || !online}>
          <Link2 size={14} aria-hidden="true" />
          {translate("关联已有会话", "Link existing session in Task Inbox Composer.")}
        </Button>
      }
    >
      <div className="inbox-session-picker-heading">
        <strong>{translate("选择跟进会话", "Choose follow-up session")}</strong>
        <p>
          {owner ? translate("来自 {0}。", "From {0}.", computerName(owner)) : ""}
          {translate(
            "关联时保存任务内容，执行设置沿用所选会话。",
            " Save task content when linking. Execution settings will be inherited from the selected session.",
          )}
        </p>
      </div>
      <SearchInput
        aria-label={translate("搜索可关联会话", "Search associated sessions")}
        placeholder={translate("搜索会话名称或项目…", "Search session name or project…")}
        value={query}
        disabled={disabled}
        onChange={(event) => setQuery(event.target.value)}
      />
      <div
        className="inbox-session-options"
        role="group"
        aria-label={translate("可关联的独立会话", "Associated independent sessions found")}
        aria-busy={loading}
      >
        {loading && (
          <p className="inbox-session-picker-hint" role="status">
            {translate("正在刷新会话…", "Refreshing sessions…")}
          </p>
        )}
        {candidates.map((session) => {
          const title = session.name || translate("未命名会话", "StorageSettings unnamed session");
          const details = `${name(session.workspaceId, "workspaces")} · ${name(session.agentId, "agents")}`;
          const descriptionId = `${optionsId}-${session.id}`;
          const pressed = !session.unavailable && selected === session.id;
          const status =
            session.status === "approval"
              ? translate("待处理", "Pending")
              : session.busy || session.status === "thinking"
                ? translate("进行中", "In progress")
                : "";
          return (
            <Button
              type="button"
              key={session.id}
              className="inbox-session-option"
              aria-label={translate("选择会话：{0}", "Select the session: {0} for Agent History Import.", title)}
              aria-describedby={
                session.unavailable || status
                  ? `${descriptionId} ${descriptionId}-state`
                  : descriptionId
              }
              aria-pressed={pressed}
              disabled={disabled || loading || !!session.unavailable}
              onClick={() => {
                setSelected(session.id);
                setError("");
              }}
            >
              <MessageSquare size={16} aria-hidden="true" />
              <span className="inbox-session-copy">
                <strong className="inbox-session-title" title={title}>
                  {title}
                </strong>
                <small className="inbox-session-meta" id={descriptionId} title={details}>
                  {details}
                </small>
                {session.unavailable && (
                  <small
                    className="inbox-session-reason"
                    id={`${descriptionId}-state`}
                    title={session.unavailable}
                  >
                    {session.unavailable}
                  </small>
                )}
              </span>
              {session.unavailable ? (
                <Lock size={16} aria-hidden="true" />
              ) : (
                <span className="inbox-session-state">
                  {status && <small id={`${descriptionId}-state`}>{status}</small>}
                  <span className="inbox-session-indicator" aria-hidden="true">
                    {pressed && <Check size={11} strokeWidth={2.5} />}
                  </span>
                </span>
              )}
            </Button>
          );
        })}
        {!candidates.length && !loading && (
          <p className="inbox-session-picker-hint">
            {query
              ? translate("没有匹配的会话", "No matching session found in Storage Settings.")
              : translate("暂无可关联的独立会话", "No associated independent session found")}
          </p>
        )}
      </div>
      {(error || (owner && indexes[owner]?.error)) && (
        <p className="inbox-session-picker-error" role="alert">
          {error || (owner && indexes[owner]?.error)}
        </p>
      )}
      <div className="inbox-session-picker-footer">
        <Button
          type="button"
          className="secondary"
          disabled={disabled}
          onClick={() => void changeOpen(false)}
        >
          {translate("取消", "Cancel")}
        </Button>
        <Button
          type="button"
          className="primary"
          loading={disabled}
          disabled={disabled || loading || !candidate || !!candidate.unavailable}
          onClick={() => {
            if (!candidate || candidate.unavailable || submitting.current) return;
            submitting.current = true;
            setError("");
            void onLink(candidate.id)
              .then(() => setOpen(false))
              .catch((reason) => setError(errorText(reason)))
              .finally(() => {
                submitting.current = false;
              });
          }}
        >
          {translate("关联并跟进", "Link and follow up")}
        </Button>
      </div>
    </Popover>
  );
}
