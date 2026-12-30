import { compactControl } from "./mobile-control-size";
import { NavigationModal } from "./NavigationModal";
import { localize } from "./mobile-copy";
import React, { useEffect, useRef, useState } from "react";
import { View, Text, Pressable, ActivityIndicator, ScrollView } from "react-native";
import * as Crypto from "expo-crypto";
import { connection, type MobileSession } from "./connection";
import { Glass, Action } from "./MobileControls";
import { FieldInput } from "./MobileFormControls";
import { useMobileTheme } from "./mobile-theme";
import { useMobileStyles } from "./mobile-styles";
import Ionicons from "./MobileIcon";
import type { OutgoingMessage } from "./outgoing-message";
type Item = NonNullable<MobileSession["queuedMessages"]>[number];
type Editor = { item: Item; owner: string; text: string; contentVersion?: string };
export function TaskQueue({
  session,
  connected,
  pending = [],
}: {
  session?: MobileSession;
  connected: boolean;
  pending?: OutgoingMessage[];
}) {
  const { colors } = useMobileTheme();
  const styles = useMobileStyles();
  const [expanded, setExpanded] = useState(false);
  const [editor, setEditor] = useState<Editor | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [leaseLost, setLeaseLost] = useState(false);
  const deviceId = connection.state.activeDeviceId || "";
  const ownerScope = `${deviceId}:${session?.id}`;
  const currentScope = useRef(ownerScope);
  const scopeGeneration = useRef(0);
  if (currentScope.current !== ownerScope) {
    currentScope.current = ownerScope;
    scopeGeneration.current++;
  }
  const currentEditor = useRef(editor);
  currentEditor.current = editor;
  const lastEpoch = useRef(connection.state.connectionEpoch);
  const mounted = useRef(true),
    activeSession = useRef(session?.id);
  activeSession.current = session?.id;
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  useEffect(() => {
    setEditor(null);
    setExpanded(false);
    setNotice("");
    setLeaseLost(false);
  }, [session?.id]);
  useEffect(() => {
    const changed = lastEpoch.current !== connection.state.connectionEpoch;
    lastEpoch.current = connection.state.connectionEpoch;
    if ((!connected || changed) && currentEditor.current) {
      setLeaseLost(true);
      setNotice(
        localize(
          "连接已中断，编辑草稿已保留。恢复后请重新确认编辑权限，再保存。",
          "Connection interrupted. Your draft is saved. Reconnect and confirm editing access before saving.",
        ),
      );
    }
  }, [connected, connection.state.connectionEpoch]);
  const items = session?.queuedMessages || [];
  useEffect(() => {
    if (editor && !items.some((m) => m.id === editor.item.id)) setEditor(null);
  }, [items, editor?.item.id]);
  const request = (action: string, item: Item, extra = {}) =>
    connection.requestToDevice<{
      ok: boolean;
      text?: string;
      revision?: number;
      contentVersion?: string;
    }>(deviceId, "manage_queue", {
      sessionId: session!.id,
      action,
      messageId: item.id,
      revision: item.revision,
      ...extra,
    });
  useEffect(() => {
    if (!editor || !session || !connected || leaseLost) return;
    const sessionId = session.id,
      messageId = editor.item.id,
      owner = editor.owner;
    const timer = setInterval(() => {
      void connection
        .requestToDevice(deviceId, "manage_queue", {
          sessionId,
          messageId,
          action: "lease",
          revision: editor.item.revision,
          owner,
          editing: true,
        })
        .catch((error) => {
          if (
            !mounted.current ||
            currentScope.current !== ownerScope ||
            currentEditor.current?.owner !== owner
          )
            return;
          setLeaseLost(true);
          setNotice(
            localize(
              "编辑权限续期未确认，草稿已保留。请重新确认编辑权限后保存。{1}",
              "Editing access renewal is unconfirmed. Your draft is saved. Confirm editing access before saving. {1}",
              (error as Error).message,
            ),
          );
        });
    }, 30000);
    return () => {
      clearInterval(timer);
      void connection
        .requestToDevice(deviceId, "manage_queue", {
          sessionId,
          messageId,
          action: "lease",
          owner,
          editing: false,
        })
        .catch(() => {});
    };
  }, [editor?.item.id, editor?.owner, session?.id, connected, leaseLost]);
  const begin = async (item: Item) => {
    if (!connected || !session || busy) return;
    const owner = "mobile:" + Crypto.randomUUID(),
      sessionId = session.id;
    const scope = ownerScope,
      version = scopeGeneration.current;
    setNotice("");
    setBusy(true);
    try {
      await request("lease", item, { owner, editing: true });
      const data = await request("read", item);
      if (
        !mounted.current ||
        activeSession.current !== sessionId ||
        currentScope.current !== scope ||
        scopeGeneration.current !== version ||
        connection.state.activeDeviceId !== deviceId
      ) {
        await connection.requestToDevice(deviceId, "manage_queue", {
          sessionId,
          messageId: item.id,
          action: "lease",
          owner,
          editing: false,
        });
        return;
      }
      setLeaseLost(false);
      setEditor({
        item: { ...item, revision: data.revision ?? item.revision },
        owner,
        text: data.text || "",
        contentVersion: data.contentVersion,
      });
    } catch (error) {
      void connection
        .requestToDevice(deviceId, "manage_queue", {
          sessionId,
          messageId: item.id,
          action: "lease",
          owner,
          editing: false,
        })
        .catch(() => {});
      if (mounted.current && currentScope.current === scope && scopeGeneration.current === version)
        setNotice((error as Error).message);
    } finally {
      if (mounted.current) setBusy(false);
    }
  };
  const act = async (action: string, item: Item) => {
    if (!connected || busy || (action === "edit" && leaseLost)) return;
    const scope = ownerScope,
      version = scopeGeneration.current;
    setNotice("");
    setBusy(true);
    try {
      await request(
        action,
        item,
        action === "edit" ? { text: editor?.text, contentVersion: editor?.contentVersion } : {},
      );
      if (
        action === "edit" &&
        currentScope.current === scope &&
        scopeGeneration.current === version
      )
        setEditor(null);
    } catch (error) {
      if (mounted.current && currentScope.current === scope && scopeGeneration.current === version)
        setNotice(
          localize(
            "操作结果尚未确认，请核对任务后手动重试。{1}",
            "The result is unconfirmed. Review the task before trying again. {1}",
            (error as Error).message,
          ),
        );
    } finally {
      if (mounted.current) setBusy(false);
    }
  };
  const confirmLease = async () => {
    if (!connected || !editor || busy) return;
    const scope = ownerScope,
      version = scopeGeneration.current,
      owner = editor.owner;
    setBusy(true);
    try {
      await request("lease", editor.item, { owner, editing: true });
      if (
        mounted.current &&
        currentScope.current === scope &&
        scopeGeneration.current === version &&
        currentEditor.current?.owner === owner
      ) {
        setLeaseLost(false);
        setNotice("");
      }
    } catch (error) {
      if (
        mounted.current &&
        currentScope.current === scope &&
        scopeGeneration.current === version &&
        currentEditor.current?.owner === owner
      )
        setNotice(
          localize(
            "编辑权限未确认，草稿已保留。{1}",
            "Editing access is unconfirmed. Your draft is saved. {1}",
            (error as Error).message,
          ),
        );
    } finally {
      if (mounted.current && currentScope.current === scope && scopeGeneration.current === version)
        setBusy(false);
    }
  };
  if (!session || (!items.length && !pending.length)) return null;
  return (
    <View style={styles.composerAttachment}>
      <View style={{ paddingVertical: 4 }}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={localize("待执行任务队列", "Task queue")}
          accessibilityState={{ expanded }}
          aria-expanded={expanded}
          onPress={() => setExpanded((v) => !v)}
          style={{
            flexDirection: "row",
            alignItems: "center",
            gap: 8,
            minHeight: compactControl.targetSize,
          }}
        >
          <Ionicons name="list-outline" size={18} color={colors.accent} />
          <Text style={[styles.contextText, { flex: 1 }]}>
            {localize("待执行任务 ·", "Task queue ·")}{" "}
            {(session.queueCount || items.length) + pending.length}
          </Text>
          {busy && <ActivityIndicator size="small" color={colors.accent} />}
          <Ionicons
            name={expanded ? "chevron-up" : "chevron-down"}
            size={16}
            color={colors.muted}
          />
        </Pressable>
        {!!notice && !editor && (
          <Text accessibilityRole="alert" style={styles.smallMuted}>
            {notice}
          </Text>
        )}
        {session.queuePaused && (
          <Text accessibilityRole="text" style={styles.smallMuted}>
            {session.queueDetail ||
              localize(
                "队列已暂停，点击任务旁的发送按钮继续",
                "The queue is paused. Tap Send beside a task to continue.",
              )}
          </Text>
        )}
        {pending.map((turn) => (
          <View
            key={turn.id}
            accessibilityLabel={localize("正在加入待执行队列", "Adding to task queue")}
            style={{ flexDirection: "row", alignItems: "center", gap: 8, paddingVertical: 8 }}
          >
            <ActivityIndicator size="small" color={colors.accent} />
            <View style={{ flex: 1, minWidth: 0 }}>
              <Text numberOfLines={1} ellipsizeMode="tail" style={styles.contextText}>
                {turn.text || localize("附件任务", "Task with attachments")}
              </Text>
              <Text style={styles.smallMuted}>
                {turn.accepted
                  ? localize("已接收，正在同步队列…", "Received · Syncing queue…")
                  : localize("正在加入待执行队列…", "Adding to task queue…")}
              </Text>
            </View>
          </View>
        ))}
        {expanded && (
          <ScrollView style={{ maxHeight: 180 }} keyboardShouldPersistTaps="handled">
            {items.map((item, index) => (
              <View
                key={item.id}
                style={{
                  flexDirection: "row",
                  alignItems: "center",
                  gap: 4,
                  paddingVertical: 4,
                }}
              >
                <Text style={styles.smallMuted}>{index + 1}</Text>
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={
                    (item.pluginPush
                      ? localize("插件事件：", "Plugin event:")
                      : localize("编辑待执行任务：", "Edit queued task:")) + item.text.slice(0, 60)
                  }
                  disabled={busy || !connected || !!item.pluginPush}
                  onPress={() => void begin(item)}
                  style={{ flex: 1, minWidth: 0, paddingHorizontal: 6, paddingVertical: 8 }}
                >
                  <Text numberOfLines={1} ellipsizeMode="tail" style={styles.contextText}>
                    {item.text ||
                      item.attachments?.map((a) => a.name).join("、") ||
                      localize("附件任务", "Task with attachments")}
                  </Text>
                </Pressable>
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={localize(
                    "立即发送此任务作为引导",
                    "Send this task now as guidance",
                  )}
                  disabled={busy || !connected}
                  onPress={() => void act("send", item)}
                  style={styles.iconButton}
                >
                  <Ionicons name="arrow-up" size={18} color={colors.accent} />
                </Pressable>
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={localize("移除待执行任务", "Remove queued task")}
                  disabled={busy || !connected}
                  onPress={() => void act("remove", item)}
                  style={styles.iconButton}
                >
                  <Ionicons name="trash-outline" size={18} color={colors.muted} />
                </Pressable>
              </View>
            ))}
            {(session.queueCount || 0) > items.length && (
              <Text style={styles.smallMuted}>
                {localize("还有", "Plus")} {(session.queueCount || 0) - items.length}{" "}
                {localize("个任务，可在客户端查看", "more tasks on the desktop app")}
              </Text>
            )}
          </ScrollView>
        )}
      </View>
      <NavigationModal
        visible={!!editor}
        transparent
        animationType="fade"
        onRequestClose={() => {
          if (!busy) setEditor(null);
        }}
      >
        <View
          style={{
            flex: 1,
            backgroundColor: colors.scrim,
            alignItems: "center",
            justifyContent: "center",
            padding: 20,
          }}
        >
          <Glass style={{ width: "100%", maxWidth: 520, padding: 20 }}>
            <Text style={styles.approvalTitle}>
              {localize("编辑待执行任务", "Edit queued task")}
            </Text>
            <FieldInput
              multiline
              value={editor?.text || ""}
              maxLength={100000}
              onChangeText={(text) => setEditor((e) => (e ? { ...e, text } : e))}
              accessibilityLabel={localize("待执行任务内容", "Queued task content")}
              style={{ minHeight: 140 }}
              maxContentHeight={280}
            />
            {!!editor?.item.attachments?.length && (
              <Text style={styles.smallMuted}>
                {localize("保留附件：", "Keep attachments:")}
                {editor.item.attachments.map((a) => a.name).join("、")}
              </Text>
            )}
            {!!notice && (
              <Text accessibilityRole="alert" style={styles.smallMuted}>
                {notice}
              </Text>
            )}
            {leaseLost && (
              <Action
                secondary
                title={localize("重新确认编辑权限", "Confirm editing access again")}
                disabled={!connected || busy}
                onPress={() => void confirmLease()}
              />
            )}
            <View style={{ flexDirection: "row", gap: 12, marginTop: 16 }}>
              <Action
                secondary
                title={localize("取消", "Cancel")}
                disabled={busy}
                onPress={() => setEditor(null)}
              />
              <Action
                title={localize("保存任务", "Save task")}
                disabled={
                  leaseLost ||
                  !connected ||
                  busy ||
                  (!editor?.text.trim() && !editor?.item.attachments?.length)
                }
                onPress={() => {
                  if (editor) void act("edit", editor.item);
                }}
              />
            </View>
          </Glass>
        </View>
      </NavigationModal>
    </View>
  );
}
