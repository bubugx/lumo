import { MobileActionSheet } from "./MobileActionSheet";
import { localize } from "./mobile-copy";
import { useEffect, useState } from "react";
import { Text, View } from "react-native";
import type { Snapshot } from "./connection";
import { ModelOptions, RefreshModels, useModelCatalog } from "./ModelOptions";
import { FormRow, FormSelect } from "./MobileFormControls";
import { createThemedStyles } from "./mobile-theme";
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
  const select = (kind: "model" | "effort", label: string, name: string) => (
    <FormSelect
      label={label}
      accessibilityLabel={kind === "model" ? localize("选择模型", "Choose a model") : label}
      value={name}
      disabled={disabled || !value.agentId}
      onPress={() => setPicker(kind)}
    />
  );
  return (
    <View style={s.root}>
      <FormRow>
        {select("model", localize("模型", "Model"), modelName)}
        {!cursorModelVariants &&
          (!!model?.supportedReasoningEfforts?.length || !!value.reasoningEffort) &&
          select(
            "effort",
            localize("思考深度", "Reasoning effort"),
            value.reasoningEffort
              ? reasoningEffortLabel(value.reasoningEffort, model?.supportedReasoningEfforts)
              : localize("自动", "Automatic"),
          )}
      </FormRow>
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
      {picker && (
        <MobileActionSheet
          title={
            picker === "effort"
              ? localize("思考深度", "Reasoning effort")
              : localize("选择模型", "Choose a model")
          }
          onClose={() => setPicker(undefined)}
          headerAction={<RefreshModels disabled={disabled || loading} onPress={refresh} />}
          cancelLabel={localize("完成", "Done")}
          cancelAccessibilityLabel={localize("完成模型选择", "Confirm model selection")}
        >
          <ModelOptions
            kind={picker}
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
          />
        </MobileActionSheet>
      )}
    </View>
  );
}

const useStyles = createThemedStyles(({ colors }) => ({
  root: { gap: 7 },
  hint: { fontSize: 11, color: colors.secondary, lineHeight: 18 },
}));
