import type { Hub } from "../hub-types";

/** An embedded plugin reads the inspected task's scope without changing global navigation. */
export function pluginSessionState(state: Hub, sessionId?: string): Hub {
  if (!sessionId) return state;
  const session = state.sessions.find((entry) => entry.id === sessionId);
  return { ...state, activeSession: sessionId, activeWorkspace: session?.workspaceId || "" };
}

/** A native view may paint inside its own dialog, while later overlays still cover it. */
export function isPluginSurfaceOverlay(surface: Element, overlay: Element): boolean {
  if (overlay.contains(surface)) return false;
  const dialog = surface.closest('[role="dialog"], dialog[open]');
  if (dialog && overlay.matches(".modal-shade") && dialog.previousElementSibling === overlay)
    return false;
  return true;
}
