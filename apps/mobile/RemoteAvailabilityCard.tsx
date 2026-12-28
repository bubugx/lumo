import { connectionMessage, localize } from "./mobile-copy";
import React, { useEffect, useState } from "react";
import { View, Text, Switch } from "react-native";
import type { ConnectionState, NativeRemoteTask, RemoteAvailability } from "./connection-types";
import { connection } from "./connection";
import { Action, Glass, Pressable, ThemedTextInput } from "./MobileControls";
import { useDeviceLayout } from "./device-layout";
import Ionicons from "./MobileIcon";

const statusLabels: Record<string, string> = {
  get queued() {
    return localize("已受理", "Accepted");
  },
  get running() {
    return localize("正在执行", "Running");
  },
  get completed() {
    return localize("已完成", "Completed");
  },
  get succeeded() {
    return localize("已完成", "Completed");
  },
  get failed() {
    return localize("执行失败", "Execution failed");
  },
  get error() {
    return localize("执行失败", "Execution failed");
  },
  get cancelled() {
    return localize("已停止", "Stopped");
  },
  get paused() {
    return localize("已暂停", "Paused");
  },
  get approval() {
    return localize("需要确认", "Confirmation needed");
  },
  get removed() {
    return localize("已取消", "Canceled");
  },
  get interrupted() {
    return localize("已中断", "Interrupted");
  },
};

