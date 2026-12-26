import type { Hub } from "./hub-types";

/** Only authorization changes need a persistence barrier. Streaming messages,
 * UI navigation and usage updates cannot change plugin permissions or roots. */
export function pluginAuthorizationKey(
  state: Pick<Hub, "plugins" | "sessions" | "workspaces" | "resources"> &
    Partial<Pick<Hub, "profiles" | "roles">>,
) {
  return JSON.stringify({
    plugins: state.plugins.map((p) => ({
      id: p.id,
      enabled: p.enabled,
      manifest: p.manifest,
      settings: p.settings,
    })),
    sessions: state.sessions.map((s) => ({
      id: s.id,
      archivedAt: s.archivedAt,
      directory: s.directory,
      workspaceId: s.workspaceId,
      profileId: s.profileId,
      permissionMode: s.permissionMode,
      pluginContexts: s.pluginContexts,
    })),
    workspaces: state.workspaces.map((w) => ({ id: w.id, path: w.path })),
    resources: state.resources,
    profiles: state.profiles?.map(({ id, name, model, protocol, baseUrl }) => ({
      id,
      name,
      model,
      protocol,
      baseUrl,
    })),
    roles: state.roles?.map(({ id, name, identity }) => ({ id, name, identity })),
  });
}
const synced = new WeakMap<object, Promise<void>>();
const latest = new WeakMap<object, { key: string; selection: string; pending: Promise<void> }>();
export function syncPluginState(
  state: { save: () => Promise<void> } & Partial<
    Pick<
      Hub,
      | "plugins"
      | "sessions"
      | "workspaces"
      | "resources"
      | "activeWorkspace"
      | "activeSession"
      | "profiles"
      | "roles"
    >
  >,
  { includeSelection = true } = {},
): Promise<void> {
  if (state.plugins && state.sessions && state.workspaces && state.resources) {
    const key = pluginAuthorizationKey(state as Hub);
    const selection = JSON.stringify([state.activeWorkspace, state.activeSession]);
    const previous = latest.get(state.save);
    if (previous?.key === key && (!includeSelection || previous.selection === selection))
      return previous.pending;
    const pending = Promise.resolve()
      .then(() => state.save())
      .catch((error) => {
        if (latest.get(state.save)?.pending === pending) latest.delete(state.save);
        throw error;
      });
    latest.set(state.save, { key, selection, pending });
    return pending;
  }
  let pending = synced.get(state);
  if (!pending) {
    pending = Promise.resolve()
      .then(() => state.save())
      .catch((error) => {
        synced.delete(state);
        throw error;
      });
    synced.set(state, pending);
  }
  return pending;
}
