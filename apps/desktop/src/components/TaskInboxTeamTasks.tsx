import { useEffect, useId, useRef, useState, type CSSProperties } from "react";
import { Button, Empty, SearchInput } from "@lumo/ui";
import { Users, X } from "lucide-react";
import type { CollaborationTask, CollaborationTeam } from "@lumo/protocol/team-collaboration";
import { t } from "../lib/i18n";
import { teamTaskGroup, useTeamCollaboration } from "../lib/team-collaboration";
import { Select } from "./Select";
import { TeamTaskTree } from "./TeamTaskFlow";

export function TaskInboxTeamTasks({
  teams,
  tasks,
  width,
  visible,
  onOpen,
  onClose,
}: {
  teams: CollaborationTeam[];
  tasks: CollaborationTask[];
  width: number;
  visible: boolean;
  onOpen: (id: string) => void;
  onClose: () => void;
}) {
  const id = useId();
  const [teamId, setTeamId] = useState(() => useTeamCollaboration.getState().selectedTeamId);
  const [query, setQuery] = useState("");
  const [selectedId, setSelectedId] = useState("");
  const search = useRef<HTMLInputElement>(null);
  const selectedButton = useRef<HTMLButtonElement>(null);
  const team = teams.find((entry) => entry.id === teamId) ?? teams[0];
  const name = (id: string) =>
    team?.members.find((member) => member.id === id)?.name || t("原团队成员", "Former member");
  const teamTasks = tasks.filter((task) => task.teamId === team?.id);
  const term = query.trim().toLocaleLowerCase();
  const matches = teamTasks
    .filter((task) =>
      [task.title, name(task.assignee), teamTaskGroup(task)].some((value) =>
        value.toLocaleLowerCase().includes(term),
      ),
    )
    .sort((a, b) => b.updatedAt - a.updatedAt || a.id.localeCompare(b.id));

  useEffect(() => {
    if (visible) (selectedButton.current || search.current)?.focus({ preventScroll: true });
  }, [visible]);

  return (
    <section
      className="inbox-task-detail inbox-team-browser"
      aria-labelledby={id}
      hidden={!visible}
      style={{ "--inbox-detail-width": `${width}px` } as CSSProperties}
    >
      <header className="inbox-task-detail-header">
        <h2 id={id}>{t("团队任务", "Team tasks")}</h2>
        <Button
          className="icon-button"
          aria-label={t("关闭团队任务列表", "Close team task list")}
          onClick={onClose}
        >
          <X size={16} aria-hidden="true" />
        </Button>
      </header>
      <div className="inbox-team-browser-toolbar">
        {teams.length > 1 && (
          <Select
            label={t("切换团队", "Switch team")}
            value={team?.id || ""}
            options={teams.map(({ id, name }) => ({ value: id, label: name }))}
            onValueChange={(next) => {
              setTeamId(next);
              setSelectedId("");
            }}
          />
        )}
        <SearchInput
          ref={search}
          value={query}
          aria-label={t("搜索团队任务", "Search team tasks")}
          placeholder={t("搜索任务、执行人或分组", "Search tasks, assignees or groups")}
          onChange={(event) => setQuery(event.target.value)}
        />
      </div>
      <div className="inbox-task-detail-body">
        {matches.length ? (
          <TeamTaskTree
            nodes={matches.map((task) => ({ task, children: [] }))}
            depth={0}
            selectedId={selectedId}
            selectedButton={selectedButton}
            memberName={name}
            label={t("团队任务列表", "Team task list")}
            onSelect={(id) => {
              setSelectedId(id);
              onOpen(id);
            }}
          />
        ) : (
          <Empty
            size="compact"
            image={<Users />}
            title={
              teamTasks.length
                ? t("没有匹配的任务", "No matching tasks")
                : t("暂无团队任务", "No team tasks yet")
            }
          />
        )}
      </div>
    </section>
  );
}
