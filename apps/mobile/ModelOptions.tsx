import { useEffect, useRef, useState } from "react";
import { ActivityIndicator, Text, View } from "react-native";
import AsyncStorage from "@react-native-async-storage/async-storage";
import type { RemoteModelOptions } from "@lumo/protocol/remote-types";
import { visibleModelReasoningEfforts } from "@lumo/protocol/reasoning-effort";
import { connection } from "./connection";
import { Pressable } from "./MobileControls";
import Ionicons from "./MobileIcon";
import { colors } from "./mobile-theme";
import { styles } from "./mobile-styles";
import {
  createModelCatalogCache,
  modelScopeKey,
  reasoningEffortLabel,
  selectedReasoningModel,
  type ModelScope,
} from "./model-catalog";

const catalogs = createModelCatalogCache(
  ({ deviceId, ...args }, refresh) =>
    connection.requestToDevice<RemoteModelOptions>(deviceId, "agent_models", { ...args, refresh }),
  AsyncStorage,
);

export function useModelCatalog(
  scope: ModelScope | undefined,
  connected: boolean,
  open: boolean,
  authorized: boolean,
  deviceId?: string,
) {
  const key = scope ? modelScopeKey(scope) : "";
  const [state, setState] = useState<{ key: string; catalog?: RemoteModelOptions }>({ key: "" });
  const [loading, setLoading] = useState(false),
    [error, setError] = useState("");
  const [retry, setRetry] = useState(0);
  const consumed = useRef(0);
  useEffect(() => {
    let active = true;
    setError("");
    setLoading(false);
    if (!scope || !authorized) {
      if (deviceId && !authorized) catalogs.invalidateDevice(deviceId);
      setState({ key });
      return;
    }
    setState({ key, catalog: catalogs.peek(scope) });
    const force = retry !== consumed.current;
    consumed.current = retry;
    void catalogs
      .restore()
      .then(async () => {
        if (!active) return;
        setState({ key, catalog: catalogs.peek(scope) });
        if (!open || !connected) return;
        setLoading(force || !catalogs.fresh(scope));
        const catalog = await catalogs.load(scope, force);
        if (active) {
          setState({ key, catalog });
          setError(catalog.error || "");
        }
      })
      .catch((error: Error) => {
        if (active) setError(error.message);
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [key, connected, open, authorized, retry, deviceId]);
  return {
    catalog:
      authorized && scope ? (state.key === key ? state.catalog : catalogs.peek(scope)) : undefined,
    loading,
    error,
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
  const model = selectedReasoningModel(catalog, value);
  const efforts = visibleModelReasoningEfforts(model?.id, model?.supportedReasoningEfforts || []);
  const options =
    kind === "model"
      ? [
          { id: "", name: "跟随 CLI 默认" },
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
              ? `自动（默认：${reasoningEffortLabel(model.defaultReasoningEffort, efforts)}）`
              : "自动（模型默认）",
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
          justifyContent: "space-between",
          minHeight: 44,
        }}
      >
        <Text style={styles.smallMuted}>
          {loading && catalog ? "正在更新模型列表…" : "模型与思考设置"}
        </Text>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="刷新模型列表"
          disabled={disabled || loading}
          onPress={onRefresh}
          style={{ minWidth: 44, minHeight: 44, justifyContent: "center", alignItems: "center" }}
        >
          <Text style={[styles.smallMuted, (disabled || loading) && { opacity: 0.4 }]}>刷新</Text>
        </Pressable>
      </View>
      {options.map((item) => (
        <Pressable
          key={item.id}
          accessibilityRole="button"
          accessibilityLabel={kind === "effort" ? `思考深度：${item.name}` : item.name}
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
        <ActivityIndicator accessibilityLabel="正在读取模型" color={colors.accent} />
      )}
      {!!error && (
        <Text accessibilityRole="alert" style={styles.empty}>
          {catalog?.native.length ? `暂时无法更新，保留已加载的模型。${error}` : error}
        </Text>
      )}
      {kind === "effort" && catalog && !efforts.length && (
        <Text style={styles.empty}>当前模型未提供可选择的思考深度，使用模型默认设置。</Text>
      )}
      {kind === "model" &&
        catalog &&
        !catalog.native.length &&
        !catalog.profiles.length &&
        !error && <Text style={styles.empty}>当前 Agent 使用 CLI 默认模型。</Text>}
    </>
  );
}
