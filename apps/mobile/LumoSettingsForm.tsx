import { localize } from "./mobile-copy";
import React, { useEffect, useRef, useState } from "react";
import { ActivityIndicator, StyleSheet, Switch, Text, View } from "react-native";
import type { LumoSettings, LumoSettingsView } from "@lumo/protocol/lumo";
import { usesCursorModelVariants } from "@lumo/protocol/reasoning-effort";
import type { ConnectionState } from "./connection";
import { connection } from "./connection";
import { Pressable, ThemedTextInput } from "./MobileControls";
import Ionicons from "./MobileIcon";
import { useMobileTheme, createThemedStyles } from "./mobile-theme";
import { ModelOptions, useModelCatalog } from "./ModelOptions";
import { reasoningEffortLabel, selectedReasoningModel } from "./model-catalog";
import { taskModelPatch, taskModelValue } from "./task-model-settings";

export function LumoSettingsForm({ state }: { state: ConnectionState }) {
  const { nav, colors } = useMobileTheme();
  const s = useStyles();
  const deviceId = state.activeDeviceId || "";
  const connected = state.status === "connected" && state.authorization !== "revoked";
  const [view, setView] = useState<LumoSettingsView>();
  const [form, setForm] = useState<LumoSettings>({});
  const [choice, setChoice] = useState("");
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [retry, setRetry] = useState(0);
  const live = useRef(0);
  const saveLock = useRef(false);
  useEffect(() => {
    const token = ++live.current;
    saveLock.current = false;
    setSaving(false);
    if (!connected) {
      setLoading(false);
      return;
    }
    setLoading(true);
    setError("");
    void connection
      .requestToDevice<LumoSettingsView>(deviceId, "lumo_settings_get")
      .then((next) => {
        if (token !== live.current) return;
        const parent = state.snapshot.sessions.find((s) => s.kind === "lumo");
        setView(next);
        setForm({
          ...next.settings,
          agentId: next.settings.agentId || parent?.agentId || next.agentIds[0],
        });
        setNotice("");
      })
      .catch((e: Error) => {
        if (token === live.current) setError(e.message);
      })
      .finally(() => {
        if (token === live.current) setLoading(false);
      });
    return () => {
      live.current++;
    };
  }, [deviceId, state.connectionEpoch, connected, retry]);
  const disabled = !connected || loading || saving || !view;
  const agents = state.snapshot.agents.filter((agent) => view?.agentIds.includes(agent.id));
  const cursorModelVariants = usesCursorModelVariants(form.agentId);
  const {
    catalog,
    loading: modelLoading,
    error: modelError,
    refresh,
  } = useModelCatalog(
    deviceId && form.agentId
      ? {
          deviceId,
          agentId: form.agentId,
          providerInstanceId: form.providerInstanceId,
          workspaceId: "",
          reasoningModel:
            !cursorModelVariants &&
            agents.find((agent) => agent.id === form.agentId)?.customModels === false
              ? form.nativeModel
              : undefined,
        }
      : undefined,
    connected,
    state.authorization !== "revoked",
    deviceId,
  );
  const selected = taskModelValue({
    ...form,
    agentId: form.agentId || "",
    profileId: form.profileId || "",
  });
  const model = selectedReasoningModel(catalog, selected);
  const patch = (next: Partial<LumoSettings>) => {
    setForm((previous) => ({ ...previous, ...next }));
    setNotice("");
  };
  const save = async () => {
    if (disabled || saveLock.current) return;
    saveLock.current = true;
    setSaving(true);
    setError("");
    setNotice("");
    const token = live.current;
    try {
      const next = await connection.requestToDevice<LumoSettingsView>(
        deviceId,
        "lumo_settings_save",
        { settings: form, revision: view.revision },
      );
      if (token === live.current) {
        setView(next);
        setForm(next.settings);
        setNotice(localize("已保存，下次执行生效", "Saved. Changes apply to the next run."));
      }
    } catch (e) {
      if (token === live.current) setError((e as Error).message);
    } finally {
      if (token === live.current) {
        saveLock.current = false;
        setSaving(false);
      }
    }
  };
  const row = (key: string, label: string, value: string) => (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ expanded: choice === key }}
      disabled={disabled}
      onPress={() => setChoice(choice === key ? "" : key)}
      style={s.row}
    >
      <Text style={s.label}>{label}</Text>
      <Text numberOfLines={1} style={s.value}>
        {value}
      </Text>
      <Ionicons
        name={choice === key ? "chevron-up" : "chevron-down"}
        size={15}
        color={nav.secondary}
      />
    </Pressable>
  );
  const options = (
    entries: { id: string; name: string }[],
    value: string,
    select: (id: string) => void,
  ) => (
    <View style={s.options}>
      {entries.map((entry) => (
        <Pressable
          key={entry.id}
          accessibilityRole="radio"
          accessibilityState={{ checked: entry.id === value }}
          disabled={disabled}
          accessibilityLabel={entry.name}
          onPress={() => {
            select(entry.id);
            setChoice("");
          }}
          style={s.option}
        >
          <Text style={s.optionText}>{entry.name}</Text>
          <Ionicons
            name={entry.id === value ? "radio-button-on" : "radio-button-off"}
            size={19}
            color={entry.id === value ? nav.accent : nav.secondary}
          />
        </Pressable>
      ))}
    </View>
  );
  return (
    <View style={s.form}>
      {!connected && (
        <Text accessibilityRole="alert" style={s.hint}>
          {localize(
            "连接电脑后可修改管家设置。",
            "Connect a computer to change Assistant settings.",
          )}
        </Text>
      )}
      {loading && (
        <ActivityIndicator
          accessibilityLabel={localize("正在读取管家设置", "Loading Assistant settings")}
          color={nav.accent}
        />
      )}
      {!!error && (
        <View style={s.feedback}>
          <Text accessibilityRole="alert" style={s.error}>
            {error}
          </Text>
          <Pressable
            accessibilityRole="button"
            disabled={!connected || saving}
            onPress={() => setRetry((v) => v + 1)}
            style={s.reload}
          >
            <Text style={s.link}>{localize("重新载入设置", "Reload settings")}</Text>
          </Pressable>
        </View>
      )}
      {view && (
        <>
          <View style={s.group}>
            {row(
              "agent",
              localize("管家 Agent", "Assistant Agent"),
              agents.find((agent) => agent.id === form.agentId)?.name ||
                localize("请选择", "Choose an option"),
            )}
            {choice === "agent" &&
              options(agents, form.agentId || "", (id) =>
                patch({
                  agentId: id,
                  providerInstanceId: undefined,
                  nativeModel: undefined,
                  profileId: "",
                  reasoningEffort: undefined,
                }),
              )}
            {row(
              "account",
              localize("账号实例", "Account"),
              state.snapshot.providerInstances?.find((a) => a.id === form.providerInstanceId)
                ?.name || localize("默认账号", "Default account"),
            )}
            {choice === "account" &&
              options(
                [
                  { id: "", name: localize("默认账号", "Default account") },
                  ...(state.snapshot.providerInstances || []).filter(
                    (a) => a.agentId === form.agentId,
                  ),
                ],
                form.providerInstanceId || "",
                (id) =>
                  patch({
                    providerInstanceId: id || undefined,
                    nativeModel: undefined,
                    profileId: "",
                    reasoningEffort: undefined,
                  }),
              )}
            {row(
              "model",
              localize("管家模型", "Assistant model"),
              form.profileId
                ? catalog?.profiles.find((p) => p.id === form.profileId)?.name ||
                    localize("自定义模型", "Custom model")
                : form.nativeModel
                  ? model?.name || form.nativeModel
                  : localize("跟随 CLI 默认", "Use CLI default"),
            )}
            {choice === "model" && (
              <ModelOptions
                kind="model"
                catalog={catalog}
                value={selected}
                effort={form.reasoningEffort || ""}
                loading={modelLoading}
                error={modelError}
                disabled={disabled}
                customModels={agents.find((a) => a.id === form.agentId)?.customModels !== false}
                onModel={(value) => {
                  patch(taskModelPatch(value));
                  setChoice("");
                }}
                onEffort={() => {}}
                onRefresh={refresh}
              />
            )}
            {!cursorModelVariants &&
              (!!model?.supportedReasoningEfforts?.length || !!form.reasoningEffort) && (
                <>
                  {row(
                    "effort",
                    localize("管家思考深度", "Assistant reasoning effort"),
                    form.reasoningEffort
                      ? reasoningEffortLabel(form.reasoningEffort, model?.supportedReasoningEfforts)
                      : localize("自动", "Automatic"),
                  )}
                  {choice === "effort" && (
                    <ModelOptions
                      kind="effort"
                      catalog={catalog}
                      value={selected}
                      effort={form.reasoningEffort || ""}
                      loading={modelLoading}
                      error={modelError}
                      disabled={disabled}
                      onModel={() => {}}
                      onEffort={(value) => {
                        patch({ reasoningEffort: value || undefined });
                        setChoice("");
                      }}
                      onRefresh={refresh}
                    />
                  )}
                </>
              )}
            {row(
              "permission",
              localize("管家执行权限", "Assistant permissions"),
              form.permissionMode === "ask"
                ? localize("逐次询问", "Ask each time")
                : form.permissionMode === "full"
                  ? localize("完全访问", "Full access")
                  : localize("自动审批", "Auto-approve"),
            )}
            {choice === "permission" &&
              options(
                [
                  { id: "auto", name: localize("自动审批", "Auto-approve") },
                  { id: "ask", name: localize("逐次询问", "Ask each time") },
                  { id: "full", name: localize("完全访问", "Full access") },
                ],
                form.permissionMode || "auto",
                (id) => patch({ permissionMode: id as LumoSettings["permissionMode"] }),
              )}
            <View style={s.row}>
              <Text style={[s.label, { flex: 1 }]}>
                {localize("每次派发前确认", "Confirm before each dispatch")}
              </Text>
              <Switch
                accessibilityLabel={localize("每次派发前确认", "Confirm before each dispatch")}
                value={!!form.confirmDispatch}
                disabled={disabled}
                onValueChange={(value) => patch({ confirmDispatch: value })}
                trackColor={{ false: nav.separator, true: nav.accent }}
                thumbColor={colors.surface}
              />
            </View>
          </View>
          <View style={s.section}>
            <Text style={s.sectionTitle}>{localize("工作偏好", "Work preferences")}</Text>
            <ThemedTextInput
              accessibilityLabel={localize("管家工作偏好", "Assistant work preferences")}
              value={form.instructions || ""}
              multiline
              maxLength={4000}
              editable={!disabled}
              textAlignVertical="top"
              placeholder={localize(
                "例如：完成后说明验证结果和待办。",
                "Example: Summarize verification results and remaining tasks.",
              )}
              placeholderTextColor={colors.muted}
              onChangeText={(value) => patch({ instructions: value })}
              style={s.input}
            />
          </View>
          <View style={s.section}>
            <Text style={s.sectionTitle}>
              {localize("可自动选派的角色", "Roles available for automatic dispatch")}
            </Text>
            <View style={s.row}>
              <Text style={[s.label, { flex: 1 }]}>
                {localize("使用全部可用角色", "Use all available roles")}
              </Text>
              <Switch
                accessibilityLabel={localize("使用全部可用角色", "Use all available roles")}
                value={form.roleIds === undefined}
                disabled={disabled}
                trackColor={{ false: nav.separator, true: nav.accent }}
                thumbColor={colors.surface}
                onValueChange={(all) =>
                  patch({ roleIds: all ? undefined : state.snapshot.roles?.map((r) => r.id) || [] })
                }
              />
            </View>
            {form.roleIds !== undefined &&
              (state.snapshot.roles || []).map((role) => (
                <Pressable
                  key={role.id}
                  accessibilityRole="checkbox"
                  accessibilityLabel={role.name}
                  accessibilityState={{ checked: form.roleIds!.includes(role.id) }}
                  disabled={disabled}
                  onPress={() =>
                    patch({
                      roleIds: form.roleIds!.includes(role.id)
                        ? form.roleIds!.filter((id) => id !== role.id)
                        : [...form.roleIds!, role.id],
                    })
                  }
                  style={s.option}
                >
                  <Text style={s.optionText}>{role.name}</Text>
                  <Ionicons
                    name={form.roleIds!.includes(role.id) ? "checkbox" : "square-outline"}
                    size={21}
                    color={nav.accent}
                  />
                </Pressable>
              ))}
            {!state.snapshot.roles?.length && (
              <Text style={s.hint}>
                {localize(
                  "尚未配置角色，管家仍可安排 Agent 执行。",
                  "There are no configured roles yet. The Assistant can still assign work to an Agent.",
                )}
              </Text>
            )}
          </View>
          {!!notice && (
            <Text accessibilityLiveRegion="polite" style={s.link}>
              {notice}
            </Text>
          )}
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={localize("保存管家设置", "Save Assistant settings")}
            disabled={disabled || !form.agentId}
            onPress={() => void save()}
            style={s.save}
          >
            {saving && <ActivityIndicator color={colors.onAccent} size="small" />}
            <Text style={s.saveText}>
              {saving
                ? localize("正在保存…", "Saving…")
                : localize("保存管家设置", "Save Assistant settings")}
            </Text>
          </Pressable>
        </>
      )}
    </View>
  );
}

