import {
  refreshComputerTeam,
  TeamComputer,
  teamComputer,
  useComputerTeam,
} from "../lib/computer-teams";
import { useComputerWorkspace } from "../lib/computer-workspace";
import { ComputerScopePicker } from "./ComputerScopePicker";
import { openChatTask } from "./TeamChatDetails";
import { useEffect, useMemo, useState, type FormEvent } from "react";
import {
  Button,
  Empty,
  ErrorState,
  Input,
  MessageFeedback,
  confirmAction,
  message,
} from "@lumo/ui";
import {
  ArrowUpRight,
  Layers,
  UserRoundPen,
  ChevronsUpDown,
  Copy,
  ListTodo,
  LogOut,
  MessagesSquare,
  Plus,
  RefreshCw,
  UsersRound,
} from "lucide-react";
import type { CollaborationRole, CollaborationTeam } from "@lumo/protocol/team-collaboration";
import { errorText } from "../lib/bridge";
import { t, useLocale } from "../lib/i18n";
import {
  initCollaboration,
  openTeamChat,
  refreshCollaboration,
  teamsWithAccess,
  useTeamCollaboration,
} from "../lib/team-collaboration";
import { Modal } from "./Modal";
import { PanelLoading } from "./PanelLoading";
import { Menu, Select } from "./Select";
import { Field, read, useTeamAction } from "./TeamCollaborationForm";
import { TeamMembershipDialog, type TeamMembershipAction } from "./TeamMembershipDialog";
import { TeamManagementGroups } from "./TeamManagementGroups";
import { TeamManagementTasks } from "./TeamManagementTasks";
import { TeamMemberAvatar, TeamMemberProfile } from "./TeamMemberProfile";
import "./TeamCollaboration.less";
import "./TeamManagement.less";

type TeamDialog = TeamMembershipAction | "invite" | "profile" | "groups";
type TeamView = "tasks" | "members" | "groups";

function roleName(role: CollaborationRole) {
  switch (role) {
    case "owner":
      return t("所有者", "Owner");
    case "admin":
      return t("管理员", "Admin");
    default:
      return t("成员", "Member");
  }
}

export function TeamManagementPage({ scopes }: { scopes: string[] }) {
  const preferredScope = useComputerWorkspace((state) => state.scopes.teams);
  const scope = scopes.includes(preferredScope) ? preferredScope : "local";
  const deviceId = teamComputer(scope);
  return (
    <TeamComputer.Provider value={deviceId}>
      <TeamManagementWorkspace key={scope} deviceId={deviceId} scope={scope} scopes={scopes} />
    </TeamComputer.Provider>
  );
}

