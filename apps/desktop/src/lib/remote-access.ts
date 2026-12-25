import { listen } from "@tauri-apps/api/event";
import { create } from "zustand";
import { call } from "./bridge";

type AccessInfo = { id: string; accepting: boolean };

export const useRemoteAccess = create<{ access: AccessInfo | null }>(() => ({ access: null }));

export function currentRemoteAccess(id?: string) {
  const { access } = useRemoteAccess.getState();
  return access?.accepting && (id === undefined || access.id === id) ? access : null;
}

export function requireRemoteAccess(id?: string) {
  const access = currentRemoteAccess(id);
  if (!access) throw Error("远程接入未开启或已关闭");
  return access.id;
}

let initialized: Promise<AccessInfo | null> | undefined;
export function initRemoteAccess() {
  return (initialized ??= (async () => {
    let lastEnded: { id: string; saved: boolean } | undefined;
    const unlisten = await listen<{ id: string; saved: boolean }>(
      "remote-access-ended",
      ({ payload }) => {
        lastEnded = payload;
        const access = useRemoteAccess.getState().access;
        if (access?.id === payload.id)
          useRemoteAccess.setState({
            access: payload.saved ? null : { ...access, accepting: false },
          });
      },
    );
    try {
      const access = await call<AccessInfo | null>("remote_access_status");
      const active =
        access && access.id === lastEnded?.id
          ? lastEnded.saved
            ? null
            : { ...access, accepting: false }
          : access;
      useRemoteAccess.setState({ access: active });
      return active;
    } catch (error) {
      unlisten();
      throw error;
    }
  })().catch((error) => {
    initialized = undefined;
    throw error;
  }));
}

export async function openRemoteAccess() {
  await initRemoteAccess();
  const access = await call<AccessInfo>("remote_access_open");
  useRemoteAccess.setState({ access });
  return access;
}

export async function openRemoteAccessForPairing() {
  await initRemoteAccess();
  if (currentRemoteAccess()) return;
  const access = await call<AccessInfo | null>("remote_access_open_for_pairing");
  if (access) useRemoteAccess.setState({ access });
}

export async function endRemoteAccess(id: string) {
  await call("remote_access_end", { accessId: id });
  if (useRemoteAccess.getState().access?.id === id) useRemoteAccess.setState({ access: null });
}
