import { useId } from "react";
import { Button } from "@lumo/ui";
import type { CollaborationTask, CollaborationTeam } from "@lumo/protocol/team-collaboration";
import { ArrowUpRight, ChevronDown, Plus } from "lucide-react";
import { t } from "../lib/i18n";
import { teamTaskGroup, teamTaskGroups } from "../lib/team-collaboration";
import { TeamTaskStatus } from "./TeamTaskFlow";

const previewLimit = 5;

export function TeamManagementGroups({
  team,
  tasks,
  canManage,
  busy,
  onAdd,
  onOpen,
  onOpenTask,
}: {
  team: CollaborationTeam;
  tasks: CollaborationTask[];
  canManage: boolean;
  busy: boolean;
  onAdd: () => void;
  onOpen: (group: string) => void;
  onOpenTask: (id: string) => void;
}) {
  const id = useId();
  const groups = teamTaskGroups(team, tasks);
  const memberNames = new Map(team.members.map(({ id, name }) => [id, name]));
  const tasksByGroup = new Map<string, CollaborationTask[]>();
  for (const task of tasks) {
    const group = teamTaskGroup(task);
    const related = tasksByGroup.get(group);
    if (related) related.push(task);
    else tasksByGroup.set(group, [task]);
  }

  return (
    <section className="team-management-categories" aria-label={t("任务分组", "Task groups")}>
      <header className="team-management-section-heading">
        <p className="team-management-sync-status">
          {t(
            "按工作主题归集相关任务，例如版本发布、客户反馈。",
            "Organize related tasks by initiative, such as releases or customer feedback.",
          )}
        </p>
        {canManage && (
          <Button className="secondary" onClick={onAdd} disabled={busy}>
            <Plus size={15} aria-hidden="true" />
            {t("添加分组", "Add group")}
          </Button>
        )}
      </header>
      {groups.length ? (
        <ul className="team-management-category-list">
          {groups.map((value) => {
            const related = tasksByGroup.get(value) ?? [];
            return (
              <li key={value}>
                <details name={`${id}-groups`}>
                  <summary>
                    <strong>{value}</strong>
                    <small>
                      {t(
                        "{0} 项任务",
                        related.length === 1 ? "{0} task" : "{0} tasks",
                        related.length,
                      )}
                    </small>
                    <ChevronDown size={15} aria-hidden="true" />
                  </summary>
                  <div className="team-management-category-preview">
                    {related.length ? (
                      <>
                        <ul className="team-management-category-tasks">
                          {related.slice(0, previewLimit).map((task) => (
                            <li key={task.id}>
                              <Button className="plain" onClick={() => onOpenTask(task.id)}>
                                <span>{task.title}</span>
                                <small>
                                  {memberNames.get(task.assignee) ??
                                    (task.assignee
                                      ? t("原团队成员", "Former member")
                                      : t("未分派", "Unassigned"))}
                                </small>
                                <TeamTaskStatus stage={task.stage} />
                              </Button>
                            </li>
                          ))}
                        </ul>
                        <Button className="secondary" onClick={() => onOpen(value)}>
                          {related.length > previewLimit
                            ? t("查看全部 {0} 项任务", "View all {0} tasks", related.length)
                            : t("在团队任务中查看", "Open in team tasks")}
                          <ArrowUpRight size={14} aria-hidden="true" />
                        </Button>
                      </>
                    ) : (
                      <p className="team-management-sync-status">
                        {t("此分组暂无任务。", "This group has no tasks yet.")}
                      </p>
                    )}
                  </div>
                </details>
              </li>
            );
          })}
        </ul>
      ) : (
        <p className="team-management-sync-status">{t("暂无分组", "No groups yet")}</p>
      )}
    </section>
  );
}