function TeamManagementWorkspace({
  deviceId,
  scope,
  scopes,
}: {
  deviceId?: string;
  scope: string;
  scopes: string[];
}) {
  useLocale();
  const { snapshot, loaded, error: remoteError } = useComputerTeam(deviceId);
  const selectedId = useTeamCollaboration((state) => state.selectedTeamId);
  const teams = teamsWithAccess(snapshot);
  const team = teams.find(({ id }) => id === selectedId) ?? teams[0];
  const self = team?.members.find(({ id }) => id === snapshot.memberId);
  const role = self?.role;
  const profile = snapshot.profile ?? self;
  const initializing = !loaded;
  const [refreshing, setRefreshing] = useState(false);
  const [loadError, setLoadError] = useState("");
  const [view, setView] = useState<TeamView>(
    () => useTeamCollaboration.getState().requestedView ?? "tasks",
  );
  useEffect(() => {
    useTeamCollaboration.setState({ requestedView: undefined });
  }, []);
  const [dialog, setDialog] = useState<TeamDialog>();
  const [invitation, setInvitation] = useState<{ code: string; expires?: number }>();
  const { busy, error, submit } = useTeamAction();

  useEffect(() => {
    if (!deviceId) void initCollaboration().catch((error) => setLoadError(errorText(error)));
  }, [deviceId]);

  function selectTeam(id: string) {
    useTeamCollaboration.setState({ selectedTeamId: id });
    setView("tasks");
    setInvitation(undefined);
  }

  async function sync() {
    setRefreshing(true);
    setLoadError("");
    try {
      if (deviceId) await refreshComputerTeam(deviceId, true);
      else {
        await initCollaboration();
        await refreshCollaboration(true);
      }
    } catch (error) {
      setLoadError(errorText(error));
    } finally {
      setRefreshing(false);
    }
  }

  function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!team || dialog !== "groups") return;
    const value = read(event.currentTarget);
    void submit(
      { action: "classification", teamId: team.id, kind: "groups", name: value("name") },
      () => setDialog(undefined),
    );
  }

  function invite(team: CollaborationTeam) {
    void submit({ action: "invite", teamId: team.id }, ({ result, inviteCode }) => {
      if (!inviteCode) return;
      setInvitation({ code: inviteCode, expires: result.expires });
      setDialog("invite");
    });
  }

  async function leave(team: CollaborationTeam) {
    if (await confirmAction(t("退出「{0}」？", "Leave {0}?", team.name))) {
      await submit({ action: "leave-team", teamId: team.id }, ({ state }) => {
        selectTeam(state.teams[0]?.id ?? "");
        setDialog(undefined);
      });
    }
  }

  const canManage = role === "owner" || role === "admin";
  const memberRows = (team?.members ?? []).map((member) => {
    const own = member.id === snapshot.memberId;
    const manageable =
      !own &&
      member.role !== "owner" &&
      (role === "owner" || (role === "admin" && member.role === "member"));
    return { member, own, manageable };
  });
  const showMemberActions = memberRows.some(({ manageable }) => manageable);
  const tasks = useMemo(
    () =>
      snapshot.tasks
        .filter((task) => task.teamId === team?.id)
        .sort((a, b) => b.updatedAt - a.updatedAt),
    [snapshot.tasks, team?.id],
  );
  const views = [
    { id: "tasks", label: t("团队任务", "Team tasks"), icon: ListTodo },
    { id: "members", label: t("成员", "Members"), icon: UsersRound },
    { id: "groups", label: t("任务分组", "Task groups"), icon: Layers },
  ] as const;

  function openBoard(taskId?: string) {
    if (team) openChatTask(team.id, taskId, deviceId);
  }
  // Older connected computers report peer availability in the sync error field.
  const legacyPeerOffline = snapshot.error === "有团队节点暂不可达，连接恢复后会同步";
  const peerOffline = !!team && (snapshot.offlineTeamIds?.includes(team.id) || legacyPeerOffline);
  const problem = loadError || remoteError || (legacyPeerOffline ? undefined : snapshot.error);

  return (
    <main className="team-management-page" aria-label={t("团队管理", "Team management")}>
      <div className="team-management-content" data-view={view}>
        <div className="team-management-actions">
          <ComputerScopePicker section="teams" selectedScope={scope} availableScopes={scopes} />
        </div>
        <header className="team-management-header">
          {team ? (
            <>
              <div className="team-management-name">
                <div className="team-management-title">
                  <h1>{team.name}</h1>
                  <Select
                    className="team-management-picker"
                    label={t("切换团队", "Switch team")}
                    triggerIcon={<ChevronsUpDown size={16} aria-hidden="true" />}
                    value={team.id}
                    options={teams.map(({ id, name }) => ({ value: id, label: name }))}
                    onValueChange={selectTeam}
                    disabled={busy}
                  />
                  <span className="badge">Beta</span>
                </div>
                <div className="team-management-meta">
                  <span
                    className="team-management-connection"
                    data-connected={snapshot.connected && !peerOffline}
                    data-peer-offline={peerOffline || undefined}
                    role="status"
                  >
                    {peerOffline
                      ? t("成员离线", "Member offline")
                      : snapshot.connected
                        ? t("已连接", "Connected")
                        : t("连接中断", "Disconnected")}
                  </span>
                  {role && <span>{roleName(role)}</span>}
                  <Button
                    className="plain team-management-member-stack"
                    onClick={() => setView("members")}
                  >
                    <span className="team-management-stack" aria-hidden="true">
                      {team.members.slice(0, 4).map((member) => (
                        <TeamMemberAvatar key={member.id} {...member} />
                      ))}
                      {team.members.length > 4 && (
                        <span className="team-management-avatar">+{team.members.length - 4}</span>
                      )}
                    </span>
                    {t(
                      "{0} 位成员",
                      team.members.length === 1 ? "{0} member" : "{0} members",
                      team.members.length,
                    )}
                  </Button>
                </div>
              </div>
              <div className="team-management-actions">
                <Button className="plain" loading={refreshing} onClick={() => void sync()}>
                  {!refreshing && <RefreshCw size={15} aria-hidden="true" />}
                  {t("同步", "Sync")}
                </Button>
                <Menu
                  label={t("创建或加入团队", "Create or join a team")}
                  trigger={
                    <Button
                      className="secondary"
                      aria-label={t("创建或加入团队", "Create or join a team")}
                    >
                      <Plus size={16} aria-hidden="true" />
                      {t("创建或加入", "Create or join")}
                    </Button>
                  }
                  items={[
                    {
                      label: t("创建团队", "Create team"),
                      onSelect: () => setDialog("create-team"),
                      disabled: busy,
                    },
                    {
                      label: t("加入团队", "Join team"),
                      onSelect: () => setDialog("join"),
                      disabled: busy,
                    },
                  ]}
                />
                {role && role !== "owner" && (
                  <Button className="secondary" onClick={() => void leave(team)} disabled={busy}>
                    <LogOut size={15} aria-hidden="true" /> {t("退出团队", "Leave team")}
                  </Button>
                )}
                <Button className="secondary" onClick={() => openTeamChat(team.id, deviceId)}>
                  <MessagesSquare size={15} aria-hidden="true" />
                  {t("打开团队群聊", "Open team chat")}
                </Button>
                <Button className="primary team-management-board" onClick={() => openBoard()}>
                  {t("打开任务看板", "Open task board")}
                  <ArrowUpRight size={15} aria-hidden="true" />
                </Button>
              </div>
            </>
          ) : (
            <div className="team-management-title">
              <h1>{t("团队管理", "Team management")}</h1>
              <span className="badge">Beta</span>
            </div>
          )}
        </header>
        <MessageFeedback>{error || (team && problem)}</MessageFeedback>
        {team ? (
          <>
            {problem && (
              <p className="team-management-sync-status" role="status">
                {t(
                  "同步失败，当前显示最近一次成功同步的内容。",
                  "Sync failed. Showing the last successful snapshot.",
                )}
              </p>
            )}
            <nav
              className="team-management-tabs"
              aria-label={t("团队管理视图", "Team management views")}
            >
              {views.map(({ id, label, icon: Icon }) => (
                <Button
                  key={id}
                  className="plain"
                  aria-current={view === id ? "page" : undefined}
                  onClick={() => setView(id)}
                >
                  <Icon size={15} aria-hidden="true" />
                  {label}
                </Button>
              ))}
            </nav>
            <div className="team-management-task-view" hidden={view !== "tasks"}>
              <TeamManagementTasks
                key={team.id}
                team={team}
                snapshot={snapshot}
                tasks={tasks}
                onOpen={openBoard}
              />
            </div>
            {view === "members" ? (
              <section className="team-management-section" aria-labelledby="team-members-heading">
                <header className="team-management-section-heading">
                  <h3 id="team-members-heading">{t("团队成员", "Team members")}</h3>
                  <div className="team-management-section-actions">
                    {profile && (
                      <Button
                        className="secondary"
                        onClick={() => setDialog("profile")}
                        disabled={busy}
                      >
                        <UserRoundPen size={15} aria-hidden="true" />{" "}
                        {t("编辑我的身份", "Edit my profile")}
                      </Button>
                    )}
                    {canManage && (
                      <Button className="primary" onClick={() => invite(team)} disabled={busy}>
                        <Plus size={15} aria-hidden="true" /> {t("邀请成员", "Invite member")}
                      </Button>
                    )}
                  </div>
                </header>
                <div className="team-management-table-wrap">
                  <table className="team-management-table">
                    <thead>
                      <tr>
                        <th scope="col">{t("姓名", "Name")}</th>
                        <th scope="col">{t("团队角色", "Team role")}</th>
                        {showMemberActions && <th scope="col">{t("操作", "Actions")}</th>}
                      </tr>
                    </thead>
                    <tbody>
                      {memberRows.map(({ member, own, manageable }) => (
                        <tr key={member.id}>
                          <th scope="row">
                            <div className="team-management-member">
                              <TeamMemberAvatar {...member} />
                              <span>{member.name}</span>
                              {own && <small>{t("你", "You")}</small>}
                            </div>
                          </th>
                          <td>
                            <span className="team-management-role" data-role={member.role}>
                              {roleName(member.role)}
                            </span>
                            {member.accessDisabled && (
                              <small>{t("访问已停用", "Access suspended")}</small>
                            )}
                          </td>
                          {showMemberActions && (
                            <td>
                              {manageable && (
                                <Menu
                                  label={t("{0}的成员操作", "Member actions for {0}", member.name)}
                                  items={[
                                    ...(role === "owner"
                                      ? [
                                          {
                                            label:
                                              member.role === "admin"
                                                ? t("设为成员", "Make member")
                                                : t("设为管理员", "Make admin"),
                                            disabled: busy,
                                            onSelect: () =>
                                              void submit({
                                                action: "member-role",
                                                teamId: team.id,
                                                memberId: member.id,
                                                role: member.role === "admin" ? "member" : "admin",
                                              }),
                                          },
                                        ]
                                      : []),
                                    {
                                      label: member.accessDisabled
                                        ? t("恢复团队访问", "Restore team access")
                                        : t("停用团队访问", "Suspend team access"),
                                      disabled: busy,
                                      danger: !member.accessDisabled,
                                      onSelect: async () => {
                                        const enabled = member.accessDisabled === true;
                                        if (
                                          !enabled &&
                                          !(await confirmAction(
                                            t(
                                              "停用 {0} 的团队访问？相关的任务上下文授权会撤销，恢复访问后需重新授权。",
                                              "Suspend team access for {0}? Related task context grants will be revoked and must be shared again after access is restored.",
                                              member.name,
                                            ),
                                            {
                                              danger: true,
                                              confirmText: t("停用访问", "Suspend access"),
                                            },
                                          ))
                                        )
                                          return;
                                        await submit({
                                          action: "member-access",
                                          teamId: team.id,
                                          memberId: member.id,
                                          enabled,
                                        });
                                      },
                                    },
                                    {
                                      label: t("移出团队", "Remove from team"),
                                      disabled: busy,
                                      danger: true,
                                      onSelect: () =>
                                        void confirmAction(
                                          t(
                                            "将 {0} 移出团队？",
                                            "Remove {0} from the team?",
                                            member.name,
                                          ),
                                        ).then((ok) => {
                                          if (ok)
                                            void submit({
                                              action: "remove-member",
                                              teamId: team.id,
                                              memberId: member.id,
                                            });
                                        }),
                                    },
                                  ]}
                                />
                              )}
                            </td>
                          )}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </section>
            ) : view === "groups" ? (
              <TeamManagementGroups
                key={team.id}
                team={team}
                tasks={tasks}
                memberId={snapshot.memberId}
                canManage={canManage}
                busy={busy}
                onAdd={() => setDialog("groups")}
                onOpenTask={openBoard}
              />
            ) : null}
          </>
        ) : problem ? (
          <ErrorState title={t("无法读取团队", "Could not load teams")} error={problem}>
            <Button className="secondary" loading={refreshing} onClick={() => void sync()}>
              {t("重试", "Retry")}
            </Button>
          </ErrorState>
        ) : initializing ? (
          <PanelLoading label={t("正在读取团队", "Loading teams")} />
        ) : !snapshot.enabled ? (
          <Empty
            image={<UsersRound />}
            title={t("这台电脑的团队协作已关闭", "Teams are off on this computer")}
          />
        ) : (
          <Empty
            image={<UsersRound />}
            title={t("尚未加入团队", "No teams yet")}
            description={t(
              "创建团队并邀请同事，或使用收到的邀请码加入。",
              "Create a team and invite colleagues, or join with an invitation code.",
            )}
          >
            <Button className="secondary" onClick={() => setDialog("create-team")}>
              <Plus size={15} aria-hidden="true" /> {t("创建团队", "Create team")}
            </Button>
            <Button className="secondary" onClick={() => setDialog("join")}>
              {t("加入团队", "Join team")}
            </Button>
          </Empty>
        )}
      </div>
      {dialog === "profile" && profile && (
        <TeamMemberProfile profile={profile} onClose={() => setDialog(undefined)} />
      )}
      {(dialog === "create-team" || dialog === "join") && (
        <TeamMembershipDialog
          key={dialog}
          action={dialog}
          profile={snapshot.profile}
          onClose={() => setDialog(undefined)}
          onJoined={selectTeam}
        />
      )}
      {dialog === "groups" && (
        <Modal
          title={t("添加分组", "Add group")}
          className="team-collaboration-modal"
          onClose={() => {
            if (!busy) setDialog(undefined);
          }}
        >
          <form onSubmit={save}>
            <Field name="name" label={t("分组名称", "Group name")} max={80} />
            <div className="modal-actions">
              <Button type="button" disabled={busy} onClick={() => setDialog(undefined)}>
                {t("取消", "Cancel")}
              </Button>
              <Button type="submit" className="primary" loading={busy}>
                {t("添加", "Add")}
              </Button>
            </div>
          </form>
        </Modal>
      )}
      {dialog === "invite" && invitation && (
        <Modal
          title={t("邀请成员", "Invite member")}
          className="team-collaboration-modal"
          onClose={() => setDialog(undefined)}
        >
          <div>
            <label className="team-collaboration-field">
              <span>{t("一次性邀请码", "One-time invitation code")}</span>
              <Input
                value={invitation.code}
                readOnly
                onFocus={(event) => event.currentTarget.select()}
              />
            </label>
            {invitation.expires && (
              <p className="team-collaboration-muted">
                {t("有效期至 {0}", "Expires {0}", new Date(invitation.expires).toLocaleString())}
              </p>
            )}
            <div className="modal-actions">
              <Button type="button" onClick={() => setDialog(undefined)}>
                {t("完成", "Done")}
              </Button>
              <Button
                type="button"
                className="primary"
                onClick={() =>
                  void navigator.clipboard.writeText(invitation.code).then(
                    () => message(t("邀请码已复制", "Invitation code copied"), "success"),
                    (error: unknown) => message(errorText(error), "error"),
                  )
                }
              >
                <Copy size={15} aria-hidden="true" /> {t("复制邀请码", "Copy invitation code")}
              </Button>
            </div>
          </div>
        </Modal>
      )}
    </main>
  );
}
