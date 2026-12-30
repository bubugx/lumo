import { localize, mobileLanguage } from "./mobile-copy";
import React from "react";
import { ActivityIndicator, Text, View } from "react-native";
import { lumoMessageTime, lumoStoppedReplyText, lumoSummary } from "@lumo/protocol/lumo-discussion";
import {
  lumoWorkNeedsAttention,
  lumoWorkState,
  lumoWorkStatus,
  type LumoWork,
} from "@lumo/protocol/lumo";
import { stoppedPendingRecord } from "@lumo/protocol/message-text";
import type { MobileSession, Snapshot } from "@lumo/protocol/remote-types";
import { ArtifactScope, ArtifactTextLink } from "./ArtifactViewer";
import { LumoLinkNavigation, MarkdownMessage, type LumoLinkActions } from "./MarkdownMessage";
import { MessageAttachments, MessageContent } from "./MessageContent";
import { Pressable } from "./MobileControls";
import { compactControl } from "./mobile-control-size";
import Ionicons from "./MobileIcon";
import { useMobileTheme, createThemedStyles } from "./mobile-theme";

type Message = MobileSession["messages"][number];
const clock = (time: number) =>
  new Intl.DateTimeFormat(mobileLanguage.getLocale(), {
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).format(time);

export function LumoMessage({
  message,
  sessionId,
  segments,
  relatedCount,
  work,
  catalog,
  reducedMotion,
  onRelated,
  onExecution,
  onReply,
  onCopy,
  userActions,
  onOpenWork,
  links,
}: {
  message: Message;
  sessionId: string;
  segments?: Message[];
  relatedCount?: number;
  work?: LumoWork[];
  catalog: Pick<Snapshot, "agents" | "roles">;
  reducedMotion: boolean;
  onRelated?: () => void;
  onExecution?: () => void;
  onReply?: (text: string) => void;
  onCopy?: (text?: string) => void;
  userActions?: React.ReactNode;
  onOpenWork?: (item: LumoWork) => void;
  links?: LumoLinkActions;
}) {
  const { colors } = useMobileTheme();
  const s = useStyles();
  const { status, runId, lumoWorkIds, approval, pluginPush } = message;
  const user = message.role === "user" && !pluginPush;
  const settled = status === undefined || ["completed", "cancelled", "error"].includes(status);
  const stopped = stoppedPendingRecord(message);
  const waiting = !!approval || status === "approval";
  const pending = !settled && !stopped && !waiting;
  const summary =
    !user && !pluginPush && (settled || pending) ? lumoSummary(message, segments, pending) : "";
  const loading = !user && pending && !summary;
  const showExecution =
    !user &&
    !!(runId || message.blocks?.some((block) => block.type !== "text")) &&
    !message.lumoProgress &&
    onExecution;
  const time = clock(lumoMessageTime(message));
  const source = pluginPush?.sourceRef;
  const sourceUrl = source?.url;

  return (
    <View testID={pluginPush ? "mobile-lumo-plugin-push" : user ? undefined : "mobile-lumo-reply"}>
      {(!user || onRelated) && (
        <View style={[s.heading, user && s.end]}>
          <Text numberOfLines={1} style={s.name}>
            {pluginPush?.pluginName ?? (user ? localize("你", "You") : message.name || "Lumo")}
          </Text>
          {pluginPush && (
            <Text style={s.time}>
              {pluginPush.mode === "wake"
                ? localize("事件唤醒", "Event trigger")
                : localize("插件推送", "Plugin notification")}
            </Text>
          )}
          {!user && <Text style={s.time}>{time}</Text>}
          {onRelated && (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={localize(
                "查看相关对话 · {1} 条",
                "View related conversations · {1}",
                relatedCount,
              )}
              onPress={onRelated}
              hitSlop={6}
              style={s.action}
            >
              <Ionicons name="chatbubbles-outline" size={13} color={colors.muted} />
              <Text numberOfLines={1} style={s.actionText}>
                {localize("查看相关对话", "View related conversations")}
              </Text>
            </Pressable>
          )}
        </View>
      )}
      <View style={[s.bubble, user ? s.userBubble : s.replyBubble]}>
        {pluginPush?.title && <Text style={s.pluginTitle}>{pluginPush.title}</Text>}
        {source && (
          <Text numberOfLines={1} style={s.time}>
            {sourceUrl && /^https?:\/\//i.test(sourceUrl) ? (
              <ArtifactTextLink href={sourceUrl}>{source.label}</ArtifactTextLink>
            ) : (
              source.label
            )}
          </Text>
        )}
        {user || pluginPush ? (
          <MessageContent message={message} sessionId={sessionId} fallback="" compact />
        ) : summary ? (
          <ArtifactScope message={message} sessionId={sessionId}>
            <LumoLinkNavigation.Provider value={links}>
              <MarkdownMessage text={summary} compact readingId={JSON.stringify([message.id])} />
            </LumoLinkNavigation.Provider>
          </ArtifactScope>
        ) : (
          <View
            accessibilityLiveRegion={pending || waiting ? "polite" : undefined}
            role={pending || waiting ? "status" : undefined}
            style={s.statusRow}
          >
            {loading &&
              (reducedMotion ? (
                <Ionicons name="time-outline" size={15} color={colors.muted} />
              ) : (
                <ActivityIndicator size="small" color={colors.muted} aria-hidden />
              ))}
            <Text style={s.statusText}>
              {waiting
                ? localize("有一项需要你确认。", "One item needs your confirmation.")
                : status === "error"
                  ? localize(
                      "这次处理遇到了问题，可以打开执行详情查看原因。",
                      "Something went wrong. Open execution details for more information.",
                    )
                  : status === "cancelled" || stopped
                    ? lumoStoppedReplyText(message, localize)
                    : loading
                      ? localize("正在处理…", "Working…")
                      : localize("本轮处理已结束。", "This turn has finished.")}
            </Text>
          </View>
        )}
        <MessageAttachments message={message} sessionId={sessionId} />
      </View>
      {(user ||
        (pluginPush && onCopy) ||
        showExecution ||
        (settled && summary && (onCopy || onReply))) && (
        <View style={[s.actions, user && s.end]}>
          {user && (
            <Text numberOfLines={1} style={s.time}>
              {time}
            </Text>
          )}
          {showExecution && (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={localize("查看执行详情", "View execution details")}
              onPress={onExecution}
              style={s.action}
            >
              <Ionicons name="terminal-outline" size={15} color={colors.muted} />
              <Text numberOfLines={1} style={s.actionText}>
                {localize("执行详情", "Execution details")}
              </Text>
            </Pressable>
          )}
          {!user && settled && !!summary && onReply && (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={localize("回复管家", "Reply to Assistant")}
              onPress={() => onReply(summary)}
              style={s.action}
            >
              <Ionicons name="arrow-undo-outline" size={15} color={colors.muted} />
              <Text style={s.actionText}>{localize("回复", "Reply")}</Text>
            </Pressable>
          )}
          {(user || pluginPush || (settled && !!summary)) && onCopy && (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={
                user || pluginPush
                  ? localize("复制消息", "Copy message")
                  : localize("复制回复", "Copy reply")
              }
              onPress={() => onCopy(user || pluginPush ? undefined : summary)}
              style={s.action}
            >
              <Ionicons name="copy-outline" size={15} color={colors.muted} />
            </Pressable>
          )}
          {userActions}
        </View>
      )}
      {!!work?.length && (
        <View style={s.work}>
          <Text style={s.time}>
            {lumoWorkIds?.length
              ? localize("关联工作进度", "Related work progress")
              : localize("已安排 {1} 项工作", "Scheduled work: {1}", work.length)}
          </Text>
          {work.map((item) => {
            const state = lumoWorkState(item);
            const label = lumoWorkStatus(state, localize);
            const deleted = state === "deleted";
            const enabled =
              !!onOpenWork && !deleted && !!(item.sessionId || item.taskId || item.kind === "task");
            const title =
              item.kind === "task"
                ? localize("任务", "Tasks")
                : item.teamId
                  ? localize("团队会话", "Team conversation")
                  : localize("会话", "Conversations");
            const agent =
              catalog.roles?.find((role) => role.id === item.roleId)?.name ||
              catalog.agents.find((entry) => entry.id === item.agentId)?.name;
            return (
              <Pressable
                key={item.id}
                accessibilityRole={deleted ? undefined : "button"}
                accessibilityLabel={localize("{1}，{2}", "{1}, {2}", item.title, label)}
                testID="mobile-lumo-message-work"
                disabled={!enabled}
                onPress={enabled ? () => onOpenWork(item) : undefined}
                style={s.card}
              >
                <Ionicons
                  name={
                    item.kind === "task"
                      ? "calendar-outline"
                      : item.teamId
                        ? "people-outline"
                        : "chatbubble-outline"
                  }
                  size={16}
                  color={colors.secondary}
                />
                <View style={s.cardBody}>
                  <Text numberOfLines={1} style={s.cardTitle}>
                    {item.title}
                  </Text>
                  <Text numberOfLines={deleted ? 2 : 1} style={s.time}>
                    {deleted ? item.notice || title : [title, agent].filter(Boolean).join(" · ")}
                  </Text>
                </View>
                <Text
                  numberOfLines={1}
                  style={[s.time, lumoWorkNeedsAttention(state) && s.attention]}
                >
                  {label}
                </Text>
                {!deleted && <Ionicons name="chevron-forward" size={14} color={colors.muted} />}
              </Pressable>
            );
          })}
        </View>
      )}
    </View>
  );
}

