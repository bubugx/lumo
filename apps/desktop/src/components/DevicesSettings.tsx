import { getLocale, t as translate } from "../lib/i18n";
import { ComputerConversation } from "./ComputerConversation";
import { useComputerWorkspace } from "../lib/computer-workspace";
import {
  Button as UiButton,
  Checkbox,
  confirmAction,
  Empty,
  Input as UiInput,
  Textarea as UiTextarea,
  MessageFeedback,
} from "@lumo/ui";
import { useEffect, useId, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { Copy, ListChecks, Monitor, Plus } from "lucide-react";
import {
  deviceTaskStatus,
  type DeviceAssignment,
  type DeviceTask,
} from "@lumo/protocol/coordination";
import {
  canControlDesktop,
  canKeepDesktop,
  type MobileSession,
  type SavedDevice,
} from "@lumo/protocol/remote-types";
import { devices, deviceCoordinator } from "../lib/devices";
import { errorText } from "../lib/bridge";
import { Modal } from "./Modal";
import { Menu, Select } from "./Select";
import { RemoteAccessSettings, RemoteConnectionOptions, RemoteSettings } from "./RemoteSettings";
import { RemoteDesk } from "./RemoteDesk";
import "../devices.less";
const statuses = {
  get connected() {
    return translate("已连接", "Connected");
  },
  get connecting() {
    return translate("连接中", "Connected");
  },
  get waiting() {
    return translate("等待上线或确认", "Devices settings wait for online or confirmation");
  },
  get offline() {
    return translate("离线", "Offline");
  },
};
const getDevices = () => devices.state;
const getRuns = () => deviceCoordinator.runs;
const sectionTabs = () =>
  [
    ["mobile", translate("移动端连接", "Mobile connection")],
    ["desktop", translate("电脑连接与协作", "Computers & collaboration")],
  ] as const;
const connectionTabs = () =>
  [
    ["computers", translate("电脑配对", "Pairing Computers")],
    ["collaboration", translate("协作任务", "Collaboration Tasks")],
  ] as const;

function DeviceSettingsTabs<T extends string>({
  label,
  tabs,
  value,
  onChange,
  children,
  action,
  primary = false,
}: {
  label: string;
  tabs: readonly (readonly [T, string])[];
  value: T;
  onChange: (value: T) => void;
  children: ReactNode;
  action?: ReactNode;
  primary?: boolean;
}) {
  const id = useId();
  const tabId = (tab: T) => `${id}-${tab}`;
  const tabList = (
    <div
      className={primary ? "device-connection-tabs" : "device-computer-tabs"}
      role="tablist"
      aria-label={label}
    >
      {tabs.map(([tab, title], index) => (
        <UiButton
          key={tab}
          id={tabId(tab)}
          role="tab"
          aria-selected={value === tab}
          aria-controls={`${tabId(tab)}-panel`}
          tabIndex={value === tab ? 0 : -1}
          onClick={() => onChange(tab)}
          onKeyDown={(event) => {
            let next: number;
            switch (event.key) {
              case "ArrowLeft":
                next = (index + tabs.length - 1) % tabs.length;
                break;
              case "ArrowRight":
                next = (index + 1) % tabs.length;
                break;
              case "Home":
                next = 0;
                break;
              case "End":
                next = tabs.length - 1;
                break;
              default:
                return;
            }
            event.preventDefault();
            onChange(tabs[next][0]);
            document.getElementById(tabId(tabs[next][0]))?.focus();
          }}
        >
          {title}
        </UiButton>
      ))}
    </div>
  );
  return (
    <>
      {action ? (
        <div className="device-computer-tab-bar">
          {tabList}
          {action}
        </div>
      ) : (
        tabList
      )}
      {tabs.map(([tab]) => (
        <div
          key={tab}
          id={`${tabId(tab)}-panel`}
          role="tabpanel"
          aria-labelledby={tabId(tab)}
          hidden={value !== tab}
        >
          {value === tab && children}
        </div>
      ))}
    </>
  );
}

export function DevicesSettings({ target }: { target?: string } = {}) {
  const connectedComputersHeading = useId();
  const [tab, setTab] = useState<ReturnType<typeof sectionTabs>[number][0]>(
    target ? "desktop" : "mobile",
  );
  const [connectionTab, setConnectionTab] =
    useState<ReturnType<typeof connectionTabs>[number][0]>("computers");
  const state = useSyncExternalStore(devices.subscribe, getDevices);
  const runs = useSyncExternalStore(deviceCoordinator.subscribe, getRuns);
  const [add, setAdd] = useState(false),
    [link, setLink] = useState("");
  useEffect(() => {
    if (!target) return;
    setTab("desktop");
    setConnectionTab("computers");
    if (target === "connect-computer") setAdd(true);
  }, [target]);
  const [rename, setRename] = useState<SavedDevice>(),
    [name, setName] = useState("");
  const [remove, setRemove] = useState<SavedDevice>();
  const [viewer, setViewer] = useState<DeviceTask>();
  const [desk, setDesk] = useState<string>();
  const [selected, setSelected] = useState<Record<string, Partial<DeviceAssignment>>>({});
  const [title, setTitle] = useState(""),
    [aggregate, setAggregate] = useState(true);
  const [busy, setBusy] = useState(""),
    [error, setError] = useState("");
  const working = useRef(false);
  const perform = async (label: string, work: () => Promise<unknown>) => {
    if (working.current) return;
    working.current = true;
    setBusy(label);
    setError("");
    try {
      await work();
    } catch (e) {
      setError(errorText(e));
    } finally {
      working.current = false;
      setBusy("");
    }
  };
  useEffect(() => {
    void perform("restore", async () => {
      await devices.restore();
      await deviceCoordinator.restore();
    });
  }, []);
  const savedDevices = state.devices || [];
  const collaboration = connectionTab === "collaboration";
  const displayedDevices = collaboration
    ? savedDevices.filter(
        (device) =>
          selected[device.id] ||
          devices.snapshotFor(device.id)?.snapshot.capabilities?.includes("device_tasks"),
      )
    : savedDevices;
  const patch = (id: string, value: Partial<DeviceAssignment>) =>
    setSelected((previous) => ({
      ...previous,
      [id]: { ...previous[id], ...value },
    }));
  const desktopDevice = savedDevices.find(({ id }) => id === desk);
  const lostScreen = !!desk && !canKeepDesktop(desktopDevice, devices.snapshotFor(desk));
  useEffect(() => {
    if (lostScreen) setDesk(undefined);
  }, [lostScreen]);
  if (desktopDevice && !lostScreen)
    return (
      <RemoteDesk
        device={desktopDevice}
        onClose={() => setDesk(undefined)}
        onDisconnect={() =>
          void perform(desktopDevice.id, () => devices.disconnect(desktopDevice.id))
        }
      />
    );
  const removeComputer = (device: SavedDevice, permanent: boolean) => {
    void perform(device.id, async () => {
      if (permanent) {
        if (
          !(await confirmAction(
            translate(
              "永久解除与「{0}」的配对？原配对串将失效，重新连接需要再次配对。",
              "Un pairing with {0} permanently? The original pair will fail and reconnect will need to be paired again.",
              device.name,
            ),
            {
              title: translate("永久解除配对", "Permanently unpair devices"),
              confirmText: translate("确认解除", "Confirm Removal"),
              danger: true,
            },
          ))
        )
          return;
        await devices.revokeDevice(device.id);
      } else await devices.removeDevice(device.id);
      setSelected((previous) => {
        const next = { ...previous };
        delete next[device.id];
        return next;
      });
      setRemove(undefined);
    });
  };
  const deviceCards = displayedDevices.length > 0 && (
    <div className={collaboration ? "device-cards" : "device-list"}>
      {displayedDevices.map((device) => {
        const connection = devices.snapshotFor(device.id);
        const snapshot = connection?.snapshot;
        const capabilities = snapshot?.capabilities;
        const restricted = capabilities?.includes("approval_only_v1");
        const screen = canControlDesktop(connection);
        const permission = screen
          ? translate("桌面控制", "Desktop Control")
          : restricted
            ? translate("远程访问已关闭", "Devices settings remote access is off")
            : capabilities?.includes("device_tasks")
              ? translate("会话与协作", "Sessions and Collaboration")
              : undefined;
        return (
          <article key={device.id} className={collaboration ? "device-card" : "device-list-row"}>
            <div className="device-card-heading">
              <Monitor size={18} aria-hidden="true" />
              <strong>{device.name}</strong>
              <span className={`device-status ${device.status}`} role="status">
                <i aria-hidden="true" />
                {statuses[device.status]}
              </span>
              {!collaboration && device.status === "connected" && permission && (
                <span className="device-permission">{permission}</span>
              )}
            </div>
            {!collaboration && (
              <div className="device-list-actions paired-device-actions">
                {device.status === "connected" || device.status === "connecting" ? (
                  <UiButton
                    className="secondary"
                    disabled={!!busy}
                    onClick={() => void perform(device.id, () => devices.disconnect(device.id))}
                  >
                    {translate("断开本次连接", "Disconnect this connection")}
                  </UiButton>
                ) : (
                  <UiButton
                    className="secondary"
                    disabled={!!busy}
                    onClick={() =>
                      void perform(device.id, () => devices.reconnectDevice(device.id))
                    }
                  >
                    {translate("重新连接", "Reconnect")}
                  </UiButton>
                )}
                <UiButton
                  className="secondary"
                  disabled={!!busy}
                  onClick={() => removeComputer(device, true)}
                >
                  {translate("永久解除配对", "Permanently unpair devices")}
                </UiButton>
                <Menu
                  label={translate("更多操作：{0}", "More actions: {0}", device.name)}
                  items={[
                    ...(screen
                      ? [
                          {
                            label: translate(
                              "控制电脑桌面",
                              "Devices settings control computer desktop",
                            ),
                            onSelect: () => setDesk(device.id),
                          },
                        ]
                      : []),
                    {
                      label: translate("重命名", "Rename"),
                      onSelect: () => {
                        setRename(device);
                        setName(device.name);
                      },
                    },
                    {
                      label: translate("移除", "Remove"),
                      danger: true,
                      onSelect: () => {
                        setError("");
                        setRemove(device);
                      },
                    },
                  ]}
                />
              </div>
            )}
            {!collaboration && device.status !== "connected" && connection?.error && (
              <p className="device-row-feedback">{connection.error}</p>
            )}
            {collaboration && (
              <label className="device-task-checkbox">
                <Checkbox
                  checked={!!selected[device.id]}
                  onChange={(event) =>
                    setSelected((previous) => {
                      const next = { ...previous };
                      if (event.target.checked) {
                        next[device.id] = {
                          workspaceId: snapshot?.workspaces[0]?.id || "",
                          agentId: snapshot?.agents[0]?.id || "",
                          instruction: "",
                        };
                      } else delete next[device.id];
                      return next;
                    })
                  }
                />
                {translate("分配协作任务", "Devices settings dispatch collaboration task")}
              </label>
            )}
            {collaboration && selected[device.id] && (
              <div className="device-assignment">
                <Select
                  label={translate("{0} 的项目", "Devices settings {0} project", device.name)}
                  value={selected[device.id].workspaceId || ""}
                  placeholder={translate(
                    "选择电脑上的项目",
                    "Devices settings select project on this computer",
                  )}
                  options={(snapshot?.workspaces || []).map((w) => ({
                    value: w.id,
                    label: w.name,
                  }))}
                  onValueChange={(workspaceId) => patch(device.id, { workspaceId })}
                />
                <Select
                  label={translate("{0} 的执行器", "Devices settings {0} executor", device.name)}
                  value={selected[device.id].agentId || ""}
                  placeholder={translate(
                    "选择已安装的执行器",
                    "Devices settings select installed executor",
                  )}
                  options={(snapshot?.agents || []).map((a) => ({
                    value: a.id,
                    label: a.name,
                  }))}
                  onValueChange={(agentId) => patch(device.id, { agentId })}
                />
                <UiTextarea
                  aria-label={translate("{0} 的任务", "{0} tasks", device.name)}
                  rows={3}
                  maxLength={20000}
                  placeholder={translate(
                    "让这台电脑做什么？",
                    "Devices settings what do you want this computer to do?",
                  )}
                  value={selected[device.id].instruction || ""}
                  onChange={(event) => patch(device.id, { instruction: event.target.value })}
                />
                {!snapshot?.workspaces.length && (
                  <small>
                    {translate(
                      "请先在这台电脑的 Lumo 中添加项目。",
                      "Please add an item to Lumo's computer first.",
                    )}
                  </small>
                )}
              </div>
            )}
          </article>
        );
      })}
    </div>
  );
  const feedback =
    error || (collaboration ? deviceCoordinator.error : !state.activeDeviceId && state.error);
  return (
    <section className="devices-settings">
      <div className="settings-heading">
        <div>
          <h2>{translate("设备与协作", "Devices & collaboration")}</h2>
        </div>
      </div>
      <DeviceSettingsTabs
        label={translate("设备与协作", "Devices & collaboration")}
        tabs={sectionTabs()}
        value={tab}
        onChange={setTab}
        primary
      >
        {tab === "mobile" ? (
          <>
            <RemoteAccessSettings />
            <RemoteSettings key="mobile" kind="mobile" />
            <RemoteConnectionOptions showMobileDownload />
          </>
        ) : (
          <DeviceSettingsTabs
            label={translate("电脑连接与协作", "Computers & collaboration")}
            tabs={connectionTabs()}
            value={connectionTab}
            onChange={setConnectionTab}
            action={
              <UiButton
                className="secondary device-add-computer"
                onClick={() => {
                  setConnectionTab("computers");
                  setAdd(true);
                }}
              >
                <Plus size={15} aria-hidden="true" />
                {translate("添加电脑", "Add Computer")}
              </UiButton>
            }
          >
            {connectionTab === "computers" ? (
              <>
                <RemoteAccessSettings />
                <RemoteSettings key="desktop" kind="desktop" />
                <section
                  className="device-connection-list"
                  aria-labelledby={connectedComputersHeading}
                >
                  <h3 id={connectedComputersHeading}>
                    {translate("已添加电脑", "Devices Added")}
                  </h3>
                  {deviceCards ||
                    (busy === "restore" ? (
                      <p className="device-muted" role="status">
                        {translate(
                          "正在读取已添加的电脑…",
                          "Devices settings reading added computers…",
                        )}
                      </p>
                    ) : (
                      <Empty
                        className="device-empty-state"
                        size="compact"
                        image={<Monitor size={20} />}
                        title={translate(
                          "还没有添加电脑",
                          "Devices settings no computers added yet",
                        )}
                        description={translate(
                          "复制目标电脑的配对串，再点页签右侧的「添加电脑」。",
                          'Copy the pairing string of the target computer and then click the right-side "Add Computer" tab of the page.',
                        )}
                      />
                    ))}
                </section>
                {feedback && <MessageFeedback>{feedback}</MessageFeedback>}
                <RemoteConnectionOptions />
              </>
            ) : (
              <>
                <p className="device-page-description">
                  {translate(
                    "在执行电脑上开启「允许远程协作」后，可以在这里派发任务、查看进度和汇总结果。",
                    "Enable Allow remote collaboration on the other computer to assign tasks, check progress, and summarize results here.",
                  )}
                </p>
                {deviceCards ||
                  (busy === "restore" ? (
                    <p className="device-muted" role="status">
                      {translate(
                        "正在读取协作电脑…",
                        "Devices settings reading collaborating computer…",
                      )}
                    </p>
                  ) : (
                    <Empty
                      className="device-empty-state"
                      size="compact"
                      image={<ListChecks size={20} />}
                      title={translate(
                        "暂无可分派任务的电脑",
                        "Devices settings no tasks to dispatch on this computer",
                      )}
                      description={
                        savedDevices.length
                          ? translate(
                              "在执行电脑的设备设置中开启「允许远程协作」，并保持连接。",
                              "Enable Allow remote collaboration in the other computer’s device settings and keep it connected.",
                            )
                          : translate(
                              "用页签右侧的「添加电脑」配对要执行任务的电脑。",
                              'On the right side of the page, "Adding computers" pairs with computers to perform tasks.',
                            )
                      }
                    />
                  ))}
                {!!Object.keys(selected).length && (
                  <form
                    className="device-dispatch"
                    onSubmit={(event) => {
                      event.preventDefault();
                      void perform("dispatch", async () => {
                        await deviceCoordinator.start(
                          title,
                          savedDevices
                            .filter((d) => selected[d.id])
                            .map((d) => ({
                              deviceId: d.id,
                              deviceName: d.name,
                              workspaceId: selected[d.id].workspaceId || "",
                              agentId: selected[d.id].agentId || "",
                              instruction: selected[d.id].instruction || "",
                            })),
                          aggregate,
                        );
                        setSelected({});
                        setTitle("");
                      });
                    }}
                  >
                    <UiInput
                      aria-label={translate(
                        "协作任务名称",
                        "Devices settings collaboration task name",
                      )}
                      placeholder={translate(
                        "给这次协作起个名字",
                        "Devices settings give this collaboration a name",
                      )}
                      maxLength={200}
                      value={title}
                      onChange={(event) => setTitle(event.target.value)}
                    />
                    <label className="device-task-checkbox">
                      <Checkbox
                        checked={aggregate}
                        onChange={(event) => setAggregate(event.target.checked)}
                      />
                      {translate(
                        "全部结束后自动汇总结果",
                        "Devices settings auto-summarize results after completion",
                      )}
                    </label>
                    <UiButton
                      loading={busy === "dispatch"}
                      className="primary"
                      disabled={!!busy || !title.trim()}
                    >
                      <Plus size={15} />
                      {translate("开始协作", "Start Collaboration")}
                    </UiButton>
                    <small>
                      {translate(
                        "文件保留在各执行电脑，审批在对应会话处理。",
                        "Documents are kept on the executive computers and approved for processing at the corresponding session.",
                      )}
                    </small>
                  </form>
                )}
                {runs.length > 0 && (
                  <div className="device-section-heading">
                    <h3>{translate("协作记录", "Collaboration history")}</h3>
                  </div>
                )}
                {runs.map((run) => (
                  <article key={run.id} className="device-run">
                    <header>
                      <div>
                        <h3>{run.title}</h3>
                        <span>{new Date(run.created).toLocaleString(getLocale())}</span>
                      </div>
                      <UiButton
                        className="text-button"
                        onClick={() =>
                          void perform("copy", () =>
                            navigator.clipboard.writeText(deviceCoordinator.report(run)),
                          )
                        }
                      >
                        <Copy size={14} />
                        {translate("复制结果", "DevicesSettings is copying result")}
                      </UiButton>
                    </header>
                    {[...run.tasks, ...(run.summary ? [run.summary] : [])].map((task) => (
                      <div className="device-run-task" key={task.id}>
                        <div className="device-run-task-title">
                          <strong>
                            {run.summary?.id === task.id
                              ? translate(
                                  "结果汇总 · {0}",
                                  "Devices settings results summary · {0}",
                                  task.deviceName,
                                )
                              : task.deviceName}
                          </strong>
                          <span role="status">
                            {deviceTaskStatus(task, devices.snapshotFor(task.deviceId))}
                          </span>
                        </div>
                        <p>
                          {task.instruction === run.summary?.instruction
                            ? translate(
                                "综合各设备的结果、差异与待确认事项",
                                "Review results, differences, and pending confirmations from all devices.",
                              )
                            : task.instruction}
                        </p>
                        {task.error && <MessageFeedback>{task.error}</MessageFeedback>}
                        {task.result && (
                          <details>
                            <summary>
                              {translate("查看", "View ")}
                              {run.summary?.id === task.id
                                ? translate("汇总", "DevicesSettings is summary")
                                : translate("结果", "DevicesSettings is result")}
                            </summary>
                            <pre>{task.result}</pre>
                            {task.resultTruncated && (
                              <small>
                                {translate(
                                  "结果已截取，请在原会话中查看完整内容。",
                                  "The results have been intercepted and please see the full text in the original session.",
                                )}
                              </small>
                            )}
                          </details>
                        )}
                        <div className="row-actions">
                          {task.sessionId && (
                            <UiButton className="secondary" onClick={() => setViewer(task)}>
                              {translate("查看会话", "View session ")}
                              {task.status === "approval"
                                ? translate("与审批", "DevicesSettings is with approval")
                                : ""}
                            </UiButton>
                          )}
                          {task.status === "uncertain" && (
                            <UiButton
                              className="secondary"
                              disabled={!!busy}
                              onClick={() =>
                                void perform(task.id, () => deviceCoordinator.reconcile(task.id))
                              }
                            >
                              {translate(
                                "核对派发结果",
                                "Devices settings confirm dispatch results",
                              )}
                            </UiButton>
                          )}
                          {task.sessionId && ["running", "approval"].includes(task.status) && (
                            <UiButton
                              className="text-button"
                              disabled={!!busy}
                              onClick={() =>
                                void perform(task.id, () => deviceCoordinator.stop(task.id))
                              }
                            >
                              {translate("停止任务", "Stop Task")}
                            </UiButton>
                          )}
                        </div>
                      </div>
                    ))}
                  </article>
                ))}
                {feedback && <MessageFeedback>{feedback}</MessageFeedback>}
              </>
            )}
          </DeviceSettingsTabs>
        )}
      </DeviceSettingsTabs>
      {add && (
        <Modal
          title={translate("添加电脑", "Add Computer")}
          onClose={() => {
            setAdd(false);
            setLink("");
          }}
        >
          <form
            onSubmit={(event) => {
              event.preventDefault();
              void perform("connect", async () => {
                await devices.connect(link.trim());
                setAdd(false);
                setLink("");
              });
            }}
          >
            <label>
              {translate(
                "电脑配对串或手机协助邀请",
                "Pair device serial or invite with a phone assistant.",
              )}
              <UiTextarea
                aria-label={translate("电脑配对串", "DevicesSettings is computer pairing code")}
                value={link}
                onChange={(event) => setLink(event.target.value)}
                placeholder={translate(
                  "粘贴电脑配对串，或手机生成的 lumo://invite… 邀请",
                  "Paste computer pairings, or phone-generated lumo://invite... invitation",
                )}
              />
            </label>
            <p className="device-muted">
              {translate(
                "使用手机协助邀请时，在已连接远端电脑的手机上核对并批准；普通配对仍在目标电脑确认。",
                "When a mobile phone is used to assist in the invitation, it is checked and approved on a cell phone connected to a remote computer; regular pairings are still confirmed on the target computer.",
              )}
            </p>
            {state.pairingRequest && (
              <div className="device-pairing-verification" role="status">
                <strong>
                  {translate(
                    "请在手机上核对此电脑",
                    "Devices settings confirm this computer on mobile",
                  )}
                </strong>
                <p>
                  {state.pairingRequest.deviceName} → {state.pairingRequest.targetDeviceName}
                </p>
                <p className="device-pairing-fingerprint">{state.pairingRequest.fingerprint}</p>
                <small>
                  {translate(
                    "手机上的指纹应与这里一致。邀请有时限，仅在手机明确批准后建立连接。",
                    "The fingerprints on the cell phone should match here.",
                  )}
                </small>
              </div>
            )}
            {error && <MessageFeedback>{error}</MessageFeedback>}
            <UiButton
              loading={busy === "connect"}
              className="primary"
              disabled={!!busy || !link.trim()}
            >
              {translate("连接电脑", "DevicesSettings is connecting computer")}
            </UiButton>
          </form>
        </Modal>
      )}
      {rename && (
        <Modal
          title={translate("重命名电脑", "DevicesSettings is renaming computer")}
          onClose={() => setRename(undefined)}
        >
          <form
            onSubmit={(event) => {
              event.preventDefault();
              void perform("rename", async () => {
                await devices.renameDevice(rename.id, name);
                setRename(undefined);
              });
            }}
          >
            <label>
              {translate("设备名称", "Device Name")}
              <UiInput
                aria-label={translate("设备名称", "Device Name")}
                value={name}
                maxLength={60}
                onChange={(event) => setName(event.target.value)}
              />
            </label>
            {error && <MessageFeedback>{error}</MessageFeedback>}
            <UiButton className="primary" disabled={!!busy || !name.trim()}>
              {translate("保存名称", "Save Name")}
            </UiButton>
          </form>
        </Modal>
      )}
      {remove && (
        <Modal
          title={translate("移除电脑", "DevicesSettings is removing computer")}
          onClose={() => setRemove(undefined)}
        >
          <p>
            {translate("从此控制端移除「", "Devices settings remove « ")}
            {remove.name}
            {translate(
              "」？确认移除只会清除此控制端的配对记录。",
              "? Confirm that removing matching records will only remove this control end.",
            )}
          </p>
          <p className="device-muted">
            {translate(
              "已启动的任务会继续执行，协作记录仍会保留。",
              "Tasks initiated will continue and collaborative records will remain.",
            )}
          </p>
          {error && <MessageFeedback>{error}</MessageFeedback>}
          <div className="modal-actions">
            <UiButton className="secondary" disabled={!!busy} onClick={() => setRemove(undefined)}>
              {translate("取消", "Cancel")}
            </UiButton>
            <UiButton
              className="primary"
              disabled={!!busy}
              onClick={() => removeComputer(remove, false)}
            >
              {translate("确认移除", "Confirm Remove")}
            </UiButton>
          </div>
        </Modal>
      )}
      {viewer && <RemoteDeviceSession task={viewer} onClose={() => setViewer(undefined)} />}
    </section>
  );
}
export function RemoteDeviceSession({
  task,
  onClose,
}: {
  task: Pick<DeviceTask, "deviceId" | "deviceName" | "sessionId">;
  onClose: () => void;
}) {
  const managed = useComputerWorkspace((state) =>
    state.computers.some((computer) => computer.id === task.deviceId),
  );
  useSyncExternalStore(devices.subscribe, getDevices);
  const session = devices
    .snapshotFor(task.deviceId)
    ?.snapshot.sessions.find((item) => item.id === task.sessionId);
  const [error, setError] = useState("");
  useEffect(() => {
    void devices.viewSession(task.deviceId, task.sessionId!).catch((e) => setError(errorText(e)));
  }, [task.deviceId, task.sessionId]);
  if (managed && task.sessionId)
    return (
      <Modal
        title={translate("{0} · 协作会话", "{0} · Collaborative session", task.deviceName)}
        className="computer-schedule-run-modal"
        onClose={onClose}
      >
        <div className="computer-schedule-conversation">
          <ComputerConversation
            key={`${task.deviceId}/${task.sessionId}`}
            target={{ deviceId: task.deviceId, sessionId: task.sessionId }}
            embedded
          />
        </div>
      </Modal>
    );
  return (
    <Modal
      title={translate("{0} · 协作会话", "{0} · Collaborative session", task.deviceName)}
      onClose={onClose}
    >
      <div className="device-remote-session">
        {!session && (
          <p>
            {translate("等待电脑同步会话…", "Devices settings waiting for computer sync session…")}
          </p>
        )}
        {session?.messages.map((message) => (
          <article key={message.id}>
            <strong>
              {message.role === "user"
                ? translate("任务", "Task")
                : message.name || translate("执行器", "Agent")}
            </strong>
            <pre>{message.text}</pre>
            {message.approval && (
              <DeviceApproval deviceId={task.deviceId} sessionId={session.id} message={message} />
            )}
          </article>
        ))}
        <p className="device-muted">
          {translate(
            "这里显示最近的会话内容，任务结果在协作记录中汇总。",
            "Recent session content is displayed here, and task results are summarized in collaborative records.",
          )}
        </p>
        {error && <MessageFeedback>{error}</MessageFeedback>}
      </div>
    </Modal>
  );
}
function DeviceApproval({
  deviceId,
  sessionId,
  message,
}: {
  deviceId: string;
  sessionId: string;
  message: Pick<MobileSession["messages"][number], "id" | "approval">;
}) {
  const approval = message.approval!,
    raw = approval.input?.questions;
  const questions =
    Array.isArray(raw) && raw.length
      ? raw.map((q: any, i) => ({
          id: String(q.id || q.question || q.header || i),
          title: String(q.question || q.header || translate("补充信息", "Additional information")),
          options: Array.isArray(q.options)
            ? q.options.map((item: any) =>
                typeof item === "string" ? item : String(item.label || ""),
              )
            : [],
        }))
      : [
          {
            id: "answer",
            title: approval.title || translate("补充信息", "Additional information"),
            options: [] as string[],
          },
        ];
  const [answers, setAnswers] = useState<Record<string, string>>({}),
    [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  const respond = async (allow: boolean) => {
    setBusy(true);
    setError("");
    try {
      await devices.requestToDevice(deviceId, "respond_approval", {
        sessionId,
        messageId: message.id,
        approvalId: approval.id,
        allow,
        answer: approval.question ? JSON.stringify(answers) : undefined,
      });
      if (!devices.snapshotFor(deviceId)?.snapshot.capabilities?.includes("approval_only_v1"))
        await devices.viewSession(deviceId, sessionId);
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="device-approval">
      <strong>{approval.title || translate("需要审批", "DevicesSettings requires approval")}</strong>
      {approval.description && <p>{approval.description}</p>}
      {(approval.command || approval.input?.command) && (
        <pre>
          {approval.command ||
            (Array.isArray(approval.input?.command)
              ? approval.input.command.join(" ")
              : approval.input?.command)}
        </pre>
      )}
      {approval.question &&
        questions.map((q) => (
          <label key={q.id}>
            {q.title}
            {!!q.options.length && (
              <Select
                label={q.title}
                value={answers[q.id] || ""}
                options={q.options.map((value: string) => ({
                  value,
                  label: value,
                }))}
                onValueChange={(value) =>
                  setAnswers((previous) => ({ ...previous, [q.id]: value }))
                }
              />
            )}
            <UiInput
              aria-label={translate("回答：{0}", "Answer: {0}", q.title)}
              value={answers[q.id] || ""}
              onChange={(event) =>
                setAnswers((previous) => ({
                  ...previous,
                  [q.id]: event.target.value,
                }))
              }
            />
          </label>
        ))}
      <div className="row-actions">
        <UiButton className="secondary" disabled={busy} onClick={() => void respond(false)}>
          {translate("拒绝", "Reject")}
        </UiButton>
        {approval.localOnly ? (
          <small>
            {translate(
              "请在运行任务的电脑上查看并确认。",
              "Check task execution on the computer running the task.",
            )}
          </small>
        ) : (
          <UiButton
            className="primary"
            disabled={
              busy || (!!approval.question && questions.some((q) => !answers[q.id]?.trim()))
            }
            onClick={() => void respond(true)}
          >
            {approval.question
              ? translate("提交回答", "Submit answer")
              : translate("允许", "DevicesSettings is allowing")}
          </UiButton>
        )}
      </div>
      {error && <MessageFeedback>{error}</MessageFeedback>}
    </div>
  );
}
