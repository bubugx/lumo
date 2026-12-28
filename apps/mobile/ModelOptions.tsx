import { localize } from "./mobile-copy";
import { useEffect, useRef, useState } from "react";
import { ActivityIndicator, Text, View } from "react-native";
import AsyncStorage from "@react-native-async-storage/async-storage";
import type { RemoteModelOptions } from "@lumo/protocol/remote-types";
import { visibleModelReasoningEfforts } from "@lumo/protocol/reasoning-effort";
import { connection } from "./connection";
import { Pressable } from "./MobileControls";
import Ionicons from "./MobileIcon";
import { useMobileTheme } from "./mobile-theme";
import { useMobileStyles } from "./mobile-styles";
import {
  createModelCatalogCache,
  modelScopeKey,
  type ModelScope,
} from "@lumo/protocol/remote-model-catalog";
import { reasoningEffortLabel, selectedReasoningModel } from "./model-catalog";

const catalogs = createModelCatalogCache(
  ({ deviceId, ...args }, refresh) =>
    connection.requestToDevice<RemoteModelOptions>(deviceId, "agent_models", { ...args, refresh }),
  AsyncStorage,
);

const nativeCatalogs = createModelCatalogCache(({ deviceId, ...args }, refresh) =>
  connection.requestToDevice<RemoteModelOptions>(deviceId, "native_models", {
    ...args,
    ...(!args.providerInstanceId ? { providerInstanceId: undefined } : {}),
    ...(!args.workspaceId ? { workspaceId: undefined } : {}),
    refresh,
  }),
);

export function useModelCatalog(
  scope: ModelScope | undefined,
  connected: boolean,
  authorized: boolean,
  deviceId?: string,
  background = false,
) {
  const cache = background ? nativeCatalogs : catalogs;
  const key = scope ? modelScopeKey(scope) + (background ? ":background" : "") : "";
  const [state, setState] = useState<{
    key: string;
    catalog?: RemoteModelOptions;
    loading?: boolean;
    error?: string;
  }>({ key: "" });
  const [retry, setRetry] = useState(0);
  const consumed = useRef(0);
  useEffect(() => {
    let active = true;
    if (!scope || !authorized) {
      if (deviceId && !authorized) cache.invalidateDevice(deviceId);
      setState({ key });
      return;
    }
    const force = retry !== consumed.current;
    consumed.current = retry;
    void cache
      .restore()
      .then(async () => {
        if (!active) return;
        const cached = cache.peek(scope);
        setState({ key, catalog: cached, loading: connected && (force || !cached) });
        if (!connected) return;
        const catalog = await cache.load(scope, force);
        if (active) setState({ key, catalog, error: force || !cached ? catalog.error : undefined });
      })
      .catch((error: Error) => {
        if (!active) return;
        const cached = cache.peek(scope);
        setState({ key, catalog: cached, error: force || !cached ? error.message : undefined });
      });
    return () => {
      active = false;
    };
  }, [key, connected, authorized, retry, deviceId, cache]);
  return {
    catalog:
      authorized && scope ? (state.key === key ? state.catalog : cache.peek(scope)) : undefined,
    loading: authorized && state.key === key && !!state.loading,
    error: authorized && state.key === key ? state.error || "" : "",
    refresh: () => setRetry((value) => value + 1),
  };
}

export function ModelOptions({
  kind,
  catalog,
  value,
  effort,
  loading,
  error,
  disabled,
  onModel,
  onEffort,
  onRefresh,
  customModels = true,
}: {
  kind: "model" | "effort";
  catalog?: RemoteModelOptions;
  value: string;
  effort: string;
  loading: boolean;
  error: string;
  disabled: boolean;
  onModel: (value: string) => void;
  onEffort: (value: string) => void;
  onRefresh: () => void;
  customModels?: boolean;
}) {
  const { colors } = useMobileTheme();
  const styles = useMobileStyles();
  const model = selectedReasoningModel(catalog, value);
  const efforts = visibleModelReasoningEfforts(model?.id, model?.supportedReasoningEfforts || []);
  const options =
    kind === "model"
      ? [
          { id: "", name: localize("跟随 CLI 默认", "Use CLI default") },
          ...(catalog?.native || []).map((item) => ({ id: "native:" + item.id, name: item.name })),
          ...(customModels ? catalog?.profiles || [] : []).map((item) => ({
            id: "custom:" + item.id,
            name: item.name,
          })),
        ]
      : [
          {
            id: "",
            name: model?.defaultReasoningEffort
              ? localize(
                  "自动（默认：{1}）",
                  "Automatic (default: {1})",
                  reasoningEffortLabel(model.defaultReasoningEffort, efforts),
                )
              : localize("自动（模型默认）", "Automatic (model default)"),
          },
          ...efforts.map((item) => ({
            id: item.reasoningEffort,
            name: reasoningEffortLabel(item.reasoningEffort, efforts),
          })),
        ];
  return (
    <>
      <View
        style={{
          flexDirection: "row",
          alignItems: "center",
          justifyContent: "flex-end",
          minHeight: 44,
        }}
      >
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={localize("刷新模型列表", "Refresh models")}
          disabled={disabled || loading}
          onPress={onRefresh}
          style={{ minWidth: 44, minHeight: 44, justifyContent: "center", alignItems: "center" }}
        >
          <Text style={[styles.smallMuted, (disabled || loading) && { opacity: 0.4 }]}>
            {localize("刷新", "Refresh")}
          </Text>
        </Pressable>
      </View>
      {options.map((item) => (
        <Pressable
          key={item.id}
          accessibilityRole="button"
          accessibilityLabel={
            kind === "effort"
              ? localize("思考深度：{1}", "Reasoning effort: {1}", item.name)
              : item.name
          }
          disabled={disabled}
          accessibilityState={{ selected: (kind === "model" ? value : effort) === item.id }}
          style={styles.sheetOption}
          onPress={() => (kind === "model" ? onModel(item.id) : onEffort(item.id))}
        >
          <Text style={styles.sheetOptionText}>{item.name}</Text>
          {(kind === "model" ? value : effort) === item.id && (
            <Ionicons name="checkmark" size={19} color={colors.accent} />
          )}
        </Pressable>
      ))}
      {loading && !catalog && (
        <ActivityIndicator
          accessibilityLabel={localize("正在读取模型", "Loading models")}
          color={colors.accent}
        />
      )}
      {!!error && (
        <Text accessibilityRole="alert" style={styles.empty}>
          {catalog?.native.length
            ? localize(
                "暂时无法更新，保留已加载的模型。{1}",
                "Models could not be updated. Showing the previously loaded list. {1}",
                error,
              )
            : error}
        </Text>
      )}
      {kind === "effort" && catalog && !efforts.length && (
        <Text style={styles.empty}>
          {localize(
            "当前模型未提供可选择的思考深度，使用模型默认设置。",
            "This model uses its default reasoning effort and offers no other options.",
          )}
        </Text>
      )}
      {kind === "model" &&
        catalog &&
        !catalog.native.length &&
        !catalog.profiles.length &&
        !error && (
          <Text style={styles.empty}>
            {localize("当前 Agent 使用 CLI 默认模型。", "This Agent uses the CLI's default model.")}
          </Text>
        )}
    </>
  );
}
