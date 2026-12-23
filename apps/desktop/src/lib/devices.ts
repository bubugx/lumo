import { DeviceChannel, type RemoteRuntime } from "@lumo/protocol/device-channel";
import { DeviceRegistry } from "@lumo/protocol/device-registry";
import { DeviceCoordinator } from "@lumo/protocol/coordination";
import { desktop, call } from "./bridge";
import { NativeDeviceSocket } from "./device-socket";
import {
  deviceRead as read,
  deviceWrite as write,
  deviceRemove as remove,
  coordinationStorage,
} from "./device-storage";
export const devices = new DeviceRegistry(
  {
    revokePairing: desktop
      ? ({ server, room, token }) => call<void>("remote_revoke", { server, room, token })
      : undefined,
    readRegistry: () => read("registry"),
    writeRegistry: (value) => write("registry", value),
    readLink: (id) => read(`link.${id}`),
    writeLink: (id, value) => write(`link.${id}`, value),
    removeLink: (id) => remove(`link.${id}`),
    readLegacy: async () => null,
    removeLegacy: async () => {},
  },
  () => {
    const runtime: RemoteRuntime = {
      name: "当前电脑",
      platform: typeof navigator !== "undefined" ? navigator.platform : "desktop",
      createSocket: desktop ? (url: string) => new NativeDeviceSocket(url) : undefined,
      randomBytes: (length: number) => crypto.getRandomValues(new Uint8Array(length)),
      uuid: () => crypto.randomUUID(),
      storage: { getItem: read, setItem: write, removeItem: remove },
    };
    runtime.ready = call<{ name: string }>("desktop_device_info")
      .then((info) => {
        runtime.name = info.name;
      })
      .catch(() => {});
    return new DeviceChannel(runtime, false);
  },
  () => crypto.randomUUID(),
);
export const deviceCoordinator = new DeviceCoordinator(
  devices,
  coordinationStorage,
  () => crypto.randomUUID(),
  async (task) => {
    if (!task.execution?.isolated || !task.execution.workflowId || !task.origin) return;
    await call("host_collaboration_track_remote", {
      id: task.execution.workflowId,
      sessionId: task.origin.sessionId,
      localTaskId: task.execution.taskId,
      localAttemptId: task.execution.sourceAttemptId,
      deviceTaskId: task.id,
      deviceId: task.deviceId,
      remoteSessionId: task.sessionId,
      status: "dispatching",
    });
  },
);