const useStyles = createThemedStyles(({ colors, nav }) => ({
  heading: { flexDirection: "row", alignItems: "center", gap: 7, minHeight: 26, marginBottom: 4 },
  name: { flexShrink: 1, color: colors.text, fontSize: 12, fontWeight: "600" },
  pluginTitle: { color: colors.text, fontSize: 15, fontWeight: "600", marginBottom: 4 },
  time: { color: colors.secondary, fontSize: 11 },
  end: { justifyContent: "flex-end" },
  bubble: {
    maxWidth: "94%",
    paddingVertical: 10,
    paddingHorizontal: 12,
    borderRadius: 15,
    backgroundColor: colors.canvas,
  },
  replyBubble: { alignSelf: "flex-start", borderBottomLeftRadius: 4 },
  userBubble: { alignSelf: "flex-end", borderBottomRightRadius: 4 },
  statusRow: { flexDirection: "row", alignItems: "center", gap: 6, minHeight: 21 },
  statusText: { flexShrink: 1, color: colors.secondary, fontSize: 14, lineHeight: 21 },
  actions: { flexDirection: "row", flexWrap: "nowrap", alignItems: "center", gap: 8, marginTop: 3 },
  action: {
    flexShrink: 1,
    minWidth: compactControl.face.minHeight,
    minHeight: compactControl.targetSize,
    paddingHorizontal: 4,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 4,
  },
  actionText: { ...compactControl.label, flexShrink: 1, color: colors.secondary },
  work: { marginTop: 5, gap: 5 },
  card: {
    minHeight: 51,
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    paddingHorizontal: 9,
    paddingVertical: 7,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: 9,
    backgroundColor: colors.hover,
  },
  cardBody: { flex: 1, minWidth: 0, gap: 3 },
  cardTitle: { fontSize: 13, color: colors.text, fontWeight: "500" },
  attention: { color: nav.accent },
}));
