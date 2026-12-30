import { teamCall, useTeamComputer } from "../lib/computer-teams";
import { setComputerScope } from "../lib/computer-workspace";
import { Button } from "@lumo/ui";
import { ListTodo, UsersRound, X } from "lucide-react";
import { useEffect, useId, useState } from "react";
import type { CollaborationTask, CollaborationTeam } from "@lumo/protocol/team-collaboration";
import {
  collaborationStageName,
  sharedTaskKey,
  useTeamCollaboration,
} from "../lib/team-collaboration";
import { errorText } from "../lib/bridge";
import { Select } from "./Select";
import { t } from "../lib/i18n";
import { useHub } from "../lib/store";
import { Avatar } from "./Avatar";

export function openChatTask(teamId: string, taskId?: string, deviceId?: string) {
  setComputerScope("tasks", deviceId ?? "local");
  useHub.getState().update({
    page: "inbox",
    inboxTeamId: teamId,
    inboxTargetId: taskId ? sharedTaskKey(taskId) : undefined,
  });
}

export function TeamChatDetails({
  team,
  tasks,
  close,
}: {
  team: CollaborationTeam;
  tasks: CollaborationTask[];
  close: () => void;
}) {
  const deviceId = useTeamComputer();
  const [view, setView] = useState<"tasks" | "members">("tasks");
  return (
    <aside className="team-chat-details" aria-label={t("群聊详情", "Chat details")}>
      <header>
        <strong>{t("群聊详情", "Chat details")}</strong>
        <Button
          className="icon-button"
          aria-label={t("收起群聊详情", "Close chat details")}
          onClick={close}
        >
          <X size={16} />
        </Button>
      </header>
      <nav aria-label={t("群聊详情视图", "Chat detail views")}>
        <Button className="plain" aria-pressed={view === "tasks"} onClick={() => setView("tasks")}>
          <ListTodo size={14} />
          {t("任务", "Tasks")}
        </Button>
        <Button
          className="plain"
          aria-pressed={view === "members"}
          onClick={() => setView("members")}
        >
          <UsersRound size={14} />
          {t("成员", "Members")}
        </Button>
      </nav>
      <div className="team-chat-detail-list">
        {view === "tasks" ? (
          tasks.length ? (
            tasks.map((task) => (
              <Button
                className="plain team-chat-detail-task"
                key={task.id}
                onClick={() => openChatTask(team.id, task.id, deviceId)}
              >
                <span>{task.title}</span>
                <span className="badge">{collaborationStageName(task.stage)}</span>
              </Button>
            ))
          ) : (
            <p className="muted">{t("本团队暂无任务", "No team tasks yet")}</p>
          )
        ) : (
          <>
            <ReplySettings teamId={team.id} />
            {team.members.map((member) => (
              <div className="team-chat-detail-member" key={member.id}>
                <Avatar avatar={member.avatar ?? undefined} name={member.name} size={25} />
                <span>{member.name}</span>
                {member.accessDisabled ? (
                  <span className="badge">{t("已停用", "Disabled")}</span>
                ) : (
                  <span className="muted">
                    {member.role === "owner"
                      ? t("所有者", "Owner")
                      : member.role === "admin"
                        ? t("管理员", "Admin")
                        : t("成员", "Member")}
                  </span>
                )}
              </div>
            ))}
          </>
        )}
      </div>
      <footer>
        {view === "tasks" ? (
          <Button className="secondary" onClick={() => openChatTask(team.id, undefined, deviceId)}>
            {t("打开任务管理", "Open task management")}
          </Button>
        ) : (
          <Button
            className="secondary"
            onClick={() => {
              setComputerScope("teams", deviceId ?? "local");
              useTeamCollaboration.setState({ selectedTeamId: team.id, requestedView: "members" });
              useHub.getState().update({ page: "teams" });
            }}
          >
            {t("管理成员", "Manage members")}
          </Button>
        )}
      </footer>
    </aside>
  );
}

type Settings = { enabled: boolean; profileId: string };

function ReplySettings({ teamId }: { teamId: string }) {
  const deviceId = useTeamComputer();
  const localProfiles = useHub((state) => state.profiles);
  const [remoteProfiles, setRemoteProfiles] = useState<{ id: string; name: string }[]>([]);
  const profiles = deviceId ? remoteProfiles : localProfiles;
  async function configure(settings?: Settings) {
    if (!deviceId)
      return teamCall<Settings>(deviceId, "team_chat_reply_settings", { teamId, settings });
    const result = await teamCall<{ settings: Settings; profiles: typeof remoteProfiles }>(
      deviceId,
      "team_chat_reply_settings",
      { teamId, settings },
    );
    setRemoteProfiles(result.profiles);
    return result.settings;
  }
  const [settings, setSettings] = useState<Settings>();
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    let live = true;
    void configure().then(
      (value) => {
        if (live) setSettings(value);
      },
      (reason) => {
        if (live) setError(errorText(reason));
      },
    );
    return () => {
      live = false;
    };
  }, [teamId, deviceId]);
  async function save(next: Settings) {
    if (saving) return;
    setSaving(true);
    setError("");
    try {
      setSettings(await configure(next));
    } catch (reason) {
      setError(errorText(reason));
    } finally {
      setSaving(false);
    }
  }
  const modelLabel = t("群聊回复模型", "Chat reply model");
  const switchLabel = useId();
  const switchDescription = useId();
  return (
    <section className="team-chat-reply-settings" aria-label={t("我的智能体", "My agent")}>
      <strong>{t("我的智能体", "My agent")}</strong>
      {settings && (
        <>
          <Select
            label={modelLabel}
            placeholder={modelLabel}
            value={settings.profileId}
            options={profiles.map(({ id, name }) => ({ value: id, label: name }))}
            disabled={saving || !profiles.length}
            onValueChange={(profileId) => void save({ ...settings, profileId })}
          />
          <div className="team-chat-reply-toggle">
            <span id={switchLabel}>{t("被 @ 时自动代答", "Reply when I’m mentioned")}</span>
            <Button
              className={`toggle ${settings.enabled ? "on" : ""}`}
              role="switch"
              aria-checked={settings.enabled}
              aria-labelledby={switchLabel}
              aria-describedby={switchDescription}
              disabled={
                saving ||
                (!settings.enabled && !profiles.some(({ id }) => id === settings.profileId))
              }
              onClick={() => void save({ ...settings, enabled: !settings.enabled })}
            >
              <span />
            </Button>
          </div>
          <small className="muted" id={switchDescription}>
            {t(
              "回复模型会收到与引用任务相关的群聊文本。",
              "The reply model receives chat text linked to referenced tasks.",
            )}
          </small>
        </>
      )}
      {error && <div role="alert">{error}</div>}
    </section>
  );
}
