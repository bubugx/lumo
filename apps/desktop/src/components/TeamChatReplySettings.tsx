import { Bot, ChevronRight } from "lucide-react";
import { Button, MessageFeedback } from "@lumo/ui";
import { useEffect, useId, useRef, useState } from "react";
import { errorText } from "../lib/bridge";
import { teamCall, useTeamComputer } from "../lib/computer-teams";
import { t } from "../lib/i18n";
import { useHub } from "../lib/store";
import { ComputerModelPicker } from "./ComputerModelPicker";
import { ModelPicker } from "./ModelPicker";
import { Select } from "./Select";

type ReplySettings = {
  enabled: boolean;
  profileId: string;
  agentId?: string;
  nativeModel?: string;
};
type ReplyOptions = {
  profiles: { id: string; name: string }[];
  agents?: { id: string; name: string }[];
};
type RemoteReplySettings = ReplyOptions & { settings: ReplySettings };

export function TeamChatReplySettings({ teamId }: { teamId: string }) {
  const [visited, setVisited] = useState(false);
  return (
    <details
      className="team-chat-reply-settings"
      onToggle={(event) => {
        if (event.currentTarget.open) setVisited(true);
      }}
    >
      <summary>
        <Bot size={16} aria-hidden="true" />
        {t("我的智能体", "My agent")}
        <ChevronRight size={15} aria-hidden="true" />
      </summary>
      {visited && <ReplyFields teamId={teamId} />}
    </details>
  );
}

function ReplyFields({ teamId }: { teamId: string }) {
  const deviceId = useTeamComputer();
  const localAgents = useHub((state) => state.agents);
  const localProfiles = useHub((state) => state.profiles);
  const detections = useHub((state) => state.detections);
  const [reply, setReply] = useState<RemoteReplySettings>();
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const [retry, setRetry] = useState(0);
  const inFlight = useRef(false);
  const switchLabel = useId();
  const switchDescription = useId();
  const settings = reply?.settings;
  const profiles = deviceId ? (reply?.profiles ?? []) : localProfiles;
  const runnableAgents = localAgents.filter(
    ({ id, protocol }) =>
      (protocol === "codex" || protocol === "claude") &&
      !detections.some((detection) => detection.id === id && !detection.installed),
  );
  const agentOptions = deviceId ? (reply?.agents ?? []) : runnableAgents;
  const selectedAgent = agentOptions.find(({ id }) => id === settings?.agentId);
  const localAgent = deviceId
    ? undefined
    : runnableAgents.find(({ id }) => id === selectedAgent?.id);
  const modelLabel = t("群聊回复模型", "Chat reply model");
  const agentLabel = t("回复 Agent", "Reply agent");
  const canEnable = !!(settings?.agentId
    ? selectedAgent
    : profiles.some(({ id }) => id === settings?.profileId));

  useEffect(() => {
    let live = true;
    void load().then(
      (value) => {
        if (live) setReply(value);
      },
      (reason) => {
        if (live) setError(errorText(reason));
      },
    );
    return () => {
      live = false;
    };
  }, [deviceId, teamId, retry]);

  async function load(next?: ReplySettings): Promise<RemoteReplySettings> {
    if (deviceId)
      return teamCall<RemoteReplySettings>(deviceId, "team_chat_reply_settings", {
        teamId,
        settings: next,
      });
    const settings = await teamCall<ReplySettings>(undefined, "team_chat_reply_settings", {
      teamId,
      settings: next,
    });
    return { settings, profiles: [] };
  }

  async function save(next: ReplySettings) {
    if (inFlight.current) return;
    inFlight.current = true;
    setSaving(true);
    setError("");
    try {
      setReply(await load(next));
    } catch (reason) {
      setError(errorText(reason));
    } finally {
      inFlight.current = false;
      setSaving(false);
    }
  }

  return (
    <div className="team-chat-reply-fields">
      <MessageFeedback>{error}</MessageFeedback>
      {!settings ? (
        error ? (
          <Button
            className="secondary"
            onClick={() => {
              setError("");
              setRetry((value) => value + 1);
            }}
          >
            {t("重试", "Try again")}
          </Button>
        ) : (
          <small className="muted" role="status">
            {t("正在读取设置…", "Loading settings…")}
          </small>
        )
      ) : (
        <>
          <div className="team-chat-reply-field">
            <span>{agentLabel}</span>
            <Select
              label={agentLabel}
              value={settings.agentId ? `agent:${settings.agentId}` : "profile"}
              options={[
                ...agentOptions.map(({ id, name }) => ({ value: `agent:${id}`, label: name })),
                ...(settings.agentId && !selectedAgent
                  ? [
                      {
                        value: `agent:${settings.agentId}`,
                        label: t("当前 Agent 不可用", "Current agent unavailable"),
                        disabled: true,
                      },
                    ]
                  : []),
                { value: "profile", label: t("直接使用自定义模型", "Use a custom model directly") },
              ]}
              disabled={saving}
              onValueChange={(value) =>
                void save({
                  enabled: value !== "profile" && settings.enabled,
                  profileId: "",
                  agentId: value === "profile" ? "" : value.slice(6),
                })
              }
            />
          </div>
          {settings.agentId ? (
            selectedAgent &&
            (deviceId ? (
              <ComputerModelPicker
                deviceId={deviceId}
                agentId={selectedAgent.id}
                nativeModel={settings.nativeModel}
                showCustomProfiles={false}
                disabled={saving}
                onChange={({ nativeModel }) => void save({ ...settings, nativeModel })}
              />
            ) : (
              <ModelPicker
                agent={localAgent}
                variant="form"
                session={{ nativeModel: settings.nativeModel }}
                showCustomProfiles={false}
                showReasoning={false}
                warmAgents={false}
                disabled={saving}
                patch={({ nativeModel }) => void save({ ...settings, nativeModel })}
              />
            ))
          ) : (
            <div className="team-chat-reply-field">
              <span>{t("模型", "Model")}</span>
              <Select
                label={modelLabel}
                placeholder={
                  profiles.length
                    ? t("选择自定义模型", "Select a custom model")
                    : t("暂无自定义模型", "No custom models")
                }
                value={settings.profileId}
                options={profiles.map(({ id, name }) => ({ value: id, label: name }))}
                disabled={saving || !profiles.length}
                onValueChange={(profileId) => void save({ ...settings, profileId })}
              />
            </div>
          )}
          <div className="team-chat-reply-toggle">
            <span id={switchLabel}>{t("被 @ 时自动代答", "Reply when I’m mentioned")}</span>
            <Button
              className={`toggle ${settings.enabled ? "on" : ""}`}
              role="switch"
              aria-checked={settings.enabled}
              aria-labelledby={switchLabel}
              aria-describedby={switchDescription}
              disabled={saving || (!settings.enabled && !canEnable)}
              onClick={() => void save({ ...settings, enabled: !settings.enabled })}
            >
              <span />
            </Button>
          </div>
          <small className="muted" id={switchDescription}>
            {t(
              "代答使用引用任务相关的群聊文本。@Lumo 管家可总结群聊并创建明确的待办。",
              "Auto-replies use chat text linked to referenced tasks. @Lumo Assistant can summarize the chat and create actionable tasks.",
            )}
          </small>
        </>
      )}
    </div>
  );
}
