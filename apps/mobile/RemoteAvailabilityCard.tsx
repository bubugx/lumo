import React, { useEffect, useState } from "react";
import { View, Text, TextInput, Switch } from "react-native";
import type {
  ConnectionState,
  NativeRemoteTask,
  RemoteAvailability,
} from "./connection-types";
import { connection } from "./connection";
import { Action, Glass, Pressable } from "./MobileControls";
import { deviceLayout as d } from "./device-layout";
import Ionicons from "./MobileIcon";
import { colors } from "./mobile-theme";

const inputStyle = d.input;
const statusLabels: Record<string, string> = {
  queued: "已受理",
  running: "正在执行",
  completed: "已完成",
  succeeded: "已完成",
  failed: "执行失败",
  error: "执行失败",
  cancelled: "已停止",
  paused: "已暂停",
  approval: "需要确认",
  removed: "已取消",
  interrupted: "已中断",
};

export function RemoteAvailabilityCard({ state }: { state: ConnectionState }) {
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
      setMessage("电脑已恢复连接，可以开始工作。");
      return;
    }
    const tick = () => {
      const seconds = Math.max(0, Math.ceil((wakeUntil - Date.now()) / 1000));
      setRemaining(seconds);
      if (!seconds) {
        setWakeUntil(0);
        setMessage(
          "唤醒包已发送，但电脑未在 90 秒内上线。请检查网卡唤醒、供电和桥接器是否在同一局域网。任务尚未提交。",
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
      const availability = await connection.request<RemoteAvailability>(
        "availability_update",
        { onPower },
      );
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
      if (!result.sent) throw new Error("唤醒桥未确认发包");
      setWakeUntil(Date.now() + 90000);
      setMessage("唤醒包已发送，正在等待电脑恢复连接…");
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
          <Text style={d.heading}>离开电脑后工作</Text>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={details ? "收起运行说明" : "查看运行说明"}
            accessibilityState={{ expanded: details }}
            style={d.linkButton}
            onPress={() => setDetails(!details)}
          >
            <Text style={d.link}>{details ? "收起说明" : "运行说明"}</Text>
          </Pressable>
        </View>
        <Text style={d.caption}>
          {!connected
            ? "电脑未连接 · 恢复在线后自动重连"
            : available?.preventingSleep
              ? "后台运行中 · 可以熄屏和锁屏"
              : available?.powerSource === "battery"
                ? "使用电池 · 空闲时可能睡眠"
                : "电脑已在线 · 可开启接电保持运行"}
        </Text>
        {available ? (
          <>
            {!connected && (
              <Text style={d.caption}>
                以下为上次在线配置，不代表电脑当前状态。
              </Text>
            )}
            <View style={[d.row, { minHeight: 38 }]}>
              <Text style={d.label}>接电时保持远程可用</Text>
              <Switch
                accessibilityLabel="接电时保持远程可用"
                value={available.settings.onPower}
                disabled={!connected || busy || !available.supported}
                onValueChange={(value) => void toggle(value)}
              />
            </View>
            <View style={d.metadata}>
              <Text style={d.caption}>
                任务保护{" "}
                <Text style={d.label}>
                  {available.settings.duringTasks ? "开启" : "关闭"}
                </Text>
              </Text>
              <Text style={d.caption}>
                登录恢复{" "}
                <Text style={d.label}>
                  {available.loginRecovery ? "已设置" : "未设置"}
                </Text>
              </Text>
            </View>
            {details && (
              <Text style={d.caption}>
                关闭窗口后可继续工作；退出应用或注销会断开。接电保护允许熄屏和锁屏，拔下电源后按系统策略运行。重启后需要登录账户，登录恢复请在电脑端设置。
              </Text>
            )}
            {!!available.error && (
              <Text style={d.error}>{available.error}</Text>
            )}
            {!connected && (
              <View style={[d.divider, { gap: 6 }]}>
                {available.settings.wakeMac ? (
                  <>
                    <View style={d.row}>
                      <Text style={d.label}>通过在线设备唤醒</Text>
                      <Action
                        compact
                        title={
                          wakeUntil ? `等待上线 · ${remaining} 秒` : "唤醒电脑"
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
                        需要同一局域网内另一台已配对、在线并开启唤醒桥的电脑。
                      </Text>
                    )}
                  </>
                ) : (
                  <Text style={d.caption}>
                    睡眠唤醒需先在电脑端保存网卡地址，并配置在线唤醒桥。
                  </Text>
                )}
              </View>
            )}
          </>
        ) : connected ? (
          <Text style={d.caption}>
            电脑尚未报告此能力，请更新电脑端并重连。
          </Text>
        ) : null}
        {!!message && (
          <Text accessibilityRole="alert" style={d.caption}>
            {message}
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
  onUpdate,
}: {
  task: NativeRemoteTask;
  deviceId: string;
  onUpdate: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [expanded, setExpanded] = useState(false);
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
        <Text style={d.label}>后台执行</Text>
        <Text style={d.badge}>{statusLabels[task.status] || task.status}</Text>
      </View>
      {!!task.result?.text && (
        <>
          <Text
            selectable
            numberOfLines={expanded ? undefined : 3}
            style={d.body}
          >
            {task.result.text}
          </Text>
          {task.result.text.length > 120 && (
            <Pressable
              accessibilityRole="button"
              accessibilityState={{ expanded }}
              style={d.linkButton}
              onPress={() => setExpanded(!expanded)}
            >
              <Text style={d.link}>{expanded ? "收起结果" : "展开结果"}</Text>
            </Pressable>
          )}
        </>
      )}
      {task.result?.truncated && (
        <Text style={d.caption}>
          结果较长，手机展示摘要；完整结果可在电脑端的对应会话查看。
        </Text>
      )}
      {task.approvals.map((approval) => (
        <Approval
          key={approval.id}
          approval={approval}
          busy={busy}
          onDecision={(allow, answer) =>
            void action("native_approval", {
              approvalId: approval.id,
              allow,
              answer,
            })
          }
        />
      ))}
      {["queued", "running", "approval"].includes(task.status) && (
        <Action
          compact
          title="停止任务"
          secondary
          disabled={busy}
          onPress={() => void action("native_stop")}
        />
      )}
      {!!error && (
        <Text accessibilityRole="alert" style={d.error}>
          {error}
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
        {String(approval.data.title || "这项操作需要你确认")}
      </Text>
      {!questions.length && (
        <Text
          selectable
          style={[d.code, { overflowWrap: "anywhere" } as object]}
        >
          {typeof input.command === "string"
            ? input.command
            : JSON.stringify(input, null, 2)}
        </Text>
      )}
      {questions.map((question, index) => {
        const key =
          question.id || question.question || question.header || String(index);
        return (
          <View key={key} style={{ gap: 8 }}>
            <Text style={d.body}>
              {question.question || question.header || "请补充信息"}
            </Text>
            {question.options?.map((option) => (
              <Choice
                key={option.label}
                label={
                  option.label +
                  (option.description ? ` · ${option.description}` : "")
                }
                selected={answers[key] === option.label}
                onPress={() =>
                  setAnswers((current) => ({ ...current, [key]: option.label }))
                }
              />
            ))}
            <TextInput
              accessibilityLabel={question.question || "审批回答"}
              placeholder="填写或补充回答"
              value={answers[key] || ""}
              onChangeText={(value) =>
                setAnswers((current) => ({ ...current, [key]: value }))
              }
              style={inputStyle}
            />
          </View>
        );
      })}
      <View style={{ flexDirection: "row", gap: 10 }}>
        <Action
          compact
          title={questions.length ? "提交回答" : "允许"}
          disabled={
            busy ||
            questions.some(
              (q, i) =>
                !answers[q.id || q.question || q.header || String(i)]?.trim(),
            )
          }
          onPress={() =>
            onDecision(
              true,
              questions.length ? JSON.stringify(answers) : undefined,
            )
          }
        />
        <Action
          compact
          title="拒绝"
          secondary
          disabled={busy}
          onPress={() => onDecision(false)}
        />
      </View>
    </View>
  );
}
