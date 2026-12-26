import { t as translate } from "../lib/i18n";
import { useShallow } from "zustand/react/shallow";
import { MessageFeedback } from "@lumo/ui";
import { Button as UiButton, Input as UiInput } from "@lumo/ui";
import { useEffect, useRef, useState, type CSSProperties } from "react";
import {
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  RotateCcw,
  RefreshCw,
  Loader2,
} from "lucide-react";
import { Popover } from "./Popover";
import { Select } from "./Select";
import { shouldShowSelectSearch } from "@lumo/ui/select";
import {
  modelReasoningEfforts,
  reasoningEffortLabel,
  usesCursorModelVariants,
  visibleModelReasoningEfforts,
  type ReasoningEffort,
} from "@lumo/protocol/reasoning-effort";
import "../model-picker.less";
import { desktop, errorText } from "../lib/bridge";
import {
  cachedModels,
  discoverModels,
  modelCacheKey,
  modelCatalogGeneration,
  restoreModels,
} from "../lib/agent-models";
import { useHub } from "../lib/store";
import { instanceAgent } from "../lib/provider-instances";
import type { Agent, AgentModel, Session } from "../lib/types";

export type ModelSelection = Partial<
  Pick<Session, "profileId" | "nativeModel" | "reasoningEffort">
>;

export function ModelPicker(props: Parameters<typeof LocalModelPicker>[0]) {
  if (props.agent?.protocol === "a2a") {
    if (props.variant === "form")
      return (
        <div className="model-picker model-picker--form">
          <div className="model-control">
            <span className="model-control-label">{translate("模型", "Model Information")}</span>
            <Select
              label={translate("选择模型", "Select model")}
              value="server"
              options={[
                {
                  value: "server",
                  label: translate("使用 A2A 服务端模型", "Use A2A serviceend model"),
                },
              ]}
              disabled
              onValueChange={() => {}}
            />
          </div>
        </div>
      );
    return (
      <span className="form-hint">
        {translate("使用 A2A 服务端模型", "Use A2A serviceend model")}
      </span>
    );
  }
  return <LocalModelPicker {...props} />;
}

