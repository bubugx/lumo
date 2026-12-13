import { useState } from "react";
import { View, Text } from "react-native";
import { deviceTaskStatus, type DeviceTask } from "@lumo/protocol/coordination";
import { connection } from "./connection";
import { deviceCoordinator } from "./device-coordination";
import { Action } from "./MobileControls";
import { MarkdownMessage } from "./MarkdownMessage";
import { styles } from "./mobile-styles";
import Ionicons from "./MobileIcon";
import { colors } from "./mobile-theme";

export function DeviceTaskReply({
  task,
  onOpen,
}: {
  task: DeviceTask;
  onOpen: (deviceId: string, sessionId: string) => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const state = connection.snapshotFor(task.deviceId);
  const session = state?.snapshot.sessions.find((item) => item.id === task.sessionId);
  const reply = session?.messages.findLast((message) => message.role === "assistant");
  const text = task.result || reply?.text;
  const perform = async (action: () => Promise<unknown>) => {
    setError("");
    setBusy(true);
    try {
      await action();
    } catch (error) {
      setError(error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(false);
    }
  };
  return (
    <View style={styles.message}>
      <View style={styles.messageBy}>
        <View style={styles.messageAvatar}>
          <Ionicons name="desktop-outline" size={16} color={colors.accent} />
        </View>
        <Text numberOfLines={1} style={styles.messageName}>
          {task.deviceName}
        </Text>
        <Text style={styles.smallMuted}>{deviceTaskStatus(task, state)}</Text>
      </View>
      {!!text && <MarkdownMessage text={text} assistant />}
      {!!(error || task.error) && (
        <Text style={styles.smallMuted} accessibilityRole="alert">
          {error || task.error}
        </Text>
      )}
      {!!task.resultTruncated && (
        <Text style={styles.smallMuted}>打开执行会话可查看完整结果。</Text>
      )}
      <View style={styles.inlineActions}>
        {task.sessionId && (
          <Action
            secondary
            compact
            title={task.status === "approval" ? "查看审批" : "打开执行会话"}
            onPress={() => onOpen(task.deviceId, task.sessionId!)}
          />
        )}
        {task.status === "uncertain" && (
          <Action
            secondary
            compact
            title="核对任务"
            disabled={busy}
            onPress={() => void perform(() => deviceCoordinator.reconcile(task.id))}
          />
        )}
        {task.sessionId && ["running", "approval"].includes(task.status) && (
          <Action
            secondary
            compact
            title="停止任务"
            disabled={busy}
            onPress={() => void perform(() => deviceCoordinator.stop(task.id))}
          />
        )}
      </View>
    </View>
  );
}
