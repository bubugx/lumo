import type { TextInput } from "react-native";
import { Action, ControlSwitch, ThemedTextInput } from "./MobileControls";
import { FieldInput, SelectTrigger } from "./MobileFormControls";
import { compactControl } from "./mobile-control-size";
import { NavigationModal } from "./NavigationModal";
import { MobileHeaderButton, MobilePageHeader } from "./MobilePageHeader";
import { useBrowserOverlayBack } from "./navigation";
import { localize, mobileLanguage } from "./mobile-copy";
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
  ActivityIndicator,
  Alert,
  Animated,
  BackHandler,
  Image,
  Platform,
  Pressable,
  ScrollView,
  Share,
  StyleSheet,
  Text,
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
  shareRoleLabel,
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
import { useMobileStyles } from "./mobile-styles";
import { warn, useMobileTheme, createThemedStyles } from "./mobile-theme";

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
  "pi-roam": require("../desktop/public/agent-logos/pi-roam.png"),
  qwen: require("../desktop/public/agent-logos/qwen.png"),
  zcode: require("../desktop/public/agent-logos/zcode.png"),
};

function Expiry({
  value,
  onChange,
  label = localize("到期时间", "Expiration"),
  disabled,
  iconOnly,
}: {
  value: number;
  onChange: (time: number) => void;
  label?: string;
  disabled?: boolean;
  iconOnly?: boolean;
}) {
  const { colors } = useMobileTheme();
  const styles = useStyles();
  const [open, setOpen] = useState(false);
  const [clock, setClock] = useState({ day: "", hour: "", minute: "" });
  const expiration = iconOnly ? "" : shareExpiryLabel(value, mobileLanguage.getLocale());
  const now = Date.now();
  const time = Number(
    new Date(`${clock.day}T${clock.hour.padStart(2, "0")}:${clock.minute.padStart(2, "0")}`),
  );
  const error =
    !clock.hour || !clock.minute || Number(clock.hour) > 23 || Number(clock.minute) > 59
      ? localize("请输入有效的小时和分钟", "Enter a valid hour and minute")
      : shareExpiryError(time, now, localize);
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
          plain
          iconOnly
          icon="pencil-outline"
          title={label}
          disabled={disabled}
          onPress={openPicker}
        />
      ) : (
        <SelectTrigger
          accessibilityLabel={label}
          accessibilityValue={{ text: expiration }}
          aria-haspopup="dialog"
          value={localize("有效期至 {1}", "Expires {1}", expiration)}
          icon="calendar-outline"
          expanded={open}
          disabled={disabled}
          onPress={openPicker}
        />
      )}
      <NavigationModal
        transparent
        visible={open}
        animationType="none"
        onRequestClose={() => setOpen(false)}
      >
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
                  aria-checked={day === clock.day}
                  key={day}
                  onPress={() => setClock({ ...clock, day })}
                  style={styles.dateRow}
                >
                  <View style={[styles.dateFace, day === clock.day && styles.selected]}>
                    <Text style={styles.dateLabel}>
                      {new Date(`${day}T12:00`).toLocaleDateString(mobileLanguage.getLocale())}
                    </Text>
                    {day === clock.day && (
                      <Ionicons name="checkmark" size={14} color={colors.text} />
                    )}
                  </View>
                </Pressable>
              ))}
            </ScrollView>
            <View style={styles.actions}>
              <Text style={styles.muted}>{localize("时间", "Time")}</Text>
              <FieldInput
                accessibilityLabel={localize("小时", "Hour")}
                inputMode="numeric"
                maxLength={2}
                style={styles.clock}
                value={clock.hour}
                onChangeText={(hour) => setClock({ ...clock, hour: hour.replace(/\D/g, "") })}
              />
              <Text style={styles.text}>:</Text>
              <FieldInput
                accessibilityLabel={localize("分钟", "Minute")}
                inputMode="numeric"
                maxLength={2}
                style={styles.clock}
                value={clock.minute}
                onChangeText={(minute) => setClock({ ...clock, minute: minute.replace(/\D/g, "") })}
              />
            </View>
            {!!error && <Text style={styles.muted}>{error}</Text>}
            <View style={styles.actions}>
              <Action plain title={localize("取消", "Cancel")} onPress={() => setOpen(false)} />
              <Action
                title={localize("确定到期时间", "Confirm expiration")}
                disabled={!!error}
                onPress={() => {
                  onChange(time);
                  setOpen(false);
                }}
              />
            </View>
          </View>
        </View>
      </NavigationModal>
    </>
  );
}

