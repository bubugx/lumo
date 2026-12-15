import { create } from "zustand";
import type { SessionDelivery } from "./session-deliveries";

export type TaskArtifactRequest = {
  sessionId: string;
  path: string;
  diff: boolean;
  runId?: string;
};
export const useTaskArtifactPreview = create<{ request?: TaskArtifactRequest }>(() => ({}));
export type TaskDeliveryRequest = { sessionId: string; resource: SessionDelivery };
export const useTaskDeliveryPreview = create<{ request?: TaskDeliveryRequest }>(() => ({}));
const owners = new Map<string, number>();
export const isTaskPreviewSession = (sessionId: string) => owners.has(sessionId);

export function registerTaskArtifactPreview(sessionId: string) {
  owners.set(sessionId, (owners.get(sessionId) || 0) + 1);
  return () => {
    const remaining = (owners.get(sessionId) || 1) - 1;
    if (remaining) owners.set(sessionId, remaining);
    else {
      owners.delete(sessionId);
      if (useTaskArtifactPreview.getState().request?.sessionId === sessionId)
        useTaskArtifactPreview.setState({ request: undefined });
      if (useTaskDeliveryPreview.getState().request?.sessionId === sessionId)
        useTaskDeliveryPreview.setState({ request: undefined });
    }
  };
}

export function previewTaskArtifact(request: TaskArtifactRequest) {
  if (!owners.has(request.sessionId)) return false;
  useTaskArtifactPreview.setState({ request });
  return true;
}

export function previewTaskDelivery(request: TaskDeliveryRequest) {
  if (!owners.has(request.sessionId)) return false;
  useTaskDeliveryPreview.setState({ request });
  return true;
}
