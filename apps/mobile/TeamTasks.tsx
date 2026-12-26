import { ThemedTextInput } from "./MobileControls";
import { localize } from "./mobile-copy";
import React, { useEffect, useRef, useState } from "react";
import {
  View,
  Text,
  Pressable,
  ScrollView,
  ActivityIndicator,
  useWindowDimensions,
} from "react-native";
import { connection, type MobileSession } from "./connection";
import { useMobileTheme } from "./mobile-theme";
import { useMobileStyles } from "./mobile-styles";
import Ionicons from "./MobileIcon";
const labels: Record<string, string> = {
  get active() {
    return localize("协作中", "Collaborating");
  },
  get paused() {
    return localize("已暂停", "Paused");
  },
  get waiting() {
    return localize("待补充", "Needs more details");
  },
  get complete() {
    return localize("已完成", "Completed");
  },
  get error() {
    return localize("执行失败", "Execution failed");
  },
  get pending() {
    return localize("待执行", "Ready to run");
  },
  get running() {
    return localize("执行中", "Running");
  },
  get completed() {
    return localize("已完成", "Completed");
  },
  get cancelled() {
    return localize("已停止", "Stopped");
  },
  get superseded() {
    return localize("已调整", "Revised");
  },
};
export function TeamTasks({ session, connected }: { session?: MobileSession; connected: boolean }) {
  const { colors } = useMobileTheme();
  const styles = useMobileStyles();
  const { height } = useWindowDimensions();
  const [expanded, setExpanded] = useState(false),
    [busy, setBusy] = useState(false);
  useEffect(() => {
    setExpanded(false);
  }, [session?.id, session?.teamRun?.id]);
  useEffect(() => {
    if (session?.teamRun?.interaction?.id) setExpanded(true);
  }, [session?.id, session?.teamRun?.interaction?.id]);
  const [error, setError] = useState("");
  const identity = `${connection.state.activeDeviceId}:${session?.id}:${session?.teamRun?.id}`;
  const current = useRef(identity);
  const generation = useRef(0);
  if (current.current !== identity) {
    current.current = identity;
    generation.current++;
  }
  useEffect(() => {
    setError("");
  }, [identity]);
  const team = session?.teamRun;
  if (!team || !session) return null;
  const control = async (action: string) => {
    if (!connected || busy) return;
    const owner = identity,
      version = generation.current;
    setError("");
    setBusy(true);
    try {
      await connection.request("manage_team", {
        sessionId: session.id,
        teamId: team.id,
        action,
      });
    } catch (error) {
      if (current.current === owner && generation.current === version)
        setError(
          localize(
            "操作结果尚未确认，请核对团队状态后手动重试。{1}",
            "The result is unconfirmed. Review the team's status before trying again. {1}",
            (error as Error).message,
          ),
        );
    } finally {
      setBusy(false);
    }
  };
  return (
    <View style={styles.composerAttachment}>
      {!!error && (
        <Text accessibilityRole="alert" style={styles.smallMuted}>
          {error}
        </Text>
      )}
      <View style={{ paddingVertical: 4 }}>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={localize("团队任务清单", "Team task list")}
            accessibilityState={{ expanded }}
            aria-expanded={expanded}
            onPress={() => setExpanded((v) => !v)}
            style={{
              flex: 1,
              minHeight: 44,
              flexDirection: "row",
              alignItems: "center",
              gap: 8,
            }}
          >
            <Ionicons name="people-outline" size={18} color={colors.accent} />
            <Text style={[styles.contextText, { flex: 1 }]} numberOfLines={1}>
              {localize("团队 ·", "Team ·")}{" "}
              {labels[team.status] || localize("协作任务", "Team tasks")} · {team.completedCount}/
              {team.taskCount}
              {team.interaction ? localize(" · 待确认", " · Awaiting confirmation") : ""}
            </Text>
            <Ionicons
              name={expanded ? "chevron-up" : "chevron-down"}
              size={16}
              color={colors.muted}
            />
          </Pressable>
          {team.hostManaged && (team.status === "active" || team.status === "paused") && (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={
                team.status === "active"
                  ? localize("暂停团队协作", "Pause team")
                  : localize("继续团队协作", "Resume team")
              }
              disabled={!connected || busy}
              onPress={() => void control(team.status === "active" ? "pause" : "resume")}
              style={{
                minWidth: 44,
                minHeight: 44,
                alignItems: "center",
                justifyContent: "center",
                opacity: connected ? 1 : 0.4,
              }}
            >
              {busy ? (
                <ActivityIndicator size="small" color={colors.accent} />
              ) : (
                <Ionicons
                  name={team.status === "active" ? "pause" : "play"}
                  size={18}
                  color={colors.accent}
                />
              )}
            </Pressable>
          )}
        </View>
        <ScrollView
          accessibilityLabel={localize("团队执行详情", "Team execution details")}
          style={{ maxHeight: Math.min(280, height * 0.3), display: expanded ? "flex" : "none" }}
          keyboardShouldPersistTaps="handled"
          nestedScrollEnabled
        >
          {team.interaction && (
            <TeamDecision key={team.interaction.id} session={session} connected={connected} />
          )}
          {!!team.members?.length && (
            <ScrollView
              horizontal
              showsHorizontalScrollIndicator={false}
              style={{ marginTop: 6 }}
              contentContainerStyle={{ gap: 6 }}
              accessibilityLabel={localize("成员工作状态", "Team member status")}
            >
              {team.members.map((member) => (
                <View
                  key={member.roleId}
                  style={{
                    flexDirection: "row",
                    alignItems: "center",
                    gap: 6,
                    paddingHorizontal: 9,
                    minHeight: 44,
                    borderWidth: 1,
                    borderColor: colors.border,
                    borderRadius: 8,
                  }}
                >
                  {connected && ["working", "thinking", "connecting"].includes(member.state) ? (
                    <ActivityIndicator size="small" color={colors.accent} />
                  ) : (
                    <Ionicons
                      name={
                        member.state === "completed"
                          ? "checkmark-circle-outline"
                          : member.state === "error" || member.state === "approval"
                            ? "alert-circle-outline"
                            : "ellipse-outline"
                      }
                      size={15}
                      color={colors.muted}
                    />
                  )}
                  <Text style={[styles.contextText, { fontSize: 12 }]}>
                    {member.name} · {member.label}
                  </Text>
                </View>
              ))}
            </ScrollView>
          )}
          {expanded && (
            <View>
              {!connected && (
                <Text
                  style={[
                    styles.contextText,
                    { fontSize: 11, color: colors.muted, paddingVertical: 6 },
                  ]}
                >
                  {localize(
                    "设备离线 · 显示上次同步状态",
                    "Device offline · Showing last synced status",
                  )}
                </Text>
              )}
              <View
                style={{ flexDirection: "row", gap: 6, paddingVertical: 10 }}
                accessibilityLabel={localize("执行阶段", "Execution stage")}
              >
                {[
                  localize("规划分工", "Planning"),
                  localize("成员执行", "Team execution"),
                  localize("交付复核", "Delivery review"),
                ].map((name, index) => (
                  <Text
                    key={name}
                    style={[
                      styles.contextText,
                      {
                        flex: 1,
                        fontSize: 12,
                        textAlign: "center",
                        borderTopWidth: 2,
                        borderColor:
                          team.status === "complete" ||
                          team.tasks.some(
                            (t) =>
                              t.status === "running" &&
                              t.phase === ["plan", "work", "review"][index],
                          )
                            ? colors.accent
                            : colors.border,
                        paddingTop: 6,
                      },
                    ]}
                  >
                    {name}
                  </Text>
                ))}
              </View>
              {team.members?.map((member) => (
                <View
                  key={member.roleId}
                  style={{
                    paddingVertical: 7,
                    borderBottomWidth: 1,
                    borderColor: colors.border,
                  }}
                >
                  <Text style={[styles.contextText, { fontSize: 12 }]}>
                    {member.name} · {member.label} · {member.completed}/{member.total}{" "}
                    {localize("项完成", "completed")}
                  </Text>
                  <Text
                    style={[
                      styles.contextText,
                      { fontSize: 11, color: colors.muted, marginTop: 3 },
                    ]}
                    numberOfLines={2}
                  >
                    {member.detail}
                  </Text>
                </View>
              ))}
              {!!team.detail && (
                <Text style={[styles.contextText, { fontSize: 12, paddingBottom: 8 }]}>
                  {team.detail}
                </Text>
              )}
              <View>
                {team.tasks.map((task) => (
                  <View
                    key={task.id}
                    style={{
                      flexDirection: "row",
                      alignItems: "center",
                      gap: 8,
                      paddingVertical: 6,
                    }}
                  >
                    {task.status === "running" && connected ? (
                      <ActivityIndicator size="small" color={colors.accent} />
                    ) : (
                      <Ionicons
                        name={
                          task.status === "completed"
                            ? "checkmark-circle-outline"
                            : task.status === "error"
                              ? "alert-circle-outline"
                              : "ellipse-outline"
                        }
                        size={16}
                        color={colors.muted}
                      />
                    )}
                    <View style={{ flex: 1 }}>
                      <Text style={styles.contextText} numberOfLines={2}>
                        {task.title}
                      </Text>
                      <Text
                        style={[styles.contextText, { fontSize: 11, color: colors.muted }]}
                        numberOfLines={1}
                      >
                        {task.name} · {labels[task.status] || localize("待执行", "Ready to run")}
                      </Text>
                      {!!task.waitingReason && (
                        <Text
                          style={[
                            styles.contextText,
                            { fontSize: 11, color: colors.muted, marginTop: 3 },
                          ]}
                        >
                          {task.waitingReason}
                        </Text>
                      )}
                    </View>
                  </View>
                ))}
                {team.taskCount > team.tasks.length && (
                  <Text style={[styles.contextText, { fontSize: 11, color: colors.muted }]}>
                    {localize("显示最近", "Showing the latest")} {team.tasks.length}{" "}
                    {localize(
                      "项，完整历史可在电脑查看",
                      "items. See the full history on your computer.",
                    )}
                  </Text>
                )}
              </View>
              {team.review && (
                <View
                  style={{
                    marginTop: 10,
                    borderTopWidth: 1,
                    borderColor: colors.border,
                    paddingTop: 8,
                  }}
                >
                  <Text style={[styles.contextText, { fontSize: 12 }]}>
                    {team.review.verdict === "pass"
                      ? localize("最近复核通过", "Latest review passed")
                      : team.review.verdict === "changes_requested"
                        ? localize("最近复核要求返工", "Latest review requested changes")
                        : localize("最近复核存在阻塞", "Latest review is blocked")}{" "}
                    {localize("· 返工", "· Rework:")} {team.reworkRounds || 0}/
                    {team.maxReworkRounds ?? 2} {localize("轮", "rounds")}
                  </Text>
                  {team.review.evidence.map((item, index) => (
                    <Text
                      key={index}
                      style={[
                        styles.contextText,
                        { fontSize: 11, color: colors.muted, marginTop: 5 },
                      ]}
                    >
                      {index + 1}. {item}
                    </Text>
                  ))}
                </View>
              )}
            </View>
          )}
        </ScrollView>
      </View>
    </View>
  );
}

