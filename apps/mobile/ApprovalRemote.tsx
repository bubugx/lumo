import React, { useEffect, useRef, useState } from "react";
import { View, Text, TextInput, Pressable } from "react-native";
import type { RemoteApproval } from "@lumo/protocol/remote-types";
import { connection } from "./connection";
import { Glass, Action } from "./MobileControls";
import { colors } from "./mobile-theme";
import { styles } from "./mobile-styles";
import { approvalResponseIssue } from "./session-sync";
export function ApprovalRemote({
  sessionId,
  messageId,
  approval,
  connected = connection.state.status === "connected",
}: {
  sessionId: string;
  messageId: string;
  approval: RemoteApproval;
  connected?: boolean;
}) {
  const [answers, setAnswers] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const identity = `${connection.state.activeDeviceId}:${sessionId}:${messageId}:${approval.id}`;
  const current = useRef(identity);
  const generation = useRef(0);
  if (current.current !== identity) {
    current.current = identity;
    generation.current++;
  }
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const raw = Array.isArray(approval.input?.questions) ? approval.input.questions : [];
  const questions = raw.length
    ? raw.map((q: any, i: number) => ({
        id: String(q.id || q.question || q.header || i),
        title: String(q.question || q.header || "你的选择"),
        options: Array.isArray(q.options)
          ? q.options.map((o: any) => (typeof o === "string" ? o : o.label))
          : [],
      }))
    : [{ id: "answer", title: approval.title || "请补充信息", options: [] }];
  const respond = async (allow: boolean) => {
    if (!connected || busy) return;
    const deviceId = connection.state.activeDeviceId;
    if (!deviceId) return;
    const owner = identity,
      version = generation.current;
    setError("");
    setBusy(true);
    try {
      await connection.request("respond_approval", {
        sessionId,
        messageId,
        approvalId: approval.id,
        allow,
        answer: approval.question ? JSON.stringify(answers) : undefined,
      });
    } catch (e) {
      if (!mounted.current || current.current !== owner || generation.current !== version) return;
      const issue = approvalResponseIssue(e);
      setError(issue.message);
      if (issue.rejected) {
        await connection
          .viewSession(deviceId, sessionId, true)
          .then((applied) => {
            if (!applied) throw Error("审批状态读取已被更新的会话取代");
          })
          .catch(() => {
            if (mounted.current && current.current === owner && generation.current === version)
              setError("这条审批的状态已变化，未重复提交。最新状态暂时无法读取，请重新同步会话。");
          });
      }
    } finally {
      if (mounted.current && current.current === owner && generation.current === version)
        setBusy(false);
    }
  };
  const command = approval.command || approval.input?.command;
  return (
    <Glass style={styles.approval}>
      <Text style={styles.approvalTitle}>
        {approval.question
          ? "需要你补充信息"
          : approval.title?.includes("/request")
            ? "授权 Agent 操作"
            : approval.title || "需要你的确认"}
      </Text>
      {approval.question ? (
        questions.map((q) => (
          <View key={q.id} style={{ marginVertical: 10 }}>
            <Text style={styles.approvalBody}>{q.title}</Text>
            <View style={styles.choiceList}>
              {q.options.map((o: string) => (
                <Pressable
                  key={o}
                  onPress={() => setAnswers((a) => ({ ...a, [q.id]: o }))}
                  style={[styles.choice, answers[q.id] === o && styles.choiceActive]}
                >
                  <Text style={styles.choiceText}>{o}</Text>
                </Pressable>
              ))}
            </View>
            <TextInput
              value={answers[q.id] || ""}
              onChangeText={(text) => setAnswers((a) => ({ ...a, [q.id]: text }))}
              placeholder="输入你的回答…"
              placeholderTextColor={colors.muted}
              style={styles.linkInput}
            />
          </View>
        ))
      ) : (
        <View style={{ gap: 6 }}>
          {!!approval.description && (
            <Text selectable style={styles.approvalBody}>
              {approval.description}
            </Text>
          )}
          {!!command && (
            <Text selectable style={[styles.approvalBody, { fontFamily: "monospace" }]}>
              {Array.isArray(command) ? command.join(" ") : command}
            </Text>
          )}
          {!approval.description && !command && (
            <Text style={styles.approvalBody}>Agent 未提供操作目标。</Text>
          )}
        </View>
      )}
      {!!error && (
        <Text accessibilityRole="alert" style={styles.approvalBody}>
          {error}
        </Text>
      )}
      <View style={styles.inlineActions}>
        <Action
          secondary
          title={approval.question ? "取消" : "拒绝"}
          disabled={busy || !connected}
          onPress={() => void respond(false)}
        />
        <Action
          title={approval.question ? "提交回答" : "允许"}
          disabled={
            busy ||
            !connected ||
            (approval.question && questions.some((q) => !answers[q.id]?.trim()))
          }
          onPress={() => void respond(true)}
        />
      </View>
    </Glass>
  );
}
