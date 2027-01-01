import { ActivityIndicator, ScrollView, Text, View } from "react-native";
import Ionicons from "./MobileIcon";
import { Action } from "./MobileControls";
import { connectionMessage, localize } from "./mobile-copy";
import { createThemedStyles, useMobileTheme } from "./mobile-theme";

export function TaskLoadState({
  kind,
  title,
  description,
  retry,
  retryLabel,
  disabled,
}: {
  kind: "connection" | "loading" | "update" | "timeout" | "error";
  title: string;
  description?: string;
  retry?: () => void;
  retryLabel?: string;
  disabled?: boolean;
}) {
  const s = useStyles();
  const { colors } = useMobileTheme();
  const icon =
    kind === "timeout"
      ? "time-outline"
      : kind === "connection"
        ? "cloud-offline-outline"
        : kind === "update"
          ? "arrow-up-outline"
          : "alert-outline";
  return (
    <ScrollView style={s.viewport} contentContainerStyle={s.content}>
      <View
        style={s.copy}
        accessibilityLiveRegion="polite"
        accessibilityRole={kind === "timeout" || kind === "error" ? "alert" : undefined}
      >
        <View style={s.illustration} accessible={false} aria-hidden>
          <View style={s.dot} />
          <View style={s.dash} />
          <View style={s.monitor}>
            <View style={s.display}>
              <View style={s.line} />
              <View style={[s.line, s.shortLine]} />
            </View>
            <View style={s.stand} />
          </View>
          <View style={s.badge}>
            {kind === "loading" ? (
              <ActivityIndicator size="small" color={colors.accent} />
            ) : (
              <Ionicons
                name={icon}
                size={21}
                color={kind === "error" ? colors.danger : colors.text}
              />
            )}
          </View>
        </View>
        <Text accessibilityRole="header" style={s.title}>
          {title}
        </Text>
        {!!description && <Text style={s.description}>{description}</Text>}
      </View>
      {retry && (
        <Action
          title={retryLabel ?? localize("重试", "Retry")}
          icon="refresh-outline"
          variant="default"
          disabled={disabled}
          onPress={retry}
        />
      )}
    </ScrollView>
  );
}

export function TaskLoadError({
  message,
  retry,
  disabled,
}: {
  message: string;
  retry: () => void;
  disabled?: boolean;
}) {
  const copy = connectionMessage(message);
  const timeout = /超时|took too long|timed out/i.test(copy);
  return (
    <TaskLoadState
      kind={timeout ? "timeout" : "error"}
      title={
        timeout
          ? localize("电脑响应超时", "Computer response timed out")
          : localize("暂时无法读取任务", "Couldn’t load tasks")
      }
      description={
        timeout
          ? localize(
              "确认电脑端 Lumo 正在运行后再试一次。",
              "Make sure Lumo is running on the computer, then try again.",
            )
          : copy
      }
      retry={retry}
      disabled={disabled}
    />
  );
}

const useStyles = createThemedStyles(({ colors }) => ({
  viewport: { flex: 1, minHeight: 0 },
  content: {
    flexGrow: 1,
    justifyContent: "center",
    alignItems: "center",
    paddingHorizontal: 20,
    paddingVertical: 28,
    gap: 14,
  },
  copy: { alignItems: "center", gap: 8, width: "100%", maxWidth: 312 },
  title: {
    color: colors.text,
    textAlign: "center",
    fontSize: 17,
    fontWeight: "700",
    lineHeight: 24,
  },
  description: { color: colors.secondary, textAlign: "center", fontSize: 14, lineHeight: 21 },
  illustration: {
    width: 136,
    height: 96,
    marginBottom: 6,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: 44,
    backgroundColor: colors.mintSoft,
  },
  monitor: { alignItems: "center", marginRight: 12 },
  display: {
    width: 66,
    height: 46,
    padding: 9,
    gap: 6,
    borderWidth: 2,
    borderColor: colors.accent,
    borderRadius: 8,
    backgroundColor: colors.surface,
  },
  line: { height: 4, width: 32, borderRadius: 2, backgroundColor: colors.selection },
  shortLine: { width: 21 },
  stand: { width: 25, height: 4, marginTop: 4, borderRadius: 2, backgroundColor: colors.accent },
  badge: {
    position: "absolute",
    right: 15,
    bottom: 15,
    width: 36,
    height: 36,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: 18,
    borderWidth: 2,
    borderColor: colors.mintSoft,
    backgroundColor: colors.surface,
  },
  dot: {
    position: "absolute",
    right: 25,
    top: 15,
    width: 6,
    height: 6,
    borderRadius: 3,
    backgroundColor: colors.mint,
  },
  dash: {
    position: "absolute",
    left: 15,
    bottom: 19,
    width: 11,
    height: 3,
    borderRadius: 2,
    backgroundColor: colors.mint,
  },
}));