export function MobileShareMessageControls({
  id,
  role,
  draft,
}: {
  id: string;
  role: DraftMessage["role"];
  draft: ReturnType<typeof useShareDraft>;
}) {
  const styles = useStyles();
  const [annotating, setAnnotating] = useState(false);
  const { colors } = useMobileTheme();
  const row = draft.byId.get(id);
  return (
    <View style={styles.inlineControls}>
      <View style={styles.inlineActions}>
        <Pressable
          accessibilityRole="checkbox"
          accessibilityLabel={localize(
            "选择这条{1}消息",
            "Select this {1} message",
            shareRoleLabel(role, localize),
          )}
          accessibilityState={{ checked: !!row?.included, disabled: draft.working }}
          aria-checked={!!row?.included}
          disabled={draft.working}
          onPress={() => draft.include(id, !row?.included)}
          hitSlop={8}
          style={[styles.checkbox, row?.included && styles.checked]}
        >
          {row?.included && <Ionicons name="checkmark" size={13} color={colors.onStrong} />}
        </Pressable>
        {!!row?.masks.length && (
          <Text style={styles.muted}>{localize("已标注遮盖", "Marked for redaction")}</Text>
        )}
        {row?.kept && (
          <Text style={styles.muted}>{localize("仅分享选区", "Share selection only")}</Text>
        )}
        {!web && (
          <Action
            plain
            title={
              annotating
                ? localize("完成标注", "Finish marking")
                : localize("标注文字", "Mark text")
            }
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
  const { colors } = useMobileTheme();
  const styles = useStyles();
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
                style={[styles.agentLogo, row.agent?.logo === "pi-roam" && { borderRadius: 0 }]}
                resizeMode="contain"
              />
            ) : (
              <Ionicons
                name="hardware-chip-outline"
                size={20}
                color={colors.secondary}
                aria-hidden
              />
            ))}
          <Text style={[styles.role, user && styles.userLabel]} numberOfLines={1}>
            {user
              ? localize("用户", "User")
              : row.agent?.name || shareRoleLabel(row.role, localize)}
          </Text>
        </View>
        <View style={user ? styles.userBubble : undefined}>
          {raw ? (
            <Text
              selectable
              style={styles.source}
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
            plain
            title={
              annotating
                ? localize("完成标注", "Finish marking")
                : localize("标注文字", "Mark text")
            }
            onPress={() => setAnnotating(!annotating)}
            disabled={draft.working}
          />
        )}
        {annotating && <NativeShareText row={row} draft={draft} preview />}
        {row.truncated && (
          <Action
            plain
            title={localize("读取剩余正文", "Load remaining text")}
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
  const styles = useStyles();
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
      <ThemedTextInput
        variant="unstyled"
        ref={input}
        multiline
        scrollEnabled={false}
        editable={!draft.working}
        autoCorrect={false}
        autoCapitalize="none"
        showSoftInputOnFocus={false}
        accessibilityLabel={localize("长按选择要标注的文字", "Press and hold to select text")}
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
      </ThemedTextInput>
      {selection && (
        <View
          style={styles.actions}
          accessibilityLabel={localize("处理选中文字", "Edit selected text")}
        >
          {masks.length ? (
            <Action
              plain
              title={localize("取消遮盖", "Undo redaction")}
              disabled={draft.working}
              onPress={() => {
                input.current?.blur();
                draft.unmask(row.id, masks);
                setSelection(undefined);
              }}
            />
          ) : (
            <>
              <Action plain title={localize("遮盖", "Redact")} onPress={() => choose("mask")} />
              <Action
                plain
                title={localize("仅保留选区", "Keep selection only")}
                onPress={() => choose("keep")}
              />
            </>
          )}
        </View>
      )}
      {!preview && row.truncated && (
        <Action
          plain
          title={localize("读取剩余正文", "Load remaining text")}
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
  void Clipboard.setStringAsync(url).then(onCopy, () =>
    warn(
      localize(
        "无法自动复制，请手动选择链接。",
        "Could not copy automatically. Select the link manually.",
      ),
    ),
  );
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
  function back() {
    if (preview && draft.working) return true;
    if (preview && !draft.published) showPreview(false);
    else onClose();
    return true;
  }
  useBrowserOverlayBack(!!target, back);
  useEffect(() => {
    if (!target) return;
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
  const styles = useStyles();
  const { draft, onClose, motion } = share;
  return (
    <Animated.View style={{ opacity: motion }}>
      <MobilePageHeader
        title={localize("选择分享消息", "Select messages")}
        leading={{ icon: "close", label: localize("取消分享", "Cancel share"), onPress: onClose }}
        actions={
          <View style={styles.actions}>
            <Text style={styles.muted}>{localize("全选", "Select all")}</Text>
            <ControlSwitch
              accessibilityLabel={localize("全选消息", "Select all messages")}
              value={draft.allSelected}
              disabled={draft.working || !draft.messages.length}
              onValueChange={() => void draft.toggleAll()}
            />
          </View>
        }
      />
      <View style={styles.range}>
        <View style={styles.line} />
        <Action
          plain
          title={localize("从这里选到最后一条", "Select from here to the end")}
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
  const styles = useStyles();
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
            ? localize("已选 {1} 条", "Selected: {1}", draft.included.length)
            : web
              ? localize("勾选消息，或选中文字遮盖", "Select messages or mark text to redact")
              : localize("勾选要分享的消息", "Select messages to share")}
        </Text>
        {!draft.started && draft.error && !draft.working && (
          <Action
            plain
            title={localize("重试", "Retry")}
            onPress={() => void draft.readHistory("initial")}
          />
        )}
        <Action
          title={localize("预览分享", "Preview share")}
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
  const { colors } = useMobileTheme();
  const webMenuStyle: CSSProperties = {
    zIndex: 9999,
    display: "flex",
    gap: 6,
    alignItems: "center",
    padding: "4px 6px",
    background: colors.surface,
    borderRadius: 8,
    border: `1px solid ${colors.border}`,
    boxShadow: `0 4px 16px ${colors.shadow}22`,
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
  return web ? (
    <>
      <style>
        {webMenuButtons +
          (preview
            ? `::highlight(share-preview-annotation) { background: ${colors.canvas}; }`
            : `::highlight(share-annotation) { color: inherit; background: ${colors.annotationSelection}; }`)}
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
  const styles = useStyles();
  const { colors } = useMobileTheme();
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
        <MobilePageHeader
          title={
            draft.published
              ? localize("分享链接已生成", "Share link created")
              : localize("分享预览", "Share preview")
          }
          leading={
            draft.published
              ? {
                  icon: "checkmark",
                  label: localize("完成", "Done"),
                  onPress: onClose,
                  disabled: draft.working,
                }
              : {
                  icon: "chevron-back",
                  label: localize("返回选择", "Back to selection"),
                  onPress: () => showPreview(false),
                  disabled: draft.working,
                }
          }
          actions={
            !draft.published && (
              <>
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={
                    raw
                      ? localize("查看格式预览", "Preview formatting")
                      : localize("核对发布原文", "Review source text")
                  }
                  style={({ pressed }) => [styles.formatButton, pressed && styles.selected]}
                  onPress={() => setRaw((current) => !current)}
                >
                  <Ionicons
                    name={raw ? "eye-outline" : "code-slash-outline"}
                    size={16}
                    color={colors.secondary}
                  />
                  <Text style={styles.actionText}>
                    {raw ? localize("预览", "Preview") : localize("原文", "Source")}
                  </Text>
                </Pressable>
                <MobileHeaderButton
                  icon="close"
                  label={localize("取消分享", "Cancel share")}
                  onPress={onClose}
                  disabled={draft.working}
                />
              </>
            )
          }
        />
        {draft.published ? (
          <View style={styles.result}>
            <Text style={styles.muted}>
              {localize(
                "链接有效期至 {1}。",
                "Link expires {1}.",
                shareExpiryLabel(draft.published.expiresAt, mobileLanguage.getLocale()),
              )}
            </Text>
            <Text selectable style={styles.text}>
              {draft.published.url}
            </Text>
            <View style={styles.actions}>
              <Action
                title={copied ? localize("已复制", "Copied") : localize("复制链接", "Copy link")}
                onPress={() => copyLink(draft.published!.url, () => setCopied(true))}
              />
              {!web && (
                <Action
                  plain
                  title={localize("发送链接", "Send link")}
                  onPress={() => void Share.share({ message: draft.published!.url })}
                />
              )}
            </View>
          </View>
        ) : (
          <>
            <ScrollView
              style={styles.grow}
              keyboardShouldPersistTaps="always"
              {...(web ? { dataSet: { shareScroll: "" } } : {})}
            >
              <View style={styles.fields}>
                <View style={styles.titleRow}>
                  <FieldInput
                    accessibilityLabel={localize("分享标题", "Share title")}
                    placeholder={draft.content.title}
                    style={styles.title}
                    maxLength={shareLimits.title}
                    value={draft.title}
                    onChangeText={draft.setTitle}
                    editable={!draft.working}
                  />
                  <View style={styles.editHint} pointerEvents="none" aria-hidden>
                    <Ionicons name="pencil-outline" size={16} color={colors.muted} />
                  </View>
                </View>
                {!!draft.title && draft.content.title !== draft.title.trim() && (
                  <Text style={styles.muted}>
                    {localize("公开标题为", "Public title")} {draft.content.title}
                  </Text>
                )}
                <View style={styles.metadata}>
                  <Text style={styles.metaText} accessibilityLiveRegion="polite">
                    {localize(
                      "{1} 条消息",
                      draft.included.length === 1 ? "1 message" : "{1} messages",
                      draft.included.length,
                    )}
                  </Text>
                  <Expiry
                    value={draft.expiresAt}
                    onChange={draft.setExpiresAt}
                    disabled={draft.working}
                  />
                </View>
              </View>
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
            <View style={[styles.footer, styles.previewFooter]}>
              {!!(draft.error || (draft.included.length && draft.validation)) && (
                <Text accessibilityRole="alert" style={styles.muted}>
                  {draft.error || draft.validation}
                </Text>
              )}
              <View style={styles.actions}>
                <Text style={[styles.muted, styles.grow]}>
                  {localize("任何拿到链接的人都能查看。", "Anyone with the link can view.")}
                </Text>
                <Action
                  title={
                    draft.working
                      ? localize("发布中…", "Publishing…")
                      : localize("发布分享", "Publish share")
                  }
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
  visible,
  foreground,
  onBack,
}: {
  deviceId: string;
  visible: boolean;
  foreground: boolean;
  onBack: () => void;
}) {
  const list = useShareManager(shareCall(deviceId), visible && foreground);
  return visible ? <ShareManagerPage list={list} onBack={onBack} /> : null;
}

function ShareManagerPage({
  list,
  onBack,
}: {
  list: ReturnType<typeof useShareManager>;
  onBack: () => void;
}) {
  const { colors } = useMobileTheme();
  const mobileStyles = useMobileStyles();
  const styles = useStyles();
  const loading = !list.shares && !list.error;
  const empty = list.shares?.length === 0 && !list.error;
  const [copied, setCopied] = useState("");
  function remove(id: string) {
    const body = localize(
      "删除后，访问此链接将显示 404。",
      "Anyone following this link will see a 404 after deletion.",
    );
    if (web) {
      if (window.confirm(body)) void list.remove(id);
    } else {
      Alert.alert(localize("删除分享", "Delete share"), body, [
        { text: localize("取消", "Cancel"), style: "cancel" },
        {
          text: localize("删除", "Delete"),
          style: "destructive",
          onPress: () => void list.remove(id),
        },
      ]);
    }
  }
  return (
    <>
      <MobilePageHeader
        title={localize("分享管理", "Manage shares")}
        leading={{ icon: "chevron-back", label: localize("返回", "Back"), onPress: onBack }}
        actions={
          <MobileHeaderButton
            icon="refresh-outline"
            label={localize("刷新分享", "Refresh shares")}
            disabled={list.working}
            onPress={() => void list.refresh()}
          />
        }
      />
      <ScrollView
        style={styles.grow}
        contentContainerStyle={empty || loading ? styles.recordsEmpty : styles.records}
      >
        {!!list.error && (
          <Text accessibilityRole="alert" style={styles.muted}>
            {list.error}
          </Text>
        )}
        {loading && (
          <ActivityIndicator
            accessibilityLabel={localize("正在读取分享…", "Loading shares…")}
            color={colors.accent}
          />
        )}
        {empty && (
          <>
            <View style={styles.recordsEmptyIcon} aria-hidden>
              <Ionicons name="link-outline" size={32} color={colors.brand} />
            </View>
            <Text style={styles.recordsEmptyTitle}>
              {localize("暂无分享链接", "No share links")}
            </Text>
          </>
        )}
        {list.shares?.map((row) => (
          <View key={row.id} style={styles.record}>
            <View style={styles.recordInfo}>
              <Text style={mobileStyles.taskTitle} numberOfLines={1}>
                {row.title}
              </Text>
              <View style={styles.recordMeta}>
                <Text style={styles.recordMetaText}>
                  {row.closed ? localize("已关闭 · ", "Closed · ") : ""}
                  {row.messages} {localize("条消息", "messages")}
                </Text>
                <Text style={styles.recordMetaText}>
                  {localize("到期", "Expires")}{" "}
                  {shareExpiryLabel(row.expiresAt, mobileLanguage.getLocale())}
                </Text>
              </View>
            </View>
            <View style={styles.recordActions}>
              <Action
                plain
                iconOnly
                icon="trash-outline"
                title={localize("删除分享", "Delete share")}
                destructive
                disabled={list.working}
                onPress={() => remove(row.id)}
              />
              <Expiry
                iconOnly
                value={row.expiresAt}
                label={localize("编辑到期时间", "Edit expiration")}
                disabled={list.working || row.closed}
                onChange={(time) => void list.update(row.id, time)}
              />
              <Action
                plain
                iconOnly
                icon={copied === row.id ? "checkmark" : "copy-outline"}
                title={
                  copied === row.id
                    ? localize("已复制", "Copied")
                    : localize("复制链接", "Copy link")
                }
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

const useStyles = createThemedStyles(({ colors }) => ({
  grow: { flex: 1, minWidth: 0 },
  sheet: { ...StyleSheet.absoluteFillObject, backgroundColor: colors.surface, zIndex: 16 },
  heading: { color: colors.text, fontWeight: "600", fontSize: 17 },
  text: { color: colors.text, fontSize: 15 },
  muted: { color: colors.secondary, fontSize: 12 },
  range: { flexDirection: "row", alignItems: "center", paddingHorizontal: 8 },
  line: { flex: 1, borderTopWidth: StyleSheet.hairlineWidth, borderColor: colors.border },
  actionText: { ...compactControl.label, color: colors.text, fontWeight: "500" },
  actions: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 4 },
  formatButton: {
    flexDirection: "row",
    alignItems: "center",
    minHeight: 44,
    paddingHorizontal: 8,
    gap: 6,
    borderRadius: 8,
  },
  thread: {
    alignSelf: "center",
    width: "100%",
    maxWidth: 760,
    gap: 28,
    paddingHorizontal: 12,
    paddingVertical: 24,
  },
  row: { flexDirection: "row", alignItems: "flex-start" },
  selected: { backgroundColor: colors.canvas },
  inlineControls: { paddingHorizontal: 8, paddingVertical: 4, gap: 4 },
  inlineActions: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    minHeight: compactControl.face.minHeight,
  },
  checkbox: {
    width: 20,
    height: 20,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: colors.inputBorder,
    alignItems: "center",
    justifyContent: "center",
  },
  checked: { borderColor: colors.strong, backgroundColor: colors.strong },
  bubbleWrap: { width: "100%", minWidth: 0, flexShrink: 1 },
  userWrap: { marginStart: "auto", width: "auto", maxWidth: "88%" },
  roleLine: { flexDirection: "row", alignItems: "center", gap: 8, marginBottom: 8 },
  role: { fontSize: 14, color: colors.text, fontWeight: "600", flexShrink: 1 },
  userLabel: { fontSize: 13, color: colors.secondary, fontWeight: "500" },
  userRole: { justifyContent: "flex-end" },
  agentLogo: { width: 20, height: 20, borderRadius: 4 },
  source: { fontFamily: "monospace", fontSize: 14, color: colors.text, lineHeight: 22 },
  userBubble: {
    backgroundColor: colors.hover,
    paddingVertical: 10,
    paddingHorizontal: 14,
    borderRadius: 16,
    borderBottomRightRadius: 6,
  },
  nativeText: {
    padding: 0,
    color: colors.text,
    fontSize: 15,
    lineHeight: 24,
    textAlignVertical: "top",
  },
  marked: { backgroundColor: colors.annotation },
  masked: { backgroundColor: colors.redaction },
  nativeAnnotation: {
    padding: 8,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.border,
    borderRadius: 8,
  },
  fields: {
    width: "100%",
    maxWidth: 760,
    alignSelf: "center",
    paddingTop: 10,
    paddingBottom: 8,
    paddingHorizontal: 12,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.border,
  },
  titleRow: { justifyContent: "center" },
  title: { paddingEnd: 32 },
  editHint: { position: "absolute", end: 4 },
  metadata: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", columnGap: 12 },
  metaText: { color: colors.secondary, fontSize: 13, lineHeight: 18, flexShrink: 1 },
  footer: { padding: 8, gap: 4, borderTopWidth: 1, borderTopColor: colors.border },
  previewFooter: { paddingHorizontal: 12, paddingVertical: 10 },
  result: { padding: 16, gap: 12 },
  scrim: {
    flex: 1,
    justifyContent: "center",
    alignItems: "center",
    backgroundColor: colors.softScrim,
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
  dateRow: { minHeight: compactControl.targetSize, justifyContent: "center" },
  dateFace: {
    ...compactControl.face,
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
  },
  dateLabel: { ...compactControl.label, color: colors.text },
  clockField: { width: compactControl.targetSize },
  clock: { textAlign: "center" },
  records: { gap: 8, paddingTop: 12, paddingBottom: 24 },
  recordsEmpty: {
    flexGrow: 1,
    alignItems: "center",
    justifyContent: "center",
    gap: 16,
    padding: 24,
  },
  recordsEmptyIcon: {
    width: 72,
    height: 72,
    borderRadius: 24,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: colors.brandSoft,
  },
  recordsEmptyTitle: {
    color: colors.text,
    fontSize: 16,
    fontWeight: "600",
    lineHeight: 24,
    textAlign: "center",
  },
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
}));
