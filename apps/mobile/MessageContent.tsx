import { localize } from "./mobile-copy";
import { ArtifactScope } from "./ArtifactViewer";
import React, { useState, useEffect, useRef } from "react";
import { View, Text, Pressable, ActivityIndicator, ScrollView, Platform } from "react-native";
import Ionicons from "./MobileIcon";
import {
  activityDetails,
  activityLabel,
  activityLabelText,
  activityRunning,
  activityFailed,
} from "@lumo/protocol/activity";
import { MarkdownMessage, markdownExcerpt } from "./MarkdownMessage";
import { useMobileStyles } from "./mobile-styles";
import { useMobileTheme } from "./mobile-theme";
import { connection, type MobileSession } from "./connection";
import { MessageImage } from "./MessageImage";
import { MessageChanges } from "./MessageChanges";
import { conversationCache } from "./conversation-cache";
import { messageFailureText, stoppedPendingRecord } from "@lumo/protocol/message-text";

type MessageBlock = NonNullable<MobileSession["messages"][number]["blocks"]>[number];
const truncatedMessageSuffix = /(?:…|\.\.\.)?\[(?:内容|消息)已截取\]\s*$/;

function ReadFullMessage({
  busy,
  error,
  onPress,
}: {
  busy: boolean;
  error: string;
  onPress: () => void;
}) {
  const { colors } = useMobileTheme();
  const label = busy
    ? localize("读取完整内容…", "Loading full content…")
    : error
      ? localize("…加载失败，重试", "…Load failed. Retry")
      : localize("…[内容已截取]", "…[Content truncated]");
  const actionLabel = busy || error ? label : localize("加载完整消息", "Load full message");

  if (Platform.OS === "web")
    return (
      <button
        type="button"
        aria-label={actionLabel}
        aria-busy={busy || undefined}
        aria-disabled={busy || undefined}
        aria-description={error || undefined}
        title={error || undefined}
        data-share-exclude=""
        style={{
          display: "inline",
          font: "inherit",
          appearance: "none",
          border: 0,
          padding: 0,
          background: "transparent",
          color: busy ? colors.muted : colors.messageLink,
          whiteSpace: "nowrap",
          textDecoration: busy ? "none" : "underline",
          cursor: busy ? "progress" : "pointer",
        }}
        onClick={(event) => {
          event.stopPropagation();
          if (!busy) onPress();
        }}
      >
        {label}
      </button>
    );
  return (
    <Text
      accessibilityRole="button"
      accessibilityLabel={actionLabel}
      accessibilityHint={error || undefined}
      accessibilityState={{ busy, disabled: busy }}
      onPress={busy ? undefined : onPress}
      style={{
        color: busy ? colors.muted : colors.messageLink,
        textDecorationLine: busy ? "none" : "underline",
      }}
    >
      {label}
    </Text>
  );
}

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
  const { colors } = useMobileTheme();
  const styles = useMobileStyles();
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
  const sourceKey = JSON.stringify([
    scope,
    block.text,
    block.truncated,
    block.status,
    messageStatus,
  ]);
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
  // Older hosts indicate truncation only with a suffix in the preview text.
  const truncated = block.truncated ?? truncatedMessageSuffix.test(block.text);
  const text =
    fullText ??
    (truncated
      ? block.text.replace(
          truncatedMessageSuffix,
          block.type === "text" ? "" : localize("…[内容已截取]", "…[Content truncated]"),
        )
      : block.text);
  const current = text === block.text ? block : { ...block, text };
  const activity = activityLabel(current, localize);
  const label = block.summary
    ? { ...activity, ...block.summary, label: activityLabelText(block.summary.label, localize) }
    : activity;
  const sections = open ? activityDetails(current, localize) : [];
  const loadFullContent = async () => {
    if (!truncated || full || busy) return;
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
            throw Error(
              localize("内容读取中断，请重试", "Content could not be loaded. Try again."),
            );
          offset = page.nextOffset;
        }
        throw Error(
          localize(
            "内容较长，请在电脑端查看完整记录",
            "This content is too long. Open the full record on your computer.",
          ),
        );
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
      truncated
    )
      void loadFullContent();
  }, [sourceKey, full, busy, error, block.type, block.status, messageStatus, truncated]);
  if (block.type === "text") {
    const tail = truncated && !full && (
      <ReadFullMessage busy={busy} error={error} onPress={() => void loadFullContent()} />
    );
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
              accessibilityLabel={localize("引用：{1}", "Reference: {1}", excerpt)}
              numberOfLines={2}
              style={[styles.smallMuted, { flex: 1 }]}
            >
              {excerpt}
            </Text>
            {tail && <Text style={styles.smallMuted}>{tail}</Text>}
          </View>
        ) : (
          <MarkdownMessage
            text={current.text}
            assistant={assistant}
            mentionNames={mentionNames}
            readingId={JSON.stringify([messageId, block.id])}
            compact={compact}
            tail={tail}
          />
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
        onPress={() => {
          setOpen(!open);
          if (open) view.expanded.delete(expansionKey);
          else {
            view.expanded.add(expansionKey);
            void loadFullContent();
          }
        }}
        style={{ minHeight: 44, flexDirection: "row", alignItems: "center", gap: 8 }}
      >
        {!messageStopped && activityRunning(block) ? (
          <ActivityIndicator
            size="small"
            color={colors.accent}
            accessibilityLabel={localize("正在执行", "Running")}
          />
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
        <View accessibilityLabel={localize("执行详情", "Execution details")}>
          {busy && (
            <ActivityIndicator
              color={colors.accent}
              accessibilityLabel={localize("读取完整内容", "Load full content")}
            />
          )}
          {!!error && (
            <Pressable accessibilityRole="button" onPress={() => void loadFullContent()}>
              <Text style={styles.smallMuted}>
                {error} {localize("· 重试", "· Retry")}
              </Text>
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
  const { colors } = useMobileTheme();
  const styles = useMobileStyles();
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
            {localize("已停止，等待保存记录", "Stopped, waiting to save activity")}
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
                {message.role === "user"
                  ? localize("发送失败", "Send failed")
                  : localize("执行异常", "Execution error")}
              </Text>
              <Text selectable style={styles.messageErrorText}>
                {failure ||
                  localize(
                    "执行遇到问题，请检查上方信息后重试。",
                    "Something went wrong. Review the details above and try again.",
                  )}
              </Text>
            </View>
          </View>
        )}
        {message.role === "user" && message.executionKind && (
          <Text style={styles.smallMuted}>
            {message.executionKind === "goal"
              ? localize("目标执行", "Goal")
              : localize("循环执行", "Loop")}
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
  const { colors } = useMobileTheme();
  const styles = useMobileStyles();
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
      if (block.truncated || block.text.trim()) groups.push([block]);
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
  const { colors } = useMobileTheme();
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
        accessibilityLabel={localize(
          "执行过程，共 {1} 项",
          "Execution activity: {1}",
          blocks.length,
        )}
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
          {running ? localize("正在执行", "Running") : localize("执行过程", "Execution activity")} ·{" "}
          {blocks.length} {localize("项", "items")}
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
