import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Hub } from "../src/lib/hub-types";
import type { SessionDelivery } from "../src/lib/session-deliveries";

const mock = vi.hoisted(() => ({ state: {} as any }));
vi.mock("../src/lib/store", () => ({ useHub: { getState: () => mock.state } }));

import { openSessionDelivery } from "../src/lib/delivery-navigation";
import { usePluginResourceFocus } from "../src/lib/session-deliveries";
import {
  registerTaskArtifactPreview,
  useTaskDeliveryPreview,
  isTaskPreviewSession,
} from "../src/lib/task-artifact-preview";
import { pluginSessionState, isPluginSurfaceOverlay } from "../src/lib/plugins/session-scope";

const resource: SessionDelivery = {
  key: "requirements:proposal-1",
  pluginId: "requirements",
  pluginName: "需求",
  kind: "requirement",
  id: "proposal-1",
  title: "任务审核方案",
  association: "session",
};

beforeEach(() => {
  mock.state = {
    activeSession: "unrelated-session",
    activeWorkspace: "unrelated-project",
    page: "inbox",
    sessions: [
      { id: "task-session", workspaceId: "task-project" },
      { id: "unrelated-session", workspaceId: "unrelated-project" },
    ],
    plugins: [
      {
        id: "requirements",
        enabled: true,
        manifest: {
          name: "需求",
          panel: "panel.html",
          contributes: { tool: { label: "需求" }, resourceNavigation: true },
        },
      },
    ],
    update: vi.fn(),
  };
  useTaskDeliveryPreview.setState({ request: undefined });
});

describe("task page plugin delivery inspection", () => {
  it("opens a task-owned delivery without navigating or changing the active conversation", () => {
    const dispose = registerTaskArtifactPreview("task-session");
    try {
      openSessionDelivery(resource, "task-session");
      expect(mock.state.update).not.toHaveBeenCalled();
      expect(mock.state.activeSession).toBe("unrelated-session");
      expect(mock.state.activeWorkspace).toBe("unrelated-project");
      expect(useTaskDeliveryPreview.getState().request).toEqual({
        sessionId: "task-session",
        resource,
      });
      expect(usePluginResourceFocus.getState()).toMatchObject({
        sessionId: "task-session",
        key: resource.key,
        pluginId: "requirements",
      });
      expect(isTaskPreviewSession("task-session")).toBe(true);
    } finally {
      dispose();
    }
    expect(useTaskDeliveryPreview.getState().request).toBeUndefined();
    expect(isTaskPreviewSession("task-session")).toBe(false);
  });

  it("keeps the existing navigation behavior for deliveries opened outside the task page", () => {
    mock.state.page = "workbench";
    const dispose = registerTaskArtifactPreview("task-session");
    try {
      openSessionDelivery(resource, "task-session");
    } finally {
      dispose();
    }
    expect(mock.state.update).toHaveBeenCalledWith(
      expect.objectContaining({
        activeSession: "task-session",
        activeWorkspace: "task-project",
        page: "workbench",
        pluginId: "requirements",
      }),
    );
    expect(useTaskDeliveryPreview.getState().request).toBeUndefined();
  });

  it("projects plugin reads into the inspected session without mutating or falling back to another session", () => {
    const state = mock.state as Hub;
    const scoped = pluginSessionState(state, "task-session");
    expect(scoped).toMatchObject({
      activeSession: "task-session",
      activeWorkspace: "task-project",
    });
    expect(scoped.sessions).toBe(state.sessions);
    expect(scoped.update).toBe(state.update);
    expect(state.activeSession).toBe("unrelated-session");
    expect(pluginSessionState(state)).toBe(state);
    expect(pluginSessionState(state, "removed-task")).toMatchObject({
      activeSession: "removed-task",
      activeWorkspace: "",
    });
  });

  it("ignores its own modal and shade but blocks a later dialog overlay", () => {
    const ownShade = {
      contains: () => false,
      matches: (selector: string) => selector === ".modal-shade",
    } as unknown as Element;
    const dialog = { previousElementSibling: ownShade } as unknown as Element;
    const surface = { closest: () => dialog } as unknown as Element;
    const ownDialog = { contains: () => true } as unknown as Element;
    const nextOverlay = { contains: () => false, matches: () => true } as unknown as Element;
    expect(isPluginSurfaceOverlay(surface, ownDialog)).toBe(false);
    expect(isPluginSurfaceOverlay(surface, ownShade)).toBe(false);
    expect(isPluginSurfaceOverlay(surface, nextOverlay)).toBe(true);
  });
});
