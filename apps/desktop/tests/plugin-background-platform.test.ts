// @vitest-environment jsdom
import { act, createElement, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { expect, test, vi } from "vitest";
import { PluginPermissions } from "../src/components/PluginPermissions";
import type { Plugin } from "../src/lib/types";

const { call } = vi.hoisted(() => ({ call: vi.fn() }));
vi.mock("../src/lib/bridge", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  desktop: true,
  call,
}));
vi.mock("../src/components/Modal", () => ({
  Modal: ({ children }: { children: ReactNode }) => children,
}));
vi.mock("../src/components/SkydiveSettings", () => ({ SkydiveSettings: () => null }));
vi.mock("../src/components/PluginUpdateButton", () => ({ PluginUpdateButton: () => null }));

test.each([
  ["macos-x86_64", false, false],
  ["macos-aarch64", false, true],
  ["macos-x86_64", true, true],
  [null, false, false],
] as const)(
  "uses the native target %s and preserves revocation for an existing grant",
  async (target, allowed, visible) => {
    call.mockResolvedValue(target);
    const plugin = {
      id: "worker.example",
      enabled: true,
      settings: { allowBackgroundProcess: allowed },
      manifest: {
        id: "worker.example",
        apiVersion: 1,
        name: "Worker",
        version: "1.0.0",
        permissions: ["process.background"],
        backgroundProcess: { "macos-aarch64": "worker" },
      },
    } as Plugin;
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
    const element = document.createElement("div");
    const root = createRoot(element);
    try {
      await act(async () =>
        root.render(
          createElement(PluginPermissions, {
            plugin,
            onClose: vi.fn(),
            onChangeEnabled: vi.fn(),
            onChangeBackgroundProcess: vi.fn(),
          }),
        ),
      );
      expect(call).toHaveBeenCalledWith("plugin_background_target");
      const checkbox = element.querySelector<HTMLInputElement>("input[type=checkbox]");
      expect(!!checkbox).toBe(visible);
      if (checkbox) expect(checkbox.checked).toBe(allowed);
    } finally {
      await act(async () => root.unmount());
      Reflect.deleteProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT");
    }
  },
);
