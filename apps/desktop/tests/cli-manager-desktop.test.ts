// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { CliManager } from "../src/components/CliManager";
import { setLanguagePreference } from "../src/lib/i18n";
import type { Detection } from "../src/lib/types";

const { hub, call } = vi.hoisted(() => ({
  hub: {
    agents: [{ id: "opencode", name: "OpenCode" }],
    detections: [] as Detection[],
  },
  call: vi.fn(),
}));

vi.mock("../src/lib/store", () => ({
  useHub: Object.assign((select: (state: typeof hub) => unknown) => select(hub), {
    getState: () => hub,
  }),
}));
vi.mock("../src/lib/bridge", async (original) => ({
  ...(await original<typeof import("../src/lib/bridge")>()),
  call,
}));

const method = {
  id: "managed-npm",
  kind: "node-package",
  label: "Lumo 隔离安装",
  systems: ["windows"],
  architectures: ["x86_64"],
};
const id = "opencode";
const desktop: Detection = { id, installed: true, desktopBundle: true, readiness: "unknown" };

async function openManager(detection: Detection, discovered = false) {
  hub.detections = [detection];
  call.mockImplementation(async (command) => {
    if (command === "cli_install_catalog")
      return {
        system: "windows",
        architecture: "x86_64",
        catalog: { agents: [{ id, name: "OpenCode", methods: [method] }] },
      };
    if (command === "cli_install_inventory")
      return {
        installations: [],
        discovered: discovered ? [{ agentId: id, path: "D:/bin/opencode.exe" }] : [],
      };
    if (command === "installation_tasks") return [];
    throw new Error(command);
  });
  const root = createRoot(document.createElement("div"));
  await act(async () => {
    root.render(createElement(CliManager, { initialAgent: id, onClose: vi.fn() }));
  });
  return root;
}

it.each(["zh-CN", "en"] as const)(
  "distinguishes a desktop agent from an optional CLI (%s)",
  async (locale) => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    await setLanguagePreference(locale);
    const root = await openManager(desktop);
    try {
      const row = document.querySelector(".cli-installer-list button");
      expect(row?.textContent).toContain(locale === "en" ? "Desktop detected" : "已识别桌面版");
      const detail = document.querySelector(".cli-install-detail");
      expect(detail?.textContent).toContain(locale === "en" ? "standalone CLI" : "独立 CLI");
      expect(detail?.textContent).toContain(
        locale === "en" ? "Lumo Isolated Install" : "Lumo 隔离安装",
      );
      expect(detail?.textContent).toContain(
        locale === "en" ? "Check installation plan" : "检查安装计划",
      );
      expect(call).not.toHaveBeenCalledWith("cli_install_execute", expect.anything());
    } finally {
      await act(async () => root.unmount());
      await setLanguagePreference("system");
      vi.unstubAllGlobals();
    }
  },
);

it.each([
  [{ ...desktop, installed: false }, false],
  [{ ...desktop, readiness: "unavailable" }, false],
  [{ id, installed: true }, false],
  [desktop, true],
] as const)(
  "keeps repair and standalone CLI actions for %j (discovered %s)",
  async (detection, discovered) => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    const root = await openManager(detection, discovered);
    try {
      const dialog = document.querySelector(".cli-manager");
      expect(dialog?.textContent).not.toContain("已识别桌面版");
      expect(dialog?.textContent).toContain(discovered ? "D:/bin/opencode.exe" : "检查安装计划");
    } finally {
      await act(async () => root.unmount());
      vi.unstubAllGlobals();
    }
  },
);
