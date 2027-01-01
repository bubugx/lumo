import { useState } from "react";
import { Button } from "@lumo/ui";
import { Check, ChevronDown, MessageCircle, UsersRound } from "lucide-react";
import { t } from "../lib/i18n";
import type { Role, Session } from "../lib/types";
import { conversationTeamRun } from "../lib/team-governance";
import { Avatar } from "./Avatar";
import { RoleDirectoryPanel } from "./ComposerControls";
import { Popover } from "./Popover";
import { TeamConcurrencyDialog } from "./TeamConcurrencyDialog";
import "./ConversationExecutionMode.less";

export type ExecutionModeChoice = "single" | "role" | "team";

export function ConversationExecutionMode({
  mode,
  roleIds,
  roles,
  session,
  workspaceId,
  projectName,
  locked,
  onChoose,
  onEdit,
}: {
  mode: ExecutionModeChoice;
  roleIds: string[];
  roles: Role[];
  session?: Session;
  workspaceId?: string;
  projectName?: string;
  locked: boolean;
  onChoose: (mode: ExecutionModeChoice, roles: Role[]) => boolean;
  onEdit: (role?: Role) => void;
}) {
  const [open, setOpen] = useState(false);
  const [directory, setDirectory] = useState(false);
  const [concurrency, setConcurrency] = useState(false);
  const modes = [
    { id: "single", name: t("普通对话", "Standard chat"), icon: MessageCircle },
    { id: "role", name: t("角色模式", "Role mode"), icon: UsersRound },
  ] as const;
  const current = mode === "single" ? modes[0] : modes[1];
  const draftRoleIds = mode === "single" ? [] : roleIds;
  const run = conversationTeamRun(session);
  const participantRoleIds = [
    ...new Set(
      run?.tasks.filter((task) => task.status !== "superseded").map((task) => task.roleId),
    ),
  ];
  const activeRun = run?.status === "active" || run?.status === "waiting";
  const runSelection = activeRun
    ? session?.messages.find((message) => message.id === run.userMessageId)?.directRoleIds
    : undefined;
  const selectedRoleCount = runSelection && runSelection.length > 1 ? runSelection.length : 0;
  const currentRoleIds = activeRun ? runSelection || participantRoleIds : [];
  const selected = currentRoleIds.length ? currentRoleIds : draftRoleIds;
  const selectedRoles = selected.flatMap((id) => roles.find((role) => role.id === id) || []);
  const names = selectedRoles.map((role) => role.name);
  const label =
    selected.length === 1
      ? names[0] || t("角色已移除", "Role removed")
      : selected.length > 1
        ? t("{0} 个角色", "{0} roles", selected.length)
        : current.name;
  const description = [current.name, selected.length && label, names.length > 1 && names.join("、")]
    .filter(Boolean)
    .join(" · ");
  const close = () => setOpen(false);
  const choose = (choice: ExecutionModeChoice, selected: Role[]) => {
    if (onChoose(choice, selected)) close();
  };

  return (
    <>
      <Popover
        label={t("会话模式", "Session mode")}
        className={directory ? "role-directory-popover" : "conversation-mode-popover"}
        open={open}
        onOpenChange={(next) => {
          if (next) setDirectory(false);
          setOpen(next);
        }}
        trigger={
          <Button
            type="button"
            className="plain conversation-mode conversation-execution-mode"
            aria-label={t("会话模式", "Session mode")}
            aria-description={description}
            title={names.length > 1 ? names.join("、") : label}
            data-mode={mode}
          >
            {selectedRoles.length > 0 ? (
              <span className="conversation-mode-avatars" aria-hidden="true">
                {selectedRoles.slice(0, 2).map((role) => (
                  <Avatar key={role.id} avatar={role.avatar} name={role.name} size={16} />
                ))}
              </span>
            ) : (
              mode !== "single" && <UsersRound size={13} aria-hidden="true" />
            )}
            <span className="conversation-mode-label">{label}</span>
            <ChevronDown size={13} aria-hidden="true" />
          </Button>
        }
      >
        {directory ? (
          <RoleDirectoryPanel
            roleIds={draftRoleIds}
            currentRoleIds={currentRoleIds}
            participantCount={participantRoleIds.length}
            selectedRoleCount={selectedRoleCount}
            session={session}
            workspaceId={workspaceId}
            projectName={projectName}
            disabled={locked}
            onBack={() => setDirectory(false)}
            onClose={close}
            onAssign={(roles) => choose(roles.length === 1 ? "role" : "team", roles)}
            onEdit={onEdit}
            onConcurrency={session?.mode === "team" ? () => setConcurrency(true) : undefined}
          />
        ) : (
          <div
            className="conversation-mode-options"
            onKeyDown={(event) => {
              if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
              const buttons = Array.from(
                event.currentTarget.querySelectorAll<HTMLButtonElement>("button:enabled"),
              );
              const index = buttons.findIndex((button) => button === event.target);
              if (index < 0) return;
              event.preventDefault();
              const move = event.key === "ArrowDown" ? 1 : -1;
              buttons[(index + move + buttons.length) % buttons.length].focus();
            }}
          >
            {modes.map(({ id, name, icon: Icon }) => (
              <Button
                type="button"
                className="plain conversation-mode-option lumo-select-option"
                key={id}
                aria-pressed={current.id === id}
                autoFocus={id === (locked ? "role" : current.id)}
                disabled={locked && id === "single"}
                onClick={() => (id === "single" ? choose(id, []) : setDirectory(true))}
              >
                <Icon size={15} aria-hidden="true" />
                <span>{name}</span>
                {current.id === id && <Check size={14} aria-hidden="true" />}
              </Button>
            ))}
          </div>
        )}
      </Popover>
      {session?.mode === "team" && concurrency && (
        <TeamConcurrencyDialog session={session} onClose={() => setConcurrency(false)} />
      )}
    </>
  );
}
