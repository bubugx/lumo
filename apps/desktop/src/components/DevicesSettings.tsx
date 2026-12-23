import { ComputerConversation } from "./ComputerConversation";
import { useComputerWorkspace } from "../lib/computer-workspace";
import {
  Button as UiButton,
  Empty,
  Input as UiInput,
  Textarea as UiTextarea,
  MessageFeedback,
} from "@lumo/ui";
import {
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import { useRemoteWindow } from "@lumo/ui/remote-window";
import {
  ArrowLeft,
  Check,
  Copy,
  ListChecks,
  Link2,
  Minimize,
  Monitor,
  Pause,
  Pencil,
  Play,
  Plus,
  Trash2,
  Unplug,
  X,
  ZoomIn,
} from "lucide-react";
import {
  deviceTaskStatus,
  type DeviceAssignment,
  type DeviceTask,
} from "@lumo/protocol/coordination";
import type { MobileSession, SavedDevice } from "@lumo/protocol/remote-types";
import { devices, deviceCoordinator } from "../lib/devices";
import { errorText } from "../lib/bridge";
import { Modal } from "./Modal";
import { Select } from "./Select";
import { RemoteAccessSettings, RemoteConnectionOptions, RemoteSettings } from "./RemoteSettings";
import { AuthorizedComputers } from "./AuthorizedComputers";
import "../devices.less";
const statuses = {
  connected: "已连接",
  connecting: "连接中",
  waiting: "等待上线或确认",
  offline: "离线",
};
const getDevices = () => devices.state;
const getRuns = () => deviceCoordinator.runs;
const sectionTabs = [
  ["mobile", "移动端连接"],
  ["desktop", "电脑连接与协作"],
] as const;
const connectionTabs = [
  ["computers", "电脑配对"],
  ["collaboration", "协作任务"],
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
  const accessControlId = useId();
  const connectedComputersHeading = useId();
  const [tab, setTab] = useState<(typeof sectionTabs)[number][0]>(target ? "desktop" : "mobile");
  const [connectionTab, setConnectionTab] =
    useState<(typeof connectionTabs)[number][0]>("computers");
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
  const [approvalDevice, setApprovalDevice] = useState<SavedDevice>();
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
  if (approvalDevice) {
    const device = state.devices?.find(({ id }) => id === approvalDevice.id);
    if (device)
      return <DeviceApprovalDesk device={device} onClose={() => setApprovalDevice(undefined)} />;
  }
  const deviceCards = displayedDevices.length > 0 && (
    <div className={collaboration ? "device-cards" : "device-list"}>
      {displayedDevices.map((device) => {
        const connection = devices.snapshotFor(device.id);
        const snapshot = connection?.snapshot;
        const capabilities = snapshot?.capabilities;
        const restricted = capabilities?.includes("approval_only_v1");
        const permission = restricted
          ? capabilities?.includes("remote_window_v1")
            ? "审批与审批窗口"
            : "仅审批"
          : capabilities?.includes("device_tasks")
            ? "完整设备协作"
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
              <div className="device-list-actions">
                {restricted && device.status === "connected" && (
                  <UiButton className="secondary" onClick={() => setApprovalDevice(device)}>
                    查看远程审批
                  </UiButton>
                )}
                {(device.status === "offline" || device.status === "waiting") && (
                  <UiButton
                    className="text-button"
                    disabled={!!busy}
                    onClick={() =>
                      void perform(device.id, async () => {
                        await devices.switchDevice(device.id);
                        await devices.connect();
                      })
                    }
                  >
                    重新连接
                  </UiButton>
                )}
                <UiButton
                  className="icon-button"
                  aria-label={`重命名 ${device.name}`}
                  onClick={() => {
                    setRename(device);
                    setName(device.name);
                  }}
                >
                  <Pencil size={14} />
                </UiButton>
                <UiButton
                  className="icon-button"
                  aria-label={`移除 ${device.name}`}
                  onClick={() => setRemove(device)}
                >
                  <Trash2 size={14} />
                </UiButton>
              </div>
            )}
            {!collaboration && device.status !== "connected" && connection?.error && (
              <p className="device-row-feedback">{connection.error}</p>
            )}
            {collaboration && (
              <label className="device-task-checkbox">
                <UiInput
                  type="checkbox"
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
                分配协作任务
              </label>
            )}
            {collaboration && selected[device.id] && (
              <div className="device-assignment">
                <Select
                  label={`${device.name} 的项目`}
                  value={selected[device.id].workspaceId || ""}
                  placeholder="选择电脑上的项目"
                  options={(snapshot?.workspaces || []).map((w) => ({
                    value: w.id,
                    label: w.name,
                  }))}
                  onValueChange={(workspaceId) => patch(device.id, { workspaceId })}
                />
                <Select
                  label={`${device.name} 的执行器`}
                  value={selected[device.id].agentId || ""}
                  placeholder="选择已安装的执行器"
                  options={(snapshot?.agents || []).map((a) => ({
                    value: a.id,
                    label: a.name,
                  }))}
                  onValueChange={(agentId) => patch(device.id, { agentId })}
                />
                <UiTextarea
                  aria-label={`${device.name} 的任务`}
                  rows={3}
                  maxLength={20000}
                  placeholder="让这台电脑做什么？"
                  value={selected[device.id].instruction || ""}
                  onChange={(event) => patch(device.id, { instruction: event.target.value })}
                />
                {!snapshot?.workspaces.length && <small>请先在这台电脑的 Lumo 中添加项目。</small>}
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
          <h2>设备与协作</h2>
        </div>
      </div>
      <DeviceSettingsTabs
        label="设备与协作"
        tabs={sectionTabs}
        value={tab}
        onChange={setTab}
        primary
      >
        {tab === "mobile" ? (
          <>
            <p className="device-page-description">
              用手机扫码连接这台电脑，按设备权限查看会话、跟进任务和处理审批。
            </p>
            <RemoteAccessSettings controlId={accessControlId} />
            <RemoteSettings key="mobile" kind="mobile" accessControlId={accessControlId} />
            <RemoteConnectionOptions showMobileDownload />
          </>
        ) : (
          <DeviceSettingsTabs
            label="电脑连接与协作"
            tabs={connectionTabs}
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
                添加电脑
              </UiButton>
            }
          >
            {connectionTab === "computers" ? (
              <>
                <RemoteAccessSettings controlId={accessControlId} />
                <RemoteSettings key="desktop" kind="desktop" accessControlId={accessControlId} />
                <AuthorizedComputers />
                <section
                  className="device-connection-list"
                  aria-labelledby={connectedComputersHeading}
                >
                  <h3 id={connectedComputersHeading}>已添加电脑</h3>
                  {deviceCards ||
                    (busy === "restore" ? (
                      <p className="device-muted" role="status">
                        正在读取已添加的电脑…
                      </p>
                    ) : (
                      <Empty
                        className="device-empty-state"
                        size="compact"
                        image={<Monitor size={20} />}
                        title="还没有添加电脑"
                        description="复制目标电脑的配对串，再点页签右侧的「添加电脑」。"
                      />
                    ))}
                </section>
                {feedback && <MessageFeedback>{feedback}</MessageFeedback>}
                <RemoteConnectionOptions />
              </>
            ) : (
              <>
                <p className="device-page-description">
                  电脑配对后，由任务执行电脑授予「完整设备协作」权限，即可在这里派发任务、查看进度和汇总结果。
                </p>
                {deviceCards ||
                  (busy === "restore" ? (
                    <p className="device-muted" role="status">
                      正在读取协作电脑…
                    </p>
                  ) : (
                    <Empty
                      className="device-empty-state"
                      size="compact"
                      image={<ListChecks size={20} />}
                      title="暂无可分派任务的电脑"
                      description={
                        savedDevices.length
                          ? "在执行电脑的「电脑配对」将设备权限设为「完整设备协作」，并保持连接。"
                          : "用页签右侧的「添加电脑」配对要执行任务的电脑。"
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
                      aria-label="协作任务名称"
                      placeholder="给这次协作起个名字"
                      maxLength={200}
                      value={title}
                      onChange={(event) => setTitle(event.target.value)}
                    />
                    <label className="device-task-checkbox">
                      <UiInput
                        type="checkbox"
                        checked={aggregate}
                        onChange={(event) => setAggregate(event.target.checked)}
                      />
                      全部结束后自动汇总结果
                    </label>
                    <UiButton
                      loading={busy === "dispatch"}
                      className="primary"
                      disabled={!!busy || !title.trim()}
                    >
                      <Plus size={15} />
                      开始协作
                    </UiButton>
                    <small>文件保留在各执行电脑，审批在对应会话处理。</small>
                  </form>
                )}
                {runs.length > 0 && (
                  <div className="device-section-heading">
                    <h3>协作记录</h3>
                  </div>
                )}
                {runs.map((run) => (
                  <article key={run.id} className="device-run">
                    <header>
                      <div>
                        <h3>{run.title}</h3>
                        <span>{new Date(run.created).toLocaleString("zh-CN")}</span>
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
                        复制结果
                      </UiButton>
                    </header>
                    {[...run.tasks, ...(run.summary ? [run.summary] : [])].map((task) => (
                      <div className="device-run-task" key={task.id}>
                        <div className="device-run-task-title">
                          <strong>
                            {run.summary?.id === task.id
                              ? `结果汇总 · ${task.deviceName}`
                              : task.deviceName}
                          </strong>
                          <span role="status">
                            {deviceTaskStatus(task, devices.snapshotFor(task.deviceId))}
                          </span>
                        </div>
                        <p>
                          {task.instruction === run.summary?.instruction
                            ? "综合各设备的结果、差异与待确认事项"
                            : task.instruction}
                        </p>
                        {task.error && <MessageFeedback>{task.error}</MessageFeedback>}
                        {task.result && (
                          <details>
                            <summary>查看{run.summary?.id === task.id ? "汇总" : "结果"}</summary>
                            <pre>{task.result}</pre>
                            {task.resultTruncated && (
                              <small>结果已截取，请在原会话中查看完整内容。</small>
                            )}
                          </details>
                        )}
                        <div className="row-actions">
                          {task.sessionId && (
                            <UiButton className="secondary" onClick={() => setViewer(task)}>
                              查看会话{task.status === "approval" ? "与审批" : ""}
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
                              核对派发结果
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
                              停止任务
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
          title="添加电脑"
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
              电脑配对串或手机协助邀请
              <UiTextarea
                aria-label="电脑配对串"
                value={link}
                onChange={(event) => setLink(event.target.value)}
                placeholder="粘贴电脑配对串，或手机生成的 lumo://invite… 邀请"
              />
            </label>
            <p className="device-muted">
              使用手机协助邀请时，在已连接远端电脑的手机上核对并批准；普通配对仍在目标电脑确认。
            </p>
            {state.pairingRequest && (
              <div className="device-pairing-verification" role="status">
                <strong>请在手机上核对此电脑</strong>
                <p>
                  {state.pairingRequest.deviceName} → {state.pairingRequest.targetDeviceName}
                </p>
                <p className="device-pairing-fingerprint">{state.pairingRequest.fingerprint}</p>
                <small>手机上的指纹应与这里一致。邀请有时限，仅在手机明确批准后建立连接。</small>
              </div>
            )}
            {error && <MessageFeedback>{error}</MessageFeedback>}
            <UiButton
              loading={busy === "connect"}
              className="primary"
              disabled={!!busy || !link.trim()}
            >
              连接电脑
            </UiButton>
          </form>
        </Modal>
      )}
      {rename && (
        <Modal title="重命名电脑" onClose={() => setRename(undefined)}>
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
              设备名称
              <UiInput
                aria-label="设备名称"
                value={name}
                maxLength={60}
                onChange={(event) => setName(event.target.value)}
              />
            </label>
            {error && <MessageFeedback>{error}</MessageFeedback>}
            <UiButton className="primary" disabled={!!busy || !name.trim()}>
              保存名称
            </UiButton>
          </form>
        </Modal>
      )}
      {remove && (
        <Modal title="移除电脑" onClose={() => setRemove(undefined)}>
          <p>
            从此控制端移除「{remove.name}
            」？电脑上已经启动的任务会继续执行，协作记录仍会保留。
          </p>
          {error && <MessageFeedback>{error}</MessageFeedback>}
          <UiButton
            className="primary"
            disabled={!!busy}
            onClick={() =>
              void perform("remove", async () => {
                await devices.removeDevice(remove.id);
                setSelected((previous) => {
                  const next = { ...previous };
                  delete next[remove.id];
                  return next;
                });
                setRemove(undefined);
              })
            }
          >
            确认移除
          </UiButton>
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
        title={`${task.deviceName} · 协作会话`}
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
    <Modal title={`${task.deviceName} · 协作会话`} onClose={onClose}>
      <div className="device-remote-session">
        {!session && <p>等待电脑同步会话…</p>}
        {session?.messages.map((message) => (
          <article key={message.id}>
            <strong>{message.role === "user" ? "任务" : message.name || "执行器"}</strong>
            <pre>{message.text}</pre>
            {message.approval && (
              <DeviceApproval deviceId={task.deviceId} sessionId={session.id} message={message} />
            )}
          </article>
        ))}
        <p className="device-muted">这里显示最近的会话内容，任务结果在协作记录中汇总。</p>
        {error && <MessageFeedback>{error}</MessageFeedback>}
      </div>
    </Modal>
  );
}
function DeviceApprovalDesk({ device, onClose }: { device: SavedDevice; onClose: () => void }) {
  useSyncExternalStore(devices.subscribe, getDevices);
  const state = devices.snapshotFor(device.id);
  const connected = state?.status === "connected";
  const canView = connected && state.snapshot.capabilities?.includes("remote_window_v1");
  const epoch = state?.connectionEpoch;
  const identity = canView ? `${device.id}:${epoch}` : undefined;
  const [opened, setOpened] = useState(() => ({ identity, attempt: 0 }));
  const [list, setList] = useState(false);
  const [zoom, setZoom] = useState(false);
  const [connectionError, setConnectionError] = useState("");
  const playing = !list && !!identity && opened.identity === identity;
  const request = useCallback(
    (method: string, args?: Record<string, unknown>) => {
      if (devices.snapshotFor(device.id)?.connectionEpoch !== epoch)
        return Promise.reject(Error("当前远程连接已变化"));
      return devices.requestToDevice(device.id, method, args);
    },
    [device.id, epoch],
  );
  const { frame, error, busy, click } = useRemoteWindow(
    playing ? `${identity}:${opened.attempt}` : undefined,
    request,
  );
  const canPause = playing && (!!frame || !error);
  const approvals =
    state?.snapshot.sessions.flatMap((session) =>
      (session.pendingApprovals || []).map(({ messageId, approval }) => ({
        session,
        messageId,
        approval,
      })),
    ) || [];
  const showingList = connected && (!canView || list);
  const showFrame = () => {
    setOpened((previous) => ({ identity, attempt: previous.attempt + 1 }));
    setList(false);
  };
  const pauseFrame = () => setOpened((previous) => ({ ...previous, identity: undefined }));
  const changeConnection = async () => {
    setConnectionError("");
    try {
      if (connected) {
        pauseFrame();
        await devices.disconnect(device.id);
      } else await devices.reconnectDevice(device.id);
    } catch (issue) {
      setConnectionError(errorText(issue));
    }
  };
  const ratio = frame ? frame.width / frame.height : 16 / 9;
  const scale = zoom ? 1.65 : 1;
  const imageWidth = `calc(${scale} * min(100cqw - 32px, (100cqh - 32px) * ${ratio}))`;
  return (
    <section className="remote-player-screen" aria-label="远程审批">
      <header className="remote-player-heading">
        <button type="button" className="remote-player-control" onClick={onClose} autoFocus>
          <ArrowLeft size={17} aria-hidden="true" />
          <span>返回设备</span>
        </button>
        <span className="remote-player-rule" aria-hidden="true" />
        <h2>{device.name}</h2>
        <span className={`remote-player-status ${connected ? "online" : ""}`} role="status">
          <i aria-hidden="true" />
          {statuses[device.status]}
        </span>
      </header>
      {showingList ? (
        <div className="remote-player-approvals">
          <h3>待处理审批</h3>
          {!approvals.length && <p role="status">当前没有待处理的审批。</p>}
          {approvals.map(({ session, messageId, approval }) => (
            <article key={JSON.stringify([session.id, messageId, approval.id])}>
              <p>{session.name}</p>
              <DeviceApproval
                deviceId={device.id}
                sessionId={session.id}
                message={{ id: messageId, approval }}
              />
            </article>
          ))}
        </div>
      ) : (
        <div className="remote-player-stage">
          {frame?.image ? (
            <div className="remote-player-viewport">
              <img
                src={frame.image}
                alt="电脑的 Lumo 审批窗口画面"
                width={frame.width}
                height={frame.height}
                style={{ width: imageWidth }}
                onClick={(event) => {
                  const rect = event.currentTarget.getBoundingClientRect();
                  void click(
                    (event.clientX - rect.left) / rect.width,
                    (event.clientY - rect.top) / rect.height,
                  );
                }}
              />
            </div>
          ) : (
            <div className="remote-player-placeholder" role={error ? "alert" : "status"}>
              {error ||
                (playing ? "正在连接审批窗口…" : connected ? "画面已暂停" : "桌面连接已断开")}
            </div>
          )}
          {!!error && !!frame && (
            <p className="remote-player-error" role="alert">
              {error}
            </p>
          )}
        </div>
      )}
      <footer className="remote-player-bar" aria-label="远程操作">
        {canView && (
          <div className="remote-player-tools">
            <button
              type="button"
              className="remote-player-control"
              onClick={canPause ? pauseFrame : showFrame}
              disabled={playing && !frame && !error}
            >
              {canPause ? (
                <Pause size={17} aria-hidden="true" />
              ) : (
                <Play size={17} aria-hidden="true" />
              )}
              <span>{canPause ? "暂停画面" : "查看画面"}</span>
            </button>
            <button
              type="button"
              className="remote-player-control"
              disabled={!frame}
              onClick={() => setZoom(!zoom)}
            >
              {zoom ? (
                <Minimize size={17} aria-hidden="true" />
              ) : (
                <ZoomIn size={17} aria-hidden="true" />
              )}
              <span>{zoom ? "适应屏幕" : "放大"}</span>
            </button>
            <button
              type="button"
              className="remote-player-control"
              aria-pressed={list}
              onClick={() => {
                if (list) showFrame();
                else {
                  pauseFrame();
                  setList(true);
                }
              }}
            >
              <ListChecks size={17} aria-hidden="true" />
              <span>审批列表</span>
            </button>
          </div>
        )}
        <div className="remote-player-actions">
          {frame?.actions?.map((box) => (
            <button
              type="button"
              key={String(box.allow)}
              className={`remote-player-control ${box.allow ? "remote-player-allow" : ""}`}
              disabled={busy}
              onClick={() => void click(box.x + box.width / 2, box.y + box.height / 2)}
            >
              {box.allow ? (
                <Check size={17} aria-hidden="true" />
              ) : (
                <X size={17} aria-hidden="true" />
              )}
              <span>{box.allow ? "允许一次" : "拒绝"}</span>
            </button>
          ))}
          <button
            type="button"
            className="remote-player-control remote-player-disconnect"
            onClick={() => void changeConnection()}
            disabled={device.status === "connecting"}
          >
            {connected ? (
              <Unplug size={17} aria-hidden="true" />
            ) : (
              <Link2 size={17} aria-hidden="true" />
            )}
            <span>
              {connected ? "断开连接" : device.status === "connecting" ? "连接中" : "重新连接"}
            </span>
          </button>
        </div>
        {!!connectionError && <p role="alert">{connectionError}</p>}
      </footer>
    </section>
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
          title: String(q.question || q.header || "补充信息"),
          options: Array.isArray(q.options)
            ? q.options.map((item: any) =>
                typeof item === "string" ? item : String(item.label || ""),
              )
            : [],
        }))
      : [
          {
            id: "answer",
            title: approval.title || "补充信息",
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
      <strong>{approval.title || "需要审批"}</strong>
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
              aria-label={`回答：${q.title}`}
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
          拒绝
        </UiButton>
        {approval.localOnly ? (
          <small>请在运行任务的电脑上查看并确认。</small>
        ) : (
          <UiButton
            className="primary"
            disabled={
              busy || (!!approval.question && questions.some((q) => !answers[q.id]?.trim()))
            }
            onClick={() => void respond(true)}
          >
            {approval.question ? "提交回答" : "允许"}
          </UiButton>
        )}
      </div>
      {error && <MessageFeedback>{error}</MessageFeedback>}
    </div>
  );
}
