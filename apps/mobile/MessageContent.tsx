import { ArtifactScope } from "./ArtifactViewer";
import React, { useState, useEffect, useRef } from "react";
import { View, Text, Pressable, ActivityIndicator, ScrollView, Platform } from "react-native";
import Ionicons from "./MobileIcon";
import {
  activityDetails,
  activityLabel,
  activityRunning,
  activityFailed,
} from "@lumo/protocol/activity";
import { MarkdownMessage, markdownExcerpt } from "./MarkdownMessage";
import { styles } from "./mobile-styles";
import { colors } from "./mobile-theme";
import { connection, type MobileSession } from "./connection";
import { MessageImage } from "./MessageImage";
import { MessageChanges } from "./MessageChanges";
import { conversationCache } from "./conversation-cache";
import { messageFailureText, stoppedPendingRecord } from "@lumo/protocol/message-text";

type MessageBlock = NonNullable<MobileSession["messages"][number]["blocks"]>[number];

function ProcessItem({
  block,
  sessionId,
  messageId,
  assistant = false,
  messageStatus,
  messageStopped = false,
  mentionNames,
  compact,
}: {
  block: MessageBlock;
  sessionId: string;
  messageId: string;
  assistant?: boolean;
  messageStatus?: string;
  messageStopped?: boolean;
  mentionNames?: readonly string[];
  compact?: boolean;
}) {
  const deviceId = connection.state.activeDeviceId || "";
  const view = conversationCache.view(deviceId, sessionId);
  const expansionKey = `${messageId}:block:${block.id}`;
  const [open, setOpen] = useState(() => view.expanded.has(expansionKey));
  const scope = {
    deviceId,
    sessionId,
    messageId,
    blockId: block.id,
    version: block.contentVersion,
  };
  const sourceKey = JSON.stringify([scope, block.text, block.status, messageStatus]);
  const [loaded, setLoaded] = useState<{ key: string; text: string }>();
  const fullText = loaded?.key === sourceKey ? loaded.text : conversationCache.peek(scope);
  const full = fullText !== undefined;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const generation = useRef(0);
  useEffect(() => {
    setLoaded(undefined);
    ++generation.current;
    setBusy(false);
    setError("");
    return () => {
      ++generation.current;
    };
  }, [sourceKey]);
  const current = full ? { ...block, text: fullText } : block,
    label = { ...activityLabel(current), ...(block.summary || {}) };
  const sections = open ? activityDetails(current) : [];
  const expand = async (retry = false) => {
    if (!retry) {
      const next = !open;
      setOpen(next);
      if (next) view.expanded.add(expansionKey);
      else view.expanded.delete(expansionKey);
    }
    if (
      (!retry && open && block.type !== "text") ||
      !block.text.endsWith("…[内容已截取]") ||
      full ||
      busy
    )
      return;
    setBusy(true);
    setError("");
    const stamp = generation.current;
    try {
      const text = await conversationCache.load(scope, async () => {
        let offset = 0,
          text = "",
          revision: string | undefined;
        for (let index = 0; index < 256; index++) {
          const page = await connection.requestToDevice<{
            text: string;
            nextOffset: number | null;
            revision?: string;
          }>(deviceId, "get_message", {
            sessionId,
            messageId,
            blockId: block.id,
            offset,
            revision,
          });
          revision = page.revision;
          text += page.text;
          if (page.nextOffset === null) return text;
          if (!Number.isSafeInteger(page.nextOffset) || page.nextOffset <= offset)
            throw Error("内容读取中断，请重试");
          offset = page.nextOffset;
        }
        throw Error("内容较长，请在电脑端查看完整记录");
      });
      if (stamp === generation.current) setLoaded({ key: sourceKey, text });
    } catch (error) {
      if (stamp === generation.current) setError((error as Error).message);
    } finally {
      if (stamp === generation.current) setBusy(false);
    }
  };
  useEffect(() => {
    // Text is conversation content, so hydrate completed replies automatically.
    // Tool detail remains explicitly expandable to avoid fetching process logs.
    if (
      !full &&
      !busy &&
      !error &&
      block.type === "text" &&
      messageStatus !== "thinking" &&
      block.status !== "thinking" &&
      block.text.endsWith("…[内容已截取]")
    )
      void expand(true);
  }, [sessionId, messageId, block.id, block.text, block.status, messageStatus, full, busy, error]);
  if (block.type === "text") {
    const excerpt =
      compact && !assistant && current.textReference?.messageId
        ? markdownExcerpt(
            current.text
              .split("\n")
              .filter((line) => line.startsWith("> "))
              .map((line) => line.slice(2))
              .join("\n"),
          )
        : "";
    return (
      <View
        {...(Platform.OS === "web" && block.textReference ? { dataSet: { shareExclude: "" } } : {})}
      >
        {excerpt ? (
          <View style={styles.lumoQuotedReply}>
            <Ionicons name="arrow-undo-outline" size={13} color={colors.secondary} />
            <Text
              accessibilityLabel={`引用：${excerpt}`}
              numberOfLines={2}
              style={[styles.smallMuted, { flex: 1 }]}
            >
              {excerpt}
            </Text>
          </View>
        ) : (
          <MarkdownMessage
            text={current.text}
            assistant={assistant}
            mentionNames={mentionNames}
            readingId={JSON.stringify([messageId, block.id])}
            compact={compact}
          />
        )}
        {!!error && (
          <Pressable accessibilityRole="button" onPress={() => void expand(true)}>
            <Text style={styles.smallMuted}>{error} · 重试</Text>
          </Pressable>
        )}
        {!full && !error && block.text.endsWith("…[内容已截取]") && (
          <Pressable accessibilityRole="button" onPress={() => void expand()}>
            <Text style={styles.smallMuted}>{busy ? "读取完整内容…" : "查看完整内容"}</Text>
          </Pressable>
        )}
      </View>
    );
  }
  return (
    <View
      style={{
        marginVertical: 5,
        borderLeftWidth: 2,
        borderLeftColor: colors.border,
        paddingLeft: 10,
      }}
    >
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`${label.label}${label.detail ? ` · ${label.detail}` : ""}`}
        accessibilityState={{ expanded: open }}
        aria-expanded={open}
        onPress={() => void expand()}
        style={{ minHeight: 44, flexDirection: "row", alignItems: "center", gap: 8 }}
      >
        {!messageStopped && activityRunning(block) ? (
          <ActivityIndicator size="small" color={colors.accent} accessibilityLabel="正在执行" />
        ) : (
          <Ionicons
            name={activityFailed(block) ? "alert-circle-outline" : "checkmark-circle-outline"}
            size={16}
            color={activityFailed(block) ? colors.danger : colors.muted}
          />
        )}
        <Text
          numberOfLines={1}
          ellipsizeMode="tail"
          style={{ flex: 1, minWidth: 0, color: colors.secondary, fontSize: 13 }}
        >
          {label.label}
          {label.detail ? ` · ${label.detail}` : ""}
        </Text>
        <Ionicons name={open ? "chevron-down" : "chevron-forward"} size={16} color={colors.muted} />
      </Pressable>
      {block.image && (
        <MessageImage
          sessionId={sessionId}
          messageId={messageId}
          reference={block.id}
          version={block.contentVersion}
        />
      )}
      {open && (
        <View accessibilityLabel="执行详情">
          {busy && <ActivityIndicator color={colors.accent} accessibilityLabel="读取完整内容" />}
          {!!error && (
            <Pressable accessibilityRole="button" onPress={() => void expand(true)}>
              <Text style={styles.smallMuted}>{error} · 重试</Text>
            </Pressable>
          )}
          {!block.image &&
            sections.map((section, index) => (
              <View key={index} style={{ marginBottom: 8 }}>
                <Text style={styles.smallMuted}>{section.label}</Text>
                {label.kind === "thought" ? (
                  <MarkdownMessage text={section.text} />
                ) : (
                  <ScrollView
                    horizontal
                    style={{
                      maxHeight: 300,
                      backgroundColor: colors.rail,
                      borderRadius: 8,
                      padding: 10,
                    }}
                  >
                    <ScrollView nestedScrollEnabled>
                      <Text
                        selectable
                        style={{
                          fontFamily: "monospace",
                          fontSize: 12,
                          lineHeight: 19,
                          color: colors.text,
                        }}
                      >
                        {section.text}
                      </Text>
                    </ScrollView>
                  </ScrollView>
                )}
              </View>
            ))}
        </View>
      )}
    </View>
  );
}

