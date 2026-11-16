import { Button as UiButton } from "@lumo/ui";
import { memo, useMemo, useState } from "react";
import {
  Archive,
  ChevronDown,
  ChevronRight,
  FolderClosed,
  Loader2,
  Pin,
  PinOff,
  Plus,
  ShieldAlert,
  Users,
} from "lucide-react";
import type { Session, Workspace } from "../lib/types";
import { SessionContext } from "./SessionActions";
import { useHub } from "../lib/store";
import { ProjectContext } from "./ProjectContext";
import { projectGroups } from "@lumo/protocol/project-groups";
import { sessionBusy } from "../lib/sessions";

const activity = (s: Session) => s.messages.at(-1)?.time || s.created;

export const SessionList = memo(function SessionList({
  sessions,
  workspaces,
  activeId,
  onSelect,
  onAddProject,
}: {
  sessions: Session[];
  workspaces: Workspace[];
  activeId: string;
  onSelect: (id: string) => void;
  onAddProject: () => void;
}) {
  const [collapsed, setCollapsed] = useState<string[]>([]);
  const [showAll, setShowAll] = useState<string[]>([]);
  const [projectsOpen, setProjectsOpen] = useState(true);
  const visible = sessions.filter((t) => !t.archivedAt && !t.scheduleId);
  const pinned = visible
    .filter((t) => t.pinnedAt)
    .sort((a, b) => b.pinnedAt! - a.pinnedAt!);
  const {groups: projects, unassigned: unassigned} = projectGroups(workspaces, visible, sessionBusy, activity);
  const recent = unassigned.filter(t=>!t.pinnedAt);
  const workspaceById = useMemo(() => new Map(workspaces.map(workspace => [workspace.id, workspace])), [workspaces]);
  const row = (session: Session) => <SessionRow key={session.id} session={session} project={workspaceById.get(session.workspaceId)} active={activeId === session.id} onSelect={onSelect} />;
  return (
    <div className="chat-list">
      {!!pinned.length && (
        <section aria-label="固定会话">
          <div className="list-caption">
            <Pin size={12} />
            固定
          </div>
          {pinned.map(row)}
        </section>
      )}
      {(projects.length > 0 || workspaces.length > 0) && (
        <section className="project-section" aria-label="项目会话">
          <div className="project-section-title">
            <UiButton
              className="list-caption project-section-toggle"
              aria-expanded={projectsOpen}
              onClick={() => setProjectsOpen((v) => !v)}
            >
              项目{" "}
              {projectsOpen ? (
                <ChevronDown size={13} />
              ) : (
                <ChevronRight size={13} />
              )}
            </UiButton>
            <UiButton
              className="icon-button project-add"
              aria-label="添加项目"
              title="添加项目"
              onClick={onAddProject}
            >
              <Plus size={14} />
            </UiButton>
          </div>
          {projectsOpen &&
            projects.map(({ workspace: w, sessions: chats }) => {
              const open = !collapsed.includes(w.id);
              const all = showAll.includes(w.id);
              chats = chats.filter(t=>!t.pinnedAt);
              return (
                <section
                  key={w.id}
                  className="project-group"
                  aria-label={`${w.name} 的会话`}
                >
                  <ProjectContext project={w}><div className="project-heading-row">

                    <UiButton
                      className="project-heading"
                      title={w.path}
                      aria-expanded={open}
                      onClick={() =>
                        setCollapsed((ids) =>
                          open
                            ? [...ids, w.id]
                            : ids.filter((id) => id !== w.id),
                        )
                      }
                    >
                      <FolderClosed size={16} />
                      <span>{w.name}</span>{w.pinnedAt && <Pin size={12} />}
                    </UiButton>
                    <UiButton
                      className="icon-button project-new-chat"
                      title="在项目中新建会话"
                      aria-label={`在 ${w.name} 中新建会话`}
                      onClick={() => {
                        useHub.getState().newSession("single", w.id);
                        void useHub.getState().scan();
                      }}
                    >
                      <Plus size={14} />
                    </UiButton>
                  </div></ProjectContext>
                  {open && (
                    <div className="project-chats">
                      {(all ? chats : chats.slice(0, 5)).map(row)}
                      {chats.length > 5 && (
                        <UiButton
                          className="project-show-more"
                          onClick={() =>
                            setShowAll((ids) =>
                              all
                                ? ids.filter((id) => id !== w.id)
                                : [...ids, w.id],
                            )
                          }
                        >
                          {all ? "收起" : "展开显示"}
                        </UiButton>
                      )}
                    </div>
                  )}
                </section>
              );
            })}
        </section>
      )}
      {recent.length > 0 && (
        <section aria-label="最近会话">
          <div className="list-caption">最近</div>
          {recent.map(row)}
        </section>
      )}
    </div>
  );
});

const SessionRow = memo(function SessionRow({session: t, project, active, onSelect}: {
  session: Session; project?: Workspace; active: boolean; onSelect: (id: string) => void;
}) {
  return (
    <SessionContext
      session={t}
      project={project}
    >
      <div className={`chat-item ${active ? "active" : ""}`}>
        <UiButton
          className="chat-open"
          title={t.name}
          aria-current={active ? "page" : undefined}
          onClick={() => onSelect(t.id)}
        >
          <span className="chat-name">{t.name}</span>
          {t.status === "approval" ? (
            <ShieldAlert
              size={14}
              className="session-approval"
              aria-label="等待授权"
            />
          ) : sessionBusy(t) ? (
            <Loader2
              size={14}
              className="spin session-loading"
              aria-label="任务执行中"
            />
          ) : t.mode === "team" ? (
            <Users size={14} />
          ) : null}
        </UiButton>
        <div className="session-row-actions">
          <UiButton
            className="icon-button"
            title={t.pinnedAt ? "取消固定" : "固定会话"}
            aria-label={`${t.pinnedAt ? "取消固定" : "固定会话"} ${t.name}`}
            onClick={() => useHub.getState().pinSession(t.id)}
          >
            {t.pinnedAt ? <PinOff size={13} /> : <Pin size={13} />}
          </UiButton>
          <UiButton
            className="icon-button"
            title="归档会话"
            aria-label={`归档会话 ${t.name}`}
            onClick={() => useHub.getState().archiveSession(t.id)}
          >
            <Archive size={13} />
          </UiButton>
        </div>
      </div>
    </SessionContext>
  );
});