function LocalModelPicker({
  agent,
  session,
  disabled,
  patch,
  variant = "compact",
  inherited,
  catalog,
  showReasoning = true,
  showCustomProfiles = true,
  agentId = agent?.id,
}: {
  agent?: Agent;
  agentId?: string;
  session?: ModelSelection & { workspaceId?: string };
  disabled: boolean;
  patch: (data: Partial<Session>) => void;
  variant?: "compact" | "form";
  inherited?: ModelSelection;
  showReasoning?: boolean;
  showCustomProfiles?: boolean;
  catalog?: {
    models: AgentModel[];
    reasoningEfforts?: ReasoningEffort[];
    allowReasoning?: boolean;
    profiles: { id: string; name: string }[];
    agentName?: string;
    loading: boolean;
    error: string;
    refresh: () => void;
  };
}) {
  const s = useHub(
    useShallow((state) => ({
      agents: state.agents,
      detections: state.detections,
      profiles: state.profiles,
      providerInstances: state.providerInstances,
      workspaces: state.workspaces,
    })),
  );
  const [local, setLocal] = useState<{ key: string; loading?: boolean; error?: string }>({
    key: "",
  });
  const [refresh, setRefresh] = useState(0);
  const profiles =
    !showCustomProfiles || agent?.protocol === "acp" ? [] : catalog?.profiles || s.profiles;
  const suppliedCatalog = !!catalog;
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [choosingModel, setChoosingModel] = useState(false);
  const [draggedEffort, setDraggedEffort] = useState<number>();
  const draggingEffort = useRef(false);
  const refreshSeen = useRef(0);
  useEffect(() => {
    if (disabled) setOpen(false);
  }, [disabled]);
  const cwd = suppliedCatalog
    ? undefined
    : s.workspaces.find((w) => w.id === session?.workspaceId)?.path;
  let accountError = "";
  if (!suppliedCatalog && agent?.instanceId) {
    try {
      instanceAgent(agent, s.providerInstances, agent.instanceId);
    } catch (error) {
      accountError = errorText(error);
    }
  }
  const value = session?.profileId
    ? `custom:${session.profileId}`
    : session?.nativeModel
      ? `native:${session.nativeModel}`
      : "";
  const modelSelection = value ? session : inherited;
  const reasoningModel = modelSelection?.nativeModel;
  const key = agent ? modelCacheKey(agent, cwd, reasoningModel) : "";
  const generation = modelCatalogGeneration();
  const models = catalog?.models ?? (accountError ? [] : cachedModels(key) || []);
  const loading = catalog?.loading ?? (!accountError && local.key === key && !!local.loading);
  const error = catalog?.error ?? (accountError || (local.key === key ? local.error : ""));
  const installedKey = JSON.stringify(
    s.agents.filter((a) => s.detections.some((d) => d.id === a.id && d.installed)),
  );
  useEffect(() => {
    if (!desktop || suppliedCatalog) return;
    let cancelled = false;
    const timer = setTimeout(async () => {
      // Warm installed adapters without starting model turns. Limit concurrency
      // to one background discovery so switching Agents doesn't launch a storm.
      for (const candidate of JSON.parse(installedKey) as Agent[]) {
        if (cancelled) break;
        await discoverModels(candidate, cwd).catch(() => {});
      }
    }, 500);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [installedKey, cwd, suppliedCatalog]);
  useEffect(() => {
    if (suppliedCatalog || !agent || !desktop || accountError) return;
    let alive = true;
    const force = refreshSeen.current !== refresh;
    refreshSeen.current = refresh;
    void restoreModels(key).then((items) => {
      if (alive) setLocal({ key, loading: force || !items });
    });
    void discoverModels(agent, cwd, force, reasoningModel)
      .then(() => {
        if (alive) setLocal({ key });
      })
      .catch((e) => {
        if (alive) setLocal({ key, error: force || !cachedModels(key) ? errorText(e) : "" });
      });
    return () => {
      alive = false;
    };
  }, [key, generation, refresh, accountError, suppliedCatalog]);
  const defaultModel = models.find((m) => m.isDefault);
  const findModel = (id?: string) => (id ? models.find((model) => model.id === id) : defaultModel);
  const selectedModel = modelSelection?.profileId
    ? undefined
    : findModel(modelSelection?.nativeModel);
  const remoteEfforts = catalog?.reasoningEfforts || [];
  const supportedEfforts = catalog
    ? catalog.allowReasoning === false
      ? []
      : selectedModel?.supportedReasoningEfforts?.length
        ? selectedModel.supportedReasoningEfforts
        : remoteEfforts
    : modelReasoningEfforts(agent?.protocol, selectedModel);
  const efforts = visibleModelReasoningEfforts(selectedModel?.id, supportedEfforts);
  const effortLabel = (id: string) => reasoningEffortLabel(id, supportedEfforts, translate);
  const hasEffort =
    showReasoning &&
    !usesCursorModelVariants(agentId) &&
    (efforts.length > 0 || (!!session?.reasoningEffort && catalog?.allowReasoning !== false));
  const form = variant === "form";
  const compactEffort = hasEffort && !form;
  const currentEffort = session?.reasoningEffort || selectedModel?.defaultReasoningEffort;
  const currentEffortIndex = efforts.findIndex((e) => e.reasoningEffort === currentEffort);
  const hiddenEffort =
    currentEffortIndex < 0 && supportedEfforts.some((e) => e.reasoningEffort === currentEffort);
  // Keep Ultra one step away when a hidden mode is saved or is the model default.
  const effortIndex =
    draggedEffort ??
    Math.max(
      0,
      hiddenEffort
        ? efforts.findIndex((e) => e.reasoningEffort === "ultra") - 1
        : currentEffortIndex,
    );
  const depthName = session?.reasoningEffort
    ? effortLabel(session.reasoningEffort)
    : translate("自动", "ModelPicker automatic");
  const isUltra = efforts[effortIndex]?.reasoningEffort === "ultra" && currentEffort === "ultra";
  const profileName = (id: string) =>
    profiles.find((profile) => profile.id === id)?.name || translate("自定义模型", "Custom model");
  const modelName = modelSelection?.profileId
    ? profileName(modelSelection.profileId)
    : selectedModel?.name ||
      modelSelection?.nativeModel ||
      translate("跟随 CLI 默认", "Model Picker · Follow CLI Defaults");
  const inheritedModelName = inherited?.profileId
    ? profileName(inherited.profileId)
    : inherited?.nativeModel && (findModel(inherited.nativeModel)?.name || inherited.nativeModel);
  const inheritedModelLabel = inheritedModelName
    ? translate("跟随全局设置 · {0}", "Follow global settings {0}", inheritedModelName)
    : "";
  const modelLabel = value
    ? modelName
    : inheritedModelLabel || translate("自动 · {0}", "ModelPicker Auto · {0}", modelName);
  const triggerIcon =
    loading && !models.length && !modelSelection?.profileId ? (
      <Loader2 size={13} className="spin" aria-label={translate("正在读取模型", "Model Picker · Reading Models Currently")} />
    ) : (
      <ChevronDown size={form ? 14 : 13} aria-hidden="true" />
    );
  const options = [
    {
      value: "",
      label:
        inheritedModelLabel ||
        (defaultModel
          ? translate("自动 · {0}", "ModelPicker Auto · {0}", defaultModel.name)
          : translate("自动（跟随 Agent 默认）", "ModelPicker Auto (follow Agent default)")),
      group: catalog?.agentName || agent?.name || translate("Agent 模型", "Agent model"),
    },
    ...models.map((model) => ({
      value: `native:${model.id}`,
      label: model.name,
      group: catalog?.agentName || agent?.name || translate("Agent 模型", "Agent model"),
    })),
    ...(session?.nativeModel && !models.some((model) => model.id === session.nativeModel)
      ? [
          {
            value: `native:${session.nativeModel}`,
            label: session.nativeModel,
            group: catalog?.agentName || agent?.name || translate("Agent 模型", "Agent model"),
          },
        ]
      : []),
    ...profiles.map((profile) => ({
      value: `custom:${profile.id}`,
      label: profile.name,
      group: translate("自定义模型", "Custom model"),
    })),
  ];
  const searchable = shouldShowSelectSearch(options.length);
  const visibleOptions = options.filter(
    (option) => !searchable || option.label.toLowerCase().includes(query.toLowerCase()),
  );
  const selectModel = (value: string) => {
    patch({
      profileId: value.startsWith("custom:") ? value.slice(7) : "",
      nativeModel: value.startsWith("native:") ? value.slice(7) : undefined,
      nativeIds: {},
      reasoningEffort: undefined,
    });
    setOpen(false);
    setQuery("");
  };
  return (
    <div
      className={`model-picker model-picker--${variant}`}
      role="group"
      aria-label={translate("模型配置", "Model Configuration")}
    >
      <div className="model-control">
        {form && <span className="model-control-label">{translate("模型", "Model Information")}</span>}
        <Popover
          label={
            compactEffort
              ? translate("思考深度与模型", "Model Picker · Thinking Depth and Model")
              : translate("选择模型", "Select model")
          }
          className="model-settings-popover"
          align={form ? "start" : "end"}
          side={form ? "bottom" : "top"}
          sideOffset={form ? 6 : undefined}
          open={open}
          onOpenChange={(next) => {
            setOpen(next);
            draggingEffort.current = false;
            setDraggedEffort(undefined);
            if (next) {
              setQuery("");
              setChoosingModel(false);
            }
          }}
          trigger={
            <UiButton
              type="button"
              className={form ? "lumo-select-trigger select-trigger" : "model-settings-trigger"}
              disabled={disabled}
              aria-label={
                compactEffort
                  ? translate("选择思考深度", "ModelPicker Choose depth of thought")
                  : translate("选择模型", "Select model")
              }
              title={modelLabel}
            >
              <span>
                {compactEffort ? (
                  <>
                    {translate("思考 ·", "Thinking.")}{" "}
                    {session?.reasoningEffort === "ultra" ? (
                      <span className="model-effort-ultra">{depthName}</span>
                    ) : (
                      depthName
                    )}
                  </>
                ) : (
                  modelLabel
                )}
              </span>
              {form ? <span className="lumo-select-icon">{triggerIcon}</span> : triggerIcon}
            </UiButton>
          }
        >
          {compactEffort && !choosingModel ? (
            <div className="model-effort-panel" data-ultra={isUltra || undefined}>
              <UiButton
                type="button"
                className="model-effort-reset"
                aria-label={translate("恢复默认思考深度", "Model Picker · Restore Default Thinking Depth")}
                title={translate("恢复模型默认深度", "Model Picker · Restore Model Default Depth")}
                disabled={disabled}
                onClick={() => patch({ reasoningEffort: undefined })}
              >
                <RotateCcw size={16} />
              </UiButton>
              <strong className="model-effort-value">
                {draggedEffort === undefined
                  ? depthName
                  : effortLabel(efforts[draggedEffort]?.reasoningEffort || "")}
              </strong>
              <UiButton
                type="button"
                className="model-effort-model"
                disabled={disabled}
                onClick={() => setChoosingModel(true)}
                aria-label={translate("切换模型", "Toggle Model")}
              >
                <span>{modelName}</span>
                <ChevronRight size={13} />
              </UiButton>
              {efforts.length === 1 && (
                <UiButton
                  type="button"
                  className="model-effort-model"
                  disabled={disabled || session?.reasoningEffort === efforts[0].reasoningEffort}
                  onClick={() => patch({ reasoningEffort: efforts[0].reasoningEffort })}
                >
                  {effortLabel(efforts[0].reasoningEffort)}
                </UiButton>
              )}
              {efforts.length > 1 && (
                <div
                  className="model-effort-steps"
                  style={
                    {
                      "--effort-position": `${efforts.length > 1 ? (effortIndex / (efforts.length - 1)) * 100 : 0}%`,
                    } as CSSProperties
                  }
                >
                  <div className="model-effort-rail" aria-hidden="true">
                    <div className="model-effort-fill" />
                    {efforts.map((effort, index) => (
                      <span
                        key={effort.reasoningEffort}
                        className={`model-effort-dot${index <= effortIndex ? " is-selected" : ""}`}
                        style={{
                          left: `${efforts.length > 1 ? (index / (efforts.length - 1)) * 100 : 0}%`,
                        }}
                      />
                    ))}
                    <span className="model-effort-thumb" />
                  </div>
                  <input
                    type="range"
                    className="model-effort-slider"
                    aria-label={translate("思考深度", "Model Picker")}
                    aria-valuetext={
                      session?.reasoningEffort
                        ? effortLabel(session.reasoningEffort)
                        : translate(
                            "自动（{0}）",
                            "Model Picker · Automatic (Model {0})",
                            currentEffort
                              ? effortLabel(currentEffort)
                              : translate("模型默认", "Model Default"),
                          )
                    }
                    min={0}
                    max={Math.max(0, efforts.length - 1)}
                    step={1}
                    value={effortIndex}
                    disabled={disabled || efforts.length < 2}
                    onPointerDown={() => {
                      // A remote drag saves once after the desired step is selected.
                      draggingEffort.current = suppliedCatalog;
                    }}
                    onPointerUp={() => {
                      draggingEffort.current = false;
                      setDraggedEffort(undefined);
                      if (draggedEffort !== undefined && efforts[draggedEffort])
                        patch({ reasoningEffort: efforts[draggedEffort].reasoningEffort });
                    }}
                    onPointerCancel={() => {
                      draggingEffort.current = false;
                      setDraggedEffort(undefined);
                    }}
                    onChange={(event) => {
                      const index = Number(event.currentTarget.value);
                      if (draggingEffort.current) setDraggedEffort(index);
                      else patch({ reasoningEffort: efforts[index].reasoningEffort });
                    }}
                  />
                </div>
              )}
            </div>
          ) : (
            <div className="model-selection-panel">
              <div className="model-selection-header">
                {compactEffort && (
                  <UiButton
                    type="button"
                    className="icon-button"
                    aria-label={translate("返回思考深度", "Model Picker · Return to Thinking Depth")}
                    onClick={() => setChoosingModel(false)}
                  >
                    <ChevronLeft size={16} />
                  </UiButton>
                )}
                <strong>{translate("选择模型", "Select model")}</strong>
                {(desktop || suppliedCatalog) && (
                  <UiButton
                    type="button"
                    className="icon-button"
                    aria-label={translate("重新读取模型列表", "Model Picker · Re-read Model List")}
                    title={translate(
                      "重新读取账号与模型配置",
                      "Model Picker · Re-read Account and Model Configuration",
                    )}
                    disabled={disabled || loading}
                    loading={loading}
                    onClick={() => (catalog ? catalog.refresh() : setRefresh((n) => n + 1))}
                  >
                    <RefreshCw size={14} />
                  </UiButton>
                )}
              </div>
              {searchable && (
                <UiInput
                  autoFocus
                  className="model-search"
                  aria-label={translate("搜索模型", "Search Model")}
                  placeholder={translate("搜索模型", "Search Model")}
                  value={query}
                  onChange={(event) => setQuery(event.target.value)}
                />
              )}
              {error && <MessageFeedback>{errorText(error)}</MessageFeedback>}
              <div
                className="model-options"
                role="listbox"
                aria-label={translate("模型列表", "Model List")}
              >
                {visibleOptions.map((option, index) => (
                  <div key={option.value}>
                    {option.group !== visibleOptions[index - 1]?.group && (
                      <div className="model-option-group">{option.group}</div>
                    )}
                    <UiButton
                      type="button"
                      role="option"
                      aria-selected={value === option.value}
                      disabled={
                        disabled ||
                        (option.value.startsWith("custom:") && agent?.protocol === "acp")
                      }
                      title={
                        option.value.startsWith("custom:") && agent?.protocol === "acp"
                          ? translate(
                              "当前 ACP 接口仅支持 Agent 账号内的模型；自定义接口请使用 Codex 或 Claude Code",
                              "The current ACP interface only supports models within the Agent account; custom interfaces should use Codex or Claude Code.",
                            )
                          : undefined
                      }
                      onClick={() => selectModel(option.value)}
                    >
                      <span>{option.label}</span>
                      {value === option.value && <Check size={14} />}
                    </UiButton>
                  </div>
                ))}
                {agent?.protocol === "acp" && profiles.length > 0 && (
                  <p className="model-empty">
                    {translate(
                      "当前 Agent 的 ACP 接口仅支持其账号内的模型。自定义模型接口可通过 Codex 或 Claude Code 使用。",
                      "The current Agent ACP interface only supports models in its account number. Custom model interfaces can be used by Codex or Claude Code.",
                    )}
                  </p>
                )}
                {!visibleOptions.length && (
                  <p className="model-empty">{translate("未找到模型", "No model found")}</p>
                )}
              </div>
            </div>
          )}
        </Popover>
      </div>
      {hasEffort && form && (
        <div className="model-control">
          <span className="model-control-label">{translate("思考深度", "Model Picker")}</span>
          <Select
            label={translate("选择思考深度", "ModelPicker Choose depth of thought")}
            disabled={disabled}
            value={session?.reasoningEffort || ""}
            options={[
              {
                value: "",
                label: inherited?.reasoningEffort
                  ? translate(
                      "跟随全局设置 · {0}",
                      "Follow global settings {0}",
                      effortLabel(inherited.reasoningEffort),
                    )
                  : translate("自动（模型默认）", "Model Picker · Automatic (Model Default)"),
              },
              ...(session?.reasoningEffort && currentEffortIndex < 0
                ? [
                    {
                      value: session.reasoningEffort,
                      label: hiddenEffort
                        ? translate(
                            "{0}（已保存）",
                            "Model Picker · {0} (Saved)",
                            effortLabel(session.reasoningEffort),
                          )
                        : translate("自定义 · {0}", "Model Picker · Customized · {0}", session.reasoningEffort),
                      disabled: hiddenEffort,
                    },
                  ]
                : []),
              ...efforts.map((e) => ({
                value: e.reasoningEffort,
                label: effortLabel(e.reasoningEffort),
              })),
            ]}
            onValueChange={(reasoningEffort) =>
              patch({ reasoningEffort: reasoningEffort || undefined })
            }
          />
        </div>
      )}
    </div>
  );
}