export function RemoteAvailabilityCard({ state }: { state: ConnectionState }) {
  const d = useDeviceLayout();
  const available = state.availability;
  const connected = state.status === "connected";
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [bridge, setBridge] = useState("");
  const [wakeUntil, setWakeUntil] = useState(0);
  const [remaining, setRemaining] = useState(0);
  const [details, setDetails] = useState(false);
  const bridges = (state.devices || []).filter(
    (d) =>
      d.id !== state.activeDeviceId &&
      d.status === "connected" &&
      d.availability?.settings.wakeBridge,
  );
  const selectedBridge = bridges.find((d) => d.id === bridge) || bridges[0];
  useEffect(() => {
    if (!wakeUntil) return;
    if (connected) {
      setWakeUntil(0);
      setMessage(
        localize(
          "电脑已恢复连接，可以开始工作。",
          "The computer is connected again and ready for work.",
        ),
      );
      return;
    }
    const tick = () => {
      const seconds = Math.max(0, Math.ceil((wakeUntil - Date.now()) / 1000));
      setRemaining(seconds);
      if (!seconds) {
        setWakeUntil(0);
        setMessage(
          localize(
            "唤醒包已发送，但电脑未在 90 秒内上线。请检查网卡唤醒、供电和桥接器是否在同一局域网。任务尚未提交。",
            "The wake packet was sent, but the computer stayed offline for 90 seconds. Check Wake-on-LAN, power, and that the wake bridge shares its local network. The task has yet to be submitted.",
          ),
        );
      }
    };
    tick();
    const timer = setInterval(tick, 1000);
    return () => clearInterval(timer);
  }, [wakeUntil, connected]);
  async function toggle(onPower: boolean) {
    setBusy(true);
    setMessage("");
    try {
      const availability = await connection.request<RemoteAvailability>("availability_update", {
        onPower,
      });
      connection.update({ availability });
    } catch (e) {
      setMessage(String(e));
    } finally {
      setBusy(false);
    }
  }
  async function wake() {
    if (!selectedBridge || !available?.settings.wakeMac) return;
    setBusy(true);
    setMessage("");
    try {
      const result = await connection.requestToDevice<{ sent: boolean }>(
        selectedBridge.id,
        "wake_device",
        {
          mac: available.settings.wakeMac,
          broadcast: available.settings.wakeBroadcast,
        },
      );
      if (!result.sent)
        throw new Error(
          localize("唤醒桥未确认发包", "The wake bridge has yet to confirm sending the packet"),
        );
      setWakeUntil(Date.now() + 90000);
      setMessage(
        localize(
          "唤醒包已发送，正在等待电脑恢复连接…",
          "Wake packet sent. Waiting for the computer to reconnect…",
        ),
      );
      void connection.connect().catch(() => {});
    } catch (e) {
      setMessage(String(e));
    } finally {
      setBusy(false);
    }
  }
  if (!state.pairing) return null;
  return (
    <>
      <Glass style={d.card}>
        <View style={d.row}>
          <Text style={d.heading}>
            {localize("离开电脑后工作", "Work away from your computer")}
          </Text>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={
              details
                ? localize("收起运行说明", "Hide availability details")
                : localize("查看运行说明", "Show availability details")
            }
            accessibilityState={{ expanded: details }}
            style={d.linkButton}
            onPress={() => setDetails(!details)}
          >
            <Text style={d.link}>
              {details
                ? localize("收起说明", "Hide details")
                : localize("运行说明", "Availability details")}
            </Text>
          </Pressable>
        </View>
        <Text style={d.caption}>
          {!connected
            ? localize(
                "电脑未连接 · 等待上线",
                "Computer disconnected · Waiting for it to come online",
              )
            : available?.preventingSleep
              ? localize(
                  "后台运行中 · 可以熄屏和锁屏",
                  "Running in the background · Display can sleep and the screen can lock",
                )
              : available?.powerSource === "battery"
                ? localize("使用电池 · 空闲时可能睡眠", "On battery · Computer may sleep when idle")
                : localize(
                    "电脑已在线 · 可开启接电保持运行",
                    "Computer online · Keep it available while plugged in",
                  )}
        </Text>
        {available ? (
          <>
            {!connected && (
              <Text style={d.caption}>
                {localize(
                  "以下为上次在线配置，不代表电脑当前状态。",
                  "Showing settings from the last connection.",
                )}
              </Text>
            )}
            <View style={[d.row, { minHeight: 38 }]}>
              <Text style={d.label}>
                {localize("接电时保持远程可用", "Keep available while plugged in")}
              </Text>
              <Switch
                accessibilityLabel={localize(
                  "接电时保持远程可用",
                  "Keep available while plugged in",
                )}
                value={available.settings.onPower}
                disabled={!connected || busy || !available.supported}
                onValueChange={(value) => void toggle(value)}
              />
            </View>
            <View style={d.metadata}>
              <Text style={d.caption}>
                {localize("任务保护", "Task protection")}{" "}
                <Text style={d.label}>
                  {available.settings.duringTasks
                    ? localize("开启", "On")
                    : localize("关闭", "Close")}
                </Text>
              </Text>
              <Text style={d.caption}>
                {localize("登录启动", "Launch at login")}{" "}
                <Text style={d.label}>
                  {available.loginRecovery
                    ? localize("已设置", "Configured")
                    : localize("未设置", "Unconfigured")}
                </Text>
              </Text>
            </View>
            {details && (
              <Text style={d.caption}>
                {localize(
                  "在电脑上开启「允许远程协作」后，已配对设备可远程使用会话和任务。接电保护允许熄屏和锁屏，系统睡眠时需要先唤醒电脑。",
                  "With Allow remote collaboration enabled, paired devices can access conversations and tasks. While plugged in, the display can sleep and the screen can lock. Wake the computer first if it is asleep.",
                )}
              </Text>
            )}
            {!!available.error && <Text style={d.error}>{connectionMessage(available.error)}</Text>}
            {!connected && (
              <View style={[d.divider, { gap: 6 }]}>
                {available.settings.wakeMac ? (
                  <>
                    <View style={d.row}>
                      <Text style={d.label}>
                        {localize("通过在线设备唤醒", "Wake using an online device")}
                      </Text>
                      <Action
                        compact
                        title={
                          wakeUntil
                            ? localize(
                                "等待上线 · {1} 秒",
                                "Waiting for computer · {1}s",
                                remaining,
                              )
                            : localize("唤醒电脑", "Wake computer")
                        }
                        disabled={busy || !!wakeUntil || !selectedBridge}
                        onPress={() => void wake()}
                      />
                    </View>
                    <View style={d.options}>
                      {bridges.map((device) => (
                        <Choice
                          key={device.id}
                          label={device.name}
                          selected={selectedBridge?.id === device.id}
                          onPress={() => setBridge(device.id)}
                        />
                      ))}
                    </View>
                    {!bridges.length && (
                      <Text style={d.caption}>
                        {localize(
                          "需要同一局域网内另一台已配对、在线并开启唤醒桥的电脑。",
                          "Requires a second paired, online computer on the same local network with a wake bridge enabled.",
                        )}
                      </Text>
                    )}
                  </>
                ) : (
                  <Text style={d.caption}>
                    {localize(
                      "睡眠唤醒需先在电脑端保存网卡地址，并配置在线唤醒桥。",
                      "To wake a computer from sleep, save its network adapter address on the computer and set up an online wake bridge.",
                    )}
                  </Text>
                )}
              </View>
            )}
          </>
        ) : connected ? (
          <Text style={d.caption}>
            {localize(
              "电脑尚未报告此能力，请更新电脑端并重连。",
              "The computer has yet to report this capability. Update Lumo on the computer and reconnect.",
            )}
          </Text>
        ) : null}
        {!!message && (
          <Text accessibilityRole="alert" style={d.caption}>
            {connectionMessage(message)}
          </Text>
        )}
      </Glass>
    </>
  );
}

