import type { SavedDevice } from "@lumo/protocol/remote-types";

export type ComputerReference = { deviceId: string; id: string };
export type ComputerScope = "local" | "all" | string;

/** Presentation identities never replace the source host's resource identity. */
export function computerObjectId(deviceId: string, id: string) {
  return `computer/${encodeURIComponent(deviceId)}/${encodeURIComponent(id)}`;
}

export function computerReference(value?: string): ComputerReference | undefined {
  if (!value?.startsWith("computer/")) return;
  const parts = value.split("/");
  if (parts.length !== 3 || !parts[1] || !parts[2]) return;
  try {
    return { deviceId: decodeURIComponent(parts[1]), id: decodeURIComponent(parts[2]) };
  } catch {
    return;
  }
}

/** A disconnected authorized computer remains manageable. Phones and self-pairings do not. */
export function managedComputers(devices: SavedDevice[], localComputerId?: string) {
  const unique = new Map<string, SavedDevice>();
  for (const device of devices) {
    if (!device.computerId || device.authorized === false || device.computerId === localComputerId)
      continue;
    const previous = unique.get(device.computerId);
    if (!previous || (device.status === "connected" && previous.status !== "connected"))
      unique.set(device.computerId, device);
  }
  return [...unique.values()];
}

export function validComputerScope(scope: ComputerScope, devices: SavedDevice[]) {
  return devices.length && (scope === "all" || devices.some((device) => device.id === scope))
    ? scope
    : "local";
}

export function sourceObjectId(value: string, deviceId: string) {
  if (!value) return value;
  const reference = computerReference(value);
  if (!reference || reference.deviceId !== deviceId)
    throw Error("这项资料属于另一台电脑，请重新选择目标电脑上的资料。");
  return reference.id;
}
