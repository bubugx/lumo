import React, { useEffect, useRef, useState } from "react";
import {
  View,
  Text,
  Pressable,
  ScrollView,
  ActivityIndicator,
  TextInput,
  useWindowDimensions,
} from "react-native";
import { connection, type MobileSession } from "./connection";
import { colors } from "./mobile-theme";
import { styles } from "./mobile-styles";
import Ionicons from "./MobileIcon";
const labels: Record<string, string> = {
  active: "协作中",
  paused: "已暂停",
  waiting: "待补充",
  complete: "已完成",
  error: "执行失败",
  pending: "待执行",
  running: "执行中",
  completed: "已完成",
  cancelled: "已停止",
  superseded: "已调整",
};
export function TeamTasks({ session, connected }: { session?: MobileSession; connected: boolean }) {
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
        setError(`操作结果尚未确认，请核对团队状态后手动重试。${(error as Error).message}`);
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
            accessibilityLabel="团队任务清单"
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
              团队 · {labels[team.status] || "协作任务"} · {team.completedCount}/{team.taskCount}
              {team.interaction ? " · 待确认" : ""}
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
              accessibilityLabel={team.status === "active" ? "暂停团队协作" : "继续团队协作"}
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
          accessibilityLabel="团队执行详情"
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
              accessibilityLabel="成员工作状态"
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
                  设备离线 · 显示上次同步状态
                </Text>
              )}
              <View
                style={{ flexDirection: "row", gap: 6, paddingVertical: 10 }}
                accessibilityLabel="执行阶段"
              >
                {["规划分工", "成员执行", "交付复核"].map((name, index) => (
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
                    {member.name} · {member.label} · {member.completed}/{member.total} 项完成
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
                        {task.name} · {labels[task.status] || "待执行"}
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
                    显示最近 {team.tasks.length} 项，完整历史可在电脑查看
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
                      ? "最近复核通过"
                      : team.review.verdict === "changes_requested"
                        ? "最近复核要求返工"
                        : "最近复核存在阻塞"}{" "}
                    · 返工 {team.reworkRounds || 0}/{team.maxReworkRounds ?? 2} 轮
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
        setError(`操作结果尚未确认，请核对团队状态后手动重试。${(e as Error).message}`);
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
      accessibilityLabel="团队需要你的确认"
      style={{ gap: 10, paddingTop: 12, paddingBottom: 6 }}
    >
      <Text style={{ color: colors.text, fontWeight: "600" }}>
        {question ? "确认需求后继续" : "补充团队角色"}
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
      <TextInput
        accessibilityLabel="团队确认回答"
        value={answer}
        onChangeText={setAnswer}
        placeholder={question ? "输入需求细节" : "补充说明（可选）"}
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
        ? button("确认并继续", true)
        : request.kind === "create_role"
          ? button("创建并加入群聊", true)
          : request.roleIds.map((id) => button("确认加入角色", true, id))}
      {!question && button("暂不加入，调整方案", false)}
      {busy && <ActivityIndicator color={colors.accent} />}
    </View>
  );
}