export function MessageContent({
  message,
  sessionId,
  fallback,
  compact,
}: {
  message: MobileSession["messages"][number];
  sessionId: string;
  fallback: string;
  compact?: boolean;
}) {
  const failure = messageFailureText(message);
  const stopped = stoppedPendingRecord(message);
  const processStopped =
    stopped || ["completed", "error", "cancelled"].includes(message.status || "");
  // A user's error status also marks an executed turn as retryable. Only a
  // sendError represents a failed send; the Agent row owns execution failures.
  const failed = message.status === "error" && (message.role !== "user" || !!failure);
  const mentionNames = message.role === "user" ? message.mentionNames || [] : undefined;
  // The host retains its failure in the transcript as well as sendError.
  // Render that diagnostic once, keeping any partial Agent reply in the body.
  const blocks = (message.blocks || []).filter(
    (block) => !(failed && block.type === "text" && failure && block.text.trim() === failure),
  );
  return (
    <ArtifactScope message={message} sessionId={sessionId}>
      <View>
        {stopped && (
          <Text role="status" style={styles.smallMuted}>
            已停止，等待保存记录
            {message.agentHealth?.detail ? ` · ${message.agentHealth.detail}` : ""}
          </Text>
        )}
        {!message.blocks?.length &&
          message.text.trim() !== failure &&
          (message.text.trim() || (!failed && !stopped && message.role !== "user")) && (
            <MarkdownMessage
              text={message.text || fallback}
              assistant={message.role === "assistant"}
              mentionNames={mentionNames}
              readingId={JSON.stringify([message.id])}
              compact={compact}
            />
          )}
        {groupBlocks(blocks).map((blocks) =>
          blocks[0].type === "text" ? (
            <ProcessItem
              key={blocks[0].id}
              block={blocks[0]}
              sessionId={sessionId}
              messageId={message.id}
              assistant={message.role === "assistant"}
              messageStatus={message.status}
              messageStopped={processStopped}
              mentionNames={mentionNames}
              compact={compact}
            />
          ) : (
            <ProcessGroup
              key={blocks[0].id}
              blocks={blocks}
              sessionId={sessionId}
              messageId={message.id}
              messageStopped={processStopped}
            />
          ),
        )}
        {failed && (
          <View accessibilityRole="alert" style={styles.messageErrorNotice}>
            <Ionicons
              name="alert-circle-outline"
              size={16}
              color={colors.danger}
              style={styles.messageErrorIcon}
              aria-hidden
            />
            <View style={styles.messageErrorBody}>
              <Text style={styles.messageErrorTitle}>
                {message.role === "user" ? "发送失败" : "执行异常"}
              </Text>
              <Text selectable style={styles.messageErrorText}>
                {failure || "执行遇到问题，请检查上方信息后重试。"}
              </Text>
            </View>
          </View>
        )}
        {message.role === "user" && message.executionKind && (
          <Text style={styles.smallMuted}>
            {message.executionKind === "goal" ? "目标执行" : "循环执行"}
          </Text>
        )}
        <MessageChanges message={message} sessionId={sessionId} />
      </View>
    </ArtifactScope>
  );
}

