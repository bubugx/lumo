import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type ComponentProps,
  type CSSProperties,
  type RefObject,
} from "react";
import {
  Alert,
  Animated,
  BackHandler,
  Image,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  Share,
  StyleSheet,
  Switch,
  Text,
  TextInput,
  View,
} from "react-native";
import * as Clipboard from "expo-clipboard";
import * as Crypto from "expo-crypto";
import {
  shareExpiryError,
  shareExpiryLabel,
  shareLimits,
  shareLocalDateTime,
  shareMaxLifetimeMs,
  shareRoleLabels,
  shareUploadCapability,
  type ShareCall,
} from "@lumo/protocol/conversation-share";
import {
  shareMasksInSelection,
  shareTextParts,
  useShareDraft,
  useShareManager,
  type DraftMessage,
  type ShareDraftTarget,
  type TextSelection,
} from "@lumo/ui/conversation-share";
import { ShareSelection } from "@lumo/ui/share-selection";
import { connection } from "./connection";
import Ionicons from "./MobileIcon";
import { MarkdownMessage } from "./MarkdownMessage";
import { styles as mobileStyles } from "./mobile-styles";
import { colors, navigationColors as nav, warn } from "./mobile-theme";

export type ConversationShareTarget = ShareDraftTarget & { deviceId: string };
const web = Platform.OS === "web";
const agentLogos: Record<string, number> = {
  antigravity: require("../desktop/public/agent-logos/antigravity.png"),
  claude: require("../desktop/public/agent-logos/claude.png"),
  cline: require("../desktop/public/agent-logos/cline.png"),
  codebuddy: require("../desktop/public/agent-logos/codebuddy.png"),
  codex: require("../desktop/public/agent-logos/codex.png"),
  cursor: require("../desktop/public/agent-logos/cursor.png"),
  deveco: require("../desktop/public/agent-logos/deveco.png"),
  dsh: require("../desktop/public/agent-logos/dsh.png"),
  gemini: require("../desktop/public/agent-logos/gemini.png"),
  hermes: require("../desktop/public/agent-logos/hermes.png"),
  kimi: require("../desktop/public/agent-logos/kimi.png"),
  kiro: require("../desktop/public/agent-logos/kiro.png"),
  omp: require("../desktop/public/agent-logos/omp.png"),
  openclaude: require("../desktop/public/agent-logos/openclaude.png"),
  opencode: require("../desktop/public/agent-logos/opencode.png"),
  pi: require("../desktop/public/agent-logos/pi.png"),
  qwen: require("../desktop/public/agent-logos/qwen.png"),
  zcode: require("../desktop/public/agent-logos/zcode.png"),
};

function Action({
  label,
  icon,
  onPress,
  disabled,
  kind = "plain",
  compact,
}: {
  label: string;
  icon?: ComponentProps<typeof Ionicons>["name"];
  onPress: () => void;
  disabled?: boolean;
  kind?: "plain" | "primary" | "danger" | "muted";
  compact?: boolean;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      disabled={disabled}
      accessibilityState={{ disabled: !!disabled }}
      onPress={onPress}
      style={({ pressed }) => [
        styles.action,
        icon && styles.iconAction,
        icon && compact && styles.compactIconAction,
        kind === "primary" && styles.primary,
        pressed && { opacity: 0.8 },
        disabled && { opacity: 0.45 },
      ]}
    >
      {icon ? (
        <Ionicons
          name={icon}
          size={compact ? 14 : 20}
          color={kind === "danger" ? nav.destructive : colors.text}
        />
      ) : (
        <Text
          style={[
            styles.actionText,
            kind === "primary" && styles.primaryText,
            kind === "danger" && { color: nav.destructive },
            kind === "muted" && styles.muted,
          ]}
        >
          {label}
        </Text>
      )}
    </Pressable>
  );
}