function TeamDecision({ session, connected }: { session: MobileSession; connected: boolean }) {
  const { colors } = useMobileTheme();
  const styles = useMobileStyles();
  const request = session.teamRun!.interaction!,
    [answer, setAnswer] = useState(""),
    [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const identity = `${connection.state.activeDeviceId}:${session.id}:${request.id}`;
  const current = useRef(identity);
  const generation = useRef(0);
  if (current.current !== identity) {
    current.current = identity;
    generation.current++;
  }
  const question = request.kind === "question";
  const respond = async (approve: boolean, roleId?: string) => {
    if (!connected || busy) return;
    const owner = identity,
      version = generation.current;
    setError("");
    setBusy(true);
    try {
      await connection.request("manage_team", {
        sessionId: session.id,
        teamId: session.teamRun!.id,
        action: "respond",
        interactionId: request.id,
        answer,
        approve,
        roleId,
        agentId: session.agentId,
      });
    } catch (e) {
      if (current.current === owner && generation.current === version)
        setError(
          localize(
            "操作结果尚未确认，请核对团队状态后手动重试。{1}",
            "The result is unconfirmed. Review the team's status before trying again. {1}",
            (e as Error).message,
          ),
        );
    } finally {
      setBusy(false);
    }
  };
  const button = (label: string, approve: boolean, roleId?: string) => (
    <Pressable
      key={roleId || label}
      accessibilityRole="button"
      accessibilityLabel={label}
      disabled={!connected || busy || (question && !answer.trim())}
      onPress={() => void respond(approve, roleId)}
      style={{
        padding: 11,
        borderRadius: 9,
        backgroundColor: colors.surface,
        borderColor: colors.border,
        borderWidth: 1,
        opacity: busy ? 0.5 : 1,
      }}
    >
      <Text style={{ color: colors.text }}>{label}</Text>
    </Pressable>
  );
  return (
    <View
      accessibilityLabel={localize("团队需要你的确认", "The team needs your confirmation")}
      style={{ gap: 10, paddingTop: 12, paddingBottom: 6 }}
    >
      <Text style={{ color: colors.text, fontWeight: "600" }}>
        {question
          ? localize("确认需求后继续", "Confirm requirements to continue")
          : localize("补充团队角色", "Add team roles")}
      </Text>
      {!!error && (
        <Text accessibilityRole="alert" style={styles.smallMuted}>
          {error}
        </Text>
      )}
      <Text style={{ color: colors.text, lineHeight: 22 }}>{request.question}</Text>
      {question &&
        request.options.map((option) => (
          <Pressable
            key={option}
            onPress={() => setAnswer(option)}
            style={{
              padding: 10,
              borderColor: colors.border,
              borderWidth: 1,
              borderRadius: 8,
            }}
          >
            <Text style={{ color: colors.text }}>{option}</Text>
          </Pressable>
        ))}
      {request.draft && (
        <Text style={{ color: colors.muted, lineHeight: 21 }}>
          {request.draft.name}：{request.draft.identity}
        </Text>
      )}
      <ThemedTextInput
        accessibilityLabel={localize("团队确认回答", "Team confirmation response")}
        value={answer}
        onChangeText={setAnswer}
        placeholder={
          question
            ? localize("输入需求细节", "Enter requirement details")
            : localize("补充说明（可选）", "Additional details (optional)")
        }
        placeholderTextColor={colors.muted}
        multiline
        maxLength={12000}
        style={{
          minHeight: 64,
          padding: 10,
          color: colors.text,
          borderColor: colors.border,
          borderWidth: 1,
          borderRadius: 8,
          textAlignVertical: "top",
        }}
      />
      {question
        ? button(localize("确认并继续", "Confirm and continue"), true)
        : request.kind === "create_role"
          ? button(localize("创建并加入群聊", "Create and join group chat"), true)
          : request.roleIds.map((id) =>
              button(localize("确认加入角色", "Confirm roles"), true, id),
            )}
      {!question && button(localize("暂不加入，调整方案", "Revise the plan before joining"), false)}
      {busy && <ActivityIndicator color={colors.accent} />}
    </View>
  );
}
