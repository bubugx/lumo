import React, {
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import {
  ActivityIndicator,
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  Switch,
  Text,
  TextInput,
  View,
} from "react-native";
import * as Clipboard from "expo-clipboard";
import {
  deviceTaskStatus,
  type DeviceAssignment,
  type DeviceTask,
} from "@lumo/protocol/coordination";
import type { ConnectionState } from "./connection-types";
import { connection } from "./connection";
import { deviceCoordinator } from "./device-coordination";
import { Action, Glass } from "./MobileControls";
import { colors } from "./mobile-theme";
const getRuns = () => deviceCoordinator.runs;
export function DeviceCoordination({
  state,
  onOpenTask,
}: {
  state: ConnectionState;
  onOpenTask: (deviceId: string, sessionId: string) => void;
}) {
  const runs = useSyncExternalStore(deviceCoordinator.subscribe, getRuns);
  const [expanded, setExpanded] = useState(false),
    [title, setTitle] = useState("");
  const [assignments, setAssignments] = useState<
    Record<string, Partial<DeviceAssignment>>
  >({});
  const [aggregate, setAggregate] = useState(true),
    [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  const pending = useRef(false);
  const perform = async (work: () => Promise<unknown>) => {
    if (pending.current) return;
    pending.current = true;
    setBusy(true);
    setError("");
    try {
      await work();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      pending.current = false;
      setBusy(false);
    }
  };
  useEffect(() => {
    void perform(() => deviceCoordinator.restore());
  }, []);
  const patch = (id: string, value: Partial<DeviceAssignment>) =>
    setAssignments((previous) => ({
      ...previous,
      [id]: { ...previous[id], ...value },
    }));
  const task = (item: DeviceTask, summary = false) => (
    <View key={item.id} style={s.task}>
      <View style={s.row}>
        <Text style={s.name}>
          {summary ? `结果汇总 · ${item.deviceName}` : item.deviceName}
        </Text>
        <Text style={s.muted}>
          {deviceTaskStatus(item, connection.snapshotFor(item.deviceId))}
        </Text>
      </View>
      {!summary && <Text style={s.body}>{item.instruction}</Text>}
      {!!item.error && <Text style={s.error} numberOfLines={4}>{item.error}</Text>}
      {!!item.result && (
        <Result text={item.result} truncated={item.resultTruncated} />
      )}
      <View style={s.actions}>
        {item.sessionId && (
          <Action
            secondary
            title={item.status === "approval" ? "查看会话与审批" : "查看会话"}
            disabled={busy}
            onPress={() => onOpenTask(item.deviceId, item.sessionId!)}
          />
        )}
        {item.status === "uncertain" && (
          <Action
            secondary
            title="核对派发结果"
            disabled={busy}
            onPress={() =>
              void perform(() => deviceCoordinator.reconcile(item.id))
            }
          />
        )}
        {item.sessionId && ["running", "approval"].includes(item.status) && (
          <Action
            secondary
            title="停止任务"
            disabled={busy}
            onPress={() => void perform(() => deviceCoordinator.stop(item.id))}
          />
        )}
      </View>
    </View>
  );
  return (
    <Glass style={s.card}>
      <View style={s.row}>
        <Text style={s.heading}>多电脑协作</Text>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={expanded ? "收起任务分配" : "分配协作任务"}
          onPress={() => setExpanded(!expanded)}
          style={s.tap}
        >
          <Text style={s.link}>{expanded ? "收起" : "分配任务"}</Text>
        </Pressable>
      </View>
      <Text style={s.muted}>选择电脑分别执行，完成后统一汇总。</Text>
      {expanded && (
        <View style={s.form}>
          {!state.devices?.length && (
            <Text style={s.muted}>先扫码添加需要参与的电脑。</Text>
          )}
          {state.devices?.map((device) => {
            const selected = assignments[device.id],
              snap = connection.snapshotFor(device.id)?.snapshot;
            return (
              <View key={device.id} style={s.assignment}>
                <Pressable
                  accessibilityRole="checkbox"
                  accessibilityState={{ checked: !!selected }}
                  accessibilityLabel={`分配任务给 ${device.name}`}
                  style={s.choice}
                  onPress={() =>
                    setAssignments((previous) => {
                      const next = { ...previous };
                      if (selected) delete next[device.id];
                      else
                        next[device.id] = {
                          workspaceId: snap?.workspaces[0]?.id || "",
                          agentId: snap?.agents[0]?.id || "",
                          instruction: "",
                        };
                      return next;
                    })
                  }
                >
                  <Text style={s.name}>
                    {selected ? "已选 · " : "选择 · "}
                    {device.name}
                  </Text>
                  <Text style={s.muted}>
                    {device.status === "connected" ? "在线" : "未连接"}
                  </Text>
                </Pressable>
                {selected && (
                  <View style={s.fields}>
                    <Choice
                      label={`${device.name} 的项目`}
                      value={selected.workspaceId || ""}
                      options={(snap?.workspaces || []).map((w) => ({
                        id: w.id,
                        name: w.name,
                      }))}
                      onChange={(workspaceId) =>
                        patch(device.id, { workspaceId })
                      }
                    />
                    <Choice
                      label={`${device.name} 的执行器`}
                      value={selected.agentId || ""}
                      options={snap?.agents || []}
                      onChange={(agentId) => patch(device.id, { agentId })}
                    />
                    <TextInput
                      accessibilityLabel={`${device.name} 的任务`}
                      style={[s.input, s.instruction]}
                      multiline
                      maxLength={20000}
                      value={selected.instruction || ""}
                      onChangeText={(instruction) =>
                        patch(device.id, { instruction })
                      }
                      placeholder="让这台电脑做什么？"
                      placeholderTextColor={colors.muted}
                    />
                    {!snap?.workspaces.length && (
                      <Text style={s.muted}>
                        请先在这台电脑的 Lumo 中添加项目。
                      </Text>
                    )}
                  </View>
                )}
              </View>
            );
          })}
          {!!Object.keys(assignments).length && (
            <>
              <TextInput
                accessibilityLabel="协作任务名称"
                style={s.input}
                maxLength={200}
                value={title}
                onChangeText={setTitle}
                placeholder="给这次协作起个名字"
                placeholderTextColor={colors.muted}
              />
              <View style={s.row}>
                <Text style={s.body}>完成后自动汇总</Text>
                <Switch
                  accessibilityLabel="完成后自动汇总"
                  value={aggregate}
                  onValueChange={setAggregate}
                />
              </View>
              <Action
                title={busy ? "正在分派" : "开始协作"}
                disabled={busy || !title.trim()}
                onPress={() =>
                  void perform(async () => {
                    await deviceCoordinator.start(
                      title,
                      (state.devices || [])
                        .filter((d) => assignments[d.id])
                        .map((d) => ({
                          deviceId: d.id,
                          deviceName: d.name,
                          workspaceId: assignments[d.id].workspaceId || "",
                          agentId: assignments[d.id].agentId || "",
                          instruction: assignments[d.id].instruction || "",
                        })),
                      aggregate,
                    );
                    setAssignments({});
                    setTitle("");
                    setExpanded(false);
                  })
                }
              />
              <Text style={s.muted}>
                任务在各自电脑上执行，文件不会自动跨设备同步。
              </Text>
            </>
          )}
        </View>
      )}
      {busy && (
        <ActivityIndicator
          color={colors.accent}
          accessibilityLabel="正在处理协作任务"
        />
      )}
      {(error || deviceCoordinator.error) && (
        <Text style={s.error} accessibilityRole="alert">
          {error || deviceCoordinator.error}
        </Text>
      )}
      {runs.map((run) => (
        <View key={run.id} style={s.run}>
          <View style={s.row}>
            <Text style={s.name}>{run.title}</Text>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={`复制结果：${run.title}`}
              style={s.tap}
              onPress={() =>
                void perform(() =>
                  Clipboard.setStringAsync(deviceCoordinator.report(run)),
                )
              }
            >
              <Text style={s.link}>复制结果</Text>
            </Pressable>
          </View>
          <Text style={s.muted}>
            {new Date(run.created).toLocaleString("zh-CN")}
          </Text>
          {run.tasks.map((item) => task(item))}
          {run.summary && task(run.summary, true)}
        </View>
      ))}
    </Glass>
  );
}
function Result({ text, truncated }: { text: string; truncated?: boolean }) {
  const [open, setOpen] = useState(false);
  return (
    <View>
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ expanded: open }}
        onPress={() => setOpen(!open)}
        style={s.tap}
      >
        <Text style={s.link}>{open ? "收起结果" : "展开结果"}</Text>
      </Pressable>
      {open && (
        <>
          <ScrollView style={s.result} nestedScrollEnabled>
            <Text selectable style={s.body}>
              {text}
            </Text>
          </ScrollView>
          {truncated && (
            <Text style={s.muted}>结果已截取，请打开原会话查看完整内容。</Text>
          )}
        </>
      )}
    </View>
  );
}
function Choice({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: string;
  options: { id: string; name: string }[];
  onChange: (id: string) => void;
}) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={label}
        onPress={() => setOpen(true)}
        style={s.choice}
      >
        <Text style={s.body}>
          {options.find((item) => item.id === value)?.name || label}
        </Text>
        <Text style={s.muted}>选择</Text>
      </Pressable>
      <Modal
        visible={open}
        animationType="fade"
        transparent
        onRequestClose={() => setOpen(false)}
      >
        <View style={s.shade}>
          <View style={s.picker} accessibilityViewIsModal>
            <Text style={s.heading}>{label}</Text>
            <ScrollView style={{ maxHeight: 340 }}>
              {options.map((item) => (
                <Pressable
                  key={item.id}
                  accessibilityRole="button"
                  accessibilityState={{ selected: item.id === value }}
                  onPress={() => {
                    onChange(item.id);
                    setOpen(false);
                  }}
                  style={s.choice}
                >
                  <Text style={s.body}>{item.name}</Text>
                  {item.id === value && <Text style={s.link}>已选</Text>}
                </Pressable>
              ))}
              {!options.length && (
                <Text style={s.muted}>当前电脑尚无可选项</Text>
              )}
            </ScrollView>
            <Action secondary title="关闭选择" onPress={() => setOpen(false)} />
          </View>
        </View>
      </Modal>
    </>
  );
}
const s = StyleSheet.create({
  card: { marginTop: 10, padding: 12, gap: 4, borderRadius: 12 },
  row: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 12,
    flexWrap: "wrap",
  },
  heading: { fontSize: 15, fontWeight: "600", color: colors.text },
  name: { fontSize: 14, fontWeight: "600", color: colors.text, flexShrink: 1 },
  body: { fontSize: 14, color: colors.text, lineHeight: 23 },
  muted: { fontSize: 12, color: colors.muted, lineHeight: 20 },
  link: { fontSize: 13, color: colors.accent },
  tap: { minHeight: 44, justifyContent: "center", paddingHorizontal: 4 },
  form: { gap: 8, marginTop: 6 },
  assignment: {
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: 10,
    padding: 12,
  },
  choice: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    gap: 12,
    minHeight: 48,
    paddingVertical: 10,
  },
  fields: { gap: 10 },
  input: {
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: 8,
    padding: 12,
    color: colors.text,
    backgroundColor: colors.surface,
    fontSize: 16,
  },
  instruction: { minHeight: 95, textAlignVertical: "top" },
  error: { fontSize: 13, color: colors.danger, lineHeight: 21 },
  run: {
    borderTopWidth: 1,
    borderColor: colors.border,
    paddingTop: 16,
    gap: 8,
  },
  task: {
    marginTop: 8,
    borderRadius: 10,
    padding: 12,
    backgroundColor: colors.canvas,
    gap: 10,
  },
  actions: { flexDirection: "row", flexWrap: "wrap", gap: 10 },
  result: { maxHeight: 300 },
  shade: {
    flex: 1,
    backgroundColor: "#0006",
    justifyContent: "center",
    padding: 24,
  },
  picker: {
    backgroundColor: colors.surface,
    borderRadius: 16,
    padding: 20,
    gap: 14,
  },
});