function Expiry({
  value,
  onChange,
  label = "到期时间",
  disabled,
  iconOnly,
}: {
  value: number;
  onChange: (time: number) => void;
  label?: string;
  disabled?: boolean;
  iconOnly?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [clock, setClock] = useState({ day: "", hour: "", minute: "" });
  const now = Date.now();
  const time = Number(
    new Date(`${clock.day}T${clock.hour.padStart(2, "0")}:${clock.minute.padStart(2, "0")}`),
  );
  const error =
    !clock.hour || !clock.minute || Number(clock.hour) > 23 || Number(clock.minute) > 59
      ? "请输入有效的小时和分钟"
      : shareExpiryError(time, now);
  const first = new Date(now);
  first.setHours(0, 0, 0, 0);
  const last = shareLocalDateTime(now + shareMaxLifetimeMs).slice(0, 10);
  const days = Array.from({ length: 32 }, (_, i) => {
    const day = new Date(first);
    day.setDate(day.getDate() + i);
    return shareLocalDateTime(day.getTime()).slice(0, 10);
  }).filter((day) => day <= last);
  function openPicker() {
    const [day, parts] = shareLocalDateTime(value).split("T");
    const [hour, minute] = parts.split(":");
    setClock({ day, hour, minute });
    setOpen(true);
  }
  return (
    <>
      {iconOnly ? (
        <Action
          compact
          icon="pencil-outline"
          label={label}
          disabled={disabled}
          onPress={openPicker}
        />
      ) : (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={label}
          disabled={disabled}
          style={styles.expiryTrigger}
          onPress={openPicker}
        >
          <Ionicons name="calendar-outline" size={16} color={colors.secondary} />
          <Text style={styles.actionText}>{shareExpiryLabel(value)}</Text>
          <Ionicons name="chevron-down-outline" size={13} color={colors.muted} />
        </Pressable>
      )}
      <Modal transparent visible={open} animationType="none" onRequestClose={() => setOpen(false)}>
        <View style={styles.scrim}>
          <View style={styles.picker} accessibilityViewIsModal>
            <Text accessibilityRole="header" style={styles.heading}>
              {label}
            </Text>
            <ScrollView style={styles.dates} keyboardShouldPersistTaps="handled">
              {days.map((day) => (
                <Pressable
                  accessibilityRole="radio"
                  accessibilityState={{ checked: day === clock.day }}
                  key={day}
                  onPress={() => setClock({ ...clock, day })}
                  style={[styles.dateRow, day === clock.day && styles.selected]}
                >
                  <Text style={styles.text}>{day.replaceAll("-", "/")}</Text>
                  {day === clock.day && <Ionicons name="checkmark" size={17} color={colors.text} />}
                </Pressable>
              ))}
            </ScrollView>
            <View style={styles.actions}>
              <Text style={styles.muted}>时间</Text>
              <TextInput
                accessibilityLabel="小时"
                inputMode="numeric"
                maxLength={2}
                style={[styles.input, styles.clock]}
                value={clock.hour}
                onChangeText={(hour) => setClock({ ...clock, hour: hour.replace(/\D/g, "") })}
              />
              <Text style={styles.text}>:</Text>
              <TextInput
                accessibilityLabel="分钟"
                inputMode="numeric"
                maxLength={2}
                style={[styles.input, styles.clock]}
                value={clock.minute}
                onChangeText={(minute) => setClock({ ...clock, minute: minute.replace(/\D/g, "") })}
              />
            </View>
            {!!error && <Text style={styles.muted}>{error}</Text>}
            <View style={styles.actions}>
              <Action label="取消" onPress={() => setOpen(false)} />
              <Action
                label="确定到期时间"
                kind="primary"
                disabled={!!error}
                onPress={() => {
                  onChange(time);
                  setOpen(false);
                }}
              />
            </View>
          </View>
        </View>
      </Modal>
    </>
  );
}

const webMenuStyle: CSSProperties = {
  zIndex: 9999,
  display: "flex",
  gap: 6,
  alignItems: "center",
  padding: "4px 6px",
  background: colors.surface,
  borderRadius: 8,
  border: `1px solid ${colors.border}`,
  boxShadow: "0 4px 16px #0002",
  fontSize: 13,
};

const webMenuButtons = `
  .mobile-share-selection > button {
    appearance: none;
    min-height: 30px;
    padding: 0 8px;
    border: 0;
    border-radius: 5px;
    background: transparent;
    color: ${colors.text};
    font: inherit;
    font-weight: 500;
    cursor: pointer;
  }
  .mobile-share-selection > button:is(:hover, :active) { background: ${colors.hover}; }
  .mobile-share-selection > button:focus-visible { outline: 2px solid currentColor; }
`;

export function MobileShareMessageControls({
  id,
  role,
  draft,
}: {
  id: string;
  role: DraftMessage["role"];
  draft: ReturnType<typeof useShareDraft>;
}) {
  const [annotating, setAnnotating] = useState(false);
  const row = draft.byId.get(id);
  return (
    <View style={styles.inlineControls}>
      <View style={styles.inlineActions}>
        <Pressable
          accessibilityRole="checkbox"
          accessibilityLabel={`选择这条${shareRoleLabels[role]}消息`}
          accessibilityState={{ checked: !!row?.included, disabled: draft.working }}
          aria-checked={!!row?.included}
          disabled={draft.working}
          onPress={() => draft.include(id, !row?.included)}
          hitSlop={8}
          style={[styles.checkbox, row?.included && styles.checked]}
        >
          {row?.included && <Ionicons name="checkmark" size={13} color="#fff" />}
        </Pressable>
        {!!row?.masks.length && <Text style={styles.muted}>已标注遮盖</Text>}
        {row?.kept && <Text style={styles.muted}>仅分享选区</Text>}
        {!web && (
          <Action
            label={annotating ? "完成标注" : "标注文字"}
            onPress={() => {
              if (annotating) setAnnotating(false);
              else draft.withMessage(id, () => setAnnotating(true));
            }}
            disabled={draft.working}
          />
        )}
      </View>
      {annotating && row && <NativeShareText row={row} draft={draft} />}
    </View>
  );
}

function ShareMessage({
  row,
  text,
  raw,
  draft,
}: {
  row: DraftMessage;
  text: string;
  raw: boolean;
  draft: ReturnType<typeof useShareDraft>;
}) {
  const [annotating, setAnnotating] = useState(false);
  const user = row.role === "user";
  const logo =
    row.agent?.logo && Object.hasOwn(agentLogos, row.agent.logo)
      ? agentLogos[row.agent.logo]
      : undefined;
  return (
    <View {...(web ? { dataSet: { shareRow: row.id } } : {})} style={styles.row}>
      <View style={[styles.bubbleWrap, user && styles.userWrap]}>
        <View style={[styles.roleLine, user && styles.userRole]}>
          {row.role === "assistant" &&
            (logo ? (
              <Image
                source={logo}
                accessible={false}
                style={styles.agentLogo}
                resizeMode="contain"
              />
            ) : (
              <Ionicons name="hardware-chip-outline" size={16} color={colors.muted} aria-hidden />
            ))}
          <Text style={styles.role} numberOfLines={1}>
            {row.agent?.name || shareRoleLabels[row.role]}
          </Text>
        </View>
        <View style={user ? styles.userBubble : undefined}>
          {raw ? (
            <Text
              selectable
              style={[styles.text, user && styles.userText]}
              {...(web ? { dataSet: { messageBody: "" } } : {})}
            >
              {text}
            </Text>
          ) : (
            <MarkdownMessage text={text} compact={user} />
          )}
        </View>
        {!web && (
          <Action
            label={annotating ? "完成标注" : "标注文字"}
            onPress={() => setAnnotating(!annotating)}
            disabled={draft.working}
          />
        )}
        {annotating && <NativeShareText row={row} draft={draft} preview />}
        {row.truncated && (
          <Action
            label="读取剩余正文"
            disabled={draft.working}
            onPress={() => void draft.readMore(row)}
          />
        )}
      </View>
    </View>
  );
}

function NativeShareText({
  row,
  draft,
  preview = false,
}: {
  row: DraftMessage;
  draft: ReturnType<typeof useShareDraft>;
  preview?: boolean;
}) {
  const parts = shareTextParts(row, preview);
  const body = parts.map(({ text }) => text).join("");
  const [selection, setSelection] = useState<TextSelection>();
  const input = useRef<TextInput>(null);
  const masks = selection ? shareMasksInSelection(row, selection, preview) : [];
  const choose = (mode: "mask" | "keep") => {
    if (!selection || draft.working) return;
    input.current?.blur();
    draft.edit(row.id, selection, mode, preview);
    setSelection(undefined);
  };
  return (
    <View style={styles.nativeAnnotation}>
      <TextInput
        ref={input}
        multiline
        scrollEnabled={false}
        editable={!draft.working}
        autoCorrect={false}
        autoCapitalize="none"
        showSoftInputOnFocus={false}
        accessibilityLabel="长按选择要标注的文字"
        onChangeText={(text) => {
          if (text !== body) input.current?.setNativeProps({ text: body });
        }}
        onSelectionChange={({ nativeEvent }) => {
          const selected = nativeEvent.selection;
          setSelection(
            selected.end > selected.start && selected.end <= body.length ? selected : undefined,
          );
        }}
        style={styles.nativeText}
      >
        <Text>
          {parts.map((part, index) => (
            <Text
              key={index}
              style={
                part.marked && row.included
                  ? styles.marked
                  : part.masked
                    ? styles.masked
                    : undefined
              }
            >
              {part.text}
            </Text>
          ))}
        </Text>
      </TextInput>
      {selection && (
        <View style={styles.actions} accessibilityLabel="处理选中文字">
          {masks.length ? (
            <Action
              label="取消遮盖"
              disabled={draft.working}
              onPress={() => {
                input.current?.blur();
                draft.unmask(row.id, masks);
                setSelection(undefined);
              }}
            />
          ) : (
            <>
              <Action label="遮盖" onPress={() => choose("mask")} />
              <Action label="仅保留选区" onPress={() => choose("keep")} />
            </>
          )}
        </View>
      )}
      {!preview && row.truncated && (
        <Action
          label="读取剩余正文"
          disabled={draft.working}
          onPress={() => void draft.readMore(row)}
        />
      )}
    </View>
  );
}
function shareCall(deviceId: string): ShareCall {
  return (method, args) => connection.requestToDevice(deviceId, method, args);
}

function copyLink(url: string, onCopy: () => void) {
  void Clipboard.setStringAsync(url).then(onCopy, () => warn("无法自动复制，请手动选择链接。"));
}

export function useMobileConversationShare(
  target: ConversationShareTarget | undefined,
  onClose: () => void,
  reduceMotion: boolean,
) {
  const draftTarget = useMemo(
    () =>
      target && {
        ...target,
        transport: connection
          .snapshotFor(target.deviceId)
          ?.snapshot.capabilities?.includes(shareUploadCapability)
          ? ("paired" as const)
          : ("legacy" as const),
      },
    [target],
  );
  const draft = useShareDraft(shareCall(target?.deviceId || ""), draftTarget, Crypto.randomUUID);
  const [previewOwner, setPreviewOwner] = useState<ConversationShareTarget>();
  const preview = !!target && previewOwner === target;
  const published = !!draft.published;
  function showPreview(next: boolean) {
    if (web) window.getSelection()?.removeAllRanges();
    setPreviewOwner(next ? target : undefined);
  }
  useEffect(() => {
    if (!target) return;
    function back() {
      if (preview && draft.working) return true;
      if (preview && !draft.published) showPreview(false);
      else onClose();
      return true;
    }
    if (web) {
      function escape(event: KeyboardEvent) {
        if (event.key !== "Escape" || event.defaultPrevented) return;
        if (window.getSelection()?.toString()) window.getSelection()?.removeAllRanges();
        else back();
      }
      window.addEventListener("keydown", escape);
      return () => window.removeEventListener("keydown", escape);
    }
    const subscription = BackHandler.addEventListener("hardwareBackPress", back);
    return () => subscription.remove();
  }, [target, preview, onClose, draft.working, draft.published]);
  const motion = useRef(new Animated.Value(1)).current;
  useEffect(() => {
    if (!target || reduceMotion) {
      motion.setValue(1);
      return;
    }
    motion.setValue(0);
    const transition = Animated.timing(motion, {
      toValue: 1,
      duration: 160,
      useNativeDriver: !web,
    });
    transition.start();
    return () => transition.stop();
  }, [target, preview, published, reduceMotion, motion]);
  return { draft, preview, showPreview, onClose, motion };
}

export type MobileShareMode = ReturnType<typeof useMobileConversationShare>;

export function MobileShareSelectionHeader({
  share,
  boundary,
}: {
  share: MobileShareMode;
  boundary: () => string | undefined;
}) {
  const { draft, onClose, motion } = share;
  return (
    <Animated.View style={{ opacity: motion }}>
      <View style={styles.toolbar}>
        <Text accessibilityRole="header" style={[styles.heading, styles.grow]}>
          选择分享消息
        </Text>
        <View style={styles.actions}>
          <Text style={styles.muted}>全选消息</Text>
          <Switch
            accessibilityLabel="全选消息"
            value={draft.allSelected}
            disabled={draft.working || !draft.messages.length}
            onValueChange={() => void draft.toggleAll()}
          />
        </View>
        <Action icon="close" label="取消分享" onPress={onClose} />
      </View>
      <View style={styles.range}>
        <View style={styles.line} />
        <Action
          label="从这里选到最后一条"
          kind="muted"
          disabled={!draft.started || draft.working}
          onPress={() => {
            const id = boundary();
            if (id) draft.includeFrom(id);
          }}
        />
        <View style={styles.line} />
      </View>
    </Animated.View>
  );
}

export function MobileShareSelectionFooter({ share }: { share: MobileShareMode }) {
  const { draft, motion, showPreview } = share;
  return (
    <Animated.View style={[styles.footer, { opacity: motion }]}>
      {!!(draft.error || (draft.included.length && draft.validation)) && (
        <Text accessibilityRole="alert" style={styles.muted}>
          {draft.error || draft.validation}
        </Text>
      )}
      <View style={styles.actions}>
        <Text accessibilityLiveRegion="polite" style={[styles.muted, styles.grow]}>
          {draft.included.length
            ? `已选 ${draft.included.length} 条`
            : web
              ? "勾选消息，或选中文字遮盖"
              : "勾选要分享的消息"}
        </Text>
        {!draft.started && draft.error && !draft.working && (
          <Action label="重试" onPress={() => void draft.readHistory("initial")} />
        )}
        <Action
          label="预览分享"
          kind="primary"
          disabled={
            !draft.included.length || draft.working || draft.included.length > shareLimits.messages
          }
          onPress={() => showPreview(true)}
        />
      </View>
    </Animated.View>
  );
}

export function MobileShareTextSelection({
  draft,
  host,
  preview,
}: {
  draft: ReturnType<typeof useShareDraft>;
  host: RefObject<HTMLElement | null>;
  preview?: boolean;
}) {
  return web ? (
    <>
      <style>
        {webMenuButtons +
          (preview
            ? `::highlight(share-preview-annotation) { background: ${colors.canvas}; }`
            : "::highlight(share-annotation) { color: inherit; background: #f5db9f; }")}
      </style>
      <ShareSelection
        host={host}
        draft={draft}
        preview={preview}
        className="mobile-share-selection"
        style={webMenuStyle}
      />
    </>
  ) : null;
}

export function ConversationShare({ share }: { share: MobileShareMode }) {
  const { draft, onClose, showPreview, motion } = share;
  const webHost = useRef<HTMLElement>(null);
  const [copied, setCopied] = useState(false);
  const [raw, setRaw] = useState(false);
  return (
    <View style={styles.sheet} accessibilityViewIsModal>
      <Animated.View
        style={[
          styles.grow,
          {
            opacity: motion,
            transform: [
              { translateY: motion.interpolate({ inputRange: [0, 1], outputRange: [5, 0] }) },
            ],
          },
        ]}
      >
        <View style={styles.toolbar}>
          {!draft.published && (
            <Action
              icon="chevron-back"
              label="返回选择"
              onPress={() => showPreview(false)}
              disabled={draft.working}
            />
          )}
          <Text accessibilityRole="header" style={[styles.heading, styles.grow]}>
            {draft.published ? "分享链接已生成" : "分享预览"}
          </Text>
          {!draft.published && (
            <Action label={raw ? "查看格式预览" : "核对发布原文"} onPress={() => setRaw(!raw)} />
          )}
          <Action
            icon={draft.published ? "checkmark" : "close"}
            label={draft.published ? "完成" : "取消分享"}
            onPress={onClose}
            disabled={draft.working}
          />
        </View>
        {draft.published ? (
          <View style={styles.result}>
            <Text style={styles.muted}>
              链接有效期至 {shareExpiryLabel(draft.published.expiresAt)}。
            </Text>
            <Text selectable style={styles.text}>
              {draft.published.url}
            </Text>
            <View style={styles.actions}>
              <Action
                label={copied ? "已复制" : "复制链接"}
                kind="primary"
                onPress={() => copyLink(draft.published!.url, () => setCopied(true))}
              />
              {!web && (
                <Action
                  label="发送链接"
                  onPress={() => void Share.share({ message: draft.published!.url })}
                />
              )}
            </View>
          </View>
        ) : (
          <>
            <View style={styles.fields}>
              <Text style={styles.muted}>分享标题</Text>
              <TextInput
                accessibilityLabel="分享标题"
                style={styles.input}
                maxLength={shareLimits.title}
                value={draft.title}
                onChangeText={draft.setTitle}
                editable={!draft.working}
              />
              {!!draft.title.trim() && draft.content.title !== draft.title.trim() && (
                <Text style={styles.muted}>公开标题为 {draft.content.title}</Text>
              )}
              <View style={styles.actions}>
                <Text style={styles.muted}>到期时间</Text>
                <Expiry
                  value={draft.expiresAt}
                  onChange={draft.setExpiresAt}
                  disabled={draft.working}
                />
              </View>
              <Text style={styles.muted}>公开页按原文展示，包含 Markdown 标记和链接地址。</Text>
            </View>
            <ScrollView
              style={styles.grow}
              keyboardShouldPersistTaps="always"
              {...(web ? { dataSet: { shareScroll: "" } } : {})}
            >
              <View
                style={styles.thread}
                ref={(node) => {
                  if (web) webHost.current = node as unknown as HTMLElement | null;
                }}
              >
                {draft.included.map((row, index) => (
                  <ShareMessage
                    key={row.id}
                    row={row}
                    draft={draft}
                    text={draft.content.messages[index].text}
                    raw={raw}
                  />
                ))}
                <MobileShareTextSelection host={webHost} draft={draft} preview />
              </View>
            </ScrollView>
            <View style={styles.footer}>
              {!!(draft.error || (draft.included.length && draft.validation)) && (
                <Text accessibilityRole="alert" style={styles.muted}>
                  {draft.error || draft.validation}
                </Text>
              )}
              <View style={styles.actions}>
                <Text style={[styles.muted, styles.grow]}>
                  {draft.included.length
                    ? `已选 ${draft.included.length} 条`
                    : "点选消息或长按文字遮盖"}
                </Text>
                <Action
                  label={draft.working ? "发布中…" : "发布分享"}
                  kind="primary"
                  disabled={draft.working || !!draft.validation}
                  onPress={() => void draft.publish()}
                />
              </View>
            </View>
          </>
        )}
      </Animated.View>
    </View>
  );
}

export function ConversationShareManager({
  deviceId,
  onBack,
}: {
  deviceId: string;
  onBack: () => void;
}) {
  const list = useShareManager(shareCall(deviceId));
  const [copied, setCopied] = useState("");
  function remove(id: string) {
    const body = "删除后，访问此链接将显示 404。";
    if (web) {
      if (window.confirm(body)) void list.remove(id);
    } else {
      Alert.alert("删除分享", body, [
        { text: "取消", style: "cancel" },
        { text: "删除", style: "destructive", onPress: () => void list.remove(id) },
      ]);
    }
  }
  return (
    <>
      <View style={mobileStyles.header}>
        <Action icon="chevron-back" label="返回" onPress={onBack} />
        <Text
          accessibilityRole="header"
          numberOfLines={1}
          style={[mobileStyles.chatTitle, styles.grow]}
        >
          分享管理
        </Text>
        <Action
          icon="refresh-outline"
          label="刷新分享"
          disabled={list.working}
          onPress={() => void list.refresh()}
        />
      </View>
      <ScrollView style={styles.grow} contentContainerStyle={styles.records}>
        {!!list.error && (
          <Text accessibilityRole="alert" style={styles.muted}>
            {list.error}
          </Text>
        )}
        {list.working && !list.shares && <Text style={styles.muted}>正在读取分享…</Text>}
        {list.shares?.length === 0 && <Text style={styles.muted}>暂无分享链接</Text>}
        {list.shares?.map((row) => (
          <View key={row.id} style={styles.record}>
            <View style={styles.recordInfo}>
              <Text style={mobileStyles.taskTitle} numberOfLines={1}>
                {row.title}
              </Text>
              <View style={styles.recordMeta}>
                <Text style={styles.recordMetaText}>
                  {row.closed ? "已关闭 · " : ""}
                  {row.messages} 条消息
                </Text>
                <Text style={styles.recordMetaText}>到期 {shareExpiryLabel(row.expiresAt)}</Text>
              </View>
            </View>
            <View style={styles.recordActions}>
              <Action
                compact
                icon="trash-outline"
                label="删除分享"
                kind="danger"
                disabled={list.working}
                onPress={() => remove(row.id)}
              />
              <Expiry
                iconOnly
                value={row.expiresAt}
                label="编辑到期时间"
                disabled={list.working || row.closed}
                onChange={(time) => void list.update(row.id, time)}
              />
              <Action
                compact
                icon={copied === row.id ? "checkmark" : "copy-outline"}
                label={copied === row.id ? "已复制" : "复制链接"}
                disabled={list.working || row.closed}
                onPress={() => copyLink(row.url, () => setCopied(row.id))}
              />
            </View>
          </View>
        ))}
      </ScrollView>
    </>
  );
}

const styles = StyleSheet.create({
  grow: { flex: 1, minWidth: 0 },
  sheet: { ...StyleSheet.absoluteFillObject, backgroundColor: colors.surface, zIndex: 16 },
  toolbar: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    paddingHorizontal: 8,
    minHeight: 48,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.border,
  },
  heading: { color: colors.text, fontWeight: "600", fontSize: 17 },
  text: { color: colors.text, fontSize: 15 },
  muted: { color: colors.secondary, fontSize: 12 },
  range: { flexDirection: "row", alignItems: "center", paddingHorizontal: 8 },
  line: { flex: 1, borderTopWidth: StyleSheet.hairlineWidth, borderColor: colors.border },
  action: { paddingHorizontal: 8, minHeight: 36, justifyContent: "center", borderRadius: 8 },
  iconAction: mobileStyles.iconButton,
  compactIconAction: { width: 32, paddingHorizontal: 0 },
  actionText: { color: colors.text, fontWeight: "500", fontSize: 13 },
  primary: { backgroundColor: colors.strong, paddingHorizontal: 12 },
  primaryText: { color: "#fff" },
  actions: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 4 },
  thread: { gap: 8, padding: 8 },
  row: { flexDirection: "row", alignItems: "flex-start", gap: 8, padding: 8, borderRadius: 8 },
  selected: { backgroundColor: colors.canvas },
  inlineControls: { paddingHorizontal: 8, paddingVertical: 4, gap: 4 },
  inlineActions: { flexDirection: "row", alignItems: "center", gap: 8, minHeight: 28 },
  checkbox: {
    width: 20,
    height: 20,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: "#adadad",
    alignItems: "center",
    justifyContent: "center",
  },
  checked: { borderColor: colors.strong, backgroundColor: colors.strong },
  bubbleWrap: { maxWidth: "88%", minWidth: 0, flexShrink: 1 },
  userWrap: { marginStart: "auto", maxWidth: "79%" },
  roleLine: { flexDirection: "row", alignItems: "center", gap: 6, marginBottom: 4 },
  role: { fontSize: 12, color: colors.muted, flexShrink: 1 },
  userRole: { justifyContent: "flex-end" },
  agentLogo: { width: 16, height: 16, borderRadius: 3 },
  userText: { lineHeight: 23, includeFontPadding: false },
  userBubble: {
    backgroundColor: colors.hover,
    paddingVertical: 8,
    paddingHorizontal: 12,
    borderRadius: 12,
    borderBottomRightRadius: 4,
  },
  nativeText: {
    padding: 0,
    color: colors.text,
    fontSize: 15,
    lineHeight: 24,
    textAlignVertical: "top",
  },
  marked: { backgroundColor: "#f8e4b9" },
  masked: { backgroundColor: "#e4e4e4" },
  nativeAnnotation: {
    padding: 8,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.border,
    borderRadius: 8,
  },
  fields: { padding: 12, gap: 4, borderBottomWidth: 1, borderBottomColor: colors.border },
  input: {
    borderColor: colors.border,
    borderWidth: 1,
    borderRadius: 8,
    padding: 8,
    minHeight: 36,
    color: colors.text,
  },
  expiryTrigger: {
    flexDirection: "row",
    alignItems: "center",
    padding: 8,
    gap: 4,
    backgroundColor: colors.canvas,
    borderRadius: 8,
  },
  footer: { padding: 8, gap: 4, borderTopWidth: 1, borderTopColor: colors.border },
  result: { padding: 16, gap: 12 },
  scrim: {
    flex: 1,
    justifyContent: "center",
    alignItems: "center",
    backgroundColor: "#0004",
    padding: 16,
  },
  picker: {
    width: "100%",
    maxWidth: 500,
    maxHeight: "82%",
    padding: 12,
    gap: 8,
    borderRadius: 12,
    backgroundColor: colors.surface,
  },
  dates: { flexGrow: 0, maxHeight: 216 },
  dateRow: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    padding: 8,
    minHeight: 36,
    borderRadius: 8,
  },
  clock: { width: 44, textAlign: "center" },
  records: { gap: 8, paddingTop: 12, paddingBottom: 24 },
  record: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    paddingVertical: 6,
    paddingStart: 12,
    paddingEnd: 4,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.border,
    borderRadius: 10,
  },
  recordInfo: { flex: 1, minWidth: 0, gap: 3 },
  recordMeta: { flexDirection: "row", flexWrap: "wrap", columnGap: 8, rowGap: 2 },
  recordMetaText: { color: colors.secondary, fontSize: 11, lineHeight: 15 },
  recordActions: { flexDirection: "row", alignItems: "center", flexShrink: 0 },
});
