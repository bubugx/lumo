import { localize } from "./mobile-copy";
import { useEffect, useRef, useState } from "react";
import { ActivityIndicator, Text, View } from "react-native";
import type {
  RemoteComposerCatalog,
  RemoteComposerCommand,
  RemoteComposerItem,
} from "@lumo/protocol/remote-types";
import { mentionGroup, mentionMatches } from "@lumo/ui/mention-suggestions";
import { connection } from "./connection";
import { useMobileTheme } from "./mobile-theme";
import { useMobileStyles } from "./mobile-styles";
import { Pressable } from "./MobileControls";
import {
  composerScopeKey,
  createComposerCatalogCache,
  type ComposerScope,
  type composerToken,
} from "./composer-catalog";
const catalogs = createComposerCatalogCache(({ deviceId, background, ...args }, refresh) =>
  connection.requestToDevice<RemoteComposerCatalog>(
    deviceId,
    background ? "native_composer" : "composer_catalog",
    { ...args, refresh },
  ),
);
export function useComposerCatalog(
  scope: ComposerScope | undefined,
  connected: boolean,
  trigger?: string,
) {
  const key = scope ? composerScopeKey(scope) : "";
  const [catalog, setCatalog] = useState<RemoteComposerCatalog>();
  const [loadedKey, setLoadedKey] = useState("");
  const [loading, setLoading] = useState(false),
    [error, setError] = useState("");
  const [retry, setRetry] = useState(0);
  const consumedRetry = useRef(0);
  useEffect(() => {
    let alive = true;
    setLoadedKey(key);
    setCatalog(scope ? catalogs.peek(scope) : undefined);
    setError("");
    if (!scope || !connected) {
      setLoading(false);
      return;
    }
    setLoading(true);
    const force = retry !== consumedRetry.current;
    consumedRetry.current = retry;
    void catalogs
      .load(scope, force)
      .then((next) => {
        if (alive) setCatalog(next);
      })
      .catch((error: Error) => {
        if (alive) setError(error.message);
      })
      .finally(() => {
        if (alive) setLoading(false);
      });
    return () => {
      alive = false;
    };
  }, [key, connected, trigger, retry]);
  return {
    catalog: loadedKey === key ? catalog : scope ? catalogs.peek(scope) : undefined,
    loading,
    error,
    refresh: () => setRetry((n) => n + 1),
  };
}
export function ComposerSuggestions({
  token,
  catalog,
  loading,
  error,
  onSelect,
  onDismiss,
  onRefresh,
}: {
  token: NonNullable<ReturnType<typeof composerToken>>;
  catalog?: RemoteComposerCatalog;
  loading: boolean;
  error: string;
  onSelect: (item: RemoteComposerItem | RemoteComposerCommand) => void;
  onDismiss: () => void;
  onRefresh: () => void;
}) {
  const { colors } = useMobileTheme();
  const styles = useMobileStyles();
  const [limit, setLimit] = useState(20);
  useEffect(() => setLimit(20), [token.trigger, token.query]);
  const items = (token.trigger === "@" ? catalog?.mentions : catalog?.commands) || [];
  const matches = items.filter((item) =>
    mentionMatches(
      { ...item, keywords: `${"kind" in item ? item.kind : ""} ${item.description || ""}` },
      token.query,
    ),
  );
  return (
    <View
      accessibilityLabel={
        token.trigger === "@"
          ? localize("引用内容建议", "Reference suggestions")
          : localize("命令建议", "Command suggestions")
      }
      style={{
        borderTopWidth: 1,
        borderColor: colors.border,
        marginHorizontal: 5,
        marginBottom: 4,
      }}
    >
      <View style={{ flexDirection: "row", alignItems: "center", minHeight: 40, gap: 8 }}>
        <Text style={[styles.smallMuted, { flex: 1 }]}>
          {token.trigger === "@"
            ? localize("引用内容", "Reference content")
            : localize("命令", "Command")}
          {loading ? localize(" · 正在更新…", " · Updating…") : ""}
        </Text>
        {loading && <ActivityIndicator size="small" color={colors.accent} />}
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={localize("刷新引用和命令", "Refresh references and commands")}
          onPress={onRefresh}
          style={{ minWidth: 44, minHeight: 44, justifyContent: "center" }}
        >
          <Text style={styles.smallMuted}>{localize("刷新", "Refresh")}</Text>
        </Pressable>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={localize("关闭输入建议", "Close input suggestions")}
          onPress={onDismiss}
          style={{ minWidth: 44, minHeight: 44, justifyContent: "center" }}
        >
          <Text style={styles.smallMuted}>{localize("关闭", "Close")}</Text>
        </Pressable>
      </View>
      <View>
        {matches.slice(0, limit).map((item) => (
          <Pressable
            key={item.id}
            accessibilityRole="button"
            accessibilityLabel={localize(
              "选择{1}：{2}",
              "Select {1}: {2}",
              token.trigger === "@" ? localize("引用", "reference") : localize("命令", "Command"),
              item.name,
            )}
            onPress={() => onSelect(item)}
            style={{
              minHeight: 48,
              paddingVertical: 6,
              paddingHorizontal: 8,
              flexDirection: "row",
              alignItems: "center",
              gap: 8,
            }}
          >
            <Text style={{ fontSize: 14, color: colors.accent }}>{token.trigger}</Text>
            <View style={{ flex: 1, minWidth: 0 }}>
              <Text numberOfLines={1} style={styles.contextText}>
                {item.name}
              </Text>
              {!!item.description && (
                <Text numberOfLines={1} style={styles.smallMuted}>
                  {item.description}
                </Text>
              )}
            </View>
            <Text style={styles.smallMuted}>
              {token.trigger === "@" ? mentionGroup(item) : localize("命令", "Command")}
            </Text>
          </Pressable>
        ))}
        {!matches.length && (
          <Text accessibilityLiveRegion="polite" style={[styles.smallMuted, { padding: 8 }]}>
            {loading && !catalog
              ? localize(
                  "正在读取电脑上的引用和命令…",
                  "Loading references and commands from your computer…",
                )
              : error && !catalog
                ? localize(
                    "暂时无法读取，请重试或关闭建议继续输入。",
                    "Could not load suggestions. Retry or close them to keep typing.",
                  )
                : localize(
                    "没有匹配内容，可继续输入或关闭建议。",
                    "No matches. Keep typing or close suggestions.",
                  )}
          </Text>
        )}
        {matches.length > limit && (
          <Pressable
            accessibilityRole="button"
            onPress={() => setLimit((n) => n + 20)}
            style={{ minHeight: 44, justifyContent: "center" }}
          >
            <Text style={styles.smallMuted}>{localize("显示更多", "Show more")}</Text>
          </Pressable>
        )}
        {!!error && !!catalog && (
          <Text style={[styles.smallMuted, { padding: 8 }]}>
            {localize(
              "目录暂未更新，继续使用已缓存的建议。",
              "The catalog is out of date. Showing cached suggestions.",
            )}
          </Text>
        )}
      </View>
    </View>
  );
}
