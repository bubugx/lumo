import type { TextInput } from "react-native";
import { localize } from "./mobile-copy";
import React, { useEffect, useLayoutEffect, useRef, useState } from "react";
import {
  Animated,
  Easing,
  Keyboard,
  Platform,
  StyleSheet,
  Text,
  View,
  ScrollView,
} from "react-native";
import { Pressable, ThemedTextInput, webFieldOutlineReset } from "./MobileControls";
import Ionicons from "./MobileIcon";
import { useMobileTheme } from "./mobile-theme";
import { useMobileStyles } from "./mobile-styles";
import { SessionFilters, SessionList, filterSessions, type SessionFilter } from "./SessionList";
import type { MobileSession } from "./connection";
import type { TaskIndicators } from "./TaskIndicator";

/** Shares the drawer's modal and layout viewport; keyboard resizing only affects results. */
export function MobileSearch({
  active,
  covered,
  presented,
  width,
  left,
  height,
  visibleHeight,
  top,
  bottom,
  padding,
  reduceMotion,
  query,
  onQuery,
  filter,
  onFilter,
  sessions,
  indicators,
  workspaces,
  selected,
  connected,
  onOpen,
  onManage,
  onBack,
  onExited,
}: {
  active: boolean;
  covered: boolean;
  presented: boolean;
  width: number;
  left: number;
  height: number;
  visibleHeight: number;
  top: number;
  bottom: number;
  padding: number;
  reduceMotion: boolean;
  query: string;
  onQuery: (value: string) => void;
  filter: SessionFilter;
  onFilter: (value: SessionFilter) => void;
  sessions: MobileSession[];
  indicators: TaskIndicators;
  workspaces: { id: string; name: string }[];
  selected: string;
  connected: boolean;
  onOpen: (session: MobileSession) => void;
  onManage: (session: MobileSession) => void;
  onBack: () => void;
  onExited: () => void;
}) {
  const { colors, nav } = useMobileTheme();
  const styles = useMobileStyles();
  const progress = useRef(new Animated.Value(0)).current;
  const panel = useRef<View>(null);
  const input = useRef<TextInput>(null);
  const [focused, setFocused] = useState(false);
  const wasCovered = useRef(false);
  const exited = useRef(onExited);
  exited.current = onExited;
  useLayoutEffect(() => {
    // Retained off-screen controls must not enter the modal's keyboard focus trap.
    const root = Platform.OS === "web" ? (panel.current as unknown as HTMLElement | null) : null;
    if (root) {
      root.inert = !active || covered;
      if (active && !covered && wasCovered.current) root.focus({ preventScroll: true });
    }
    if (!active || covered) {
      input.current?.blur();
      Keyboard.dismiss();
    }
    wasCovered.current = covered;
  }, [active, covered]);
  useEffect(() => {
    const animation = Animated.timing(progress, {
      toValue: active ? 1 : 0,
      duration: reduceMotion ? 0 : active ? 240 : 180,
      easing: Easing.out(Easing.cubic),
      useNativeDriver: true,
    });
    animation.start(({ finished }) => {
      if (!finished) return;
      if (!active) exited.current();
      else {
        // Safari scrolls a focused, still-translating input into view. Finish the
        // push first so keyboard focus cannot offset or interrupt the page.
        if (Platform.OS === "web")
          (input.current as unknown as HTMLInputElement)?.focus({ preventScroll: true });
        else input.current?.focus();
      }
    });
    return () => animation.stop();
  }, [active, reduceMotion, progress]);
  const cancel = () => {
    input.current?.blur();
    Keyboard.dismiss();
    onBack();
  };
  return (
    <Animated.View
      ref={panel}
      tabIndex={-1}
      testID="mobile-search-page"
      {...(Platform.OS === "web"
        ? {
            dataSet: {
              searchState: active ? "open" : presented ? "closing" : "closed",
            },
          }
        : {})}
      accessibilityLabel={localize("会话搜索页面", "Conversation search page")}
      aria-hidden={!active || covered}
      importantForAccessibility={!active || covered ? "no-hide-descendants" : "auto"}
      pointerEvents={active && !covered ? "auto" : "none"}
      style={[
        StyleSheet.absoluteFill,
        {
          width,
          left,
          height,
          backgroundColor: colors.surface,
          ...(Platform.OS === "web"
            ? ({ willChange: "transform", backfaceVisibility: "hidden" } as any)
            : {}),
          transform: [
            {
              translateX: progress.interpolate({
                inputRange: [0, 1],
                outputRange: [width, 0],
              }),
            },
          ],
        },
      ]}
    >
      <View
        style={{
          flex: 1,
          maxHeight: visibleHeight,
          paddingTop: top + 4,
          paddingBottom: bottom + 8,
          paddingHorizontal: padding,
        }}
      >
        <View style={styles.searchHeader}>
          <View style={styles.searchField}>
            <View
              pointerEvents="none"
              style={[styles.searchFace, focused && styles.searchFocused]}
            />
            <Ionicons name="search-outline" size={18} color={colors.muted} />
            <ThemedTextInput
              variant="inline"
              ref={input}
              accessibilityLabel={localize("搜索会话", "Search conversations")}
              placeholder={localize("搜索会话或项目名称", "Search chats or projects")}
              placeholderTextColor={colors.muted}
              value={query}
              onChangeText={onQuery}
              onFocus={() => setFocused(true)}
              onBlur={() => setFocused(false)}
              returnKeyType="search"
              style={[styles.searchInput, Platform.OS === "web" && webFieldOutlineReset]}
            />
            {!!query && (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={localize("清空搜索", "Clear search")}
                style={styles.iconButton}
                onPress={() => onQuery("")}
              >
                <Ionicons name="close-circle" size={18} color={colors.muted} />
              </Pressable>
            )}
          </View>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={localize("取消搜索", "Cancel search")}
            style={styles.searchCancel}
            onPress={cancel}
          >
            <Text style={{ color: nav.accent, fontSize: 16, fontWeight: "500" }}>
              {localize("取消", "Cancel")}
            </Text>
          </Pressable>
        </View>
        <View style={{ paddingVertical: 6 }}>
          <SessionFilters value={filter} onChange={onFilter} />
        </View>
        <ScrollView style={{ flex: 1 }} keyboardShouldPersistTaps="handled">
          <SessionList
            sessions={filterSessions(sessions, filter, query, workspaces, true)}
            indicators={indicators}
            workspaces={workspaces}
            selected={selected}
            connected={connected}
            onOpen={onOpen}
            onManage={onManage}
            empty={
              query
                ? localize("没有找到匹配的会话", "No matching conversations")
                : localize("暂无符合条件的会话", "No matching conversations")
            }
          />
        </ScrollView>
      </View>
    </Animated.View>
  );
}
