import { useEffect, useState } from "react";
import { Modal, ScrollView, StyleSheet, Text, View } from "react-native";
import type { Snapshot } from "./connection";
import { ModelOptions, useModelCatalog } from "./ModelOptions";
import { Pressable } from "./MobileControls";
import Ionicons from "./MobileIcon";
import { colors } from "./mobile-theme";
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
    ? catalog?.profiles.find((profile) => profile.id === value.profileId)?.name || "自定义模型"
    : value.nativeModel
      ? model?.name || value.nativeModel
      : "跟随 CLI 默认";
  const button = (kind: "model" | "effort", label: string, name: string) => (
    <View style={s.field}>
      <Text style={s.label}>{label}</Text>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={kind === "model" ? "选择模型" : "思考深度"}
        disabled={disabled || !value.agentId}
        onPress={() => setPicker(kind)}
        style={s.picker}
      >
        <Text numberOfLines={1} ellipsizeMode="tail" style={s.pickerText}>
          {name}
        </Text>
        <Ionicons name="chevron-down" size={13} color={colors.muted} />
      </Pressable>
    </View>
  );
  return (
    <View style={s.root}>
      <View style={s.columns}>
        {button("model", "模型", modelName)}
        {!cursorModelVariants &&
          (!!model?.supportedReasoningEfforts?.length || !!value.reasoningEffort) &&
          button(
            "effort",
            "思考深度",
            value.reasoningEffort
              ? reasoningEffortLabel(value.reasoningEffort, model?.supportedReasoningEfforts)
              : "自动",
          )}
      </View>
      {loading && <Text style={s.hint}>正在读取模型列表…</Text>}
      {!customModels && <Text style={s.hint}>当前 Agent 使用自身模型，可在上方切换。</Text>}
      {!!error && <Text style={s.hint}>{error} 打开模型选择可刷新。</Text>}
      <Modal
        visible={!!picker}
        transparent
        animationType="none"
        onRequestClose={() => setPicker(undefined)}
      >
        <View style={s.overlay}>
          <Pressable
            style={StyleSheet.absoluteFill}
            accessibilityRole="button"
            accessibilityLabel="关闭模型选择"
            onPress={() => setPicker(undefined)}
          />
          <View accessibilityViewIsModal style={s.sheet}>
            <Text style={s.sheetTitle}>{picker === "effort" ? "思考深度" : "选择模型"}</Text>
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
              accessibilityLabel="完成模型选择"
              onPress={() => setPicker(undefined)}
              style={s.close}
            >
              <Text style={s.label}>完成</Text>
            </Pressable>
          </View>
        </View>
      </Modal>
    </View>
  );
}

const s = StyleSheet.create({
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
    backgroundColor: "rgba(0,0,0,0.25)",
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
});