const useStyles = createThemedStyles(({ colors, nav }) => ({
  form: { gap: 20 },
  group: { gap: 2 },
  section: { gap: 10 },
  sectionTitle: { fontSize: 14, fontWeight: "600", color: colors.text },
  row: { minHeight: 50, flexDirection: "row", alignItems: "center", gap: 10 },
  label: { fontSize: 14, color: colors.text },
  value: { flex: 1, minWidth: 0, fontSize: 13, color: nav.secondary, textAlign: "right" },
  options: { borderRadius: 10, backgroundColor: nav.grouped, paddingHorizontal: 12 },
  option: { minHeight: 48, flexDirection: "row", alignItems: "center", gap: 12 },
  optionText: { flex: 1, color: colors.text, fontSize: 14 },
  hint: { color: nav.secondary, fontSize: 13, lineHeight: 21 },
  input: {
    minHeight: 100,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.border,
    borderRadius: 10,
    padding: 12,
    fontSize: 16,
    lineHeight: 24,
    color: colors.text,
  },
  feedback: { gap: 4 },
  error: { color: colors.danger, fontSize: 14, lineHeight: 22 },
  reload: { minHeight: 44, justifyContent: "center" },
  link: { color: nav.accent, fontSize: 14, lineHeight: 22 },
  save: {
    minHeight: 48,
    borderRadius: 12,
    backgroundColor: nav.accent,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
  },
  saveText: { fontSize: 15, fontWeight: "600", color: colors.onAccent },
}));