export function MessageAttachments({
  message,
  sessionId,
}: {
  message: MobileSession["messages"][number];
  sessionId: string;
}) {
  if (!message.attachments?.length) return null;
  return (
    <View style={{ gap: 6, marginTop: 8 }}>
      {message.attachments.map((file) =>
        file.mime.startsWith("image/") ? (
          <MessageImage
            key={file.id}
            sessionId={sessionId}
            messageId={message.id}
            reference={file.id}
            attachment
            name={file.name}
          />
        ) : (
          <View key={file.id} style={styles.attachmentChip}>
            <Ionicons name="document-outline" size={16} color={colors.accent} />
            <Text numberOfLines={2} style={[styles.smallMuted, { flexShrink: 1 }]}>
              {file.name} · {Math.ceil(file.size / 1024)} KB
            </Text>
          </View>
        ),
      )}
    </View>
  );
}

function groupBlocks(blocks: MessageBlock[]) {
  const groups: MessageBlock[][] = [];
  for (const block of blocks) {
    if (block.type === "text") {
      if (block.text.trim()) groups.push([block]);
    } else if (groups.at(-1)?.[0].type !== "text" && groups.length) groups.at(-1)!.push(block);
    else groups.push([block]);
  }
  return groups;
}
function ProcessGroup({
  blocks,
  sessionId,
  messageId,
  messageStopped = false,
}: {
  blocks: MessageBlock[];
  sessionId: string;
  messageId: string;
  messageStopped?: boolean;
}) {
  const view = conversationCache.view(connection.state.activeDeviceId || "", sessionId);
  const expansionKey = `${messageId}:group:${blocks[0].id}`;
  const [open, setOpen] = useState(() => view.expanded.has(expansionKey));
  const running = !messageStopped && blocks.some(activityRunning);
  return (
    <View
      style={{ marginVertical: 8 }}
      {...(Platform.OS === "web" ? { dataSet: { shareExclude: "" } } : {})}
    >
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`执行过程，共 ${blocks.length} 项`}
        accessibilityState={{ expanded: open }}
        aria-expanded={open}
        onPress={() => {
          const next = !open;
          setOpen(next);
          if (next) view.expanded.add(expansionKey);
          else view.expanded.delete(expansionKey);
        }}
        style={{ minHeight: 44, flexDirection: "row", alignItems: "center", gap: 8 }}
      >
        {running ? (
          <ActivityIndicator size="small" color={colors.accent} />
        ) : (
          <Ionicons name="checkmark-circle-outline" size={16} color={colors.muted} />
        )}
        <Text style={{ color: colors.secondary, flex: 1, fontSize: 13 }}>
          {running ? "正在执行" : "执行过程"} · {blocks.length} 项
        </Text>
        <Ionicons name={open ? "chevron-down" : "chevron-forward"} size={16} color={colors.muted} />
      </Pressable>
      {open &&
        blocks.map((block) => (
          <ProcessItem
            key={block.id}
            block={block}
            sessionId={sessionId}
            messageId={messageId}
            messageStopped={messageStopped}
          />
        ))}
    </View>
  );
}
