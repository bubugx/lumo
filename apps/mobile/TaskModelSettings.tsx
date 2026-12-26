import { NavigationModal } from "./NavigationModal";
import { localize } from "./mobile-copy";
import { useEffect, useState } from "react";
import { ScrollView, StyleSheet, Text, View } from "react-native";
import type { Snapshot } from "./connection";
import { ModelOptions, useModelCatalog } from "./ModelOptions";
import { Pressable } from "./MobileControls";
import Ionicons from "./MobileIcon";
import { useMobileTheme, createThemedStyles } from "./mobile-theme";
import { reasoningEffortLabel, selectedReasoningModel } from "./model-catalog";
import { usesCursorModelVariants } from "@lumo/protocol/reasoning-effort";
import { taskModelPatch, taskModelValue, type TaskModelSelection } from "./task-model-settings";

export function TaskModelSettings({
  value,
  agents,
  deviceId,
  connected,
  authorized,
  disabled,
  onChange,
}: {
  value: TaskModelSelection & { workspaceId: string };
  agents: Snapshot["agents"];
  deviceId: string;
  connected: boolean;
  authorized: boolean;
  disabled: boolean;
  onChange: (patch: Partial<TaskModelSelection>) => void;
}) {
  const { colors } = useMobileTheme();
  const s = useStyles();
  const [picker, setPicker] = useState<"model" | "effort">();
  const cursorModelVariants = usesCursorModelVariants(value.agentId);
  const customModels = agents.find((agent) => agent.id === value.agentId)?.customModels !== false;
  const { catalog, loading, error, refresh } = useModelCatalog(
    deviceId && value.agentId
      ? {
          deviceId,
          agentId: value.agentId,
          workspaceId: value.workspaceId,
          reasoningModel: !cursorModelVariants && !customModels ? value.nativeModel : undefined,
        }
      : undefined,
    connected,
    authorized,
    deviceId,
  );
  useEffect(() => {
    setPicker(undefined);
  }, [deviceId, value.agentId, value.workspaceId, disabled]);
  const selected = taskModelValue(value);
  const model = selectedReasoningModel(catalog, selected);
  const modelName = value.profileId
    ? catalog?.profiles.find((profile) => profile.id === value.profileId)?.name ||
      localize("自定义模型", "Custom model")
    : value.nativeModel
      ? model?.name || value.nativeModel
      : localize("跟随 CLI 默认", "Use CLI default");
  const button = (kind: "model" | "effort", label: string, name: string) => (
    <View style={s.field}>
      <Text style={s.label}>{label}</Text>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={
          kind === "model"
            ? localize("选择模型", "Choose a model")
            : localize("思考深度", "Reasoning effort")
        }
        disabled={disabled || !value.agentId}
        onPress={() => setPicker(kind)}
        style={s.picker}
      >
        <Text numberOfLines={2} ellipsizeMode="tail" style={s.pickerText}>
          {name}
        </Text>
        <Ionicons name="chevron-down" size={13} color={colors.muted} />
      </Pressable>
    </View>
  );
  return (
    <View style={s.root}>
      <View style={s.columns}>
        {button("model", localize("模型", "Model"), modelName)}
        {!cursorModelVariants &&
          (!!model?.supportedReasoningEfforts?.length || !!value.reasoningEffort) &&
          button(
            "effort",
            localize("思考深度", "Reasoning effort"),
            value.reasoningEffort
              ? reasoningEffortLabel(value.reasoningEffort, model?.supportedReasoningEfforts)
              : localize("自动", "Automatic"),
          )}
      </View>
      {loading && <Text style={s.hint}>{localize("正在读取模型列表…", "Loading models…")}</Text>}
      {!customModels && (
        <Text style={s.hint}>
          {localize(
            "当前 Agent 使用自身模型，可在上方切换。",
            "This Agent uses its own model. You can switch it above.",
          )}
        </Text>
      )}
      {!!error && (
        <Text style={s.hint}>
          {error} {localize("打开模型选择可刷新。", "Open model selection to refresh.")}
        </Text>
      )}
      <NavigationModal
        visible={!!picker}
        transparent
        animationType="none"
        onRequestClose={() => setPicker(undefined)}
      >
        <View style={s.overlay}>
          <Pressable
            style={StyleSheet.absoluteFill}
            accessibilityRole="button"
            accessibilityLabel={localize("关闭模型选择", "Close model selection")}
            onPress={() => setPicker(undefined)}
          />
          <View accessibilityViewIsModal style={s.sheet}>
            <Text style={s.sheetTitle}>
              {picker === "effort"
                ? localize("思考深度", "Reasoning effort")
                : localize("选择模型", "Choose a model")}
            </Text>
            <ScrollView>
              <ModelOptions
                kind={picker || "model"}
                catalog={catalog}
                customModels={customModels}
                value={selected}
                effort={value.reasoningEffort || ""}
                loading={loading}
                error={error}
                disabled={disabled}
                onModel={(next) => {
                  onChange(taskModelPatch(next));
                  setPicker(undefined);
                }}
                onEffort={(next) => {
                  onChange({ reasoningEffort: next || undefined });
                  setPicker(undefined);
                }}
                onRefresh={refresh}
              />
            </ScrollView>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={localize("完成模型选择", "Confirm model selection")}
              onPress={() => setPicker(undefined)}
              style={s.close}
            >
              <Text style={s.label}>{localize("完成", "Done")}</Text>
            </Pressable>
          </View>
        </View>
      </NavigationModal>
    </View>
  );
}

const useStyles = createThemedStyles(({ colors }) => ({
  root: { gap: 7 },
  columns: { flexDirection: "row", gap: 12 },
  field: { flex: 1, minWidth: 0, gap: 7 },
  label: { fontSize: 12, fontWeight: "500", color: colors.text },
  picker: {
    minHeight: 44,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.border,
    borderRadius: 7,
    paddingHorizontal: 10,
    flexDirection: "row",
    gap: 6,
    alignItems: "center",
  },
  pickerText: { flex: 1, minWidth: 0, fontSize: 12, color: colors.text },
  hint: { fontSize: 11, color: colors.secondary, lineHeight: 18 },
  overlay: {
    flex: 1,
    justifyContent: "flex-end",
    backgroundColor: colors.softScrim,
  },
  sheet: {
    width: "100%",
    maxWidth: 720,
    alignSelf: "center",
    maxHeight: "85%",
    backgroundColor: colors.surface,
    borderTopLeftRadius: 14,
    borderTopRightRadius: 14,
    padding: 20,
    paddingBottom: 30,
  },
  sheetTitle: { fontSize: 16, fontWeight: "600", color: colors.text, marginBottom: 12 },
  close: { minHeight: 44, alignItems: "center", justifyContent: "center" },
}));
