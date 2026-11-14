import { DeviceChannel } from "@lumo/protocol/device-channel";
import { DeviceRegistry } from "@lumo/protocol/device-registry";
import { DeviceCoordinator } from "@lumo/protocol/coordination";
import { desktop } from "./bridge";
import { NativeDeviceSocket } from "./device-socket";
import {
  deviceRead as read,
  deviceWrite as write,
  deviceRemove as remove,
  coordinationStorage,
} from "./device-storage";
export const devices = new DeviceRegistry(
  {
    readRegistry: () => read("registry"),
    writeRegistry: (value) => write("registry", value),
    readLink: (id) => read(`link.${id}`),
    writeLink: (id, value) => write(`link.${id}`, value),
    removeLink: (id) => remove(`link.${id}`),
    readLegacy: async () => null,
    removeLegacy: async () => {},
  },
  () =>
    new DeviceChannel(
      {
        name: "Lumo 电脑控制端",
        createSocket: desktop
          ? (url) => new NativeDeviceSocket(url)
          : undefined,
        randomBytes: (length) => crypto.getRandomValues(new Uint8Array(length)),
        uuid: () => crypto.randomUUID(),
        storage: { getItem: read, setItem: write, removeItem: remove },
      },
      false,
    ),
  () => crypto.randomUUID(),
);
export const deviceCoordinator = new DeviceCoordinator(
  devices,
  coordinationStorage,
  () => crypto.randomUUID(),
);
