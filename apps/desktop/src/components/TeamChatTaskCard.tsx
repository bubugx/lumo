import { Button } from "@lumo/ui";
import { ArrowRight, ListTodo } from "lucide-react";
import type { CollaborationProfile, CollaborationTask } from "@lumo/protocol/team-collaboration";
import { collaborationStageName } from "../lib/team-collaboration";
import { TeamMemberAvatar } from "./TeamMemberProfile";

export function TeamChatTaskCard({
  task,
  assignee,
  open,
}: {
  task: CollaborationTask;
  assignee?: CollaborationProfile;
  open: () => void;
}) {
  return (
    <Button type="button" className="team-chat-task-card" onClick={open}>
      <span className="team-chat-task-icon" aria-hidden="true">
        <ListTodo size={16} />
      </span>
      <span className="team-chat-task-content">
        <strong>{task.title}</strong>
        <span className="team-chat-task-meta">
          <span className="team-chat-task-stage" data-stage={task.stage}>
            {collaborationStageName(task.stage, task.assignee)}
          </span>
          {assignee && (
            <span className="team-chat-task-assignee">
              <TeamMemberAvatar {...assignee} />
              <span>{assignee.name}</span>
            </span>
          )}
        </span>
      </span>
      <ArrowRight className="team-chat-task-arrow" size={15} aria-hidden="true" />
    </Button>
  );
}