function Choice({
  label,
  selected,
  onPress,
}: {
  label: string;
  selected: boolean;
  onPress: () => void;
}) {
  const d = useDeviceLayout();
  return (
    <Pressable
      accessibilityRole="radio"
      accessibilityState={{ checked: selected }}
      onPress={onPress}
      style={[d.chip, selected && d.selected]}
    >
      <Text style={d.label}>{label}</Text>
    </Pressable>
  );
}
export function BackgroundTaskReply({
  task,
  deviceId,
  work,
  showResult = true,
  onUpdate,
}: {
  task: NativeRemoteTask;
  work?: import("@lumo/protocol/remote-types").BackgroundWork[];
  showResult?: boolean;
  deviceId: string;
  onUpdate: () => void;
}) {
  const d = useDeviceLayout();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [expanded, setExpanded] = useState(false);
  const [guidance, setGuidance] = useState("");
  const [teamAnswer, setTeamAnswer] = useState("");
  async function action(method: string, args: Record<string, unknown> = {}) {
    setBusy(true);
    setError("");
    try {
      await connection.requestToDevice(deviceId, method, {
        id: task.id,
        ...args,
      });
      onUpdate();
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <View style={d.task}>
      <View style={d.row}>
        <Text style={d.label}>
          {task.conversation?.mode === "assistant"
            ? localize("后台管家", "Background Assistant")
            : task.conversation?.mode === "team"
              ? localize("后台角色协作", "Background team")
              : localize("后台执行", "Run in background")}
        </Text>
        <Text style={d.badge}>
          {task.conversation?.mode === "assistant" &&
          task.status === "completed" &&
          work?.some((item) =>
            [
              "pending",
              "queued",
              "accepted",
              "running",
              "thinking",
              "approval",
              "stopping",
            ].includes(item.status),
          )
            ? localize("已派发", "Delegated")
            : statusLabels[task.status] || task.status}
        </Text>
      </View>
      {showResult && !!task.result?.text && (
        <>
          <Text selectable numberOfLines={expanded ? undefined : 3} style={d.body}>
            {task.result.text}
          </Text>
          {task.result.text.length > 120 && (
            <Pressable
              accessibilityRole="button"
              accessibilityState={{ expanded }}
              style={d.linkButton}
              onPress={() => setExpanded(!expanded)}
            >
              <Text style={d.link}>
                {expanded
                  ? localize("收起结果", "Collapse result")
                  : localize("展开结果", "Expand result")}
              </Text>
            </Pressable>
          )}
        </>
      )}
      {task.result?.truncated && (
        <Text style={d.caption}>
          {localize(
            "结果较长，手机展示摘要；完整结果可在电脑端的对应会话查看。",
            "This phone shows a summary of the result. Open the conversation on your computer for the full result.",
          )}
        </Text>
      )}
      {task.approvals.map((approval) => (
        <Approval
          key={approval.runId + ":" + approval.id}
          approval={approval}
          busy={busy}
          onDecision={(allow, answer) =>
            void action("native_approval", {
              approvalId: approval.id,
              runId: approval.runId,
              allow,
              answer,
            })
          }
        />
      ))}
      {task.team?.tasks.map((step) => (
        <View key={step.id} style={d.row}>
          <Text style={[d.body, { flex: 1 }]}>{step.title}</Text>
          <Text style={d.caption}>{statusLabels[step.status] || step.status}</Text>
        </View>
      ))}
      {!!task.team?.detail && <Text style={d.caption}>{task.team.detail}</Text>}
      {!!work?.length &&
        work.map((item) => (
          <View key={item.id} style={d.row}>
            <Text style={[d.body, { flex: 1 }]}>{item.title}</Text>
            <Text style={d.caption}>{statusLabels[item.status] || item.status}</Text>
          </View>
        ))}
      {task.team?.interaction && (
        <View style={d.approval}>
          <Text style={d.body}>{task.team.interaction.question}</Text>
          {task.team.interaction.options?.map((option) => (
            <Choice
              key={option}
              label={option}
              selected={teamAnswer === option}
              onPress={() => setTeamAnswer(option)}
            />
          ))}
          <ThemedTextInput
            accessibilityLabel={localize("团队确认回复", "Team response")}
            value={teamAnswer}
            onChangeText={setTeamAnswer}
            style={d.input}
          />
          <View style={{ flexDirection: "row", gap: 10 }}>
            <Action
              compact
              title={localize("拒绝", "Decline")}
              secondary
              disabled={busy}
              onPress={() =>
                void action("native_team_control", {
                  action: "respond",
                  interactionId: task.team!.interaction!.id,
                  allow: false,
                  answer: teamAnswer,
                })
              }
            />
            <Action
              compact
              title={localize("确认", "Confirm")}
              disabled={
                busy ||
                task.team.interaction.kind === "create_role" ||
                task.team.interaction.truncated
              }
              onPress={() =>
                void action("native_team_control", {
                  action: "respond",
                  interactionId: task.team!.interaction!.id,
                  allow: true,
                  answer: teamAnswer,
                })
              }
            />
          </View>
        </View>
      )}
      {task.execution && (
        <Text style={d.caption}>
          {task.execution.kind === "goal"
            ? localize("持续目标", "Goal")
            : localize("循环任务", "Loop")}{" "}
          · {localize("已执行", "Iterations")} {task.execution.iterations}
          {task.execution.detail ? " · " + task.execution.detail : ""}
        </Text>
      )}
      {(task.team || task.execution) &&
        ["running", "paused", "waiting", "approval", "error"].includes(task.status) && (
          <View style={{ gap: 8 }}>
            <ThemedTextInput
              accessibilityLabel={localize("补充团队要求", "Additional team guidance")}
              value={guidance}
              onChangeText={setGuidance}
              style={d.input}
            />
            <Action
              compact
              title={localize("发送补充", "Send guidance")}
              secondary
              disabled={busy || !guidance.trim()}
              onPress={() =>
                void action("native_team_control", {
                  action: "guide",
                  text: guidance,
                  time: Date.now(),
                })
              }
            />
          </View>
        )}
      {(task.team || task.execution
        ? ["paused", "error", ...(task.execution ? ["waiting"] : [])].includes(task.status)
        : ["cancelled", "interrupted", "error"].includes(task.status)) && (
        <Action
          compact
          title={localize("继续任务", "Resume task")}
          disabled={busy}
          onPress={() => void action("native_resume")}
        />
      )}
      {task.execution &&
        ["running", "paused", "waiting", "approval", "error"].includes(task.status) && (
          <Action
            compact
            secondary
            title={localize("结束持续任务", "End goal or loop")}
            disabled={busy}
            onPress={() => void action("native_team_control", { action: "clear" })}
          />
        )}
      {["queued", "running", "approval"].includes(task.status) && (
        <Action
          compact
          title={localize("停止任务", "Stop task")}
          secondary
          disabled={busy}
          onPress={() => void action("native_stop")}
        />
      )}
      {!!error && (
        <Text accessibilityRole="alert" style={d.error}>
          {connectionMessage(error)}
        </Text>
      )}
    </View>
  );
}

function Approval({
  approval,
  busy,
  onDecision,
}: {
  approval: NativeRemoteTask["approvals"][number];
  busy: boolean;
  onDecision: (allow: boolean, answer?: string) => void;
}) {
  const d = useDeviceLayout();
  const [answers, setAnswers] = useState<Record<string, string>>({});
  const input = (approval.data.input || {}) as Record<string, unknown>;
  const questions = (Array.isArray(input.questions) ? input.questions : []) as {
    id?: string;
    question?: string;
    header?: string;
    options?: { label: string; description?: string }[];
  }[];
  return (
    <View style={d.approval}>
      <Text style={d.body}>
        {String(
          approval.data.title ||
            localize("这项操作需要你确认", "This action needs your confirmation"),
        )}
      </Text>
      {!questions.length && (
        <Text selectable style={[d.code, { overflowWrap: "anywhere" } as object]}>
          {typeof input.command === "string" ? input.command : JSON.stringify(input, null, 2)}
        </Text>
      )}
      {questions.map((question, index) => {
        const key = question.id || question.question || question.header || String(index);
        return (
          <View key={key} style={{ gap: 8 }}>
            <Text style={d.body}>
              {question.question ||
                question.header ||
                localize("请补充信息", "More information needed")}
            </Text>
            {question.options?.map((option) => (
              <Choice
                key={option.label}
                label={option.label + (option.description ? ` · ${option.description}` : "")}
                selected={answers[key] === option.label}
                onPress={() => setAnswers((current) => ({ ...current, [key]: option.label }))}
              />
            ))}
            <ThemedTextInput
              accessibilityLabel={question.question || localize("审批回答", "Approval response")}
              placeholder={localize("填写或补充回答", "Enter or add to your response")}
              value={answers[key] || ""}
              onChangeText={(value) => setAnswers((current) => ({ ...current, [key]: value }))}
              style={d.input}
            />
          </View>
        );
      })}
      <View style={{ flexDirection: "row", gap: 10 }}>
        <Action
          compact
          title={
            questions.length ? localize("提交回答", "Submit answer") : localize("允许", "Allow")
          }
          disabled={
            busy ||
            approval.data.truncated === true ||
            questions.some((q, i) => !answers[q.id || q.question || q.header || String(i)]?.trim())
          }
          onPress={() => onDecision(true, questions.length ? JSON.stringify(answers) : undefined)}
        />
        <Action
          compact
          title={localize("拒绝", "Reject")}
          secondary
          disabled={busy}
          onPress={() => onDecision(false)}
        />
      </View>
    </View>
  );
}
