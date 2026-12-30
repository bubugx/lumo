// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { listen } from "@tauri-apps/api/event";
import { expect, test, vi } from "vitest";
import { MainNavigation } from "../src/components/MainNavigation";

const bridge = vi.hoisted(() => ({
  onBadge: undefined as ((event: { payload: Record<string, number> }) => void) | undefined,
  read: vi.fn(),
  unlisten: vi.fn(),
}));

vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(async (_name, callback) => {
    bridge.onBadge = callback;
    return bridge.unlisten;
  }),
}));
vi.mock("../src/lib/bridge", () => ({ desktop: true, call: bridge.read, errorText: String }));
vi.mock("../src/lib/store", () => ({ useHub: (select: (state: object) => unknown) => select({}) }));
vi.mock("../src/components/PluginIcon", () => ({ PluginIcon: () => null }));
vi.mock("../src/lib/main-navigation", () => ({
  useMainNavigation: () => ({
    entries: [
      { id: "plugin:one", page: "plugin", label: "Plugin One", plugin: { id: "one" } },
      { id: "plugin:two", page: "plugin", label: "Plugin Two", plugin: { id: "two" } },
    ],
    move: vi.fn(),
  }),
}));

test("shows only the owning entry's unread badge and applies native clears", async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  let initial!: (value: Record<string, number>) => void;
  bridge.read.mockImplementationOnce(() => new Promise((resolve) => (initial = resolve)));
  const target = document.createElement("div");
  const root = createRoot(target);
  const entry = (id: string) => target.querySelector(`[data-navigation-entry="plugin:${id}"]`);
  try {
    await act(async () =>
      root.render(createElement(MainNavigation, { inboxCount: 0, children: null })),
    );
    expect(listen).toHaveBeenCalledWith("plugin-sidebar-badges", expect.any(Function));
    expect(bridge.read).toHaveBeenCalledWith("plugin_sidebar_badges");

    await act(async () => {
      bridge.onBadge?.({ payload: { one: 1, two: 120 } });
      initial({ one: 5 });
    });
    expect(entry("one")?.querySelector(".navigation-badge-dot")).not.toBeNull();
    expect(entry("one")?.getAttribute("aria-label")).toContain("1");
    expect(entry("two")?.querySelector(".navigation-badge")?.textContent).toBe("99+");

    await act(async () => bridge.onBadge?.({ payload: { two: 2 } }));
    expect(entry("one")?.querySelector(".navigation-badge")).toBeNull();
    expect(entry("two")?.querySelector(".navigation-badge")?.textContent).toBe("2");
  } finally {
    await act(async () => root.unmount());
    Reflect.deleteProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT");
  }
  expect(bridge.unlisten).toHaveBeenCalledOnce();
});
