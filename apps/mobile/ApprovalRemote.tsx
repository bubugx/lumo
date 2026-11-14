import React, { useState } from "react";
import { View, Text, TextInput, Pressable } from "react-native";
import { connection, type MobileSession } from "./connection";
import { Glass, Action } from "./MobileControls";
import { colors, warn } from "./mobile-theme";
import { styles } from "./mobile-styles";
export function ApprovalRemote({
  sessionId,
  message,
}: {
  sessionId: string;
  message: MobileSession["messages"][number];
}) {
  const approval = message.approval!;
  const [answers, setAnswers] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const raw = Array.isArray(approval.input?.questions)
    ? approval.input.questions
    : [];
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
    setBusy(true);
    try {
      await connection.request("respond_approval", {
        sessionId,
        messageId: message.id,
        allow,
        answer: approval.question ? JSON.stringify(answers) : undefined,
      });
    } catch (e) {
      warn((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const command = approval.input?.command;
  return (
    <Glass style={styles.approval}>
      <Text style={styles.approvalTitle}>
        {approval.question
          ? "需要你补充信息"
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
                  style={[
                    styles.choice,
                    answers[q.id] === o && styles.choiceActive,
                  ]}
                >
                  <Text style={styles.choiceText}>{o}</Text>
                </Pressable>
              ))}
            </View>
            <TextInput
              value={answers[q.id] || ""}
              onChangeText={(text) =>
                setAnswers((a) => ({ ...a, [q.id]: text }))
              }
              placeholder="输入你的回答…"
              placeholderTextColor={colors.muted}
              style={styles.linkInput}
            />
          </View>
        ))
      ) : (
        <Text style={styles.approvalBody}>
          {approval.description ||
            (Array.isArray(command) ? command.join(" ") : command) ||
            "Agent 请求执行下一步操作"}
        </Text>
      )}
      <View style={styles.inlineActions}>
        <Action
          secondary
          title={approval.question ? "取消" : "拒绝"}
          disabled={busy}
          onPress={() => void respond(false)}
        />
        <Action
          title={approval.question ? "提交回答" : "允许"}
          disabled={
            busy ||
            (approval.question && questions.some((q) => !answers[q.id]?.trim()))
          }
          onPress={() => void respond(true)}
        />
      </View>
    </Glass>
  );
}
